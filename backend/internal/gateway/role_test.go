package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/noosphere/backend/internal/gateway/providers"
)

func TestRoleModelIsExplicitAndTaskScoped(t *testing.T) {
	var posted atomic.Int32
	g, m := newRequestGateway(t, func(w http.ResponseWriter, r *http.Request) { posted.Add(1) })
	m.Name = "same"
	m.ProtocolOptions.Tools = new(false)
	g.config.Models = []ModelConfig{*m, {ID: "second", Name: m.Name, Provider: m.Provider, ModelName: m.ModelName, BaseURL: m.BaseURL, Enabled: true}, {ID: "off", Provider: m.Provider, ModelName: m.ModelName, BaseURL: m.BaseURL}}
	for _, id := range []string{"", " ", "off", "missing"} {
		if _, err := g.RoleModel("local", id, ""); err == nil {
			t.Errorf("accepted role %q", id)
		}
	}
	if _, err := g.RoleModel("other", m.ID, ""); err == nil {
		t.Fatal("unknown workspace was accepted")
	}
	bound, err := g.RoleModel("local", m.ID, "")
	if err != nil || bound.ID != m.ID || !bound.LocalEndpoint() || g.ToolCapability(bound) == nil {
		t.Fatalf("chat-only role %+v %v", bound, err)
	}
	hash := AgentFingerprint(bound)
	if _, err = g.RoleModel("local", "second", hash); err == nil {
		t.Error("same display name and requested model bypassed connection ID")
	}
	other, err := g.RoleModel("local", "second", "")
	if err != nil || other.ID != "second" || g.GetFirstModel().ID != m.ID {
		t.Fatal("auxiliary role changed default")
	}
	g.config.Models[0].ProtocolOptions.Tools = new(true)
	if _, err = g.RoleModel("local", m.ID, hash); err == nil {
		t.Error("changed protocol accepted on recovery")
	}
	if result, err := g.ChatRole(t.Context(), bound, "role", "goal", nil, 120); err == nil || result.Attempts != 0 || posted.Load() != 0 {
		t.Fatalf("stale model sent request: %+v %v", result, err)
	}
}

func TestRoleLocalityAndRedirect(t *testing.T) {
	for _, tc := range []struct {
		url   string
		local bool
	}{
		{"http://localhost:8080/prefix/v1", true}, {"https://127.0.0.2", true}, {"http://[::1]:9000/v1", true},
		{"http://localhost.example.org", false}, {"http://localhost@external.invalid/", false}, {"http://127.0.0.1/remote?to=x", false},
		{"http://127.0.0.1/v1/chat/completions", false}, {"http://10.1.2.3:8080", false}, {"http://[::]:8080/v1", false},
	} {
		m := ModelConfig{Provider: "openai_compatible", BaseURL: tc.url}
		if m.LocalEndpoint() != tc.local {
			t.Errorf("locality of %s", tc.url)
		}
	}
	for _, id := range []string{"fixture:cloud", "fixture-cloud:latest", "ollama.com/fixture"} {
		m := ModelConfig{Provider: "ollama", BaseURL: "http://localhost:11434", ModelName: id}
		if m.LocalEndpoint() {
			t.Errorf("cloud alias %q classified as local", id)
		}
	}
	var received atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { received.Add(1) }))
	defer target.Close()
	g, m := newRequestGateway(t, func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, target.URL, 307) })
	m.BaseURL = strings.Replace(m.BaseURL, "127.0.0.1", "localhost", 1)
	g.config.Models[0] = *m
	got, err := g.ChatRole(t.Context(), m, "role", "material", nil, 55)
	if err == nil || received.Load() != 0 || got.Attempts != 1 || !strings.Contains(err.Error(), "307") {
		t.Fatalf("unexpected redirect: %+v %v target=%d", got, err, received.Load())
	}
}

