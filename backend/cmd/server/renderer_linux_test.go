package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"golang.org/x/sys/unix"
)

func TestRendererRequiresExactParentAndExecutable(t *testing.T) {
	dir := t.TempDir()
	write := func(file, value string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, file), []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("status", "Name:\tWebKitWebProces\nPPid:\t123\n")
	write("cmdline", "/usr/lib/webkit2gtk-4.1/WebKitWebProcess\x00arg\x00")
	if !isRenderer(dir, 123) || isRenderer(dir, 12) || isRenderer(dir, 124) {
		t.Fatal("expected WebKit only for its exact parent")
	}
	write("cmdline", "/usr/bin/other\x00WebKitWebProcess\x00")
	if isRenderer(dir, 123) {
		t.Fatal("an argument cannot prove renderer ownership")
	}
}

func TestRendererCleanupRequiresDeadDesktopAndPinnedView(t *testing.T) {
	spawn := func() (*exec.Cmd, int) {
		t.Helper()
		cmd := exec.Command("sleep", "30")
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if cmd.ProcessState == nil {
				_ = cmd.Process.Kill()
				_ = cmd.Wait()
			}
		})
		fd, err := unix.PidfdOpen(cmd.Process.Pid, 0)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { unix.Close(fd) })
		return cmd, fd
	}
	desktop, host := spawn()
	_, view := spawn()
	_, unrelated := spawn()
	releaseOrphan(host, view)
	if processExited(view, 0) {
		t.Fatal("backend restart closed a live desktop's renderer")
	}
	if err := desktop.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = desktop.Wait()
	releaseOrphan(host, view)
	if !processExited(view, 1000) || processExited(unrelated, 0) {
		t.Fatal("expected only the pinned orphan to exit")
	}
}
