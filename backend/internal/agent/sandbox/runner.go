// Package sandbox launches project processes in an OS-enforced private filesystem and network context.
package sandbox

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

type Result struct {
	LogID        string
	LogBytes     int64
	LogTruncated bool
	Output       string
	ExitCode     int
	Truncated    bool
}
type limitedOutput struct {
	bytes.Buffer
	clipped bool
}

func (o *limitedOutput) Write(p []byte) (int, error) {
	n := len(p)
	left := maxLogBytes - o.Len()
	if n > left {
		o.clipped = true
		p = p[:left]
	}
	_, e := o.Buffer.Write(p)
	return n, e
}
func capture(out *limitedOutput) io.Writer { return struct{ io.Writer }{out} }

// CheckCommand validates a model request without starting a process or modifying the draft.
func CheckCommand(work, cwd, program string, args []string, projectRoot string) error {
	if err := validateRequest(work, cwd, program, args); err != nil {
		return err
	}
	_, err := resolveProgram(program, projectRoot)
	return err
}

func validateRequest(work, cwd, program string, args []string) error {
	if strings.HasPrefix(program, "noosphere-render-") {
		return errors.New("此入口只供宿主生成预览")
	}
	if cwd == "" {
		cwd = "."
	}
	if !fs.ValidPath(cwd) || strings.ContainsAny(cwd, "\\:\x00") || !filepath.IsAbs(work) {
		return errors.New("命令目录必须在工作副本内")
	}
	base := filepath.Join(work, filepath.FromSlash(cwd))
	resolved, e := filepath.EvalSymlinks(base)
	if e != nil || filepath.Clean(resolved) != filepath.Clean(base) {
		return errors.New("命令目录已改变或包含链接")
	}
	info, e := os.Stat(resolved)
	if e != nil || !info.IsDir() {
		return errors.New("命令目录不存在")
	}
	if len(args) > 128 {
		return errors.New("命令参数过多")
	}
	for _, arg := range args {
		if strings.ContainsRune(arg, 0) || len(arg) > 32<<10 {
			return errors.New("无效命令参数")
		}
	}
	return nil
}

func Run(ctx context.Context, work, cwd, program string, args []string, limits ...Limits) (Result, error) {
	if cwd == "" {
		cwd = "."
	}
	if err := validateRequest(work, cwd, program, args); err != nil {
		return Result{}, err
	}
	l := Limits{Timeout: 2 * time.Minute, DiskBytes: 2 << 30}
	if len(limits) > 0 {
		l.ProjectRoot = limits[0].ProjectRoot
		l.CacheDir = limits[0].CacheDir
		if limits[0].Timeout > 0 {
			l.Timeout = limits[0].Timeout
		}
		if limits[0].DiskBytes > 0 {
			l.DiskBytes = limits[0].DiskBytes
		}
	}
	ctx, deadlineCancel := context.WithTimeout(ctx, l.Timeout)
	defer deadlineCancel()
	ctx, cancel := context.WithCancelCause(ctx)
	if err := scopedDiskUsage(ctx, work, l.DiskBytes); err != nil {
		cancel(err)
		return Result{}, err
	}
	stopped := monitorDisk(ctx, cancel, work, l.DiskBytes)
	defer func() { cancel(nil); <-stopped }()
	var output limitedOutput
	code, e := launch(ctx, work, cwd, program, args, capture(&output), l)
	result, logErr := persistLog(work, &output)
	result.ExitCode = code
	if logErr != nil {
		return result, logErr
	}
	if ctx.Err() != nil {
		return result, context.Cause(ctx)
	}
	if e != nil {
		return result, fmt.Errorf("隔离执行：%w", e)
	}
	if err := scopedDiskUsage(ctx, work, l.DiskBytes); err != nil {
		return result, err
	}
	return result, nil
}

type Limits struct {
	ProjectRoot string
	CacheDir    string
	Timeout     time.Duration
	DiskBytes   int64
}

func scopedDiskUsage(ctx context.Context, work string, limit int64) error {
	var size int64
	entries := 0
	return filepath.WalkDir(work, func(path string, d fs.DirEntry, err error) error {
		if os.IsNotExist(err) {
			return nil
		}
		if err != nil {
			return err
		}
		if e := ctx.Err(); e != nil {
			return e
		}
		entries++
		if entries > 250000 {
			return errors.New("命令工作区文件数量已达上限")
		}
		if d.Type().IsRegular() {
			info, e := d.Info()
			if os.IsNotExist(e) {
				return nil
			}
			if e != nil {
				return e
			}
			size += info.Size()
			if size > limit {
				return errors.New("命令工作区达到本轮磁盘预算")
			}
		}
		return nil
	})
}

