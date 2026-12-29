package providers

import (
	"bufio"
	"fmt"
	"io"
	"strings"
)

// IncompleteError separates the recoverable, public answer from diagnostics.
// Nothing with executable tool arguments or private reasoning is carried here.
type IncompleteError struct {
	Reason  string
	Partial ChatResponse `json:"-"`
}

// Preserve a provider's actionable message for a direct call, but let task
// boundaries discard it because a relay may have echoed the input.
type UpstreamStreamError struct{ Detail string }

func (e *UpstreamStreamError) Error() string { return "upstream stream error: " + e.Detail }

func (e *IncompleteError) Error() string {
	switch e.Reason {
	case "empty":
		return "模型未返回答复正文，请检查输出预算或推理设置"
	case "budget":
		return "模型答复不完整，已达到输出或上下文上限"
	case "filtered":
		return "模型答复不完整，服务已过滤或拒绝生成"
	case "invalid_tool":
		return "模型返回的工具调用或答复格式无效，未执行任何新操作"
	default:
		return "模型答复不完整，服务没有正常结束本次生成"
	}
}

// Both tool transports fail closed. A failed turn can still report usage
// and public prose; callers must never receive a partial action or replay item.
func (reply *ToolResponse) checked(problem string) (*ToolResponse, error) {
	if problem == "" {
		if err := validateToolMessage(reply.Message); err == nil {
			return reply, nil
		}
		problem = "invalid_tool"
		if len(reply.Message.ToolCalls) == 0 && strings.TrimSpace(reply.Message.Content) == "" {
			problem = "empty"
		}
	}
	return nil, &IncompleteError{Reason: problem, Partial: ChatResponse{
		Content: reply.Message.Content, Model: reply.Model, TokensIn: reply.TokensIn, TokensOut: reply.TokensOut, UsageKnown: reply.UsageKnown,
	}}
}

// A missing marker is allowed on complete JSON responses from compatible
// services. A stream additionally requires its protocol's terminal frame.
func finishProblem(reason string) string {
	switch strings.ToLower(strings.TrimSpace(reason)) {
	case "", "stop", "end_turn", "stop_sequence":
		return ""
	case "length", "max_tokens", "max_output_tokens", "model_context_window_exceeded":
		return "budget"
	case "content_filter", "safety", "refusal", "recitation", "blocked", "blocklist", "prohibited_content", "spii":
		return "filtered"
	default:
		return "incomplete"
	}
}

func completeText(response *ChatResponse, reason string) (*ChatResponse, error) {
	problem := finishProblem(reason)
	if problem == "" && strings.TrimSpace(response.Content) == "" {
		problem = "empty"
	}
	if problem != "" {
		return response, &IncompleteError{Reason: problem, Partial: *response}
	}
	return response, nil
}

// TerminalChunk also adapts non-streaming transports without losing partial
// text on failure or replaying an authoritative final snapshot as a delta.
func TerminalChunk(response *ChatResponse, err error) StreamChunk {
	chunk := StreamChunk{Done: err == nil, Error: err}
	if response != nil {
		chunk.Content = response.Content
		chunk.Model = response.Model
		chunk.UsageKnown = response.UsageKnown
		chunk.TokensIn, chunk.TokensOut = response.TokensIn, response.TokensOut
		chunk.TemperatureOmitted = response.TemperatureOmitted
	}
	return chunk
}

func readChatBody(body io.Reader) ([]byte, error) {
	const limit = 4 << 20
	b, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil {
		return nil, fmt.Errorf("read: %w", err)
	}
	if len(b) > limit {
		return nil, fmt.Errorf("chat response exceeds 4 MiB")
	}
	return b, nil
}

// Some compatible endpoints ignore stream=true and return one complete JSON
// envelope. Reuse that response; never submit the prompt a second time.
func streamBody(body io.Reader) (*bufio.Reader, bool) {
	reader := bufio.NewReader(body)
	for {
		first, err := reader.Peek(1)
		if err != nil {
			return reader, false
		}
		switch first[0] {
		case ' ', '\t', '\r', '\n':
			_, _ = reader.Discard(1)
		default:
			return reader, first[0] == '{'
		}
	}
}

type completionUsage struct {
	Input  *int `json:"prompt_tokens"`
	Output *int `json:"completion_tokens"`
}
type messageUsage struct {
	Input       *int `json:"input_tokens"`
	Output      *int `json:"output_tokens"`
	CacheRead   int  `json:"cache_read_input_tokens"`
	CacheCreate int  `json:"cache_creation_input_tokens"`
}

// Pointer fields distinguish an omitted counter from a reported zero.
func reportedUsage(in, out *int) (int, int, bool) {
	counter := func(v *int) (int, bool) {
		if v == nil || *v < 0 || *v > 1<<30 {
			return 0, false
		}
		return *v, true
	}
	i, knownIn := counter(in)
	o, knownOut := counter(out)
	return i, o, knownIn && knownOut
}

func (usage messageUsage) counts() (int, int, bool) {
	in, out, ok := reportedUsage(usage.Input, usage.Output)
	if usage.CacheRead < 0 || usage.CacheRead > 1<<30 || usage.CacheCreate < 0 || usage.CacheCreate > 1<<30 {
		return in, out, false
	}
	return in + usage.CacheRead + usage.CacheCreate, out, ok
}
