package main

import (
	"encoding/json"
	"errors"
	"github.com/noosphere/backend/internal/core"
	"net/http/httptest"
	"testing"
)

func TestHealthExposesSubsystemFailure(t *testing.T) {
	lc := core.New()
	for _, failed := range []bool{false, true} {
		if failed {
			lc.SetError("nebula", errors.New("本机索引不可用"))
		}
		r := httptest.NewRecorder()
		healthHandler(lc)(r, httptest.NewRequest("GET", "/health", nil))
		var h struct {
			Status   string
			Degraded bool
			Failed   []string `json:"failed_modules"`
		}
		if err := json.Unmarshal(r.Body.Bytes(), &h); err != nil {
			t.Fatal(err)
		}
		if r.Code != 200 || h.Status != "ok" || h.Degraded != failed || h.Failed == nil || (failed && (len(h.Failed) != 1 || h.Failed[0] != "nebula")) {
			t.Fatal(r.Code, h)
		}
	}
}
