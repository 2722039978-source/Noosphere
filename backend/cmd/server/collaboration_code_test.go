package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/noosphere/backend/internal/workspaces"
)

func teamTool(w http.ResponseWriter, i int, name string, args any) {
	raw, _ := json.Marshal(args)
	msg := map[string]any{"role": "assistant", "tool_calls": []any{map[string]any{"id": fmt.Sprintf("call%d", i), "type": "function", "function": map[string]string{"name": name, "arguments": string(raw)}}}}
	json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"finish_reason": "tool_calls", "message": msg}}})
}
func teamCodeInput(ws workspaces.Workspace) map[string]any {
	input := teamInput("code")
	input["goal"] = "修复配置边界并测试"
	input["authorized_binding_id"] = ws.ProjectBindingID
	config := input["collaboration"].(map[string]any)
	config["project_binding_id"] = ws.ProjectBindingID
	for _, r := range config["roles"].([]map[string]any) {
		r["materials"] = []string{"draft"}
	}
	return input
}

func TestCollaborationReviewBeforePublication(t *testing.T) {
	if runtime.GOOS != "windows" && runtime.GOOS != "linux" {
		t.Skip("needs v2 command sandbox")
	}
	m := teamManager(t, filepath.Join(t.TempDir(), "tasks.sqlite"))
	root := t.TempDir()
	ws, err := m.SaveWorkspace(workspaces.Workspace{Name: "temporary project", ProjectPath: root})
	if err != nil {
		t.Fatal(err)
	}
	var models, reviews atomic.Int32
	file := filepath.Join(root, "config.py")
	const initial = "value = 0\n"
	const first = "value = 1\n"
	const revised = "value = 2\n"
	if err = os.WriteFile(file, []byte(initial), 0600); err != nil {
		t.Fatal(err)
	}
	unchanged := func() {
		b, err := os.ReadFile(file)
		if err != nil || string(b) != initial {
			t.Errorf("premature publication %s %v", b, err)
		}
	}
	reviewer := func(w http.ResponseWriter, r *http.Request) {
		unchanged()
		raw, _ := io.ReadAll(r.Body)
		body := string(raw)
		if strings.Contains(body, `"tools"`) || !strings.Contains(body, "config.py") || !strings.Contains(body, "exit=0") || !strings.Contains(body, "@@") {
			t.Errorf("no verified diff or tools leaked: %s", body)
		}
		if reviews.Add(1) == 1 {
			if !strings.Contains(body, fmt.Sprintf("%x", sha256.Sum256([]byte(first)))) {
				t.Error("not bound to first hash")
			}
			teamReply(w, "REWORK\nconfig.py 遗漏双倍上限，改为 2 再测")
		} else {
			if !strings.Contains(body, fmt.Sprintf("%x", sha256.Sum256([]byte(revised)))) {
				t.Error("stale hash")
			}
			teamReply(w, "PASS\n已核对双倍上限及测试")
		}
	}
	executor := func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		body := string(raw)
		if !strings.Contains(body, `"tools"`) || strings.Contains(body, "deepseek_ocr") || strings.Contains(body, "fetch_dependency") {
			t.Error("executor scope")
		}
		i := int(models.Add(1))
		switch i {
		case 1:
			teamTool(w, i, "read_file", map[string]any{"path": "config.py"})
		case 2, 4, 7:
			teamTool(w, i, "run_command", map[string]any{"program": "python", "args": []string{"-I", "-c", "from pathlib import Path; assert 'value = 0' not in Path('config.py').read_text(); print('checked')"}, "cwd": ".", "verify": true})
		case 3, 6:
			content := first
			if i == 3 && !strings.Contains(body, `\"exit_code\":1`) {
				t.Errorf("first check was not red: %s", body[max(0, len(body)-900):])
			}
			if i == 6 {
				if !strings.Contains(body, "双倍上限") {
					t.Error("review not handed back")
				}
				content = revised
			}
			teamTool(w, i, "write_file", map[string]any{"path": "config.py", "content": content})
		case 5, 8:
			teamReply(w, "草稿与检查已准备")
		default:
			t.Error("unexpected executor replay", i)
			w.WriteHeader(400)
		}
	}
	teamFixture(t, m, reviewer, executor)
	input := teamCodeInput(ws)
	if _, err = teamSubmit(m, ws.ID, input); err == nil {
		t.Fatal("grant bypass")
	}
	if _, err = m.AgentGrant(ws.ID, &ws.ProjectBindingID); err != nil {
		t.Fatal(err)
	}
	run, err := teamSubmit(m, ws.ID, input)
	if err != nil {
		t.Fatal(err)
	}
	done := teamWait(t, m, run.ID)
	if done.Status != "waiting_approval" || reviews.Load() != 2 || models.Load() != 8 {
		t.Fatalf("expected review before publication: %s %s reviews=%d turns=%d steps=%+v", done.Status, done.Error, reviews.Load(), models.Load(), done.Collaboration.Steps)
	}
	unchanged()
	state, err := m.AgentState(run.ID, ws.ID)
	if err != nil || state.Approval == "" {
		t.Fatal("no digest", err)
	}
	if _, err = m.ControlAgent(run.ID, ws.ID, workspaces.ControlRequest{Action: "approve", RequestID: "bad", Expected: "stale"}); err == nil {
		t.Fatal("accepted wrong version")
	}
	if _, err = m.ControlAgent(run.ID, ws.ID, workspaces.ControlRequest{Action: "approve", RequestID: "yes", Expected: state.Approval}); err != nil {
		t.Fatal(err)
	}
	done = teamWait(t, m, run.ID)
	b, err := os.ReadFile(file)
	if err != nil || string(b) != revised || done.Status != "completed" || reviews.Load() != 2 || models.Load() != 8 || !strings.Contains(string(done.Result), "双倍上限") {
		t.Fatalf("delivery: %s %v %+v", b, err, done)
	}
	var result struct{ Digest string }
	json.Unmarshal(done.Result, &result)
	mux := http.NewServeMux()
	registerDeliveryRoutes(mux, m, false)
	request := httptest.NewRequest("POST", "/api/workspaces/"+ws.ID+"/runs/"+run.ID+"/control", strings.NewReader(fmt.Sprintf(`{"action":"undo","request_id":"undo1","expected":%q}`, result.Digest)))
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, request)
	if rec.Code != 200 {
		t.Fatal(rec.Body.String())
	}
	unchanged()
}
