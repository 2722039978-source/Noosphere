package providers

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

func TestStructuredToolTransportsHonorOutputBudgetAndLargeArguments(t *testing.T) {
	// The whole reply exceeds 512 KiB and each valid call exceeds 16 KiB.
	arguments := `{"content":"` + strings.Repeat("a", 96<<10) + `"}`
	var answerParts []map[string]string
	calls := make([]ToolCall, 0, 6)
	for i := range 6 {
		id := fmt.Sprintf("call_%d", i)
		calls = append(calls, ToolCall{ID: id, Type: "function", Function: ToolFunction{Name: "generate_artifact", Arguments: arguments}})
		answerParts = append(answerParts, map[string]string{"type": "function_call", "name": "generate_artifact", "arguments": arguments, "call_id": id})
	}
	for _, transport := range []string{"chat", "responses"} {
		for _, tc := range []struct{ requested, want int }{{0, 8192}, {12288, 12288}, {262144, 131072}} {
			t.Run(fmt.Sprintf("%s/%d", transport, tc.requested), func(t *testing.T) {
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					var raw map[string]json.RawMessage
					if err := json.NewDecoder(r.Body).Decode(&raw); err != nil {
						t.Error(err)
						w.WriteHeader(400)
						return
					}
					key, path := "max_tokens", "/chat/completions"
					if transport == "responses" {
						key, path = "max_output_tokens", "/responses"
					}
					var got int
					if err := json.Unmarshal(raw[key], &got); err != nil || got != tc.want || r.URL.Path != path {
						t.Errorf("%s %s = %d (%v), want %d", r.URL.Path, key, got, err, tc.want)
					}
					if transport == "responses" {
						json.NewEncoder(w).Encode(map[string]any{"status": "completed", "output": answerParts})
					} else {
						json.NewEncoder(w).Encode(map[string]any{"choices": []any{
							map[string]any{"finish_reason": "tool_calls", "message": ToolMessage{Role: "assistant", ToolCalls: calls}},
						}})
					}
				}))
				defer server.Close()
				p, err := NewOpenAI(server.URL, "")
				if err != nil {
					t.Fatal(err)
				}
				result, err := p.(ToolProvider).ChatTools(t.Context(), "fixture", []ToolMessage{{Role: "user", Content: "Produce deliverables"}}, nil, ChatOptions{ToolTransport: transport, MaxTokens: tc.requested})
				if err != nil {
					t.Fatal(err)
				}
				if len(result.Message.ToolCalls) != len(calls) || result.Message.ToolCalls[0].Function.Arguments != arguments {
					t.Fatal("large arguments did not reach the caller intact")
				}
			})
		}
	}
}

func TestStructuredToolTransportsRejectResponsesLargerThan2MiB(t *testing.T) {
	for _, transport := range []string{"chat", "responses"} {
		t.Run(transport, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				fmt.Fprintf(w, `{"padding":"%s","choices":[{"message":{"content":"ok"}}],"output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}]}`, strings.Repeat("x", 2<<20))
			}))
			defer server.Close()
			p, _ := NewOpenAI(server.URL, "")
			_, err := p.(ToolProvider).ChatTools(t.Context(), "fixture", nil, nil, ChatOptions{ToolTransport: transport})
			if err == nil || !strings.Contains(err.Error(), "2 MiB") {
				t.Fatalf("oversized response error = %v", err)
			}
		})
	}
}

func TestValidateToolMessageHonorsUTF8ByteLimits(t *testing.T) {
	for _, tc := range []struct {
		size int
		ok   bool
	}{{40_000, true}, {131_072, true}, {131_073, false}} {
		args := "\"" + strings.Repeat("界", (tc.size-2)/3) + strings.Repeat("x", (tc.size-2)%3) + "\""
		message := ToolMessage{Role: "assistant", ToolCalls: []ToolCall{{
			ID: "call_1", Type: "function", Function: ToolFunction{Name: "generate_artifact", Arguments: args},
		}}}
		if err := validateToolMessage(message); (err == nil) != tc.ok {
			t.Errorf("%d argument bytes: %v, want allowed=%v", tc.size, err, tc.ok)
		}
	}
	for _, size := range []int{65_536, 65_537} {
		message := ToolMessage{Role: "assistant", Content: strings.Repeat("界", size/3) + strings.Repeat("x", size%3)}
		if err := validateToolMessage(message); (err == nil) != (size == 65_536) {
			t.Errorf("%d answer bytes: %v", size, err)
		}
	}
}

