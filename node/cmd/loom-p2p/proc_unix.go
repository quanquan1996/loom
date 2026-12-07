//go:build !windows

package main

import (
	"os/exec"
	"syscall"
)

// detach: a session of its own, so it outlives the loom-node exec that started it.
func detach(c *exec.Cmd) { c.SysProcAttr = &syscall.SysProcAttr{Setsid: true} }

func alive(pid int) bool { return syscall.Kill(pid, 0) == nil }
