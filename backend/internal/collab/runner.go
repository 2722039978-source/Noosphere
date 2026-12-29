package collab

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"
)

var ErrBudget = errors.New("协作预算不足，已保留完成的步骤，请追加预算继续")

type Response struct {
	Content, Model    string
	In, Out, Attempts int
	Known             bool
}
type Call func(context.Context, Request) (Response, error)
type Save func(context.Context, *State, string, *Step) error

// A Runner belongs to exactly one run generation. The only lock is for
// reservations and SQLite checkpoints. Inference and tools run outside it.
type Runner struct {
	State                     *State
	Goal, History, Supplement string
	Images                    []string
	Call                      Call
	Save                      Save

	mu      sync.Mutex
	pending int
	running int
	since   time.Time
}

// Recover is invoked on explicit resume. A process exit or pause after dispatch
// cannot be counted as a successful attempt, even if the service billed it.
func (r *Runner) Recover() {
	r.State.Interrupt(time.Now())
}

func (s *State) Interrupt(now time.Time) {
	var earliest int64
	for i := range s.Steps {
		p := &s.Steps[i]
		if p.Status != "running" {
			continue
		}
		if earliest == 0 || earliest > p.Started {
			earliest = p.Started
		}
		p.Status = "unknown"
		p.Error = "请求中断，服务端用量未知。继续时将重新请求此步骤。"
		p.Elapsed = min(int64(120000), max(int64(0), now.UnixMilli()-p.Started))
	}
	if earliest > 0 {
		s.Active += min(int64(120000), max(int64(0), now.UnixMilli()-max(earliest, s.Accounted)))
	}
}

func (r *Runner) tick() {
	if r.running > 0 {
		r.State.Active += time.Since(r.since).Milliseconds()
	}
	r.since = time.Now()
	r.State.Accounted = r.since.UnixMilli()
}

func (r *Runner) Step(ctx context.Context, t Task) (Step, error) {
	request, err := r.Build(t)
	if err != nil {
		return Step{}, err
	}
	return r.Invoke(ctx, t, request, r.Call)
}

// Estimate the controller's own prompt before spending on a branch. Protect
// room for a handoff and at least one usable response even on a small budget.
func (r *Runner) tailReserve(t Task) (calls, tokens int, err error) {
	if t.Role == 0 {
		return 0, 0, nil
	}
	id := "final"
	if r.State.Mode == "code" {
		id = "review"
		if len(r.State.Roles) == 3 {
			id = "summary"
		}
	}
	lead, err := r.Build(Task{ID: id, Role: 0})
	if err != nil {
		return 0, 0, err
	}
	calls, tokens = 1, lead.Input+min(256, lead.Output)+256
	if r.State.Mode == "code" && len(r.State.Roles) == 3 && t.ID == "execute" {
		review, err := r.Build(Task{ID: "review", Role: 2})
		if err != nil {
			return 0, 0, err
		}
		calls++
		tokens += review.Input + min(256, review.Output) + 256
	}
	return calls, tokens, nil
}

