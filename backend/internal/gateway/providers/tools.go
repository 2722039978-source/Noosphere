package providers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
)

const (
	// Guards after model-aware compaction. The visual budget can fit three
	// original 8 MiB images after base64 encoding, plus a preview and text.
	maxToolRequestBytes       = 16 << 20
	maxToolVisionRequestBytes = 40 << 20
	maxToolResponseBytes      = 2 << 20
	MaxToolArgumentBytes      = 128 << 10
	MaxToolAnswerBytes        = 64 << 10
)

type FunctionDefinition struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	Parameters  json.RawMessage `json:"parameters"`
}
type ToolDefinition struct {
	Type     string             `json:"type"`
	Function FunctionDefinition `json:"function"`
}
type ToolFunction struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}
type ToolCall struct {
	ID       string       `json:"id"`
	Type     string       `json:"type"`
	Function ToolFunction `json:"function"`
	// ExtraContent carries provider-specific data that has to be echoed back on
	// the next turn (for example Gemini's thought_signature). It is preserved
	// verbatim so a provider that requires it keeps working.
	ExtraContent map[string]json.RawMessage `json:"extra_content,omitempty"`
}
type ToolMessage struct {
	Role       string     `json:"role"`
	Content    string     `json:"content,omitempty"`
	ToolCalls  []ToolCall `json:"tool_calls,omitempty"`
	ToolCallID string     `json:"tool_call_id,omitempty"`

	// Image data is resolved for each request and excluded from checkpoints.
	ImageURL  string   `json:"-"`
	ImageURLs []string `json:"-"`
	// InTurn marks a synthetic user message inside the current user turn.
	InTurn bool `json:"-"`
	// Only the provider transport and private checkpoints serialize reasoning.
	ReasoningContent string `json:"-"`
	reasoningPresent bool
	// Responses output belongs to the next request on the same transport.
	responsesOutput []json.RawMessage
}
type ToolResponse struct {
	Message    ToolMessage
	Model      string
	Attempts   int
	UsageKnown bool
	TokensIn   int
	TokensOut  int
}

// Optional capability: existing text-only providers are not coerced into tools.
type ToolProvider interface {
	ChatTools(context.Context, string, []ToolMessage, []ToolDefinition, ChatOptions) (*ToolResponse, error)
}

