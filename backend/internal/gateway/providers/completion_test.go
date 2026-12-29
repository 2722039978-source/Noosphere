package providers

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func completionFrames(t *testing.T, p LLMProvider) []StreamChunk {
	t.Helper()
	ch, err := p.ChatStream(t.Context(), "fixture", nil, ChatOptions{})
	if err != nil {
		t.Fatal(err)
	}
	var chunks []StreamChunk
	for chunk := range ch {
		chunks = append(chunks, chunk)
	}
	if len(chunks) == 0 {
		t.Fatal("no terminal frame")
	}
	return chunks
}

func TestCompletionIntegrity(t *testing.T) {
	for _, tc := range []struct {
		name       string
		factory    ProviderFactory
		body, want string
		complete   bool
	}{
		{"completion budget", NewOpenAI, `{"choices":[{"finish_reason":"length","message":{"content":"半句"}}]}`, "半句", false},
		{"completion filtered", NewOpenAI, `{"choices":[{"finish_reason":"content_filter","message":{"content":"半句"}}]}`, "半句", false},
		{"completion refusal", NewOpenAI, `{"choices":[{"finish_reason":"stop","message":{"content":"半句","refusal":"denied"}}]}`, "半句", false},
		{"completion aborted", NewOpenAI, `{"choices":[{"finish_reason":"aborted","message":{"content":"半句"}}]}`, "半句", false},
		{"completion no candidate", NewOpenAI, `{"choices":[]}`, "", false},
		{"completion private", NewOpenAI, `{"choices":[{"message":{"reasoning_content":"SECRET"}}]}`, "", false},
		{"completion omitted", NewOpenAI, `{"choices":[{"message":{"content":"兼容"}}]}`, "兼容", true},
		{"claude budget", NewClaude, `{"stop_reason":"max_tokens","content":[{"type":"text","text":"半句"}]}`, "半句", false},
		{"claude refusal", NewClaude, `{"stop_reason":"refusal","content":[{"type":"text","text":"拒绝"}]}`, "拒绝", false},
		{"claude pending", NewClaude, `{"stop_reason":"pause_turn","content":[{"type":"text","text":"稍等"}]}`, "稍等", false},
		{"claude private", NewClaude, `{"content":[{"type":"thinking","text":"SECRET"}]}`, "", false},
		{"claude white space", NewClaude, `{"content":[{"type":"text","text":"  "}]}`, "", false},
		{"claude normal", NewClaude, `{"stop_reason":"end_turn","content":[{"type":"text","text":"完成"}]}`, "完成", true},
		{"gemini budget", NewGemini, `{"candidates":[{"finishReason":"MAX_TOKENS","content":{"parts":[{"text":"半句"}]}}]}`, "半句", false},
		{"gemini safety", NewGemini, `{"candidates":[{"finishReason":"SAFETY","content":{"parts":[{"text":"半句"}]}}]}`, "半句", false},
		{"gemini blocked", NewGemini, `{"candidates":[{"content":{"parts":[{"text":"半句"}]},"safetyRatings":[{"blocked":true}]}]}`, "半句", false},
		{"gemini none", NewGemini, `{"candidates":[]}`, "", false},
		{"gemini private", NewGemini, `{"candidates":[{"content":{"parts":[{"thought":true,"text":"SECRET"}]}}]}`, "", false},
		{"gemini normal", NewGemini, `{"candidates":[{"finishReason":"STOP","content":{"parts":[{"thought":true,"text":"SECRET"},{"text":"完成"}]}}]}`, "完成", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				io.WriteString(w, tc.body)
			}))
			defer server.Close()
			provider, _ := tc.factory(server.URL, "")
			got, err := provider.Chat(t.Context(), "fixture", nil, ChatOptions{})
			content := ""
			if got != nil {
				content = strings.TrimSpace(got.Content)
			}
			if (err == nil) != tc.complete || content != tc.want || strings.Contains(fmt.Sprint(err), "SECRET") {
				t.Errorf("got %q, %v, want %q complete=%v", content, err, tc.want, tc.complete)
			}
			if provider.Name() == "gemini" {
				items := completionFrames(t, provider)
				if len(items) != 1 || items[0].Done != tc.complete || (items[0].Error == nil) != tc.complete || strings.TrimSpace(items[0].Content) != tc.want {
					t.Errorf("terminal frame: %+v", items)
				}
			}
		})
	}
}

func TestStreamingIntegrityAcrossProtocols(t *testing.T) {
	for _, tc := range []struct {
		name       string
		factory    ProviderFactory
		body, want string
	}{
		{"openai aborted", NewOpenAI, "data: {\"choices\":[{\"finish_reason\":\"aborted\",\"delta\":{\"content\":\"半句\"}}]}\n\ndata: [DONE]\n\n", "半句"},
		{"claude truncated", NewClaude, "data: {\"type\":\"content_block_delta\",\"delta\":{\"text\":\"半句\"}}\n\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"max_tokens\"}}\n\ndata: {\"type\":\"message_stop\"}\n\n", "半句"},
		{"claude empty", NewClaude, "data: {\"type\":\"message_stop\"}\n\n", ""},
		{"claude empty relay", NewClaude, "data: [DONE]\n\n", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, tc.body) }))
			defer server.Close()
			provider, _ := tc.factory(server.URL, "")
			chunks := completionFrames(t, provider)
			last := chunks[len(chunks)-1]
			if last.Done || last.Error == nil || last.Content != tc.want {
				t.Fatalf("unexpected terminal frame: %+v", last)
			}
		})
	}
}

func TestPartialStreamRetainsReportedIdentityAndUsage(t *testing.T) {
	for _, test := range []struct {
		name    string
		factory ProviderFactory
		body    string
	}{
		{"openai", NewOpenAI, "data: {\"model\":\"wire\",\"usage\":{\"prompt_tokens\":9,\"completion_tokens\":4},\"choices\":[{\"delta\":{\"content\":\"draft\"}}]}\n\n"},
		{"claude", NewClaude, "data: {\"type\":\"message_start\",\"message\":{\"model\":\"wire\",\"usage\":{\"input_tokens\":5,\"cache_read_input_tokens\":4}}}\n\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"text\":\"draft\"}}\n\ndata: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":4}}\n\n"},
	} {
		t.Run(test.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, test.body) }))
			defer server.Close()
			p, _ := test.factory(server.URL, "")
			events := completionFrames(t, p)
			got := events[len(events)-1]
			if got.Done || got.Error == nil || got.Model != "wire" || got.Content != "draft" || got.TokensIn != 9 || got.TokensOut != 4 || !got.UsageKnown {
				t.Fatalf("partial receipt: %+v", got)
			}
		})
	}
}
