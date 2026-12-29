package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/noosphere/backend/internal/gateway"
	"github.com/noosphere/backend/internal/workspaces"
)

func teamFixture(t *testing.T, m *workspaces.Manager, handlers ...http.HandlerFunc) *gateway.Gateway {
	t.Helper()
	var connections []map[string]any
	for i, h := range handlers {
		s := httptest.NewServer(h)
		t.Cleanup(s.Close)
		connections = append(connections, map[string]any{"id": fmt.Sprintf("id/%d?#", i), "name": "same name", "type": "openai", "base_url": s.URL + "/prefix/v1", "model": fmt.Sprintf("model-%d", i), "enabled": true})
		if i == 0 {
			connections[i]["protocol_options"] = map[string]bool{"tools": false}
		} else if i == 1 {
			connections[i]["protocol_options"] = map[string]bool{"vision": true}
		}
	}
	config := filepath.Join(t.TempDir(), "models.yaml")
	raw, _ := json.Marshal(map[string]any{"default_model": "id/0?#", "providers": connections})
	if err := os.WriteFile(config, raw, 0600); err != nil {
		t.Fatal(err)
	}
	gw := gateway.New(config)
	gw.SetWorkspaceManager(m)
	registerAgentWorker(m, gw, nil, false)
	return gw
}
func teamReply(w http.ResponseWriter, body string) {
	json.NewEncoder(w).Encode(map[string]any{"model": "served-version", "choices": []any{map[string]any{"finish_reason": "stop", "message": map[string]string{"content": body}}}, "usage": map[string]int{"prompt_tokens": 71, "completion_tokens": 9, "total_tokens": 80}})
}
func teamInput(mode string) map[string]any {
	return map[string]any{"goal": "比较两份说明", "request_id": "unique-1", "engine_version": 2, "mode": "review", "model_id": "id/0?#", "session_id": "chat1", "collaboration": map[string]any{"version": 1, "local_only": true, "mode": mode, "roles": []map[string]any{{"model_id": "id/0?#", "duty": "统稿人", "materials": []string{}}, {"model_id": "id/1?#", "duty": "核对员", "materials": []string{}}}}}
}
func teamSubmit(m *workspaces.Manager, ws string, in map[string]any) (workspaces.Run, error) {
	raw, _ := json.Marshal(in)
	return m.Submit(ws, "agent", "协作", raw)
}
func teamWait(t *testing.T, m *workspaces.Manager, id string) workspaces.Run {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()
	for {
		r, err := m.Run(id)
		if err != nil {
			t.Fatal(err)
		}
		if r.Status != "running" && r.Status != "queued" {
			return r
		}
		select {
		case <-ctx.Done():
			t.Fatalf("stuck: %+v", r)
		case <-time.After(10 * time.Millisecond):
		}
	}
}
func teamManager(t *testing.T, db string) *workspaces.Manager {
	t.Helper()
	m, err := workspaces.Open(db)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { m.Close() })
	return m
}

func TestCollaborationTwoEndpoints(t *testing.T) {
	db := filepath.Join(t.TempDir(), "tasks.sqlite")
	m := teamManager(t, db)
	var calls atomic.Int32
	handler := func(i int) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			calls.Add(1)
			raw, _ := io.ReadAll(r.Body)
			body := string(raw)
			if !strings.Contains(r.URL.Path, "/prefix/v1/chat/completions") || !strings.Contains(body, fmt.Sprintf("model-%d", i)) || strings.Contains(body, "\"tools\"") {
				t.Errorf("wrong route %v %s", r.URL, body)
			}
			if i == 1 {
				if !strings.Contains(body, "核对员") || strings.Contains(body, "统稿人") {
					t.Errorf("wrong context %s", body)
				}
				teamReply(w, "专属线索 9527 [F99]")
			} else {
				if !strings.Contains(body, "统稿人") || !strings.Contains(body, "9527") || strings.Contains(body, "[F99]") {
					t.Errorf("wrong handoff %s", body)
				}
				teamReply(w, "结论 9527")
			}
		}
	}
	teamFixture(t, m, handler(0), handler(1))
	input := teamInput("research")
	run, err := teamSubmit(m, "local", input)
	if err != nil {
		t.Fatal(err)
	}
	done := teamWait(t, m, run.ID)
	if done.Status != "completed" || !strings.Contains(string(done.Result), "结论 9527") {
		t.Fatalf("%+v", done)
	}
	if duplicate, err := teamSubmit(m, "local", input); err != nil || duplicate.ID != done.ID {
		t.Fatalf("duplicate %v", err)
	}
	input["goal"] = "changed"
	if _, err := teamSubmit(m, "local", input); err == nil {
		t.Fatal("reused request id")
	}
	if id, _, err := m.SessionModel("local", "chat1"); err != nil || id != "id/0?#" || calls.Load() != 2 {
		t.Fatal("session changed or extra request", id, err, calls.Load())
	}
	m.Close()
	reopened := teamManager(t, db)
	saved, err := reopened.Run(run.ID)
	if err != nil || saved.Collaboration == nil || len(saved.Collaboration.Steps) != 2 || saved.Collaboration.Steps[1].Reported != "served-version" || saved.Collaboration.Tokens != 160 || string(saved.Result) != string(done.Result) {
		t.Fatalf("history: %v %+v", err, saved.Collaboration)
	}
}
