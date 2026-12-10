package agent

import (
	"context"
	"testing"
	"unicode/utf8"

	"github.com/noosphere/backend/internal/devops/metrics"
	"github.com/noosphere/backend/internal/nebula/engine"
)

func TestDiagnosisCancellationAndUTF8Truncation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	result := (&Agent{}).DiagnoseContext(ctx, "example")
	if result["error"] != context.Canceled.Error() {
		t.Fatalf("canceled diagnosis = %v", result)
	}
	for n, want := range map[int]string{0: "...", 1: "...", 2: "...", 3: "中...", 4: "中...", 5: "中...", 6: "中文"} {
		got := trunc("中文", n)
		if !utf8.ValidString(got) || got != want {
			t.Errorf("trunc at %d = %q, want %q", n, got, want)
		}
	}
}

type faultEmbedder struct{ inputs []string }

func (e *faultEmbedder) Dim() int { return 2 }
func (e *faultEmbedder) Embed(input string) ([]float32, error) {
	e.inputs = append(e.inputs, input)
	return []float32{1, 0}, nil
}

func TestDiagnosisPropagatesContextAndIndexesFaultText(t *testing.T) {
	eng, err := engine.Open(engine.DefaultOptions(t.TempDir()))
	if err != nil {
		t.Fatal(err)
	}
	defer eng.Close()
	emb := &faultEmbedder{}
	if err = eng.SetEmbedder(emb); err != nil {
		t.Fatal(err)
	}
	type traceKey struct{}
	ctx := context.WithValue(context.Background(), traceKey{}, "diagnosis")
	a := New(eng, func(received context.Context, _ []map[string]string) (string, error) {
		if received.Value(traceKey{}) != "diagnosis" {
			t.Fatal("caller context lost")
		}
		return "fixture answer", nil
	})
	answer := a.aiDiagnose(ctx, "fixture issue", &metrics.SystemSnapshot{})
	if answer != "fixture answer" || len(emb.inputs) == 0 || emb.inputs[len(emb.inputs)-1] != "fixture issue\nfixture answer" || len(eng.Records("fault:")) != 1 {
		t.Fatal(answer, emb.inputs)
	}
}
