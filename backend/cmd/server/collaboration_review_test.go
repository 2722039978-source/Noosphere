package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/noosphere/backend/internal/workspaces"
)

func TestCollaborationReviewFences(t *testing.T) {
	for _, scenario := range []string{"steer", "edit", "stop", "auto", "malformed", "stale-approval"} {
		t.Run(scenario, func(t *testing.T) {
			m := teamManager(t, filepath.Join(t.TempDir(), "tasks.sqlite"))
			dir := t.TempDir()
			file := filepath.Join(dir, "answer.txt")
			ws, err := m.SaveWorkspace(workspaces.Workspace{Name: "work", ProjectPath: dir})
			if err != nil {
				t.Fatal(err)
			}
			var reviews, turns atomic.Int32
			entered, release := make(chan struct{}), make(chan struct{})
			teamFixture(t, m, func(w http.ResponseWriter, r *http.Request) {
				n := reviews.Add(1)
				if n == 1 && (scenario == "stop" || scenario == "steer") {
					close(entered)
					<-release
				}
				if scenario == "malformed" {
					teamReply(w, "Looks fine to me, do publish.")
					return
				}
				if n == 1 && scenario == "steer" {
					teamReply(w, "PASS\n过期建议")
					return
				}
				teamReply(w, "PASS\n核验说明")
			}, func(w http.ResponseWriter, r *http.Request) {
				n := int(turns.Add(1))
				raw, _ := io.ReadAll(r.Body)
				if n == 1 {
					teamTool(w, n, "write_file", map[string]any{"path": "answer.txt", "content": "v1"})
					return
				}
				if n == 3 && scenario != "edit" {
					if !strings.Contains(string(raw), "更新说明") {
						t.Error("missing steering")
					}
					teamTool(w, n, "write_file", map[string]any{"path": "answer.txt", "content": "v2"})
					return
				}
				teamReply(w, "ready")
			})
			if _, err = m.AgentGrant(ws.ID, &ws.ProjectBindingID); err != nil {
				t.Fatal(err)
			}
			in := teamCodeInput(ws)
			if scenario == "auto" || scenario == "malformed" || scenario == "stop" {
				in["mode"] = "auto"
			}
			run, err := teamSubmit(m, ws.ID, in)
			if err != nil {
				t.Fatal(err)
			}
			if scenario == "stop" || scenario == "steer" {
				select {
				case <-entered:
				case <-time.After(10 * time.Second):
					close(release)
					t.Fatal("review blocked")
				}
				if scenario == "stop" {
					_, err = m.Cancel(run.ID)
				} else {
					_, err = m.ControlAgent(run.ID, ws.ID, workspaces.ControlRequest{Action: "steer", Value: "更新说明", RequestID: "advance"})
				}
				close(release)
				if err != nil {
					t.Fatal(err)
				}
			}
			result := teamWait(t, m, run.ID)
			if scenario == "auto" {
				b, err := os.ReadFile(file)
				if err != nil || string(b) != "v1" || result.Status != "completed" {
					t.Fatal("auto delivery", err, result)
				}
				return
			}
			if _, err = os.Stat(file); !os.IsNotExist(err) {
				t.Fatal("not allowed to publish")
			}
			if scenario == "stop" {
				if result.Status != "cancelled" {
					t.Fatal("cancel not observed")
				}
				return
			}
			if result.Status != "waiting_approval" {
				t.Fatal("automatically bypassed review", result)
			}
			state, err := m.AgentState(run.ID, ws.ID)
			if err != nil || len(state.Approval) != 64 {
				t.Fatal("missing approval", err)
			}
			old := state.Approval
			approve := func(request string) error {
				_, err := m.ControlAgent(run.ID, ws.ID, workspaces.ControlRequest{Action: "approve", RequestID: request, Expected: old})
				return err
			}
			switch scenario {
			case "edit":
				if err = os.WriteFile(file, []byte("manual"), 0600); err != nil {
					t.Fatal(err)
				}
				if err = approve("first"); err != nil {
					t.Fatal(err)
				}
				after := teamWait(t, m, run.ID)
				raw, err := os.ReadFile(file)
				if err != nil || string(raw) != "manual" || strings.Contains(string(after.Result), `"published":true`) {
					t.Fatal("overwrote user edit", after)
				}
			case "stale-approval":
				changeTeam(t, m, run, "steer", "更新说明")
				if again := teamWait(t, m, run.ID); again.Status != "waiting_approval" {
					t.Fatal("stale decision", again)
				}
				next, err := m.AgentState(run.ID, ws.ID)
				if err != nil || next.Approval == old || approve("second") == nil {
					t.Fatal("old approval was reused")
				}
			case "steer":
				if reviews.Load() != 2 || turns.Load() != 4 {
					t.Fatal("no re-review", reviews.Load(), turns.Load())
				}
				if err = approve("new"); err != nil {
					t.Fatal(err)
				}
				done := teamWait(t, m, run.ID)
				b, err := os.ReadFile(file)
				if err != nil || string(b) != "v2" || strings.Contains(string(done.Result), "过期建议") {
					t.Fatal("wrong draft", done, err)
				}
			}
			raw, _ := json.Marshal(result.Collaboration)
			if strings.Contains(string(raw), "reasoning_content") {
				t.Fatalf("private reasoning in %s", fmt.Sprint(scenario))
			}
		})
	}
}
