package gateway

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/noosphere/backend/internal/gateway/providers"
	"github.com/noosphere/backend/internal/workspaces"
)

// SupportsImageInput reports the negotiated ability to attach pixels to a user message.
func (model *ModelConfig) SupportsImageInput() bool {
	if model == nil {
		return false
	}
	switch model.Provider {
	case "openai_compatible", "openai", "ollama", "deepseek", "claude", "anthropic", "gemini", "google":
		return model.visionEnabled()
	default:
		return false
	}
}

func (g *Gateway) resolveChatAttachments(ctx context.Context, model *ModelConfig, workspaceID, sessionID string, turn workspaces.AttachmentTurn, messages []map[string]string) ([]map[string]string, workspaces.AttachmentContext, error) {
	var sources workspaces.AttachmentContext
	if len(turn.IDs) == 0 && turn.OCRPurpose == "" {
		return messages, sources, nil
	}
	i := len(messages) - 1
	if i < 0 || messages[i]["role"] != "user" {
		return nil, sources, fmt.Errorf("仅能将附件加入当前用户消息")
	}
	sources, err := g.PrepareModelAttachments(ctx, model, workspaceID, sessionID, turn)
	if err != nil {
		return nil, sources, err
	}
	// Keep the stored history and request log free of the attachment body.
	out := slices.Clone(messages)
	out[i] = maps.Clone(messages[i])
	out[i]["content"] += sources.Prompt()
	return out, sources, nil
}

func modelMessages(messages []map[string]string, imageURLs []string) []providers.Message {
	out := make([]providers.Message, len(messages))
	for i, m := range messages {
		out[i] = providers.Message{Role: m["role"], Content: m["content"]}
	}
	if len(out) > 0 {
		out[len(out)-1].ImageURLs = imageURLs
	}
	return out
}

func officialDeepSeekOCRKey(model ModelConfig) string {
	if model.Provider != "deepseek" || !model.Enabled || model.Credential != nil || model.storedCredential == "" || strings.TrimSpace(model.APIKey) == "" {
		return ""
	}
	_, endpoint, problem := connectionBase(&model)
	if problem != "" || endpoint.Scheme != "https" ||
		!strings.EqualFold(endpoint.Host, "api.deepseek.com") && !strings.EqualFold(endpoint.Host, "api.deepseek.com:443") {
		return ""
	}
	return model.APIKey
}

func (g *Gateway) deepSeekOCRKey(model *ModelConfig) string {
	g.mu.RLock()
	defer g.mu.RUnlock()
	if g.config == nil {
		return ""
	}
	var fallback string
	for _, connection := range g.config.Models {
		if key := officialDeepSeekOCRKey(connection); key != "" {
			if model != nil && model.ID == connection.ID {
				return key
			}
			if fallback == "" {
				fallback = key
			}
		}
	}
	return fallback
}

func (g *Gateway) DeepSeekOCRAvailable(model *ModelConfig) bool {
	return g.deepSeekOCRKey(model) != ""
}

// PrepareModelAttachments uses OCR only for an explicit turn option. Without
// it, attachments follow the negotiated chat transport and local text parser.
func (g *Gateway) PrepareModelAttachments(ctx context.Context, model *ModelConfig, workspaceID, sessionID string, turn workspaces.AttachmentTurn) (workspaces.AttachmentContext, error) {
	if len(turn.IDs) == 0 && turn.OCRPurpose == "" {
		return workspaces.AttachmentContext{}, nil
	}
	if g.workspaceManager == nil {
		return workspaces.AttachmentContext{}, fmt.Errorf("附件存储不可用，请重新启动应用")
	}
	if turn.OCRPurpose == "" {
		return g.workspaceManager.PrepareModelAttachments(ctx, workspaceID, sessionID, turn, model.SupportsImageInput())
	}
	if !providers.ValidDeepSeekOCRPurpose(turn.OCRPurpose) || len(turn.IDs) == 0 {
		return workspaces.AttachmentContext{}, fmt.Errorf("请为 DeepSeek OCR 选择识别模式和支持的附件")
	}
	key := g.deepSeekOCRKey(model)
	if key == "" {
		return workspaces.AttachmentContext{}, fmt.Errorf("请先配置并启用使用官方地址的 DeepSeek 连接")
	}
	ctx, cancel := context.WithTimeout(ctx, providers.DeepSeekOCRTimeout)
	defer cancel()
	return g.workspaceManager.PrepareModelAttachmentsWithOCR(ctx, workspaceID, sessionID, turn, workspaces.AttachmentOCROptions{
		MaxBytes: providers.MaxDeepSeekOCRBytes,
		Recognize: func(ctx context.Context, ref workspaces.AttachmentRef, original []byte) ([]workspaces.AttachmentOCRPage, error) {
			ctx = providers.WithBeforeSend(ctx, g.ocrPreflight(ctx, model, key, workspaceID, sessionID, ref))
			return g.recognizeOCR(ctx, key, ref.Name, turn.OCRPurpose, original)
		},
	})
}

