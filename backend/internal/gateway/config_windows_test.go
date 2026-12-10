package gateway

import (
	"errors"
	"golang.org/x/sys/windows"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestWindowsModelSaveSurvivesBriefReaderLock(t *testing.T) {
	g := modelIdentityGateway(t)
	before := identityConfigBytes(t, g.configPath)
	reader, err := os.Open(g.configPath)
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	// Demonstrate the OS failure while the previous settings are still in use.
	probe := filepath.Join(filepath.Dir(g.configPath), "replacement.yaml")
	if err = os.WriteFile(probe, []byte("probe"), 0600); err != nil {
		t.Fatal(err)
	}
	err = os.Rename(probe, g.configPath)
	if !errors.Is(err, windows.ERROR_ACCESS_DENIED) && !errors.Is(err, windows.ERROR_SHARING_VIOLATION) && !errors.Is(err, windows.ERROR_LOCK_VIOLATION) {
		t.Fatalf("expected transient Windows rename error, got %v", err)
	}
	t.Logf("observed Windows replace failure: %v", err)
	released := make(chan struct{})
	go func() { defer close(released); time.Sleep(50 * time.Millisecond); reader.Close() }()
	w := httptest.NewRecorder()
	g.HandleAddModel(w, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"id":"configured","provider":"openai_compatible","model_name":"changed"}`)))
	<-released
	if w.Code != 201 {
		t.Fatalf("edit failed after brief read: %d %s", w.Code, w.Body.String())
	}
	actual := &Gateway{configPath: g.configPath, encKey: append([]byte(nil), g.encKey...)}
	actual.loadConfig()
	if actual.config.Models[0].ModelName != "changed" || string(before) == string(identityConfigBytes(t, g.configPath)) {
		t.Fatalf("model edit did not reach disk")
	}
}
func TestWindowsModelSavePersistentLockPreservesPreviousSettings(t *testing.T) {
	g := modelIdentityGateway(t)
	prev := g.config
	before := identityConfigBytes(t, g.configPath)
	reader, err := os.Open(g.configPath)
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	w := httptest.NewRecorder()
	g.HandleAddModel(w, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"id":"configured","provider":"openai_compatible","model_name":"changed"}`)))
	if w.Code != 500 || g.config != prev || string(before) != string(identityConfigBytes(t, g.configPath)) {
		t.Fatalf("failed save modified previous settings: %d", w.Code)
	}
	abandoned, err := filepath.Glob(filepath.Join(filepath.Dir(g.configPath), ".models-*.yaml"))
	if err != nil || len(abandoned) != 0 {
		t.Fatalf("abandoned temporary settings: %v, %v", abandoned, err)
	}
}
