package middleware

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestMiddlewareJSONErrors(t *testing.T) {
	for _, tc := range []struct {
		origin, auth, key string
		code              int
	}{{"foreign", "", "", 403}, {"", "wrong", "key", 401}, {"", "", "", 503}, {"", "Bearer key", "key", 500}} {
		h := Chain(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("test") }), Recovery, CORS(nil), BearerAuth(tc.key))
		r := httptest.NewRequest("GET", "/health", nil)
		r.Header.Set("Origin", tc.origin)
		r.Header.Set("Authorization", tc.auth)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		var v map[string]string
		if w.Code != tc.code || w.Header().Get("Content-Type") != "application/json" || json.Unmarshal(w.Body.Bytes(), &v) != nil || v["error"] == "" {
			t.Fatalf("%d %s", w.Code, w.Body)
		}
	}
}
