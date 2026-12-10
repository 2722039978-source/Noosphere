package sandbox

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf16"
	"unsafe"

	"github.com/noosphere/backend/internal/agent/renderpack"
	"golang.org/x/sys/windows"
)

// Resolve the open file or directory through the Windows kernel so tool-cache
// links that cross volumes work even when filepath.EvalSymlinks fails.
func canonicalWindowsToolPath(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	buf := make([]uint16, windows.MAX_PATH)
	for {
		length, err := windows.GetFinalPathNameByHandle(windows.Handle(file.Fd()), &buf[0], uint32(len(buf)), 0)
		if err != nil {
			return "", err
		}
		if length < uint32(len(buf)) {
			resolved := windows.UTF16ToString(buf[:length])
			if share, ok := strings.CutPrefix(resolved, "\\\\?\\UNC\\"); ok {
				return "\\\\" + share, nil
			}
			return strings.TrimPrefix(resolved, "\\\\?\\"), nil
		}
		buf = make([]uint16, length)
	}
}

func checkToolLocation(exe, project string) error {
	info, err := os.Stat(exe)
	if err != nil {
		return err
	}
	for _, name := range []string{"NOOSPHERE_CODELENS_PYTHON", "NOOSPHERE_REA_NODE"} {
		if private, err := os.Stat(os.Getenv(name)); err == nil && os.SameFile(private, info) {
			return errors.New("该工具链是应用内部运行时")
		}
	}
	if project != "" {
		resolved, err := canonicalWindowsToolPath(project)
		if err != nil {
			return err
		}
		if isPathWithin(resolved, exe) {
			return errors.New("请使用工作区之外安装的工具链")
		}
	}
	return nil
}

// The primary process can finish before its grandchildren. Poll the Job's
// active-process count before a subsequent tool observes the draft.
func waitForJobExit(job windows.Handle) error {
	var accounting struct {
		TotalUserTime, TotalKernelTime, PeriodUserTime, PeriodKernelTime int64
		PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses uint32
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		if err := windows.QueryInformationJobObject(job, windows.JobObjectBasicAccountingInformation, uintptr(unsafe.Pointer(&accounting)), uint32(unsafe.Sizeof(accounting)), nil); err != nil {
			return err
		}
		if accounting.ActiveProcesses == 0 {
			return nil
		}
		if time.Now().After(deadline) {
			return errors.New("进程树尚未退出")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

const (
	ioReparseTagMountPoint = 0xA0000003
	fsctlSetReparsePoint   = 0x000900A4
)

// createDirectoryJunction creates an NTFS directory junction directly via
// DeviceIoControl(FSCTL_SET_REPARSE_POINT) without spawning cmd.exe or any shell.
func createDirectoryJunction(linkPath, targetDir string) error {
	absTarget, err := filepath.Abs(targetDir)
	if err != nil {
		return err
	}
	absTarget = filepath.Clean(absTarget)
	if err := os.Mkdir(linkPath, 0700); err != nil {
		return err
	}
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(linkPath)
		}
	}()

	linkPtr, err := windows.UTF16PtrFromString(linkPath)
	if err != nil {
		return err
	}
	handle, err := windows.CreateFile(
		linkPtr,
		windows.GENERIC_WRITE,
		0,
		nil,
		windows.OPEN_EXISTING,
		windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT,
		0,
	)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(handle)

	subName := `\??\` + absTarget
	subUTF16 := utf16.Encode([]rune(subName))
	printUTF16 := utf16.Encode([]rune(absTarget))

	subByteLen := len(subUTF16) * 2
	printByteLen := len(printUTF16) * 2
	// PathBuffer layout: subUTF16 + NUL + printUTF16 + NUL
	pathBufLen := subByteLen + 2 + printByteLen + 2
	reparseDataLen := 8 + pathBufLen
	if reparseDataLen > 16384-8 {
		return fmt.Errorf("junction target path too long")
	}

	buf := make([]byte, 8+reparseDataLen)
	binary.LittleEndian.PutUint32(buf[0:4], ioReparseTagMountPoint)
	binary.LittleEndian.PutUint16(buf[4:6], uint16(reparseDataLen))
	binary.LittleEndian.PutUint16(buf[6:8], 0) // Reserved
	binary.LittleEndian.PutUint16(buf[8:10], 0)
	binary.LittleEndian.PutUint16(buf[10:12], uint16(subByteLen))
	binary.LittleEndian.PutUint16(buf[12:14], uint16(subByteLen+2))
	binary.LittleEndian.PutUint16(buf[14:16], uint16(printByteLen))

	pos := 16
	for _, u := range subUTF16 {
		binary.LittleEndian.PutUint16(buf[pos:pos+2], u)
		pos += 2
	}
	pos += 2 // NUL terminator
	for _, u := range printUTF16 {
		binary.LittleEndian.PutUint16(buf[pos:pos+2], u)
		pos += 2
	}

	var returned uint32
	if err := windows.DeviceIoControl(
		handle,
		fsctlSetReparsePoint,
		&buf[0],
		uint32(len(buf)),
		nil,
		0,
		&returned,
		nil,
	); err != nil {
		return err
	}
	cleanup = false
	return nil
}

const browserRenderer = "noosphere-render-browser"

func stageHTMLRenderer(ctx context.Context, exe, private string) (string, []string, error) {
	if err := ctx.Err(); err != nil {
		return "", nil, err
	}
	in, err := os.Open(exe)
	if err != nil {
		return "", nil, err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return "", nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > 32<<20 {
		return "", nil, fmt.Errorf("静态网页排版器文件无效")
	}
	dir := filepath.Join(private, "renderer")
	if err = os.Mkdir(dir, 0700); err != nil {
		return "", nil, err
	}
	target := filepath.Join(dir, filepath.Base(exe))
	out, err := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return "", nil, err
	}
	hash := sha256.New()
	_, err = io.Copy(io.MultiWriter(out, hash), io.LimitReader(in, (32<<20)+1))
	closeErr := out.Close()
	if err != nil {
		return "", nil, err
	}
	if closeErr != nil {
		return "", nil, closeErr
	}
	if hex.EncodeToString(hash.Sum(nil)) != renderpack.HTMLHash() {
		return "", nil, fmt.Errorf("静态网页排版器哈希冲突，请重新安装")
	}
	return target, nil, nil
}

// RenderStaticHTML receives only the disposable input copy and fixed arguments.
func RenderStaticHTML(ctx context.Context, work, ext, dataDir string) error {
	exe, err := renderpack.Locate(dataDir, "html")
	if err != nil {
		return err
	}
	return renderWithProgram(ctx, work, ext, exe)
}

func renderWithProgram(ctx context.Context, work, ext, exe string) error {
	if ext != ".html" && ext != ".htm" {
		return fmt.Errorf("不支持的静态网页格式")
	}
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	// The renderer treats file://C:/ as a remote host. An absolute path on
	// its current drive has an empty authority.
	local := filepath.Join(work, "input"+ext)
	in := (&url.URL{Scheme: "file", Path: filepath.ToSlash(strings.TrimPrefix(local, filepath.VolumeName(local)))}).String()
	args := []string{"--allow", work, "--width", "1280", "--height", "900", "--format", "png", "-o", "page.png", in}
	system, err := windows.GetSystemDirectory()
	if err != nil {
		return err
	}
	var out limitedOutput
	code, err := launchResolved(ctx, work, ".", browserRenderer, exe, system, args, capture(&out), Limits{})
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		return err
	}
	if code != 0 {
		return fmt.Errorf("受控渲染器退出 0x%x：%.380s", uint32(code), out.String())
	}
	return nil
}
