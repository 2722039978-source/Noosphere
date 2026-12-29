package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/noosphere/backend/internal/gateway/providers"
	"github.com/noosphere/backend/internal/workspaces"
)

func newRequestGateway(t *testing.T, handler http.HandlerFunc) (*Gateway, *ModelConfig) {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	m := ModelConfig{ID: "test/a?#", Provider: "openai_compatible", ModelName: "fixture", BaseURL: server.URL + "/relay/v1", Enabled: true}
	g := &Gateway{config: &GatewayConfig{DefaultModel: m.ID, Models: []ModelConfig{m}}, providers: map[string]providers.LLMProvider{}, sem: make(chan struct{}, 4)}
	return g, &m
}

func TestRetryClassIsIndependentOfErrorText(t *testing.T) {
	for _, err := range []error{
		&providers.UpstreamHTTPError{Status: 401, Detail: "timeout 429"},
		fmt.Errorf("provider rejected: %w", &providers.UpstreamHTTPError{Status: 403, Detail: "connection reset"}),
		io.ErrUnexpectedEOF, errors.New("fixture timeout"), context.DeadlineExceeded, context.Canceled,
	} {
		if isRetryable(err) {
			t.Errorf("unsafe replay: %v", err)
		}
	}
	if !isRetryable(&providers.UpstreamHTTPError{Status: 429, Detail: "busy"}) {
		t.Fatal("rate limit not recognized")
	}
}

func TestNonRetryableStatusAndLostResponseSentOnce(t *testing.T) {
	for _, status := range []int{401, 403, 0} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			var requests atomic.Int32
			g, m := newRequestGateway(t, func(w http.ResponseWriter, r *http.Request) {
				requests.Add(1)
				io.Copy(io.Discard, r.Body)
				if status == 0 {
					conn, _, err := w.(http.Hijacker).Hijack()
					if err != nil {
						t.Error(err)
						return
					}
					conn.Close()
					return
				}
				http.Error(w, "429 timeout unauthorized", status)
			})
			ctx, cancel := context.WithTimeout(t.Context(), 2200*time.Millisecond)
			defer cancel()
			if _, _, _, err := g.ChatContext(ctx, m, nil, "", 0, 32); err == nil || requests.Load() != 1 || ctx.Err() != nil {
				t.Errorf("unsafe or delayed replay: status=%d attempts=%d err=%v", status, requests.Load(), err)
			}
		})
	}
}

