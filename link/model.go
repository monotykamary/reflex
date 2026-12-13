package main

import (
	"bytes"
	"fmt"
	"io"
	"time"
	"unicode"
	"unicode/utf8"

	uv "github.com/charmbracelet/ultraviolet"
	"github.com/charmbracelet/x/ansi"
	"github.com/charmbracelet/x/ansi/parser"
	vt "github.com/charmbracelet/x/vt"
)

// The emulator owns the screen and receives the entire attachment, including
// primary history and ordered frames. The observer parser only fences effects
// and modes. It never computes text positions, erases, or rendition.
type model struct {
	settings                                                  assignments
	term                                                      *vt.Emulator
	scan                                                      *ansi.Parser
	cells                                                     []uv.Cell
	dirty                                                     []bool
	cols                                                      int
	defaultSGR, valid, complete                               bool
	origin, insert, horizontal, newline, link, graphics, sync bool
	charset                                                   [4]bool
	shifted                                                   bool
}

func (v *viewport) forget() {
	if v.model != nil {
		v.model.term.Close()
		v.model = nil
	}
}

func newModel(cols, rows int) *model {
	t := vt.NewEmulator(cols, rows)
	t.SetScrollbackSize(0)
	// Only the user's client answers queries. Closing the reply pipe prevents
	// a synchronous DA/DSR response from blocking the entire machine link.
	t.InputPipe().(io.Closer).Close()
	m := &model{term: t, cols: cols, scan: ansi.NewParser(), cells: make([]uv.Cell, cols*rows), dirty: make([]bool, cols*rows)}
	m.scan.SetDataSize(4096)
	m.scan.SetHandler(ansi.Handler{
		HandleCsi: m.mode,
		Execute: func(b byte) {
			if b == 14 || b == 15 {
				m.shifted = b == 14
			}
		},
		HandleEsc: func(cmd ansi.Cmd) {
			if cmd.Final() == '8' {
				m.defaultSGR = false
			}
			switch cmd.Intermediate() {
			case '(', ')', '*', '+':
				m.charset[cmd.Intermediate()-'('] = cmd.Final() != 'B'
			case 0:
				if bytes.IndexByte([]byte("noNO"), cmd.Final()) >= 0 {
					m.shifted = true
				}
				if cmd.Final() == 'c' {
					m.reset()
					m.graphics = false
					m.link = false
				}
			}
		},
		HandleOsc: func(cmd int, b []byte) {
			if cmd == 8 {
				m.link = !bytes.Equal(b, []byte("8;;"))
			}
			if cmd == 1337 {
				m.graphics = true
			}
		},
		HandleApc: func(b []byte) {
			if len(b) > 0 && b[0] == 'G' {
				m.graphics = true
			}
		},
		HandleDcs: func(cmd ansi.Cmd, _ ansi.Params, _ []byte) {
			if cmd.Final() == 'q' && cmd.Intermediate() == 0 {
				m.graphics = true
			}
		},
	})
	return m
}
func (m *model) reset() {
	m.settings = nil
	m.defaultSGR = false
	m.origin = false
	m.insert = false
	m.horizontal = false
	m.charset = [4]bool{}
	m.shifted = false
	m.newline = false
	m.sync = false
	m.valid = false
	m.complete = false
}
func (m *model) mode(c ansi.Cmd, p ansi.Params) {
	if c.Final() == 'm' && c.Prefix() == 0 && c.Intermediate() == 0 {
		m.defaultSGR = len(p) == 0 || len(p) == 1 && p[0].Param(0) == 0
	}
	if c.Final() == 'u' {
		m.defaultSGR = false
	}
	if c.Intermediate() == '!' && c.Final() == 'p' {
		m.reset()
		return
	}
	if c.Final() != 'h' && c.Final() != 'l' {
		return
	}
	on := c.Final() == 'h'
	for _, param := range p {
		n := param.Param(0)
		if c.Prefix() != '?' {
			if n == 20 {
				m.newline = on
			}
			if n == 4 {
				m.insert = on
			}
			continue
		}
		switch n {
		case 6:
			m.origin = on
		case 69:
			m.horizontal = on
		case 2026:
			m.sync = on
		case 47, 1047, 1049:
			m.defaultSGR = false
			m.complete = false
			m.valid = false
		}
	}
}
func (m *model) ready() bool {
	return m.scan.State() == parser.GroundState && !m.origin && !m.insert && !m.horizontal && !m.newline && !m.shifted && m.charset == [4]bool{} && !m.link && !m.graphics && !m.sync
}