func TestRoleReceiptsAndHardLimit(t *testing.T) {
	for _, kind := range []string{"text", "tool", "responses"} {
		t.Run(kind, func(t *testing.T) {
			var posts atomic.Int32
			g, m := newRequestGateway(t, func(w http.ResponseWriter, r *http.Request) {
				posts.Add(1)
				var body map[string]any
				if json.NewDecoder(r.Body).Decode(&body) != nil {
					t.Error("missing request")
				}
				field := "max_tokens"
				if kind == "responses" {
					field = "max_output_tokens"
				}
				if body[field] != float64(31) || body["temperature"] != float64(0) || body["model"] != "fixture" {
					t.Errorf("wrong parameters: %v", body)
				}
				if r.Header.Get("Authorization") != "Bearer fixture-key" {
					t.Error("missing credential")
				}
				switch kind {
				case "text":
					if _, ok := body["tools"]; ok {
						t.Error("read-only role received tools")
					}
					if len(body["messages"].([]any)) != 2 {
						t.Error("unexpected role history")
					}
					io.WriteString(w, `{"model":"reported","choices":[{"message":{"content":"private-answer","reasoning_content":"private-thought"}}],"usage":{"prompt_tokens":7,"completion_tokens":2}}`)
				case "tool":
					io.WriteString(w, `{"model":"reported","choices":[{"finish_reason":"tool_calls","message":{"tool_calls":[{"id":"one","type":"function","function":{"name":"read_file","arguments":"{}"}}]}}],"usage":{"prompt_tokens":7,"completion_tokens":2}}`)
				case "responses":
					io.WriteString(w, `{"model":"reported","status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"private-answer"}]}],"usage":{"input_tokens":7,"output_tokens":2}}`)
				}
			})
			m.MaxTokens = 6000
			m.APIKey = "fixture-key"
			m.Temperature = new(float64)
			if kind == "responses" {
				m.ToolTransport = "responses"
			}
			g.config.Models[0] = *m
			if kind == "text" {
				result, err := g.ChatRole(t.Context(), m, "private-role", "private-prompt", nil, 31)
				if err != nil || result.Content != "private-answer" || result.Model != "reported" || !result.UsageKnown || result.TokensIn != 7 || result.TokensOut != 2 || result.Attempts != 1 {
					t.Fatalf("answer: %+v %v", result, err)
				}
			} else {
				result, err := g.ChatTools(WithRoleBudget(t.Context(), 31), m, "local", []providers.ToolMessage{{Role: "user", Content: "private-prompt"}}, nil)
				if err != nil || result.Model != "reported" || !result.UsageKnown || result.TokensIn != 7 || result.TokensOut != 2 || result.Attempts != 1 {
					t.Fatalf("tool: %+v %v", result, err)
				}
				if kind == "tool" && len(result.Message.ToolCalls) != 1 {
					t.Fatal("pure structured call was lost")
				}
			}
			if posts.Load() != 1 || len(g.logs) != 1 || g.logs[0].Attempts != 1 || g.logs[0].TokensIn != 7 || !g.logs[0].UsageKnown {
				t.Errorf("invalid receipt: %+v", g.logs)
			}
			raw, _ := json.Marshal(g.logs)
			if strings.Contains(string(raw), "private-") || strings.Contains(string(raw), "fixture-key") {
				t.Fatal("private material in diagnostics")
			}
		})
	}
}

func TestRolePartialToolReceiptsHaveNoActions(t *testing.T) {
	for _, transport := range []string{"chat", "responses"} {
		t.Run(transport, func(t *testing.T) {
			g, m := newRequestGateway(t, func(w http.ResponseWriter, r *http.Request) {
				if transport == "responses" {
					io.WriteString(w, `{"model":"reported","status":"incomplete","output":[{"type":"reasoning","text":"private-reasoning"},{"type":"function_call","call_id":"one","name":"write_file","arguments":"{}"},{"type":"message","content":[{"type":"output_text","text":"草稿"}]}]}`)
				} else {
					io.WriteString(w, `{"model":"reported","choices":[{"finish_reason":"length","message":{"content":"草稿","reasoning_content":"private-reasoning","tool_calls":[{"id":"one","type":"function","function":{"name":"write_file","arguments":"{}"}}]}}]}`)
				}
			})
			m.ToolTransport = transport
			g.config.Models[0] = *m
			reply, err := g.ChatTools(WithRoleBudget(t.Context(), 81), m, "local", nil, nil)
			receipt := RoleErrorResult(err)
			if err == nil || reply != nil || receipt.Content != "草稿" || receipt.Model != "reported" || receipt.UsageKnown || receipt.Attempts != 1 {
				t.Fatalf("partial: %+v %v", receipt, err)
			}
			raw := fmt.Sprint(err, g.logs)
			if strings.Contains(raw, "草稿") || strings.Contains(raw, "private-reasoning") || strings.Contains(raw, "write_file") {
				t.Error("partial content in logs")
			}
		})
	}
}

