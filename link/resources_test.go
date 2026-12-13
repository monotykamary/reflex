package main

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"testing"
)

func makeB64Payload(seed byte, rawLen int) []byte {
	raw := make([]byte, rawLen)
	for i := range raw {
		raw[i] = seed + byte((i*31+i/7)&0xff)
	}
	out := make([]byte, base64.StdEncoding.EncodedLen(len(raw)))
	base64.StdEncoding.Encode(out, raw)
	return out
}

func makeSixelPayload(seed byte, rows int) []byte {
	var b bytes.Buffer
	fmt.Fprintf(&b, `"1;1;64;%d#0;2;0;0;0#1;2;%d;50;80`, rows*6, int(seed)%101)
	for r := 0; r < rows; r++ {
		ch := byte('?' + (int(seed)+r)%60)
		fmt.Fprintf(&b, "#1!32%c$#0!32%c-", ch, byte('?'+(int(seed)+r+17)%60))
	}
	return b.Bytes()
}

func roundTripResource(t *testing.T, send, recv *resourceCache, body []byte, wantHit bool) []byte {
	t.Helper()
	ref := send.encode(body)
	if wantHit {
		if ref == nil {
			t.Fatalf("expected cache hit for len=%d", len(body))
		}
		if len(ref) >= len(body) {
			t.Fatalf("reference not smaller: ref=%d body=%d", len(ref), len(body))
		}
		got, err := recv.decode(ref, len(body))
		if err != nil {
			t.Fatalf("decode failed: %v", err)
		}
		if !bytes.Equal(got, body) {
			t.Fatalf("decoded mismatch len=%d want=%d", len(got), len(body))
		}
		return ref
	}
	if ref != nil {
		t.Fatalf("expected miss (nil), got ref len=%d", len(ref))
	}
	if recvRef := recv.encode(body); recvRef != nil {
		t.Fatalf("receiver mirror returned non-nil ref len=%d on miss", len(recvRef))
	}
	return nil
}

func TestResourceCacheProtocolsAndPlacementChanges(t *testing.T) {
	var send, recv resourceCache

	// Kitty APC: first occurrence stores and returns nil; second with
	// different placement, cursor, id and z-index hits and preserves bytes.
	kittyData := makeB64Payload(1, 3072)
	k1 := fmt.Appendf(nil, "\x1b[1;1H\x1b_Ga=T,f=100,i=1,c=20,r=10,q=2;%s\x1b\\", kittyData)
	k2 := fmt.Appendf(nil, "\x1b[8;15H\x1b_Ga=T,f=100,i=9,p=3,c=40,r=20,z=-1;%s\x1b\\tail", kittyData)
	roundTripResource(t, &send, &recv, k1, false)
	ref := roundTripResource(t, &send, &recv, k2, true)
	if len(ref) > 80 {
		t.Fatalf("kitty reference unexpectedly large: %d bytes", len(ref))
	}

	// Kitty multi-chunk transmission re-sent with different header parameters.
	c1, c2, c3 := makeB64Payload(11, 2048), makeB64Payload(12, 2048), makeB64Payload(13, 512)
	chunked1 := fmt.Appendf(nil, "\x1b_Ga=T,f=100,i=4,m=1;%s\x1b\\\x1b_Gm=1;%s\x1b\\\x1b_G;%s\x1b\\", c1, c2, c3)
	chunked2 := fmt.Appendf(nil, "\x1b[3;4H\x1b_Ga=T,f=100,i=5,c=12,m=1;%s\x1b\\\x1b_Gm=1;%s\x1b\\\x1b_Gm=0;%s\x1b\\", c1, c2, c3)
	roundTripResource(t, &send, &recv, chunked1, false)
	ref = roundTripResource(t, &send, &recv, chunked2, true)
	if len(ref) > 120 {
		t.Fatalf("chunked kitty reference unexpectedly large: %d bytes", len(ref))
	}

	// Sixel DCS: repeated payload with different CUP and DCS params.
	sixelData := makeSixelPayload(21, 40)
	s1 := fmt.Appendf(nil, "\x1b[2;3H\x1bP0;1;0q%s\x1b\\", sixelData)
	s2 := fmt.Appendf(nil, "\x1b[14;7H\x1bPq%s\x1b\\", sixelData)
	roundTripResource(t, &send, &recv, s1, false)
	ref = roundTripResource(t, &send, &recv, s2, true)
	if len(ref) > 64 {
		t.Fatalf("sixel reference unexpectedly large: %d bytes", len(ref))
	}

	// iTerm2 OSC 1337 File= with changed args and terminator (BEL -> ST),
	// plus FilePart= chunked data.
	itermData := makeB64Payload(31, 2400)
	i1 := fmt.Appendf(nil, "\x1b]1337;File=name=aS5wbmc=;size=2400;inline=1;width=20:%s\x07", itermData)
	i2 := fmt.Appendf(nil, "\x1b[5;1H\x1b]1337;File=inline=1;width=40;height=12;preserveAspectRatio=0:%s\x1b\\", itermData)
	roundTripResource(t, &send, &recv, i1, false)
	ref = roundTripResource(t, &send, &recv, i2, true)
	if len(ref) > 100 {
		t.Fatalf("iterm reference unexpectedly large: %d bytes", len(ref))
	}

	partData := makeB64Payload(32, 1024)
	p1 := fmt.Appendf(nil, "\x1b]1337;FilePart=%s\x07", partData)
	p2 := fmt.Appendf(nil, "\x1b]1337;FilePart=%s\x1b\\", partData)
	roundTripResource(t, &send, &recv, p1, false)
	roundTripResource(t, &send, &recv, p2, true)
}

