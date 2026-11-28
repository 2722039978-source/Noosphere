package sandbox

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

// Hosted Windows Server can omit the NUL access that desktop Windows grants.
// Git opens this discard device at startup, even for --version. Give only the
// Noosphere sandbox capability access on the disposable CI machine.
func TestPrepareHostedWindowsNullDevice(t *testing.T) {
	if os.Getenv("NOOSPHERE_TEST_HOSTED_NULL_DEVICE") != "1" {
		t.Skip("hosted Windows runner fixture")
	}
	if os.Getenv("GITHUB_ACTIONS") != "true" || os.Getenv("RUNNER_ENVIRONMENT") != "github-hosted" {
		t.Fatal("the NUL fixture requires a disposable GitHub-hosted runner")
	}
	sid, err := readonlyCapability()
	if err != nil {
		t.Fatal(err)
	}
	path := windows.StringToUTF16Ptr("\\\\.\\NUL")
	device, err := windows.CreateFile(path, windows.READ_CONTROL|windows.WRITE_DAC, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(device)
	descriptor, err := windows.GetSecurityInfo(device, windows.SE_KERNEL_OBJECT, windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		t.Fatal(err)
	}
	previous, _, err := descriptor.DACL()
	if err != nil {
		t.Fatal(err)
	}
	if previous == nil {
		return
	}
	access, err := windows.ACLFromEntries([]windows.EXPLICIT_ACCESS{{
		AccessPermissions: windows.FILE_GENERIC_READ | windows.FILE_GENERIC_WRITE,
		AccessMode:        windows.GRANT_ACCESS,
		Trustee:           windows.TRUSTEE{TrusteeForm: windows.TRUSTEE_IS_SID, TrusteeValue: windows.TrusteeValueFromSID(sid)},
	}}, previous)
	if err != nil {
		t.Fatal(err)
	}
	if err := windows.SetSecurityInfo(device, windows.SE_KERNEL_OBJECT, windows.DACL_SECURITY_INFORMATION, nil, nil, access, nil); err != nil {
		t.Fatal(err)
	}
}

func TestWindowsToolchains(t *testing.T) {
	for _, c := range []struct {
		program string
		args    []string
		marker  string
	}{{"node", []string{"-e", "console.log('native-node')"}, "native-node"}, {"git", []string{"--version"}, "git version"}, {"python", []string{"-I", "-c", "print('native-python')"}, "native-python"}, {"go", []string{"version"}, "go version"}} {
		t.Run(c.program, func(t *testing.T) {
			path, e := exec.LookPath(c.program + ".exe")
			if e != nil {
				t.Skip("tool is not installed")
			}
			work := filepath.Join(t.TempDir(), "work")
			if c.program == "go" && len(work) < 179 {
				work = filepath.Join(work, strings.Repeat("d", 179-len(work)))
			}
			if e := os.MkdirAll(work, 0700); e != nil {
				t.Fatal(e)
			}
			res, e := Run(context.Background(), work, ".", c.program, c.args)
			if e != nil || res.ExitCode != 0 || !strings.Contains(res.Output, c.marker) {
				resolved, lookupErr := filepath.EvalSymlinks(path)
				t.Fatalf("tool %q (resolved %q, error %v): %+v %v", path, resolved, lookupErr, res, e)
			}
		})
	}
}