func TestRoleAttemptBudgetSharedAcrossParametersAndToolFallback(t *testing.T) {
	var requests atomic.Int32
	g, m := newRequestGateway(t, func(w http.ResponseWriter, r *http.Request) {
		step := requests.Add(1)
		if (step > 2) != strings.HasSuffix(r.URL.Path, "/responses") {
			t.Errorf("wrong transport at %d: %s", step, r.URL.Path)
		}
		switch step {
		case 1:
			http.Error(w, "unsupported max_tokens, use max_completion_tokens", 400)
		case 2:
			http.Error(w, "tools require /v1/responses", 400)
		case 3:
			http.Error(w, "unsupported top_p", 400)
		case 4:
			http.Error(w, "unsupported temperature", 400)
		default:
			t.Errorf("exceeded bound at %d", step)
		}
	})
	m.ProtocolOptions.TopP = new(0.9)
	m.Temperature = new(0.2)
	g.config.Models[0] = *m
	reply, err := g.ChatTools(WithRoleBudget(t.Context(), 60), m, "local", nil, nil)
	if reply != nil || err == nil || requests.Load() != providers.MaxRequestAttempts || RoleErrorResult(err).Attempts != providers.MaxRequestAttempts {
		t.Fatalf("attempts=%d receipt=%+v err=%v", requests.Load(), RoleErrorResult(err), err)
	}
}

func TestRoleRechecksScopeBeforeCompatibilityPost(t *testing.T) {
	for _, tool := range []bool{false, true} {
		t.Run(fmt.Sprint("tool=", tool), func(t *testing.T) {
			var posts, checks atomic.Int32
			g, m := newRequestGateway(t, func(w http.ResponseWriter, r *http.Request) {
				posts.Add(1)
				http.Error(w, "unsupported temperature", 400)
			})
			revoked := errors.New("material permission revoked")
			ctx := providers.WithBeforeSend(t.Context(), func() error {
				if checks.Add(1) > 1 {
					return revoked
				}
				return nil
			})
			var err error
			if tool {
				_, err = g.ChatTools(WithRoleBudget(ctx, 64), m, "local", nil, nil)
			} else {
				_, err = g.ChatRole(ctx, m, "role", "goal", nil, 64)
			}
			if !errors.Is(err, revoked) || posts.Load() != 1 || checks.Load() != 2 || RoleErrorResult(err).Attempts != 1 {
				t.Fatalf("post after permission change: checks=%d posts=%d %v", checks.Load(), posts.Load(), err)
			}
		})
	}
}

