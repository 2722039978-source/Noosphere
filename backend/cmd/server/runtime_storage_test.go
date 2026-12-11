package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/noosphere/backend/internal/agent/host"
	"github.com/noosphere/backend/internal/agent/renderpack"
	"github.com/noosphere/backend/internal/agent/toolpack"
	"github.com/noosphere/backend/internal/config"
	"github.com/noosphere/backend/internal/nebula/engine"
	"github.com/noosphere/backend/internal/nebula/engine/embed"
	"github.com/noosphere/backend/internal/workspaces"
)

func runtimeTestConfig(t *testing.T) *config.AppConfig {
	t.Helper()
	cfg, err := config.Load("")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	cfg.Gateway.ConfigPath = filepath.Join(dir, "models.yaml")
	cfg.App.DataDir = filepath.Join(dir, "data")
	cfg.Modules.Nebula.DataDir = filepath.Join(dir, "nebula")
	cfg.Modules.Nebula.Enabled = false
	cfg.Modules.DevOps.Enabled = false
	cfg.Modules.CodeLens.Enabled = false
	cfg.ModelLab.Enabled = false
	return cfg
}

func TestRelativeRuntimeDataSupportsAgentDelivery(t *testing.T) {
	t.Chdir(t.TempDir())
	m, err := workspaces.Open("./data/workspace.sqlite")
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	data := m.AgentDataDir()
	want, err := filepath.Abs("./data/agent-v2")
	if err != nil || data != want {
		t.Fatal(data, want, err)
	}
	// macOS can return a temporary directory below the /var symlink.
	project, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	draft, err := host.Open(t.Context(), data, "relative-run", project, "fixture-binding")
	if err != nil || !filepath.IsAbs(draft.WorkingDir()) {
		t.Fatal(draft, err)
	}
	state, err := toolpack.Install(data)
	if err != nil || !state.Installed {
		t.Fatal(state, err)
	}
	packs := renderpack.Status(data)
	if len(packs) == 0 {
		t.Fatal("missing available pack catalog")
	}
	if _, err := renderpack.Locate(data, "html"); err == nil {
		t.Fatal("unexpected renderer in empty data directory")
	}
	if err := m.Close(); err != nil {
		t.Fatal(err)
	}
	t.Chdir(t.TempDir()) // Exercise a first install through HTTP on a separate fresh app.
	cfg := runtimeTestConfig(t)
	cfg.App.DataDir = "./data"
	app := bootstrap(cfg)
	defer app.Close()
	if app.Workspaces == nil || toolpack.Status(app.Workspaces.AgentDataDir()).Installed {
		t.Fatal("expected a fresh workspace")
	}
	res := httptest.NewRecorder()
	app.Mux.ServeHTTP(res, httptest.NewRequest("POST", "/api/agent/toolpack", nil))
	var result toolpack.State
	if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &result) != nil || !result.Installed || cfg.WorkspaceDataDir() != "./data" {
		t.Fatal(res.Code, res.Body.String(), cfg.WorkspaceDataDir())
	}
}

func assertUnavailable(t *testing.T, app *App, method, path, reason string) {
	t.Helper()
	res := httptest.NewRecorder()
	app.Mux.ServeHTTP(res, httptest.NewRequest(method, path, nil))
	var response struct {
		Error struct{ Code, Message string }
	}
	if res.Code != 503 || json.Unmarshal(res.Body.Bytes(), &response) != nil || response.Error.Code != "UNAVAILABLE" || !strings.Contains(response.Error.Message, reason) {
		t.Errorf("%s %s: %d %s", method, path, res.Code, res.Body.String())
	}
}

func TestWorkspaceDegradationInterceptsDependentRoutes(t *testing.T) {
	cfg := runtimeTestConfig(t)
	if err := os.WriteFile(cfg.App.DataDir, []byte("blocked"), 0600); err != nil {
		t.Fatal(err)
	}
	cfg.Modules.CodeLens.Enabled = true
	t.Setenv("NOOSPHERE_DESKTOP_MANAGED", "1")
	t.Setenv("NOOSPHERE_CODELENS_SCRIPT", "")
	app := bootstrap(cfg)
	defer app.Close()
	if app.Workspaces != nil {
		t.Fatal("unexpected workspace manager")
	}
	for _, path := range []string{"/api/workspaces", "/api/workspaces/local/runs", "/api/runs/example", "/api/chat-attachments/stage", "/api/model-ops/policies", "/api/model-lab/models", "/api/agent/toolpack", "/api/agent/render-pack", "/api/v1/codelens/trace", "/api/v1/codelens/source", "/api/v1/codelens/project-search", "/api/v1/codelens/artifacts", "/api/v1/codelens/artifacts/abc"} {
		assertUnavailable(t, app, "POST", path, "workspace storage")
	}
}

