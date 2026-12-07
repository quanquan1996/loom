// loom-p2p: the device side of a saved P2P tunnel (`Loom.Tunnels`): a TCP
// port on one device's loopback carried to a port on another's, over a
// WebRTC data channel straight between the two — no relay, no TURN. loom
// copies this program to both devices with loom-node write and drives it with
// loom-node exec; loom-node itself is unchanged.
//
//	loom-p2p offer  -id ID -port P -until UNIX   start the listening side; prints its offer
//	loom-p2p answer -id ID -port P -until UNIX   start the dialing side (offer.sdp already
//	                                             written by loom); prints its answer
//	loom-p2p status -id ID                       prints state.json
//	loom-p2p stop   -id ID                       ends it and removes its files
//	loom-p2p version
//
// loom writes the answer to the offer side's answer.sdp. Each side then runs
// detached until `-until` (loom's hard limit, so a tunnel ends even if loom
// never says so), until ICE fails, or until stopped. Both listen and dial
// only on 127.0.0.1, and the dialing side only to a port its owner allowed in
// loom-node's forward_ports — the same rule as loom-node's own forwards.
//
// Hole punching follows node/rtc.go: public STUN, and a symmetric NAT's next
// ports offered as guesses (predictPorts).
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/pion/logging"
	"github.com/pion/webrtc/v4"
)

var version = "dev"

var stunServers = []string{
	"stun:stun.l.google.com:19302",
	"stun:stun.cloudflare.com:3478",
	"stun:stun.miwifi.com:3478",
}

const (
	gatherTimeout = 5 * time.Second
	answerWait    = 90 * time.Second // offer side: loom passing the answer
	launchWait    = 15 * time.Second // launcher: the child's offer/answer
	predict       = 64
)

var validID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func stateDir(sub ...string) string {
	home, err := os.UserHomeDir()
	if err != nil {
		home = "."
	}
	return filepath.Join(append([]string{home, ".local", "state", "loom-node", "p2p"}, sub...)...)
}

func configPath() string {
	home, err := os.UserHomeDir()
	if err != nil {
		home = "."
	}
	return filepath.Join(home, ".config", "loom-node", "config.json")
}

// allowed: the port is in loom-node's forward_ports (5900 when unset).
func allowed(port int) bool {
	ports := []int{5900}
	if b, err := os.ReadFile(configPath()); err == nil {
		var c struct {
			ForwardPorts *[]int `json:"forward_ports"`
		}
		if json.Unmarshal(b, &c) == nil && c.ForwardPorts != nil {
			ports = *c.ForwardPorts
		}
	}
	return port > 0 && slices.Contains(ports, port)
}

func die(format string, a ...any) {
	fmt.Fprintf(os.Stderr, "loom-p2p: "+format+"\n", a...)
	os.Exit(1)
}

func main() {
	if len(os.Args) < 2 {
		die("usage: loom-p2p offer|answer|status|stop|version")
	}
	cmd := os.Args[1]
	if cmd == "version" {
		fmt.Println(version)
		return
	}
	fs := flag.NewFlagSet(cmd, flag.ExitOnError)
	id := fs.String("id", "", "tunnel id")
	port := fs.Int("port", 0, "offer: port to listen on; answer: port to dial (127.0.0.1)")
	until := fs.Int64("until", 0, "unix time to end at")
	role := fs.String("role", "", "run: offer or answer")
	fs.Parse(os.Args[2:])
	if !validID.MatchString(*id) {
		die("a valid -id is required")
	}
	dir := stateDir(*id)

	switch cmd {
	case "offer", "answer":
		launch(cmd, dir, *id, *port, *until)
	case "run":
		run(*role, dir, *port, *until)
	case "status":
		b, err := os.ReadFile(filepath.Join(dir, "state.json"))
		if err != nil {
			fmt.Println(`{"state":"off"}`)
			return
		}
		var st state
		json.Unmarshal(b, &st)
		if st.Pid != 0 && !alive(st.Pid) && (st.State == "checking" || st.State == "connected") {
			st.State, st.Error = "closed", "process gone"
		}
		out, _ := json.Marshal(st)
		fmt.Println(string(out))
	case "stop":
		stop(dir)
		// Windows lets go of a killed process's files a moment later.
		for i := 0; i < 20 && os.RemoveAll(dir) != nil; i++ {
			time.Sleep(100 * time.Millisecond)
		}
		fmt.Println("stopped")
	default:
		die("unknown command %q", cmd)
	}
}

// ── state ──────────────────────────────────────────────────────────────

type state struct {
	State  string `json:"state"` // starting, checking, connected, failed, closed
	Local  string `json:"local,omitempty"`
	Remote string `json:"remote,omitempty"`
	Error  string `json:"error,omitempty"`
	Conns  int    `json:"conns"`
	Pid    int    `json:"pid"`
	Until  int64  `json:"until"`
	At     int64  `json:"at"`
}

