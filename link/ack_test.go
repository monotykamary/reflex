package main

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	vt "github.com/charmbracelet/x/vt"
	quic "github.com/quic-go/quic-go"
)

func wrapStateRecord(ch uint32, p []byte) []byte {
	rec := make([]byte, 22, len(p)+22)
	le.PutUint32(rec[9:], redrawMask|uint32(len(p)))
	le.PutUint32(rec[13:], ch)
	return append(rec, p...)
}

type recordWriter struct {
	mu     sync.Mutex
	writes [][]byte
	notify chan struct{}
}

func (rw *recordWriter) Write(p []byte) (int, error) {
	rw.mu.Lock()
	rw.writes = append(rw.writes, bytes.Clone(p))
	rw.mu.Unlock()
	select {
	case rw.notify <- struct{}{}:
	default:
	}
	return len(p), nil
}

func TestAckPacingAndCredit(t *testing.T) {
	t.Setenv("REFLEX_LINK_LOW_DATA", "1")
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	in := newInlet(io.Discard)
	v := &viewport{Cols: 80, Rows: 6, alt: true}
	in.views[1] = v
	defer v.forget()

	base := screenPaint("\x1b[2J\x1b[H" + string(bytes.Repeat([]byte("a"), 60)))
	a := anchor{}
	if in.project(&a, 1, 1, base) != nil || v.model == nil {
		t.Fatal("missing initial model")
	}
	a = anchor{ch: 1, epoch: 1, base: base}

	var out bytes.Buffer
	s := &sink{
		writer: &out,
		receipt: func(b [12]byte) error {
			in.applied(le.Uint32(b[:]), le.Uint64(b[4:]))
			return nil
		},
	}
	s.changed = sync.NewCond(&s.Mutex)
	if err := s.emit(2, 0, hcData(1, base)); err != nil {
		t.Fatal(err)
	}
	out.Reset()

	q := make(chan []byte, 128)
	r, w := io.Pipe()
	defer r.Close()
	defer w.Close()

	var sentCount atomic.Int64
	var firstSentAt atomic.Int64
	var droppedLast atomic.Bool
	const totalFrames = 30
	finalID := uint64(totalFrames + 1)

	done := make(chan error, 2)
	go func() {
		defer w.Close()
		done <- in.writeStateLane(ctx, func(d []byte) error {
			n := sentCount.Add(1)
			if n == 1 {
				firstSentAt.Store(time.Now().UnixNano())
			}
			u, err := unpackState(d)
			if err != nil {
				return err
			}
			// Drop the final datagram so quiet-tail settlement must repair it reliably.
			if le.Uint64(u[8:]) == finalID {
				droppedLast.Store(true)
				return nil
			}
			s.Lock()
			err = s.applyState(u, false)
			s.Unlock()
			return err
		}, w, q, func([]byte) {})
	}()

	go func() {
		for {
			var hdr [22]byte
			if _, err := io.ReadFull(r, hdr[:]); err != nil {
				if err == io.EOF {
					done <- nil
					return
				}
				done <- err
				return
			}
			wire := le.Uint32(hdr[9:]) &^ redrawMask
			payload := make([]byte, wire)
			if _, err := io.ReadFull(r, payload); err != nil {
				done <- err
				return
			}
			s.Lock()
			err := s.applyState(payload, true)
			s.Unlock()
			if err != nil {
				done <- err
				return
			}
		}
	}()

	start := time.Now()
	totalOrig := 0
	for i := 0; i < totalFrames; i++ {
		body := screenPaint(fmt.Sprintf("\x1b[Hbuild %04d%s", i, bytes.Repeat([]byte("a"), 50)))
		totalOrig += len(body)
		p := in.project(&a, uint64(i+2), 1, body)
		if p == nil {
			t.Fatalf("frame %d not projected", i)
		}
		q <- wrapStateRecord(1, p)
		time.Sleep(16 * time.Millisecond)
	}

	// Wait for quiet-tail settlement to repair the dropped final datagram.
	for {
		in.Lock()
		settled := v.ack == finalID && v.outstanding == 0 && len(v.charges) == 0
		in.Unlock()
		if settled {
			break
		}
		if ctx.Err() != nil {
			t.Fatal("final state did not settle")
		}
		time.Sleep(5 * time.Millisecond)
	}
	close(q)
	for range 2 {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}

	firstDelay := time.Duration(firstSentAt.Load() - start.UnixNano())
	if firstDelay > 20*time.Millisecond {
		t.Fatalf("first paint delayed: %v", firstDelay)
	}
	if !droppedLast.Load() {
		t.Fatal("expected final datagram to be sent and dropped")
	}
	if got := sentCount.Load(); got > 14 {
		t.Fatalf("expected pacing to coalesce 30 frames into <=14 datagrams, sent %d", got)
	}

	dst := vt.NewEmulator(80, 6)
	defer dst.Close()
	dst.Write(base)
	delivered := 0
	for out.Len() > 0 {
		frame := out.Next(9)
		payload := out.Next(int(le.Uint32(frame[5:])))
		delivered += len(payload)
		dst.Write(payload)
	}
	in.Lock()
	pendingCredit := int(v.pending)
	outstanding := v.outstanding
	charges := len(v.charges)
	in.Unlock()
	if delivered+pendingCredit != totalOrig || outstanding != 0 || charges != 0 {
		t.Fatalf("credit mismatch delivered=%d pending=%d total=%d outstanding=%d charges=%d", delivered, pendingCredit, totalOrig, outstanding, charges)
	}
	if dst.Render() != v.model.term.Render() || dst.CursorPosition() != v.model.term.CursorPosition() {
		t.Fatalf("final grid diverged %q vs %q", dst.Render(), v.model.term.Render())
	}
}