func TestRoleCapacityLeavesInteractiveSlotAndSerializesLocalEngine(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	entered := make(chan string, 4)
	unblock := make(chan struct{})
	defer close(unblock)
	run := func(w http.ResponseWriter, r *http.Request) {
		var body struct{ Model string }
		if json.NewDecoder(r.Body).Decode(&body) != nil {
			t.Error("invalid request")
		}
		entered <- body.Model
		if body.Model != "interactive" {
			select {
			case <-unblock:
			case <-r.Context().Done():
				return
			}
		}
		io.WriteString(w, `{"choices":[{"message":{"content":"ok"}}]}`)
	}
	g, m := newRequestGateway(t, run)
	g.sem = make(chan struct{}, 3)
	second := httptest.NewServer(http.HandlerFunc(run))
	t.Cleanup(second.Close)
	b, c, ui := *m, *m, *m
	b.ID, b.ModelName = "same-port", "same-port"
	c.ID, c.ModelName, c.BaseURL = "other-port", "other-port", second.URL
	ui.ID, ui.ModelName = "interactive", "interactive"
	g.config.Models = append(g.config.Models, b, c, ui)
	errs := make(chan error, 4)
	start := func(ctx context.Context, m *ModelConfig) {
		go func() { _, err := g.ChatRole(ctx, m, "role", "goal", nil, 60); errs <- err }()
	}
	expect := func(want string) {
		t.Helper()
		select {
		case got := <-entered:
			if got != want {
				t.Fatalf("entered: %s want %s", got, want)
			}
		case <-ctx.Done():
			t.Fatal("stalled on", want)
		}
	}
	start(ctx, m)
	expect("fixture")
	// With the second global slot still free, this wait can only be caused by
	// the first role's local endpoint reservation.
	checkCtx, stopCheck := context.WithTimeout(ctx, 25*time.Millisecond)
	defer stopCheck()
	if receipt, err := g.ChatRole(checkCtx, &b, "role", "goal", nil, 60); !errors.Is(err, context.DeadlineExceeded) || receipt.Attempts != 0 {
		t.Fatalf("same engine dispatched before release: %+v %v", receipt, err)
	}
	waitCtx, stopWaiting := context.WithCancel(ctx)
	defer stopWaiting()
	start(waitCtx, &b)
	start(ctx, &c)
	expect("other-port")
	stopWaiting()
	select {
	case err := <-errs:
		if !errors.Is(err, context.Canceled) {
			t.Errorf("queued cancellation: %v", err)
		}
	case <-ctx.Done():
		t.Fatal("queued cancellation stalled")
	}
	if len(g.sem) != 2 {
		t.Fatalf("background calls hold %d slots", len(g.sem))
	}
	if content, _, _, err := g.ChatContext(ctx, &ui, nil, "", 0, 40); err != nil || content != "ok" {
		t.Fatalf("interactive chat stalled: %q %v", content, err)
	}
	expect("interactive")
	cancel()
	for range 2 {
		select {
		case err := <-errs:
			if !errors.Is(err, context.Canceled) {
				t.Fatalf("cancelled role: %v", err)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("active cancellation stalled")
		}
	}
	if len(g.sem) != 0 || g.roles.active != 0 || len(g.roles.busy) != 0 {
		t.Fatalf("role slots leaked: %d %d %v", len(g.sem), g.roles.active, g.roles.busy)
	}
}

func TestRoleRevalidatesBeforeUsingReturnedWork(t *testing.T) {
	for _, tool := range []bool{false, true} {
		t.Run(fmt.Sprint("tool=", tool), func(t *testing.T) {
			var g *Gateway
			var m *ModelConfig
			ready := make(chan struct{})
			g, m = newRequestGateway(t, func(w http.ResponseWriter, r *http.Request) {
				<-ready
				g.mu.Lock()
				g.config.Models[0].ModelName = "switched"
				g.mu.Unlock()
				io.WriteString(w, `{"model":"fixture","choices":[{"message":{"content":"prior version"}}],"usage":{"prompt_tokens":4,"completion_tokens":2}}`)
			})
			close(ready)
			var err error
			if tool {
				var reply *providers.ToolResponse
				reply, err = g.ChatTools(WithRoleBudget(t.Context(), 37), m, "local", nil, nil)
				if reply != nil {
					t.Fatal("obsolete reply remained executable")
				}
			} else {
				_, err = g.ChatRole(t.Context(), m, "role", "goal", nil, 37)
			}
			receipt := RoleErrorResult(err)
			if !errors.Is(err, errRoleChanged) || receipt.Attempts != 1 || !receipt.UsageKnown || receipt.TokensIn != 4 {
				t.Fatalf("stale reply: %+v, %v", receipt, err)
			}
		})
	}
}

func TestRoleRetryAndCancel(t *testing.T) {
	for _, stop := range []bool{false, true} {
		t.Run(fmt.Sprint("cancel=", stop), func(t *testing.T) {
			var calls atomic.Int32
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			g, m := newRequestGateway(t, func(w http.ResponseWriter, r *http.Request) {
				if calls.Add(1) == 1 {
					http.Error(w, "too many requests", 429)
					if stop {
						cancel()
					}
					return
				}
				io.WriteString(w, `{"choices":[{"message":{"content":"results"}}],"usage":{"prompt_tokens":7}}`)
			})
			m.APIKey = "sk-fixture"
			g.config.Models[0] = *m
			reply, err := g.ChatRole(ctx, m, "role", "goal", nil, 32)
			if stop {
				if !errors.Is(err, context.Canceled) || calls.Load() != 1 || reply.Attempts != 1 {
					t.Fatalf("cancelled: %+v calls=%d err=%v", reply, calls.Load(), err)
				}
			} else if err != nil || reply.Content != "results" || reply.Attempts != 2 || reply.UsageKnown || reply.TokensIn != 7 || reply.Model != "" || len(g.logs) != 1 {
				t.Fatalf("retry receipt: %+v calls=%d err=%v", reply, calls.Load(), err)
			}
		})
	}
}

func TestRoleSSEFailureDoesNotRepeatPrompt(t *testing.T) {
	const secret = "user-material-canary"
	g, m := newRequestGateway(t, func(w http.ResponseWriter, r *http.Request) {
		var body struct{ Stream bool }
		json.NewDecoder(r.Body).Decode(&body)
		if !body.Stream {
			http.Error(w, "stream must be true", 400)
			return
		}
		fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":\"draft\"}}]}\n\ndata: {\"error\":{\"message\":%q}}\n\n", secret)
	})
	reply, err := g.ChatRole(t.Context(), m, "role", secret, nil, 32)
	if err == nil || reply.Attempts != 2 || reply.Content != "draft" || strings.Contains(fmt.Sprint(err, g.logs), secret) {
		t.Fatalf("stream failure disclosed input or lost partial: %+v, %v", reply, err)
	}
}

