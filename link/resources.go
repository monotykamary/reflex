package main

import (
	"bytes"
	"encoding/binary"
	"hash/crc32"
	"io"
	"slices"
)

// Bounded per-channel cache for complete terminal graphics payloads (Kitty
// APC, Sixel DCS, iTerm2 OSC 1337 File/FilePart). Only payload bytes are
// cached; surrounding cursor moves, control/placement parameters and
// terminators remain literal so every byte is preserved verbatim.
const (
	resourceVersion    = 1
	minResourcePayload = 64
	maxResourceEntries = 64
	maxResourceBytes   = 256 << 10

	resourceOpLit   = 0
	resourceOpRef   = 1
	resourceOpStore = 2
)

type resourceEntry struct {
	id   uint64
	crc  uint32
	data []byte
}

type resourceSpan struct {
	start, end int
}

// A zero-value resourceCache is ready for use and allocates nothing until a
// complete recognized graphics payload is observed.
type resourceCache struct {
	entries []resourceEntry // LRU at index 0, MRU at len-1
	bytes   int
	next    uint64
}

func (c *resourceCache) find(data []byte) int {
	if len(c.entries) == 0 {
		return -1
	}
	n := len(data)
	var sum uint32
	var hashed bool
	for i := len(c.entries) - 1; i >= 0; i-- {
		if len(c.entries[i].data) != n {
			continue
		}
		if !hashed {
			sum = crc32.ChecksumIEEE(data)
			hashed = true
		}
		if c.entries[i].crc == sum && bytes.Equal(c.entries[i].data, data) {
			return i
		}
	}
	return -1
}

func (c *resourceCache) findID(id uint64) int {
	for i := len(c.entries) - 1; i >= 0; i-- {
		if c.entries[i].id == id {
			return i
		}
	}
	return -1
}

func (c *resourceCache) touch(idx int) {
	last := len(c.entries) - 1
	if idx == last {
		return
	}
	e := c.entries[idx]
	copy(c.entries[idx:], c.entries[idx+1:])
	c.entries[last] = e
}

func (c *resourceCache) store(data []byte) uint64 {
	n := len(data)
	if n < minResourcePayload || n > maxResourceBytes {
		return 0
	}
	for len(c.entries) >= maxResourceEntries || c.bytes+n > maxResourceBytes {
		c.bytes -= len(c.entries[0].data)
		copy(c.entries, c.entries[1:])
		c.entries[len(c.entries)-1] = resourceEntry{}
		c.entries = c.entries[:len(c.entries)-1]
	}
	c.next++
	id := c.next
	owned := bytes.Clone(data)
	c.entries = append(c.entries, resourceEntry{
		id:   id,
		crc:  crc32.ChecksumIEEE(owned),
		data: owned,
	})
	c.bytes += n
	return id
}

func appendResourceOp(dst []byte, op byte, val uint64) []byte {
	return binary.AppendUvarint(dst, (val<<2)|uint64(op))
}

// encode scans body for complete recognized resource payloads, updates the
// cache deterministically, and returns a shorter reference payload on hit or
// nil if unrecognized, first occurrence, or not smaller than body.
// The receiver calls encode on every non-reference terminal frame to mirror
// the cache state identically.
func (c *resourceCache) encode(body []byte) []byte {
	if len(body) > maxFrame {
		return nil
	}
	return c.encodeSpans(body, scanResources(body))
}

func (c *resourceCache) encodeSpans(body []byte, spans []resourceSpan) []byte {
	if len(spans) == 0 {
		return nil
	}
	var idsBuf [4]uint64
	ids := idsBuf[:0]
	hits := 0
	for _, s := range spans {
		chunk := body[s.start:s.end]
		if idx := c.find(chunk); idx >= 0 {
			id := c.entries[idx].id
			c.touch(idx)
			ids = append(ids, id)
			hits++
		} else {
			c.store(chunk)
			ids = append(ids, 0)
		}
	}
	if hits == 0 {
		return nil
	}
	out := make([]byte, 5, min(len(body), 256))
	out[0] = resourceVersion
	le.PutUint32(out[1:], crc32.ChecksumIEEE(body))
	pos := 0
	for i, s := range spans {
		if s.start > pos {
			out = appendResourceOp(out, resourceOpLit, uint64(s.start-pos))
			out = append(out, body[pos:s.start]...)
		}
		if ids[i] != 0 {
			out = appendResourceOp(out, resourceOpRef, ids[i])
		} else {
			out = appendResourceOp(out, resourceOpStore, uint64(s.end-s.start))
			out = append(out, body[s.start:s.end]...)
		}
		pos = s.end
		if len(out) >= len(body) {
			return nil
		}
	}
	if pos < len(body) {
		out = appendResourceOp(out, resourceOpLit, uint64(len(body)-pos))
		out = append(out, body[pos:]...)
	}
	if len(out) >= len(body) {
		return nil
	}
	return out
}

