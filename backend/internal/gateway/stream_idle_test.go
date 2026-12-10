package gateway

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type frameRecorder struct {
	*httptest.ResponseRecorder
	deadline    time.Time
	overlapping bool
}

func (r *frameRecorder) SetWriteDeadline(deadline time.Time) error {
	if !deadline.IsZero() && !r.deadline.IsZero() {
		r.overlapping = true
	}
	r.deadline = deadline
	return nil
}

func TestStreamProgressAndIdleDeadline(t *testing.T) {
	const budget = 300 * time.Millisecond
	for _, mode := range []string{"active", "silent", "unavailable", "delayed-headers"} {
		t.Run(mode, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_, _ = io.Copy(io.Discard, r.Body)
				if mode == "delayed-headers" {
					<-r.Context().Done()
					return
				}
				if mode == "unavailable" {
					http.Error(w, "模型预热失败", 503)
					return
				}
				w.Header().Set("Content-Type", "text/event-stream")
				w.(http.Flusher).Flush()
				if mode == "silent" {
					<-r.Context().Done()
					return
				}
				for i := 0; i < 10; i++ {
					fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"思考\"}}]}\n\n")
					w.(http.Flusher).Flush()
					time.Sleep(45 * time.Millisecond)
				}
				fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"答案\"}}]}\n\ndata: [DONE]\n\n")
			}))
			defer server.Close()
			g := NewWithSecretStore(filepath.Join(t.TempDir(), "models.yaml"), nil)
			g.config.Models = []ModelConfig{{ID: "test", Name: "test", Enabled: true, ModelName: "test", Provider: "openai_compatible", BaseURL: server.URL + "/v1"}}
			rec := &frameRecorder{ResponseRecorder: httptest.NewRecorder()}
			req := httptest.NewRequest("POST", "/api/gateway/chat/stream", strings.NewReader(`{"model_id":"test","messages":[{"role":"user","content":"hello"}]}`))
			g.handleChatStream(rec, req, budget, 15*time.Millisecond)
			if rec.overlapping || !rec.deadline.IsZero() {
				t.Fatal("write deadline covered the idle interval between SSE frames")
			}
			body := rec.Body.String()
			switch mode {
			case "active":
				if rec.Code != 200 || !strings.Contains(body, `"status":"completed"`) || !strings.Contains(body, ": keepalive\n\n") || !strings.Contains(body, `"type":"reasoning"`) {
					t.Fatal(rec.Code, body)
				}
			case "silent":
				if !strings.Contains(body, `"status":"failed"`) || strings.Contains(body, `"status":"completed"`) {
					t.Fatal(body)
				}
			case "delayed-headers":
				if rec.Code != 504 {
					t.Fatal(rec.Code, body)
				}
			case "unavailable":
				if rec.Code != 503 || !strings.Contains(body, "模型预热失败") {
					t.Fatal(rec.Code, body)
				}
			}
		})
	}
}
