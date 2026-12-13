package main

import (
	"bytes"
	"io"
	"strings"
	"testing"

	vt "github.com/charmbracelet/x/vt"
)

func TestSemanticRecovery(t *testing.T) {
	in := newInlet(io.Discard)
	v := &viewport{Cols: 80, Rows: 12, alt: true}
	in.views[1] = v
	defer v.forget()
	var a anchor
	pad := strings.Repeat("\x1b[10;1H"+strings.Repeat("a", 60), 4)
	base := screenPaint("\x1b[2J\x1b[H" + pad)
	in.project(&a, 1, 1, base)
	a = anchor{ch: 1, epoch: 1, base: base}
	const settings = "\x1b[?1h\x1b[?1002h\x1b[?2004h\x1b]4;2;#012345\x07\x1b]11;#112233\x07"
	const link = "\x1b]8;id=demo;https://example.org\x1b\\"
	if in.project(&a, 2, 1, screenPaint(pad+settings+"\x1b[H"+link+"hi\x1b]8;;\x1b\\")) == nil {
		t.Fatal("no projection")
	}
	p := in.project(&a, 3, 1, screenPaint(pad+"\x1b[?1l\x1b[2;2H!"))
	if len(p) <= stateHeader || p[stateHeader] != 1 {
		t.Fatal("no replacement")
	}
	data := p[stateHeader+1:]
	if !bytes.Contains(data, []byte(settings[5:])) || bytes.Contains(data, []byte("\x1b[?1h")) || !bytes.Contains(data, []byte("\x1b[?1l")) {
		t.Fatalf("settings %q", data)
	}
	viewer := vt.NewEmulator(80, 12)
	defer viewer.Close()
	viewer.Write(enter)
	viewer.Write(base)
	viewer.Write(data)
	if viewer.CellAt(0, 0).Link.URL != "https://example.org" || viewer.CellAt(1, 1).Link.URL != "" {
		t.Fatalf("link %q", data)
	}
	for _, effect := range []string{"\x07", "\x1b]52;c;QQ==\x07", "\x1b[6n", "\x1b]4;1;?\x07", "\x1b[?9999h", "\x1b]8;;unclosed\x07"} {
		if in.project(&a, 4, 1, screenPaint(pad+effect)) != nil {
			t.Fatalf("diverted %q", effect)
		}
	}
}

func TestSemanticRejected(t *testing.T) {
	m := &model{}
	for _, s := range []string{"\x1b[?25l", "a\x1b[?1h\x07", "\x1b]10;#112233\x07x\x1b]8;;url\x07", "\x1b[?1000hX\x1b[?1002h"} {
		if m.drawing([]byte(s)) || len(m.settings) != 0 {
			t.Fatalf("partial change from %q", s)
		}
	}
}

func TestSemanticMouseEdges(t *testing.T) {
	m := &model{}
	for _, op := range []string{"\x1b[?1002h", "\x1b[?1002l"} {
		if !m.drawing([]byte(op + "X")) {
			t.Fatal("rejected", op)
		}
	}
	if len(m.settings) != 2 || m.settings[0].seq != "\x1b[?1002h" || m.settings[1].seq != "\x1b[?1002l" {
		t.Fatal("lost implicit mouse reset")
	}
}
