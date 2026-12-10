package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDevOpsMethodAndDiagnosisJSON(t *testing.T) {
	mux := http.NewServeMux()
	NewHandler(nil).RegisterRoutes(mux)
	for _, tc := range []struct {
		method, path, body string
		status             int
	}{
		{"POST", "status", "", 405}, {"POST", "metrics", "", 405}, {"POST", "tools", "", 405},
		{"GET", "diagnose", "", 405}, {"GET", "tools/execute", "", 405}, {"GET", "loop", "", 405},
		{"POST", "diagnose", "{", 400}, {"POST", "diagnose", "{} {}", 400},
	} {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(tc.method, "/api/v1/devops/"+tc.path, strings.NewReader(tc.body)))
		if w.Code != tc.status {
			t.Errorf("%s %s = %d, want %d", tc.method, tc.path, w.Code, tc.status)
		}
	}
}