func TestAckCoalescedFenceAndInteractiveReset(t *testing.T) {
	t.Setenv("REFLEX_LINK_LOW_DATA", "1")
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	in := newInlet(io.Discard)
	v := &viewport{}
	in.views[1] = v

	makeRec := func(id uint64) []byte {
		patch := screenPaint(fmt.Sprintf("\x1b[1;1Hval %02d\x1b[1;7H", id))
		p := le.AppendUint64(nil, 1)
		p = le.AppendUint64(p, id)
		p = le.AppendUint32(p, 1)
		p = le.AppendUint32(p, uint32(len(patch)))
		p = append(p, 1)
		p = append(p, patch...)
		return wrapStateRecord(1, p)
	}

	rw := &recordWriter{notify: make(chan struct{}, 8)}
	q := make(chan []byte, 16)
	sentAt := make(chan time.Time, 16)
	done := make(chan error, 1)
	go func() {
		done <- in.writeStateLane(ctx, func([]byte) error {
			sentAt <- time.Now()
			return nil
		}, rw, q, func([]byte) {})
	}()

	// First datagram goes immediately; push rapid updates so id=4 is held unsent.
	q <- makeRec(1)
	<-sentAt
	q <- makeRec(2)
	q <- makeRec(3)
	rec4 := makeRec(4)
	q <- rec4

	// Mark interactive and fence with a reliable frame for channel 1.
	in.Lock()
	v.interactive = time.Now().Add(300 * time.Millisecond)
	in.Unlock()
	fence := make([]byte, 22)
	le.PutUint32(fence[13:], 1)
	fence = append(fence, []byte("\x1b[6n")...)
	q <- fence

	select {
	case <-rw.notify:
	case <-ctx.Done():
		t.Fatal("fence write timed out")
	}
	rw.mu.Lock()
	if len(rw.writes) != 1 {
		t.Fatalf("expected coalesced pending+fence in 1 Write, got %d", len(rw.writes))
	}
	want := append(bytes.Clone(rec4), fence...)
	if !bytes.Equal(rw.writes[0], want) {
		t.Fatalf("unexpected coalesced write len=%d want=%d", len(rw.writes[0]), len(want))
	}
	rw.mu.Unlock()

	// Drain any earlier send notifications, then verify interactive reset
	// delivers the next state packet immediately without steady pacing delay.
	for len(sentAt) > 0 {
		<-sentAt
	}
	t0 := time.Now()
	q <- makeRec(5)
	select {
	case ts := <-sentAt:
		if d := ts.Sub(t0); d > 20*time.Millisecond {
			t.Fatalf("post-interactive state delayed by %v", d)
		}
	case <-ctx.Done():
		t.Fatal("post-interactive send timed out")
	}

	close(q)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestAckQUICUpstreamReduction(t *testing.T) {
	t.Setenv("REFLEX_LINK_LOW_DATA", "1")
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

	// Meter UDP datagrams between client and server in both directions.
	front, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { front.Close() })
	back, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { back.Close() })
	srvAddr := l.Addr().(*net.UDPAddr)
	var cliAddr atomic.Pointer[net.UDPAddr]
	var upPkts, downPkts, upBytes, downBytes atomic.Int64
	go func() {
		var buf [65536]byte
		for {
			n, from, e := front.ReadFromUDP(buf[:])
			if e != nil {
				return
			}
			cliAddr.Store(from)
			upPkts.Add(1)
			upBytes.Add(int64(n))
			back.WriteToUDP(buf[:n], srvAddr)
		}
	}()
	go func() {
		var buf [65536]byte
		for {
			n, _, e := back.ReadFromUDP(buf[:])
			if e != nil {
				return
			}
			if dst := cliAddr.Load(); dst != nil {
				downPkts.Add(1)
				downBytes.Add(int64(n))
				front.WriteToUDP(buf[:n], dst)
			}
		}
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	in := newInlet(io.Discard)
	in.requests["1"] = viewport{Cols: 110, Rows: 34}
	// The fixture bypasses inlet.pump. Return skipped credits as the real
	// input pump does so a 60-frame trace cannot exhaust the 64 KiB window.
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case <-in.refund:
				in.refundCredits()
			}
		}
	}()
	r, w := io.Pipe()
	defer w.Close()
	stopPipe := context.AfterFunc(ctx, func() { w.Close() })
	defer stopPipe()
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
		if e = sendFrames(plain(c), stream, r, in); e == nil {
			e = stream.Close()
		}
		done <- e
	}()

	c, err := quic.DialAddr(ctx, front.LocalAddr().String(), client, options())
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

	const frames = 60
	fmt.Fprintln(w, "{\"result\":{\"framed\":true}}")
	w.Write(hcData(0, []byte("{\"id\":1,\"result\":{\"channel\":1,\"terminal\":{}}}")))
	w.Write(hcData(1, enter))
	frameBody := func(i int) []byte {
		var b bytes.Buffer
		b.Write(paintStart)
		for row := 1; row <= 28; row++ {
			if row == 1 {
				fmt.Fprintf(&b, "\x1b[1;1Hbuild %04d", i)
			} else {
				fmt.Fprintf(&b, "\x1b[%d;1H%s", row, bytes.Repeat([]byte{'A' + byte(row%26)}, 80))
			}
		}
		b.Write(paintEnd)
		return b.Bytes()
	}
	// Establish baseline before starting the metered 60 Hz burst.
	w.Write(hcData(1, frameBody(0)))
	time.Sleep(40 * time.Millisecond)
	baseUpPkts, baseUpBytes := upPkts.Load(), upBytes.Load()
	baseDownPkts, baseDownBytes := downPkts.Load(), downBytes.Load()

	go func() {
		start := time.Now()
		for i := 1; i < frames; i++ {
			w.Write(hcData(1, frameBody(i)))
			if sleep := time.Until(start.Add(time.Duration(i) * time.Second / 60)); sleep > 0 {
				time.Sleep(sleep)
			}
		}
	}()

	wantAck := uint64(frames + 1)
	for {
		in.Lock()
		v := in.views[1]
		ok := v != nil && v.ack == wantAck && v.outstanding == 0
		in.Unlock()
		if ok {
			break
		}
		select {
		case e := <-done:
			t.Fatal("premature end", e)
		case <-ctx.Done():
			t.Fatal("timed out waiting for final receipt")
		case <-time.After(5 * time.Millisecond):
		}
	}

	gotUpPkts := upPkts.Load() - baseUpPkts
	gotUpBytes := upBytes.Load() - baseUpBytes
	gotDownPkts := downPkts.Load() - baseDownPkts
	gotDownBytes := downBytes.Load() - baseDownBytes
	t.Logf("60Hz x %d frames: up=%d pkts (%d B), down=%d pkts (%d B)", frames-1, gotUpPkts, gotUpBytes, gotDownPkts, gotDownBytes)
	if gotUpPkts > 30 {
		t.Fatalf("too many upstream UDP datagrams: %d (bytes=%d)", gotUpPkts, gotUpBytes)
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
	// A sparse patch can contain only "59". Compare the reconstructed
	// terminal and require the query to follow the final paint exactly once.
	if !bytes.HasSuffix(output.Bytes(), hcData(1, []byte("\x1b[6n"))) {
		t.Fatal("missing final query")
	}
	if _, err := output.ReadString('\n'); err != nil {
		t.Fatal(err)
	}
	viewer := vt.NewEmulator(110, 34)
	defer viewer.Close()
	queries := 0
	for output.Len() > 0 {
		h := output.Next(9)
		if len(h) != 9 || int(le.Uint32(h[5:])) > output.Len() {
			t.Fatal("invalid hc frame")
		}
		body := output.Next(int(le.Uint32(h[5:])))
		if le.Uint32(h) != 1 {
			continue
		}
		if bytes.Equal(body, []byte("\x1b[6n")) {
			queries++
			continue
		}
		viewer.Write(body)
	}
	want := vt.NewEmulator(110, 34)
	defer want.Close()
	want.Write(enter)
	want.Write(frameBody(frames - 1))
	if viewer.Render() != want.Render() || viewer.CursorPosition() != want.CursorPosition() || queries != 1 {
		t.Fatal("incorrect final grid, cursor or query count")
	}
}

