package main

import (
	"bytes"
	"compress/flate"
	"encoding/binary"
	"io"
	"sync"
)

// v6 preserves the three varints and sets the top bit of the paint
// mode only when an independent DEFLATE body earns its CPU cost.
func modeIndex(p []byte) int {
	off := 0
	for range 3 {
		_, n := binary.Uvarint(p[off:])
		if n <= 0 {
			return -1
		}
		off += n
	}
	if off >= len(p) {
		return -1
	}
	return off
}

var paintEncoders = sync.Pool{New: func() any {
	w, _ := flate.NewWriter(io.Discard, 2)
	return w
}}

func compressPaint(p []byte) []byte {
	if len(p) < 128 {
		return p
	}
	i := modeIndex(p)
	if i < 0 || p[i] > 2 {
		return p
	}
	var b bytes.Buffer
	w := paintEncoders.Get().(*flate.Writer)
	w.Reset(&b)
	w.Write(p[i+1:])
	w.Close()
	w.Reset(io.Discard)
	paintEncoders.Put(w)
	if b.Len()+16 >= len(p)-i-1 {
		return p
	}
	out := bytes.Clone(p[:i+1])
	out[i] |= 128
	return append(out, b.Bytes()...)
}

var paintDecoders = sync.Pool{New: func() any {
	return flate.NewReader(bytes.NewReader(nil))
}}

func expandPaint(p []byte) ([]byte, error) {
	if len(p) > maxStatePacket {
		return nil, invalid
	}
	i := modeIndex(p)
	if i < 0 {
		return nil, invalid
	}
	if p[i] < 128 {
		return p, nil
	}
	if p[i] > 130 {
		return nil, invalid
	}
	b := bytes.NewReader(p[i+1:])
	r := paintDecoders.Get().(io.ReadCloser)
	defer paintDecoders.Put(r)
	if err := r.(flate.Resetter).Reset(b, nil); err != nil {
		return nil, invalid
	}
	// Require a clean DEFLATE EOF. ReadFull would also report UnexpectedEOF
	// on valid short bodies, masking truncated streams that produced output.
	body, err := io.ReadAll(io.LimitReader(r, int64(maxStatePacket-i)))
	r.Close()
	trailing := b.Len()
	b.Reset(nil)
	if err != nil || trailing != 0 || len(body) == 0 || len(body) >= maxStatePacket-i {
		return nil, invalid
	}
	out := bytes.Clone(p[:i+1])
	out[i] &= 127
	return append(out, body...), nil
}

// Each run denotes every applied generation. A loss, skip or channel
// change starts a new run, so refunds still subtract each rendered size.
func packReceipts(batch [][12]byte, compact bool) []byte {
	out := make([]byte, 0, 2*len(batch))
	for len(batch) > 0 {
		ch, id := le.Uint32(batch[0][:]), le.Uint64(batch[0][4:])
		n := 1
		tag := uint64(ch)
		if compact {
			for n < len(batch) && n < 8 && le.Uint32(batch[n][:]) == ch && le.Uint64(batch[n][4:]) == id+uint64(n) {
				n++
			}
			tag = tag<<3 | uint64(n-1)
		}
		out = binary.AppendUvarint(out, tag)
		out = binary.AppendUvarint(out, id)
		batch = batch[n:]
	}
	return out
}