type stateFile struct {
	mu   sync.Mutex
	path string
	st   state
}

func (f *stateFile) update(fn func(*state)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fn(&f.st)
	f.st.At = time.Now().Unix()
	b, _ := json.Marshal(f.st)
	tmp := f.path + ".tmp"
	if os.WriteFile(tmp, b, 0o600) == nil {
		os.Rename(tmp, f.path)
	}
}

func stop(dir string) {
	b, err := os.ReadFile(filepath.Join(dir, "state.json"))
	if err != nil {
		return
	}
	var st state
	if json.Unmarshal(b, &st) == nil && st.Pid > 0 && st.Pid != os.Getpid() {
		if p, err := os.FindProcess(st.Pid); err == nil {
			p.Kill()
		}
		for i := 0; i < 20 && alive(st.Pid); i++ {
			time.Sleep(100 * time.Millisecond)
		}
	}
}

// ── launcher ───────────────────────────────────────────────────────────

func launch(role, dir, id string, port int, until int64) {
	if until <= time.Now().Unix() {
		die("-until must be in the future")
	}
	if role == "answer" && !allowed(port) {
		die("port %d is not forwarded on this device (forward_ports in its loom-node config)", port)
	}
	stop(dir)
	offer, _ := os.ReadFile(filepath.Join(dir, "offer.sdp")) // answer: written by loom
	os.RemoveAll(dir)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		die("%v", err)
	}
	if role == "answer" {
		if len(offer) == 0 {
			die("no offer.sdp; loom writes it before starting the answer")
		}
		os.WriteFile(filepath.Join(dir, "offer.sdp"), offer, 0o600)
	}

	self, err := os.Executable()
	if err != nil {
		die("%v", err)
	}
	logf, err := os.Create(filepath.Join(dir, "log"))
	if err != nil {
		die("%v", err)
	}
	c := exec.Command(self, "run", "-role", role, "-id", id, "-port", strconv.Itoa(port),
		"-until", strconv.FormatInt(until, 10))
	c.Stdout, c.Stderr, c.Dir = logf, logf, dir
	detach(c)
	if err := c.Start(); err != nil {
		die("%v", err)
	}
	c.Process.Release()
	logf.Close()

	// Wait for the child's half of the handshake, or its failure.
	want := filepath.Join(dir, map[string]string{"offer": "offer.sdp", "answer": "answer.sdp"}[role])
	deadline := time.Now().Add(launchWait)
	for time.Now().Before(deadline) {
		if b, err := os.ReadFile(want); err == nil && len(b) > 0 {
			os.Stdout.Write(b)
			fmt.Println()
			return
		}
		if b, err := os.ReadFile(filepath.Join(dir, "state.json")); err == nil {
			var st state
			if json.Unmarshal(b, &st) == nil && st.State == "failed" {
				die("%s", st.Error)
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	die("timed out waiting for the %s", role)
}

// ── the tunnel itself ──────────────────────────────────────────────────

func run(role, dir string, port int, until int64) {
	log.SetFlags(log.LstdFlags | log.Lmicroseconds)
	sf := &stateFile{path: filepath.Join(dir, "state.json")}
	sf.update(func(s *state) { s.State, s.Pid, s.Until = "starting", os.Getpid(), until })
	fail := func(err error) {
		log.Printf("failed: %v", err)
		sf.update(func(s *state) { s.State, s.Error = "failed", err.Error() })
		time.Sleep(500 * time.Millisecond)
		os.Exit(1)
	}
	end := time.Unix(until, 0)
	time.AfterFunc(time.Until(end), func() {
		log.Print("time is up")
		sf.update(func(s *state) { s.State, s.Error = "closed", "time limit reached" })
		os.Exit(0)
	})

	se := webrtc.SettingEngine{}
	se.DetachDataChannels()
	se.LoggerFactory = &logging.DefaultLoggerFactory{DefaultLogLevel: logging.LogLevelWarn}
	api := webrtc.NewAPI(webrtc.WithSettingEngine(se))
	pc, err := api.NewPeerConnection(webrtc.Configuration{ICEServers: []webrtc.ICEServer{{URLs: stunServers}}})
	if err != nil {
		fail(err)
	}
	pc.OnICEConnectionStateChange(func(s webrtc.ICEConnectionState) {
		log.Printf("ICE %s", s)
		switch s {
		case webrtc.ICEConnectionStateChecking:
			sf.update(func(st *state) { st.State = "checking" })
		case webrtc.ICEConnectionStateConnected:
			local, remote := selected(pc)
			log.Printf("selected %s <-> %s", local, remote)
			sf.update(func(st *state) { st.State, st.Local, st.Remote = "connected", local, remote })
		case webrtc.ICEConnectionStateDisconnected:
			sf.update(func(st *state) { st.State = "checking" })
		case webrtc.ICEConnectionStateFailed:
			fail(errors.New("no direct path between the two devices (ICE failed)"))
		case webrtc.ICEConnectionStateClosed:
			sf.update(func(st *state) { st.State = "closed" })
			os.Exit(0)
		}
	})
	conns := func(d int) { sf.update(func(st *state) { st.Conns += d }) }

	switch role {
	case "offer":
		// Listen first, so a port already taken fails before any handshake.
		ln, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
		if err != nil {
			fail(err)
		}
		// A channel created now puts SCTP in the offer; the rest open per connection.
		if _, err := pc.CreateDataChannel("ctl", nil); err != nil {
			fail(err)
		}
		off, err := pc.CreateOffer(nil)
		if err != nil {
			fail(err)
		}
		local := gather(pc, off)
		writeJSON(filepath.Join(dir, "offer.sdp"), local)
		ans := waitDesc(filepath.Join(dir, "answer.sdp"), answerWait)
		if ans == nil {
			fail(errors.New("loom never passed the other device's answer"))
		}
		if err := pc.SetRemoteDescription(*ans); err != nil {
			fail(err)
		}
		log.Printf("listening on %s", ln.Addr())
		for {
			c, err := ln.Accept()
			if err != nil {
				fail(err)
			}
			dc, err := pc.CreateDataChannel("tcp", nil)
			if err != nil {
				log.Print(err)
				c.Close()
				continue
			}
			dc.OnOpen(func() {
				rw, err := dc.Detach()
				if err != nil {
					c.Close()
					return
				}
				conns(1)
				go func() { pipe(c, rw); conns(-1) }()
			})
		}
	case "answer":
		pc.OnDataChannel(func(dc *webrtc.DataChannel) {
			if dc.Label() != "tcp" {
				return
			}
			dc.OnOpen(func() {
				rw, err := dc.Detach()
				if err != nil {
					return
				}
				c, err := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)), 5*time.Second)
				if err != nil {
					log.Print(err)
					rw.Close()
					return
				}
				conns(1)
				go func() { pipe(c, rw); conns(-1) }()
			})
		})
		off := waitDesc(filepath.Join(dir, "offer.sdp"), time.Second)
		if off == nil {
			fail(errors.New("no offer"))
		}
		if err := pc.SetRemoteDescription(*off); err != nil {
			fail(err)
		}
		ans, err := pc.CreateAnswer(nil)
		if err != nil {
			fail(err)
		}
		writeJSON(filepath.Join(dir, "answer.sdp"), gather(pc, ans))
		select {}
	default:
		fail(fmt.Errorf("unknown role %q", role))
	}
}

