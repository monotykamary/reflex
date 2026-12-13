package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// V2 may replace a complete,
// self-contained alternate-screen paint already followed by another paint
// to exactly the same cells. Anything ambiguous remains an ordered byte stream.
type viewport struct {
	pace         deliveryPace
	Cols, Rows   int
	Terminal     string
	facts        bool
	address      string
	Observe      bool
	alt, blocked bool
	interactive  time.Time
	pending      uint32
	model        *model
	outstanding  uint32
	charges      []charge
	ack          uint64
}

var enter = []byte("\x1b[?1049h")
var leave = []byte("\x1b[?1049l")
var paintStart = []byte("\x1b[?2026h\x1b[m")
var paintEnd = []byte("\x1b[m\x1b[?2026l")
var cup = regexp.MustCompile("^\\x1b\\[([1-9][0-9]{0,3});([1-9][0-9]{0,3})H")

// Unrecognized state (including a fragmented escape, a graphics payload,
// custom margins or a mode change) disables supersession until reattach.
func (v *viewport) observe(p []byte) {
	if v.blocked {
		return
	}
	for len(p) > 0 {
		switch {
		case bytes.HasPrefix(p, enter):
			v.alt = true
			p = p[len(enter):]
		case bytes.HasPrefix(p, leave):
			v.alt = false
			p = p[len(leave):]
		case bytes.HasPrefix(p, []byte("\x1b[?25h")), bytes.HasPrefix(p, []byte("\x1b[?25l")):
			p = p[6:]
		case bytes.HasPrefix(p, []byte("\x1b[?2026h")), bytes.HasPrefix(p, []byte("\x1b[?2026l")):
			p = p[8:]
		case bytes.HasPrefix(p, []byte("\x1b[")):
			p = p[2:]
			for len(p) > 0 && (p[0] >= '0' && p[0] <= '9' || p[0] == ';') {
				p = p[1:]
			}
			if len(p) == 0 || bytes.IndexByte([]byte("mHJK"), p[0]) < 0 {
				v.blocked = true
				return
			}
			p = p[1:]
		case p[0] >= 128:
			c, n := utf8.DecodeRune(p)
			if c == utf8.RuneError || c < 160 {
				v.blocked = true
				return
			}
			p = p[n:]
		case p[0] >= 32 && p[0] <= 126 || p[0] == '\r' || p[0] == '\n':
			p = p[1:]
		default:
			v.blocked = true
			return
		}
	}
}

// CUP followed by fixed-width printable ASCII, with explicit initial
// and final rendition resets. Never allow a write into the wrap margin.
func (v *viewport) envelope(p []byte) []byte {
	if v.blocked || !v.alt || !bytes.HasPrefix(p, paintStart) || !bytes.HasSuffix(p, paintEnd) || len(p) <= len(paintStart)+len(paintEnd) {
		return nil
	}
	p = p[len(paintStart) : len(p)-len(paintEnd)]
	// An external viewer can resize the PTY without an inbound resize.
	// Require a complete clear or individually addressed single-cell writes.
	clear := bytes.HasPrefix(p, []byte("\x1b[2J"))
	key := []byte{0}
	if clear {
		p = p[4:]
		key[0] = 1
	}
	if len(p) == 0 {
		return nil
	}
	for len(p) > 0 {
		parts := cup.FindSubmatch(p)
		if parts == nil {
			return nil
		}
		row, _ := strconv.Atoi(string(parts[1]))
		col, _ := strconv.Atoi(string(parts[2]))
		p = p[len(parts[0]):]
		n := 0
		for len(p) > 0 && p[0] != 27 {
			c, w := utf8.DecodeRune(p)
			if !(c >= 32 && c <= 126) && !strings.ContainsRune("✻✽✶✳✢✣⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏", c) {
				return nil
			}
			p = p[w:]
			n++
		}
		if (!clear && n > 1) || row > v.Rows || col+n > v.Cols {
			return nil
		}
		key = le.AppendUint16(key, uint16(row))
		key = le.AppendUint16(key, uint16(col))
		key = le.AppendUint16(key, uint16(n))
	}
	return key
}

