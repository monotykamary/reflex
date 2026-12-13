package main

import (
	"bytes"
	"math/rand/v2"
	"testing"
)

func TestCompactPaint(t *testing.T) {
	for _, mode := range []byte{0, 1, 2} {
		head := []byte{1, 128, 1, 3, mode}
		paint := append(bytes.Clone(head), bytes.Repeat([]byte("test pattern"), 64)...)
		frame := compressPaint(paint)
		if len(frame) > len(paint)/2 {
			t.Fatal(len(frame))
		}
		got, err := expandPaint(frame)
		if err != nil || !bytes.Equal(got, paint) {
			t.Fatal(err)
		}
		for n := len(head); n < len(frame); n++ {
			if _, err := expandPaint(frame[:n]); err == nil {
				t.Fatalf("mode %d accepted prefix %d/%d", mode, n, len(frame))
			}
		}
		for _, bad := range [][]byte{
			append(bytes.Clone(frame), 0),
			compressPaint(append(bytes.Clone(head), bytes.Repeat([]byte("a"), 2000)...)),
			{0xff}, {1, 1, 1, 131},
		} {
			if _, err := expandPaint(bad); err == nil {
				t.Fatal("accepted corrupt packet")
			}
		}
		noise := make([]byte, 800)
		rng := rand.New(rand.NewPCG(1, 2))
		for j := range noise {
			noise[j] = byte(rng.Uint32())
		}
		p := append(bytes.Clone(head), noise...)
		if !bytes.Equal(compressPaint(p), p) || !bytes.Equal(compressPaint(head), head) {
			t.Fatal("expanded")
		}
	}
}
func TestReceiptRuns(t *testing.T) {
	var b [8][12]byte
	for i, id := range []uint64{1, 2, 3, 5, 6, 7, 8, 9} {
		ch := uint32(1)
		if i >= 5 {
			ch = 2
		}
		le.PutUint32(b[i][:], ch)
		le.PutUint64(b[i][4:], id)
	}
	if got := packReceipts(b[:], true); !bytes.Equal(got, []byte{10, 1, 9, 5, 18, 7}) {
		t.Fatal(got)
	}
	if got := packReceipts(b[:], false); !bytes.Equal(got, []byte{1, 1, 1, 2, 1, 3, 1, 5, 1, 6, 2, 7, 2, 8, 2, 9}) {
		t.Fatal(got)
	}
}