func TestFailedSubsystemsExposeUnavailableRoutes(t *testing.T) {
	cfg := runtimeTestConfig(t)
	cfg.Modules.Nebula.Enabled = true
	cfg.ModelLab.Enabled = true
	if err := os.WriteFile(cfg.Modules.Nebula.DataDir, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(cfg.App.DataDir, "model-engineering.sqlite"), 0700); err != nil {
		t.Fatal(err)
	}
	app := bootstrap(cfg)
	defer app.Close()
	if app.Workspaces == nil || app.Engine != nil || app.ModelLab != nil {
		t.Fatal("unexpected subsystem state")
	}
	for _, path := range []string{"/api/v1/stats", "/api/v1/sessions", "/api/v1/sessions/abc"} {
		assertUnavailable(t, app, "GET", path, "Nebula storage")
	}
	for _, path := range []string{"/api/model-lab/models", "/api/model-ops/policies", "/api/workspaces/local/reports/abc"} {
		assertUnavailable(t, app, "GET", path, "model engineering")
	}
}

func TestNebulaMockUsesConfiguredDimension(t *testing.T) {
	cfg := runtimeTestConfig(t)
	if cfg.Modules.Nebula.Embedding.Dim != 128 {
		t.Fatal(cfg.Modules.Nebula.Embedding.Dim)
	}
	cfg.Modules.Nebula.Enabled = true
	cfg.Modules.Nebula.Embedding.Dim = 29
	cfg.Modules.Nebula.Embedding.Provider = "mock"
	app := bootstrap(cfg)
	defer app.Close()
	if app.Engine == nil || app.Engine.Embedder().Dim() != 29 {
		t.Fatal("configured dimension not applied")
	}
}

func TestOllamaStartupCancellationAndResponseStatus(t *testing.T) {
	received := make(chan struct{})
	release := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct{ Model, Prompt string }
		if json.NewDecoder(r.Body).Decode(&body) != nil {
			t.Error("invalid embedding request")
			return
		}
		if body.Model != "test" || r.URL.Path != "/embeddings" {
			t.Errorf("unexpected request: %v %s", body, r.URL.Path)
		}
		if body.Prompt == "bad" {
			w.WriteHeader(429)
			io.WriteString(w, `{"embedding":[1]}`)
			return
		}
		if body.Prompt == "good" {
			io.WriteString(w, `{"embedding":[0,1]}`)
			return
		}
		close(received)
		select {
		case <-r.Context().Done():
		case <-release:
		}
	}))
	defer server.Close()
	defer close(release)
	client := embed.NewOllamaEmbedder(server.URL, "test")
	if _, err := client.Embed("bad"); err == nil || !strings.Contains(err.Error(), "429") {
		t.Fatal(err)
	}
	if v, err := client.Embed("good"); err != nil || !reflect.DeepEqual(v, []float32{0, 1}) {
		t.Fatal(v, err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := client.EmbedContext(ctx, "canceled"); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	cfg := runtimeTestConfig(t)
	cfg.Modules.Nebula.Enabled = true
	cfg.Modules.Nebula.Embedding = config.EmbeddingConfig{Provider: "ollama", Model: "test", BaseURL: server.URL}
	seed, err := engine.Open(engine.DefaultOptions(cfg.Modules.Nebula.DataDir))
	if err != nil {
		t.Fatal(err)
	}
	if err := seed.PutText("fixture", []byte("fixture"), "block"); err != nil {
		t.Fatal(err)
	}
	if err := seed.Close(); err != nil {
		t.Fatal(err)
	}
	app := bootstrap(cfg)
	select {
	case <-received:
	case <-time.After(4 * time.Second):
		app.Close()
		t.Fatal("startup did not contact Ollama")
	}
	done := make(chan error, 1)
	go func() { done <- app.Close() }()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("close blocked on embedding request")
	}
}

func TestNebulaSwitchesToConfiguredOllama(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var input struct{ Model string }
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil || input.Model != "nomic-embed-text" {
			t.Errorf("model = %s, error = %v", input.Model, err)
		}
		io.WriteString(w, `{"embedding":[1,0.5]}`)
	}))
	defer server.Close()
	cfg := runtimeTestConfig(t)
	cfg.Modules.Nebula.Enabled = true
	path := filepath.Join(t.TempDir(), "config.yaml")
	if err := os.WriteFile(path, []byte("modules:\n  nebula:\n    embedding:\n      provider: ollama\n      base_url: "+server.URL+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	loaded, err := config.Load(path)
	if err != nil {
		t.Fatal(err)
	}
	cfg.Modules.Nebula.Embedding = loaded.Modules.Nebula.Embedding
	app := bootstrap(cfg)
	defer app.Close()
	app.startupWG.Wait()
	client, ok := app.Engine.Embedder().(*embed.OllamaEmbedder)
	if !ok {
		t.Fatalf("got %T", app.Engine.Embedder())
	}
	v, err := client.EmbedContext(t.Context(), "fixture")
	if err != nil || !reflect.DeepEqual(v, []float32{1, 0.5}) {
		t.Fatal(v, err)
	}
}