// decode resolves a reference payload produced by encode back to the exact
// original terminal frame, mirroring all LRU touches and inline stores.
// On error the cache is left unchanged.
func (c *resourceCache) decode(payload []byte, originalLength int) ([]byte, error) {
	if originalLength <= 0 || originalLength > maxFrame || len(payload) < 6 || payload[0] != resourceVersion {
		return nil, invalid
	}
	saved := resourceCache{
		entries: slices.Clone(c.entries),
		bytes:   c.bytes,
		next:    c.next,
	}
	fail := func() ([]byte, error) {
		*c = saved
		return nil, invalid
	}
	checksum := le.Uint32(payload[1:])
	r := bytes.NewReader(payload[5:])
	out := make([]byte, 0, min(originalLength, 64<<10))
	refs := 0
	for r.Len() > 0 {
		tag, err := binary.ReadUvarint(r)
		if err != nil {
			return fail()
		}
		op := tag & 3
		val := tag >> 2
		switch op {
		case resourceOpLit:
			if val == 0 || val > uint64(r.Len()) || val > uint64(originalLength-len(out)) {
				return fail()
			}
			n := int(val)
			off := len(payload) - r.Len()
			out = append(out, payload[off:off+n]...)
			r.Seek(int64(n), io.SeekCurrent)
		case resourceOpRef:
			if val == 0 {
				return fail()
			}
			idx := c.findID(val)
			if idx < 0 {
				return fail()
			}
			data := c.entries[idx].data
			if len(data) > originalLength-len(out) {
				return fail()
			}
			c.touch(idx)
			out = append(out, data...)
			refs++
		case resourceOpStore:
			if val < minResourcePayload || val > maxResourceBytes || val > uint64(r.Len()) || val > uint64(originalLength-len(out)) {
				return fail()
			}
			n := int(val)
			off := len(payload) - r.Len()
			chunk := payload[off : off+n]
			if c.find(chunk) >= 0 {
				return fail()
			}
			c.store(chunk)
			out = append(out, chunk...)
			r.Seek(int64(n), io.SeekCurrent)
		default:
			return fail()
		}
	}
	if refs == 0 || len(out) != originalLength || crc32.ChecksumIEEE(out) != checksum {
		return fail()
	}
	return out, nil
}

func scanResources(body []byte) []resourceSpan {
	if len(body) < minResourcePayload+5 || bytes.IndexByte(body, 0x1b) < 0 {
		return nil
	}
	var spans []resourceSpan
	for i := 0; i < len(body); {
		off := bytes.IndexByte(body[i:], 0x1b)
		if off < 0 {
			break
		}
		i += off
		if i+2 >= len(body) {
			break
		}
		var start, end, next int
		switch body[i+1] {
		case '_':
			start, end, next = scanKitty(body, i)
		case 'P':
			start, end, next = scanSixel(body, i)
		case ']':
			start, end, next = scanITerm(body, i)
		default:
			i++
			continue
		}
		if end > start {
			spans = append(spans, resourceSpan{start, end})
		}
		if next <= i {
			i++
		} else {
			i = next
		}
	}
	return spans
}

