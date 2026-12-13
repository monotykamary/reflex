package main

import (
	"bytes"
	"context"
	"io"
	"path/filepath"
	"testing"
	"time"

	quic "github.com/quic-go/quic-go"
)

func TestOffsetWindow(t *testing.T) {
	var p progress
	data := bytes.Repeat([]byte("hello"), window)
	for i := 0; i < len(data); i += 1024 {
		p.record(data[i:i+1024], true)
	}
	for _, n := range []int{0, 1, 100, window, window + 1, -1} {
		b, err := p.remaining(uint64(len(data) - n))
		if n < 0 || n > window {
			if err == nil {
				t.Fatal("invalid offset", n)
			}
			continue
		}
		if err != nil || !bytes.Equal(b, data[len(data)-n:]) {
			t.Fatal("wrong suffix", n)
		}
	}
	var input progress
	input.record([]byte("command"), false)
	if _, err := input.remaining(6); err == nil || len(input.tail) > 0 {
		t.Fatal("ambiguous input replay")
	}
}

// Exercise real TLS, token rotation, independent read-ahead on each lane,
// a torn control string and a reverse receipt across two replacement paths.
func TestReplacePath(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	id := filepath.Join(t.TempDir(), "key")
	if err := initIdentity(id); err != nil {
		t.Fatal(err)
	}
	var ident identity
	if err := load(id, &ident); err != nil {
		t.Fatal(err)
	}
	server, _ := config(id, []string{ident.Certificate}, true)
	client, _ := config(id, []string{ident.Certificate}, false)
	listener, err := quic.ListenAddr("127.0.0.1:0", server, serverOptions())
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	addr := listener.Addr().String()
	reg := &registry{entries: make(map[capability]parked)}
	ready := make(chan *wire, 1)
	go func() {
		c, err := listener.Accept(ctx)
		if err != nil {
			return
		}
		s, err := c.AcceptStream(ctx)
		if err != nil {
			return
		}
		if _, err = io.ReadFull(s, make([]byte, 1)); err != nil {
			return
		}
		w, err := retained(ctx, replacement{c, s}, reg, "", "", nil)
		if err != nil {
			return
		}
		ready <- w
		// Interrupt the first replacement before READY. It must not
		// consume the capability or start a second child.
		interrupted, err := listener.Accept(ctx)
		if err != nil {
			return
		}
		if _, err = interrupted.AcceptStream(ctx); err != nil {
			return
		}
		interrupted.CloseWithError(4, "handshake interrupted")
		for {
			c, err = listener.Accept(ctx)
			if err != nil {
				return
			}
			go handle(ctx, reg, c, "", "/no-child")
		}
	}()
	c, err := connect(ctx, addr, client)
	if err != nil {
		t.Fatal(err)
	}
	s, err := c.OpenStreamSync(ctx)
	if err != nil {
		t.Fatal(err)
	}
	s.Write([]byte{1})
	dialer, err := retained(ctx, replacement{c, s}, nil, addr, "", client)
	if err != nil {
		t.Fatal(err)
	}
	defer dialer.CloseWithError(0, "done")
	// A valid token is insufficient if the peer certificate differs.
	other := &registry{entries: make(map[capability]parked)}
	fake := capability{1}
	other.entries[fake] = parked{peer: "unrelated", next: make(chan replacement, 1)}
	if other.claim(fake, replacement{c, s}) || len(other.entries) != 1 {
		t.Fatal("cross-peer claim")
	}
	other.entries[fake] = parked{peer: string(c.ConnectionState().TLS.PeerCertificates[0].Raw), next: make(chan replacement, 2)}
	if !other.claim(fake, replacement{c, s}) || other.claim(fake, replacement{c, s}) {
		t.Fatal("capability was not single-use")
	}
	var host *wire
	select {
	case host = <-ready:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	defer host.CloseWithError(0, "done")
	read := func(l logical, want string) {
		t.Helper()
		b := make([]byte, len(want))
		if _, err := io.ReadFull(l, b); err != nil || string(b) != want {
			t.Fatalf("got %q, want %q: %v", b, want, err)
		}
	}
	for range 2 {
		reg.Lock()
		var token capability
		for k := range reg.entries {
			token = k
		}
		reg.Unlock()
		logical{dialer, 0}.Write([]byte("once"))
		read(logical{host, 0}, "once")
		logical{dialer, 1}.Write([]byte("receipt"))
		read(logical{host, 1}, "re")
		for i := 0; i <= lanes; i++ {
			logical{host, i}.Write([]byte("abc\x07\x1b]52;c;QQ==\x07\x1b[6n\x1b[31m界"))
			read(logical{dialer, i}, "abc\x07\x1b]52;c;")
		}
		last := dialer.path()
		last.CloseWithError(4, "test path loss")
		select {
		case <-last.changed:
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case <-dialer.ctx.Done():
			t.Fatal("lost client")
		}
		read(logical{host, 1}, "ceipt")
		for i := 0; i <= lanes; i++ {
			read(logical{dialer, i}, "QQ==\x07\x1b[6n\x1b[31m界")
		}
		reg.Lock()
		_, old := reg.entries[token]
		count := len(reg.entries)
		reg.Unlock()
		if old || count != 1 {
			t.Fatal("token reuse")
		}
	}
}
