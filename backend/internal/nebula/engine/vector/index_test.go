package vector

import (
	"fmt"
	"sync"
	"testing"
)

func TestRecallAndScopeAfterManyInserts(t *testing.T) {
	h := NewHNSW(16, 50)
	for i := range 100 {
		h.Insert(fmt.Sprintf("other:%03d", i), []float32{1, 0})
	}
	h.Insert("selected:later", []float32{0, 1})
	h.Insert("selected:early", []float32{0.5, 0.5})
	for _, prefix := range []string{"selected:", ""} {
		got := h.SearchScoped([]float32{0, 1}, 1, prefix)
		if len(got) != 1 || got[0].Key != "selected:later" {
			t.Fatalf("best match hidden for prefix %q: %v", prefix, got)
		}
		if (prefix == "") != (h.entryID != "") {
			t.Fatalf("unexpected global graph state after prefix %q", prefix)
		}
	}
	h.Delete("selected:later")
	got := h.SearchScoped([]float32{0, 1}, 10, "selected:")
	if len(got) != 1 || got[0].Key != "selected:early" {
		t.Fatalf("stale or out-of-scope result: %v", got)
	}
	if h.entryID != "" {
		t.Fatal("delete rebuilt the graph before a global query")
	}
	for _, hit := range h.Search([]float32{0, 1}, 10) {
		if hit.Key == "selected:later" {
			t.Fatal("deleted candidate returned in rebuilt graph")
		}
	}
}

func TestScopedTopKAndConcurrentGlobalRebuild(t *testing.T) {
	h := NewHNSW(8, 20)
	for i := range 80 {
		h.Insert(fmt.Sprintf("doc:%02d", i), []float32{1, 0})
	}
	h.Insert("doc:best", []float32{0, 1})
	query := []float32{0, 1}
	got := h.SearchScoped(query, 3, "doc:")
	if len(got) != 3 || got[0].Key != "doc:best" || got[1].Key != "doc:00" || got[2].Key != "doc:01" {
		t.Fatalf("unexpected best first order: %v", got)
	}
	var wg sync.WaitGroup
	for i := range 8 {
		wg.Go(func() {
			if i%2 == 0 {
				h.Delete(fmt.Sprintf("doc:%02d", i))
			}
			if global := h.Search(query, 5); len(global) != 5 {
				t.Errorf("global lookup returned %d hits", len(global))
			}
		})
	}
	wg.Wait()
}