// A redraw may be synchronized, or explicitly bracketed by rendition
// resets. A write split across PTY frames is forwarded immediately, but
// the emulator and the sequence boundary survive until the next write.
func transaction(p []byte) ([]byte, bool) {
	if b, ok := paintBody(p); ok {
		return b, true
	}
	for _, start := range [][]byte{[]byte("\x1b[m"), []byte("\x1b[0m")} {
		if b, ok := bytes.CutPrefix(p, start); ok {
			for _, end := range [][]byte{[]byte("\x1b[m"), []byte("\x1b[0m")} {
				if body, ok := bytes.CutSuffix(b, end); ok && len(body) > 0 {
					return body, true
				}
			}
		}
	}
	return nil, false
}

// No private modes, queries, OSC, DCS, saved cursors or device-side effects.
// Leave width-dependent or partial text on the reliable path. Adjacent
// paints can still use the updated grid.
func drawBytes(b []byte, complete bool) bool {
	base := false
	for len(b) > 0 {
		if b[0] == 27 {
			base = false
			if len(b) < 3 || b[1] != '[' {
				return false
			}
			i := 2
			for i < len(b) && i < 96 && (b[i] >= '0' && b[i] <= '9' || b[i] == ';' || b[i] == ':') {
				i++
			}
			if i >= len(b) || i == 96 || bytes.IndexByte([]byte("HfABCDEFGd\x60mJKX@PLMST"), b[i]) < 0 {
				return false
			}
			if b[i] != 'm' && (bytes.IndexByte(b[2:i], ':') >= 0 || !complete && bytes.IndexByte([]byte("@PLMST"), b[i]) >= 0) {
				return false
			}
			if b[i] == 'J' && bytes.Contains(b[2:i], []byte("3")) {
				return false
			}
			b = b[i+1:]
			continue
		}
		if b[0] == '\r' || complete && b[0] == '\n' || b[0] == '\b' {
			base = false
			b = b[1:]
			continue
		}
		r, n := utf8.DecodeRune(b)
		if !portable(r) || !base && unicode.IsMark(r) {
			return false
		}
		base = true
		b = b[n:]
	}
	return true
}
func portable(r rune) bool {
	return r >= 32 && r < 127 || r != 0xad && r >= 0xa0 && r <= 0x24f || r >= 0x370 && r <= 0x52f && !unicode.IsMark(r) ||
		r >= 0x2500 && r <= 0x259f || r >= 0x2800 && r <= 0x28ff || r >= 0x4e00 && r <= 0x9fff ||
		r >= 0xac00 && r <= 0xd7a3 || r >= 0x3041 && r <= 0x3096 || r >= 0x30a1 && r <= 0x30fa ||
		r >= 0xff01 && r <= 0xff60 || r >= 0x300 && r <= 0x36f ||
		bytes.ContainsRune([]byte("✻✽✶✳✢✣"), r)
}

