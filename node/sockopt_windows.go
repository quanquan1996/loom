package main

import "syscall"

// limitUnsent: Windows has no TCP_NOTSENT_LOWAT, so the send buffer itself is
// kept small (which also switches its auto-tuning off). It bounds what is in
// flight as well as what waits, hence twice notSentLow.
func limitUnsent(_, _ string, raw syscall.RawConn) error {
	return raw.Control(func(fd uintptr) {
		_ = syscall.SetsockoptInt(syscall.Handle(fd), syscall.SOL_SOCKET, syscall.SO_SNDBUF, 2*notSentLow)
	})
}
