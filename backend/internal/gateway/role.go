package gateway

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/noosphere/backend/internal/gateway/providers"
)

// RoleModel binds a task role to an explicit connection. It does not write a
// session selection or a default. Resume supplies the fingerprint from admission.
func (g *Gateway) RoleModel(workspaceID, modelID, fingerprint string) (*ModelConfig, error) {
	if strings.TrimSpace(modelID) == "" {
		return nil, errors.New("请为协作角色指定模型连接")
	}
	model, err := g.WorkspaceModel(workspaceID, modelID)
	if err != nil {
		return nil, fmt.Errorf("协作连接已删除、禁用或工作区不可用，请重新选择连接: %w", err)
	}
	if fingerprint != "" && AgentFingerprint(model) != fingerprint {
		return nil, errRoleChanged
	}
	if _, code := connectionEndpoints(model); code != "" {
		return nil, errors.New(connectionConfigurationProblem(code).message)
	}
	if chat := connectionCapabilities(*model).Chat; !chat.Available {
		return nil, errors.New(chat.Reason)
	}
	return model, nil
}

// LocalEndpoint describes transport, not where a proxy ultimately computes.
func (m *ModelConfig) LocalEndpoint() bool {
	if m == nil || providers.IsCloudAlias(m.ModelName) || strings.EqualFold(m.Deployment, "cloud") {
		return false
	}
	e, code := connectionEndpoints(m)
	return code == "" && e.local
}
func (m *ModelConfig) VisionEnabled() bool { return m.SupportsImageInput() }

func (m *ModelConfig) validateRoleImages(images []string) error {
	if len(images) > 0 && !m.SupportsImageInput() {
		return errors.New("该角色未启用图像能力")
	}
	for _, image := range images {
		header, data, ok := strings.Cut(image, ",")
		if !ok || data == "" || (header != "data:image/png;base64" && header != "data:image/jpeg;base64") {
			return errors.New("协作角色仅可接收宿主准备的 PNG 或 JPEG 图片")
		}
	}
	return nil
}

type RoleResult struct {
	Content, Model                string
	TokensIn, TokensOut, Attempts int
	UsageKnown                    bool
}

type roleError struct {
	error
	result RoleResult
}

func (e *roleError) Unwrap() error { return e.error }

// RoleErrorResult recovers the count and any non-executable partial text
// without including it in the error string or operational logs.
func RoleErrorResult(err error) RoleResult {
	var failure *roleError
	if errors.As(err, &failure) {
		return failure.result
	}
	return RoleResult{}
}

var errRoleChanged = errors.New("协作模型连接已变化，请重新选择并核对资料范围")

type roleLimitKey struct{}

// WithRoleBudget also opts a structured Agent turn into role admission.
func WithRoleBudget(ctx context.Context, maxOutput int) context.Context {
	return context.WithValue(ctx, roleLimitKey{}, maxOutput)
}

func (g *Gateway) validateRole(m *ModelConfig) error {
	if m == nil || m.ID == "" {
		return errRoleChanged
	}
	now := g.findModelByID(m.ID)
	if now == nil || !now.Enabled || now.Credential != nil || now.APIKey != m.APIKey || AgentFingerprint(now) != AgentFingerprint(m) {
		return errRoleChanged
	}
	return nil
}

func (g *Gateway) roleContext(ctx context.Context, m *ModelConfig) (context.Context, func(), error) {
	check := func() error { return g.validateRole(m) }
	if err := check(); err != nil {
		return nil, nil, err
	}
	release, err := g.reserveRole(ctx, m)
	if err != nil {
		return nil, nil, err
	}
	return providers.WithBeforeSend(ctx, check), release, nil
}

// Reserve local and global role capacity together, before taking a provider
// semaphore. A second parent waiting for the same engine occupies neither.
type roleAdmission struct {
	mu      sync.Mutex
	active  int
	busy    map[string]bool
	changed chan struct{}
}

