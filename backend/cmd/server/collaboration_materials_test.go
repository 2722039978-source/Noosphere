package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"image"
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

	"github.com/noosphere/backend/internal/knowledge"
	"github.com/noosphere/backend/internal/nebula/engine"
	"github.com/noosphere/backend/internal/workspaces"
)

type countingEmbedder struct{ calls atomic.Int32 }

func (*countingEmbedder) Dim() int { return 128 }
func (e *countingEmbedder) Embed(string) ([]float32, error) {
	e.calls.Add(1)
	vector := make([]float32, 128)
	vector[0] = 1
	return vector, nil
}

func TestCollaborationLocalMemoryAndSelectedCode(t *testing.T) {
	dir := t.TempDir()
	m := teamManager(t, filepath.Join(dir, "workspace.sqlite"))
	root := t.TempDir()
	ws, err := m.SaveWorkspace(workspaces.Workspace{Name: "workspace", ProjectPath: root})
	if err != nil {
		t.Fatal(err)
	}
	source := []byte("package main\nconst maxsize = 25\n")
	file := filepath.Join(root, "source.go")
	if err = os.WriteFile(file, source, 0600); err != nil {
		t.Fatal(err)
	}
	eng, err := engine.Open(engine.DefaultOptions(filepath.Join(dir, "knowledge")))
	if err != nil {
		t.Fatal(err)
	}
	defer eng.Close()
	embed := new(countingEmbedder)
	if err = eng.SetEmbedder(embed); err != nil {
		t.Fatal(err)
	}
	k := knowledge.New(m, eng)
	for _, status := range []string{"confirmed", "proposed"} {
		if _, err = k.Save(t.Context(), ws.ID, knowledge.Memory{Category: "decision", Content: "maxsize policy " + status, Status: status}); err != nil {
			t.Fatal(err)
		}
	}
	before := embed.calls.Load()
	var sent atomic.Int32
	handler := func(w http.ResponseWriter, r *http.Request) {
		sent.Add(1)
		body, _ := io.ReadAll(r.Body)
		text := string(body)
		if !strings.Contains(text, "maxsize = 25") || !strings.Contains(text, "maxsize policy confirmed") || strings.Contains(text, "maxsize policy proposed") {
			t.Errorf("incorrect knowledge scope: %s", text)
		}
		teamReply(w, "核对来源 [F1] [F2]")
	}
	gw := teamFixture(t, m, handler, handler)
	registerAgentWorker(m, gw, k, false)
	in := teamInput("research")
	in["goal"] = "maxsize policy"
	cfg := in["collaboration"].(map[string]any)
	cfg["project_binding_id"] = ws.ProjectBindingID
	cfg["sources"] = []any{map[string]any{"file": "source.go", "source_hash": fmt.Sprintf("%x", sha256.Sum256(source)), "start_line": 2, "end_line": 2}}
	for _, r := range cfg["roles"].([]map[string]any) {
		r["materials"] = []string{"sources", "memory"}
	}
	run, err := teamSubmit(m, ws.ID, in)
	if err != nil {
		t.Fatal(err)
	}
	done := teamWait(t, m, run.ID)
	if done.Status != "completed" || len(done.Collaboration.Citations) != 2 || embed.calls.Load() != before || sent.Load() != 2 {
		t.Fatalf("unexpected data access %+v %+v", done, done.Collaboration)
	}
	if err = os.WriteFile(file, []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	in["request_id"] = "changed"
	other, err := teamSubmit(m, ws.ID, in)
	if err != nil {
		t.Fatal(err)
	}
	if done = teamWait(t, m, other.ID); done.Status != "paused" || sent.Load() != 2 {
		t.Fatal("unapproved version sent", done)
	}
}

func TestCollaborationVisionReceivesPixelsOnlyOnce(t *testing.T) {
	m := teamManager(t, filepath.Join(t.TempDir(), "workspace.sqlite"))
	mux := http.NewServeMux()
	m.RegisterRoutes(mux)
	var pixel bytes.Buffer
	if err := png.Encode(&pixel, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("POST", "/api/chat-attachments/stage", &pixel)
	req.Header.Set("X-Noosphere-Attachment", url.PathEscape(`{"workspace_id":"local","session_id":"chat1","id":"pic","name":"pic.png"}`))
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatal(rec.Code, rec.Body.String())
	}
	var pixels atomic.Int32
	teamFixture(t, m, func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		if strings.Contains(string(raw), "base64,") || !strings.Contains(string(raw), "看到了像素") {
			t.Error("wrong text-only handoff")
		}
		teamReply(w, "图像是助手核对的 [F1]")
	}, func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		if strings.Contains(string(raw), "data:image/png;base64,") {
			pixels.Add(1)
		}
		teamReply(w, "看到了像素 [F1]")
	})
	in := teamInput("research")
	in["attachment_turn"] = map[string]any{"message_id": "picture", "ids": []string{"pic"}}
	cfg := in["collaboration"].(map[string]any)
	for _, r := range cfg["roles"].([]map[string]any) {
		r["materials"] = []string{"images"}
	}
	run, err := teamSubmit(m, "local", in)
	if err != nil {
		t.Fatal(err)
	}
	done := teamWait(t, m, run.ID)
	raw, _ := json.Marshal(done)
	if done.Status != "completed" || pixels.Load() != 1 || strings.Contains(string(raw), "base64,") {
		t.Fatal("image distribution", done)
	}
}
