package host

import (
	"context"
	"errors"
	"golang.org/x/sys/windows"
	"io/fs"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestPublishDraftWindowsWaitsForTransientHandle(t *testing.T) {
	base := t.TempDir()
	src := filepath.Join(base, ".initializing-fixture")
	dst := filepath.Join(base, "run")
	if err := os.Mkdir(src, 0700); err != nil {
		t.Fatal(err)
	}
	s, err := windows.UTF16PtrFromString(src)
	if err != nil {
		t.Fatal(err)
	}
	h, err := windows.CreateFile(s, windows.GENERIC_READ, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		t.Fatal(err)
	}
	if e := os.Rename(src, dst); !retryDraftRename(e) {
		windows.CloseHandle(h)
		t.Fatalf("expected a transient Windows rename error, got %v", e)
	}
	// An active lease must never force publication after cancellation.
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Millisecond)
	defer cancel()
	if e := publishNewDraft(ctx, src, dst); !errors.Is(e, context.DeadlineExceeded) {
		windows.CloseHandle(h)
		t.Fatal(e)
	}
	done := make(chan struct{})
	go func() { defer close(done); time.Sleep(100 * time.Millisecond); windows.CloseHandle(h) }()
	err = publishNewDraft(t.Context(), src, dst)
	<-done
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(src, 0700); err != nil {
		t.Fatal(err)
	}
	if e := publishNewDraft(t.Context(), src, dst); !errors.Is(e, fs.ErrExist) {
		t.Fatal("existing run was not preserved", e)
	}
}
