package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/noosphere/backend/internal/agent"
	"github.com/noosphere/backend/internal/codelens"
	"github.com/noosphere/backend/internal/config"
	"github.com/noosphere/backend/internal/core"
	devopsAgent "github.com/noosphere/backend/internal/devops/agent"
	devopsAPI "github.com/noosphere/backend/internal/devops/api"
	"github.com/noosphere/backend/internal/errors"
	"github.com/noosphere/backend/internal/gateway"
	"github.com/noosphere/backend/internal/knowledge"
	"github.com/noosphere/backend/internal/livecanary"
	"github.com/noosphere/backend/internal/modellab"
	"github.com/noosphere/backend/internal/modelops"
	"github.com/noosphere/backend/internal/modelstore"
	nebulaAPI "github.com/noosphere/backend/internal/nebula/api"
	"github.com/noosphere/backend/internal/nebula/engine"
	"github.com/noosphere/backend/internal/nebula/engine/embed"
	"github.com/noosphere/backend/internal/workspaces"
)

// App holds all runtime dependencies wired during bootstrap.
type App struct {
	Config        *config.AppConfig
	Lifecycle     *core.Lifecycle
	Gateway       *gateway.Gateway
	Engine        *engine.Engine
	CodeLens      atomic.Pointer[codelens.Adapter]
	Mux           *http.ServeMux
	Workspaces    *workspaces.Manager
	Actions       *agent.Actions
	ModelLab      *modellab.Service
	ModelOps      *modelops.Service
	LiveCanary    *livecanary.Service
	ModelStore    *modelstore.Store
	startupCtx    context.Context
	startupCancel context.CancelFunc
	startupWG     sync.WaitGroup
	closeOnce     sync.Once
	closeErr      error
}

// bootstrap initializes all modules and wires routes onto the mux.
func bootstrap(cfg *config.AppConfig) *App {
	return bootstrapWithParent(cfg, context.Background())
}

func bootstrapWithParent(cfg *config.AppConfig, parent context.Context) *App {
	lc := core.New()
	mux := http.NewServeMux()

	// 统一 404/405 出口: 未匹配路由与错误方法均返回 AppError JSON (而非默认纯文本)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		errors.WriteHTTP(w, r, errors.NotFound(errors.CatSystem, "route not found: "+r.Method+" "+r.URL.Path))
	})

	// Gateway (AI LLM gateway)
	gw := gateway.New(cfg.Gateway.ConfigPath)
	lc.SetState("gateway", core.StateRunning)

	app := &App{Config: cfg, Lifecycle: lc, Gateway: gw, Mux: mux}
	app.startupCtx, app.startupCancel = context.WithCancel(parent)
	eng := initNebula(app)
	app.Engine = eng
	initDevOps(cfg, lc, mux, eng, gw)

	dataDir, err := filepath.Abs(cfg.WorkspaceDataDir())
	var manager *workspaces.Manager
	if err == nil {
		initCodeLens(cfg, lc, mux, &app.CodeLens, eng, app, dataDir)
		manager, err = workspaces.Open(filepath.Join(dataDir, "workspace.sqlite"))
	} else if cfg.Modules.CodeLens.Enabled {
		lc.SetError("codelens", err)
		registerUnavailable(mux, errors.CatCodeLens, "CodeLens data directory unavailable", "/api/v1/codelens/")
	}
	if err != nil {
		lc.SetError("workspaces", err)
		log.Printf("[workspaces] storage unavailable: %v", err)
		registerUnavailable(mux, errors.CatSystem, "workspace storage unavailable",
			"/api/workspaces", "/api/workspaces/", "/api/runs/", "/api/chat-attachments/",
			"/api/model-lab/", "/api/model-ops/", "/api/agent/toolpack", "/api/agent/render-pack",
			"/api/v1/codelens/trace", "/api/v1/codelens/source", "/api/v1/codelens/project-search",
			"/api/v1/codelens/artifacts", "/api/v1/codelens/artifacts/")
	} else {
		app.Workspaces = manager
		gw.SetWorkspaceManager(manager)
		registerDeliveryRoutes(mux, manager, cfg.Modules.DevOps.Enabled)
		knowledgeService := knowledge.New(manager, eng)
		knowledgeService.SetChatRewriter(knowledgeRewriter(manager, gw))
		if cfg.Modules.CodeLens.Enabled {
			knowledgeService.SetSourceTrace(app.traceCodeLens, func(ctx context.Context, ws workspaces.Workspace, location codelens.TraceLocation) (string, error) {
				view, err := agent.ReadProjectSource(ctx, ws, location.File, location.StartLine, min(location.EndLine, location.StartLine+20), location.SourceHash)
				if err != nil {
					return "", err
				}
				if !view.MatchesVersion {
					return "", knowledge.ErrConflict
				}
				return view.Excerpt, nil
			})
		}
		knowledgeService.RegisterRoutes(mux)
		app.registerCodeLensSources()
		codelens.NewArtifactAnalyzer(manager, dataDir, os.Getenv("NOOSPHERE_REA_RUNTIME")).RegisterRoutes(mux)
		actions, actionErr := agent.OpenActions(filepath.Join(dataDir, "agent-actions"), manager, agent.NewNativeExecutor(cfg.Modules.DevOps.Enabled))
		if actionErr != nil {
			lc.SetError("agent_actions", actionErr)
			manager.RegisterRoutes(mux)
		} else {
			app.Actions = actions
			manager.RegisterRoutesWithApprovals(mux, actions.PendingCounts, actions.PendingRunIDs)
			actions.RegisterRoutes(mux)
			lc.SetState("agent_actions", core.StateRunning)
		}
		registerAgentWorker(manager, gw, knowledgeService, cfg.Modules.DevOps.Enabled, actions)
		registerWorkspaceWorkers(manager, mux, eng, gw, cfg.Modules.CodeLens.Enabled, cfg.Modules.DevOps.Enabled)
		initModelLab(app, dataDir)
		lc.SetState("workspaces", core.StateRunning)
	}

	// 路由总表 (gateway + health) — 全部端点见 router.go 注释
	registerRoutes(mux, lc, gw)

	return app
}

