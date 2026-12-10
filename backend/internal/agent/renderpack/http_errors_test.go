package renderpack

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRenderPackJSONErrors(t *testing.T) {
	mux := http.NewServeMux()
	RegisterRoutes(mux, t.TempDir())
	for _, tc := range []struct {
		body   string
		status int
	}{{"{", 400}, {`{"kind":"html"} {}`, 400}, {`{"extra":1}`, 400}, {`{"kind":"unknown"}`, 409}} {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/agent/render-pack", strings.NewReader(tc.body)))
		var v map[string]string
		if w.Code != tc.status || w.Header().Get("Content-Type") != "application/json" || json.Unmarshal(w.Body.Bytes(), &v) != nil || v["error"] == "" {
			t.Fatalf("%q: %d %s", tc.body, w.Code, w.Body)
		}
	}
}
