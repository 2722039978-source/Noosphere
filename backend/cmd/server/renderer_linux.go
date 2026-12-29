package main

import (
	"bytes"
	"errors"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"

	"golang.org/x/sys/unix"
)

// WebKitGTK may keep rendering after a hard host crash. The backend already
// watches the desktop's stdin. Pin the renderer while its parentage can still
// be verified, then clean it up only if the original desktop actually died.
func monitorDesktopRenderer(next http.Handler) (http.Handler, func()) {
	parent := os.Getppid()
	id := strconv.Itoa(parent)
	if parent <= 1 || !strings.HasPrefix(os.Getenv("NOOSPHERE_BACKEND_INSTANCE"), id+"-") {
		return next, func() {}
	}
	host, err := unix.PidfdOpen(parent, 0)
	if err != nil {
		log.Printf("desktop pidfd unavailable: %v", err)
		return next, func() {}
	}
	base := "/proc/" + id
	exe, err := os.Readlink(base + "/exe")
	if err != nil || filepath.Base(exe) != "noosphere-desktop" || os.Getppid() != parent {
		unix.Close(host)
		return next, func() {}
	}

	var mu sync.Mutex
	view := -1
	closed := false
	observe := func() {
		mu.Lock()
		defer mu.Unlock()
		if closed || os.Getppid() != parent || (view >= 0 && !processExited(view, 0)) {
			return
		}
		if view >= 0 {
			unix.Close(view)
		}
		view = findRenderer(base, parent)
		if view < 0 && os.Getenv("NOOSPHERE_RUNTIME_DIAGNOSTICS") == "1" {
			log.Print("desktop renderer not found among direct children, cleanup left to WebKit")
		}
	}
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// These authenticated requests run once the WebView is connected.
		// No timer, global process search or new supervisor is needed.
		if r.Method == http.MethodGet && (r.URL.Path == "/api/workspaces" || r.URL.Path == "/api/gateway/models") {
			observe()
		}
		next.ServeHTTP(w, r)
	})
	return handler, func() {
		mu.Lock()
		defer mu.Unlock()
		closed = true
		defer unix.Close(host)
		if view >= 0 {
			defer unix.Close(view)
			releaseOrphan(host, view)
		}
	}
}

func findRenderer(base string, parent int) int {
	paths, _ := filepath.Glob(base + "/task/*/children")
	for _, path := range paths {
		children, err := os.ReadFile(path)
		if err != nil {
			continue // GTK worker may have exited
		}
		for _, id := range strings.Fields(string(children)) {
			pid, err := strconv.Atoi(id)
			if err != nil || pid <= 1 || pid == os.Getpid() {
				continue
			}
			fd, err := unix.PidfdOpen(pid, 0)
			if err != nil {
				continue
			}
			// Verify the direct child after opening the pidfd. A recycled
			// numeric PID must never become the target of a later signal.
			if isRenderer("/proc/"+id, parent) && os.Getppid() == parent {
				return fd
			}
			unix.Close(fd)
		}
	}
	return -1
}

func isRenderer(dir string, parent int) bool {
	status, err := os.ReadFile(dir + "/status")
	if err != nil || !bytes.Contains(status, []byte("\nPPid:\t"+strconv.Itoa(parent)+"\n")) {
		return false
	}
	exe, err := os.Readlink(dir + "/exe")
	if err != nil {
		// Some sandboxed GTK processes don't expose /exe to their siblings.
		args, readErr := os.ReadFile(dir + "/cmdline")
		if readErr != nil {
			return false
		}
		first, _, _ := bytes.Cut(args, []byte{0})
		exe = string(first)
	}
	return filepath.Base(exe) == "WebKitWebProcess"
}

func processExited(fd, timeoutMS int) bool {
	fds := []unix.PollFd{{Fd: int32(fd), Events: unix.POLLIN}}
	n, err := unix.Poll(fds, timeoutMS)
	return err == nil && n == 1 && fds[0].Revents&(unix.POLLIN|unix.POLLHUP) != 0
}

func releaseOrphan(host, view int) {
	// A backend restart also closes stdin. Never touch the view of a live host.
	if !processExited(host, 250) || processExited(view, 1500) {
		return
	}
	if err := unix.PidfdSendSignal(view, unix.SIGKILL, nil, 0); err != nil && !errors.Is(err, unix.ESRCH) {
		log.Printf("orphaned WebKit renderer cleanup failed: %v", err)
	}
}
