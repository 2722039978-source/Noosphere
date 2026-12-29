package main

import (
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

	"github.com/noosphere/backend/internal/workspaces"
)

func TestCollaborationRestartDeletionAndReselection(t *testing.T) {
	storage := t.TempDir()
	db := filepath.Join(storage, "workspace.sqlite")
	m := teamManager(t, db)
	var original, replacement, lead atomic.Int32
	g := teamFixture(t, m, func(w http.ResponseWriter, r *http.Request) {
		lead.Add(1)
		teamReply(w, "完成")
	}, func(w http.ResponseWriter, r *http.Request) {
		original.Add(1)
		http.Error(w, "timeout 429", 401)
	}, func(w http.ResponseWriter, r *http.Request) {
		replacement.Add(1)
		teamReply(w, "替补资料")
	})
	in := teamInput("research")
	run, err := teamSubmit(m, "local", in)
	if err != nil {
		t.Fatal(err)
	}
	if got := teamWait(t, m, run.ID); got.Status != "paused" || original.Load() != 1 || lead.Load() != 0 {
		t.Fatal("expected pause on HTTP 401", got)
	}
	m.Close()
	req := httptest.NewRequest("DELETE", "/api/gateway/models/unused", nil)
	req.SetPathValue("id", "id/1?#")
	rec := httptest.NewRecorder()
	g.HandleDeleteModel(rec, req)
	if rec.Code != 200 {
		t.Fatal(rec.Body.String())
	}
	reopened := teamManager(t, db)
	g.SetWorkspaceManager(reopened)
	registerAgentWorker(reopened, g, nil, false)
	changeTeam(t, reopened, run, "resume", "")
	paused := teamWait(t, reopened, run.ID)
	if paused.Status != "paused" || replacement.Load() != 0 || lead.Load() != 0 || original.Load() != 1 {
		t.Fatal("implicit fallback", paused)
	}
	for i, value := range []string{`{"index":0,"model_id":"id/2?#"}`, `{"index":1,"model_id":"id/0?#"}`, `{"index":1,"model_id":"id/2?#","expected_fingerprint":"outdated"}`} {
		if _, err := reopened.ControlAgent(run.ID, "local", workspaces.ControlRequest{Action: "rebind", RequestID: fmt.Sprintf("bad%d", i), Value: value}); err == nil {
			t.Fatal("bad rebind accepted")
		}
	}
	changeTeam(t, reopened, run, "rebind", `{"index":1,"model_id":"id/2?#"}`)
	changeTeam(t, reopened, run, "resume", "")
	done := teamWait(t, reopened, run.ID)
	if done.Status != "completed" || done.Collaboration.Revision != 2 || done.ModelID != "id/0?#" || replacement.Load() != 1 || lead.Load() != 1 || original.Load() != 1 {
		t.Fatalf("bad resume: %+v %+v", done, done.Collaboration)
	}
	if same, err := teamSubmit(reopened, "local", in); err != nil || same.ID != done.ID {
		t.Errorf("replaying original receipt after connection deletion must be idempotent: %v", err)
	}
	reopened.Close()
	if err = os.WriteFile(filepath.Join(storage, ".restored-agent-history"), []byte("1"), 0600); err != nil {
		t.Fatal(err)
	}
	restored := teamManager(t, db)
	old, err := restored.Run(run.ID)
	if err != nil || !old.Collaboration.History || string(done.Result) != string(old.Result) {
		t.Fatal("history projection", err, old)
	}
	if _, err = restored.ControlAgent(run.ID, "local", workspaces.ControlRequest{Action: "resume", RequestID: "from-backup"}); err == nil {
		t.Fatal("restored authorization")
	}
}