func TestResourceCacheAvoidsOtherData(t *testing.T) {
	var c resourceCache
	b64 := makeB64Payload(40, 256)
	nonResources := [][]byte{
		[]byte("plain terminal output with no escape sequences at all " + string(bytes.Repeat([]byte("x"), 200))),
		[]byte("\x1b[?2026h\x1b[2J\x1b[1;1Hbuild 0042\x1b[m\x1b[?2026l"),
		fmt.Appendf(nil, "\x1b]8;;https://example.com/%s\x07link\x1b]8;;\x07", b64),
		fmt.Appendf(nil, "\x1b]1337;SetUserVar=foo=%s\x07", b64),
		fmt.Appendf(nil, "\x1b]1337;CurrentDir=/tmp/%s\x07", b64),
		fmt.Appendf(nil, "\x1b]1337;MultipartFile=inline=1;size=1024;name=%s\x07", b64),
		fmt.Appendf(nil, "\x1bP$q%s\x1b\\", b64),
		fmt.Appendf(nil, "\x1bP+q%s\x1b\\", b64),
		fmt.Appendf(nil, "\x1bPtmux;\x1b\x1b[31m%s\x1b\\", b64),
		fmt.Appendf(nil, "\x1b_notkitty;%s\x1b\\", b64),
		fmt.Appendf(nil, "\x1b_Ga=q,s=1,v=1,i=31;%s\x1b\\", b64),
		fmt.Appendf(nil, "\x1b_Ga=d,d=a\x1b\\"),
		fmt.Appendf(nil, "\x1b_Ga=p,i=1,p=2,c=10,r=5\x1b\\"),
		fmt.Appendf(nil, "\x1b_Ga=T,t=f,f=100;%s\x1b\\", b64),
		fmt.Appendf(nil, "\x1b_Ga=T,t=s,f=100;%s\x1b\\", b64),
		[]byte("\x1b_Ga=T,f=100;AAAA\x1b\\"),                   // below minimum size
		[]byte("\x1bPq#0;2;0;0;0#0~~~~\x1b\\"),                 // below minimum size
		fmt.Appendf(nil, "\x1b_Ga=T,f=100;%s", b64),            // truncated (no ST)
		fmt.Appendf(nil, "\x1bPq%s", makeSixelPayload(41, 20)), // truncated (no ST)
		fmt.Appendf(nil, "\x1b]1337;File=inline=1:%s", b64),    // truncated (no BEL/ST)
		fmt.Appendf(nil, "\x1b_Ga=T,f=100;invalid space %s\x1b\\", b64),
		fmt.Appendf(nil, "\x1b]1337;File=inline=1:not base64! %s\x07", b64),
		fmt.Appendf(nil, "\x1bPqnot valid sixel payload with spaces %s\x1b\\", b64),
	}
	for i, frame := range nonResources {
		if got := c.encode(frame); got != nil {
			t.Fatalf("case %d first encode returned ref len=%d", i, len(got))
		}
		if got := c.encode(frame); got != nil {
			t.Fatalf("case %d second encode returned ref len=%d", i, len(got))
		}
	}
	if len(c.entries) != 0 || c.bytes != 0 {
		t.Fatalf("non-resource traffic polluted cache: entries=%d bytes=%d", len(c.entries), c.bytes)
	}
}

