//go:build !windows

package main

import (
	"encoding/json"
	"io"
	"net"
	"testing"
	"time"

	"github.com/pion/webrtc/v4"
)

// The browser speaks as soon as its channel is open, which is before the port
// is dialled here: every word must reach the port, the first one too.
func TestRTCKeepsWhatIsSaidAtOnce(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	got := make(chan string, 8)
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				b := make([]byte, 5)
				c.SetReadDeadline(time.Now().Add(3 * time.Second))
				n, _ := io.ReadFull(c, b)
				got <- string(b[:n])
			}()
		}
	}()
	defer func(old []string) { stunServers = old }(stunServers)
	stunServers = []string{"stun:127.0.0.1:9"}
	port := ln.Addr().(*net.TCPAddr).Port
	for i := 0; i < 5; i++ {
		s, out := testSession(t)
		s.cfg.ForwardPorts = []int{port}
		pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
		if err != nil {
			t.Fatal(err)
		}
		defer pc.Close()
		dc, _ := pc.CreateDataChannel("vnc", nil)
		dc.OnOpen(func() { dc.Send([]byte("hello")) })
		offer, _ := pc.CreateOffer(nil)
		done := webrtc.GatheringCompletePromise(pc)
		pc.SetLocalDescription(offer)
		<-done
		sdp, _ := json.Marshal(pc.LocalDescription())
		go s.forwardRTC(request{ID: "r", Port: port, Data: string(sdp)})
		p := next(t, out)
		if p.event != "forward_rtc_answer" {
			t.Fatalf("got %q %v", p.event, p.payload)
		}
		var answer webrtc.SessionDescription
		json.Unmarshal([]byte(p.payload["data"].(string)), &answer)
		if err := pc.SetRemoteDescription(answer); err != nil {
			t.Fatal(err)
		}
		if h := <-got; h != "hello" {
			t.Fatalf("connection %d: the port heard %q", i, h)
		}
	}
}
