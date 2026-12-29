package agent

import (
	"path/filepath"
	"reflect"
	"testing"

	"github.com/noosphere/backend/internal/workspaces"
)

func TestPendingCountsOnlyIncludePageAndMatchingProject(t *testing.T) {
	s := &Actions{items: map[string]Action{}}
	for id, a := range []Action{
		{WorkspaceID: "w", RunID: "a", Root: "/project", Status: "pending"},
		{WorkspaceID: "w", RunID: "a", Root: "/project", Status: "pending"},
		{WorkspaceID: "w", RunID: "a", Root: "/project", Status: "rejected"},
		{WorkspaceID: "w", RunID: "a", Root: "/project", Status: "pending", RestoredHistory: true},
		{WorkspaceID: "other", RunID: "a", Root: "/project", Status: "pending"},
		{WorkspaceID: "w", RunID: "offpage", Root: "/project", Status: "pending"},
		{WorkspaceID: "w", RunID: "a", Root: "/wrong", Status: "pending"},
		{WorkspaceID: "w", RunID: "b", Root: "/project", Status: "pending"},
		{WorkspaceID: "w", RunID: "legacy", Root: "/previous", Status: "pending"},
	} {
		s.items[string(rune('a'+id))] = a
	}
	runs := []workspaces.Run{
		{ID: "a", WorkspaceID: "w", Kind: "agent", Project: &workspaces.RunProject{Path: "/project"}},
		{ID: "b", WorkspaceID: "w", Kind: "index"},
		{ID: "legacy", WorkspaceID: "w", Kind: "agent"},
	}
	want := map[string]map[string]int{"a": {"/project": 2}, "legacy": {"/previous": 1}}
	if got := s.PendingCounts("w", runs); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %#v, want %#v", got, want)
	}
	if got := s.PendingCounts("w", nil); got == nil || len(got) != 0 {
		t.Fatalf("expected an empty summary, got %#v", got)
	}
}

func TestPendingBadgesExcludeCancelledAndReboundProposals(t *testing.T) {
	manager, err := workspaces.Open(filepath.Join(t.TempDir(), "workspace.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer manager.Close()
	ws, err := manager.OpenProject(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s := &Actions{manager: manager, items: map[string]Action{
		"a": {ID: "a", WorkspaceID: ws.ID, RunID: "run", Root: ws.ProjectPath, ProjectID: ws.ProjectID,
			ProjectBindingID: ws.ProjectBindingID, Status: "pending"},
	}}
	run := workspaces.Run{ID: "run", WorkspaceID: ws.ID, Kind: "agent",
		Project: &workspaces.RunProject{Path: ws.ProjectPath, ID: ws.ProjectID}, Status: "completed"}
	summary := func() map[string]map[string]int { return s.PendingCounts(ws.ID, []workspaces.Run{run}) }
	if got := summary(); got["run"][ws.ProjectPath] != 1 {
		t.Fatalf("current proposal missing: %v", got)
	}
	for _, state := range []string{"failed", "cancelled", "interrupted"} {
		run.Status = state
		if got := summary(); len(got) != 0 {
			t.Errorf("%s proposal contributes a pending badge: %v", state, got)
		}
	}
	run.Status = "completed"
	unbound := ws
	unbound.ProjectPath = ""
	if _, err = manager.SaveWorkspace(unbound); err != nil {
		t.Fatal(err)
	}
	if _, err = manager.SaveWorkspace(ws); err != nil {
		t.Fatal(err)
	}
	if got := summary(); len(got) != 0 {
		t.Errorf("reusing the same path revived an old pending badge: %v", got)
	}
	if got := s.PendingRunIDs(ws.ID); len(got) != 0 {
		t.Errorf("old project binding still returned in activity: %v", got)
	}
	items := s.List(ws.ID, run.ID)
	if len(items) != 1 || items[0].BlockedReason == "" {
		t.Fatal("history no longer shows the blocked proposal")
	}
}

func TestApprovalIndexFollowsJournalAndIgnoresRestoredGrants(t *testing.T) {
	dir := t.TempDir()
	s, err := OpenActions(dir, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	runs := []workspaces.Run{{ID: "run", WorkspaceID: "ws", Kind: "agent", Project: &workspaces.RunProject{Path: "current"}}}
	if len(s.PendingRunIDs("ws")) != 0 {
		t.Fatal("new journal has pending IDs")
	}
	a := Action{ID: "a", WorkspaceID: "ws", RunID: "run", Root: "current", Status: "pending"}
	b := a
	b.ID = "b"
	for _, item := range []Action{a, b,
		{ID: "archived", WorkspaceID: "ws", RunID: "restored", Status: "pending", RestoredHistory: true},
		{ID: "foreign", WorkspaceID: "other", RunID: "unrelated", Status: "pending"},
	} {
		if err = s.save(item); err != nil {
			t.Fatal(err)
		}
	}
	if got := s.PendingRunIDs("ws"); !reflect.DeepEqual(got, []string{"run"}) {
		t.Fatalf("candidates: %v", got)
	}
	counts := s.PendingCounts("ws", runs)
	if counts["run"]["current"] != 2 {
		t.Fatalf("before decision: %v", counts)
	}
	counts["run"]["current"] = 80
	if got := s.PendingCounts("ws", runs); got["run"]["current"] != 2 {
		t.Fatal("caller mutated the pending index")
	}
	a.Status = "rejected"
	if err = s.save(a); err != nil {
		t.Fatal(err)
	}
	if got := s.PendingCounts("ws", runs); got["run"]["current"] != 1 {
		t.Fatalf("after rejection: %v", got)
	}
	b.Status = "applied"
	if err = s.save(b); err != nil {
		t.Fatal(err)
	}
	if got := s.PendingRunIDs("ws"); len(got) != 0 {
		t.Fatalf("stale pending badge: %v", got)
	}
	reloaded, err := OpenActions(dir, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer reloaded.Close()
	if got := reloaded.PendingCounts("ws", runs); len(got) != 0 {
		t.Fatalf("reopened journal revived approvals: %v", got)
	}
}
