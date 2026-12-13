package agent

import (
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