func (v *viewport) follow(p []byte) {
	v.paint(p)
	if v.model != nil {
		v.model.settings = nil
	}
}
func (v *viewport) paint(p []byte) (delta []byte, full bool) {
	if len(p) > 1<<20 {
		v.blocked = true
		v.forget()
	}
	if v.blocked || v.Cols < 2 || v.Rows < 1 || v.Cols*v.Rows > 16384 {
		return nil, false
	}
	// Fail open to original bytes if the optional emulator rejects input.
	defer func() {
		if recover() != nil {
			v.blocked = true
			v.forget()
			delta = nil
			full = false
		}
	}()
	if v.model == nil {
		v.model = newModel(v.Cols, v.Rows)
		if v.alt {
			v.model.term.Write(enter)
		}
	}
	m := v.model
	body, ok := transaction(p)
	// A plain paint is safe only when we can restore the pen exactly.
	// Require an explicitly established default, even on a new attachment.
	if !ok && m.defaultSGR {
		body = p
		if inner, sync := bytes.CutPrefix(p, []byte("\x1b[?2026h")); sync {
			body, ok = bytes.CutSuffix(inner, []byte("\x1b[?2026l"))
		} else {
			ok = true
		}
	}
	eligible := ok && len(p) <= maxRedraw && v.alt && m.ready() && m.drawing(body)
	for _, b := range p {
		m.scan.Advance(b)
	}
	if _, err := m.term.Write(p); err != nil {
		v.blocked = true
		v.forget()
		return nil, false
	}
	v.alt = m.term.IsAltScreen()
	if !v.alt || !m.ready() {
		m.valid = false
		return nil, false
	}
	eligible = eligible && m.defaultSGR
	// ED alone preserves the previous cursor, so replaying it after a lost
	// generation is only safe when an absolute home follows immediately.
	full = eligible && (bytes.HasPrefix(body, []byte("\x1b[2J\x1b[H")) || bytes.HasPrefix(body, []byte("\x1b[2J\x1b[1;1H")))
	ready := m.valid && (!full || m.complete)
	m.complete = m.complete || full
	m.valid = m.capture()
	if !eligible || !ready || !m.valid {
		return nil, false
	}
	return m.render(), full
}

func (m *model) capture() bool {
	safe := true
	for i := range m.cells {
		c := m.term.CellAt(i%m.cols, i/m.cols)
		if c == nil {
			safe = false
			continue
		}
		if !linkSafe(c.Link.Params, c.Link.URL) || c.Width < 0 || c.Width > 2 {
			safe = false
		}
		for j, r := range c.Content {
			if !portable(r) || j == 0 && unicode.IsMark(r) {
				safe = false
			}
		}
		if c.Equal(&m.cells[i]) {
			continue
		}
		m.dirty[i] = true
		if m.cells[i].Width == 2 && i+1 < len(m.cells) {
			m.dirty[i+1] = true
		}
		m.cells[i] = *c
		if c.Width == 2 && i+1 < len(m.cells) {
			m.dirty[i+1] = true
		}
		if c.Width == 0 && i%m.cols != 0 {
			m.dirty[i-1] = true
		}

	}
	return safe
}

func (m *model) render() []byte {
	pos := m.term.CursorPosition()
	if pos.X >= m.cols-1 {
		return nil
	}
	var out bytes.Buffer
	out.Write(paintStart)
	for _, a := range m.settings {
		out.WriteString(a.seq)
	}
	var link uv.Link
	var style uv.Style
	last := -2
	for i := 0; i < len(m.cells); i++ {
		c := &m.cells[i]
		if !m.dirty[i] || c.Width == 0 {
			continue
		}
		x := i % m.cols
		if c.Content == "" || x+c.Width >= m.cols {
			return nil
		}
		if link != c.Link {
			if !link.IsZero() {
				out.WriteString("\x1b]8;;\x1b\\")
			}
			if !c.Link.IsZero() {
				fmt.Fprintf(&out, "\x1b]8;%s;%s\x1b\\", c.Link.Params, c.Link.URL)
			}
			link = c.Link
		}
		if last+1 != i || x == 0 {
			fmt.Fprintf(&out, "\x1b[%d;%dH", i/m.cols+1, x+1)
		}
		if !style.Equal(&c.Style) {
			if !style.IsZero() {
				out.WriteString("\x1b[m")
			}
			if !c.Style.IsZero() {
				out.WriteString(c.Style.String())
			}
			style = c.Style
		}
		if c.Equal(&uv.EmptyCell) {
			start := i
			for i+1 < len(m.cells) && (i+1)%m.cols != 0 && m.dirty[i+1] && m.cells[i+1].Equal(&uv.EmptyCell) {
				i++
			}
			fmt.Fprintf(&out, "\x1b[%dX", i-start+1)
			last = -2
		} else {
			out.WriteString(c.Content)
			last = i + c.Width - 1
		}
		if out.Len() > maxStatePacket {
			return nil
		}
	}
	if !link.IsZero() {
		out.WriteString("\x1b]8;;\x1b\\")
	}
	fmt.Fprintf(&out, "\x1b[%d;%dH", pos.Y+1, pos.X+1)
	out.Write(paintEnd)
	return out.Bytes()
}

