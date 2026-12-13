package main

import "testing"

func TestRelayFragments(t *testing.T) {
	var f fragments
	piece := func(id uint32, kind byte, port uint16) []byte {
		h := le.AppendUint16(nil, port)
		h = le.AppendUint32(h, id)
		return append(h, kind, kind)
	}
	for id := range uint32(128) {
		f.join(piece(id, 2, 42))
	}
	// One new packet after 128 losses must leave unrelated slots intact.
	f.join(piece(128, 1, 42))
	port, b := f.join(piece(1, 1, 42))
	if port != 42 || string(b) != "\x01\x02" {
		t.Fatal("reordered fragment lost")
	}
	if _, b = f.join(piece(0, 2, 42)); b != nil {
		t.Fatal("stale half reused")
	}
	f.join(piece(201, 1, 42))
	if _, b = f.join(piece(201, 2, 43)); b != nil {
		t.Fatal("mixed ports")
	}
}