func selected(pc *webrtc.PeerConnection) (string, string) {
	sctp := pc.SCTP()
	if sctp == nil {
		return "", ""
	}
	p, err := sctp.Transport().ICETransport().GetSelectedCandidatePair()
	if err != nil || p == nil {
		return "", ""
	}
	f := func(c *webrtc.ICECandidate) string {
		return fmt.Sprintf("%s %s", net.JoinHostPort(c.Address, strconv.Itoa(int(c.Port))), c.Typ)
	}
	return f(p.Local), f(p.Remote)
}

// gather: the local description with every candidate in it, plus guesses at
// a symmetric NAT's next ports.
func gather(pc *webrtc.PeerConnection, d webrtc.SessionDescription) webrtc.SessionDescription {
	done := webrtc.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(d); err != nil {
		log.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(gatherTimeout):
		log.Print("gathering timed out; answering with what we have")
	}
	l := *pc.LocalDescription()
	l.SDP = predictPorts(l.SDP, predict)
	return l
}

func writeJSON(path string, v any) {
	b, _ := json.Marshal(v)
	tmp := path + ".tmp"
	os.WriteFile(tmp, b, 0o600)
	os.Rename(tmp, path)
}

func waitDesc(path string, wait time.Duration) *webrtc.SessionDescription {
	deadline := time.Now().Add(wait)
	for {
		if b, err := os.ReadFile(path); err == nil && len(b) > 0 {
			var d webrtc.SessionDescription
			if json.Unmarshal(b, &d) == nil && d.SDP != "" {
				return &d
			}
		}
		if time.Now().After(deadline) {
			return nil
		}
		time.Sleep(200 * time.Millisecond)
	}
}

func pipe(c net.Conn, rw io.ReadWriteCloser) {
	go func() { io.Copy(rw, c); rw.Close() }()
	io.Copy(c, rw)
	c.Close()
}
