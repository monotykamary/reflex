package main

import (
	"bytes"
	"context"
	"fmt"
	vt "github.com/charmbracelet/x/vt"
	quic "github.com/quic-go/quic-go"
	"io"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func screenPaint(body string) []byte {
	return []byte(string(paintStart) + body + string(paintEnd))
}
func hcData(ch uint32, p []byte) []byte {
	h := make([]byte, 9)
	le.PutUint32(h, ch)
	le.PutUint32(h[5:], uint32(len(p)))
	return append(h, p...)
}
func TestStateLoss(t *testing.T) {
	// Every subset of eight generations, including no datagrams delivered.
	for mask := 0; mask < 256; mask++ {
		in := newInlet(io.Discard)
		v := &viewport{Cols: 40, Rows: 6, alt: true}
		in.views[1] = v
		base := screenPaint("\x1b[2J\x1b[H" + string(bytes.Repeat([]byte("a"), 30)) + "\x1b[3;1Hstable")
		a := anchor{}
		if in.project(&a, 1, 1, base) != nil || v.model == nil {
			t.Fatal("no initial model")
		}
		a = anchor{ch: 1, epoch: 1, base: base}
		var out bytes.Buffer
		s := sink{writer: &out, receipt: func(b [12]byte) error { in.applied(le.Uint32(b[:]), le.Uint64(b[4:])); return nil }}
		s.changed = sync.NewCond(&s.Mutex)
		if err := s.emit(2, 0, hcData(1, base)); err != nil {
			t.Fatal(err)
		}
		out.Reset()
		sent := 0
		var last []byte
		for i := 0; i < 8; i++ {
			// A long sparse partial paint with repeated edits, SGR and reversion.
			body := screenPaint(fmt.Sprintf("\x1b[H%s\x1b[2;3H\x1b[31m%d\x1b[m\x1b[4;1H", bytes.Repeat([]byte("a"), 30), i%3))
			sent += len(body)
			p := in.project(&a, uint64(i+2), 1, body)
			if p == nil || p[stateHeader] != 1 {
				t.Fatalf("mask=%x i=%d paint=%x", mask, i, p)
			}
			decoded, err := unpackState(packState(p))
			if err != nil || !bytes.Equal(decoded, p) {
				t.Fatal("wire round trip", err)
			}
			if mask&(1<<i) != 0 {
				if err := s.applyState(p, false); err != nil {
					t.Fatal(err)
				}
				if last != nil {
					if err := s.applyState(last, false); err != nil {
						t.Fatal(err)
					}
				}
			}
			last = p
		}
		if err := s.applyState(last, true); err != nil {
			t.Fatal(err)
		}
		dst := vt.NewEmulator(40, 6)
		dst.Write(base)
		got := 0
		for out.Len() > 0 {
			frame := out.Next(9)
			payload := out.Next(int(le.Uint32(frame[5:])))
			got += len(payload)
			dst.Write(payload)
		}
		if got+int(v.pending) != sent || v.outstanding != 0 {
			t.Fatal("credit mismatch", mask, got, v.pending, sent)
		}
		if dst.Render() != v.model.term.Render() || dst.CursorPosition() != v.model.term.CursorPosition() {
			t.Fatalf("diverged %x %q %q", mask, dst.Render(), v.model.term.Render())
		}
		dst.Close()
		v.forget()
		s.emit(2, 0, hcData(1, leave))
		out.Reset()
		if err := s.applyState(last, false); err != nil || out.Len() != 0 {
			t.Fatal("late paint")
		}
	}
}

func TestStateQUIC(t *testing.T) {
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
	l, err := quic.ListenAddr("127.0.0.1:0", server, serverOptions())
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	in := newInlet(io.Discard)
	in.requests["1"] = viewport{Cols: 80, Rows: 24}
	r, w := io.Pipe()
	defer w.Close()
	done := make(chan error, 2)
	go func() {
		c, e := l.Accept(ctx)
		if e != nil {
			done <- e
			return
		}
		stream, e := c.AcceptStream(ctx)
		if e != nil {
			done <- e
			return
		}
		if !stateEnabled(c) {
			done <- invalid
			return
		}
		if e = sendFrames(plain(c), stream, r, in); e == nil {
			e = stream.Close()
		}
		done <- e
	}()
	c, err := quic.DialAddr(ctx, l.Addr().String(), client, options())
	if err != nil {
		t.Fatal(err)
	}
	defer c.CloseWithError(0, "done")
	stream, err := c.OpenStreamSync(ctx)
	if err != nil {
		t.Fatal(err)
	}
	stream.Write([]byte("x"))
	var output bytes.Buffer
	go func() { done <- receiveFrames(plain(c), stream, &output) }()
	go func() {
		fmt.Fprintln(w, "{\"result\":{\"framed\":true}}")
		w.Write(hcData(0, []byte("{\"id\":1,\"result\":{\"channel\":1,\"terminal\":{}}}")))
		w.Write(hcData(1, enter))
		for i := 0; i < 12; i++ {
			w.Write(hcData(1, screenPaint(fmt.Sprintf("\x1b[2J\x1b[1;1H%060d", i))))
			time.Sleep(5 * time.Millisecond)
		}
	}()
	for {
		in.Lock()
		v := in.views[1]
		ok := v != nil && v.ack == 13 && v.outstanding == 0
		in.Unlock()
		if ok {
			break
		}
		select {
		case e := <-done:
			t.Fatal("premature end", e)
		case <-ctx.Done():
			t.Fatal("no feedback")
		case <-time.After(5 * time.Millisecond):
		}
	}
	w.Write(hcData(1, []byte("\x1b[6n")))
	w.Close()
	for range 2 {
		select {
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
		case <-ctx.Done():
			t.Fatal("shutdown")
		}
	}
	if !bytes.Contains(output.Bytes(), []byte("0000011")) || !bytes.HasSuffix(output.Bytes(), []byte("\x1b[6n")) {
		t.Fatalf("missing tail %q", output.Bytes())
	}
}

func TestWideAndModes(t *testing.T) {
	v := viewport{Cols: 48, Rows: 8}
	defer v.forget()
	v.follow([]byte("\x1b]0;title\x07shell\r\n\x1b[?1049h\x1b[?25l\x1b[?1006h\x1b[?2004h"))
	if v.blocked || !v.alt {
		t.Fatal("startup")
	}
	base := screenPaint("\x1b[2J\x1b[H界面\x1b[3;1Htest")
	v.paint(base)
	if v.model == nil {
		t.Fatal("unmodeled wide baseline")
	}
	v.model.dirty = make([]bool, len(v.model.dirty))
	dst := vt.NewEmulator(48, 8)
	defer dst.Close()
	dst.Write(base)
	for _, body := range []string{"\x1b[H世界\x1b[2B\x1b[1G\x1b[32mnext", "\x1b[H\x1b[K\x1b[3;1Htest", "\x1b[H日本\x1b[4;2H끝"} {
		d, _ := v.paint(screenPaint(body))
		if len(d) == 0 {
			t.Fatalf("unmodeled %q", body)
		}
		dst.Write(d)
		if dst.Render() != v.model.term.Render() || dst.CursorPosition() != v.model.term.CursorPosition() {
			t.Fatalf("wide mismatch %q %q %q", d, dst.Render(), v.model.term.Render())
		}
	}
	for _, raw := range []string{"\x1b[6n", "\x1b[?25h", "\x1b[?2004l", "\x1b[?1049l"} {
		if d, ok := v.paint([]byte(raw)); ok || d != nil || v.model == nil {
			t.Fatal("side effect diverted")
		}
	}
	if v.alt || v.blocked {
		t.Fatal("query or exit")
	}
}

func TestStateFallback(t *testing.T) {
	in := newInlet(io.Discard)
	v := &viewport{Cols: 40, Rows: 6, alt: true}
	in.views[1] = v
	defer v.forget()
	a := anchor{ch: 1, base: []byte("previous"), epoch: 1}
	base := screenPaint("\x1b[2J\x1b[1;1Hhello")
	for i, p := range [][]byte{screenPaint("\x1b[H🦀"), base} {
		if in.project(&a, uint64(i+1), 1, p) != nil {
			t.Fatal("fresh baseline was lossy")
		}
	}
	v.interactive = time.Now().Add(time.Second)
	if in.project(&a, 3, 1, base) != nil {
		t.Fatal("interaction")
	}
	v.interactive = time.Time{}
	v.blocked = true
	if in.project(&a, 4, 1, base) != nil {
		t.Fatal("resize")
	}
}

func TestRealReplay(t *testing.T) {
	in := newInlet(io.Discard)
	v := &viewport{Cols: 80, Rows: 24, Terminal: "t1"}
	in.views[1] = v
	defer v.forget()
	v.follow([]byte("\x18\x1b[!p\x1b[?2026l\x1b[?9l\x1b[?1000l\x1b[?1001l\x1b[?1002l\x1b[?1003l\x1b[?1004l\x1b[?1005l\x1b[?1006l\x1b[?1015l\x1b[?1016l\x1b[?2004l\x1b[?1l\x1b[?66l\x1b[?2031l\x1b[?2048l\x1b[=0;1u\x1b[?1049l\x1b[?1047l\x1b[?47l\x1b[H\x1b[2J\x1b[3g\x1b[9G\x1bH\x1b[17G\x1bH\x1b[H\x1b[1;1H\x1b[0m\x1b[?1049h\x1b[!p\x1b[3g\x1b[9G\x1bH\x1b[Htrial\x1b[1;6H\x1b[0m\x1b[?9001l"))
	if v.blocked || !v.alt {
		t.Fatal("live hc replay disabled projection")
	}
	base := screenPaint("\x1b[H" + string(bytes.Repeat([]byte("a"), 60)))
	a := anchor{ch: 1, epoch: 2, base: base}
	if in.project(&a, 1, 1, base) != nil {
		t.Fatal("missing baseline")
	}
	p := in.project(&a, 2, 1, screenPaint("\x1b[Hb"+string(bytes.Repeat([]byte("a"), 59))))
	if p == nil {
		t.Fatal("no cell delta")
	}
	packed := packState(p)
	if len(packed) > 12 {
		t.Fatal("large packet", len(packed))
	}
	out, e := unpackState(packed)
	if e != nil || !bytes.Equal(out, p) {
		t.Fatal("codec", e)
	}
	for i := 0; i < 8; i++ {
		if _, e := unpackState(packed[:i]); e == nil {
			t.Fatal("accepted truncated coordinates")
		}
	}
	in.subscriptions[4] = "t1"
	in.facts(4, []byte("{\"params\":{\"type\":\"size\",\"data\":{\"cols\":48,\"rows\":8}}}\n"))
	if v.model != nil || !v.blocked {
		t.Fatal("external resize")
	}
}

func TestQuietTailAndFence(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	in := newInlet(io.Discard)
	in.views[1] = &viewport{}
	record := func(id uint64) []byte {
		patch := screenPaint("\x1b[Hfinal")
		p := make([]byte, 22)
		le.PutUint32(p[9:], redrawMask|uint32(stateHeader+1+len(patch)))
		le.PutUint32(p[13:], 1)
		p = le.AppendUint64(p, 1)
		p = le.AppendUint64(p, id)
		p = le.AppendUint32(p, 1)
		p = le.AppendUint32(p, uint32(len(patch)))
		return append(append(p, 1), patch...)
	}
	q := make(chan []byte, 8)
	r, w := io.Pipe()
	defer r.Close()
	defer w.Close()
	stop := context.AfterFunc(ctx, func() { w.Close() })
	defer stop()
	done := make(chan error, 1)
	go func() { done <- in.writeStateLane(ctx, func([]byte) error { return nil }, w, q, func([]byte) {}) }()
	read := func(want []byte) {
		got := make([]byte, len(want))
		if _, err := io.ReadFull(r, got); err != nil || !bytes.Equal(got, want) {
			t.Fatalf("missing repair %v %x", err, got)
		}
	}
	q <- record(1)
	q <- record(2)
	// No receive or ACK. The last live update must repair even while idle.
	read(record(2))
	q <- record(3)
	q <- []byte("query")
	read(append(record(3), []byte("query")...))
	close(q)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}