type inlet struct {
	sync.Mutex

	writeMu       sync.Mutex
	refund        chan struct{}
	fail          func()
	child         io.Writer
	requests      map[string]viewport
	views         map[uint32]*viewport
	subscriptions map[uint32]string
	closed        bool
}

func newInlet(child io.Writer) *inlet {
	return &inlet{refund: make(chan struct{}, 1), child: child, requests: map[string]viewport{}, views: map[uint32]*viewport{}, subscriptions: map[uint32]string{}}
}

// Parse the upstream hello and preserve whole-frame writes. A synthesized
// credit can never be inserted in a partial key, RPC or resize.
func (in *inlet) pump(src io.Reader) error {
	defer func() { in.Lock(); in.closed = true; in.Unlock() }()
	r := bufio.NewReaderSize(src, 65536)
	line, err := r.ReadSlice('\n')
	if _, e := in.child.Write(line); e != nil {
		return e
	}
	var h struct{ Params struct{ Framed bool } }
	if err != nil || json.Unmarshal(line, &h) != nil || !h.Params.Framed {
		_, err = io.Copy(in.child, r)
		return err
	}
	done := make(chan struct{})
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		for {
			select {
			case <-done:
				return
			case <-in.refund:
				if in.refundCredits() != nil {
					in.Lock()
					in.closed = true
					in.Unlock()
					if in.fail != nil {
						in.fail()
					}
					return
				}
			}
		}
	}()
	defer func() {
		in.Lock()
		in.closed = true
		in.Unlock()
		close(done)
		// Closing stdin also interrupts a refunder blocked on a full child pipe.
		if c, ok := in.child.(io.Closer); ok {
			c.Close()
		}
		<-stopped
	}()
	for {
		var head [9]byte
		if _, err = io.ReadFull(r, head[:]); err != nil {
			if err == io.EOF {
				return nil
			}
			return err
		}
		n := le.Uint32(head[5:])
		if n > maxFrame {
			return invalid
		}
		data := make([]byte, 9+int(n))
		copy(data, head[:])
		if _, err = io.ReadFull(r, data[9:]); err != nil {
			return err
		}
		in.writeMu.Lock()
		in.Lock()
		ch := le.Uint32(head[:])
		if ch == 0 && head[4] == 0 && n <= 65536 {
			var req struct {
				ID     json.RawMessage
				Method string
				Params viewport
			}
			if json.Unmarshal(data[9:], &req) == nil && len(req.ID) > 0 {
				delete(in.requests, string(req.ID))
				if req.Method == "events.subscribe" && len(in.requests) < 64 {
					req.Params.facts = true
					in.requests[string(req.ID)] = req.Params
				}
				if req.Method == "terminal.attach" && len(in.requests) < 64 && req.Params.Cols > 0 && req.Params.Cols < 10000 && req.Params.Rows > 0 && req.Params.Rows < 10000 {
					in.requests[string(req.ID)] = req.Params
				}
			}
		} else if v := in.views[ch]; v != nil {
			switch head[4] {
			case 0, 4:
				v.pace = deliveryPace{}
				v.interactive = time.Now().Add(300 * time.Millisecond)
			case 2:
				v.forget()
				delete(in.views, ch)
			case 3, 5:
				v.blocked = true
				v.forget()
			}
		}
		in.Unlock()
		_, err = in.child.Write(data)
		in.writeMu.Unlock()
		if err != nil {
			return err
		}
	}
}
func (in *inlet) bind(id json.RawMessage, ch uint32, terminal bool) {
	in.Lock()
	defer in.Unlock()
	if old := in.views[ch]; old != nil {
		old.forget()
	}
	delete(in.views, ch)
	delete(in.subscriptions, ch)
	v, ok := in.requests[string(id)]
	delete(in.requests, string(id))
	if ok && v.facts && ch != 0 && len(in.subscriptions) < 64 {
		in.subscriptions[ch] = v.Terminal
		return
	}
	if ok && !v.Observe && terminal && len(in.views) < 64 {
		in.views[ch] = &v
	}
}
func (in *inlet) replace(ch uint32, p []byte, r *bufio.Reader) (bool, error) {
	in.Lock()
	v := in.views[ch]
	if v == nil || in.closed {
		in.Unlock()
		return false, nil
	}
	key := v.envelope(p)
	if len(key) == 0 {
		v.observe(p)
		in.Unlock()
		return false, nil
	}
	// Peek only bytes already buffered. Never delay a frame for a future one.
	if r.Buffered() < 9 || time.Now().Before(v.interactive) {
		in.Unlock()
		return false, nil
	}
	next, _ := r.Peek(r.Buffered())
	n := le.Uint32(next[5:])
	if le.Uint32(next) != ch || next[4] != 0 || n > uint32(len(next)-9) || !bytes.Equal(key, v.envelope(next[9:9+n])) {
		in.Unlock()
		return false, nil
	}
	if v.pending+uint32(len(p)) > 256<<10 {
		in.Unlock()
		return false, nil
	}
	v.pending += uint32(len(p))
	select {
	case in.refund <- struct{}{}:
	default:
	}
	in.Unlock()
	return true, nil
}