func TestRoleImagesRequireCapabilityAndInlineSource(t *testing.T) {
	var posts atomic.Int32
	g, m := newRequestGateway(t, func(w http.ResponseWriter, r *http.Request) {
		posts.Add(1)
		io.WriteString(w, `{"choices":[{"message":{"content":"ok"}}]}`)
	})
	const pixels = "data:image/png;base64,dGVzdA=="
	for _, test := range []struct {
		enabled bool
		image   string
		allow   bool
	}{{false, pixels, false}, {true, "https://external.invalid/private", false}, {true, pixels, true}} {
		m.ProtocolOptions.Vision = new(test.enabled)
		g.config.Models[0] = *m
		_, err := g.ChatRole(t.Context(), m, "role", "goal", []string{test.image}, 110)
		if (err == nil) != test.allow {
			t.Errorf("chat role: image %q allowed=%v err=%v", test.image, test.allow, err)
		}
		_, err = g.ChatTools(WithRoleBudget(t.Context(), 110), m, "local", []providers.ToolMessage{{Role: "user", ImageURL: test.image}}, nil)
		if (err == nil) != test.allow {
			t.Errorf("tool role: image %q allowed=%v err=%v", test.image, test.allow, err)
		}
	}
	if posts.Load() != 2 {
		t.Errorf("unapproved image dispatch, count=%d", posts.Load())
	}
}

func TestRoleCatalogFingerprintDoesNotRevealCredentials(t *testing.T) {
	var posts atomic.Int32
	g, m := newRequestGateway(t, func(w http.ResponseWriter, r *http.Request) { posts.Add(1) })
	m.APIKey = "test-key-private"
	m.storedCredential = "private-secret-reference"
	m.IsDefault = true
	m.ProtocolOptions.Tools = new(false)
	g.config.Models[0] = *m
	rec := httptest.NewRecorder()
	g.HandleListModels(rec, httptest.NewRequest("GET", "/api/gateway/models", nil))
	var catalog struct {
		Models []modelWithCapabilities `json:"models"`
	}
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &catalog) != nil || len(catalog.Models) != 1 || strings.Contains(rec.Body.String(), "private") {
		t.Fatalf("catalog status=%d or contained credential material", rec.Code)
	}
	selected := catalog.Models[0]
	fp := selected.Capabilities.Fingerprint
	if len(fp) != 64 || !selected.Capabilities.LocalEndpoint || fp != AgentFingerprint(&selected.ModelConfig) || fp != AgentFingerprint(m) {
		t.Fatalf("catalog fingerprint mismatch: %q", fp)
	}
	g.config.Models[0].IsDefault = false
	g.config.Models[0].APIKey = "rotated"
	role, err := g.RoleModel("local", m.ID, fp)
	if err != nil || AgentFingerprint(role) != fp || role.APIKey != "rotated" {
		t.Fatal("credential/default rotation changed the role identity", err)
	}
	g.config.Models[0].BaseURL = "https://external.invalid/v1"
	if _, err := g.RoleModel("local", m.ID, fp); !errors.Is(err, errRoleChanged) || posts.Load() != 0 {
		t.Fatal("catalog drift did not block dispatch", err)
	}
}

