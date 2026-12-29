package gateway

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/noosphere/backend/internal/gateway/secure"
	"github.com/noosphere/backend/internal/workspaces"
)

func TestDeepSeekOCRUsesSavedOfficialCredentials(t *testing.T) {
	g := NewWithSecretStore(filepath.Join(t.TempDir(), "models.yaml"), &fixtureSecretStore{status: secure.NotFound})
	for _, entry := range []struct{ id, provider, base, key string }{
		{"relay", "deepseek", "https://api.deepseek.com.relay.example/v1", "sk-relay-fixture-key"},
		{"compat", "openai_compatible", "https://api.deepseek.com/v1", "sk-compat-fixture-key"},
		{"cleartext", "deepseek", "http://api.deepseek.com/v1", "sk-cleartext-fixture-key"},
		{"wrong-port", "deepseek", "https://api.deepseek.com:444/v1", "sk-wrong-port-fixture-key"},
		{"no-key", "deepseek", "https://api.deepseek.com/v1", ""},
		{"official", "deepseek", "https://api.deepseek.com/v1", "sk-official-fixture-key"},
		{"preferred", "deepseek", "https://api.deepseek.com", "sk-preferred-fixture-key"},
	} {
		input, _ := json.Marshal(map[string]any{"id": entry.id, "provider": entry.provider, "name": entry.id, "base_url": entry.base, "api_key": entry.key, "model_name": "deepseek-flash"})
		rec := httptest.NewRecorder()
		g.HandleAddModel(rec, httptest.NewRequest("POST", "/", strings.NewReader(string(input))))
		if rec.Code != 201 {
			t.Fatalf("save %s: status=%d body=%s", entry.id, rec.Code, rec.Body.String())
		}
		if entry.id != "official" && entry.id != "preferred" && g.DeepSeekOCRAvailable(g.findModelByID(entry.id)) {
			t.Fatalf("invalid credential enabled OCR: %s", entry.id)
		}
	}
	g.ReloadConfig()
	if !g.DeepSeekOCRAvailable(nil) || g.deepSeekOCRKey(g.findModelByID("relay")) != "sk-official-fixture-key" ||
		g.deepSeekOCRKey(g.findModelByID("preferred")) != "sk-preferred-fixture-key" {
		t.Fatal("OCR did not choose the configured official credential")
	}
	rec := httptest.NewRecorder()
	g.HandleListModels(rec, httptest.NewRequest("GET", "/", nil))
	if !strings.Contains(rec.Body.String(), `"deepseek_ocr_available":true`) || strings.Contains(rec.Body.String(), "sk-") {
		t.Fatal("OCR capability incorrectly disclosed or omitted")
	}
	g.secretStore = &fixtureSecretStore{status: secure.Locked}
	g.ReloadConfig()
	if g.DeepSeekOCRAvailable(nil) {
		t.Fatal("an unreadable credential must not enable OCR")
	}
}

func TestDeepSeekOCRToolResultStaysStructuredWithLargeEscapedText(t *testing.T) {
	ref := workspaces.AttachmentRef{ID: "scan", Name: "扫描文件.pdf", SourceHash: strings.Repeat("a", 64)}
	result := boundedOCRResult(ref, []workspaces.AttachmentOCRPage{
		{Page: 1, Text: "第一页", Truncated: true},
		{Page: 2, Text: strings.Repeat("表格 <\n> ", 5000)},
		{Page: 3, Text: "第三页"},
	})
	payload, err := json.Marshal(result)
	if err != nil || !json.Valid(payload) || len(payload) > 14<<10 || !result.Truncated || len(result.Pages) != 2 ||
		result.Pages[1].Page != 2 || result.Pages[1].Text == "" || !utf8.ValidString(result.Pages[1].Text) || !result.Pages[1].Truncated {
		t.Fatalf("expected bounded structured OCR tool result: len=%d pages=%d err=%v", len(payload), len(result.Pages), err)
	}
}

func TestOCRGuardRechecksSelectedConnectionAndAttachment(t *testing.T) {
	g, manager, ws := publicSelectionGateway(t)
	m := ModelConfig{ID: "ocr", Provider: "deepseek", BaseURL: "https://api.deepseek.com/v1", Enabled: true, APIKey: "fixture-ocr-key", storedCredential: "fixture-reference"}
	g.config.Models = append(g.config.Models, m)
	mux := http.NewServeMux()
	manager.RegisterRoutes(mux)
	var file bytes.Buffer
	if err := png.Encode(&file, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	meta, _ := json.Marshal(map[string]any{"workspace_id": ws.ID, "session_id": "ocr-session", "id": "ocr-image", "project_path": ws.ProjectPath, "name": "page.png", "size": file.Len()})
	req := httptest.NewRequest("POST", "/api/chat-attachments/stage", &file)
	req.Header.Set("X-Noosphere-Attachment", url.PathEscape(string(meta)))
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("stage: %d %s", rec.Code, rec.Body)
	}
	ref, err := g.OCRAttachmentInfo(t.Context(), ws.ID, "ocr-session", "ocr-image")
	if err != nil {
		t.Fatal(err)
	}
	validate := g.ocrPreflight(t.Context(), &m, m.APIKey, ws.ID, "ocr-session", ref)
	if err := validate(); err != nil {
		t.Fatal(err)
	}
	g.config.Models[len(g.config.Models)-1].Enabled = false
	if err := validate(); err == nil {
		t.Fatal("disabled OCR credential accepted")
	}
	g.config.Models[len(g.config.Models)-1].Enabled = true
	foreign := g.ocrPreflight(t.Context(), &m, m.APIKey, ws.ID, "another-session", ref)
	if err := foreign(); err == nil {
		t.Fatal("foreign attachment scope accepted")
	}
	ref.SourceHash = "previous-version"
	stale := g.ocrPreflight(t.Context(), &m, m.APIKey, ws.ID, "ocr-session", ref)
	if err := stale(); err == nil {
		t.Fatal("stale OCR attachment version accepted")
	}
}
