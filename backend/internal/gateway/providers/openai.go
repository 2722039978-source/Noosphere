package providers

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

func init() {
	Register("openai", NewOpenAI)
	Register("openai_compatible", NewLocalCompatible)
	Register("ollama", NewOllama)
	Register("deepseek", func(baseURL, apiKey string) (LLMProvider, error) {
		provider, err := NewOpenAI(baseURL, apiKey)
		if err == nil {
			// Provider type selects the DeepSeek wire protocol even behind a proxy.
			provider.(*OpenAIProvider).deepSeekProtocol = true
		}
		return provider, err
	})
}

type OpenAIProvider struct {
	baseURL          string
	apiKey           string
	client           *http.Client
	libraryDirectory string
	deepSeekProtocol bool
	deepSeekEndpoint bool
	openAIEndpoint   bool
}

func NewOpenAI(baseURL, apiKey string) (LLMProvider, error) {
	endpoint, _ := url.Parse(baseURL)
	return &OpenAIProvider{
		baseURL:        baseURL,
		apiKey:         apiKey,
		openAIEndpoint: endpoint != nil && strings.EqualFold(endpoint.Hostname(), "api.openai.com"),
		deepSeekEndpoint: endpoint != nil && endpoint.Scheme == "https" &&
			strings.EqualFold(endpoint.Hostname(), "api.deepseek.com") && (endpoint.Port() == "" || endpoint.Port() == "443"),
		client: &http.Client{
			Timeout: 120 * time.Second,
			Transport: &http.Transport{
				MaxIdleConns:       20,
				IdleConnTimeout:    30 * time.Second,
				DisableCompression: false,
			},
		},
	}, nil
}

func (p *OpenAIProvider) Name() string { return "openai" }

// isReasoningModel reports models that use the newer OpenAI parameter shape:
// no explicit temperature and max_completion_tokens instead of max_tokens.
func isReasoningModel(model string) bool {
	for _, prefix := range []string{"o1", "o3", "o4", "o5", "gpt-5", "gpt-6"} {
		if strings.HasPrefix(model, prefix) {
			return true
		}
	}
	return false
}

// applyChatOptions writes the output budget and sampling fields. An explicit
// ChatOptions value wins; otherwise the endpoint and model name decide, which
// keeps official OpenAI reasoning models working without breaking older
// third-party endpoints that only accept max_tokens.
func (p *OpenAIProvider) applyChatOptions(body map[string]interface{}, model string, temperature float64, maxTokens int, opts ChatOptions) {
	field := strings.TrimSpace(opts.MaxTokensField)
	omitTemperature := opts.OmitTemperature
	if field == "" {
		if p.openAIEndpoint && isReasoningModel(model) {
			field = "max_completion_tokens"
			omitTemperature = omitTemperature || !opts.TemperatureSupportDeclared
		} else {
			field = "max_tokens"
		}
	}
	body[field] = maxTokens
	p.applyDeepSeekThinking(body, opts.Reasoning, false)
	if opts.TopP != nil {
		body["top_p"] = *opts.TopP
	}
	if omitTemperature {
		return
	}
	body["temperature"] = temperature
}

func (p *OpenAIProvider) applyDeepSeekThinking(body map[string]any, reasoning *bool, responses bool) {
	if !p.deepSeekProtocol || reasoning == nil {
		return
	}
	if responses && p.deepSeekEndpoint {
		// The native Responses endpoint toggles thinking via reasoning.effort.
		effort := "none"
		if *reasoning {
			effort = "high"
		}
		body["reasoning"] = map[string]string{"effort": effort}
		return
	}
	mode := "disabled"
	if *reasoning {
		mode = "enabled"
	}
	body["thinking"] = map[string]string{"type": mode}
}

// adjustChatOptions turns one rejected request into the parameter set the
// upstream says it wants. It only reacts to provider-reported parameter names,
// so a content-level 400 is never retried.
func adjustChatOptions(detail string, opts ChatOptions) (ChatOptions, bool) {
	lower := strings.ToLower(detail)
	adjusted := opts
	changed := false
	unsupported := strings.Contains(lower, "unsupported") || strings.Contains(lower, "not supported") ||
		strings.Contains(lower, "does not support") || strings.Contains(lower, "unknown parameter") || strings.Contains(lower, "unrecognized parameter")
	if opts.MaxTokensField == "max_completion_tokens" && unsupported && strings.Contains(lower, "max_completion_tokens") {
		adjusted.MaxTokensField = "max_tokens"
		changed = true
	} else if opts.MaxTokensField != "max_completion_tokens" && (unsupported && strings.Contains(lower, "max_tokens") ||
		strings.Contains(lower, "use max_completion_tokens") || strings.Contains(lower, "use 'max_completion_tokens'")) {
		adjusted.MaxTokensField = "max_completion_tokens"
		changed = true
	}
	if !opts.OmitTemperature &&
		strings.Contains(lower, "temperature") &&
		(unsupported || strings.Contains(lower, "only the default")) {
		adjusted.OmitTemperature = true
		changed = true
	}
	if opts.TopP != nil && strings.Contains(lower, "top_p") && unsupported {
		adjusted.TopP = nil
		changed = true
	}
	return adjusted, changed
}

