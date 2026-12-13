package main

import (
	"bytes"
	"fmt"
	"regexp"
	"strconv"
	"time"
	"unicode/utf8"

	vt "github.com/charmbracelet/x/vt"
)

// A writable PTY has exactly one query responder: the real client. Admit
// only complete side-effect-free drawing transactions to the shadow VT.
// Keep the original SGR for each glyph (palette indexes and RGB must not
// be converted) and track erased cells separately from literal spaces.
const continuation = "\x01"

type model struct {
	term     *vt.Emulator
	cells    []string
	scratch  []string
	dirty    []bool
	cols     int
	valid    bool
	complete bool
}

func (v *viewport) forget() {
	if v.model != nil {
		v.model.term.Close()
		v.model = nil
	}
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

func (v *viewport) paint(p []byte) ([]byte, bool) {
	body, ok := paintBody(p)
	if v.blocked || !v.alt || !ok || v.Cols*v.Rows > 16384 {
		v.forget()
		v.follow(p)
		return nil, false
	}

	full := bytes.HasPrefix(body, []byte("\x1b[2J"))
	if v.model == nil {
		t := vt.NewEmulator(v.Cols, v.Rows)
		t.SetScrollbackSize(0)
		v.model = &model{term: t, cols: v.Cols, cells: make([]string, v.Cols*v.Rows), dirty: make([]bool, v.Cols*v.Rows), scratch: make([]string, v.Cols*v.Rows)}
		// The first partial frame is reliable. Untouched cells remain
		// unknown until explicitly painted or erased.
		if !full {
			for i := range v.model.cells {
				v.model.cells[i] = "\x00"
			}
		}
	}
	m := v.model
	delta, ok := m.advance(body, full)
	if !ok {
		v.forget()
		v.follow(p)
		return nil, false
	}
	return delta, full
}

func (m *model) advance(body []byte, full bool) ([]byte, bool) {
	// No query, device control, scrolling or margin writes can enter the VT.
	style := ""
	x, y := -1, -1
	next := m.scratch
	if !full {
		copy(next, m.cells)
	} else {
		clear(next)
	}
	text := body
	if full {
		text = text[4:]
	}
	for len(text) > 0 {
		if text[0] == 27 {
			if !bytes.HasPrefix(text, []byte("\x1b[")) {
				return nil, false
			}
			i := 2
			for i < len(text) && i < 40 && (text[i] >= '0' && text[i] <= '9' || text[i] == ';') {
				i++
			}
			if i >= len(text) || i >= 40 {
				return nil, false
			}
			arg := string(text[2:i])
			switch text[i] {
			case 'H', 'f':
				row, col, found := bytes.Cut(text[2:i], []byte(";"))
				if len(row) > 4 || len(col) > 4 {
					return nil, false
				}
				r, _ := strconv.Atoi(string(row))
				c, _ := strconv.Atoi(string(col))
				if found && bytes.IndexByte(col, ';') >= 0 {
					return nil, false
				}
				x, y = max(c, 1)-1, max(r, 1)-1
				if x >= m.cols || y >= m.term.Height() {
					return nil, false
				}
			case 'A', 'B', 'C', 'D', 'G', 'd':
				if x < 0 || len(arg) > 4 || bytes.IndexByte(text[2:i], ';') >= 0 {
					return nil, false
				}
				step, _ := strconv.Atoi(arg)
				step = max(1, step)
				switch text[i] {
				case 'A':
					y -= step
				case 'B':
					y += step
				case 'C':
					x += step
				case 'D':
					x -= step
				case 'G':
					x = step - 1
				case 'd':
					y = step - 1
				}
				if x < 0 || y < 0 || x >= m.cols || y >= m.term.Height() {
					return nil, false
				}
			case 'm':
				if arg == "" || arg == "0" {
					style = ""
				} else {
					style += string(text[:i+1])
					if len(style) > 64 {
						return nil, false
					}
				}
			case 'K':
				if y < 0 || style != "" || arg != "" && arg != "0" && arg != "2" {
					return nil, false
				}
				lo := x
				if arg == "2" {
					lo = 0
				}
				if next[y*m.cols+lo] == continuation {
					return nil, false
				}
				clear(next[y*m.cols+lo : (y+1)*m.cols])
			default:
				return nil, false
			}
			text = text[i+1:]
			continue
		}
		if x < 0 || x >= m.cols-1 {
			return nil, false
		}
		r, n := utf8.DecodeRune(text)
		width := 1
		if (r >= 0x4e00 && r <= 0x9fff) || (r >= 0xac00 && r <= 0xd7a3) || (r >= 0x3041 && r <= 0x3096) || (r >= 0x30a1 && r <= 0x30fa) {
			width = 2
		} else if !((r >= 32 && r <= 126) || bytes.ContainsRune([]byte("✻✽✶✳✢✣⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"), r)) {
			return nil, false
		}
		slot := y*m.cols + x
		// Never cut an existing wide cell or overwrite the wrap margin.
		if x+width >= m.cols || next[slot] == continuation || next[slot+width] == continuation {
			return nil, false
		}
		if width == 2 {
			next[slot+1] = continuation
		}
		old := m.cells[slot]
		if len(old) == len(style)+n && old[:len(style)] == style && old[len(style):] == string(text[:n]) {
			next[slot] = old
		} else {
			next[slot] = style + string(text[:n])
		}
		x += width
		text = text[n:]
	}
	if x < 0 {
		return nil, false
	}
	if _, err := m.term.Write(append([]byte("\x1b[m"), body...)); err != nil {
		return nil, false
	}
	pos := m.term.CursorPosition()
	if pos.X != x || pos.Y != y {
		return nil, false
	}
	// Accumulate the union since the reliable baseline, including cells that
	// changed back. Each packet repairs every possible preceding generation.
	for i, glyph := range next {
		if glyph == m.cells[i] {
			continue
		}
		cell := m.term.CellAt(i%m.cols, i/m.cols)
		if glyph == continuation {
			m.dirty[i] = true
			continue
		}
		width := 1
		if (i+1)%m.cols != 0 && next[i+1] == continuation {
			width = 2
			m.dirty[i+1] = true
		}
		if (cell == nil || cell.Width != width) && glyph != "" {
			return nil, false
		}
		if glyph != "" {
			r, _ := utf8.DecodeLastRuneInString(glyph)
			if cell.Content != string(r) {
				return nil, false
			}
		} else if cell != nil && cell.Content != "" && cell.Content != " " {
			return nil, false
		}
		m.dirty[i] = true
	}
	wasValid := m.valid && (!full || m.complete)
	m.complete = m.complete || full
	m.valid = true
	m.cells, m.scratch = next, m.cells
	if !wasValid {
		return nil, true
	}
	var out bytes.Buffer
	out.Write(paintStart)
	last := -2
	current := ""
	for i, dirty := range m.dirty {
		if !dirty || next[i] == continuation {
			continue
		}
		if i != last+1 || i%m.cols == 0 {
			fmt.Fprintf(&out, "\x1b[%d;%dH", i/m.cols+1, i%m.cols+1)
		}
		glyph := next[i]
		if glyph == "" {
			out.WriteString("\x1b[m\x1b[X")
			current = ""
			last = -2
		} else {
			_, n := utf8.DecodeLastRuneInString(glyph)
			attr := glyph[:len(glyph)-n]
			if current != attr {
				out.WriteString("\x1b[m" + attr)
				current = attr
			}
			out.WriteString(glyph[len(attr):])
			last = i
			if (i+1)%m.cols != 0 && next[i+1] == continuation {
				last++
			}
		}
		if out.Len() > maxStatePacket {
			return nil, true
		}
	}
	fmt.Fprintf(&out, "\x1b[%d;%dH", pos.Y+1, pos.X+1)
	out.Write(paintEnd)
	return out.Bytes(), true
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
	hadModel := v.model != nil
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
	if full {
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
	v.charges = append(v.charges, charge{id, uint32(len(body)), uint32(n)})
	v.outstanding += uint32(len(body))
	a.count++
	return p
}

// Pass through startup and query traffic in order. Track only controls
// that do not alter the coordinate system or glyph interpretation. Never
// search arbitrary control strings for an alternate-buffer escape.
var harmlessCSI = regexp.MustCompile("^\x1b\\[(?:\\?(?:1|9|12|25|66|1000|1001|1002|1003|1004|1005|1006|1015|1016|1049|2004|2026|2031|2048|9001)[hl]|\\?(?:47|1047)l|!p|=0;1u|3g|[0-9;]*[mHJKGfABCDdX]|[56]n|[>?]?c)")
var titleOSC = regexp.MustCompile("^\x1b\\](?:0|1|2|7|133);[^\x00-\x1f]*(?:\x07|\x1b\\\\)")

func (v *viewport) follow(p []byte) {
	for !v.blocked && len(p) > 0 {
		switch {
		case bytes.HasPrefix(p, []byte("\x1b]")):
			osc := titleOSC.Find(p)
			if osc == nil || !utf8.Valid(osc) {
				v.blocked = true
				return
			}
			p = p[len(osc):]
		case bytes.HasPrefix(p, []byte("\x1bH")):
			p = p[2:] // hc restores tab stops during attach
		case p[0] == 27:
			c := harmlessCSI.Find(p)
			if c == nil {
				v.blocked = true
				return
			}
			if bytes.Equal(c, enter) {
				v.alt = true
			}
			if bytes.Equal(c, leave) || bytes.Equal(c, []byte("\x1b[?47l")) || bytes.Equal(c, []byte("\x1b[?1047l")) {
				v.alt = false
			}
			p = p[len(c):]
		case p[0] < 128:
			if p[0] < 32 && !bytes.ContainsRune([]byte("\r\n\t\a\b\x18"), rune(p[0])) {
				v.blocked = true
				return
			}
			p = p[1:]
		default:
			r, n := utf8.DecodeRune(p)
			if r == utf8.RuneError || r < 160 {
				v.blocked = true
				return
			}
			p = p[n:]
		}
	}
}