// Kitty graphics APC: ESC _ G [k=v[,k=v]...] ; <base64> ESC \
// Caches only direct data payloads (t absent or t=d; a absent or t/T/f).
func scanKitty(body []byte, i int) (start, end, next int) {
	if i+3 >= len(body) || body[i+2] != 'G' {
		return 0, 0, i + 2
	}
	j := i + 3
	cacheable := true
	if body[j] != ';' {
		for {
			ks := j
			for j < len(body) && isAlphaNum(body[j]) {
				j++
			}
			if j == ks || j >= len(body) || body[j] != '=' {
				return 0, 0, j
			}
			key := body[ks:j]
			j++
			vs := j
			for j < len(body) && isKittyVal(body[j]) {
				j++
			}
			if j == vs || j >= len(body) {
				return 0, 0, j
			}
			val := body[vs:j]
			if len(key) == 1 {
				switch key[0] {
				case 't':
					if len(val) != 1 || val[0] != 'd' {
						cacheable = false
					}
				case 'a':
					if len(val) != 1 || (val[0] != 't' && val[0] != 'T' && val[0] != 'f') {
						cacheable = false
					}
				}
			}
			if body[j] == ',' {
				j++
				continue
			}
			if body[j] == ';' {
				break
			}
			if body[j] == 0x1b && j+1 < len(body) && body[j+1] == '\\' {
				return 0, 0, j + 2
			}
			return 0, 0, j
		}
	}
	pStart := j + 1
	j = pStart
	for j < len(body) && isBase64(body[j]) {
		j++
	}
	if j+1 >= len(body) || body[j] != 0x1b || body[j+1] != '\\' {
		return 0, 0, j
	}
	if !cacheable || j-pStart < minResourcePayload || j-pStart > maxResourceBytes {
		return 0, 0, j + 2
	}
	return pStart, j, j + 2
}

// Sixel DCS: ESC P [0-9;]* q <sixel-data> ESC \
func scanSixel(body []byte, i int) (start, end, next int) {
	j := i + 2
	for j < len(body) && ((body[j] >= '0' && body[j] <= '9') || body[j] == ';') {
		j++
	}
	if j >= len(body) || body[j] != 'q' {
		return 0, 0, j
	}
	pStart := j + 1
	j = pStart
	for j < len(body) && isSixelByte(body[j]) {
		j++
	}
	if j+1 >= len(body) || body[j] != 0x1b || body[j+1] != '\\' {
		return 0, 0, j
	}
	if j-pStart < minResourcePayload || j-pStart > maxResourceBytes {
		return 0, 0, j + 2
	}
	return pStart, j, j + 2
}

// iTerm2 inline image OSC 1337:
//
//	ESC ] 1337 ; File=<args>:<base64> (BEL | ESC \)
//	ESC ] 1337 ; FilePart=<base64> (BEL | ESC \)
func scanITerm(body []byte, i int) (start, end, next int) {
	const prefix = "\x1b]1337;"
	if !bytes.HasPrefix(body[i:], []byte(prefix)) {
		return 0, 0, i + 2
	}
	j := i + len(prefix)
	var pStart int
	switch {
	case bytes.HasPrefix(body[j:], []byte("File=")):
		j += 5
		for j < len(body) && body[j] != ':' && body[j] >= 0x20 && body[j] <= 0x7e {
			j++
		}
		if j >= len(body) || body[j] != ':' {
			return 0, 0, j
		}
		pStart = j + 1
	case bytes.HasPrefix(body[j:], []byte("FilePart=")):
		pStart = j + 9
	default:
		return 0, 0, j
	}
	j = pStart
	for j < len(body) && isBase64(body[j]) {
		j++
	}
	var termEnd int
	switch {
	case j < len(body) && body[j] == 0x07:
		termEnd = j + 1
	case j+1 < len(body) && body[j] == 0x1b && body[j+1] == '\\':
		termEnd = j + 2
	default:
		return 0, 0, j
	}
	if j-pStart < minResourcePayload || j-pStart > maxResourceBytes {
		return 0, 0, termEnd
	}
	return pStart, j, termEnd
}

func isAlphaNum(b byte) bool {
	return b >= 'a' && b <= 'z' || b >= 'A' && b <= 'Z' || b >= '0' && b <= '9'
}

func isKittyVal(b byte) bool {
	return isAlphaNum(b) || b == '-' || b == '_' || b == '.' || b == '+'
}

func isBase64(b byte) bool {
	return isAlphaNum(b) || b == '+' || b == '/' || b == '='
}

func isSixelByte(b byte) bool {
	return b >= '?' && b <= '~' || b >= '0' && b <= '9' ||
		b == '!' || b == '"' || b == '#' || b == '$' || b == '-' || b == ';' ||
		b == '\r' || b == '\n'
}