type acceptedChatResponse struct {
	*http.Response
	temperatureOmitted bool
}

// postChat applies bounded parameter adjustments when an upstream reports a
// rejected field. The caller owns the response body. A nonpositive maxBody
// disables the request body size check.
func (p *OpenAIProvider) postChat(ctx context.Context, path string, build func(ChatOptions) map[string]interface{}, opts ChatOptions, maxBody int, needsVision bool) (*acceptedChatResponse, error) {
	ctx, attempts := WithAttempts(ctx)
	changedTokenField := false
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		body := build(opts)
		encoded, err := json.Marshal(body)
		if err != nil {
			return nil, fmt.Errorf("encode request: %w", err)
		}
		if maxBody > 0 && len(encoded) > maxBody {
			return nil, fmt.Errorf("model request exceeds %d KiB", maxBody/1024)
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(p.baseURL, "/")+path, bytes.NewReader(encoded))
		if err != nil {
			return nil, fmt.Errorf("request: %w", err)
		}
		req.Header.Set("Content-Type", "application/json")
		model, _ := body["model"].(string)
		if p.apiKey != "" && !IsManagedGGUF(p.baseURL, model) {
			req.Header.Set("Authorization", "Bearer "+p.apiKey)
		}
		client := p.completionClient(model, needsVision)
		if streaming, _ := body["stream"].(bool); streaming {
			client = streamingClient(client)
		}
		resp, err := sendChatRequest(client, req)
		if err != nil {
			// Once a POST may have reached inference, an EOF/reset/timeout
			// cannot establish whether the provider has already billed it.
			return nil, fmt.Errorf("fetch: %w", err)
		}
		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			_, temperatureSent := body["temperature"]
			return &acceptedChatResponse{Response: resp, temperatureOmitted: !temperatureSent}, nil
		}
		detail, _ := io.ReadAll(io.LimitReader(resp.Body, 8192))
		resp.Body.Close()
		if (resp.StatusCode == 400 || resp.StatusCode == 422) && attempts.Count() < MaxRequestAttempts {
			sentOptions := opts
			if _, sent := body["max_completion_tokens"]; sent {
				sentOptions.MaxTokensField = "max_completion_tokens"
			}
			if adjusted, ok := adjustChatOptions(string(detail), sentOptions); ok {
				// Never replay an identical request when a field was already
				// omitted, or bounce between the two output keys.
				if path != "/chat/completions" || adjusted.MaxTokensField == sentOptions.MaxTokensField || changedTokenField {
					adjusted.MaxTokensField = opts.MaxTokensField
				} else {
					changedTokenField = true
				}
				if _, sent := body["temperature"]; !sent {
					adjusted.OmitTemperature = opts.OmitTemperature
				}
				if adjusted != opts {
					opts = adjusted
					continue
				}
			}
		}
		return nil, &UpstreamHTTPError{Status: resp.StatusCode, Detail: truncateDetail(p.redact(string(detail)))}
	}
}

func truncateDetail(message string) string {
	if len(message) > 1000 {
		return message[:1000]
	}
	return message
}

func containsImage(messages []Message) bool {
	for _, m := range messages {
		if len(m.ImageURLs) > 0 {
			return true
		}
	}
	return false
}

func completionMessages(messages []Message, system string) []map[string]any {
	out := make([]map[string]any, 0, len(messages)+1)
	if system != "" {
		out = append(out, map[string]any{"role": "system", "content": system})
	}
	for _, m := range messages {
		var content any = m.Content
		if len(m.ImageURLs) > 0 {
			parts := make([]map[string]any, 0, len(m.ImageURLs)+1)
			for _, url := range m.ImageURLs {
				parts = append(parts, map[string]any{"type": "image_url", "image_url": map[string]string{"url": url, "detail": "high"}})
			}
			if m.Content != "" {
				parts = append(parts, map[string]any{"type": "text", "text": m.Content})
			}
			content = parts
		}
		out = append(out, map[string]any{"role": m.Role, "content": content})
	}
	return out
}

func (p *OpenAIProvider) Chat(ctx context.Context, model string, messages []Message, opts ChatOptions) (*ChatResponse, error) {
	msgs := completionMessages(messages, opts.SystemPrompt)

	temp := opts.Temperature
	if temp == 0 && !opts.ExplicitTemperature {
		temp = 0.1
	}
	maxT := outputTokenBudget(opts.MaxTokens)

	build := func(o ChatOptions) map[string]interface{} {
		body := map[string]interface{}{
			"model": model, "messages": msgs,
			"stream": false,
		}
		p.applyChatOptions(body, model, temp, maxT, o)
		return body
	}
	resp, err := p.postChat(ctx, "/chat/completions", build, opts, 0, containsImage(messages))
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	return readCompletion(resp.Body, resp.temperatureOmitted)
}