func TestStateCodecMode2StyledAndMultiRun(t *testing.T) {
	cases := []struct {
		name string
		body string
		mode byte
	}{
		{"plain", "\x1b[1;7H0042\x1b[1;11H", 2},
		{"styled", "\x1b[1;7H\x1b[31m0042\x1b[1;11H", 2},
		{"ech_and_multi", "\x1b[1;1Hfoo\x1b[m\x1b[3X\x1b[2;1Hbar\x1b[2;4H", 2},
		{"cursor_only", "\x1b[4;9H", 1},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			paint := screenPaint(tc.body)
			raw := le.AppendUint64(nil, 7)
			raw = le.AppendUint64(raw, 42)
			raw = le.AppendUint32(raw, 1)
			raw = le.AppendUint32(raw, uint32(len(paint)))
			raw = append(raw, 1)
			raw = append(raw, paint...)

			packed := packState(raw)
			// Skip 3 varints (epoch=7, id=42, ch=1 — each 1 byte) to inspect mode byte.
			if packed[3] != tc.mode {
				t.Fatalf("got mode %d want %d (packed=%x)", packed[3], tc.mode, packed)
			}
			if tc.mode == 2 && len(packed) >= 4+len(tc.body) {
				t.Fatalf("mode 2 not smaller than mode 1: %d >= %d", len(packed), 4+len(tc.body))
			}
			decoded, err := unpackState(packed)
			if err != nil || !bytes.Equal(decoded, raw) {
				t.Fatalf("round-trip mismatch err=%v", err)
			}
		})
	}
}

func TestAdaptiveDelivery(t *testing.T) {
	now := time.Unix(100, 0)
	var pace deliveryPace
	step := func(elapsed, age, n, bytes, want int) {
		t.Helper()
		at := now.Add(time.Duration(elapsed) * time.Millisecond)
		q := make([]charge, n)
		if n > 0 {
			q[0].queued = at.Add(-time.Duration(age) * time.Millisecond)
		}
		if got := pace.sample(at, uint32(bytes), q); got != time.Duration(want)*time.Millisecond {
			t.Fatalf("elapsed=%d age=%d n=%d bytes=%d got %v want %dms", elapsed, age, n, bytes, got, want)
		}
	}
	step(0, 150, 12, 8192, 0)
	step(100, 500, 2, 500, 0)
	step(200, 240, 14, 4096, 25)
	step(260, 20, 1, 50, 25)
	step(450, 410, 15, 8192, 33)
	step(470, 80, 2, 48<<10, 40)
	step(660, 120, 12, 4096, 40)
	step(780, 100, 6, 300, 0)
	step(900, 250, 3, 13<<10, 25)
	step(1300, 0, 0, 0, 0)
}