func (r *Runner) Invoke(ctx context.Context, t Task, req Request, call Call) (Step, error) {
	r.mu.Lock()
	s := r.State
	deps := make([]string, len(t.Dependencies))
	for i, p := range t.Dependencies {
		valid := false
		for _, prior := range s.Steps {
			if prior.Status == "completed" && prior.Version == p.Version && prior.ID == p.ID && prior.Role == p.Role && prior.Content == p.Content && prior.Input == p.Input {
				valid = true
				break
			}
		}
		if !valid {
			r.mu.Unlock()
			return Step{}, errors.New("上游产物已过期或未由本任务生成")
		}
		deps[i] = p.Version
	}
	key := Digest([]any{t.ID, t.Role, req.Binding.Revision, req.Binding.Fingerprint, s.Instruction, s.MaterialsHash, req.System, req.Prompt, t.Epoch, deps})
	attempt := 1
	for _, p := range s.Steps {
		if p.ID != t.ID {
			continue
		}
		attempt++
		if p.Status == "completed" && p.Input == key && t.ID != "execute" {
			r.mu.Unlock()
			return p, nil
		}
	}
	r.tick()
	remaining := int64(s.MaxSeconds)*1000 - s.Active
	reserve, extra, err := r.tailReserve(t)
	if err != nil {
		r.mu.Unlock()
		return Step{}, err
	}
	if s.Calls+reserve >= s.MaxCalls || remaining <= 0 || s.Tokens+s.Estimated+r.pending+req.Input+extra+min(128, req.Output) > s.MaxTokens {
		r.mu.Unlock()
		return Step{}, ErrBudget
	}
	req.Output = min(req.Output, s.MaxTokens-s.Tokens-s.Estimated-r.pending-req.Input-extra)
	if t.Role != 0 {
		// The generated text may also be billed as the next role's input.
		req.Output = min(req.Output, max(1, (s.MaxTokens-s.Tokens-s.Estimated-r.pending-req.Input-extra)/2))
	}
	if err := ctx.Err(); err != nil {
		r.mu.Unlock()
		return Step{}, err
	}
	if t.ID != "execute" && t.ID != "review" {
		s.Invalidate(func(p Step) bool { return p.ID == t.ID })
	}
	p := Step{ID: t.ID, Role: t.Role, Input: key, Attempt: attempt, Model: req.Binding.Model, ModelID: req.Binding.ID, Status: "running", Started: time.Now().UnixMilli(), Dependencies: deps, Received: req.Evidence}
	index := len(s.Steps)
	s.Steps = append(s.Steps, p)
	s.Calls++
	if err := r.Save(ctx, s, "collaboration_started", &p); err != nil {
		s.Steps = s.Steps[:index]
		s.Calls--
		r.mu.Unlock()
		return Step{}, err
	}
	r.running++
	r.pending += req.Input + req.Output
	r.mu.Unlock()

	start := time.Now()
	child, cancel := context.WithTimeout(ctx, time.Duration(min(remaining, 120000))*time.Millisecond)
	reply, err := call(child, req)
	if err == nil {
		err = child.Err()
	}
	cancel()

	r.mu.Lock()
	defer r.mu.Unlock()
	r.tick()
	r.running--
	r.pending -= req.Input + req.Output
	p.Elapsed = time.Since(start).Milliseconds()
	p.Attempts = reply.Attempts
	p.Reported = clip(Redact(reply.Model), 512)
	p.UsageKnown = reply.Known
	p.Tokens = max(0, reply.In) + max(0, reply.Out)
	if !reply.Known && (reply.Attempts > 0 || err == nil) {
		if reply.In <= 0 {
			p.Estimated += req.Input
		}
		if reply.Out <= 0 {
			p.Estimated += Estimate(reply.Content)
		}
	}
	s.Tokens += p.Tokens
	s.Estimated += p.Estimated
	s.Attempts += p.Attempts
	if req.Truncated {
		p.Warning = "受模型窗口限制，部分资料为节选。"
	}
	if len(reply.Content) > 192<<10 && err == nil {
		err = errors.New("单步输出过长，已保留节选")
	}
	p.Content = clip(Redact(PublicAnswer(reply.Content)), 192<<10)
	if t.ID != "execute" {
		var removed bool
		if s.Mode == "research" || t.ID == "research" {
			p.Content, removed = r.offlineLinks(p.Content, req.Binding)
			if removed {
				p.Warning += "未联网，已移除材料之外的地址。"
			}
		}
		p.Content, p.Evidence, removed = Normalize(p.Content, req.Evidence)
		if removed {
			p.Warning += "已移除非本次授权的引用。"
		}
		if t.ID == "final" && s.Mode == "writing" {
			body, notes, ok := strings.Cut(strings.ReplaceAll(p.Content, "\r\n", "\n"), "\n<<<NOTES>>>\n")
			if ok {
				p.Content, p.Notes = body, notes
			} else {
				p.Warning += "未分离修改说明，已保留原文。"
			}
		}
		if strings.TrimSpace(p.Content) == "" && err == nil {
			err = errors.New("没有可交接的正文")
		}
	}
	if err != nil {
		p.Status = "failed"
		p.Error = clip(Redact(err.Error()), 768)
	} else {
		p.Status = "completed"
		p.Version = Digest([]any{p.Input, p.Attempt, p.Content, p.Notes, p.Evidence})
	}
	s.Steps[index] = p
	if saveErr := r.Save(ctx, s, "collaboration_"+p.Status, &p); saveErr != nil {
		return Step{}, saveErr
	}
	if err != nil {
		return p, fmt.Errorf("%s（%s）：%w", req.Binding.Duty, t.ID, errors.New(p.Error))
	}
	return p, nil
}

func (r *Runner) Text(ctx context.Context) (Step, error) {
	s := r.State
	var work [2]Step
	var failures [2]error
	run := func(n int, id string, deps ...Step) {
		work[n], failures[n] = r.Step(ctx, Task{ID: id, Role: n + 1, Dependencies: deps})
	}
	if s.Mode == "writing" {
		run(0, "draft")
		if failures[0] == nil && len(s.Roles) == 3 {
			run(1, "edit", work[0])
		}
	} else if len(s.Roles) == 3 && !s.Roles[2].Optional {
		var group sync.WaitGroup
		group.Go(func() { run(0, "analysis") })
		group.Go(func() { run(1, "counter") })
		group.Wait()
	} else {
		run(0, "analysis")
		if failures[0] == nil && len(s.Roles) == 3 {
			run(1, "counter")
		}
	}
	var deps []Step
	optionalMissing := false
	for i, err := range failures {
		if err != nil {
			if !s.Roles[i+1].Optional || ctx.Err() != nil || work[i].Status != "failed" && !errors.Is(err, ErrBudget) {
				return Step{}, err
			}
			optionalMissing = true
		} else if work[i].Status == "completed" {
			deps = append(deps, work[i])
		}
	}
	if optionalMissing {
		r.Supplement += "\n〔宿主记录〕可选角色未能完成，请明确标注未复核。"
	}
	result, err := r.Step(ctx, Task{ID: "final", Role: 0, Dependencies: deps})
	return result, err
}