func TestChatRejectsCutoffAndKeepsVisibleDraft(t *testing.T) {
	g, m := newRequestGateway(t, func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"model":"reported","choices":[{"message":{"content":"半句","reasoning_content":"SECRET"},"finish_reason":"length"}],"usage":{"prompt_tokens":13,"completion_tokens":5}}`)
	})
	content, in, out, err := g.ChatContext(t.Context(), m, nil, "", 0, 16)
	if err == nil || content != "半句" || in != 13 || out != 5 {
		t.Errorf("chat accepted or lost partial: %q %d %d %v", content, in, out, err)
	}
	probe := g.testModelContext(t.Context(), m)
	if probe.Status == "ok" || probe.Inference != "failed" {
		t.Errorf("probe accepted partial: %+v", probe)
	}
	g.config.Models[0].ProtocolOptions.Streaming = new(false)
	rec := httptest.NewRecorder()
	g.HandleChatStream(rec, httptest.NewRequest("POST", "/", strings.NewReader("{}")))
	if body := rec.Body.String(); !strings.Contains(body, `"type":"error"`) || !strings.Contains(body, "半句") || strings.Contains(body, `"type":"done"`) || strings.Contains(body, "SECRET") {
		t.Fatalf("stream lost partial or leaked reasoning: %s", body)
	}
	rec = httptest.NewRecorder()
	g.HandleChat(rec, httptest.NewRequest("POST", "/", strings.NewReader("{}")))
	if body := rec.Body.String(); rec.Code == 200 || !strings.Contains(body, "半句") || !strings.Contains(body, `"incomplete":true`) || strings.Contains(body, "SECRET") {
		t.Errorf("failed reply: %d %s", rec.Code, body)
	}
}

func TestExplicitZeroAndDefaultTemperature(t *testing.T) {
	for _, stream := range []bool{false, true} {
		for _, tc := range []struct {
			body string
			want float64
		}{{`{"temperature":0}`, 0}, {`{}`, 0.1}} {
			t.Run(fmt.Sprint(stream, tc.want), func(t *testing.T) {
				g, _ := newRequestGateway(t, func(w http.ResponseWriter, r *http.Request) {
					var request map[string]any
					json.NewDecoder(r.Body).Decode(&request)
					if request["temperature"] != tc.want {
						t.Errorf("temperature=%v want %v", request["temperature"], tc.want)
					}
					if stream {
						fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\ndata: [DONE]\n\n")
						return
					}
					fmt.Fprint(w, `{"choices":[{"message":{"content":"ok"}}]}`)
				})
				rec := httptest.NewRecorder()
				req := httptest.NewRequest("POST", "/", strings.NewReader(tc.body))
				if stream {
					g.HandleChatStream(rec, req)
				} else {
					g.HandleChat(rec, req)
				}
				if rec.Code != 200 || !strings.Contains(rec.Body.String(), "ok") {
					t.Fatalf("request failed: %d %s", rec.Code, rec.Body)
				}
			})
		}
	}
}

func TestProbeAndChatAgreeOnTransport(t *testing.T) {
	for _, tc := range []struct {
		name      string
		wantCalls int32
	}{{"non-streaming required", 2}, {"non-streaming payload", 1}, {"streaming required", 2}} {
		t.Run(tc.name, func(t *testing.T) {
			var posts atomic.Int32
			g, m := newRequestGateway(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Method == http.MethodGet {
					io.WriteString(w, `{"data":[{"id":"fixture"}]}`)
					return
				}
				if r.URL.Path != "/relay/v1/chat/completions" {
					t.Errorf("wrong endpoint: %q", r.URL.Path)
				}
				var request struct {
					Stream bool
					Model  string
				}
				if json.NewDecoder(r.Body).Decode(&request) != nil || request.Model != "fixture" {
					t.Error("wrong model")
				}
				posts.Add(1)
				switch {
				case tc.name == "non-streaming required" && request.Stream:
					http.Error(w, "stream must be false", 400)
				case tc.name == "streaming required" && !request.Stream:
					http.Error(w, "stream must be true", 400)
				case tc.name == "streaming required":
					w.Header().Set("Content-Type", "text/event-stream")
					io.WriteString(w, "data: {\"model\":\"m-deployment\",\"choices\":[{\"delta\":{\"content\":\"协议匹配\"}}]}\n\ndata: [DONE]\n\n")
				default:
					w.Header().Set("Content-Type", "application/json")
					io.WriteString(w, `{"model":"m-deployment","choices":[{"message":{"content":"协议匹配"}}]}`)
				}
			})
			probe := g.testModelContext(t.Context(), m)
			if probe.Status != "ok" || probe.ReportedModel != "m-deployment" {
				t.Fatalf("probe: %+v", probe)
			}
			posts.Store(0)
			if tc.name == "streaming required" {
				answer, err := g.ChatRole(t.Context(), m, "review", "inspect", nil, 64)
				if err != nil || answer.Content != "协议匹配" || answer.Model != "m-deployment" || answer.Attempts != int(tc.wantCalls) {
					t.Errorf("role: %+v %v", answer, err)
				}
			} else {
				rec := httptest.NewRecorder()
				g.HandleChatStream(rec, httptest.NewRequest("POST", "/", strings.NewReader("{}")))
				if body := rec.Body.String(); rec.Code != 200 || !strings.Contains(body, `"type":"done"`) || !strings.Contains(body, "协议匹配") {
					t.Errorf("chat result: %d %s", rec.Code, body)
				}
			}
			if posts.Load() != tc.wantCalls {
				t.Errorf("%d attempts, want %d", posts.Load(), tc.wantCalls)
			}
		})
	}
}

func TestSessionSwitchAndAttachmentRetryStayOnExplicitConnection(t *testing.T) {
	g, manager, workspace := publicSelectionGateway(t)
	g.sem = make(chan struct{}, 4)
	g.providers = make(map[string]providers.LLMProvider)
	const a, b = "org/a?version=#1%2F", "org/b?#2"
	var failed atomic.Bool
	deliveries := make(chan string, 12)
	server := func(name string) string {
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodGet {
				io.WriteString(w, `{"data":[{"id":"fixture"}]}`)
				return
			}
			var body struct {
				Model    string
				Messages []struct{ Content string }
			}
			if r.URL.Path != "/prefix/v1/chat/completions" || json.NewDecoder(r.Body).Decode(&body) != nil || body.Model != "fixture" || len(body.Messages) == 0 {
				t.Errorf("wrong path or payload: %s %+v", r.URL.Path, body)
				http.Error(w, "bad", 400)
				return
			}
			content := body.Messages[len(body.Messages)-1].Content
			switch {
			case strings.Contains(content, "secret_code"):
				deliveries <- name + "-file"
				if !strings.Contains(content, "secret_code=lazuli-942") || !strings.Contains(content, "settings.conf") || len(content) > 1800 {
					t.Errorf("wrong file excerpt: %q", content)
				}
				if !failed.Swap(true) {
					http.Error(w, "unauthorized 429", 401)
					return
				}
			case content == "ordinary":
				deliveries <- name
			case content == "role":
				deliveries <- name + "-role"
			}
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{"choices":[{"message":{"content":"ok"}}]}`)
		}))
		t.Cleanup(upstream.Close)
		return upstream.URL + "/prefix/v1/"
	}
	g.config = &GatewayConfig{DefaultModel: a, Models: []ModelConfig{
		{ID: a, Name: "same", Provider: "openai_compatible", BaseURL: server("A"), ModelName: "fixture", Enabled: true, ProtocolOptions: ProtocolOptions{Tools: new(false)}},
		{ID: b, Name: "same", Provider: "openai_compatible", BaseURL: server("B"), ModelName: "fixture", Enabled: true, ProtocolOptions: ProtocolOptions{Tools: new(false)}},
	}}
	mux := http.NewServeMux()
	manager.RegisterRoutes(mux)
	mux.HandleFunc("POST /api/gateway/models/{id}/test", g.HandleTestModel)
	mux.HandleFunc("POST /api/gateway/chat/stream", g.HandleChatStream)
	mux.HandleFunc("POST /api/gateway/selection", g.HandleSelectModel)
	post := func(path string, body any) *httptest.ResponseRecorder {
		t.Helper()
		raw, _ := json.Marshal(body)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("POST", path, strings.NewReader(string(raw))))
		return rec
	}
	if rec := post("/api/gateway/models/"+url.PathEscape(a)+"/test", nil); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"status":"ok"`) {
		t.Fatalf("special connection ID: %s", rec.Body)
	}
	for i, id := range []string{a, b, a} {
		rec := post("/api/gateway/selection", map[string]string{"scope": "session", "workspace_id": "local", "session_id": "switch", "model_id": id})
		if rec.Code != 200 {
			t.Fatalf("select: %d %s", rec.Code, rec.Body)
		}
		if i == 2 {
			aux, err := g.RoleModel("local", b, "")
			if err != nil {
				t.Fatal(err)
			}
			if _, err := g.ChatRole(t.Context(), aux, "review", "role", nil, 40); err != nil {
				t.Fatal(err)
			}
		}
		rec = post("/api/gateway/chat/stream", map[string]any{"workspace_id": "local", "session_id": "switch", "messages": []map[string]string{{"role": "user", "content": "ordinary"}}})
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"type":"done"`) {
			t.Fatalf("send: %d %s", rec.Code, rec.Body)
		}
	}
	req := httptest.NewRequest("POST", "/api/chat-attachments/stage", strings.NewReader(strings.Repeat("Other lines\n", 900)+"secret_code=lazuli-942\n"))
	req.Header.Set("X-Noosphere-Attachment", url.PathEscape(`{"workspace_id":"local","session_id":"switch","id":"doc-one","name":"settings.conf","project_path":""}`))
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("stage: %d %s", rec.Code, rec.Body)
	}
	for i, test := range []struct {
		ws, session string
		want        int
	}{{workspace.ID, "switch", 400}, {"local", "other", 400}, {"local", "switch", 503}, {"local", "switch", 200}} {
		rec = post("/api/gateway/chat/stream", map[string]any{
			"request_id": fmt.Sprintf("attachment-proof-%d", i), "workspace_id": test.ws, "session_id": test.session, "model_id": a,
			"messages":        []map[string]string{{"role": "user", "content": "What is secret_code?"}},
			"attachment_turn": map[string]any{"message_id": "user-turn", "ids": []string{"doc-one"}, "question": "What is secret_code?"},
		})
		if rec.Code != test.want {
			t.Fatalf("attachment attempt %d: %d %s", i, rec.Code, rec.Body)
		}
	}
	events, err := manager.Events("attachment-proof-3", 0)
	if err != nil || !slices.ContainsFunc(events, func(ev workspaces.Event) bool {
		return ev.Phase == "attachments" && strings.Contains(string(ev.Data), "source_hash")
	}) {
		t.Fatalf("missing provenance: %+v %v", events, err)
	}
	var order []string
	for len(deliveries) > 0 {
		order = append(order, <-deliveries)
	}
	if !slices.Equal(order, []string{"A", "B", "B-role", "A", "A-file", "A-file"}) {
		t.Fatalf("unexpected requests: %v", order)
	}
}