func paintBody(p []byte) ([]byte, bool) {
	if len(p) > maxRedraw {
		return nil, false
	}
	b, ok := bytes.CutPrefix(p, []byte("\x1b[?2026h"))
	if !ok {
		return nil, false
	}
	b, ok = bytes.CutSuffix(b, []byte("\x1b[?2026l"))
	if !ok {
		return nil, false
	}
	b, ok = bytes.CutPrefix(b, []byte("\x1b[m"))
	if !ok {
		b, ok = bytes.CutPrefix(b, []byte("\x1b[0m"))
	}
	if !ok {
		return nil, false
	}
	b, ok = bytes.CutSuffix(b, []byte("\x1b[m"))
	if !ok {
		b, ok = bytes.CutSuffix(b, []byte("\x1b[0m"))
	}
	return b, ok && len(b) > 0
}

type anchor struct {
	ch    uint32
	epoch uint64
	base  []byte
	count int
}

func (in *inlet) project(a *anchor, id uint64, ch uint32, body []byte) []byte {
	in.Lock()
	defer in.Unlock()
	v := in.views[ch]
	if v == nil || in.closed {
		return nil
	}
	hadModel := v.model != nil && v.model.valid
	complete := hadModel && v.model.complete
	delta, full := v.paint(body)
	if full && !complete {
		hadModel = false
	}
	// Other channels, raw frames, interaction and large changes establish
	// fresh reliable checkpoints. No history crosses a channel boundary.
	if v.model != nil {
		defer func() {
			if a.count == 0 {
				clear(v.model.dirty)
				v.model.settings = nil
			}
		}()
	}
	if !hadModel || a.ch != ch || len(a.base) == 0 || a.count >= 32 || time.Now().Before(v.interactive) ||
		len(v.charges) >= 64 || v.outstanding+v.pending+uint32(len(body)) > 64<<10 {
		a.count = 0
		return nil
	}
	// Mode 1 sends an absolute cell delta. Mode 0 is a full reset paint
	// encoded against the stable reliable baseline, never a prior datagram.
	mode := byte(1)
	payload := delta
	n := len(delta)
	if full && len(v.model.settings) == 0 {
		patch := redraw(a.base, body)
		if len(patch) > 0 && (n == 0 || len(patch) < n) {
			payload = patch
			mode = 0
			n = len(body)
		}
	}
	if n == 0 || n > len(body) || len(payload)+stateHeader+1 > maxStatePacket {
		a.count = 0
		return nil
	}
	p := le.AppendUint64(nil, a.epoch)
	p = le.AppendUint64(p, id)
	p = le.AppendUint32(p, ch)
	p = le.AppendUint32(p, uint32(n))
	p = append(p, mode)
	p = append(p, payload...)
	v.charges = append(v.charges, charge{id, uint32(len(body)), uint32(n), time.Now()})
	v.outstanding += uint32(len(body))
	a.count++
	return p
}
