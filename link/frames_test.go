package main

import (
	"bytes"
	"context"
	"io"
	"net"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	quic "github.com/quic-go/quic-go"
)

func TestReattach(t *testing.T) {
	var buf bytes.Buffer
	s := &sink{writer: &buf}
	s.changed = sync.NewCond(&s.Mutex)
	done := make(chan error, 1)
	go func() { done <- s.emit(0, 2<<4|2, []byte("new")) }()
	if err := s.emit(2, 0, []byte("old")); err != nil {
		t.Fatal(err)
	}
	if err := s.emit(2, 0, []byte("close")); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if err != nil || buf.String() != "oldclosenew" {
			t.Fatal(err, buf.String())
		}
	case <-time.After(time.Second):
		t.Fatal("deadlock")
	}
}
func TestDuplex(t *testing.T) {
	for _, p := range []string{compactProtocol, semanticProtocol, resumeProtocol, alpn, v2Protocol, "reflex-hc/1"} {
		t.Run(p, func(t *testing.T) { testDuplex(t, p) })
	}
}

func testDuplex(t *testing.T, protocol string) {
	id := filepath.Join(t.TempDir(), "id")
	if err := initIdentity(id); err != nil {
		t.Fatal(err)
	}
	var ident identity
	if err := load(id, &ident); err != nil {
		t.Fatal(err)
	}
	server, _ := config(id, []string{ident.Certificate}, true)
	client, _ := config(id, []string{ident.Certificate}, false)
	client.NextProtos = []string{protocol}
	listener, err := quic.ListenAddr("127.0.0.1:0", server, serverOptions())
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	var input bytes.Buffer
	input.WriteString("{\"result\":{\"framed\":true}}\n")
	frame := func(ch uint32, kind byte, data []byte) {
		var h [9]byte
		le.PutUint32(h[:], ch)
		h[4] = kind
		le.PutUint32(h[5:], uint32(len(data)))
		input.Write(h[:])
		input.Write(data)
	}
	for range 3 {
		frame(0, 0, []byte(`{"result":{"channel":1,"terminal":{}}}`))
		for range 3 {
			frame(1, 0, append(append([]byte("\x1b_Ga=T,f=100;"), bytes.Repeat([]byte("QUJD"), 512)...), 27, 92))
			frame(1, 0, []byte("\x07\x1b]52;c;QQ==\x07\x1b[6n"))
		}
		for i := range 1000 {
			b := bytes.Repeat([]byte("abcd"), 512)
			copy(b, []byte("\x1b[1;1H"))
			b[1024] = byte(i)
			frame(1, 0, b)
		}
		frame(1, 2, []byte("done"))
	}
	result := make(chan error, 1)
	go func() {
		c, e := listener.Accept(ctx)
		if e != nil {
			result <- e
			return
		}
		stream, e := c.AcceptStream(ctx)
		if e != nil {
			result <- e
			return
		}
		// Complete the application handshake before cutting the route.
		if _, e = io.ReadFull(stream, make([]byte, 1)); e != nil {
			result <- e
			return
		}
		if _, e = stream.Write([]byte("READY")); e != nil {
			result <- e
			return
		}
		if _, e = io.ReadFull(stream, make([]byte, 1)); e == nil {
			e = sendFrames(plain(c), stream, bytes.NewReader(input.Bytes()), nil)
		}
		stream.Close()
		result <- e
	}()
	// Only UDP crosses this hop. Drop one in fifty packets and blackhole
	// the entire route for 1.5 seconds after the handshake.
	proxy, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer proxy.Close()
	addr := listener.Addr().(*net.UDPAddr)
	var start atomic.Int64
	var drops atomic.Int64
	go func() {
		var peer *net.UDPAddr
		var packet [65536]byte
		for i := 1; ; i++ {
			n, from, err := proxy.ReadFromUDP(packet[:])
			if err != nil {
				return
			}
			to := addr
			if from.String() == addr.String() {
				to = peer
			} else {
				peer = from
			}
			if ts := start.Load(); ts > 0 && (time.Now().UnixNano()-ts < int64(1500*time.Millisecond) || i%50 == 0) {
				drops.Add(1)
				continue
			}
			if to != nil {
				proxy.WriteToUDP(packet[:n], to)
			}
		}
	}()
	c, err := quic.DialAddr(ctx, proxy.LocalAddr().String(), client, options())
	if err != nil {
		t.Fatal(err)
	}
	defer c.CloseWithError(0, "done")
	stop := context.AfterFunc(ctx, func() { c.CloseWithError(2, "timeout") })
	defer stop()
	stream, err := c.OpenStreamSync(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = stream.Write([]byte{0}); err != nil {
		t.Fatal(err)
	}
	ready := make([]byte, 5)
	if _, err = io.ReadFull(stream, ready); err != nil || string(ready) != "READY" {
		t.Fatal("handshake failed", err)
	}
	start.Store(time.Now().UnixNano())
	stream.Write([]byte{1})
	var out bytes.Buffer
	if err = receiveFrames(plain(c), stream, &out); err != nil {
		select {
		case e := <-result:
			t.Fatalf("receiver %v server %v bytes %d dropped %d", err, e, out.Len(), drops.Load())
		default:
			t.Fatalf("receiver %v bytes %d dropped %d", err, out.Len(), drops.Load())
		}
	}
	if err = <-result; err != nil {
		t.Fatal(err)
	}
	if drops.Load() == 0 {
		t.Fatal("outage was not exercised")
	}
	t.Log("dropped packets", drops.Load(), "recovered bytes", out.Len())
	if !bytes.Equal(input.Bytes(), out.Bytes()) {
		t.Fatal("corrupted data", out.Len())
	}
}

// Change the externally visible client UDP port during a live ordered stream.
// Use real QUIC path validation. No reconnect or replacement hc child.
func TestRebind(t *testing.T) {
	id := filepath.Join(t.TempDir(), "id")
	if err := initIdentity(id); err != nil {
		t.Fatal(err)
	}
	var ident identity
	if err := load(id, &ident); err != nil {
		t.Fatal(err)
	}
	server, _ := config(id, []string{ident.Certificate}, true)
	client, _ := config(id, []string{ident.Certificate}, false)
	listener, err := quic.ListenAddr("127.0.0.1:0", server, options())
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	udp := func() *net.UDPConn {
		s, e := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
		if e != nil {
			t.Fatal(e)
		}
		t.Cleanup(func() { s.Close() })
		return s
	}
	front := udp()
	paths := [2]*net.UDPConn{udp(), udp()}
	var peer atomic.Pointer[net.UDPAddr]
	var active atomic.Int32
	addr := listener.Addr().(*net.UDPAddr)
	go func() {
		var p [65536]byte
		for {
			n, from, e := front.ReadFromUDP(p[:])
			if e != nil {
				return
			}
			peer.Store(from)
			paths[active.Load()].WriteToUDP(p[:n], addr)
		}
	}()
	for i, path := range paths {
		go func() {
			var p [65536]byte
			for {
				n, _, e := path.ReadFromUDP(p[:])
				if e != nil {
					return
				}
				if int(active.Load()) == i {
					front.WriteToUDP(p[:n], peer.Load())
				}
			}
		}()
	}
	go func() {
		conn, e := listener.Accept(ctx)
		if e != nil {
			return
		}
		s, e := conn.AcceptStream(ctx)
		if e != nil {
			return
		}
		io.Copy(s, s)
	}()
	conn, err := connect(ctx, "127.0.0.1:1,"+front.LocalAddr().String(), client)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseWithError(0, "done")
	stream, err := conn.OpenStreamSync(ctx)
	if err != nil {
		t.Fatal(err)
	}
	deadline, _ := ctx.Deadline()
	stream.SetDeadline(deadline)
	for i := range 32 {
		if i == 10 {
			active.Store(1)
		}
		if _, err = stream.Write([]byte{byte(i)}); err != nil {
			t.Fatal(i, err)
		}
		var b [1]byte
		if _, err = io.ReadFull(stream, b[:]); err != nil || b[0] != byte(i) {
			t.Fatal(i, err, b)
		}
	}
}

func TestResourceLane(t *testing.T) {
	body := []byte("\x1b_Ga=T,f=100;" + string(bytes.Repeat([]byte("QUJD"), 1024)) + "\x1b\\")
	var slot resourceSlot
	record := func(ch, flags uint32, payload []byte, n int) []byte {
		h := make([]byte, 22)
		le.PutUint32(h[9:], flags|uint32(len(payload)))
		le.PutUint32(h[13:], ch)
		le.PutUint32(h[18:], uint32(n))
		return append(h, payload...)
	}
	read := func(semantic bool, data ...[]byte) error {
		s := sink{v2: true, semantic: semantic, writer: io.Discard}
		s.changed = sync.NewCond(&s.Mutex)
		return s.read(bytes.NewReader(bytes.Join(data, nil)), 2)
	}
	f, _ := slot.send(1, body)
	seed := record(1, f, body, len(body))
	if f, _ := slot.send(1+lanes, append([]byte("\x1bP+q"), bytes.Repeat([]byte("x"), 512)...)); f != 0 {
		t.Fatal("query evicted cache")
	}
	flags, ref := slot.send(1, body)
	hit := record(1, flags, ref, len(body))
	if flags != resourceRef || len(ref) > 64 || read(true, seed, hit) != nil {
		t.Fatal("reference", flags, len(ref))
	}
	t.Logf("repeated graphic payload %d -> %d bytes", len(body), len(ref))
	for _, bad := range [][]byte{record(1+lanes, flags, ref, len(body)), record(1, flags|resourceReset, ref, len(body)), record(1, flags|resourceSeed, ref, len(body)), record(1, flags|redrawDiff, ref, len(body))} {
		if read(true, seed, bad) == nil {
			t.Fatal("accepted invalid reference")
		}
	}
	if read(false, seed) == nil || read(true, hit) == nil {
		t.Fatal("unnegotiated or stale cache")
	}
	both := bytes.Repeat(body, 2)
	flags, ref = slot.send(1+lanes, both)
	if flags != resourceRef|resourceReset || read(true, seed, record(1+lanes, flags, ref, len(both))) != nil {
		t.Fatal("same-frame reference after lane reuse")
	}
}
