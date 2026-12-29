package gateway

import (
	"context"
	"encoding/json"
	stderrors "errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/noosphere/backend/internal/errors"
	"github.com/noosphere/backend/internal/gateway/providers"
	"github.com/noosphere/backend/internal/workspaces"
)

// acquireCall shares one concurrency budget between streaming and regular calls.
// Both a queued request and its eventual upstream request obey the caller's context.
func (g *Gateway) acquireCall(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	timer := time.NewTimer(60 * time.Second)
	defer timer.Stop()
	select {
	case g.sem <- struct{}{}:
		if err := ctx.Err(); err != nil {
			<-g.sem
			return err
		}
		return nil
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return errors.New(errors.ErrUnavailable, errors.CatGateway, "too many concurrent requests")
	}
}

func (g *Gateway) appendLog(entry CallLog, credential string) {
	entry.RequestPreview = providers.RedactCredential(entry.RequestPreview, credential)
	entry.ResponsePreview = providers.RedactCredential(entry.ResponsePreview, credential)
	entry.Error = providers.RedactCredential(entry.Error, credential)
	g.mu.Lock()
	defer g.mu.Unlock()
	g.logs = append(g.logs, entry)
	if len(g.logs) > 500 {
		g.logs = g.logs[len(g.logs)-500:]
	}
}

func streamLogStatus(err error) string {
	switch {
	case err == nil:
		return "ok"
	case stderrors.Is(err, context.Canceled):
		return "cancelled"
	case stderrors.Is(err, io.ErrUnexpectedEOF):
		return "interrupted"
	default:
		return "error"
	}
}

// Provider diagnostics can echo the submitted material. Keep it out of
// saved errors, handoffs and operational logs.
func safeInferenceError(err error) error {
	var httpErr *providers.UpstreamHTTPError
	var streamErr *providers.UpstreamStreamError
	if stderrors.As(err, &httpErr) {
		return fmt.Errorf("%s (HTTP %d)", connectionProblem(err, false).message, httpErr.Status)
	}
	if stderrors.As(err, &streamErr) {
		return fmt.Errorf("服务中断了生成，已收到的内容只作草稿保留")
	}
	return err
}

func (g *Gateway) HandleChatStream(w http.ResponseWriter, r *http.Request) {
	g.handleChatStream(w, r, 120*time.Second, 15*time.Second)
}