func (p *OpenAIProvider) ChatTools(ctx context.Context, model string, messages []ToolMessage, tools []ToolDefinition, opts ChatOptions) (*ToolResponse, error) {
	ctx, attempts := WithAttempts(ctx)
	if opts.SystemPrompt != "" {
		messages = append([]ToolMessage{{Role: "system", Content: opts.SystemPrompt}}, messages...)
	}
	if strings.EqualFold(opts.ToolTransport, "responses") || slices.ContainsFunc(messages, func(message ToolMessage) bool {
		return len(message.responsesOutput) > 0
	}) {
		return p.chatToolsResponses(ctx, model, messages, tools, opts)
	}
	maxTokens := outputTokenBudget(opts.MaxTokens)
	messagesOnWire := toolCompletionMessages(messages, p.deepSeekProtocol)
	temperature := opts.Temperature
	if temperature == 0 && !opts.ExplicitTemperature {
		temperature = 0.1
	}
	build := func(o ChatOptions) map[string]interface{} {
		body := map[string]interface{}{
			"model": model, "messages": messagesOnWire, "tools": tools,
			"tool_choice": "auto", "stream": false,
		}
		p.applyChatOptions(body, model, temperature, maxTokens, o)
		return body
	}
	needsVision := toolMessagesHaveImages(messages)
	resp, err := p.postChat(ctx, "/chat/completions", build, opts, toolRequestLimit(needsVision), needsVision)
	if err != nil {
		var upstream *UpstreamHTTPError
		if errors.As(err, &upstream) {
			// The upstream may only serve function tools over the Responses API.
			if opts.ToolTransport == "" && upstream.Status == 400 && prefersResponses(upstream.Detail) && attempts.Count() < MaxRequestAttempts {
				return p.chatToolsResponses(ctx, model, messages, tools, opts)
			}
		}
		return nil, p.toolRequestError(err)
	}
	defer resp.Body.Close()
	raw, err := readToolResponse(resp.Body)
	if err != nil {
		return nil, err
	}
	var result struct {
		Model   string `json:"model"`
		Choices []struct {
			Message      completionToolMessage `json:"message"`
			FinishReason string                `json:"finish_reason"`
		} `json:"choices"`
		Usage completionUsage `json:"usage"`
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		return nil, fmt.Errorf("invalid structured model response")
	}
	reply := &ToolResponse{Model: result.Model, Attempts: attempts.Count()}
	reply.TokensIn, reply.TokensOut, reply.UsageKnown = reportedUsage(result.Usage.Input, result.Usage.Output)
	if len(result.Choices) != 1 {
		return reply.checked("invalid_tool")
	}
	choice := result.Choices[0]
	reply.Message = choice.Message.ToolMessage
	reply.Message.Role = "assistant"
	if choice.Message.Refusal != "" {
		return reply.checked("filtered")
	}
	if choice.FinishReason != "" && choice.FinishReason != "stop" && !(choice.FinishReason == "tool_calls" && len(reply.Message.ToolCalls) > 0) {
		reason := finishProblem(choice.FinishReason)
		if reason == "" {
			reason = "incomplete"
		}
		return reply.checked(reason)
	}
	if p.deepSeekProtocol && choice.Message.Reasoning != nil {
		reply.Message.ReasoningContent = *choice.Message.Reasoning
		reply.Message.reasoningPresent = true
	}
	return reply.checked("")
}

// completionToolMessage exposes provider reasoning only on the model request.
type completionToolMessage struct {
	ToolMessage
	Refusal   string  `json:"refusal,omitempty"`
	Reasoning *string `json:"reasoning_content,omitempty"`
}

func (m ToolMessage) reasoning() *string {
	if m.reasoningPresent || m.ReasoningContent != "" {
		return &m.ReasoningContent
	}
	return nil
}

func (m ToolMessage) imageURLs() []string {
	if len(m.ImageURLs) > 0 {
		return m.ImageURLs
	}
	if m.ImageURL != "" {
		return []string{m.ImageURL}
	}
	return nil
}

func toolMessagesHaveImages(messages []ToolMessage) bool {
	return slices.ContainsFunc(messages, func(m ToolMessage) bool {
		return m.Role == "user" && (len(m.ImageURLs) > 0 || m.ImageURL != "")
	})
}

func toolRequestLimit(needsVision bool) int {
	if needsVision {
		return maxToolVisionRequestBytes
	}
	return maxToolRequestBytes
}

func (p *OpenAIProvider) toolRequestError(err error) error {
	var denied *sendCheckError
	if errors.As(err, &denied) {
		return denied
	}
	if errors.Is(err, context.Canceled) {
		return context.Canceled
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return context.DeadlineExceeded
	}
	var upstream *UpstreamHTTPError
	if !errors.As(err, &upstream) {
		return fmt.Errorf("tool request: %s", p.redact(err.Error()))
	}
	// An upstream error can echo the request, including attached pixels or
	// private reasoning. Preserve only the HTTP status and context signal.
	detail := strings.ToLower(upstream.Detail)
	if (upstream.Status == 400 || upstream.Status == 413 || upstream.Status == 422) && (strings.Contains(detail, "context_length_exceeded") || strings.Contains(detail, "context window") || strings.Contains(detail, "context length")) {
		return fmt.Errorf("structured tool request failed (HTTP %d) because the model context length was exceeded", upstream.Status)
	}
	return fmt.Errorf("structured tool request failed (HTTP %d). Check model tool support and configuration", upstream.Status)
}