// Monitor untrusted command output between the initial and final checks. This bounds
// ordinary jobs without requiring administrator-level filesystem quotas.
func monitorDisk(ctx context.Context, cancel context.CancelCauseFunc, work string, bytes int64) chan struct{} {
	done := make(chan struct{})
	go func() {
		defer close(done)
		tick := time.NewTicker(500 * time.Millisecond)
		defer tick.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				if e := scopedDiskUsage(ctx, work, bytes); e != nil {
					cancel(e)
					return
				}
			}
		}
	}()
	return done
}

// WithDirectoryBudget applies the same limit used for draft files to a private
// writable directory. It checks disk use after the process tree exits as well.
func WithDirectoryBudget(ctx context.Context, dir string, limit int64, run func(context.Context) error) error {
	scope, cancel := context.WithCancelCause(ctx)
	stopped := monitorDisk(scope, cancel, dir, limit)
	defer func() { cancel(nil); <-stopped }()
	runErr := run(scope)
	if cause := context.Cause(scope); cause != nil {
		return cause
	}
	if err := scopedDiskUsage(scope, dir, limit); err != nil {
		return err
	}
	return runErr
}

const maxLogBytes = 4 << 20

var sensitiveOutput = regexp.MustCompile(`(?i)(bearer\s+[a-z0-9_./+=-]{8,}|sk-[a-z0-9_-]{12,}|(?:api[_-]?key|access[_-]?token|password|secret)["']?\s*[:=]\s*["']?[^\s"',}]{4,})`)

func persistLog(work string, b *limitedOutput) (Result, error) {
	text := sensitiveOutput.ReplaceAllString(strings.ToValidUTF8(b.String(), "�"), "[redacted]")
	if b.clipped {
		text += "\n[日志达到本次命令的 4 MiB 保留上限]"
	}
	hash := sha256.Sum256([]byte(text))
	id := hex.EncodeToString(hash[:])
	snippet := text
	if len(snippet) > 32<<10 {
		snippet = strings.ToValidUTF8(snippet[:32<<10], "�") + "\n[已截断，可按范围读取命令日志]"
	}
	dir := filepath.Join(filepath.Dir(work), "command-logs")
	if e := os.MkdirAll(dir, 0700); e != nil {
		return Result{}, e
	}
	out := Result{Output: snippet, LogID: id, LogBytes: int64(len(text)), LogTruncated: b.clipped, Truncated: snippet != text}
	target := filepath.Join(dir, id)
	if _, e := os.Stat(target); os.IsNotExist(e) {
		f, e := os.CreateTemp(dir, ".pending-")
		if e != nil {
			return Result{}, e
		}
		defer os.Remove(f.Name())
		if _, e = io.WriteString(f, text); e == nil {
			e = f.Sync()
		}
		ce := f.Close()
		if e != nil {
			return Result{}, e
		}
		if ce != nil {
			return Result{}, ce
		}
		if e = os.Rename(f.Name(), target); e != nil {
			return Result{}, e
		}
	} else if e != nil {
		return Result{}, e
	}
	return out, nil
}
func ReadLog(ctx context.Context, work, id string, offset int64, limit int) (string, error) {
	raw, e := hex.DecodeString(id)
	if e != nil || len(raw) != 32 || offset < 0 || limit < 1 || limit > 32000 {
		return "", fmt.Errorf("命令日志引用或范围无效")
	}
	if e = ctx.Err(); e != nil {
		return "", e
	}
	root, e := os.OpenRoot(filepath.Join(filepath.Dir(work), "command-logs"))
	if e != nil {
		return "", e
	}
	defer root.Close()
	f, e := root.Open(id)
	if e != nil {
		return "", e
	}
	defer f.Close()
	b := make([]byte, limit+utf8.UTFMax)
	n, e := f.ReadAt(b, offset)
	if e != nil && e != io.EOF {
		return "", e
	}
	end := min(n, limit)
	for end > 0 && end < n && !utf8.RuneStart(b[end]) {
		end--
	}
	if end == 0 && n > 0 {
		_, end = utf8.DecodeRune(b[:n])
	}
	if !utf8.Valid(b[:end]) {
		return "", fmt.Errorf("请使用日志上一页返回的偏移量")
	}
	return string(b[:end]), nil
}