func TestVisionImageEncodingForNativeChatProviders(t *testing.T) {
	for _, tc := range []struct {
		kind, response, contentField string
		stream                       bool
	}{
		{"deepseek", `{"choices":[{"message":{"content":"ok"}}]}`, "messages", false},
		{"deepseek", "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\ndata: [DONE]\n\n", "messages", true},
		{"claude", `{"content":[{"type":"text","text":"ok"}]}`, "messages", false},
		{"anthropic", "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"ok\"}}\n\ndata: {\"type\":\"message_stop\"}\n\n", "messages", true},
		{"gemini", `{"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}`, "contents", false},
		{"google", `{"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}`, "contents", true},
	} {
		t.Run(fmt.Sprintf("%s/stream=%v", tc.kind, tc.stream), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var raw map[string]json.RawMessage
				if err := json.NewDecoder(r.Body).Decode(&raw); err != nil {
					t.Error(err)
					w.WriteHeader(400)
					return
				}
				var messages []struct {
					Role    string
					Content []struct {
						Type     string
						Text     string
						Source   map[string]string
						ImageURL map[string]string `json:"image_url"`
					}
					Parts []struct {
						Text       string
						InlineData map[string]string
					}
				}
				if err := json.Unmarshal(raw[tc.contentField], &messages); err != nil || len(messages) != 1 {
					t.Errorf("invalid messages: %s, %v", raw[tc.contentField], err)
					w.WriteHeader(400)
					return
				}
				msg := messages[0]
				var images, texts []string
				for _, part := range msg.Content {
					if part.Type == "text" {
						texts = append(texts, part.Text)
					} else if tc.kind == "deepseek" && part.Type == "image_url" {
						if part.ImageURL["detail"] != "high" {
							t.Error("OpenAI-format image should request high detail")
						}
						images = append(images, part.ImageURL["url"])
					} else if part.Type == "image" && part.Source["type"] == "base64" {
						images = append(images, "data:"+part.Source["media_type"]+";base64,"+part.Source["data"])
					}
				}
				for _, part := range msg.Parts {
					if part.InlineData == nil {
						texts = append(texts, part.Text)
					} else {
						images = append(images, "data:"+part.InlineData["mimeType"]+";base64,"+part.InlineData["data"])
					}
				}
				expected := []string{"data:image/png;base64,AQID", "data:image/jpeg;base64,BAUG"}
				if msg.Role != "user" || !slices.Equal(images, expected) || !slices.Equal(texts, []string{"Inspect both"}) {
					t.Errorf("expected both images and user text, got %s", raw[tc.contentField])
				}
				budget, key := raw, "max_tokens"
				if tc.contentField == "contents" {
					budget, key = nil, "maxOutputTokens"
					if err := json.Unmarshal(raw["generationConfig"], &budget); err != nil {
						t.Error(err)
					}
				}
				if string(budget[key]) != "8192" {
					t.Errorf("default output budget = %s, want 8192", budget[key])
				}
				io.WriteString(w, tc.response)
			}))
			defer server.Close()
			p, err := Get(tc.kind)(server.URL, "")
			if err != nil {
				t.Fatal(err)
			}
			messages := []Message{{Role: "user", Content: "Inspect both", ImageURLs: []string{"data:image/png;base64,AQID", "data:image/jpeg;base64,BAUG"}}}
			if tc.stream {
				ch, err := p.ChatStream(t.Context(), "fixture", messages, ChatOptions{})
				if err != nil {
					t.Fatal(err)
				}
				var answer string
				for event := range ch {
					if event.Error != nil {
						t.Fatal(event.Error)
					}
					if event.Done {
						answer = event.Content
					}
				}
				if answer != "ok" {
					t.Fatalf("stream answer = %q", answer)
				}
			} else if result, err := p.Chat(t.Context(), "fixture", messages, ChatOptions{}); err != nil || result.Content != "ok" {
				t.Fatalf("chat result = %+v, %v", result, err)
			}
		})
	}
}

