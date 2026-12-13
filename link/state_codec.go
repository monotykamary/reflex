package main

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"strconv"
)

// Compact only the unreliable transport. The ordered repair record keeps
// its independent full header and is decoded without datagram history.
func packState(p []byte) []byte {
	out := make([]byte, 0, len(p))
	out = binary.AppendUvarint(out, le.Uint64(p))
	out = binary.AppendUvarint(out, le.Uint64(p[8:]))
	out = binary.AppendUvarint(out, uint64(le.Uint32(p[16:])))
	if p[stateHeader] == 1 {
		// Mode 1 drops the invariant synchronized-paint delimiters. Mode 2
		// also factors out the leading and trailing CUPs around any delta
		// body (including styled, ECH, or multi-run edits).
		body, ok := paintBody(p[stateHeader+1:])
		if ok {
			first := cup.FindSubmatch(body)
			if first != nil {
				tail := body[len(first[0]):]
				if pos := bytes.LastIndexByte(tail, 27); pos >= 0 {
					last := cup.FindSubmatch(tail[pos:])
					if last != nil && len(last[0]) == len(tail)-pos {
						out = append(out, 2)
						for _, s := range [][]byte{first[1], first[2], last[1], last[2]} {
							n, _ := strconv.Atoi(string(s))
							out = binary.AppendUvarint(out, uint64(n))
						}
						return append(out, tail[:pos]...)
					}
				}
			}
			return append(append(out, 1), body...)
		}
	}
	out = append(out, 0)
	out = binary.AppendUvarint(out, uint64(le.Uint32(p[20:])))
	return append(out, p[stateHeader+1:]...)
}

func unpackState(p []byte) ([]byte, error) {
	if len(p) > maxStatePacket {
		return nil, invalid
	}
	r := bytes.NewReader(p)
	epoch, e := binary.ReadUvarint(r)
	if e != nil {
		return nil, invalid
	}
	id, e := binary.ReadUvarint(r)
	if e != nil {
		return nil, invalid
	}
	ch, e := binary.ReadUvarint(r)
	if e != nil || ch > 1<<32-1 {
		return nil, invalid
	}
	mode, e := r.ReadByte()
	if e != nil {
		return nil, invalid
	}
	out := le.AppendUint64(nil, epoch)
	out = le.AppendUint64(out, id)
	out = le.AppendUint32(out, uint32(ch))
	switch mode {
	case 0:
		n, err := binary.ReadUvarint(r)
		if err != nil || n > maxRedraw {
			return nil, invalid
		}
		out = le.AppendUint32(out, uint32(n))
		out = append(out, 0)
		out = append(out, p[len(p)-r.Len():]...)
	case 1, 2:
		out = le.AppendUint32(out, 0)
		out = append(out, 1)
		out = append(out, paintStart...)
		if mode == 2 {
			var coord [4]uint64
			for i := range coord {
				v, err := binary.ReadUvarint(r)
				if err != nil || v == 0 || v > 9999 {
					return nil, invalid
				}
				coord[i] = v
			}
			out = fmt.Appendf(out, "\x1b[%d;%dH", coord[0], coord[1])
			out = append(out, p[len(p)-r.Len():]...)
			out = fmt.Appendf(out, "\x1b[%d;%dH", coord[2], coord[3])
		} else {
			out = append(out, p[len(p)-r.Len():]...)
		}
		out = append(out, paintEnd...)
		le.PutUint32(out[20:], uint32(len(out)-stateHeader-1))
	default:
		return nil, invalid
	}
	if len(out) > maxStatePacket {
		return nil, invalid
	}
	return out, nil
}
