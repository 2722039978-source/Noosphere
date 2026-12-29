package workspaces

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

// The rowid tie break matters when a burst of submissions shares the same
// timestamp. A new task arriving between two pages must not shift the cursor.
func TestTaskHistoryWithActivityAndInterleavedEvents(t *testing.T) {
	m, err := Open(filepath.Join(t.TempDir(), "runs.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	stamp := "2026-12-01T00:00:00Z"
	insert := func(id, kind, status string) {
		t.Helper()
		run := Run{ID: id, WorkspaceID: "local", Title: "task " + id, Kind: kind,
			Project: &RunProject{Path: "/project"}, CreatedAt: stamp, Status: status,
			Goal: "private goal", Result: json.RawMessage(`{"answer":"private answer"}`)}
		buf, _ := json.Marshal(run)
		if _, err := m.db.Exec("INSERT INTO runs(id,workspace_id,status,created_at,body) VALUES(?,'local',?,?,?)", id, status, stamp, buf); err != nil {
			t.Fatal(err)
		}
	}
	insert("older", "agent", "completed")
	insert("awaiting", "agent", "waiting_approval")
	insert("active", "index", "running")
	insert("conversation", "chat", "running")
	other, err := m.SaveWorkspace(Workspace{Name: "other"})
	if err != nil {
		t.Fatal(err)
	}
	foreign, _ := json.Marshal(Run{ID: "foreign", WorkspaceID: other.ID, Kind: "agent", Status: "waiting_approval"})
	if _, err = m.db.Exec("INSERT INTO runs(id,workspace_id,status,created_at,body) VALUES('foreign',?,'waiting_approval',?,?)", other.ID, stamp, foreign); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 102; i++ {
		insert(fmt.Sprintf("item%d", i), "agent", "completed")
	}
	pending := func(workspace string, runs []Run) map[string]map[string]int {
		if _, err := m.Workspace(workspace); err != nil { // Detect callback under Manager.mu.
			t.Fatal(err)
		}
		counts := make(map[string]map[string]int)
		for _, run := range runs {
			if run.ID == "older" || run.ID == "item90" {
				counts[run.ID] = map[string]int{"/project": 2}
			}
		}
		return counts
	}
	type page struct {
		Runs    []Run                     `json:"runs"`
		Next    string                    `json:"next_cursor"`
		Pending map[string]map[string]int `json:"pending_approvals"`
		Active  *page                     `json:"activity"`
	}
	mux := http.NewServeMux()
	m.RegisterRoutesWithApprovals(mux, pending, func(workspace string) []string {
		if _, err := m.Workspace(workspace); err != nil {
			t.Fatal(err)
		}
		return []string{"item90", "older", "older", "conversation", "foreign", "stale"}
	})
	get := func(query string, status int) page {
		t.Helper()
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/workspaces/local/runs?tasks_only=true&limit=100&"+query, nil))
		if rec.Code != status || strings.Contains(rec.Body.String(), "private") {
			t.Fatalf("response code %d or leaked data for %q", rec.Code, query)
		}
		var result page
		if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	first := get("summary=true", 200)
	if len(first.Runs) != 100 || first.Next != "item2" || len(first.Pending) != 1 || first.Pending["item90"]["/project"] != 2 {
		t.Fatalf("incorrect first page: %d, %s, %v", len(first.Runs), first.Next, first.Pending)
	}
	if first.Active == nil || len(first.Active.Runs) != 4 || first.Active.Pending["older"]["/project"] != 2 {
		t.Fatalf("off-page approvals or running tasks missing: %+v", first.Active)
	}
	for i, want := range []string{"item90", "active", "awaiting", "older"} {
		if got := first.Active.Runs[i].ID; got != want {
			t.Errorf("activity[%d] = %q, want %q", i, got, want)
		}
	}
	insert("newer", "agent", "completed")
	second := get("cursor="+first.Next, 200)
	if len(second.Runs) != 5 || second.Next != "" || second.Runs[4].ID != "older" || second.Active != nil ||
		len(second.Pending) != 1 || second.Pending["older"]["/project"] != 2 {
		t.Fatalf("incorrect second page: %+v", second)
	}
	get("cursor=conversation", 400)
	get("cursor=foreign", 400)
	refresh := get("summary=true", 200)
	if len(refresh.Runs) != 100 || refresh.Runs[0].ID != "newer" || refresh.Next != "item3" {
		t.Fatalf("incorrect refreshed page (%d, %s)", len(refresh.Runs), refresh.Next)
	}
	tx, err := m.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for i := 0; i < 405; i++ {
		for _, id := range []string{"active", "older"} {
			if err = writeEvent(tx, id, "test", fmt.Sprint(i), json.RawMessage("null")); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	var cursor int64
	count := 0
	for _, size := range []int{200, 200, 5} {
		events, err := m.Events("older", cursor)
		if err != nil || len(events) != size {
			t.Fatalf("events after %d: len=%d, err=%v", cursor, len(events), err)
		}
		for _, event := range events {
			if event.RunID != "older" || event.Seq != cursor+2 || event.Message != fmt.Sprint(count) {
				t.Fatalf("event %d: %+v", count, event)
			}
			cursor = event.Seq
			count++
		}
	}
}

func TestTaskActivityUsesSparseIndexAndPrimaryKeys(t *testing.T) {
	m, err := Open(filepath.Join(t.TempDir(), "runs.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	planFor := func(query string, args ...any) string {
		t.Helper()
		rows, err := m.db.Query("EXPLAIN QUERY PLAN "+query, args...)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		var plan strings.Builder
		for rows.Next() {
			var id, parent, unused int
			var line string
			if err := rows.Scan(&id, &parent, &unused, &line); err != nil {
				t.Fatal(err)
			}
			plan.WriteString(line + "\n")
		}
		if err = rows.Err(); err != nil {
			t.Fatal(err)
		}
		return plan.String()
	}
	activity := planFor(taskActivityQuery, "local", `["old"]`, "local")
	if strings.Contains(activity, "SCAN runs") || !strings.Contains(activity, "workspace_task_activity") {
		t.Fatalf("unindexed task activity lookup:\n%s", activity)
	}
	history := planFor(runPageQuery+" AND "+taskRow+runPageOrder, "local", 101)
	if strings.Contains(history, "SCAN runs") || !strings.Contains(history, "workspace_task_history") || strings.Contains(history, "TEMP B-TREE") {
		t.Fatalf("task history scans chats or sorts all ties:\n%s", history)
	}
}