func TestDeepSeekReasoningRoundTripsPrivateCheckpointWithinTheUserTurn(t *testing.T) {
	const thought = "  private fixture\n继续核查"
	var request int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		request++
		var body struct {
			Messages []struct {
				Role             string
				ReasoningContent *string `json:"reasoning_content"`
			}
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
			w.WriteHeader(400)
			return
		}
		if request == 1 {
			fmt.Fprintf(w, `{"choices":[{"finish_reason":"tool_calls","message":{"role":"assistant","content":"","reasoning_content":%q,"tool_calls":[{"id":"c1","type":"function","function":{"name":"present","arguments":"{}"}}]}}]}`, thought)
			return
		}
		var trace *string
		for _, msg := range body.Messages {
			if msg.Role == "assistant" {
				trace = msg.ReasoningContent
			}
		}
		if request == 2 && (trace == nil || *trace != thought) {
			t.Error("same-turn request failed to replay the exact restored reasoning")
		}
		if request == 3 && trace != nil {
			t.Error("new user turn carried previous private reasoning")
		}
		io.WriteString(w, `{"choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"ok"}}]}`)
	}))
	defer server.Close()
	p, _ := Get("deepseek")(server.URL, "")
	messages := []ToolMessage{{Role: "user", Content: "First user turn"}}
	chatTools := p.(ToolProvider).ChatTools
	first, err := chatTools(t.Context(), "deepseek-flash", messages, nil, ChatOptions{})
	if err != nil {
		t.Fatal(err)
	}
	public, _ := json.Marshal(first.Message)
	if strings.Contains(string(public), "private fixture") {
		t.Fatal("reasoning leaked into public tool message JSON")
	}
	private, _ := json.Marshal(CheckpointToolMessage(first.Message))
	if !strings.Contains(string(private), "private fixture") {
		t.Fatal("reasoning missing from private checkpoint")
	}
	var record ToolHistory
	if err = json.Unmarshal(private, &record); err != nil {
		t.Fatal(err)
	}
	messages = append(messages, record.Restore(), ToolMessage{Role: "tool", ToolCallID: "c1", Content: "{}"})
	if _, err = chatTools(t.Context(), "deepseek-flash", messages, nil, ChatOptions{}); err != nil {
		t.Fatal(err)
	}
	messages = append(messages, ToolMessage{Role: "user", Content: "New user turn"})
	if _, err = chatTools(t.Context(), "deepseek-flash", messages, nil, ChatOptions{}); err != nil {
		t.Fatal(err)
	}
}

func TestDeepSeekChatStreamCarriesReasoningSeparately(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"read \"}}]}\n\n")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"fixture\",\"content\":\"visible\"}}]}\n\n")
		io.WriteString(w, "data: [DONE]\n\n")
	}))
	defer server.Close()
	p, _ := Get("deepseek")(server.URL, "")
	ch, err := p.ChatStream(t.Context(), "deepseek-flash", nil, ChatOptions{})
	if err != nil {
		t.Fatal(err)
	}
	var seen, content string
	var tokens strings.Builder
	for event := range ch {
		if event.Error != nil {
			t.Fatal(event.Error)
		}
		raw, _ := json.Marshal(event)
		var thought struct{ ReasoningContent string }
		if err = json.Unmarshal(raw, &thought); err != nil {
			t.Fatal(err)
		}
		seen += thought.ReasoningContent
		tokens.WriteString(event.Token)
		if event.Done {
			content = event.Content
		}
	}
	if seen != "read fixture" || content != "visible" || tokens.String() != "visible" {
		t.Fatalf("thought %q, content %q, tokens %q", seen, content, tokens.String())
	}
}

func TestDeepSeekThinkingSwitchFollowsTheConfiguredProtocol(t *testing.T) {
	enabled, disabled := true, false
	for _, tc := range []struct {
		name, transport, key, enabledValue, disabledValue string
		native                                            bool
	}{
		{"chat tools", "chat", "thinking", "enabled", "disabled", false},
		{"responses relay", "responses", "thinking", "enabled", "disabled", false},
		{"responses official", "responses", "reasoning", "high", "none", true},
	} {
		for _, setting := range []*bool{nil, &enabled, &disabled} {
			label := "default"
			expected := ""
			if setting != nil {
				label, expected = "disabled", tc.disabledValue
				if *setting {
					label, expected = "enabled", tc.enabledValue
				}
			}
			t.Run(tc.name+"/"+label, func(t *testing.T) {
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					var body map[string]json.RawMessage
					if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
						t.Error(err)
					}
					var setting map[string]string
					if expected == "" {
						if len(body["thinking"]) > 0 || len(body["reasoning"]) > 0 {
							t.Error("implicit reasoning should use the provider default")
						}
					} else if err := json.Unmarshal(body[tc.key], &setting); err != nil || setting["type"] != expected && setting["effort"] != expected {
						t.Errorf("thinking controls = %s / %s, want %s %s", body["thinking"], body["reasoning"], tc.key, expected)
					}
					if tc.native && string(body["store"]) != "false" {
						t.Error("native Responses unexpectedly opted into upstream storage")
					}
					if tc.transport == "responses" {
						io.WriteString(w, `{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}]}`)
					} else {
						io.WriteString(w, `{"choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"ok"}}]}`)
					}
				}))
				defer server.Close()
				base := server.URL
				if tc.native {
					base = "https://api.deepseek.com"
				}
				p, _ := Get("deepseek")(base, "")
				// Preserve endpoint detection while replacing the network destination.
				p.(*OpenAIProvider).baseURL = server.URL
				_, err := p.(ToolProvider).ChatTools(t.Context(), "deepseek-flash", nil, nil, ChatOptions{Reasoning: setting, ToolTransport: tc.transport})
				if err != nil {
					t.Fatal(err)
				}
			})
		}
	}
}