func TestResourceCacheMixedFramesAndSameFrameRepeat(t *testing.T) {
	var send, recv resourceCache
	imgA := makeB64Payload(50, 1024)
	imgB := makeB64Payload(51, 1024)
	sixelC := makeSixelPayload(52, 30)

	// Same new resource repeated twice inside the very first frame hits on the
	// second occurrence and populates the receiver cache via inline store.
	dupFirst := fmt.Appendf(nil, "\x1b[1;1H\x1b_Ga=T,i=1;%s\x1b\\\x1b[1;20H\x1b_Ga=T,i=2;%s\x1b\\", imgA, imgA)
	roundTripResource(t, &send, &recv, dupFirst, true)

	// Mixed frame: new imgB + cached imgA + new sixelC.
	mixed := fmt.Appendf(nil, "hdr\x1b]1337;File=inline=1:%s\x07mid\x1b_Ga=T,i=3;%s\x1b\\sep\x1bPq%s\x1b\\end", imgB, imgA, sixelC)
	roundTripResource(t, &send, &recv, mixed, true)

	// All three must now hit on both sender and receiver.
	roundTripResource(t, &send, &recv, fmt.Appendf(nil, "\x1b]1337;File=width=10:%s\x1b\\", imgB), true)
	roundTripResource(t, &send, &recv, fmt.Appendf(nil, "\x1bP0;0q%s\x1b\\", sixelC), true)
	roundTripResource(t, &send, &recv, fmt.Appendf(nil, "\x1b_Ga=T,i=4;%s\x1b\\", imgA), true)
}

func TestResourceCacheBoundedLRUEviction(t *testing.T) {
	var send, recv resourceCache
	frame := func(p []byte) []byte {
		return fmt.Appendf(nil, "\x1b_Ga=T,f=100;%s\x1b\\", p)
	}

	// Fill all maxResourceEntries slots with deterministic payloads.
	items := make([][]byte, maxResourceEntries+1)
	for i := range items {
		items[i] = makeB64Payload(byte(i+1), 256)
	}
	for i := 0; i < maxResourceEntries; i++ {
		roundTripResource(t, &send, &recv, frame(items[i]), false)
	}
	if len(send.entries) != maxResourceEntries || len(recv.entries) != maxResourceEntries {
		t.Fatalf("unexpected entry counts send=%d recv=%d", len(send.entries), len(recv.entries))
	}

	// Touch item 0 so item 1 becomes LRU, then insert item maxResourceEntries.
	roundTripResource(t, &send, &recv, frame(items[0]), true)
	roundTripResource(t, &send, &recv, frame(items[maxResourceEntries]), false)

	// Item 0 must remain cached; item 1 must have been evicted on both sides.
	roundTripResource(t, &send, &recv, frame(items[0]), true)
	roundTripResource(t, &send, &recv, frame(items[1]), false)
	if len(send.entries) > maxResourceEntries || send.bytes > maxResourceBytes {
		t.Fatalf("entry bound exceeded entries=%d bytes=%d", len(send.entries), send.bytes)
	}

	// Byte-budget bound: three ~100 KiB payloads must evict the oldest to
	// stay <= maxResourceBytes, and an oversized (>256 KiB) payload must not
	// be cached or evict existing entries.
	var bSend, bRecv resourceCache
	big1 := makeB64Payload(70, 75<<10) // ~100 KiB base64
	big2 := makeB64Payload(71, 75<<10)
	big3 := makeB64Payload(72, 75<<10)
	huge := makeB64Payload(73, 210<<10) // ~280 KiB base64 (> 256 KiB)
	roundTripResource(t, &bSend, &bRecv, frame(big1), false)
	roundTripResource(t, &bSend, &bRecv, frame(big2), false)
	roundTripResource(t, &bSend, &bRecv, frame(big3), false)
	if bSend.bytes > maxResourceBytes || bRecv.bytes > maxResourceBytes {
		t.Fatalf("byte bound exceeded send=%d recv=%d", bSend.bytes, bRecv.bytes)
	}
	roundTripResource(t, &bSend, &bRecv, frame(big2), true)
	roundTripResource(t, &bSend, &bRecv, frame(big3), true)
	// Oversized payload is ignored and preserves cached big2/big3.
	roundTripResource(t, &bSend, &bRecv, frame(huge), false)
	roundTripResource(t, &bSend, &bRecv, frame(huge), false)
	roundTripResource(t, &bSend, &bRecv, frame(big2), true)
	roundTripResource(t, &bSend, &bRecv, frame(big3), true)
	// big1 was evicted earlier.
	roundTripResource(t, &bSend, &bRecv, frame(big1), false)
}