func TestRoleRejectsIncompleteToolItemsAndKeepsBilledUsage(t *testing.T) {
	for _, test := range []struct{ name, transport, body string }{
		{"partial item", "responses", `{"model":"actual","usage":{"input_tokens":8,"output_tokens":5},"output":[{"type":"function_call","status":"incomplete","call_id":"one","name":"write_file","arguments":"{}"}]}`},
		{"refusal", "chat", `{"model":"actual","usage":{"prompt_tokens":8,"completion_tokens":5},"choices":[{"finish_reason":"tool_calls","message":{"refusal":"denied","tool_calls":[{"id":"one","type":"function","function":{"name":"write_file","arguments":"{}"}}]}}]}`},
		{"no choice", "chat", `{"model":"actual","usage":{"prompt_tokens":8,"completion_tokens":5},"choices":[]}`},
		{"reasoning only", "chat", `{"model":"actual","usage":{"prompt_tokens":8,"completion_tokens":5},"choices":[{"message":{"reasoning_content":"private"}}]}`},
		{"bad tool arguments", "chat", `{"model":"actual","usage":{"prompt_tokens":8,"completion_tokens":5},"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":[{"id":"one","type":"function","function":{"name":"write_file","arguments":"private"}}]}}]}`},
	} {
		t.Run(test.name, func(t *testing.T) {
			g, m := newRequestGateway(t, func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, test.body) })
			m.ToolTransport = test.transport
			g.config.Models[0] = *m
			answer, err := g.ChatTools(WithRoleBudget(t.Context(), 64), m, "local", nil, nil)
			r := RoleErrorResult(err)
			if answer != nil || err == nil || r.Model != "actual" || !r.UsageKnown || r.TokensIn != 8 || r.TokensOut != 5 || r.Content != "" || strings.Contains(fmt.Sprint(err), "private") {
				t.Errorf("unexpected tool answer=%v receipt=%+v err=%v", answer, r, err)
			}
		})
	}
}

func TestRoleNativeSystemInstructionsAndCounters(t *testing.T) {
	for _, provider := range []string{"claude", "gemini"} {
		t.Run(provider, func(t *testing.T) {
			g, m := newRequestGateway(t, func(w http.ResponseWriter, r *http.Request) {
				var body map[string]any
				json.NewDecoder(r.Body).Decode(&body)
				switch provider {
				case "claude":
					if body["system"] != "role-scope" || body["max_tokens"] != float64(44) {
						t.Errorf("Claude wire: %+v", body)
					}
					io.WriteString(w, `{"model":"wire","stop_reason":"end_turn","content":[{"type":"text","text":"done"}],"usage":{"input_tokens":4,"cache_read_input_tokens":4,"output_tokens":5}}`)
				case "gemini":
					if !strings.Contains(fmt.Sprint(body["systemInstruction"]), "role-scope") || strings.Contains(fmt.Sprint(body["contents"]), "role-scope") || body["generationConfig"].(map[string]any)["maxOutputTokens"] != float64(44) {
						t.Errorf("Gemini wire: %+v", body)
					}
					io.WriteString(w, `{"modelVersion":"wire","candidates":[{"content":{"parts":[{"thought":true,"text":"private"},{"text":"done"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":8,"candidatesTokenCount":3,"thoughtsTokenCount":2}}`)
				}
			})
			m.Provider = provider
			g.config.Models[0] = *m
			reply, err := g.ChatRole(t.Context(), m, "role-scope", "user-material", nil, 44)
			if err != nil || reply.Content != "done" || reply.Model != "wire" || reply.TokensIn != 8 || reply.TokensOut != 5 || !reply.UsageKnown || reply.Attempts != 1 {
				t.Fatalf("native receipt: %+v err=%v", reply, err)
			}
		})
	}
}
