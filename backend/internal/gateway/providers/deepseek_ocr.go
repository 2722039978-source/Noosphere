package providers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"strings"
	"time"
)

const (
	deepSeekOCREndpoint         = "https://api.deepseek.com/v1/tools/ocr"
	MaxDeepSeekOCRBytes         = 100 << 20
	maxDeepSeekOCRResponseBytes = 8 << 20
	DeepSeekOCRTimeout          = 180 * time.Second
)

type DeepSeekOCRPage struct {
	Page      int
	Text      string
	Truncated bool
}

func ValidDeepSeekOCRPurpose(purpose string) bool {
	return purpose == "rich_layout_recognition" || purpose == "text_recognition"
}

func RecognizeDeepSeekOCR(ctx context.Context, apiKey, filename, purpose string, original []byte) ([]DeepSeekOCRPage, error) {
	return requestDeepSeekOCR(ctx, &http.Client{Timeout: DeepSeekOCRTimeout}, deepSeekOCREndpoint, apiKey, filename, purpose, original)
}

func requestDeepSeekOCR(ctx context.Context, client *http.Client, endpoint, apiKey, filename, purpose string, original []byte) ([]DeepSeekOCRPage, error) {
	if !ValidDeepSeekOCRPurpose(purpose) {
		return nil, fmt.Errorf("DeepSeek OCR 识别模式无效")
	}
	if strings.TrimSpace(apiKey) == "" {
		return nil, fmt.Errorf("DeepSeek OCR 需要官方连接凭证")
	}
	if len(original) == 0 || len(original) > MaxDeepSeekOCRBytes {
		return nil, fmt.Errorf("DeepSeek OCR 文件大小必须在 1 字节至 100 MiB 之间")
	}
	if strings.TrimSpace(filename) == "" || strings.ContainsAny(filename, "/\\\r\n\x00") {
		return nil, fmt.Errorf("DeepSeek OCR 文件名无效")
	}

	// Insert the verified bytes between the multipart headers and trailer
	// without buffering a second copy of the original.
	var envelope bytes.Buffer
	form := multipart.NewWriter(&envelope)
	if err := form.WriteField("purpose", purpose); err != nil {
		return nil, fmt.Errorf("无法构造 DeepSeek OCR 请求")
	}
	if _, err := form.CreateFormFile("file", filename); err != nil {
		return nil, fmt.Errorf("无法构造 DeepSeek OCR 文件字段")
	}
	headerEnd := envelope.Len()
	if err := form.Close(); err != nil {
		return nil, fmt.Errorf("无法构造 DeepSeek OCR 请求")
	}
	body := io.MultiReader(bytes.NewReader(envelope.Bytes()[:headerEnd]), bytes.NewReader(original), bytes.NewReader(envelope.Bytes()[headerEnd:]))
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, body)
	if err != nil {
		return nil, fmt.Errorf("无法构造 DeepSeek OCR 请求")
	}
	req.ContentLength = int64(envelope.Len() + len(original))
	req.Header.Set("Content-Type", form.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+apiKey)

	resp, err := sendChatRequest(client, req)
	if err != nil {
		if denied, ok := err.(*sendCheckError); ok {
			return nil, denied
		}
		if cause := ctx.Err(); cause != nil {
			return nil, fmt.Errorf("DeepSeek OCR 已取消或超时: %w", cause)
		}
		return nil, fmt.Errorf("DeepSeek OCR 连接失败或超时")
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("DeepSeek OCR 请求失败 (HTTP %d)", resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxDeepSeekOCRResponseBytes+1))
	if err != nil {
		if cause := ctx.Err(); cause != nil {
			return nil, fmt.Errorf("DeepSeek OCR 已取消或超时: %w", cause)
		}
		return nil, fmt.Errorf("无法读取 DeepSeek OCR 结果")
	}
	if len(raw) > maxDeepSeekOCRResponseBytes {
		return nil, fmt.Errorf("DeepSeek OCR 结果过大，请拆分文件后重试")
	}

	var result struct {
		Error *struct {
			Code string `json:"code"`
		} `json:"error"`
		Pages []struct {
			Index        *int   `json:"index"`
			Text         string `json:"text"`
			FinishReason string `json:"finish_reason"`
		} `json:"pages"`
	}
	if json.Unmarshal(raw, &result) != nil {
		return nil, fmt.Errorf("DeepSeek OCR 响应无效")
	}
	if result.Error != nil {
		if result.Error.Code == "gateway_timeout_error" {
			return nil, fmt.Errorf("DeepSeek OCR 识别超时，请拆分文件后重试")
		}
		return nil, fmt.Errorf("DeepSeek OCR 无法识别该文件，请确认文件可打开且未加密")
	}
	if len(result.Pages) == 0 || len(result.Pages) > 1000 {
		return nil, fmt.Errorf("DeepSeek OCR 响应无效")
	}
	pages := make([]DeepSeekOCRPage, 0, len(result.Pages))
	for i, page := range result.Pages {
		if page.Index != nil && *page.Index != i {
			return nil, fmt.Errorf("DeepSeek OCR 返回的页码无效")
		}
		text := strings.ReplaceAll(page.Text, apiKey, "[redacted]")
		pages = append(pages, DeepSeekOCRPage{Page: i + 1, Text: text, Truncated: page.FinishReason == "length"})
	}
	return pages, nil
}