func TestResourceCacheDecodeValidationAndAtomicity(t *testing.T) {
	var send, recv resourceCache
	img := makeB64Payload(90, 512)
	body := fmt.Appendf(nil, "\x1b_Ga=T,i=1;%s\x1b\\", img)
	roundTripResource(t, &send, &recv, body, false)
	validRef := send.encode(body)
	if validRef == nil {
		t.Fatal("expected valid reference")
	}

	// Build a bad ref with mutated version, mutated CRC, unknown ID, wrong
	// length, op-3 reserved tag, and duplicate opStore of cached data.
	badVersion := bytes.Clone(validRef)
	badVersion[0] = 99
	badCRC := bytes.Clone(validRef)
	badCRC[1] ^= 0xff
	unknownID := make([]byte, 5)
	unknownID[0] = resourceVersion
	unknownID = appendResourceOp(unknownID, resourceOpRef, 999)
	reservedOp := make([]byte, 5)
	reservedOp[0] = resourceVersion
	reservedOp = appendResourceOp(reservedOp, 3, 1)
	litOnly := make([]byte, 5)
	litOnly[0] = resourceVersion
	litOnly = appendResourceOp(litOnly, resourceOpLit, uint64(len(body)))
	litOnly = append(litOnly, body...)
	dupStore := make([]byte, 5)
	dupStore[0] = resourceVersion
	dupStore = appendResourceOp(dupStore, resourceOpStore, uint64(len(img)))
	dupStore = append(dupStore, img...)
	dupStore = appendResourceOp(dupStore, resourceOpRef, 1)

	badCases := []struct {
		name    string
		payload []byte
		origLen int
	}{
		{"empty", nil, len(body)},
		{"zero_orig", validRef, 0},
		{"neg_orig", validRef, -1},
		{"huge_orig", validRef, maxFrame + 1},
		{"short_orig", validRef, len(body) - 1},
		{"long_orig", validRef, len(body) + 1},
		{"bad_version", badVersion, len(body)},
		{"bad_crc", badCRC, len(body)},
		{"truncated", validRef[:len(validRef)-1], len(body)},
		{"unknown_id", unknownID, len(body)},
		{"reserved_op", reservedOp, len(body)},
		{"lit_only", litOnly, len(body)},
		{"dup_store", dupStore, len(img) * 2},
	}
	for _, tc := range badCases {
		if _, err := recv.decode(tc.payload, tc.origLen); err == nil {
			t.Fatalf("case %s unexpectedly succeeded", tc.name)
		}
	}

	// Cache must remain intact after failed decodes.
	got, err := recv.decode(validRef, len(body))
	if err != nil || !bytes.Equal(got, body) {
		t.Fatalf("cache corrupted after failed decodes: err=%v", err)
	}
}
