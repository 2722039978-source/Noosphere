package sandbox

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWindowsCachePublicationPreservesStaleGenerations(t *testing.T) {
	dir := t.TempDir()
	base := filepath.Join(dir, "toolchain-fixture")
	const key = "fixture"
	for _, p := range []string{base, base + ".g1"} {
		if err := os.Mkdir(p, 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(base, "keep"), []byte("untouched"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(base+".g1", ".ready"), []byte("invalid"), 0600); err != nil {
		t.Fatal(err)
	}
	type result struct {
		target string
		err    error
	}
	results := make(chan result, 2)
	start := make(chan struct{})
	for _, id := range []string{"first", "second"} {
		building := filepath.Join(dir, ".build-"+id)
		if err := os.Mkdir(building, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(building, "producer"), []byte(id), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(building, ".ready"), []byte(key), 0600); err != nil {
			t.Fatal(err)
		}
		go func() {
			<-start
			target, err := publishCache(t.Context(), building, base, key)
			results <- result{target, err}
		}()
	}
	close(start)
	for range 2 {
		r := <-results
		if r.err != nil || r.target != base+".g2" {
			t.Fatal(r)
		}
	}
	b, err := os.ReadFile(filepath.Join(base, "keep"))
	if err != nil || string(b) != "untouched" {
		t.Fatal(string(b), err)
	}
	b, err = os.ReadFile(filepath.Join(base+".g1", ".ready"))
	if err != nil || string(b) != "invalid" {
		t.Fatal(string(b), err)
	}
	target, valid, err := cacheGeneration(t.Context(), base, key)
	if err != nil || !valid || target != base+".g2" {
		t.Fatal(target, valid, err)
	}
	b, err = os.ReadFile(filepath.Join(target, "producer"))
	if err != nil || (string(b) != "first" && string(b) != "second") {
		t.Fatal(string(b), err)
	}
}