func TestCollaborationTwoParentsAndNoSessionSwitch(t *testing.T) {
	m := teamManager(t, filepath.Join(t.TempDir(), "tasks.sqlite"))
	var concurrent, peak atomic.Int32
	entered, release := make(chan struct{}, 2), make(chan struct{})
	teamFixture(t, m, func(w http.ResponseWriter, r *http.Request) { teamReply(w, "主控") }, func(w http.ResponseWriter, r *http.Request) {
		now := concurrent.Add(1)
		if now > peak.Load() {
			peak.Store(now)
		}
		entered <- struct{}{}
		<-release
		concurrent.Add(-1)
		teamReply(w, "分支")
	})
	var ids []string
	for _, id := range []string{"first", "second"} {
		in := teamInput("research")
		in["request_id"] = id
		run, err := teamSubmit(m, "local", in)
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, run.ID)
	}
	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		close(release)
		t.Fatal("queue deadlock")
	}
	err := m.SelectSessionModel("local", "chat1", "id/1?#")
	close(release)
	if err == nil {
		t.Fatal("changed running session")
	}
	for _, id := range ids {
		if done := teamWait(t, m, id); done.Status != "completed" {
			t.Fatal(done)
		}
	}
	if peak.Load() != 1 || len(entered) != 1 {
		t.Fatal("expected one local inference at a time")
	}
}

func TestCollaborationCrossDisciplineReject(t *testing.T) {
	m := teamManager(t, filepath.Join(t.TempDir(), "tasks.sqlite"))
	dir := t.TempDir()
	ws, err := m.SaveWorkspace(workspaces.Workspace{ProjectPath: dir, Name: "project"})
	if err != nil {
		t.Fatal(err)
	}
	var calls, knowledge, final atomic.Int32
	teamFixture(t, m, func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		if !strings.Contains(string(raw), "核对接口") || !strings.Contains(string(raw), "limit.txt") || strings.Contains(string(raw), `"tools"`) {
			t.Errorf("summary did not see actual diff and review")
		}
		final.Add(1)
		teamReply(w, "迁移说明草稿，等待核对。")
	}, func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		if !strings.Contains(string(raw), "迁移标记 v2-644") {
			t.Error("missing research")
		}
		if calls.Add(1) == 1 {
			teamTool(w, 1, "write_file", map[string]any{"path": "limit.txt", "content": "12"})
			return
		}
		teamReply(w, "修改完成，未测试")
	}, func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		if !strings.Contains(string(raw), "limit=12") || !strings.Contains(string(raw), "limit=7") || strings.Contains(string(raw), `"tools"`) {
			t.Error("research permissions")
		}
		if knowledge.Add(1) == 1 {
			teamReply(w, "迁移标记 v2-644 [F2]")
			return
		}
		teamReply(w, "HOLD\n核对接口，未完成必要测试")
	})
	in := teamCodeInput(ws)
	in["mode"] = "auto"
	cfg := in["collaboration"].(map[string]any)
	cfg["roles"] = append(cfg["roles"].([]map[string]any), map[string]any{"model_id": "id/2?#", "duty": "接口审校", "materials": []string{"draft"}})
	teamDocs(t, m, ws, in)
	if _, err = m.AgentGrant(ws.ID, &ws.ProjectBindingID); err != nil {
		t.Fatal(err)
	}
	run, err := teamSubmit(m, ws.ID, in)
	if err != nil {
		t.Fatal(err)
	}
	before := teamWait(t, m, run.ID)
	if before.Status != "waiting_approval" || final.Load() != 1 || knowledge.Load() != 2 || calls.Load() != 2 {
		t.Fatalf("expected human review: %+v %+v", before, before.Collaboration)
	}
	state, err := m.AgentState(run.ID, ws.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = m.ControlAgent(run.ID, ws.ID, workspaces.ControlRequest{Action: "reject", Expected: state.Approval, RequestID: "decline"}); err != nil {
		t.Fatal(err)
	}
	done := teamWait(t, m, run.ID)
	var result struct {
		Answer    string
		Published bool
		Declined  bool `json:"delivery_declined"`
	}
	if json.Unmarshal(done.Result, &result) != nil || result.Published || !result.Declined || !strings.Contains(result.Answer, "未发布草稿") || !strings.Contains(result.Answer, "迁移说明") {
		t.Fatal("declined draft", string(done.Result))
	}
	if _, err = os.Stat(filepath.Join(dir, "limit.txt")); !os.IsNotExist(err) {
		t.Fatal("published rejected draft")
	}
}
