package collab

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"
)

func fixtureBinding(_ string, id string, tools bool) (Identity, error) {
	if tools && id != "worker" {
		return Identity{}, errors.New("missing tools")
	}
	return Identity{Fingerprint: Digest(id), Model: "same-name", Local: id != "cloud", Window: 8192}, nil
}
func config() Config {
	return Config{Version: 1, Mode: "research", LocalOnly: true, Roles: []Role{{ID: "lead", Duty: "统稿"}, {ID: "worker", Duty: "分析"}, {ID: "counter", Duty: "核实"}}}
}
func TestRoleGraphValidation(t *testing.T) {
	for name, modify := range map[string]func(*Config){
		"duplicate":                         func(c *Config) { c.Roles[2].ID = "worker" },
		"local consent cannot grant remote": func(c *Config) { c.Roles[2].ID = "cloud"; c.Roles[2].AllowRemote = true },
		"remote requires consent":           func(c *Config) { c.Roles[0].ID = "cloud"; c.LocalOnly = false },
		"no upstream promotion":             func(c *Config) { c.Roles[2].Materials = []string{"attachments"} },
		"no editor promotion": func(c *Config) {
			c.Mode = "writing"
			c.Roles[0].Materials = []string{"history"}
			c.Roles[1].Materials = []string{"history"}
		},
		"no draft in research": func(c *Config) { c.Roles[0].Materials = []string{"draft"} },
		"no optional executor": func(c *Config) { c.Roles[1].Optional = true },
		"no shell":             func(c *Config) { c.Roles[0].Materials = []string{"shell"} },
		"no drift":             func(c *Config) { c.Roles[0].Expected = "different" },
		"old version":          func(c *Config) { c.Version = 0 },
		"missing tools": func(c *Config) {
			c.Mode = "code"
			c.Roles[1].ID = "unavailable"
			for i := range c.Roles {
				c.Roles[i].Materials = []string{"draft"}
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			c := config()
			modify(&c)
			if _, err := New("ws", c.Roles[0].ID, c, Limits{}, fixtureBinding); err == nil {
				t.Fatal("accepted invalid graph")
			}
		})
	}
	c := config()
	c.Roles[1].ID = c.Roles[0].ID
	c.SameModel = true
	if _, err := New("ws", "lead", c, Limits{}, fixtureBinding); err != nil {
		t.Fatal(err)
	}
}