func registerUnavailable(mux *http.ServeMux, category errors.Category, message string, patterns ...string) {
	for _, pattern := range patterns {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			errors.WriteHTTP(w, r, errors.New(errors.ErrUnavailable, category, message))
		})
	}
}

func initNebula(app *App) *engine.Engine {
	cfg, lc, mux := app.Config, app.Lifecycle, app.Mux
	if !cfg.Modules.Nebula.Enabled {
		return nil
	}

	lc.SetState("nebula", core.StateStarting)
	opts := engine.DefaultOptions(cfg.Modules.Nebula.DataDir)
	if dim := cfg.Modules.Nebula.Embedding.Dim; dim > 0 {
		opts.EmbedDim = dim
	}
	eng, err := engine.Open(opts)
	if err != nil {
		log.Printf("[nebula] engine open error: %v", err)
		lc.SetError("nebula", err)
		registerUnavailable(mux, errors.CatNebula, "Nebula storage unavailable", "/api/v1/stats", "/api/v1/sessions", "/api/v1/sessions/")
		return nil
	}

	ns := nebulaAPI.NewServer(eng)
	ns.RegisterRoutes(mux)
	lc.SetState("nebula", core.StateRunning)

	switch provider := strings.ToLower(strings.TrimSpace(cfg.Modules.Nebula.Embedding.Provider)); provider {
	case "mock", "":
	case "ollama", "openai":
		// The lexical engine is already usable; remote cache rebuild must not
		// delay HTTP readiness past the desktop watchdog's startup deadline.
		app.startupWG.Add(1)
		go func() {
			defer app.startupWG.Done()
			initNebulaEmbedding(app.startupCtx, cfg.Modules.Nebula.Embedding, provider, eng, app.Gateway)
		}()
	default:
		log.Printf("[nebula] unknown embedding provider %q; using mock embedder", provider)
	}

	return eng
}

func initNebulaEmbedding(ctx context.Context, cfg config.EmbeddingConfig, provider string, eng *engine.Engine, gw *gateway.Gateway) {
	apiKey, baseURL, model := cfg.APIKey, cfg.BaseURL, cfg.Model
	if provider == "ollama" {
		emb := embed.NewOllamaEmbedder(baseURL, model)
		if err := eng.SetEmbedderContext(ctx, emb); err != nil {
			log.Printf("[nebula] Ollama embedding rebuild failed: %v", err)
		}
		return
	}

	if baseURL == "" {
		baseURL = "https://api.openai.com/v1"
	}
	if model == "" {
		model = "text-embedding-3-small"
	}

	// Auto-resolve API key from Gateway if not set in config
	if apiKey == "" && gw != nil {
		if gwKey, gwBase, ok := gw.ResolveEmbeddingKey("openai"); ok {
			if strings.Contains(gwBase, "api.openai.com") {
				apiKey = gwKey
				baseURL = gwBase
				log.Printf("[nebula] embedding: auto-resolved OpenAI API key from Gateway")
			} else {
				log.Printf("[nebula] embedding: Gateway has model but base_url is not OpenAI (%s). "+
					"Embeddings may not be supported by this provider. Keeping mock embedder.", gwBase)
			}
		}
	}

	if apiKey != "" {
		emb := embed.NewOpenAIEmbedder(baseURL, apiKey, model)
		if err := eng.SetEmbedderContext(ctx, emb); err != nil {
			log.Printf("[nebula] embedding rebuild failed; retaining lexical embedder: %v", err)
			return
		}
		log.Printf("[nebula] embedding: openai/%s ready (base=%s)", model, baseURL)
	} else {
		log.Printf("[nebula] WARNING: embedding=openai but no OpenAI API key. " +
			"Add an OpenAI model in models.yaml or set api_key in config.yaml. Using mock embedder.")
	}
}

