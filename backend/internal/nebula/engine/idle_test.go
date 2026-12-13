package engine

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/noosphere/backend/internal/nebula/engine/embed"
)

func TestSnapshotSkipsIdleWritesAndRetriesFailure(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "vectors.json")
	e, err := Open(DefaultOptions(dir))
	if err != nil {
		t.Fatal(err)
	}
	defer e.Close()
	if err := e.Put("a", []byte("alpha")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	e.saveVectors() // Cannot replace a directory. Next tick must retry.
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	e.saveVectors()
	old := time.Unix(1200000000, 0)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	before, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	e.saveVectors()
	e.Close()
	e, err = Open(DefaultOptions(dir))
	if err != nil {
		t.Fatal(err)
	}
	defer e.Close()
	e.saveVectors()
	if after, err := os.Stat(path); err != nil || !after.ModTime().Equal(before.ModTime()) || !os.SameFile(before, after) {
		t.Fatal("idle save, close or warm reopen replaced the snapshot", err)
	}

	if err := e.ReplacePrefix("proj:", map[string]TextRecord{"proj:x": {Value: []byte("fixture"), Text: "beta"}}); err != nil {
		t.Fatal(err)
	}
	e.saveVectors()
	if got := e.vectorCache(embeddingIdentity(e.Embedder())); len(got) != 2 || got["proj:x"].Text != "beta" {
		t.Fatalf("project change missing: %v", got)
	}
	if err := e.SetEmbedder(embed.NewMockEmbedder(32)); err != nil {
		t.Fatal(err)
	}
	e.saveVectors()
	if got := e.vectorCache(embeddingIdentity(e.Embedder())); len(got["a"].Vector) != 32 {
		t.Fatal("model change missing")
	}
	if err := e.Delete("a"); err != nil {
		t.Fatal(err)
	}
	e.Close()
	if got := e.vectorCache(embeddingIdentity(e.Embedder())); len(got) != 1 || got["proj:x"].Text != "beta" {
		t.Fatal("close did not flush deletion")
	}
}

func BenchmarkReopenAndSearch(b *testing.B) {
	opts := DefaultOptions(b.TempDir())
	e, err := Open(opts)
	if err != nil {
		b.Fatal(err)
	}
	records := make(map[string]TextRecord, 2000)
	for i := range 2000 {
		key := fmt.Sprintf("code:%04d", i)
		records[key] = TextRecord{Value: []byte(key), Text: "function module " + key}
	}
	if err := e.ReplacePrefix("code:", records); err != nil {
		b.Fatal(err)
	}
	e.Close()
	b.ResetTimer()
	for range b.N {
		e, err := Open(opts)
		if err != nil {
			b.Fatal(err)
		}
		if hits, err := e.SearchScoped("function", 10, "code:"); err != nil || len(hits) != 10 {
			b.Fatal(err, len(hits))
		}
		e.Close()
	}
}

func TestBM25UpdatesOnlyChangedTerms(t *testing.T) {
	e, err := Open(DefaultOptions(t.TempDir()))
	if err != nil {
		t.Fatal(err)
	}
	defer e.Close()
	for _, item := range [][2]string{{"a", "shared old old"}, {"b", "shared"}, {"a", "new new"}} {
		if err := e.Put(item[0], []byte(item[1])); err != nil {
			t.Fatal(err)
		}
	}
	if hits := e.bm25Search("shared", 2); len(hits) != 1 || hits[0].Key != "b" {
		t.Fatalf("shared posting lost: %v", hits)
	}
	if e.totalTokens != 3 || len(e.bm25Search("old", 1)) != 0 {
		t.Fatal("stale tokens after update")
	}
	if err := e.Delete("a"); err != nil {
		t.Fatal(err)
	}
	if e.totalTokens != 1 || e.Stats().IndexTerms != 1 {
		t.Fatal("stale tokens after delete")
	}
}

func TestRecordsSinceTracksMetadataAndDeletes(t *testing.T) {
	e, err := Open(DefaultOptions(t.TempDir()))
	if err != nil {
		t.Fatal(err)
	}
	defer e.Close()
	records, rev := e.RecordsSince("", 0)
	if records == nil || len(records) != 0 || rev == 0 {
		t.Fatal("missing initial snapshot")
	}
	for _, value := range []string{"original", "metadata only"} {
		if same, _ := e.RecordsSince("", rev); same != nil {
			t.Fatal("unchanged snapshot rebuilt")
		}
		if err := e.ReplacePrefix("demo:", map[string]TextRecord{"demo:x": {Text: "unchanged", Value: []byte(value)}}); err != nil {
			t.Fatal(err)
		}
		records, rev = e.RecordsSince("", rev)
		if string(records["demo:x"]) != value {
			t.Fatal("replacement missing")
		}
	}
	if err := e.Put("direct", []byte("record")); err != nil {
		t.Fatal(err)
	}
	records, rev = e.RecordsSince("", rev)
	if len(records) != 2 {
		t.Fatal("direct insert missing")
	}
	if err := e.Delete("direct"); err != nil {
		t.Fatal(err)
	}
	if records, _ := e.RecordsSince("", rev); len(records) != 1 {
		t.Fatal("direct delete missing")
	}
}

func TestPrefixRecordsMergeOnlyLiveKeys(t *testing.T) {
	opts := DefaultOptions(t.TempDir())
	open := func() *Engine {
		e, err := Open(opts)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { e.Close() })
		return e
	}
	e := open()
	for _, key := range []string{"aa:skip", "ws:deleted", "ws:keep", "ws:update", "ws2:skip", "zz:skip"} {
		if err := e.Put(key, []byte(key)); err != nil {
			t.Fatal(err)
		}
	}
	e.Close()
	e = open()
	if err := e.Delete("ws:deleted"); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"ab:skip", "ws:update", "ws:new", "zz:other"} {
		if err := e.Put(key, []byte("new")); err != nil {
			t.Fatal(err)
		}
	}
	check := func() {
		got := e.Records("ws:")
		if len(got) != 3 || string(got["ws:keep"]) != "ws:keep" || string(got["ws:new"]) != "new" || string(got["ws:update"]) != "new" {
			t.Fatalf("unexpected prefix snapshot: %v", got)
		}
		if len(e.Records("ws:absent")) != 0 || len(e.Records("")) != 8 {
			t.Fatal("absent or unscoped query changed")
		}
		calls := 0
		e.lsm.ForEachPrefix([]byte("ws:"), func(_, _ []byte) bool { calls++; return false })
		if calls != 1 {
			t.Fatal("iteration continued after caller stopped")
		}
	}
	check() // In-memory updates shadow the original SSTable.
	e.Close()
	e = open()
	check() // Newer SSTable, including its tombstone, shadows the older file.
}
