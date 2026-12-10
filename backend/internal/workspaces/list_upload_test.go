package workspaces

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/noosphere/backend/internal/middleware"
)

func TestRunListPaginationAndLegacyShape(t *testing.T) {
	m, err := Open(filepath.Join(t.TempDir(), "w.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	for _, id := range []string{"a", "b", "c", "d"} {
		kind := "task"
		if id == "c" {
			kind = "chat"
		}
		b, _ := json.Marshal(Run{ID: id, Kind: kind, Goal: "private", Result: json.RawMessage(`"result"`)})
		if _, err = m.db.Exec("INSERT INTO runs(id,workspace_id,status,created_at,body) VALUES(?,'local','completed','t',?)", id, b); err != nil {
			t.Fatal(err)
		}
	}
	mux := http.NewServeMux()
	m.RegisterRoutes(mux)
	for _, tc := range []struct {
		query     string
		status    int
		ids, next string
	}{
		{"", 200, "dcba", ""}, {"?tasks_only=true&limit=1", 200, "d", "d"}, {"?tasks_only=true&limit=2&cursor=d", 200, "ba", ""},
		{"?limit=2", 200, "dc", "c"}, {"?limit=2&cursor=c", 200, "ba", ""}, {"?limit=0", 400, "", ""}, {"?limit=101", 400, "", ""}, {"?limit=no", 400, "", ""}, {"?cursor=missing", 400, "", ""},
	} {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/workspaces/local/runs"+tc.query, nil))
		if rec.Code != tc.status {
			t.Fatalf("%s: %d %s", tc.query, rec.Code, rec.Body)
		}
		if tc.status != 200 {
			continue
		}
		var result struct {
			Runs []Run
			Next string `json:"next_cursor"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		ids := ""
		for _, r := range result.Runs {
			ids += r.ID
			if r.Goal != "" || string(r.Result) != "null" {
				t.Fatalf("nonmetadata response: %s", rec.Body)
			}
		}
		if ids != tc.ids || result.Next != tc.next || (tc.next == "" && strings.Contains(rec.Body.String(), "next_cursor")) {
			t.Fatalf("%s: %s", tc.query, rec.Body)
		}
	}
	// The original endpoint has a hard cap of 100 and exactly one top-level field.
	for i := 0; i < 100; i++ {
		id := "older" + strconv.Itoa(i)
		b, _ := json.Marshal(Run{ID: id, Kind: "task"})
		if _, err := m.db.Exec("INSERT INTO runs(id,workspace_id,status,created_at,body) VALUES(?,'local','completed','s',?)", id, b); err != nil {
			t.Fatal(err)
		}
	}
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/workspaces/local/runs", nil))
	var legacy map[string][]Run
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &legacy) != nil || len(legacy) != 1 || len(legacy["runs"]) != 100 || legacy["runs"][0].ID != "d" {
		t.Fatalf("unexpected legacy page: %d %s", rec.Code, rec.Body)
	}

}

func TestBoundedPreservesUTF8(t *testing.T) {
	s := "A中🙂文"
	for i := 0; i <= len(s)+1; i++ {
		got := bounded(s, i)
		want := s[:min(len(s), i)]
		for !utf8.ValidString(want) {
			want = want[:len(want)-1]
		}
		if got != want {
			t.Fatalf("budget %d: %q", i, got)
		}
	}
}

func TestAuthenticatedAttachmentChunkLimits(t *testing.T) {
	m, e := Open(filepath.Join(t.TempDir(), "w.sqlite"))
	if e != nil {
		t.Fatal(e)
	}
	defer m.Close()
	mux := http.NewServeMux()
	m.RegisterRoutes(mux)
	h := middleware.Chain(mux, middleware.Recovery, middleware.CORS(nil), middleware.BearerAuth("token"))
	for _, tc := range []struct {
		path    string
		n       int
		status  int
		chunked bool
	}{
		{"/api/chat-attachments/stage", 5 << 20, 200, true}, {"/api/chat-attachments/stage", (8 << 20) + 1, 413, true}, {"/api/chat-attachments/stage", (8 << 20) + 1, 413, false}, {"/api/workspaces", (4 << 20) + 1, 413, false},
	} {
		req := httptest.NewRequest("POST", tc.path, bytes.NewReader(bytes.Repeat([]byte("x"), tc.n)))
		if tc.chunked {
			req.ContentLength = -1
		}
		req.Header.Set("Authorization", "Bearer token")
		req.Header.Set(attachmentHeader, `{"workspace_id":"local","session_id":"test","id":"upload","name":"test.txt","size":10000000}`)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != tc.status || !json.Valid(w.Body.Bytes()) || (tc.status == 200 && !strings.Contains(w.Body.String(), "5242880")) {
			t.Fatalf("%s %d: %d %s", tc.path, tc.n, w.Code, w.Body)
		}
	}
}