func readCompletion(body io.Reader, omitted bool) (*ChatResponse, error) {
	respBody, err := readChatBody(body)
	if err != nil {
		return nil, err
	}

	var result struct {
		Model   string `json:"model"`
		Choices []struct {
			FinishReason string `json:"finish_reason"`
			Message      struct {
				Content string `json:"content"`
				Refusal string `json:"refusal"`
			} `json:"message"`
		} `json:"choices"`
		Usage completionUsage `json:"usage"`
	}
	if err := json.Unmarshal(respBody, &result); err != nil {
		return nil, fmt.Errorf("parse: %w", err)
	}

	answer := &ChatResponse{Model: result.Model, TemperatureOmitted: omitted}
	answer.TokensIn, answer.TokensOut, answer.UsageKnown = reportedUsage(result.Usage.Input, result.Usage.Output)
	reason := ""
	if len(result.Choices) > 0 {
		answer.Content = result.Choices[0].Message.Content
		reason = result.Choices[0].FinishReason
		if result.Choices[0].Message.Refusal != "" {
			reason = "refusal"
		}
	}
	return completeText(answer, reason)
}

func (p *OpenAIProvider) ChatStream(ctx context.Context, model string, messages []Message, opts ChatOptions) (<-chan StreamChunk, error) {
	msgs := completionMessages(messages, opts.SystemPrompt)

	temp := opts.Temperature
	if temp == 0 && !opts.ExplicitTemperature {
		temp = 0.1
	}
	maxT := outputTokenBudget(opts.MaxTokens)

	build := func(o ChatOptions) map[string]interface{} {
		body := map[string]interface{}{
			"model": model, "messages": msgs,
			"stream": true,
		}
		p.applyChatOptions(body, model, temp, maxT, o)
		return body
	}
	resp, err := p.postChat(ctx, "/chat/completions", build, opts, 0, containsImage(messages))
	if err != nil {
		return nil, err
	}

	ch := make(chan StreamChunk, 64)
	go func() {
		defer close(ch)
		defer resp.Body.Close()
		body, envelope := streamBody(resp.Body)
		if envelope {
			sendChunk(ctx, ch, TerminalChunk(readCompletion(body, resp.temperatureOmitted)))
			return
		}
		scanner := bufio.NewScanner(body)
		scanner.Buffer(make([]byte, 4096), 2<<20)
		var full strings.Builder
		var finishReason string
		answer := &ChatResponse{TemperatureOmitted: resp.temperatureOmitted}
		complete := func(err error) {
			answer.Content = full.String()
			if err == nil {
				_, err = completeText(answer, finishReason)
			}
			sendChunk(ctx, ch, TerminalChunk(answer, err))
		}
		for scanner.Scan() {
			if ctx.Err() != nil {
				return
			}
			line := scanner.Text()
			if !strings.HasPrefix(line, "data:") {
				continue
			}
			data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
			if data == "[DONE]" {
				complete(nil)
				return
			}
			var chunk struct {
				Model string           `json:"model"`
				Usage *completionUsage `json:"usage"`
				Error *struct {
					Message string `json:"message"`
				} `json:"error"`
				Choices []struct {
					FinishReason string `json:"finish_reason"`
					Delta        struct {
						Refusal          string `json:"refusal"`
						Content          string `json:"content"`
						ReasoningContent string `json:"reasoning_content"`
					} `json:"delta"`
				} `json:"choices"`
			}
			if err := json.Unmarshal([]byte(data), &chunk); err != nil {
				complete(fmt.Errorf("invalid upstream stream event: %w", err))
				return
			}
			if chunk.Model != "" {
				answer.Model = chunk.Model
			}
			if chunk.Usage != nil {
				answer.TokensIn, answer.TokensOut, answer.UsageKnown = reportedUsage(chunk.Usage.Input, chunk.Usage.Output)
			}
			if chunk.Error != nil {
				complete(&UpstreamStreamError{Detail: truncateDetail(p.redact(chunk.Error.Message))})
				return
			}
			if len(chunk.Choices) == 0 {
				continue
			}
			choice := chunk.Choices[0]
			if choice.FinishReason != "" && finishProblem(finishReason) == "" {
				finishReason = choice.FinishReason
			}
			delta := choice.Delta
			if delta.Refusal != "" {
				finishReason = "refusal"
			}
			if delta.Content == "" && delta.ReasoningContent == "" {
				continue
			}
			full.WriteString(delta.Content)
			if !sendChunk(ctx, ch, StreamChunk{Token: delta.Content, ReasoningContent: delta.ReasoningContent}) {
				return
			}
		}
		complete(streamReadError(ctx, scanner.Err()))
	}()
	return ch, nil
}

func (p *OpenAIProvider) redact(message string) string {
	return RedactCredential(message, p.apiKey)
}
