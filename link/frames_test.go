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
		for i := range 1000 {
			frame(1, 0, bytes.Repeat([]byte{byte(i)}, 2048))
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
			e = sendFrames(c, stream, bytes.NewReader(input.Bytes()))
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
	if err = receiveFrames(c, stream, &out); err != nil {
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
