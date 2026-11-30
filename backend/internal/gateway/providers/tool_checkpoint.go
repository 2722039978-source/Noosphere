package providers

import "encoding/json"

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