func TestAgentMultipleImagesUseHighDetailInBothToolTransports(t *testing.T) {
	images := []string{"data:image/png;base64,AQID", "data:image/jpeg;base64,BAUG"}
	for _, transport := range []string{"chat", "responses"} {
		t.Run(transport, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var raw map[string]json.RawMessage
				if err := json.NewDecoder(r.Body).Decode(&raw); err != nil {
					t.Error(err)
				}
				key := "messages"
				if transport == "responses" {
					key = "input"
				}
				var messages []struct {
					Role    string
					Content []struct {
						Type     string
						Detail   string
						Text     string
						ImageURL json.RawMessage `json:"image_url"`
					}
				}
				if err := json.Unmarshal(raw[key], &messages); err != nil {
					t.Error(err)
				}
				var urls []string
				var text string
				for _, m := range messages {
					for _, part := range m.Content {
						switch part.Type {
						case "input_text", "text":
							text += part.Text
						case "input_image":
							var url string
							if err := json.Unmarshal(part.ImageURL, &url); err != nil || part.Detail != "high" {
								t.Error("Responses image missing high detail or its URL")
							}
							urls = append(urls, url)
						case "image_url":
							var image struct{ URL, Detail string }
							if err := json.Unmarshal(part.ImageURL, &image); err != nil || image.Detail != "high" {
								t.Error("Chat Completions image missing high detail or its URL")
							}
							urls = append(urls, image.URL)
						}
					}
				}
				if !slices.Equal(urls, images) || text != "Compare the images" {
					t.Errorf("provider image parts = %v, text = %q", urls, text)
				}
				if transport == "responses" {
					io.WriteString(w, `{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}]}`)
				} else {
					io.WriteString(w, `{"choices":[{"message":{"content":"ok"}}]}`)
				}
			}))
			defer server.Close()
			p, _ := Get("deepseek")(server.URL, "")
			message := ToolMessage{Role: "user", Content: "Compare the images", ImageURLs: images}
			if stored, err := json.Marshal(CheckpointToolMessage(message)); err != nil || strings.Contains(string(stored), "base64") {
				t.Fatal("the Agent checkpoint must never contain attachment pixels")
			}
			if _, err := p.(ToolProvider).ChatTools(t.Context(), "deepseek-flash", []ToolMessage{message}, nil, ChatOptions{ToolTransport: transport}); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestDeepSeekResponsesRetainsOnlyCurrentUserTurnReasoning(t *testing.T) {
	const thought = "prior private reasoning"
	var attempt int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempt++
		var body map[string]json.RawMessage
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		if attempt == 1 {
			io.WriteString(w, `{"status":"completed","output":[{"type":"reasoning","id":"thought_1","content":[{"type":"reasoning_text","text":"prior private reasoning"}]},{"type":"function_call","id":"fc1","call_id":"call_1","name":"present","arguments":"{}"}]}`)
			return
		}
		input := string(body["input"])
		if strings.Contains(input, thought) != (attempt == 2) {
			t.Error("Responses private reasoning did not follow the true user-turn boundary")
		}
		if !strings.Contains(input, `"id":"fc1"`) || !strings.Contains(input, `"type":"function_call_output"`) {
			t.Error("Responses replay dropped a retained original call or its output")
		}
		io.WriteString(w, `{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}]}`)
	}))
	defer server.Close()
	p, _ := Get("deepseek")(server.URL, "")
	call := p.(ToolProvider).ChatTools
	messages := []ToolMessage{{Role: "user", Content: "First goal"}}
	opts := ChatOptions{ToolTransport: "responses"}
	first, err := call(t.Context(), "deepseek-flash", messages, nil, opts)
	if err != nil {
		t.Fatal(err)
	}
	stored, err := json.Marshal(CheckpointToolMessage(first.Message))
	if err != nil {
		t.Fatal(err)
	}
	var record ToolHistory
	if err := json.Unmarshal(stored, &record); err != nil {
		t.Fatal(err)
	}
	messages = append(messages, record.Restore(),
		ToolMessage{Role: "tool", ToolCallID: "call_1", Content: "presented"},
		ToolMessage{Role: "user", Content: "Look at the preview", InTurn: true, ImageURL: "data:image/png;base64,AQID"},
	)
	if _, err = call(t.Context(), "deepseek-flash", messages, nil, opts); err != nil {
		t.Fatal(err)
	}
	messages = append(messages, ToolMessage{Role: "user", Content: "New goal"})
	if _, err = call(t.Context(), "deepseek-flash", messages, nil, opts); err != nil {
		t.Fatal(err)
	}
}

