package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

// On Windows the daemon starts at logon from the user's Run key — per user,
// no administrator, like a launchd agent — and runs as loom-noded.exe: this
// binary with its PE header marked as a GUI program, so Windows gives it no
// console window, neither at logon nor in Windows Terminal.

// The Run value and the daemon exe's name carry the profile (profile.go).
const runKey = `Software\Microsoft\Windows\CurrentVersion\Run`

func installWindows(exe string) error {
	daemon := filepath.Join(filepath.Dir(exe), daemonExe())
	stopDaemon()

	b, err := os.ReadFile(exe)
	if err != nil {
		return err
	}
	if err := guiCopy(b); err != nil {
		return err
	}
	tmp := daemon + ".tmp"
	if err := os.WriteFile(tmp, b, 0o755); err != nil {
		return err
	}
	// The old daemon may take a moment to let go of its file.
	for i := 0; ; i++ {
		if err = os.Rename(tmp, daemon); err == nil || i == 20 {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if err != nil {
		os.Remove(tmp)
		return err
	}

	k, _, err := registry.CreateKey(registry.CURRENT_USER, runKey, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	if err := k.SetStringValue(runValue(), `"`+daemon+`" `+strings.Join(daemonArgs(), " ")); err != nil {
		return err
	}

	cmd := exec.Command(daemon, daemonArgs()...)
	detach(cmd)
	if err := cmd.Start(); err != nil {
		// A terminal whose job forbids breaking away.
		cmd = exec.Command(daemon, daemonArgs()...)
		if err = cmd.Start(); err != nil {
			return err
		}
	}
	cmd.Process.Release()

	fmt.Println("installed", daemon, `— starts at logon (HKCU\`+runKey+`), logs in `+stateDir("daemon.log"))
	return nil
}

func uninstallWindows() {
	stopDaemon()
	removeRunKey()
	if exe, err := os.Executable(); err == nil {
		os.Remove(filepath.Join(filepath.Dir(exe), daemonExe()))
	}
}

func removeRunKey() {
	if k, err := registry.OpenKey(registry.CURRENT_USER, runKey, registry.SET_VALUE); err == nil {
		k.DeleteValue(runValue())
		k.Close()
	}
}

// removeBinaries, from the running daemon: loom-node.exe can go now, but
// Windows will not delete a running image or an open file, so a detached cmd
// waits for this process to exit and then takes loom-noded.exe, its folder and
// the state folder, whose daemon.log this process holds open.
func removeBinaries(exe string) {
	dir := filepath.Dir(exe)
	os.Remove(filepath.Join(dir, cliExe()))
	cmd := exec.Command("cmd")
	detach(cmd)
	// Verbatim: Go's own quoting of arguments is not what cmd expects.
	// The image can stay locked for a moment after the exit (seen 2026-12-18:
	// state dir gone, exe left behind), so the delete is retried for ~15 s.
	cmd.SysProcAttr.CmdLine = fmt.Sprintf(`cmd /c "ping -n 4 127.0.0.1 >nul & (for /l %%i in (1,1,15) do @if exist "%s" (del /f /q "%s" 2>nul & ping -n 2 127.0.0.1 >nul)) & rmdir "%s" & rmdir /s /q "%s""`, exe, exe, dir, stateDir())
	if cmd.Start() != nil {
		// Inside a job that forbids breaking away (a daemon started from a
		// terminal or another loom-node's command): run inside it instead.
		cmd.SysProcAttr.CreationFlags &^= windows.CREATE_BREAKAWAY_FROM_JOB
		if cmd.Start() != nil {
			return
		}
	}
	cmd.Process.Release()
}

func stopDaemon() {
	exec.Command("taskkill", "/F", "/IM", daemonExe()).Run()
}
