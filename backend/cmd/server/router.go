package main

import (
	"encoding/json"
	"net/http"
	"os"
	"sort"
	"time"

	"github.com/noosphere/backend/internal/core"
	"github.com/noosphere/backend/internal/gateway"
	"github.com/noosphere/backend/internal/modellab"
	"github.com/noosphere/backend/internal/modelops"
	"github.com/noosphere/backend/internal/workspaces"
)

func registerModelEngineeringRoutes(mux *http.ServeMux, lab *modellab.Service, ops *modelops.Service, manager *workspaces.Manager) {
	lab.RegisterRoutes(mux, manager)
	ops.RegisterRoutes(mux, manager)
}

// registerRoutes registers health and gateway handlers.
// 路由总表（包括子模块注册的端点与 CodeLens 代理）。
//
//	GET /api/agent/render-pack
//	POST /api/agent/render-pack
//	GET /api/agent/toolpack
//	POST /api/agent/toolpack
//	POST /api/chat-attachments/delete-session
//	POST /api/chat-attachments/discard
//	POST /api/chat-attachments/prepare
//	POST /api/chat-attachments/stage
//	POST /api/gateway/chat
//	POST /api/gateway/chat/stream
//	GET /api/gateway/health
//	GET /api/gateway/logs
//	GET /api/gateway/models
//	POST /api/gateway/models
//	POST /api/gateway/models/probe
//	DELETE /api/gateway/models/{id}
//	POST /api/gateway/models/{id}/test
//	POST /api/gateway/reload
//	GET /api/gateway/selection
//	POST /api/gateway/selection
//	GET /api/gateway/stats
//	GET /api/model-lab/datasets
//	POST /api/model-lab/discovery
//	GET /api/model-lab/environment
//	GET /api/model-lab/models
//	POST /api/model-lab/models
//	GET /api/model-lab/profiles
//	POST /api/model-lab/profiles
//	GET /api/model-ops/policies
//	GET /api/runs/{id}
//	POST /api/runs/{id}/cancel
//	GET /api/runs/{id}/events
//	POST /api/v1/codelens/analyze/file
//	POST /api/v1/codelens/artifacts
//	GET /api/v1/codelens/artifacts/{id}
//	POST /api/v1/codelens/call-chain/{name...}
//	POST /api/v1/codelens/graph
//	GET /api/v1/codelens/health
//	POST /api/v1/codelens/impact/{name...}
//	POST /api/v1/codelens/index
//	POST /api/v1/codelens/project-search
//	POST /api/v1/codelens/search
//	POST /api/v1/codelens/source
//	POST /api/v1/codelens/trace
//	POST /api/v1/devops/diagnose
//	POST /api/v1/devops/loop
//	GET /api/v1/devops/metrics
//	GET /api/v1/devops/status
//	GET /api/v1/devops/tools
//	POST /api/v1/devops/tools/execute
//	GET /api/v1/sessions
//	POST /api/v1/sessions
//	DELETE /api/v1/sessions/{id}
//	POST /api/v1/sessions/{id}/memories
//	DELETE /api/v1/sessions/{id}/memories/{memory}
//	GET /api/v1/sessions/{id}/memories/{memory}
//	POST /api/v1/sessions/{id}/search
//	GET /api/v1/stats
//	GET /api/workspaces
//	POST /api/workspaces
//	POST /api/workspaces/open
//	POST /api/workspaces/{id}/context
//	GET /api/workspaces/{id}/knowledge
//	POST /api/workspaces/{id}/knowledge
//	POST /api/workspaces/{id}/knowledge/{memory}/delete
//	POST /api/workspaces/{id}/knowledge/{memory}/suggest
//	GET /api/workspaces/{id}/runs
//	POST /api/workspaces/{id}/runs
//	POST /api/workspaces/{workspace}/actions/{id}
//	GET /api/workspaces/{workspace}/agent-grant
//	POST /api/workspaces/{workspace}/agent-grant
//	GET /api/workspaces/{workspace}/runs/{run}/actions
//	GET /api/workspaces/{workspace}/runs/{run}/artifacts/{artifact}
//	POST /api/workspaces/{workspace}/runs/{run}/control
//	GET /api/workspaces/{workspace}/runs/{run}/delivery
//	GET /api/workspaces/{ws}/datasets
//	POST /api/workspaces/{ws}/datasets
//	GET /api/workspaces/{ws}/datasets/{id}
//	POST /api/workspaces/{ws}/datasets/{id}/archive
//	GET /api/workspaces/{ws}/evaluations
//	POST /api/workspaces/{ws}/evaluations
//	POST /api/workspaces/{ws}/evaluations/preparation
//	GET /api/workspaces/{ws}/evaluations/{id}
//	GET /api/workspaces/{ws}/evaluations/{id}/cases/{case}
//	POST /api/workspaces/{ws}/evaluations/{id}/commands
//	GET /api/workspaces/{ws}/live-canaries
//	POST /api/workspaces/{ws}/live-canaries
//	GET /api/workspaces/{ws}/live-canaries/{id}
//	POST /api/workspaces/{ws}/live-canaries/{id}/commands
//	GET /api/workspaces/{ws}/live-canaries/{id}/events
//	POST /api/workspaces/{ws}/live-canaries/{id}/feedback
//	GET /api/workspaces/{ws}/live-canaries/{id}/requests
//	POST /api/workspaces/{ws}/live-canaries/{id}/requests
//	GET /api/workspaces/{ws}/live-canaries/{id}/requests/{request}
//	GET /api/workspaces/{ws}/releases
//	POST /api/workspaces/{ws}/releases
//	GET /api/workspaces/{ws}/releases/{id}
//	POST /api/workspaces/{ws}/releases/{id}/commands
//	GET /api/workspaces/{ws}/releases/{id}/events
//	POST /api/workspaces/{ws}/releases/{id}/preview
//	POST /api/workspaces/{ws}/releases/{id}/simulation
//	GET /api/workspaces/{ws}/reports/{id}
//	GET /health
func registerRoutes(mux *http.ServeMux, lc *core.Lifecycle, gw *gateway.Gateway) {
	// ---- health ----
	mux.HandleFunc("GET /health", healthHandler(lc))

	// ---- gateway ----
	mux.HandleFunc("GET /api/gateway/health", gw.HandleHealth)
	mux.HandleFunc("POST /api/gateway/reload", gw.HandleReload)
	mux.HandleFunc("GET /api/gateway/models", gw.HandleListModels)
	mux.HandleFunc("POST /api/gateway/models", gw.HandleAddModel)
	mux.HandleFunc("DELETE /api/gateway/models/{id}", gw.HandleDeleteModel)
	mux.HandleFunc("POST /api/gateway/models/{id}/test", gw.HandleTestModel)
	mux.HandleFunc("POST /api/gateway/models/probe", gw.HandleProbeModel)
	mux.HandleFunc("GET /api/gateway/selection", gw.HandleModelSelection)
	mux.HandleFunc("POST /api/gateway/selection", gw.HandleSelectModel)
	mux.HandleFunc("POST /api/gateway/chat", gw.HandleChat)
	mux.HandleFunc("POST /api/gateway/chat/stream", gw.HandleChatStream) // SSE: 自管响应写出
	mux.HandleFunc("GET /api/gateway/stats", gw.HandleStats)
	mux.HandleFunc("GET /api/gateway/logs", gw.HandleLogs)
}

// healthHandler returns server status, version, and module states as JSON.
func healthHandler(lc *core.Lifecycle) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		modules := lc.Snapshot()
		failed := make([]string, 0)
		for name, module := range modules {
			if module.State == core.StateError {
				failed = append(failed, name)
			}
		}
		sort.Strings(failed)
		json.NewEncoder(w).Encode(map[string]interface{}{
			"degraded": len(failed) > 0, "failed_modules": failed,
			"status":      "ok",
			"instance_id": os.Getenv("NOOSPHERE_BACKEND_INSTANCE"),
			"version":     Version,
			"modules":     modules,
			"time":        time.Now().UTC().Format(time.RFC3339),
		})
	}
}
