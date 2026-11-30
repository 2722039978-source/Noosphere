package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/noosphere/backend/internal/gateway"
	"github.com/noosphere/backend/internal/workspaces"
)

func TestDeepSeekAgentVisionAndPrivateReasoningResume(t *testing.T) {
	const thought = "fixture model reasoning: stay private\nKeep exact whitespace. "
	const goalSuffix = "current-goal-end"
	const steer = "Please finish from the confirmed preview."
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			t.Errorf("unexpected model endpoint: %s", r.URL.Path)
		}
		var wire struct {
			Model     string `json:"model"`
			MaxTokens int    `json:"max_tokens"`
			Thinking  struct {
				Type string `json:"type"`
			} `json:"thinking"`
			Messages []struct {
				Role      string          `json:"role"`
				Content   json.RawMessage `json:"content"`
				Reasoning string          `json:"reasoning_content"`
			} `json:"messages"`
		}
		if err := json.NewDecoder(r.Body).Decode(&wire); err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if wire.Model != "deepseek-flash" || wire.Thinking.Type != "enabled" || wire.MaxTokens != 12288 {
			t.Errorf("wrong model options: name=%s thinking=%s max=%d", wire.Model, wire.Thinking.Type, wire.MaxTokens)
		}
		type part struct {
			Type  string `json:"type"`
			Text  string `json:"text"`
			Image struct {
				URL    string `json:"url"`
				Detail string `json:"detail"`
			} `json:"image_url"`
		}
		if len(wire.Messages) < 2 {
			t.Error("missing Agent user input")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		out := map[string]any{"content": "Verified vision"}
		switch n := calls.Add(1); n {
		case 1:
			var parts []part
			if err := json.Unmarshal(wire.Messages[1].Content, &parts); err != nil || len(parts) != 3 {
				t.Errorf("expected two original images in the initial user message, got %d parts: %v", len(parts), err)
			} else if !strings.HasPrefix(parts[0].Image.URL, "data:image/png;base64,") ||
				!strings.HasPrefix(parts[1].Image.URL, "data:image/png;base64,") ||
				parts[0].Image.Detail != "high" || parts[1].Image.Detail != "high" || !strings.Contains(parts[2].Text, goalSuffix) {
				t.Error("user text or high-detail original image lost")
			}
			out = map[string]any{
				"reasoning_content": thought,
				"tool_calls":        []any{map[string]any{"id": "present-call", "type": "function", "function": map[string]string{"name": "present", "arguments": "{\"path\":\"slide.png\"}"}}},
			}
		case 2:
			var parts []part
			last := wire.Messages[len(wire.Messages)-1]
			if last.Role != "user" || json.Unmarshal(last.Content, &parts) != nil || len(parts) != 2 ||
				!strings.HasPrefix(parts[0].Image.URL, "data:image/jpeg;base64,") || parts[0].Image.Detail != "high" {
				t.Error("DeepSeek Agent tool preview did not receive high-detail rendered pixels")
			}
			var thoughtRestored bool
			for _, item := range wire.Messages {
				thoughtRestored = thoughtRestored || item.Role == "assistant" && item.Reasoning == thought
			}
			if !thoughtRestored {
				t.Error("DeepSeek did not receive exact same-turn reasoning after SQLite reopen")
			}
			out = map[string]any{
				"reasoning_content": thought,
				"tool_calls":        []any{map[string]any{"id": "next-call", "type": "function", "function": map[string]string{"name": "list_files", "arguments": "{}"}}},
			}
		case 3:
			var content string
			last := wire.Messages[len(wire.Messages)-1]
			if last.Role != "user" || json.Unmarshal(last.Content, &content) != nil || content != steer {
				t.Error("steering was not treated as a new user turn")
			}
			for _, item := range wire.Messages {
				if item.Reasoning != "" || item.Role == "tool" {
					t.Error("earlier tool cycle was replayed into the new DeepSeek user turn")
				}
			}
		default:
			t.Errorf("unexpected model call %d", n)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": out}}})
	}))
	defer upstream.Close()

	dir := t.TempDir()
	configPath := filepath.Join(dir, "models.yaml")
	if err := os.WriteFile(configPath, []byte(fmt.Sprintf("providers:\n  - id: flash\n    type: deepseek\n    enabled: true\n    model: deepseek-flash\n    base_url: %s/v1\n    context_length: 262144\n    max_tokens: 12288\n    protocol_options: {reasoning: true}\n", upstream.URL)), 0600); err != nil {
		t.Fatal(err)
	}
	var manager *workspaces.Manager
	open := func() {
		var err error
		manager, err = workspaces.Open(filepath.Join(dir, "workspace.sqlite"))
		if err != nil {
			t.Fatal(err)
		}
		gw := gateway.New(configPath)
		gw.SetWorkspaceManager(manager)
		registerAgentWorker(manager, gw, nil, false)
	}
	open()
	defer func() { manager.Close() }()
	project := t.TempDir()
	ws, err := manager.OpenProject(project)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = manager.AgentGrant(ws.ID, &ws.ProjectBindingID); err != nil {
		t.Fatal(err)
	}
	img := image.NewRGBA(image.Rect(0, 0, 32, 16))
	img.Set(1, 1, color.RGBA{R: 255, A: 255})
	var pngData bytes.Buffer
	if err := png.Encode(&pngData, img); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(ws.ProjectPath, "slide.png"), pngData.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	manager.RegisterRoutes(mux)
	ids := []string{"fixture-image-a", "fixture-image-b"}
	for i, id := range ids {
		meta, _ := json.Marshal(map[string]any{"workspace_id": ws.ID, "session_id": "fixture-chat", "id": id, "project_path": ws.ProjectPath, "name": fmt.Sprintf("original-%d.png", i), "size": pngData.Len()})
		req := httptest.NewRequest(http.MethodPost, "/api/chat-attachments/stage", bytes.NewReader(pngData.Bytes()))
		req.Header.Set("X-Noosphere-Attachment", url.PathEscape(string(meta)))
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("stage: %d %s", rec.Code, rec.Body.String())
		}
	}
	input, _ := json.Marshal(map[string]any{
		"goal": strings.Repeat("recent ", 5600) + goalSuffix, "session_id": "fixture-chat", "model_id": "flash",
		"request_id": "fixture-submit", "engine_version": 2, "mode": "auto", "authorized_binding_id": ws.ProjectBindingID,
		"budget":          map[string]int{"model_calls": 1},
		"attachment_turn": workspaces.AttachmentTurn{MessageID: "fixture-message", IDs: ids, Question: goalSuffix},
	})
	run, err := manager.Submit(ws.ID, "agent", "Review a preview", input)
	if err != nil {
		t.Fatal(err)
	}
	wait := func(status string) workspaces.Run {
		t.Helper()
		deadline := time.Now().Add(12 * time.Second)
		for time.Now().Before(deadline) {
			got, err := manager.Run(run.ID)
			if err != nil {
				t.Fatal(err)
			}
			if got.Status != "queued" && got.Status != "running" {
				if got.Status != status {
					events, _ := manager.Events(run.ID, 0)
					last, _ := json.Marshal(events)
					t.Fatalf("wanted %s, got %s (%s): %s", status, got.Status, got.Error, last)
				}
				return got
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("Agent did not reach %s", status)
		return workspaces.Run{}
	}
	wait("budget_exhausted")
	private, err := manager.AgentCheckpoint(run.ID)
	if err != nil || !bytes.Contains(private, []byte("fixture model reasoning")) || bytes.Contains(private, []byte("data:image/")) {
		t.Fatal("private checkpoint missing reasoning or contains raw pixels", err)
	}
	manager.Close()
	open()
	if _, err := manager.ControlAgent(run.ID, ws.ID, workspaces.ControlRequest{Action: "extend", RequestID: "fixture-extend"}); err != nil {
		t.Fatal(err)
	}
	wait("budget_exhausted")
	if _, err := manager.ControlAgent(run.ID, ws.ID, workspaces.ControlRequest{Action: "steer", RequestID: "fixture-steer", Value: steer}); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.ControlAgent(run.ID, ws.ID, workspaces.ControlRequest{Action: "extend", RequestID: "fixture-next"}); err != nil {
		t.Fatal(err)
	}
	wait("completed")
	private, err = manager.AgentCheckpoint(run.ID)
	if err != nil || bytes.Contains(private, []byte("fixture model reasoning")) {
		t.Fatal("old reasoning remained in the active checkpoint after steering", err)
	}
	events, err := manager.Events(run.ID, 0)
	public, _ := json.Marshal(events)
	if err != nil || bytes.Contains(public, []byte("fixture model reasoning")) || bytes.Contains(public, []byte("data:image/")) {
		t.Fatal("public Agent events leaked private transport data", err)
	}
	if calls.Load() != 3 {
		t.Fatal("wrong model call count", calls.Load())
	}
}

func TestDeepSeekChatSeparatesVisibleAnswerAndReasoning(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			MaxTokens int `json:"max_tokens"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil || request.MaxTokens != 8192 {
			t.Errorf("default output token budget = %d, decode = %v", request.MaxTokens, err)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"private fixture thought\"}}]}\n\n")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Visible answer\"}}]}\n\n")
		io.WriteString(w, "data: [DONE]\n\n")
	}))
	defer upstream.Close()
	dir := t.TempDir()
	configPath := filepath.Join(dir, "models.yaml")
	if err := os.WriteFile(configPath, []byte(fmt.Sprintf("providers:\n  - id: flash\n    type: deepseek\n    enabled: true\n    model: deepseek-flash\n    base_url: %s/v1\n", upstream.URL)), 0600); err != nil {
		t.Fatal(err)
	}
	gw := gateway.New(configPath)
	manager, err := workspaces.Open(filepath.Join(dir, "workspace.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer manager.Close()
	gw.SetWorkspaceManager(manager)
	rec := httptest.NewRecorder()
	gw.HandleChatStream(rec, httptest.NewRequest(http.MethodPost, "/api/gateway/chat/stream", strings.NewReader(`{"workspace_id":"local","request_id":"chat-stream","messages":[{"role":"user","content":"test"}]}`)))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"reasoning_content":"private fixture thought","type":"reasoning"`) ||
		!strings.Contains(rec.Body.String(), `"content":"Visible answer","status":"completed","type":"done"`) {
		t.Errorf("reasoning was not forwarded as a separate SSE event: %d %s", rec.Code, rec.Body.String())
	}
	run, err := manager.Run("chat-stream")
	if err != nil || bytes.Contains(run.Result, []byte("private fixture thought")) {
		t.Fatal("public task result contains reasoning", err)
	}
}