func (g *Gateway) handleChatStream(w http.ResponseWriter, r *http.Request, idleBudget, heartbeatInterval time.Duration) {
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	var body struct {
		RequestID      string                    `json:"request_id"`
		WorkspaceID    string                    `json:"workspace_id"`
		SessionID      string                    `json:"session_id"`
		Messages       []map[string]string       `json:"messages"`
		ModelID        string                    `json:"model_id"`
		Project        string                    `json:"project"`
		SystemPrompt   string                    `json:"system_prompt"`
		Temperature    *float64                  `json:"temperature"`
		MaxTokens      int                       `json:"max_tokens"`
		AttachmentTurn workspaces.AttachmentTurn `json:"attachment_turn"`
		Preview        bool                      `json:"preview"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		errors.WriteHTTP(w, r, errors.InvalidInput(errors.CatGateway, "invalid request body"))
		return
	}
	if body.Preview && (strings.TrimSpace(body.ModelID) == "" || body.SessionID != "" || body.AttachmentTurn.MessageID != "" ||
		len(body.AttachmentTurn.IDs) != 0 || body.AttachmentTurn.Question != "" || body.AttachmentTurn.OCRPurpose != "") {
		errors.WriteHTTP(w, r, errors.InvalidInput(errors.CatGateway, "模型试聊需要明确选择模型，且仅接收文本"))
		return
	}
	model, modelErr := g.SessionModel(body.WorkspaceID, body.SessionID, body.ModelID)
	if modelErr != nil {
		errors.WriteHTTP(w, r, errors.InvalidInput(errors.CatGateway, modelErr.Error()))
		return
	}
	if err := model.credentialError(); err != nil {
		errors.WriteHTTP(w, r, err)
		return
	}
	if body.Preview {
		endpoints, problem := connectionEndpoints(model)
		if problem != "" || !endpoints.local {
			errors.WriteHTTP(w, r, errors.InvalidInput(errors.CatGateway, "试聊仅支持本机回环模型，请重新选择连接"))
			return
		}
	}
	if _, ok := w.(http.Flusher); !ok {
		errors.WriteHTTP(w, r, errors.Internal(errors.CatGateway, "streaming not supported"))
		return
	}

	ctx := r.Context()
	start := time.Now()
	var full strings.Builder
	var callErr error
	var execution *workspaces.Execution
	var messages []map[string]string
	var attachments workspaces.AttachmentContext
	prepare := func() bool {
		messages, attachments, callErr = g.resolveChatAttachments(ctx, model, body.WorkspaceID, body.SessionID, body.AttachmentTurn, body.Messages)
		if callErr != nil && r.Context().Err() == nil {
			errors.WriteHTTP(w, r, errors.InvalidInput(errors.CatGateway, callErr.Error()))
		}
		return callErr == nil
	}
	if body.AttachmentTurn.OCRPurpose == "" && !prepare() {
		// Reject a local attachment validation failure before admitting the
		// request ID, so the client can correct the attachments and retry.
		return
	}
	if g.workspaceManager != nil && !body.Preview {
		var err error
		ctx, execution, err = g.workspaceManager.Start(ctx, workspaces.Run{ID: body.RequestID, WorkspaceID: body.WorkspaceID, SessionID: body.SessionID, Kind: "chat", Title: "AI 对话", ModelID: model.ID})
		if err != nil {
			errors.WriteHTTP(w, r, errors.Wrap(err, errors.ErrUnavailable, errors.CatGateway, "cannot start chat task"))
			return
		}
		execution.Emit("queued", "等待模型调用额度", nil)
		defer func() {
			if err := execution.Finish(map[string]any{"content": full.String(), "model_id": model.ID}, callErr); err != nil {
				log.Printf("[workspaces] could not finish chat task %s: %v", execution.ID, err)
			}
		}()
	}
	if body.AttachmentTurn.OCRPurpose != "" {
		if !prepare() {
			return
		}

	}
	if execution != nil && len(attachments.Citations) > 0 {
		execution.Emit("attachments", "已准备附件引用", attachments)
	}
	ctx, attempts := providers.WithAttempts(ctx)
	var receipt providers.StreamChunk
	if !body.Preview {
		defer func() {
			entry := CallLog{
				ID:      fmt.Sprintf("log-%d", time.Now().UnixNano()),
				ModelID: model.ID, Provider: model.Provider, Project: body.Project,
				RequestPreview: g.preview(body.Messages), ResponsePreview: previewText(full.String()),
				Status: streamLogStatus(callErr), LatencyMs: float64(time.Since(start)) / float64(time.Millisecond),
				Attempts: attempts.Count(), UsageKnown: receipt.UsageKnown, TokensIn: receipt.TokensIn, TokensOut: receipt.TokensOut,
				ReportedModel: previewText(sanitizeProbeField(receipt.Model, model.APIKey)),
				Timestamp:     time.Now().Format(time.RFC3339),
			}
			if callErr != nil {
				entry.Error = callErr.Error()
			}
			g.appendLog(entry, model.APIKey)
		}()
	}

	// Share the queue budget between foreground admission and semaphore wait.
	// Do not attach its deadline to the inference stream after admission.
	queueCtx, stopQueue := context.WithTimeout(ctx, 60*time.Second)
	defer stopQueue()
	foregroundDone, err := g.beginInteractive(queueCtx)
	if err != nil {
		callErr = err
		if r.Context().Err() == nil {
			errors.WriteHTTP(w, r, errors.Wrap(err, errors.ErrUnavailable, errors.CatGateway, "等待前台推理资源失败，请稍后重试"))
		}
		return
	}
	defer foregroundDone()
	if callErr = g.acquireCall(queueCtx); callErr != nil {
		if r.Context().Err() == nil {
			errors.WriteHTTP(w, r, errors.Wrap(callErr, errors.ErrUnavailable, errors.CatGateway, "模型调用排队超时或已取消，请稍后重试"))
		}
		return
	}
	stopQueue()
	defer func() { <-g.sem }()
	if execution != nil {
		execution.Emit("waiting", "正在连接模型", nil)
	}
	provider, err := g.getOrCreateProvider(model)
	if err != nil {
		callErr = err
		errors.WriteHTTP(w, r, errors.Wrap(err, errors.ErrInternal, errors.CatGateway, "provider init failed"))
		return
	}
	pMsgs := modelMessages(messages, attachments.ImageURLs)
	maxT := model.OutputTokens(body.MaxTokens)
	if body.Preview && (maxT < 1 || maxT > 768) {
		maxT = 768
	}
	finishInference := g.countInference(false)
	streamCtx, cancelStream := context.WithCancelCause(ctx)
	stopStream := func() { cancelStream(context.Canceled) }
	// Bound the initial headers as well as error bodies, including a peer
	// that flushes a non-success status and never finishes its explanation.
	idle := time.AfterFunc(idleBudget, func() { cancelStream(context.DeadlineExceeded) })
	defer idle.Stop()
	opts := model.requestOptions(body.Temperature, maxT, body.SystemPrompt)
	var ch <-chan providers.StreamChunk
	streaming := model.ProtocolOptions.Streaming == nil || *model.ProtocolOptions.Streaming
	if streaming {
		ch, err = provider.ChatStream(streamCtx, model.ModelName, pMsgs, opts)
		if err != nil && model.ProtocolOptions.Streaming == nil && rejectedStreaming(err) && attempts.Count() < providers.MaxRequestAttempts {
			finishInference()
			finishInference = g.countInference(false)
			streaming = false
		}
	}
	if !streaming {
		var reply *providers.ChatResponse
		reply, err = provider.Chat(streamCtx, model.ModelName, pMsgs, opts)
		if reply != nil {
			result := make(chan providers.StreamChunk, 1)
			result <- providers.TerminalChunk(reply, err)
			close(result)
			ch = result
			err = nil
		} else if err == nil {
			err = &providers.IncompleteError{Reason: "empty"}
		}
	}
	if err != nil {
		cause := context.Cause(streamCtx)
		stopStream()
		finishInference()
		callErr = safeInferenceError(err)
		if ctx.Err() != nil {
			callErr = ctx.Err()
		}
		if r.Context().Err() == nil {
			code := errors.ErrUnavailable
			// Preserve the short connection diagnostic in the requesting chat.
			// The task and log retain the sanitized status in callErr.
			detail := "连接模型失败：" + previewText(providers.RedactCredential(err.Error(), model.APIKey))
			if stderrors.Is(cause, context.DeadlineExceeded) || stderrors.Is(err, context.DeadlineExceeded) {
				code = errors.ErrTimeout
				callErr = context.DeadlineExceeded
				detail = "等待模型响应超时，请检查模型服务后重试"
			}
			errors.WriteHTTP(w, r, errors.Wrap(callErr, code, errors.CatGateway, detail))
		}
		return
	}
	// 关闭生产者并等待通道结束后释放推理额度，任务状态保留原始请求结果。
	defer func() {
		stopStream()
		for range ch {
		}
		finishInference()
	}()
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	controller := http.NewResponseController(w)
	// Scope the deadline to a single frame. In HTTP/2 an expired write
	// deadline cannot be extended while waiting for the next token/heartbeat.
	writeFrame := func(line string) error {
		_ = controller.SetWriteDeadline(time.Now().Add(10 * time.Second))
		defer controller.SetWriteDeadline(time.Time{})
		if line != "" {
			if _, err := io.WriteString(w, line); err != nil {
				return err
			}
		}
		return controller.Flush()
	}
	writeEvent := func(event any) error {
		data, err := json.Marshal(event)
		if err != nil {
			return err
		}
		return writeFrame("data: " + string(data) + "\n\n")
	}
	if err := writeFrame(""); err != nil {
		callErr = err
		return
	}
	if body.AttachmentTurn.OCRPurpose != "" && len(attachments.Citations) > 0 {
		callErr = writeEvent(map[string]any{"type": "attachments", "attachment_citations": attachments.Citations})
		if callErr != nil {
			return
		}
	}
	fail := func(err error) {
		callErr = safeInferenceError(err)
		if ctx.Err() != nil {
			callErr = ctx.Err()
		}
		if r.Context().Err() == nil {
			status := "failed"
			if stderrors.Is(callErr, context.Canceled) {
				status = "cancelled"
			}
			detail := previewText(providers.RedactCredential(callErr.Error(), model.APIKey))
			if stderrors.Is(callErr, context.DeadlineExceeded) {
				detail = "模型长时间没有输出，请检查服务后重试"
			}
			_ = writeEvent(map[string]string{"type": "error", "error": detail, "status": status})
		}
	}
	heartbeat := time.NewTicker(heartbeatInterval)
	defer heartbeat.Stop()
	firstToken := true
	for {
		select {
		case <-heartbeat.C:
			if callErr = writeFrame(": keepalive\n\n"); callErr != nil {
				return
			}
		case <-streamCtx.Done():
			fail(context.Cause(streamCtx))
			return
		case chunk, ok := <-ch:
			if streamCtx.Err() != nil {
				fail(context.Cause(streamCtx))
				return
			}
			if !ok {
				fail(fmt.Errorf("stream ended without a completion marker: %w", io.ErrUnexpectedEOF))
				return
			}
			if chunk.Error != nil || chunk.Done {
				receipt = chunk
			}
			if chunk.Error != nil {
				// A non-streaming adapter may return its only visible text
				// alongside the error. Emit it exactly once before the failure.
				if full.Len() == 0 && chunk.Content != "" {
					full.WriteString(chunk.Content)
					if callErr = writeEvent(map[string]string{"type": "token", "token": chunk.Content}); callErr != nil {
						return
					}
				}
				fail(chunk.Error)
				return
			}
			if chunk.Token != "" || chunk.ReasoningContent != "" {
				idle.Reset(idleBudget)
			}
			if firstToken && (chunk.Token != "" || chunk.ReasoningContent != "") {
				if execution != nil {
					execution.Emit("streaming", "正在生成回复", nil)
				}
				firstToken = false
			}
			if chunk.ReasoningContent != "" {
				if callErr = writeEvent(map[string]string{"type": "reasoning", "reasoning_content": chunk.ReasoningContent}); callErr != nil {
					return
				}
			}
			if chunk.Token != "" {
				full.WriteString(chunk.Token)
				if callErr = writeEvent(map[string]string{"type": "token", "token": chunk.Token}); callErr != nil {
					return
				}
			}
			if chunk.Done {
				// Content is an authoritative final snapshot, never an additional delta.
				if chunk.Content != "" {
					full.Reset()
					full.WriteString(chunk.Content)
				}
				if strings.TrimSpace(full.String()) == "" {
					fail(&providers.IncompleteError{Reason: "empty"})
					return
				}
				if execution != nil {
					if err := execution.Finish(map[string]any{"content": full.String(), "model_id": model.ID}, nil); err != nil {
						// Finish releases its context. Preserve the storage error instead
						// of reporting that internal release as a user cancellation.
						callErr = fmt.Errorf("save chat result: %w", err)
						_ = writeEvent(map[string]string{"type": "error", "error": callErr.Error(), "status": "failed"})
						return
					}
					committed, err := g.workspaceManager.Run(execution.ID)
					if err != nil || committed.Status != "completed" {
						// A concurrent task-center cancellation may have won the commit.
						callErr = context.Canceled
						status := "cancelled"
						if err != nil {
							callErr = err
							status = "failed"
						} else if committed.Error != "" {
							callErr = fmt.Errorf("%s", committed.Error)
							status = "failed"
						}
						detail := previewText(providers.RedactCredential(callErr.Error(), model.APIKey))
						if stderrors.Is(callErr, context.DeadlineExceeded) {
							detail = "模型长时间没有输出，请检查服务后重试"
						}
						_ = writeEvent(map[string]string{"type": "error", "error": detail, "status": status})
						return
					}
				}
				callErr = writeEvent(map[string]string{"type": "done", "content": full.String(), "status": "completed"})
				return
			}
		}
	}
}

func rejectedStreaming(err error) bool {
	var upstream *providers.UpstreamHTTPError
	return stderrors.As(err, &upstream) && streamHint(upstream.Status, upstream.Detail) == "nonstream"
}

func previewText(content string) string {
	runes := []rune(content)
	if len(runes) > 200 {
		return string(runes[:200])
	}
	return content
}