func TestAgentToolErrorsDoNotEchoProviderReasoningOrPixels(t *testing.T) {
	for _, transport := range []string{"chat", "responses"} {
		t.Run(transport, func(t *testing.T) {
			const reasoning = "internal fixture reasoning"
			const pixels = "data:image/png;base64,AQID"
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var body map[string]json.RawMessage
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Error(err)
				}
				w.WriteHeader(http.StatusBadRequest)
				fmt.Fprintf(w, `{"error":{"code":"context_length_exceeded","message":%q}}`, reasoning+" "+pixels)
			}))
			defer server.Close()
			p, _ := Get("deepseek")(server.URL, "")
			messages := []ToolMessage{{Role: "user", Content: "Do work", ImageURLs: []string{pixels}}, {Role: "assistant", Content: "visible text", ReasoningContent: reasoning}}
			_, err := p.(ToolProvider).ChatTools(t.Context(), "deepseek-flash", messages, nil, ChatOptions{ToolTransport: transport})
			if err == nil || strings.Contains(err.Error(), reasoning) || strings.Contains(err.Error(), pixels) {
				t.Fatal("tool error exposed upstream request payload")
			}
			if !strings.Contains(err.Error(), "context length") {
				t.Fatalf("error lost the context backoff signal: %v", err)
			}
		})
	}
}

func TestIncompleteResponsesDoesNotDispatchValidLookingPartialCalls(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		io.WriteString(w, `{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"output":[{"type":"function_call","call_id":"partial","name":"write_file","arguments":"{}"}]}`)
	}))
	defer server.Close()
	p, _ := NewOpenAI(server.URL, "")
	response, err := p.(ToolProvider).ChatTools(t.Context(), "fixture", nil, nil, ChatOptions{ToolTransport: "responses"})
	if err == nil || response != nil {
		t.Fatal("an incomplete provider response returned executable calls")
	}
}

func TestReasoningOnlyTruncatedStreamDoesNotSucceed(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"Analysis \"}}]}\n\n")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"length\"}]}\n\n")
		io.WriteString(w, "data: [DONE]\n\n")
	}))
	defer upstream.Close()
	provider, err := Get("deepseek")(upstream.URL, "")
	if err != nil {
		t.Fatal(err)
	}
	ch, err := provider.ChatStream(t.Context(), "deepseek-flash", nil, ChatOptions{})
	if err != nil {
		t.Fatal(err)
	}
	var thought string
	var terminal error
	for part := range ch {
		if part.Done {
			t.Error("truncated response was reported as completed")
		}
		thought += part.ReasoningContent
		if part.Error != nil {
			terminal = part.Error
		}
	}
	if thought != "Analysis " || terminal == nil {
		t.Fatal("missing reasoning or explicit terminal failure", thought, terminal)
	}
}

func TestLargeSSEEvent(t *testing.T) {
	payload := strings.Repeat("x", 1<<20)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%q}}]}\n\ndata: [DONE]\n\n", payload)
	}))
	defer server.Close()
	p, _ := NewOpenAI(server.URL, "")
	ch, err := p.ChatStream(t.Context(), "fixture", nil, ChatOptions{})
	if err != nil {
		t.Fatal(err)
	}
	var done bool
	for event := range ch {
		if event.Error != nil {
			t.Fatal(event.Error)
		}
		if event.Done {
			done = true
			if event.Content != payload {
				t.Fatal("truncated event")
			}
		}
	}
	if !done {
		t.Fatal("missing terminal event")
	}
}