func TestUnrelatedRejectionDoesNotNegotiateParametersOrTransport(t *testing.T) {
	for _, test := range []struct {
		name, message string
		stream        bool
	}{
		{"stream", "upstream unsupported input format", true},
		{"chat", "upstream requires valid JSON, strict validation is true", false},
		{"window", "context length exceeded with max_completion_tokens", false},
	} {
		t.Run(test.name, func(t *testing.T) {
			var posts atomic.Int32
			g, m := newRequestGateway(t, func(w http.ResponseWriter, r *http.Request) {
				posts.Add(1)
				http.Error(w, test.message, 400)
			})
			if test.stream {
				rec := httptest.NewRecorder()
				g.HandleChatStream(rec, httptest.NewRequest("POST", "/", strings.NewReader("{}")))
				if rec.Code < 400 {
					t.Error("bad response became successful")
				}
			} else if _, err := g.ChatRole(t.Context(), m, "role", "goal", nil, 64); err == nil {
				t.Error("bad response became successful")
			}
			if posts.Load() != 1 {
				t.Errorf("unrelated error dispatched %d posts", posts.Load())
			}
		})
	}
}

func TestConnectionOutputFieldCanNegotiateInEitherDirectionWithoutChangingLimit(t *testing.T) {
	for _, original := range []string{"max_completion_tokens", "max_tokens"} {
		t.Run(original, func(t *testing.T) {
			accepted := "max_tokens"
			if original == accepted {
				accepted = "max_completion_tokens"
			}
			var posts atomic.Int32
			g, m := newRequestGateway(t, func(w http.ResponseWriter, r *http.Request) {
				var body map[string]any
				json.NewDecoder(r.Body).Decode(&body)
				if posts.Add(1) == 1 {
					if body[original] != float64(50) {
						t.Errorf("initial output limit %v", body)
					}
					http.Error(w, "unsupported "+original+", use "+accepted+" instead", 422)
					return
				}
				if body[original] != nil || body[accepted] != float64(50) {
					t.Errorf("negotiated output limit %v", body)
				}
				io.WriteString(w, `{"choices":[{"message":{"content":"ok"}}]}`)
			})
			m.MaxTokensField = original
			m.MaxTokens = 4096
			g.config.Models[0] = *m
			result, err := g.ChatRole(t.Context(), m, "role", "goal", nil, 50)
			if err != nil || result.Content != "ok" || result.Attempts != 2 || posts.Load() != 2 {
				t.Fatalf("negotiated reply: %+v %v", result, err)
			}
		})
	}
}