func initDevOps(cfg *config.AppConfig, lc *core.Lifecycle, mux *http.ServeMux, eng *engine.Engine, gw *gateway.Gateway) {
	if !cfg.Modules.DevOps.Enabled {
		return
	}

	lc.SetState("devops", core.StateStarting)

	// Bridge function: DevOps Agent calls Gateway for AI diagnosis
	chatFn := func(ctx context.Context, messages []map[string]string) (string, error) {
		if gw == nil {
			return "", fmt.Errorf("gateway not ready")
		}
		m := gw.GetFirstModel()
		if m == nil {
			return "", fmt.Errorf("no model configured")
		}
		content, _, _, err := gw.ChatContext(ctx, m, messages, "", 0.1, 1024)
		return content, err
	}

	dAgent := devopsAgent.New(eng, chatFn)
	dHandler := devopsAPI.NewHandler(dAgent)
	dHandler.RegisterRoutes(mux)
	lc.SetState("devops", core.StateRunning)
}

func initCodeLens(cfg *config.AppConfig, lc *core.Lifecycle, mux *http.ServeMux, clPtr *atomic.Pointer[codelens.Adapter], eng *engine.Engine, app *App, dataDir string) {
	if !cfg.Modules.CodeLens.Enabled {
		return
	}

	lc.SetState("codelens", core.StateStarting)
	startupDone := make(chan struct{})

	// 索引任务等待 Python 启动，其余请求可以立即读取服务状态。
	mux.HandleFunc("/api/v1/codelens/", func(w http.ResponseWriter, r *http.Request) {
		cl := clPtr.Load()
		if cl == nil && r.Method == http.MethodPost && r.URL.Path == "/api/v1/codelens/index" {
			select {
			case <-r.Context().Done():
				return
			case <-startupDone:
				cl = clPtr.Load()
			}
		}
		if cl == nil || cl.Proxy() == nil {
			problem := errors.New(errors.ErrUnavailable, errors.CatCodeLens, "CodeLens 源码服务未就绪，请检查 Python 依赖与服务状态")
			problem.HTTPStatus = http.StatusServiceUnavailable
			errors.WriteHTTP(w, r, problem)
			return
		}
		cl.Proxy().ServeHTTP(w, r)
	})

	// The desktop keeps writable data separate from read-only application resources.
	workingDir, _ := os.Getwd()
	executable, _ := os.Executable()
	script := os.Getenv("NOOSPHERE_CODELENS_SCRIPT")
	managed := os.Getenv("NOOSPHERE_DESKTOP_MANAGED") == "1"
	if managed && script == "" {
		lc.SetError("codelens", fmt.Errorf("CodeLens source resources are missing from the desktop application"))
		close(startupDone)
		return
	}
	scriptCandidates, err := resolveCodeLensScripts(script, workingDir, executable)
	if err != nil {
		lc.SetError("codelens", err)
		close(startupDone)
		return
	}
	var pythonCmds [][]string
	if managed && os.Getenv("NOOSPHERE_DESKTOP_DEVELOPMENT") != "1" {
		pythonCmds, err = resolveManagedCodeLensPython(os.Getenv("NOOSPHERE_CODELENS_PYTHON"))
		if err != nil {
			lc.SetError("codelens", err)
			close(startupDone)
			return
		}
	} else {
		pythonCmds = resolveCodeLensPython(cfg.Modules.CodeLens.PythonPath, scriptCandidates)
	}
	port := cfg.Modules.CodeLens.Port
	if managed {
		port = 0
	}
	traceDir, err := filepath.Abs(filepath.Join(dataDir, "codelens-source", "trace-v1"))
	if err != nil {
		lc.SetError("codelens", err)
		close(startupDone)
		return
	}

	// Detect Python in background — CodeLens comes online when found.
	app.startupWG.Add(1)
	go func() {
		defer app.startupWG.Done()
		var signalReady sync.Once
		defer signalReady.Do(func() { close(startupDone) })
		var lastError error
		for _, pyCmd := range pythonCmds {
			for _, sp := range scriptCandidates {
				if app.startupCtx.Err() != nil {
					return
				}
				lastError = superviseCodeLens(app.startupCtx, lc, clPtr, pyCmd, sp, port, traceDir, codelens.PersistIndexResponse(eng), func() {
					signalReady.Do(func() { close(startupDone) })
				})
				if lastError == nil {
					return
				}
				log.Printf("[codelens] retry failed: %v %s: %v", pyCmd, sp, lastError)
			}
		}
		lc.SetError("codelens", fmt.Errorf("CodeLens worker failed: %v; check the configured Python/port, or run setup.bat to install dependencies", lastError))
	}()
}

