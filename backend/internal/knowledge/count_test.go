package knowledge

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/noosphere/backend/internal/nebula/engine"
	"github.com/noosphere/backend/internal/workspaces"
)

func TestProjectCountIsScopedAndOmitsContents(t *testing.T) {
	dir := t.TempDir()
	m, err := workspaces.Open(filepath.Join(dir, "ws.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	e, err := engine.Open(engine.DefaultOptions(filepath.Join(dir, "knowledge")))
	if err != nil {
		t.Fatal(err)
	}
	defer e.Close()
	ws, err := m.Workspace("local")
	if err != nil {
		t.Fatal(err)
	}
	for _, mem := range []Memory{
		{ID: "current", WorkspaceID: "local", Content: "private", Status: "confirmed", Source: Source{ProjectPath: ws.ProjectPath, Kind: "file", File: "missing.txt"}},
		{ID: "prior", WorkspaceID: "local", Source: Source{ProjectPath: "/previous"}},
		{ID: "wrong", WorkspaceID: "other", Source: Source{ProjectPath: ws.ProjectPath}},
	} {
		raw, _ := json.Marshal(mem)
		if err := e.PutText(prefix("local")+mem.ID, raw, ""); err != nil {
			t.Fatal(err)
		}
	}
	mux := http.NewServeMux()
	New(m, e).RegisterRoutes(mux)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("GET", "/api/workspaces/local/knowledge?count_only=true", nil))
	var response map[string]any
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &response) != nil || len(response) != 3 || response["count"] != float64(1) || response["project_path"] != ws.ProjectPath || response["workspace_id"] != "local" {
		t.Fatalf("bad summary: %d %s", w.Code, w.Body)
	}
}
