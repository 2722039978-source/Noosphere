package providers

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestDeepSeekOCRPostsOnlyOfficialMultipartFields(t *testing.T) {
	const key = "sk-ocr-fixture-secret"
	original := []byte("%PDF-fixture")
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/tools/ocr" || r.Method != http.MethodPost || r.Header.Get("Authorization") != "Bearer "+key || r.ContentLength <= int64(len(original)) {
			t.Errorf("unexpected OCR request: %s %s", r.Method, r.URL.Path)
		}
		reader, err := r.MultipartReader()
		if err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		fields := map[string]string{}
		for {
			part, err := reader.NextPart()
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				t.Error(err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			value, err := io.ReadAll(part)
			if err != nil {
				t.Error(err)
			}
			if _, duplicate := fields[part.FormName()]; duplicate {
				t.Errorf("duplicate form field %s", part.FormName())
			}
			fields[part.FormName()] = string(value)
			if part.FormName() == "file" && part.FileName() != "合同.pdf" {
				t.Errorf("incorrect file name %q", part.FileName())
			}
		}
		if len(fields) != 2 || fields["purpose"] != "rich_layout_recognition" || !bytes.Equal(original, []byte(fields["file"])) {
			t.Errorf("incorrect OCR form: %+v", fields)
		}
		fmt.Fprintf(w, `{"pages":[{"index":0,"text":"第一页"},{"index":1,"text":"第二页 %s","finish_reason":"length"}]}`, key)
	}))
	defer upstream.Close()
	pages, err := requestDeepSeekOCR(t.Context(), upstream.Client(), upstream.URL+"/v1/tools/ocr", key, "合同.pdf", "rich_layout_recognition", original)
	if err != nil || len(pages) != 2 || pages[0].Page != 1 || pages[0].Text != "第一页" || pages[1].Page != 2 ||
		pages[1].Text != "第二页 [redacted]" || !pages[1].Truncated {
		t.Fatalf("OCR pages=%+v err=%v", pages, err)
	}
}

func TestDeepSeekOCRRejectsBadRequestsAndBoundsResponses(t *testing.T) {
	const key = "sk-ocr-fixture-secret"
	for _, tc := range []struct {
		name, purpose, want string
		original            []byte
	}{
		{"purpose", "wrong", "模式", []byte("document")},
		{"empty", "text_recognition", "大小", nil},
		{"size", "text_recognition", "大小", make([]byte, MaxDeepSeekOCRBytes+1)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := requestDeepSeekOCR(t.Context(), &http.Client{}, "http://127.0.0.1:1/v1/tools/ocr", key, "a.pdf", tc.purpose, tc.original)
			if err == nil || !strings.Contains(err.Error(), tc.want) || strings.Contains(err.Error(), key) {
				t.Fatalf("incorrect OCR error: %v", err)
			}
		})
	}
	for _, tc := range []struct {
		name, body, want string
		status           int
	}{
		{"upstream status", key, "HTTP 401", 401},
		{"oversize", strings.Repeat("x", maxDeepSeekOCRResponseBytes+1), "结果过大", 200},
		{"malformed JSON", key, "响应无效", 200},
		{"error inside 200", "{\"error\":{\"code\":\"gateway_timeout_error\",\"message\":\"" + key + "\"}}", "识别超时", 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.status)
				io.WriteString(w, tc.body)
			}))
			defer upstream.Close()
			_, err := requestDeepSeekOCR(t.Context(), upstream.Client(), upstream.URL+"/v1/tools/ocr", key, "a.pdf", "text_recognition", []byte("document"))
			if err == nil || !strings.Contains(err.Error(), tc.want) || strings.Contains(err.Error(), key) {
				t.Fatalf("incorrect OCR error: %v", err)
			}
		})
	}
}

func TestDeepSeekOCRDoesNotRedirectAndObeysCancellation(t *testing.T) {
	const key = "sk-ocr-fixture-secret"
	redirected := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("OCR redirected away from configured origin")
	}))
	defer redirected.Close()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, redirected.URL, http.StatusTemporaryRedirect)
	}))
	defer upstream.Close()
	_, err := requestDeepSeekOCR(t.Context(), upstream.Client(), upstream.URL+"/v1/tools/ocr", key, "a.pdf", "text_recognition", []byte("document"))
	if err == nil || !strings.Contains(err.Error(), "HTTP 307") {
		t.Fatalf("incorrect redirect failure: %v", err)
	}

	ctx, cancel := context.WithDeadline(t.Context(), time.Now().Add(-time.Second))
	defer cancel()
	_, err = requestDeepSeekOCR(ctx, upstream.Client(), upstream.URL+"/v1/tools/ocr", key, "a.pdf", "text_recognition", []byte("document"))
	if !errors.Is(err, context.DeadlineExceeded) || strings.Contains(err.Error(), key) {
		t.Fatalf("incorrect cancelled OCR error: %v", err)
	}
}

func TestOCRPreflightDenialDoesNotUploadOrBecomeNetworkError(t *testing.T) {
	denied := errors.New("attachment no longer approved")
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("revoked OCR attachment forwarded") }))
	defer upstream.Close()
	ctx := WithBeforeSend(t.Context(), func() error { return denied })
	ctx, attempts := WithAttempts(ctx)
	_, err := requestDeepSeekOCR(ctx, upstream.Client(), upstream.URL, "fixture-key", "a.pdf", "text_recognition", []byte("fixture"))
	if !errors.Is(err, denied) || attempts.Count() != 0 {
		t.Errorf("failed preflight: calls=%d err=%v", attempts.Count(), err)
	}
}