func superviseCodeLens(ctx context.Context, lc *core.Lifecycle, current *atomic.Pointer[codelens.Adapter], python []string, script string, port int, traceDir string, persist func(*http.Response) error, ready func()) error {
	// Try another interpreter only if the first launch never became healthy.
	// Following a crash, retry the same verified worker with a bounded backoff.
	for attempt := 0; attempt < 4; attempt++ {
		if attempt > 0 {
			select {
			case <-ctx.Done():
				return nil
			case <-time.After(time.Duration(attempt) * time.Second):
			}
		}
		lc.SetState("codelens", core.StateStarting)
		adapter := codelens.NewAdapter(append([]string{}, python...), script, port)
		adapter.TraceDirectory = traceDir
		adapter.ModifyResponse = persist
		if err := adapter.StartContext(ctx); err != nil {
			if ctx.Err() != nil {
				return nil
			}
			if attempt == 0 {
				return err
			}
			lc.SetError("codelens", err)
			continue
		}
		current.Store(adapter)
		lc.SetState("codelens", core.StateRunning)
		ready()
		err := adapter.WaitForExit(ctx)
		current.CompareAndSwap(adapter, nil)
		adapter.Stop()
		if ctx.Err() != nil {
			return nil
		}
		lc.SetError("codelens", err)
	}
	return nil
}

// Resolve environments relative to installed resources, never the writable data
// directory or the shell's working directory. Explicit user settings take priority.
func resolveCodeLensPython(configured string, scripts []string) [][]string {
	if configured != "" && configured != "python" {
		return [][]string{{configured}}
	}
	if bundled := os.Getenv("NOOSPHERE_CODELENS_PYTHON"); filepath.IsAbs(bundled) {
		return [][]string{{filepath.Clean(bundled)}}
	}
	var commands [][]string
	seen := make(map[string]bool)
	for _, script := range scripts {
		root := filepath.Dir(filepath.Dir(script))
		roots := []string{root, filepath.Dir(root)}
		if filepath.Base(root) == "python" {
			roots = append(roots, filepath.Dir(filepath.Dir(root)))
		}
		for _, root := range roots {
			for _, env := range []string{".venv", filepath.Join(".local", "venv")} {
				for _, binary := range []string{filepath.Join("Scripts", "python.exe"), filepath.Join("bin", "python")} {
					candidate := filepath.Clean(filepath.Join(root, env, binary))
					if info, err := os.Stat(candidate); err == nil && info.Mode().IsRegular() && !seen[candidate] {
						commands = append(commands, []string{candidate})
						seen[candidate] = true
					}
				}
			}
		}
	}
	return append(commands, []string{"python"}, []string{"python3"}, []string{"py", "-3"})
}

func resolveManagedCodeLensPython(bundled string) ([][]string, error) {
	if !filepath.IsAbs(bundled) {
		return nil, fmt.Errorf("bundled CodeLens runtime is missing; reinstall the complete application")
	}
	if info, err := os.Stat(bundled); err != nil || !info.Mode().IsRegular() {
		return nil, fmt.Errorf("bundled CodeLens runtime is not a readable file: %s", bundled)
	}
	return [][]string{{filepath.Clean(bundled)}}, nil
}

func resolveCodeLensScripts(explicit, workingDir, executable string) ([]string, error) {
	if explicit != "" {
		if !filepath.IsAbs(explicit) {
			return nil, fmt.Errorf("NOOSPHERE_CODELENS_SCRIPT must be an absolute path")
		}
		if info, err := os.Stat(explicit); err != nil || !info.Mode().IsRegular() {
			return nil, fmt.Errorf("CodeLens script is missing: %s", explicit)
		}
		return []string{filepath.Clean(explicit)}, nil
	}
	candidates := []string{
		filepath.Join(workingDir, "codelens-python", "main.py"),
		filepath.Join(workingDir, "python", "codelens", "main.py"),
		filepath.Join(filepath.Dir(executable), "..", "codelens-python", "main.py"),
	}
	var scripts []string
	seen := make(map[string]bool)
	for _, candidate := range candidates {
		candidate = filepath.Clean(candidate)
		if info, err := os.Stat(candidate); err == nil && info.Mode().IsRegular() && !seen[candidate] {
			scripts = append(scripts, candidate)
			seen[candidate] = true
		}
	}
	if len(scripts) == 0 {
		return nil, fmt.Errorf("CodeLens resources are missing; reinstall the complete application")
	}
	return scripts, nil
}