func (g *Gateway) OCRAttachmentInfo(ctx context.Context, workspaceID, sessionID, attachmentID string) (workspaces.AttachmentRef, error) {
	if g.workspaceManager == nil {
		return workspaces.AttachmentRef{}, fmt.Errorf("附件存储不可用，请重新启动应用")
	}
	return g.workspaceManager.OCRAttachmentInfo(ctx, workspaceID, sessionID, attachmentID, providers.MaxDeepSeekOCRBytes)
}

// RecognizeAttachment is used by the protected Agent tool after a concrete
// attachment upload has been authorized in that run.
func (g *Gateway) RecognizeAttachment(ctx context.Context, model *ModelConfig, workspaceID, sessionID string, expected workspaces.AttachmentRef, purpose string) (workspaces.AttachmentOCRResult, error) {
	if !providers.ValidDeepSeekOCRPurpose(purpose) {
		return workspaces.AttachmentOCRResult{}, fmt.Errorf("DeepSeek OCR 识别模式无效")
	}
	key := g.deepSeekOCRKey(model)
	if key == "" {
		return workspaces.AttachmentOCRResult{}, fmt.Errorf("请先配置并启用使用官方地址的 DeepSeek 连接")
	}
	if g.workspaceManager == nil {
		return workspaces.AttachmentOCRResult{}, fmt.Errorf("附件存储不可用，请重新启动应用")
	}
	ctx, cancel := context.WithTimeout(ctx, providers.DeepSeekOCRTimeout)
	defer cancel()
	ref, original, err := g.workspaceManager.ReadOCRAttachment(ctx, workspaceID, sessionID, expected.ID, providers.MaxDeepSeekOCRBytes)
	if err != nil {
		return workspaces.AttachmentOCRResult{}, err
	}
	if ref != expected {
		return workspaces.AttachmentOCRResult{}, fmt.Errorf("OCR 附件原件已变化，请重新批准")
	}
	ctx = providers.WithBeforeSend(ctx, g.ocrPreflight(ctx, model, key, workspaceID, sessionID, expected))
	pages, err := g.recognizeOCR(ctx, key, ref.Name, purpose, original)
	if err != nil {
		return workspaces.AttachmentOCRResult{}, err
	}
	return boundedOCRResult(ref, pages), nil
}

// The uploader may queue after it has verified the original bytes. Check the
// same approval scope and saved credential again immediately before dispatch.
func (g *Gateway) ocrPreflight(ctx context.Context, model *ModelConfig, key, workspaceID, sessionID string, expected workspaces.AttachmentRef) func() error {
	return func() error {
		if key == "" || g.deepSeekOCRKey(model) != key {
			return fmt.Errorf("OCR 连接已变化，请重新核对授权")
		}
		current, err := g.OCRAttachmentInfo(ctx, workspaceID, sessionID, expected.ID)
		if err != nil {
			return err
		}
		if current != expected {
			return fmt.Errorf("OCR 附件原件已变化，请重新批准")
		}
		return nil
	}
}

func (g *Gateway) recognizeOCR(ctx context.Context, key, name, purpose string, original []byte) ([]workspaces.AttachmentOCRPage, error) {
	if err := g.acquireCall(ctx); err != nil {
		return nil, err
	}
	defer func() { <-g.sem }()
	pages, err := providers.RecognizeDeepSeekOCR(ctx, key, name, purpose, original)
	if err != nil {
		return nil, err
	}
	result := make([]workspaces.AttachmentOCRPage, 0, len(pages))
	for _, p := range pages {
		result = append(result, workspaces.AttachmentOCRPage{Page: p.Page, Text: p.Text, Truncated: p.Truncated})
	}
	return result, nil
}

// The Agent keeps at most 16,000 bytes of structured tool observations.
func boundedOCRResult(ref workspaces.AttachmentRef, pages []workspaces.AttachmentOCRPage) workspaces.AttachmentOCRResult {
	result := workspaces.AttachmentOCRResult{
		AttachmentID: ref.ID, Name: ref.Name, SourceHash: ref.SourceHash,
		Pages: []workspaces.AttachmentOCRPage{}, Truncated: true,
	}
	base, _ := json.Marshal(result)
	remaining := (14 << 10) - len(base)
	result.Truncated = false
	for _, page := range pages {
		encoded, _ := json.Marshal(page)
		if len(encoded)+1 > remaining {
			result.Truncated = true
			if prefix, ok := fitOCRPage(page, remaining-1); ok {
				result.Pages = append(result.Pages, prefix)
			}
			break
		}
		result.Pages = append(result.Pages, page)
		result.Truncated = result.Truncated || page.Truncated
		remaining -= len(encoded) + 1
	}
	return result
}

func fitOCRPage(page workspaces.AttachmentOCRPage, limit int) (workspaces.AttachmentOCRPage, bool) {
	original := page.Text
	page.Truncated = true
	page.Text = ""
	empty, _ := json.Marshal(page)
	if len(empty) > limit {
		return page, false
	}
	low, high := 0, min(len(original), limit)
	prefix := func(size int) string {
		for size < len(original) && !utf8.RuneStart(original[size]) {
			size--
		}
		return original[:size]
	}
	for low < high {
		middle := (low + high + 1) / 2
		page.Text = prefix(middle)
		encoded, _ := json.Marshal(page)
		if len(encoded) <= limit {
			low = middle
		} else {
			high = middle - 1
		}
	}
	page.Text = prefix(low)
	return page, true
}
