package main

import (
	"bytes"
	"encoding/binary"
	"hash/crc32"
)

// v2 retains at most one redraw per terminal. Deltas copy and replace
// byte spans; the reconstructed hc frame (including byte credit) is exact.
// No need to guess whether a fragment starts in a CSI or a grapheme.
const (
	redrawBase uint32 = 1 << 30
	redrawDiff uint32 = 1 << 31
	redrawMask        = redrawBase | redrawDiff
	maxRedraw         = 64 << 10
)

type history map[uint32][]byte

func redraw(prev, current []byte) []byte {
	if len(prev) == 0 || len(current) > maxRedraw {
		return nil
	}
	// An initial CRC detects a stale generation even if lengths coincide.
	out := le.AppendUint32(nil, crc32.ChecksumIEEE(current))
	prefix := 0
	for prefix < min(len(prev), len(current)) && prev[prefix] == current[prefix] {
		prefix++
	}
	suffix := 0
	for suffix < min(len(prev), len(current))-prefix && prev[len(prev)-suffix-1] == current[len(current)-suffix-1] {
		suffix++
	}
	out = binary.AppendUvarint(out, uint64(suffix))
	end := len(current) - suffix
	for pos := 0; pos < end; {
		start := pos
		for pos < end && pos < len(prev) && current[pos] == prev[pos] {
			pos++
		}
		out = binary.AppendUvarint(out, uint64(pos-start))
		start = pos
		for pos < end {
			if pos+8 <= min(end, len(prev)) && bytes.Equal(current[pos:pos+8], prev[pos:pos+8]) {
				break
			}
			pos++
		}
		out = binary.AppendUvarint(out, uint64(pos-start))
		out = append(out, current[start:pos]...)
		if len(out) >= len(current) {
			return nil
		}
	}
	return out
}

func restore(prev, patch, dest []byte) error {
	if len(prev) == 0 || len(patch) < 5 || len(dest) > maxRedraw {
		return invalid
	}
	checksum := le.Uint32(patch)
	r := bytes.NewReader(patch[4:])
	suffix, err := binary.ReadUvarint(r)
	if err != nil || suffix > uint64(min(len(prev), len(dest))) {
		return invalid
	}
	end := len(dest) - int(suffix)
	copy(dest[end:], prev[len(prev)-int(suffix):])
	for pos := 0; pos < end; {
		run, err := binary.ReadUvarint(r)
		if err != nil || run > uint64(end-pos) || run != 0 && pos+int(run) > len(prev) {
			return invalid
		}
		if run != 0 {
			copy(dest[pos:], prev[pos:pos+int(run)])
			pos += int(run)
		}
		count, err := binary.ReadUvarint(r)
		if err != nil || count > uint64(min(end-pos, r.Len())) || count == 0 && run == 0 {
			return invalid
		}
		if count > 0 {
			r.Read(dest[pos : pos+int(count)])
			pos += int(count)
		}
	}
	if r.Len() != 0 || crc32.ChecksumIEEE(dest) != checksum {
		return invalid
	}
	return nil
}
