package core

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/noosphere/backend/internal/gateway/providers"
)

func TestLargeToolArgumentsAndFinalAnswer(t *testing.T) {
	root, draft := fixture(t)
	file := strings.Repeat("x", 40<<10)
	spec := strings.Repeat("y", 40<<10)
	answer := strings.Repeat("response ", 5000)
	encoded, _ := json.Marshal(map[string]string{"path": "long.txt", "content": file})
	times := 0
	model := func(ctx context.Context, messages []providers.ToolMessage, _ []providers.ToolDefinition) (*providers.ToolResponse, error) {
		times++
		if times == 1 {
			return reply("", call("long-write", "write_file", string(encoded)), call("large-artifact", "generate_artifact", `{"path":"report.docx","title":"`+spec+`"}`)), nil
		}
		if times == 2 {
			return reply(answer), nil
		}
		t.Fatal("unexpected extra model call")
		return nil, ctx.Err()
	}
	result, err := Execute(t.Context(), "write the two deliverables", model, draft, &memorySession{}, Options{
		ContextWindow: 262144,
		Generate: func(_ context.Context, raw json.RawMessage) (any, error) {
			if len(raw) <= 40<<10 {
				t.Error("artifact lost its large arguments")
			}
			return map[string]bool{"ok": true}, nil
		},
		Publish: func(_ context.Context, _ int64, _ string, check func() error) error { return check() },
	})
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(filepath.Join(root, "long.txt"))
	if err != nil || string(got) != file {
		t.Errorf("40 KiB write was not applied: %v (got %d bytes)", err, len(got))
	}
	if result.(map[string]any)["answer"] != answer {
		t.Fatal("long final answer was truncated")
	}
}

func TestOldDeepSeekCheckpointCompletesPendingToolBeforeStartingFreshHistory(t *testing.T) {
	_, draft := fixture(t)
	pending := call("legacy-write", "write_file", `{"path":"resume.txt","content":"legacy continuation"}`)
	raw, _ := json.Marshal(checkpoint{
		Version: 1, Mode: "review", BudgetUnits: 1, OriginalGoal: "Finish the workspace task", Seen: map[string]bool{pending.ID: true},
		History: []providers.ToolHistory{{Message: reply("", pending).Message}},
		Batch:   []providers.ToolCall{pending},
	})
	session := &memorySession{raw: raw}
	checked := false
	model := func(ctx context.Context, messages []providers.ToolMessage, _ []providers.ToolDefinition) (*providers.ToolResponse, error) {
		for _, message := range messages {
			if message.Role == "tool" || len(message.ToolCalls) != 0 {
				t.Error("legacy reasoning-less tool exchange leaked into the next request")
			}
			checked = checked || strings.Contains(message.Content, "Earlier observations") && strings.Contains(message.Content, "write_file")
		}
		data, err := draft.Read(ctx, "resume.txt", 0, 100)
		if err != nil || string(data) != "legacy continuation" {
			t.Fatalf("pending tool was not completed before starting a fresh request: %v", err)
		}
		return reply("pending work verified"), nil
	}
	_, err := Execute(t.Context(), "Finish the workspace task", model, draft, session, Options{Mode: "review", ResetToolHistoryOnSteer: true})
	waitFor(t, err, "waiting_approval")
	if !checked {
		t.Fatal("new model request was missing the summarized tool observation")
	}
}
