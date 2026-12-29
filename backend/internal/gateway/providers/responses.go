package providers

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
)

// prefersResponses reports whether an upstream rejection means the model only
// accepts function tools over the Responses API.
func prefersResponses(detail string) bool {
	lower := strings.ToLower(detail)
	return strings.Contains(lower, "/v1/responses") || strings.Contains(lower, "reasoning_effort")
}

// chatToolsResponses runs one structured tool turn over /v1/responses. Some
// providers reject function tools on /chat/completions and only serve them
// here, so this path mirrors ChatTools without the chat-completions envelope.
func (p *OpenAIProvider) chatToolsResponses(ctx context.Context, model string, messages []ToolMessage, tools []ToolDefinition, opts ChatOptions) (*ToolResponse, error) {
	ctx, attempts := WithAttempts(ctx)
	input := responsesInput(messages, p.deepSeekProtocol)
	build := func(o ChatOptions) map[string]interface{} {
		body := map[string]interface{}{
			"model":             model,
			"input":             input,
			"tools":             responsesTools(tools),
			"tool_choice":       "auto",
			"max_output_tokens": outputTokenBudget(o.MaxTokens),
			"stream":            false,
		}
		if p.openAIEndpoint || (p.deepSeekProtocol && p.deepSeekEndpoint) {
			body["store"] = false
		}
		if o.TopP != nil {
			body["top_p"] = *o.TopP
		}
		if !o.OmitTemperature && (o.Temperature != 0 || o.ExplicitTemperature) {
			body["temperature"] = o.Temperature
		}
		p.applyDeepSeekThinking(body, o.Reasoning, true)
		return body
	}
	needsVision := toolMessagesHaveImages(messages)
	resp, err := p.postChat(ctx, "/responses", build, opts, toolRequestLimit(needsVision), needsVision)
	if err != nil {
		return nil, p.toolRequestError(err)
	}
	defer resp.Body.Close()
	raw, err := readToolResponse(resp.Body)
	if err != nil {
		return nil, err
	}
	var result struct {
		Model  string            `json:"model"`
		Status string            `json:"status"`
		Output []json.RawMessage `json:"output"`
		Usage  messageUsage      `json:"usage"`
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		return nil, fmt.Errorf("invalid structured model response")
	}
	reply := &ToolResponse{Model: result.Model, Attempts: attempts.Count(), Message: ToolMessage{Role: "assistant", responsesOutput: result.Output}}
	reply.TokensIn, reply.TokensOut, reply.UsageKnown = result.Usage.counts()
	problem := ""
	if result.Status != "" && result.Status != "completed" {
		problem = "incomplete"
	}
	var answer strings.Builder
	for _, rawItem := range result.Output {
		var item struct {
			Type      string `json:"type"`
			Status    string `json:"status"`
			CallID    string `json:"call_id"`
			Name      string `json:"name"`
			Arguments string `json:"arguments"`
			Content   []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		}
		if err := json.Unmarshal(rawItem, &item); err != nil {
			problem = "invalid_tool"
			continue
		}
		if item.Status != "" && item.Status != "completed" {
			problem = "incomplete"
		}
		switch item.Type {
		case "function_call":
			reply.Message.ToolCalls = append(reply.Message.ToolCalls, ToolCall{
				ID: item.CallID, Type: "function",
				Function: ToolFunction{Name: item.Name, Arguments: item.Arguments},
			})
		case "message":
			for _, part := range item.Content {
				if part.Type == "output_text" {
					answer.WriteString(part.Text)
				} else if part.Type == "refusal" {
					problem = "filtered"
				}
			}
		}
	}
	reply.Message.Content = strings.TrimSpace(answer.String())
	return reply.checked(problem)
}

// responsesInput maps the chat-shaped turn history onto Responses API items.
func responsesInput(messages []ToolMessage, deepSeek bool) []any {
	reasoningStart := 0
	if deepSeek {
		reasoningStart = activeUserTurn(messages)
	}
	items := make([]any, 0, len(messages))
	for i, message := range messages {
		if reasoning := message.reasoning(); deepSeek && reasoning != nil && i >= reasoningStart &&
			message.Role == "assistant" && len(message.responsesOutput) == 0 {
			// Chat Completions can fall back to Responses during the same turn.
			items = append(items, map[string]any{"type": "reasoning", "content": []map[string]string{
				{"type": "reasoning_text", "text": *reasoning},
			}})
		}
		images := message.imageURLs()
		switch {
		case len(message.responsesOutput) > 0:
			for _, item := range message.responsesOutput {
				if i < reasoningStart && isResponseReasoning(item) {
					continue
				}
				items = append(items, item)
			}
		case message.Role == "user" && len(images) > 0:
			parts := make([]map[string]string, 0, len(images)+1)
			if message.Content != "" {
				parts = append(parts, map[string]string{"type": "input_text", "text": message.Content})
			}
			for _, imageURL := range images {
				parts = append(parts, map[string]string{"type": "input_image", "image_url": imageURL, "detail": "high"})
			}
			items = append(items, map[string]any{"role": "user", "content": parts})
		case message.Role == "tool":
			items = append(items, map[string]interface{}{
				"type": "function_call_output", "call_id": message.ToolCallID, "output": message.Content,
			})
		case len(message.ToolCalls) > 0:
			if strings.TrimSpace(message.Content) != "" {
				items = append(items, map[string]interface{}{"role": "assistant", "content": message.Content})
			}
			for _, call := range message.ToolCalls {
				items = append(items, map[string]interface{}{
					"type": "function_call", "call_id": call.ID, "name": call.Function.Name, "arguments": call.Function.Arguments,
				})
			}
		default:
			role := message.Role
			if role == "" {
				role = "user"
			}
			items = append(items, map[string]interface{}{"role": role, "content": message.Content})
		}
	}
	return items
}

func isResponseReasoning(raw json.RawMessage) bool {
	var item struct {
		Type string `json:"type"`
	}
	return json.Unmarshal(raw, &item) == nil && item.Type == "reasoning"
}

// responsesTools flattens function definitions into the Responses API shape.
func responsesTools(tools []ToolDefinition) []map[string]interface{} {
	out := make([]map[string]interface{}, 0, len(tools))
	for _, tool := range tools {
		out = append(out, map[string]interface{}{
			"type":        "function",
			"name":        tool.Function.Name,
			"description": tool.Function.Description,
			"parameters":  json.RawMessage(tool.Function.Parameters),
		})
	}
	return out
}