func TestStreamingOnlyConnectionKeepsPartialAndWithholdsDiagnostics(t *testing.T) {
	const canary = "attachment-in-error"
	g, _ := newRequestGateway(t, func(w http.ResponseWriter, r *http.Request) {
		var body struct{ Stream bool }
		json.NewDecoder(r.Body).Decode(&body)
		if !body.Stream {
			http.Error(w, "stream must be true", 400)
			return
		}
		fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\ndata: {\"error\":{\"message\":%q}}\n\n", canary)
	})
	rec := httptest.NewRecorder()
	g.HandleChat(rec, httptest.NewRequest("POST", "/", strings.NewReader("{}")))
	if body := rec.Body.String(); rec.Code < 400 || !strings.Contains(body, `"incomplete":true`) || !strings.Contains(body, `"content":"partial"`) || strings.Contains(body, canary) || strings.Contains(fmt.Sprint(g.logs), canary) {
		t.Errorf("lost visible partial or echoed private prompt: %s, logs=%v", body, g.logs)
	}
	if len(g.logs) != 1 || g.logs[0].UsageKnown || g.logs[0].Attempts != 2 {
		t.Errorf("wrong receipt: %+v", g.logs)
	}
	rec = httptest.NewRecorder()
	g.HandleStats(rec, httptest.NewRequest("GET", "/", nil))
	var data map[string]any
	if json.Unmarshal(rec.Body.Bytes(), &data) != nil || data["total_tokens"] != nil || data["unknown_usage_calls"] != float64(1) || data["http_attempts"] != float64(2) || data["total_calls"] != float64(1) {
		t.Errorf("unknown costs displayed as known: %s", rec.Body)
	}
}

func TestExplicitStreamingProbeUsesRequestedTransport(t *testing.T) {
	var posts atomic.Int32
	g, m := newRequestGateway(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			io.WriteString(w, `{"data":[{"id":"fixture"}]}`)
			return
		}
		var body struct{ Stream bool }
		json.NewDecoder(r.Body).Decode(&body)
		posts.Add(1)
		if !body.Stream {
			io.WriteString(w, `{"choices":[{"message":{"content":"wrong transport"}}]}`)
			return
		}
		http.Error(w, "stream must be false", 422)
	})
	m.ProtocolOptions.Streaming = new(true)
	if probe := g.testModelContext(t.Context(), m); probe.Status == "ok" || probe.Code != "STREAM_UNSUPPORTED" || posts.Load() != 1 {
		t.Fatalf("explicit transport missed by probe: %+v", probe)
	}
}
