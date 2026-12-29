package gateway

import (
	"context"
	"encoding/json"
	stderrors "errors"
	"fmt"
	"net/http"
	"time"

	"github.com/noosphere/backend/internal/errors"
	"github.com/noosphere/backend/internal/gateway/providers"
	"github.com/noosphere/backend/internal/workspaces"
)

// Explicit selection never falls back to a different provider. Implicit selection
// uses the enabled default, then the first enabled model.
func (g *Gateway) findModel(modelID string) *ModelConfig {
	g.mu.RLock()
	defer g.mu.RUnlock()
	for _, m := range g.config.Models {
		if m.Enabled && (m.ID == modelID || (modelID == "" && m.ID == g.config.DefaultModel)) {
			c := m
			return &c
		}
	}
	if modelID != "" {
		return nil
	}
	for _, m := range g.config.Models {
		if m.Enabled {
			c := m
			return &c
		}
	}
	return nil
}

// findModelByID returns a copy of the model with the exact ID. No fallback.
func (g *Gateway) findModelByID(modelID string) *ModelConfig {
	g.mu.RLock()
	defer g.mu.RUnlock()
	for _, m := range g.config.Models {
		if m.ID == modelID {
			c := m
			return &c
		}
	}
	return nil
}

// HandleChat processes POST /api/gateway/chat — sends messages to an LLM and
// returns the response with token usage and latency.
func (g *Gateway) HandleChat(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")

	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		json.NewEncoder(w).Encode(map[string]string{"error": "method not allowed"})
		return
	}

	var body struct {
		Messages       []map[string]string       `json:"messages"`
		ModelID        string                    `json:"model_id"`
		WorkspaceID    string                    `json:"workspace_id"`
		SessionID      string                    `json:"session_id"`
		Project        string                    `json:"project"`
		SystemPrompt   string                    `json:"system_prompt"`
		Temperature    *float64                  `json:"temperature"`
		MaxTokens      int                       `json:"max_tokens"`
		AttachmentTurn workspaces.AttachmentTurn `json:"attachment_turn"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		errors.WriteHTTP(w, r, errors.InvalidInput(errors.CatGateway, "invalid request body"))
		return
	}

	model, modelErr := g.SessionModel(body.WorkspaceID, body.SessionID, body.ModelID)
	if modelErr != nil {
		errors.WriteHTTP(w, r, errors.New(errors.ErrInvalidInput, errors.CatGateway, "model not found or disabled"))
		return
	}
	if err := model.credentialError(); err != nil {
		errors.WriteHTTP(w, r, err)
		return
	}
	ctx := r.Context()
	messages, attachments, attachmentErr := g.resolveChatAttachments(ctx, model, body.WorkspaceID, body.SessionID, body.AttachmentTurn, body.Messages)
	if attachmentErr != nil {
		errors.WriteHTTP(w, r, errors.InvalidInput(errors.CatGateway, attachmentErr.Error()))
		return
	}
	var execution *workspaces.Execution
	if body.SessionID != "" && g.workspaceManager != nil {
		var err error
		ctx, execution, err = g.workspaceManager.Start(ctx, workspaces.Run{WorkspaceID: body.WorkspaceID, SessionID: body.SessionID, Kind: "chat", Title: "AI 对话", ModelID: model.ID})
		if err != nil {
			selectionFailure(w, err)
			return
		}
		if len(attachments.Citations) > 0 {
			execution.Emit("attachments", "已准备附件引用", attachments)
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 120*time.Second)
	defer cancel()

	start := time.Now()
	ctx, attempts := providers.WithAttempts(ctx)
	opts := model.requestOptions(body.Temperature, model.OutputTokens(body.MaxTokens), body.SystemPrompt)
	reply, callErr := g.requestChat(ctx, model, modelMessages(messages, attachments.ImageURLs), opts)
	if reply == nil {
		reply = &providers.ChatResponse{}
	}
	content, tokensIn, tokensOut := reply.Content, reply.TokensIn, reply.TokensOut
	callErr = safeInferenceError(callErr)
	if ctx.Err() != nil {
		callErr = ctx.Err()
	}
	var completionErr error
	if execution != nil {
		completionErr = execution.Finish(map[string]any{"content": content, "model_id": model.ID}, callErr)
		if completionErr == nil {
			committed, err := g.workspaceManager.Run(execution.ID)
			if err != nil {
				completionErr = err
			} else if committed.Status == "cancelled" {
				callErr = context.Canceled
			} else if committed.Status != "completed" && callErr == nil {
				completionErr = fmt.Errorf("对话任务未完成：%s", committed.Status)
			}
		}
	}
	logErr := callErr
	if completionErr != nil {
		logErr = completionErr
	}
	latency := time.Since(start).Seconds() * 1000

	logEntry := CallLog{
		ID:              fmt.Sprintf("log-%d", time.Now().UnixNano()),
		ModelID:         model.ID,
		Provider:        model.Provider,
		Project:         body.Project,
		Status:          streamLogStatus(logErr),
		RequestPreview:  g.preview(body.Messages),
		ResponsePreview: previewText(content),
		TokensIn:        tokensIn,
		TokensOut:       tokensOut,
		Attempts:        attempts.Count(),
		UsageKnown:      reply.UsageKnown,
		ReportedModel:   previewText(sanitizeProbeField(reply.Model, model.APIKey)),
		LatencyMs:       latency,
		Timestamp:       time.Now().Format(time.RFC3339),
	}
	if logErr != nil {
		logEntry.Error = logErr.Error()
	}
	g.appendLog(logEntry, model.APIKey)

	if completionErr != nil {
		errors.WriteHTTP(w, r, errors.Wrap(completionErr, errors.ErrInternal, errors.CatGateway, "对话结果保存失败，请重试"))
		return
	}
	if callErr != nil {
		var partial *providers.IncompleteError
		if stderrors.As(callErr, &partial) || (content != "" && !stderrors.Is(callErr, context.Canceled)) {
			detail := "模型回复中断，已收到的内容仅供查看"
			if partial != nil {
				detail = partial.Error()
			}
			problem := errors.Wrap(callErr, errors.ErrUnavailable, errors.CatGateway, detail)
			w.WriteHeader(http.StatusBadGateway)
			json.NewEncoder(w).Encode(map[string]any{"error": problem, "incomplete": true, "content": content, "usage_known": reply.UsageKnown, "attempts": attempts.Count()})
			return
		}
		responseErr := errors.Wrap(callErr, errors.ErrUnavailable, errors.CatGateway, "模型请求失败，请检查模型服务与连接配置")
		responseErr.HTTPStatus = http.StatusServiceUnavailable
		if stderrors.Is(callErr, context.Canceled) {
			responseErr = errors.Wrap(callErr, errors.ErrConflict, errors.CatGateway, "对话任务已取消")
		} else if stderrors.Is(callErr, context.DeadlineExceeded) {
			responseErr = errors.Wrap(callErr, errors.ErrTimeout, errors.CatGateway, "模型请求超时，请重试")
			responseErr.HTTPStatus = http.StatusGatewayTimeout
		}
		errors.WriteHTTP(w, r, responseErr)
		return
	}
	var total any
	if reply.UsageKnown {
		total = tokensIn + tokensOut
	}
	json.NewEncoder(w).Encode(map[string]interface{}{
		"id":             logEntry.ID,
		"model":          model.ModelName,
		"provider":       model.Provider,
		"content":        content,
		"tokens_used":    total,
		"usage_known":    reply.UsageKnown,
		"attempts":       attempts.Count(),
		"reported_model": logEntry.ReportedModel,
		"latency_ms":     latency,
		"project":        body.Project,
		"timestamp":      logEntry.Timestamp,
	})
}

// HandleTestModel processes POST /api/gateway/models/{id}/test — runs a
// connectivity test against the specified model's provider.
func (g *Gateway) HandleTestModel(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")

	modelID := r.PathValue("id")
	if modelID == "" {
		errors.WriteHTTP(w, r, errors.InvalidInput(errors.CatGateway, "missing model id"))
		return
	}

	model := g.findModelByID(modelID)
	if model == nil {
		errors.WriteHTTP(w, r, errors.NotFound(errors.CatGateway, "model not found"))
		return
	}

	json.NewEncoder(w).Encode(g.testModelContext(r.Context(), model))
}

func (g *Gateway) ToolCapability(model *ModelConfig) error {
	if model == nil {
		return fmt.Errorf("model unavailable")
	}
	if model.toolsDisabled() {
		return fmt.Errorf("此模型连接已关闭工具调用，可使用普通对话或修改模型能力设置")
	}
	if !toolProviderAllowed(model.Provider) {
		return fmt.Errorf("模型提供方 %s 尚未接入结构化工具协议，请选择 DeepSeek 或 OpenAI 兼容模型", model.Provider)
	}
	configuration := configuredCapability(Capability{Supported: true}, *model)
	if !configuration.Available {
		return fmt.Errorf("%s", configuration.Reason)
	}
	provider, err := g.getOrCreateProvider(model)
	if err != nil {
		return err
	}
	if _, ok := provider.(providers.ToolProvider); !ok {
		return fmt.Errorf("model provider does not support structured tools")
	}
	return nil
}

// Each invocation counts as exactly one model request. Do not hide retry costs.
func (g *Gateway) ChatTools(ctx context.Context, model *ModelConfig, workspaceID string, messages []providers.ToolMessage, tools []providers.ToolDefinition) (*providers.ToolResponse, error) {
	if err := g.ToolCapability(model); err != nil {
		return nil, err
	}
	maxOutput := model.OutputTokens(0)
	limit, role := ctx.Value(roleLimitKey{}).(int)
	if role {
		if limit <= 0 {
			return nil, fmt.Errorf("协作步骤缺少输出预算")
		}
		for _, msg := range messages {
			if err := model.validateRoleImages(msg.ImageURLs); err != nil {
				return nil, err
			}
			if msg.ImageURL != "" {
				if err := model.validateRoleImages([]string{msg.ImageURL}); err != nil {
					return nil, err
				}
			}
		}
		var release func()
		var err error
		ctx, release, err = g.roleContext(ctx, model)
		if err != nil {
			return nil, err
		}
		defer release()
		maxOutput = min(maxOutput, limit)
	}
	ctx, attempts := providers.WithAttempts(ctx)
	foregroundDone, err := g.beginInteractive(ctx)
	if err != nil {
		return nil, err
	}
	defer foregroundDone()
	if err := g.acquireCall(ctx); err != nil {
		return nil, err
	}
	defer func() { <-g.sem }()
	provider, err := g.getOrCreateProvider(model)
	if err != nil {
		return nil, err
	}
	start := time.Now()
	finishInference := g.countInference(false)
	result, err := provider.(providers.ToolProvider).ChatTools(ctx, model.ModelName, messages, tools, model.chatOptions(0, maxOutput, ""))
	finishInference()
	if ctx.Err() != nil {
		err = ctx.Err()
	}
	if role {
		if err == nil {
			err = g.validateRole(model)
		}
		var reply *providers.ChatResponse
		if result != nil {
			reply = &providers.ChatResponse{Model: result.Model, TokensIn: result.TokensIn, TokensOut: result.TokensOut, UsageKnown: result.UsageKnown}
		}
		_, err = makeRoleResult(model, reply, attempts.Count(), err)
		if err != nil {
			result = nil
		}
	}
	entry := CallLog{ID: fmt.Sprintf("tool-%d", time.Now().UnixNano()), ModelID: model.ID, Provider: model.Provider, Project: workspaceID, RequestPreview: "Agent structured tool turn", Status: streamLogStatus(err), LatencyMs: float64(time.Since(start).Milliseconds()), Timestamp: time.Now().UTC().Format(time.RFC3339)}
	entry.Attempts = attempts.Count()
	if result != nil {
		result.Attempts = entry.Attempts
		result.Model = previewText(sanitizeProbeField(result.Model, model.APIKey))
		entry.ReportedModel = result.Model
		entry.UsageKnown = result.UsageKnown
		entry.TokensIn = result.TokensIn
		entry.TokensOut = result.TokensOut
	} else if role {
		info := RoleErrorResult(err)
		entry.ReportedModel, entry.UsageKnown, entry.TokensIn, entry.TokensOut = info.Model, info.UsageKnown, info.TokensIn, info.TokensOut
	}
	if err != nil {
		entry.Error = err.Error()
	}
	g.appendLog(entry, model.APIKey)
	return result, err
}
