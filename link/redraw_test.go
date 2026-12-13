package main

import (
	"bufio"
	"bytes"
	"math/rand"
	"testing"
)

func TestDelta(t *testing.T) {
	rng := rand.New(rand.NewSource(42))
	for i := 0; i < 5000; i++ {
		a := make([]byte, 64+rng.Intn(4000))
		rng.Read(a)
		b := bytes.Clone(a)
		for range 4 {
			b[rng.Intn(len(b))]++
		}
		if i%2 == 0 {
			b = append(b, 42)
		}
		patch := redraw(a, b)
		dest := make([]byte, len(b))
		if len(patch) == 0 || restore(a, patch, dest) != nil || !bytes.Equal(dest, b) {
			t.Fatal(i, "round trip")
		}
		patch[0] ^= 1
		if restore(a, patch, dest) == nil {
			t.Fatal("bad checksum")
		}
		if restore(a, patch[:4], dest) == nil {
			t.Fatal("truncated")
		}
	}
}
func TestPaint(t *testing.T) {
	var out bytes.Buffer
	in := newInlet(&out)
	v := &viewport{Cols: 80, Rows: 24}
	in.views[7] = v
	v.observe(enter)
	paint := func(s string) []byte { return []byte(string(paintStart) + "\x1b[2J\x1b[1;1H" + s + string(paintEnd)) }
	frame := func(p []byte) []byte {
		h := make([]byte, 9)
		le.PutUint32(h, 7)
		le.PutUint32(h[5:], uint32(len(p)))
		return append(h, p...)
	}
	try := func(a, b []byte) bool {
		r := bufio.NewReader(bytes.NewReader(frame(b)))
		r.Peek(9)
		skip, err := in.replace(7, a, r)
		if err != nil {
			t.Fatal(err)
		}
		return skip
	}
	if !try(paint("123"), paint("456")) {
		t.Fatal("equivalent envelopes")
	}
	for _, s := range []string{"12", "A\aB", "\x1b[6n", "\x1b]52;c;AAAA\a", "\x1b[?1049l", "\x1b[?25l", "a\nb", "界"} {
		if try(paint("123"), paint(s)) {
			t.Fatal("unsafe", s)
		}
	}
	if err := in.refundCredits(); err != nil {
		t.Fatal(err)
	}
	if le.Uint32(out.Bytes()[9:]) != uint32(len(paint("123"))) {
		t.Fatal("skipped credit")
	}
	out.Reset()
	credit := frame([]byte{9, 0, 0, 0})
	credit[4] = 1
	hello := []byte("{\"params\":{\"framed\":true}}\n")
	if err := in.pump(bytes.NewReader(append(hello, credit...))); err != nil {
		t.Fatal(err)
	}
	if v.pending != 0 || le.Uint32(out.Bytes()[len(hello)+9:]) != 9 {
		t.Fatal("credit mismatch")
	}
}