func testRunner(t *testing.T, c Config, l Limits, fn Call) *Runner {
	t.Helper()
	s, err := New("ws", "lead", c, l, fixtureBinding)
	if err != nil {
		t.Fatal(err)
	}
	return &Runner{State: s, Goal: "保留中文与约束", Save: func(context.Context, *State, string, *Step) error { return nil }, Call: fn}
}
func TestAtomicReservationAndElapsedUnion(t *testing.T) {
	for _, budget := range []int{2, 3} {
		t.Run(fmt.Sprint(budget), func(t *testing.T) {
			started := make(chan struct{}, 3)
			gate := make(chan struct{})
			var calls atomic.Int32
			r := testRunner(t, config(), Limits{Calls: budget}, func(ctx context.Context, q Request) (Response, error) {
				calls.Add(1)
				if q.Binding.ID != "lead" {
					started <- struct{}{}
					select {
					case <-gate:
					case <-ctx.Done():
						return Response{}, ctx.Err()
					}
				}
				return Response{Content: "证据", Known: true, In: 10, Out: 2, Attempts: 2}, nil
			})
			done := make(chan error, 1)
			go func() { _, err := r.Text(context.Background()); done <- err }()
			for range budget - 1 {
				select {
				case <-started:
				case <-time.After(2 * time.Second):
					close(gate)
					t.Fatal("no independent calls")
				}
			}
			time.Sleep(40 * time.Millisecond)
			close(gate)
			err := <-done
			if budget == 2 {
				if !errors.Is(err, ErrBudget) || calls.Load() != 1 || r.pending != 0 {
					t.Fatal("failed to reserve final call", calls.Load(), err)
				}
				r.State.MaxCalls = 3
				_, err = r.Text(context.Background())
			}
			if err != nil || r.State.Calls != 3 || calls.Load() != 3 || r.State.Tokens != 36 || r.State.Attempts != 6 {
				t.Fatalf("wrong accounting %+v %v", r.State, err)
			}
			if budget == 3 {
				sum := r.State.Steps[0].Elapsed + r.State.Steps[1].Elapsed
				if r.State.Active >= sum {
					t.Fatal("concurrent waits double counted", r.State.Active, sum)
				}
			}
		})
	}
}
func TestPromptAndRebindInvalidateOnlyActualDependencies(t *testing.T) {
	c := config()
	c.History = strings.Repeat("天地。\n", 4600)
	c.Roles[0].Materials = []string{"history"}
	var final Request
	r := testRunner(t, c, Limits{}, func(_ context.Context, req Request) (Response, error) {
		if req.Binding.ID == "lead" {
			final = req
		}
		return Response{Content: "正文 [F99] sample[0]", Attempts: 1}, nil
	})
	r.History = c.History
	r.Supplement = "最新补充"
	step, err := r.Text(context.Background())
	if err != nil || !final.Truncated || !utf8.ValidString(final.Prompt) || !strings.Contains(final.Prompt, r.Goal) || !strings.Contains(final.Prompt, r.Supplement) || final.Input+final.Output > 8192 || len(step.Dependencies) != 2 || strings.Contains(step.Content, "[F99]") || !strings.Contains(step.Content, "[0]") {
		t.Fatal("bad handoff", err, step)
	}
	if err = r.State.Rebind("ws", Reselect{Index: 1, ID: "other"}, fixtureBinding); err != nil {
		t.Fatal(err)
	}
	for _, p := range r.State.Steps {
		if (p.Role == 2) != (p.Status == "completed") {
			t.Fatal("wrong invalidation", p)
		}
	}
	if _, err = r.Text(context.Background()); err != nil || r.State.Calls != 5 {
		t.Fatal("replayed unaffected branch", err, r.State.Calls)
	}
}
func TestOptionalUnavailableAndPartialNeverBecomeEvidence(t *testing.T) {
	c := config()
	c.Roles[2].Optional = true
	r := testRunner(t, c, Limits{}, func(_ context.Context, q Request) (Response, error) {
		if q.Binding.ID == "counter" {
			return Response{Content: "不得转发", Attempts: 1}, errors.New("输出不完整")
		}
		if q.Binding.ID == "lead" && (!strings.Contains(q.Prompt, "未复核") || strings.Contains(q.Prompt, "不得转发")) {
			t.Error("partial result passed to controller")
		}
		return Response{Content: "输出", Attempts: 1}, nil
	})
	step, err := r.Text(context.Background())
	if err != nil || len(step.Dependencies) != 1 || r.State.Estimated <= 0 || r.State.Tokens != 0 || r.State.Steps[1].Status != "failed" {
		t.Fatal(err, step)
	}
}

func TestPrivatePreambleAndUnprovidedLinks(t *testing.T) {
	r := testRunner(t, config(), Limits{}, func(_ context.Context, q Request) (Response, error) {
		if strings.Contains(q.Prompt, "private reasoning") || strings.Contains(q.Prompt, "invented.invalid") {
			t.Error("private text or invented address in handoff")
		}
		return Response{Content: "<think>private reasoning</think>\n材料 https://source.invalid/v1 与 https://invented.invalid/x", Attempts: 1}, nil
	})
	r.Goal = "仅核对 https://source.invalid/v1"
	step, err := r.Text(context.Background())
	if err != nil || !strings.Contains(step.Content, "source.invalid") || strings.Contains(step.Content, "invented.invalid") || strings.Contains(step.Content, "private reasoning") || PublicAnswer("<think>partial") != "" {
		t.Fatal(err, step)
	}
}
