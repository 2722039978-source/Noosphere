package api

import (
	"encoding/json"
	"github.com/noosphere/backend/internal/nebula/engine"
	"github.com/noosphere/backend/internal/nebula/service"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSessionListingRetainsEmptyAndExternalSessions(t *testing.T) {
	eng, err := engine.Open(engine.DefaultOptions(t.TempDir()))
	if err != nil {
		t.Fatal(err)
	}
	defer eng.Close()
	s := NewServer(eng)
	for _, bad := range []string{"{", "{} {}"} {
		w := httptest.NewRecorder()
		s.createSession(w, httptest.NewRequest(http.MethodPost, "/api/v1/sessions", strings.NewReader(bad)))
		if w.Code != 400 || len(s.sessions) != 0 {
			t.Fatalf("bad input %q yielded %d, sessions %v", bad, w.Code, s.sessions)
		}
	}
	empty := s.getOrCreateSession("empty")
	value, err := json.Marshal(service.MemoryRecord{ID: "m1", SessionID: "indexed", Content: "document"})
	if err != nil {
		t.Fatal(err)
	}
	if err = eng.PutText("indexed:m1", value, "document"); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		w := httptest.NewRecorder()
		s.listSessions(w, httptest.NewRequest(http.MethodGet, "/api/v1/sessions", nil))
		if w.Code != 200 || s.sessions["empty"] != empty || s.sessions["indexed"] == nil || len(s.sessions["indexed"].memories) != 1 {
			t.Fatal(w.Code, w.Body.String())
		}
	}
}
func TestDeleteMemoryKeepsCacheWhenPersistenceFails(t *testing.T) {
	eng, err := engine.Open(engine.DefaultOptions(t.TempDir()))
	if err != nil {
		t.Fatal(err)
	}
	s := NewServer(eng)
	sess := s.getOrCreateSession("demo")
	sess.memories = []Memory{{ID: "m1"}}
	eng.Close()
	w := httptest.NewRecorder()
	s.deleteMemory(w, httptest.NewRequest(http.MethodDelete, "/", nil), sess, "m1")
	if w.Code != 500 || len(sess.memories) != 1 || !strings.Contains(w.Body.String(), "error") {
		t.Fatal(w.Code, w.Body.String(), sess.memories)
	}
}
