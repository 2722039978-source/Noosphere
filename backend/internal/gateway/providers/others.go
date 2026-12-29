package providers

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// ---- Claude (Anthropic) Provider ----

func init() {
	Register("claude", NewClaude)
	Register("anthropic", NewClaude)
}

type ClaudeProvider struct {
	baseURL string
	apiKey  string
	client  *http.Client
}

func NewClaude(baseURL, apiKey string) (LLMProvider, error) {
	if baseURL == "" {
		baseURL = "https://api.anthropic.com/v1"
	}
	return &ClaudeProvider{
		baseURL: baseURL,
		apiKey:  apiKey,
		client:  &http.Client{Timeout: 120 * time.Second},
	}, nil
}

func (p *ClaudeProvider) Name() string { return "claude" }

// The attachment store supplies original images as data URLs. Native
// providers place the MIME type and the same base64 bytes in separate fields.
func nativeImageData(value string) (mime, data string, err error) {
	header, data, ok := strings.Cut(value, ",")
	mime, isData := strings.CutPrefix(header, "data:")
	mime, isBase64 := strings.CutSuffix(mime, ";base64")
	if !ok || !isData || !isBase64 || !strings.HasPrefix(mime, "image/") || data == "" {
		return "", "", fmt.Errorf("invalid inline image attachment")
	}
	return mime, data, nil
}

func claudeMessages(messages []Message) ([]map[string]any, error) {
	out := make([]map[string]any, 0, len(messages))
	for _, m := range messages {
		var content any = m.Content
		if len(m.ImageURLs) > 0 {
			parts := make([]map[string]any, 0, len(m.ImageURLs)+1)
			for _, imageURL := range m.ImageURLs {
				mime, data, err := nativeImageData(imageURL)
				if err != nil {
					return nil, err
				}
				parts = append(parts, map[string]any{
					"type":   "image",
					"source": map[string]string{"type": "base64", "media_type": mime, "data": data},
				})
			}
			if m.Content != "" {
				parts = append(parts, map[string]any{"type": "text", "text": m.Content})
			}
			content = parts
		}
		out = append(out, map[string]any{"role": m.Role, "content": content})
	}
	return out, nil
}