// Refund obsolete paints without waiting on a viewer credit threshold.
// The output reader must never block writing to the opposite pipe.
func (in *inlet) refundCredits() error {
	in.writeMu.Lock()
	defer in.writeMu.Unlock()
	in.Lock()
	var data []byte
	for ch, v := range in.views {
		if v.pending == 0 {
			continue
		}
		data = le.AppendUint32(data, ch)
		data = append(data, 1)
		data = le.AppendUint32(data, 4)
		data = le.AppendUint32(data, v.pending)
		v.pending = 0
	}
	in.Unlock()
	if len(data) == 0 {
		return nil
	}
	_, err := in.child.Write(data)
	return err
}

// Another client can resize the same PTY. Never compare against the old
// geometry after a conflicting attach or a size notification. A split fact
// cannot be classified safely, so conservatively stop projection.
func (in *inlet) dimensions(ch uint32, terminal map[string]any) {
	in.Lock()
	defer in.Unlock()
	address, _ := terminal["address"].(string)
	cols, _ := terminal["cols"].(float64)
	rows, _ := terminal["rows"].(float64)
	if v := in.views[ch]; v != nil {
		v.address = address
	}
	if address != "" && cols > 0 && rows > 0 {
		in.checkSize(address, int(cols), int(rows))
	}
}

func (in *inlet) checkSize(addr string, cols, rows int) {
	for _, v := range in.views {
		if (addr == "" || v.Terminal == addr || v.address == addr) && (cols != v.Cols || rows != v.Rows) {
			v.forget()
			v.blocked = true
		}
	}
}
func (in *inlet) facts(ch uint32, body []byte) {
	in.Lock()
	defer in.Unlock()
	address, ok := in.subscriptions[ch]
	if !ok {
		return
	}
	if len(body) > 65536 || !bytes.HasSuffix(body, []byte("\n")) {
		in.checkSize(address, 0, 0)
		return
	}
	if !bytes.Contains(body, []byte("size")) {
		return
	}
	for line := range bytes.Lines(body) {
		var event struct {
			Params struct {
				Type string
				Data struct{ Cols, Rows int }
			}
		}
		if json.Unmarshal(line, &event) != nil {
			in.checkSize(address, 0, 0)
			return
		}
		if event.Params.Type == "size" {
			in.checkSize(address, event.Params.Data.Cols, event.Params.Data.Rows)
		}
	}
}