func (g *Gateway) reserveRole(ctx context.Context, m *ModelConfig) (func(), error) {
	local := ""
	if m.LocalEndpoint() {
		_, u, _ := connectionBase(m)
		local = u.Port()
		switch local {
		case "":
			local = u.Scheme
		case "18787", "18788", "18789":
			local = "desktop"
		}
	}
	a := &g.roles
	limit := max(1, min(2, cap(g.sem)-1))
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		a.mu.Lock()
		if a.busy == nil {
			a.busy = make(map[string]bool)
			a.changed = make(chan struct{})
		}
		if a.active < limit && !a.busy[local] {
			a.active++
			if local != "" {
				a.busy[local] = true
			}
			a.mu.Unlock()
			return onceRelease(func() {
				a.mu.Lock()
				a.active--
				delete(a.busy, local)
				close(a.changed)
				a.changed = make(chan struct{})
				a.mu.Unlock()
			}), nil
		}
		ch := a.changed
		a.mu.Unlock()
		select {
		case <-ch:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
}

func makeRoleResult(m *ModelConfig, reply *providers.ChatResponse, attempts int, err error) (RoleResult, error) {
	var incomplete *providers.IncompleteError
	if errors.As(err, &incomplete) {
		reply = &incomplete.Partial
	}
	result := RoleResult{Attempts: attempts}
	if reply != nil {
		result.Model = previewText(sanitizeProbeField(reply.Model, m.APIKey))
		// This is the original answer, not a truncated diagnostic. Matching
		// a partial suffix here would corrupt words ending in a key prefix.
		result.Content = reply.Content
		if m.APIKey != "" {
			result.Content = strings.ReplaceAll(result.Content, m.APIKey, "[redacted]")
		}
		result.TokensIn, result.TokensOut, result.UsageKnown = reply.TokensIn, reply.TokensOut, reply.UsageKnown
		if endpoint, code := connectionEndpoints(m); code == "" && endpoint.authoritative && result.Model != "" && probeModelID(m.Provider, result.Model) != probeModelID(m.Provider, m.ModelName) {
			err = errors.New("服务回报的模型与角色连接不一致，请核对当前运行的模型")
		}
	}
	if err == nil {
		return result, nil
	}
	return result, &roleError{error: safeInferenceError(err), result: result}
}

// ChatRole makes one text-only (no tools) turn. Its system instructions and
// user material are private to that role and never become log previews.
func (g *Gateway) ChatRole(ctx context.Context, m *ModelConfig, system, prompt string, images []string, maxOutput int) (RoleResult, error) {
	if maxOutput <= 0 {
		return RoleResult{}, errors.New("协作步骤缺少输出预算")
	}
	if err := m.validateRoleImages(images); err != nil {
		return RoleResult{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 120*time.Second)
	defer cancel()
	ctx, release, err := g.roleContext(ctx, m)
	if err != nil {
		return RoleResult{}, err
	}
	defer release()
	ctx, attempts := providers.WithAttempts(ctx)
	start := time.Now()
	opts := m.chatOptions(0.1, min(maxOutput, m.OutputTokens(0)), system)
	reply, err := g.requestChat(ctx, m, []providers.Message{{Role: "user", Content: prompt, ImageURLs: images}}, opts)
	if err == nil {
		err = g.validateRole(m)
	}
	result, err := makeRoleResult(m, reply, attempts.Count(), err)
	entry := CallLog{ID: fmt.Sprintf("role-%d", start.UnixNano()), ModelID: m.ID, Provider: m.Provider, RequestPreview: "协作角色", TokensIn: result.TokensIn, TokensOut: result.TokensOut, UsageKnown: result.UsageKnown, Attempts: result.Attempts, Status: streamLogStatus(err), LatencyMs: float64(time.Since(start).Milliseconds()), Timestamp: start.UTC().Format(time.RFC3339)}
	entry.ReportedModel = result.Model
	g.appendLog(entry, m.APIKey)
	return result, err
}