func (p *ClaudeProvider) Chat(ctx context.Context, model string, messages []Message, opts ChatOptions) (*ChatResponse, error) {
	// Build Anthropic Messages API format
	systemPrompt := opts.SystemPrompt
	anthropicMsgs, err := claudeMessages(messages)
	if err != nil {
		return nil, err
	}

	temp := opts.Temperature
	if temp == 0 && !opts.ExplicitTemperature {
		temp = 0.1
	}
	maxT := outputTokenBudget(opts.MaxTokens)

	body := map[string]interface{}{
		"model":      model,
		"messages":   anthropicMsgs,
		"max_tokens": maxT,
	}
	if opts.TopP != nil {
		body["top_p"] = *opts.TopP
	}
	if !opts.OmitTemperature {
		body["temperature"] = temp
	}
	if systemPrompt != "" {
		body["system"] = systemPrompt
	}

	jsonBody, _ := json.Marshal(body)
	url := strings.TrimRight(p.baseURL, "/") + "/messages"
	req, err := http.NewRequestWithContext(ctx, "POST", url, bytes.NewReader(jsonBody))
	if err != nil {
		return nil, fmt.Errorf("request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-api-key", p.apiKey)
	req.Header.Set("anthropic-version", "2023-06-01")

	resp, err := sendChatRequest(p.client, req)
	if err != nil {
		return nil, fmt.Errorf("fetch: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		respBody, _ := io.ReadAll(io.LimitReader(resp.Body, 8192))
		return nil, &UpstreamHTTPError{Status: resp.StatusCode, Detail: truncateDetail(RedactCredential(string(respBody), p.apiKey))}
	}
	return readClaude(resp.Body, opts.OmitTemperature)
}

func readClaude(body io.Reader, omitted bool) (*ChatResponse, error) {
	respBody, err := readChatBody(body)
	if err != nil {
		return nil, err
	}

	var result struct {
		Model      string `json:"model"`
		StopReason string `json:"stop_reason"`
		Content    []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
		Usage messageUsage `json:"usage"`
	}
	if err := json.Unmarshal(respBody, &result); err != nil {
		return nil, fmt.Errorf("parse: %w", err)
	}

	var content strings.Builder
	for _, block := range result.Content {
		if block.Type == "text" || block.Type == "" {
			content.WriteString(block.Text)
		}
	}
	answer := &ChatResponse{
		Content:            content.String(),
		Model:              result.Model,
		TemperatureOmitted: omitted,
	}
	answer.TokensIn, answer.TokensOut, answer.UsageKnown = result.Usage.counts()
	return completeText(answer, result.StopReason)
}

func (p *ClaudeProvider) ChatStream(ctx context.Context, model string, messages []Message, opts ChatOptions) (<-chan StreamChunk, error) {
	// Build streaming request with stream: true
	systemPrompt := opts.SystemPrompt
	anthropicMsgs, err := claudeMessages(messages)
	if err != nil {
		return nil, err
	}

	temp := opts.Temperature
	if temp == 0 && !opts.ExplicitTemperature {
		temp = 0.1
	}
	maxT := outputTokenBudget(opts.MaxTokens)

	body := map[string]interface{}{
		"model":      model,
		"messages":   anthropicMsgs,
		"max_tokens": maxT,
		"stream":     true,
	}
	if opts.TopP != nil {
		body["top_p"] = *opts.TopP
	}
	if !opts.OmitTemperature {
		body["temperature"] = temp
	}
	if systemPrompt != "" {
		body["system"] = systemPrompt
	}

	jsonBody, _ := json.Marshal(body)
	url := strings.TrimRight(p.baseURL, "/") + "/messages"
	req, err := http.NewRequestWithContext(ctx, "POST", url, bytes.NewReader(jsonBody))
	if err != nil {
		return nil, fmt.Errorf("request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-api-key", p.apiKey)
	req.Header.Set("anthropic-version", "2023-06-01")

	resp, err := sendChatRequest(streamingClient(p.client), req)
	if err != nil {
		return nil, fmt.Errorf("fetch: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		resp.Body.Close()
		return nil, &UpstreamHTTPError{Status: resp.StatusCode, Detail: truncateDetail(RedactCredential(string(b), p.apiKey))}
	}

	ch := make(chan StreamChunk, 64)
	go func() {
		defer close(ch)
		defer resp.Body.Close()
		body, envelope := streamBody(resp.Body)
		if envelope {
			sendChunk(ctx, ch, TerminalChunk(readClaude(body, opts.OmitTemperature)))
			return
		}
		scanner := bufio.NewScanner(body)
		scanner.Buffer(make([]byte, 4096), 2<<20)
		var full strings.Builder
		var reason string
		var usage messageUsage
		answer := &ChatResponse{TemperatureOmitted: opts.OmitTemperature}
		complete := func(err error) {
			answer.Content = full.String()
			answer.TokensIn, answer.TokensOut, answer.UsageKnown = usage.counts()
			if err == nil {
				_, err = completeText(answer, reason)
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
			// Anthropic SSE format: {"type":"content_block_delta","delta":{"type":"text_delta","text":"..."}}
			var event struct {
				Type    string `json:"type"`
				Message struct {
					Model string       `json:"model"`
					Usage messageUsage `json:"usage"`
				} `json:"message"`
				Usage messageUsage `json:"usage"`
				Error struct {
					Message string `json:"message"`
				} `json:"error"`
				Delta struct {
					StopReason string `json:"stop_reason"`
					Type       string `json:"type"`
					Text       string `json:"text"`
				} `json:"delta"`
			}
			if err := json.Unmarshal([]byte(data), &event); err != nil {
				complete(fmt.Errorf("invalid upstream stream event: %w", err))
				return
			}
			if event.Type == "message_start" {
				answer.Model = event.Message.Model
				usage = event.Message.Usage
				// message_start's output count is provisional.
				usage.Output = nil
			}
			if event.Type == "message_delta" {
				if event.Delta.StopReason != "" && finishProblem(reason) == "" {
					reason = event.Delta.StopReason
				}
				if event.Usage.Output != nil {
					usage.Output = event.Usage.Output
				}
				if event.Usage.Input != nil {
					usage.Input = event.Usage.Input
				}
			}
			if event.Type == "message_stop" {
				complete(nil)
				return
			}
			if event.Type == "error" {
				complete(&UpstreamStreamError{Detail: truncateDetail(RedactCredential(event.Error.Message, p.apiKey))})
				return
			}
			if event.Type != "content_block_delta" || (event.Delta.Type != "" && event.Delta.Type != "text_delta") {
				continue
			}
			token := event.Delta.Text
			if token == "" {
				continue
			}
			full.WriteString(token)
			if !sendChunk(ctx, ch, StreamChunk{Token: token}) {
				return
			}
		}
		complete(streamReadError(ctx, scanner.Err()))
	}()
	return ch, nil
}

// ---- Gemini (Google) Provider ----

func init() {
	Register("gemini", NewGemini)
	Register("google", NewGemini)
}

type GeminiProvider struct {
	baseURL string
	apiKey  string
	client  *http.Client
}

func NewGemini(baseURL, apiKey string) (LLMProvider, error) {
	if baseURL == "" {
		baseURL = "https://generativelanguage.googleapis.com/v1beta"
	}
	return &GeminiProvider{
		baseURL: baseURL,
		apiKey:  apiKey,
		client:  &http.Client{Timeout: 120 * time.Second},
	}, nil
}

func (p *GeminiProvider) Name() string { return "gemini" }

func (p *GeminiProvider) Chat(ctx context.Context, model string, messages []Message, opts ChatOptions) (*ChatResponse, error) {
	// Build Gemini generateContent format
	contents := make([]map[string]interface{}, 0)
	for _, m := range messages {
		role := m.Role
		if role == "assistant" {
			role = "model"
		}
		parts := make([]map[string]any, 0, len(m.ImageURLs)+1)
		if m.Content != "" || len(m.ImageURLs) == 0 {
			parts = append(parts, map[string]any{"text": m.Content})
		}
		for _, imageURL := range m.ImageURLs {
			mime, data, err := nativeImageData(imageURL)
			if err != nil {
				return nil, err
			}
			parts = append(parts, map[string]any{"inlineData": map[string]string{"mimeType": mime, "data": data}})
		}
		contents = append(contents, map[string]any{"role": role, "parts": parts})
	}

	temp := opts.Temperature
	if temp == 0 && !opts.ExplicitTemperature {
		temp = 0.1
	}
	maxT := outputTokenBudget(opts.MaxTokens)

	generationConfig := map[string]interface{}{"maxOutputTokens": maxT}
	if opts.TopP != nil {
		generationConfig["topP"] = *opts.TopP
	}
	if !opts.OmitTemperature {
		generationConfig["temperature"] = temp
	}
	body := map[string]interface{}{
		"contents":         contents,
		"generationConfig": generationConfig,
	}
	if opts.SystemPrompt != "" {
		body["systemInstruction"] = map[string]any{"parts": []map[string]string{{"text": opts.SystemPrompt}}}
	}

	jsonBody, _ := json.Marshal(body)
	url := GeminiGenerateURL(p.baseURL, model)

	req, err := http.NewRequestWithContext(ctx, "POST", url, bytes.NewReader(jsonBody))
	if err != nil {
		return nil, fmt.Errorf("request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	if p.apiKey != "" {
		req.Header.Set("x-goog-api-key", p.apiKey)
	}

	resp, err := sendChatRequest(p.client, req)
	if err != nil {
		return nil, fmt.Errorf("fetch: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		respBody, _ := io.ReadAll(io.LimitReader(resp.Body, 8192))
		return nil, &UpstreamHTTPError{Status: resp.StatusCode, Detail: truncateDetail(RedactCredential(string(respBody), p.apiKey))}
	}
	respBody, err := readChatBody(resp.Body)
	if err != nil {
		return nil, err
	}

	var result struct {
		ModelVersion   string `json:"modelVersion"`
		PromptFeedback struct {
			BlockReason string `json:"blockReason"`
		} `json:"promptFeedback"`
		Candidates []struct {
			FinishReason  string `json:"finishReason"`
			SafetyRatings []struct {
				Blocked bool `json:"blocked"`
			} `json:"safetyRatings"`
			Content struct {
				Parts []struct {
					Text    string `json:"text"`
					Thought bool   `json:"thought"`
				} `json:"parts"`
			} `json:"content"`
		} `json:"candidates"`
		UsageMetadata struct {
			PromptTokenCount     *int `json:"promptTokenCount"`
			CandidatesTokenCount *int `json:"candidatesTokenCount"`
			ThoughtsTokenCount   int  `json:"thoughtsTokenCount"`
		} `json:"usageMetadata"`
	}
	if err := json.Unmarshal(respBody, &result); err != nil {
		return nil, fmt.Errorf("parse: %w", err)
	}

	var content strings.Builder
	reason := ""
	if len(result.Candidates) > 0 {
		reason = result.Candidates[0].FinishReason
		for _, rating := range result.Candidates[0].SafetyRatings {
			if rating.Blocked {
				reason = "blocked"
				break
			}
		}
		for _, part := range result.Candidates[0].Content.Parts {
			if !part.Thought {
				content.WriteString(part.Text)
			}
		}
	}
	if result.PromptFeedback.BlockReason != "" && result.PromptFeedback.BlockReason != "BLOCK_REASON_UNSPECIFIED" {
		reason = "blocked"
	}
	answer := &ChatResponse{
		Content:            content.String(),
		Model:              result.ModelVersion,
		TemperatureOmitted: opts.OmitTemperature,
	}
	usage := result.UsageMetadata
	answer.TokensIn, answer.TokensOut, answer.UsageKnown = reportedUsage(usage.PromptTokenCount, usage.CandidatesTokenCount)
	if answer.UsageKnown && usage.ThoughtsTokenCount > 0 && usage.ThoughtsTokenCount <= 1<<30 {
		answer.TokensOut += usage.ThoughtsTokenCount
	}
	return completeText(answer, reason)
}

func (p *GeminiProvider) ChatStream(ctx context.Context, model string, messages []Message, opts ChatOptions) (<-chan StreamChunk, error) {
	ch := make(chan StreamChunk, 1)
	go func() {
		defer close(ch)
		// Gemini streaming not yet implemented - fall back to non-streaming
		resp, err := p.Chat(ctx, model, messages, opts)
		// The fallback's single terminal frame carries the full answer.
		sendChunk(ctx, ch, TerminalChunk(resp, err))
	}()
	return ch, nil
}