func readToolResponse(r io.Reader) ([]byte, error) {
	raw, err := io.ReadAll(io.LimitReader(r, maxToolResponseBytes+1))
	if err != nil {
		return nil, err
	}
	if len(raw) > maxToolResponseBytes {
		return nil, fmt.Errorf("tool response exceeds 2 MiB")
	}
	return raw, nil
}

// Synthetic preview and host messages marked InTurn do not discard reasoning.
func activeUserTurn(messages []ToolMessage) int {
	for i := len(messages) - 1; i >= 0; i-- {
		if messages[i].Role == "user" && !messages[i].InTurn {
			return i
		}
	}
	return 0
}

func toolCompletionMessages(messages []ToolMessage, deepSeek bool) []any {
	out := make([]any, 0, len(messages))
	start := activeUserTurn(messages)
	for i, m := range messages {
		images := m.imageURLs()
		if m.Role == "user" && len(images) > 0 {
			out = append(out, completionMessages([]Message{{Role: m.Role, Content: m.Content, ImageURLs: images}}, "")[0])
		} else if deepSeek && i >= start && m.Role == "assistant" {
			out = append(out, completionToolMessage{ToolMessage: m, Reasoning: m.reasoning()})
		} else {
			out = append(out, m)
		}
	}
	return out
}

// validateToolMessage applies the same limits to both tool transports so a
// provider cannot return more than the agent loop is prepared to execute.
func validateToolMessage(message ToolMessage) error {
	if len(message.ToolCalls) > 12 {
		return fmt.Errorf("too many tool calls in one response")
	}
	seen := map[string]bool{}
	for _, call := range message.ToolCalls {
		if call.ID == "" || len(call.ID) > 128 || seen[call.ID] || call.Type != "function" || call.Function.Name == "" || len(call.Function.Name) > 64 || len(call.Function.Arguments) > MaxToolArgumentBytes || !json.Valid([]byte(call.Function.Arguments)) {
			return fmt.Errorf("invalid structured tool call")
		}
		seen[call.ID] = true
	}
	if len(message.ToolCalls) == 0 && strings.TrimSpace(message.Content) == "" {
		return fmt.Errorf("model returned neither answer nor tool calls")
	}
	if len(message.Content) > MaxToolAnswerBytes {
		return fmt.Errorf("model answer exceeds limit")
	}
	return nil
}

// ToolHistory is the private checkpoint format. Provider state belongs to the
// model transport and must never be projected onto the public event timeline.
type ToolHistory struct {
	Message          ToolMessage       `json:"message"`
	Responses        []json.RawMessage `json:"responses,omitempty"`
	ReasoningContent *string           `json:"reasoning_content,omitempty"`
	ReasoningTracked bool              `json:"reasoning_tracked,omitempty"`
	InTurn           bool              `json:"in_turn,omitempty"`
}

func CheckpointToolMessage(message ToolMessage) ToolHistory {
	record := ToolHistory{Message: message, Responses: message.responsesOutput, ReasoningContent: message.reasoning(), ReasoningTracked: message.Role == "assistant", InTurn: message.InTurn}
	record.Message.ImageURL, record.Message.ImageURLs = "", nil
	record.Message.InTurn = false
	record.Message.ReasoningContent, record.Message.reasoningPresent = "", false
	record.Message.responsesOutput = nil
	return record
}

// MissingLegacyReasoning identifies v1.1.0 Chat Completions tool calls for
// which the old checkpoint format did not save the provider's reasoning.
func (record ToolHistory) MissingLegacyReasoning() bool {
	return !record.ReasoningTracked && record.ReasoningContent == nil && len(record.Responses) == 0 &&
		record.Message.Role == "assistant" && len(record.Message.ToolCalls) > 0
}

func (record ToolHistory) Restore() ToolMessage {
	message := record.Message
	message.responsesOutput = record.Responses
	message.InTurn = record.InTurn
	if record.ReasoningContent != nil {
		message.ReasoningContent = *record.ReasoningContent
		message.reasoningPresent = true
	}
	return message
}
