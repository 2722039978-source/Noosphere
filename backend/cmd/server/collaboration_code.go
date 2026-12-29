package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	agentcore "github.com/noosphere/backend/internal/agent/core"
	"github.com/noosphere/backend/internal/collab"
	"github.com/noosphere/backend/internal/gateway"
	"github.com/noosphere/backend/internal/gateway/providers"
	"github.com/noosphere/backend/internal/workspaces"
)

func (r *teamRun) before(ctx context.Context, b collab.Binding) context.Context {
	return providers.WithBeforeSend(ctx, func() error {
		if err := r.manager.CheckCollaboration(ctx, r.ws.ID, r.State.Instruction); err != nil {
			return err
		}
		_, err := r.recipient(ctx, b)
		return err
	})
}

func (r *teamRun) sharedUsage(tools int64) (int, int, int64) {
	s := r.State
	if tools > s.ToolMillis {
		s.Active += tools - s.ToolMillis
		s.ToolMillis = tools
	}
	return s.Calls, s.Tokens + s.Estimated, s.Active
}

func codeWait(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, workspaces.ErrAgentControlPending) {
		return agentcore.ErrControlsPending
	}
	status := "paused"
	if errors.Is(err, collab.ErrBudget) {
		status = "budget_exhausted"
	}
	return &agentcore.WaitError{Status: status, Reason: collab.Redact(err.Error())}
}

func (r *teamRun) execute(ctx context.Context, messages []providers.ToolMessage, tools []providers.ToolDefinition) (*providers.ToolResponse, error) {
	if err := r.controls(ctx); err != nil {
		return nil, err
	}
	role := r.State.Roles[1]
	raw, _ := json.Marshal([]any{messages, tools})
	input := collab.Estimate(string(raw))
	for _, m := range messages {
		input += collab.Estimate(m.ReasoningContent) + 1024*len(m.ImageURLs)
		if m.ImageURL != "" {
			input += 1024
		}
	}
	output := min(8192, role.Output)
	if role.Window > 0 {
		output = min(output, role.Window-input)
	}
	if output <= 0 {
		return nil, errors.New("model request exceeds context window")
	}
	req := collab.Request{Binding: role, Input: input, Output: output}
	for _, c := range r.State.Citations {
		req.Evidence = append(req.Evidence, c.ID)
	}
	task := collab.Task{ID: "execute", Role: 1, Epoch: collab.Digest(raw)}
	for i := len(r.State.Steps) - 1; i >= 0; i-- {
		p := r.State.Steps[i]
		if p.Status == "completed" && (p.ID == "review" || p.ID == "execute" || p.ID == "research") {
			task.Dependencies = []collab.Step{p}
			break
		}
	}
	var result *providers.ToolResponse
	_, err := r.Invoke(ctx, task, req, func(ctx context.Context, req collab.Request) (collab.Response, error) {
		model, err := r.recipient(ctx, role)
		if err != nil {
			return collab.Response{}, err
		}
		result, err = r.gateway.ChatTools(gateway.WithRoleBudget(r.before(ctx, role), req.Output), model, r.ws.ID, messages, tools)
		if err != nil {
			partial := gateway.RoleErrorResult(err)
			return collab.Response{Content: partial.Content, Model: partial.Model, Attempts: partial.Attempts, Known: partial.UsageKnown, In: partial.TokensIn, Out: partial.TokensOut}, err
		}
		result.Message.Content = collab.PublicAnswer(result.Message.Content)
		reply := collab.Response{Content: result.Message.Content, Model: result.Model, Attempts: result.Attempts, Known: result.UsageKnown, In: result.TokensIn, Out: result.TokensOut}
		if strings.TrimSpace(result.Message.Content) == "" && len(result.Message.ToolCalls) == 0 {
			return reply, errors.New("执行者只返回了推理，没有完整答复")
		}
		if len(result.Message.ToolCalls) > 0 {
			names := []string{}
			for _, tool := range result.Message.ToolCalls {
				names = append(names, tool.Function.Name)
			}
			reply.Content = "请求宿主工具：" + strings.Join(names, "、")
		}
		return reply, nil
	})
	if err != nil {
		return nil, codeWait(err)
	}
	return result, nil
}

func (r *teamRun) review(ctx context.Context, snapshot agentcore.ReviewSnapshot) (agentcore.ReviewDecision, error) {
	var decision agentcore.ReviewDecision
	if err := r.controls(ctx); err != nil {
		return decision, err
	}
	if snapshot.Instruction != r.State.Instruction {
		return decision, agentcore.ErrControlsPending
	}
	index := 0
	if len(r.State.Roles) == 3 {
		index = 2
	}
	// Bound the review copy independently of the durable host manifest.
	count := len(snapshot.Changes)
	partial := false
	changes := snapshot.Changes[:min(count, 80)]
	size := 0
	for i, c := range changes {
		size += len(c.Diff)
		if size > 96000 {
			changes = changes[:i]
			break
		}
		if strings.Contains(c.Diff, "[diff truncated]") || !c.IsDir && c.Diff == "" && c.AfterHash != c.BeforeHash {
			partial = true
		}
	}
	partial = partial || len(changes) != count
	raw, _ := json.Marshal(map[string]any{"version": snapshot.Version, "draft": true, "total": count, "changes": changes, "checks": snapshot.Checks, "results": snapshot.Results, "failed": snapshot.Failed, "executor_report": snapshot.Answer, "partial": partial})
	task := collab.Task{ID: "review", Role: index, Epoch: snapshot.Version, Snapshot: collab.Redact(string(raw))}
	for i := len(r.State.Steps) - 1; i >= 0; i-- {
		p := r.State.Steps[i]
		if p.ID == "execute" && p.Status == "completed" {
			task.Dependencies = []collab.Step{p}
			break
		}
	}
	step, err := r.Step(ctx, task)
	if err != nil {
		return decision, codeWait(err)
	}
	verdict, body, _ := strings.Cut(strings.TrimSpace(step.Content), "\n")
	switch strings.TrimSpace(verdict) {
	case "PASS":
		if strings.TrimSpace(body) == "" {
			decision.Hold = "缺少审查依据，请手动核对草稿"
		}
	case "REWORK":
		decision.Rework = step.Content
		if snapshot.Round == 0 {
			return decision, nil
		}
	case "HOLD":
		decision.Hold = "审查标记了未解决问题，请人工核对"
	default:
		decision.Hold = "审查结论缺少有效的 PASS、REWORK 或 HOLD 标记，请人工核对"
		body = step.Content
	}
	if partial || step.Warning != "" {
		decision.Hold = "审查仅覆盖部分差异或证据，请人工核对"
	}
	if index == 2 {
		summary, err := r.Step(ctx, collab.Task{ID: "summary", Role: 0, Epoch: snapshot.Version, Snapshot: task.Snapshot, Dependencies: []collab.Step{step}})
		if err != nil {
			return decision, codeWait(err)
		}
		body = summary.Content
	}
	if strings.TrimSpace(body) == "" {
		body = step.Content
	}
	verification := fmt.Sprintf("\n\n宿主核验 · %d 项改动，%d 项检查，%d 项失败。", count, len(snapshot.Checks), len(snapshot.Failed))
	if len(snapshot.Checks) == 0 {
		verification += "未执行验证。"
	}
	decision.Answer = strings.TrimSpace(body) + verification
	return decision, nil
}
