package sandbox

import (
	"errors"
	"os"
	"strings"
	"time"
	"unsafe"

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
