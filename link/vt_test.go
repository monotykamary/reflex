package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"testing"
)

func TestPersistentVT(t *testing.T) {
	v := &viewport{Cols: 80, Rows: 12}
	defer v.forget()
	for _, s := range []string{"shell\x1b[?10", "49h\x1b[2J\x1b[Hhello", "\x1b[3;", "\x1b[6n"} {
		if p, full := v.paint([]byte(s)); len(p) != 0 || full {
			t.Fatal("diverted raw")
		}
	}
	if !v.alt || v.model == nil || v.blocked {
		t.Fatal("lost attachment")
	}
	m := v.model
	for _, s := range []string{"\x1b]0;title\x1b", "\\", "\x1b[?25l", "\x1b[6n", "\x1b[?1006h", "\x1b[?2004h", "\x1b[3;2H\xe7", "\x95\x8c"} {
		if p, full := v.paint([]byte(s)); len(p) != 0 || full || v.model != m {
			t.Fatal("lost parser state", s)
		}
	}
	if c := m.term.CellAt(1, 2); c == nil || c.Content != "界" {
		t.Fatalf("split UTF8 %#v", c)
	}
	if !m.term.CursorHidden() {
		t.Fatal("lost cursor mode")
	}
	v.paint([]byte("\x1b[?6h"))
	if d, _ := v.paint(screenPaint("\x1b[Htest")); len(d) > 0 {
		t.Fatal("origin mode")
	}
	v.paint([]byte("\x1b[?6l"))
	clear(m.dirty)
	if d, _ := v.paint(screenPaint("\x1b[Hagain")); len(d) == 0 {
		t.Fatal("no recovery")
	}
	if _, full := v.paint(screenPaint("\x1b[2Jrelative")); full {
		t.Fatal("ED retained cursor")
	}
	if d, _ := v.paint([]byte("\x1b[Hplain")); len(d) == 0 {
		t.Fatal("default rendition")
	}
	if d, _ := v.paint([]byte("\x1b[31mred")); len(d) != 0 {
		t.Fatal("lost active rendition")
	}
	if d, _ := v.paint([]byte("\x1b[Hred")); len(d) != 0 {
		t.Fatal("lost inherited rendition")
	}
	v.paint([]byte("\x1b[?1049l"))
	if v.alt || m.term.CellAt(0, 0).Content != "s" {
		t.Fatal("primary screen")
	}
}

// Run with REFLEX_VT_TRACE pointing to a JSON file to cross-check the
// wire representation with daemon/tests/check-link-vt.ts.
func TestTerminalTrace(t *testing.T) {
	type frame struct {
		Input       []byte
		Output      []byte
		Replaceable bool
	}
	var trace []frame
	in := newInlet(io.Discard)
	v := &viewport{Cols: 80, Rows: 12}
	in.views[1] = v
	defer v.forget()
	var a anchor
	var out bytes.Buffer
	s := &sink{writer: &out, receipt: func(b [12]byte) error { in.applied(1, le.Uint64(b[4:])); v.pending = 0; return nil }}
	projected := 0
	emit := func(data []byte) {
		id := uint64(len(trace) + 1)
		p := in.project(&a, id, 1, data)
		applied := data
		if p == nil {
			a = anchor{ch: 1, epoch: id, base: data}
			s.replicas[2] = replica{ch: 1, epoch: id, base: data}
		} else {
			packet, err := unpackState(packState(p))
			if err != nil || s.applyState(packet, false) != nil {
				t.Fatal("codec", id)
			}
			applied = bytes.Clone(out.Bytes()[9:])
			out.Reset()
			projected++
		}
		trace = append(trace, frame{data, applied, p != nil})
	}
	emit([]byte("shell\r\n\x1b[?1049h"))
	emit(screenPaint("\x1b[2J\x1b[Hbase\x1b[2;1H0123456789"))
	pad := "\x1b[10;1H" + string(bytes.Repeat([]byte("="), 60))
	emit(screenPaint(pad + "\x1b[Hfirst"))
	emit([]byte("\x1b[6n"))
	for _, mode := range []string{"\x1b[?1h\x1b[?1002h\x1b[?1006h\x1b[?2004h", "\x1b[?1l", "\x1b[?1002l\x1b[?1006l\x1b[?2004l"} {
		emit(screenPaint(pad + mode + "\x1b[Hfirst"))
	}
	for _, s := range []string{
		"\x1b[2;4H\x1b[2@X", "\x1b[2;3H\x1b[3P", "\x1b[2;2H\x1b[2X", "\x1b[2;3H\x1b[1K",
		"\x1b[3;1H\x1b[1;38;5;42mcolor", "\x1b[4;1H\x1b[38;2;33;99;222mRGB",
		"\x1b[5;1Hcafé e\u0301 ┌─┐ 界面", "\x1b[1;2H\x1b[L", "\x1b[1;2H\x1b[M",
		"\x1b[2;1H\x1b[S", "\x1b[2;1H\x1b[T", "\x1b[3;1Habc\rdef\nnext",
	} {
		emit([]byte("\x1b[6n"))
		emit(screenPaint(pad + s))
	}
	emit([]byte("\x1b[2;7r"))
	emit(screenPaint(pad + "\x1b[7;1Hscroll\r\nlast"))
	emit([]byte("\x1b[r"))
	emit([]byte("\x1b]0;split"))
	emit([]byte("title\x07"))
	emit([]byte("\x1b[?25l"))
	for i := 0; i < 96; i++ {
		p := []byte(fmt.Sprintf("\x1b[0m%s\x1b[1;1Hline %03d\x1b[0m", pad, i))
		emit(p)
		emit([]byte(fmt.Sprintf("%s\x1b[2;1Hplain %03d", pad, i)))
		emit([]byte(fmt.Sprintf("\x1b[?2026h%s\x1b[3;1Hsync %03d\x1b[?2026l", pad, i)))
	}
	emit([]byte("\x1b[?25h\x1b[?1049l"))
	if projected < 260 {
		t.Fatal("projection coverage", projected)
	}
	t.Log("projected", projected, "of", len(trace))
	if path := os.Getenv("REFLEX_VT_TRACE"); path != "" {
		b, err := json.Marshal(trace)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(path, b, 0600); err != nil {
			t.Fatal(err)
		}
	}
}

func TestProjectionFences(t *testing.T) {
	v := viewport{Cols: 40, Rows: 6, alt: true}
	defer v.forget()
	v.paint(screenPaint("\x1b[Htest"))
	for _, body := range []string{"\x1b[H\n", "\x1b[H\x1b[M", "\x1b[1:1H", "\x1b[H\u0301", "\x1b[Ha\u00adb", "\x1b[H\t"} {
		if drawBytes([]byte(body), false) {
			t.Fatalf("unsafe %q", body)
		}
	}
	for _, mode := range []string{"\x1b[20h", "\x1b)0\x1b(B", "\x1b[4h", "\x1b[?69h"} {
		v.paint([]byte(mode))
		if d, full := v.paint(screenPaint("\x1b[Htext")); full || len(d) != 0 {
			t.Fatalf("unsafe mode %q", mode)
		}
		v.paint([]byte("\x1b[20l\x1b)B\x1b[4l\x1b[?69l"))
		if !v.model.ready() {
			t.Fatalf("stuck after %q", mode)
		}
	}
	v.paint([]byte("\x1b[H🦀"))
	for range 3 {
		if d, _ := v.paint(screenPaint("\x1b[2;1Hsafe")); len(d) != 0 || v.model.valid {
			t.Fatal("unsafe cell forgotten")
		}
	}
}
