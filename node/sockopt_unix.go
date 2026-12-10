//go:build !windows

package main

import (
	"syscall"

	"golang.org/x/sys/unix"
)

// limitUnsent has the kernel take more for the socket to loom only once what
// it holds unsent is below notSentLow (TCP_NOTSENT_LOWAT). Best effort: a
// kernel without it only queues more.
func limitUnsent(_, _ string, raw syscall.RawConn) error {
	return raw.Control(func(fd uintptr) {
		_ = unix.SetsockoptInt(int(fd), unix.IPPROTO_TCP, unix.TCP_NOTSENT_LOWAT, notSentLow)
	})
}
