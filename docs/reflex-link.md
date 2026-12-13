# Reflex Link protocol and rollout

The direct helper is built by `scripts/build-app.sh`. A standalone build needs Go 1.26 or later. Run `(cd link && CGO_ENABLED=0 go build -o ../build/reflex-link .)` after creating `build/`. Execute that binary in place of `reflex link` on hosts without the app. It transports an installed hc client. It does not provide a general-purpose login shell.

## Pairing and route selection

Run `reflex link init` on both hosts. Exchange the public strings over an independently authenticated channel. Never share `identity.json`. On the serving machine, replace the example addresses and issue an invitation.

```sh
reflex link invite laptop CLIENT_CERT mini.example.net:47825,192.0.2.10:47825
reflex link serve 192.0.2.10:47825
```

The invite step grants the named client access. Verify its identity first. On the client, verify who sent the invitation and pair the exact machine route name.

```sh
reflex link pair mini 'reflex://PUBLIC_INVITATION'
reflex link probe mini
```

Invitations carry the server certificate and up to four addresses. They contain no private key. The direct client tries candidates at 125 ms intervals under one 1.8 s setup deadline. Each endpoint must pass the same pinned server authentication. Only the chosen connection can commit. DNS is resolved again on the next connection. The listener reads allowed identities at startup. Restart it to apply changes.

Use the default machine setting in the app. For existing wrapper routes the next connection picks up pairing. A provider route uses `instabox-BOX_ID` or `boat-BOX_ID`. A plain SSH registration needs migration. The existing wrapper needs local Python 3. An unpaired, offline or unsupported route may still run over SSH. A pin mismatch or session rejection stops the direct attempt without running an SSH command. Set `REFLEX_LINK_BYTES=1` in the dialing helper's environment to force v1 for exact byte capture. A browser's Bytes setting controls the browser hop only.

## Outbound-only machines

This optional relay requires outgoing UDP from both endpoints. Use an isolated identity directory on a third, reachable host. Give each device pair a dedicated listener. Keep the relay directory separate from any server granting hc access. The relay terminates the outer QUIC connections. The endpoints authenticate the inner machine session directly. The relay can observe addresses, traffic sizes and timing.

On the relay host run the following commands with the appropriate public certificates. Use the public certificate printed by init as RELAY_CERT below.

```sh
export REFLEX_LINK_DIR="$HOME/.reflex/relay-laptop-mini"
reflex link init
reflex link allow laptop CLIENT_CERT
reflex link allow mini SERVER_CERT
reflex link relay 192.0.2.20:47826 laptop mini
```

On both endpoints run `reflex link pair relay relay.example.net:47826 RELAY_CERT`. Run each long-lived command under a supervisor that restarts it if the outer connection ends. On the server, allow the laptop as above and run these two processes.

```sh
reflex link serve 127.0.0.1:47825
reflex link path relay forward 47825
```

On the laptop run `reflex link path relay listen 47827`. Pair mini with `127.0.0.1:47827` and SERVER_CERT, or include this address last in the original invitation to try a direct route first. The listener and forwarder use IPv4 loopback. Reserve the target port for Reflex Link. Each relay supports two pinned peers, with at most 32 active forward mappings. A datagram over 1,000 bytes takes two outer packets. Loss of either half discards the datagram. Only the inner link retransmits. Paths with UDP blocked at both ends still require SSH.

## Machine wire protocol

The TLS ALPN preference is `reflex-hc/3`, `reflex-hc/2`, then `reflex-hc/1`. Each connection has a fresh state. The client initiates a bidirectional stream with a one-byte session-name length and that many ASCII bytes. The server sends `READY` on an exact match. Byte 1 from the client commits to one fixed hc process. The client forwards its normal hc hello and input on that stream. The server forwards the newline-terminated hello unchanged. Nonframed sessions continue verbatim.

Framed traffic uses the bidirectional stream for RPC replies and eight server-initiated unidirectional streams for other outputs. Each starts with its one-byte lane number, 1 through 8. A nonzero channel maps to 1 + (channel modulo 8). Integers below are little endian.

| Full record field | Width | Meaning |
| --- | ---: | --- |
| Dependency | 8 | Preceding RPC count for data. For an attach reply, the low four bits name the lane and the remainder counts records to drain before reuse. |
| Wire length and flags | 4 | Low 30 bits count payload bytes. Bit 30 establishes a redraw base. Bit 31 refers to the prior base. V3 reserves both bits together for state repairs and barriers. |
| Original hc header | 9 | Channel u32, kind u8, uncompressed length u32 |
| Payload | variable | Literal, shorter independent DEFLATE block, or v2 delta |

V2 data lanes prefix a full record with zero. A nonzero prefix instead gives the length of a delta using the previous redraw header on that lane. The channel, RPC dependency and reconstructed length must be unchanged. A delta contains the IEEE CRC32 of the reconstructed frame body, an unsigned varint suffix length copied from the end of the old body, then pairs of unsigned varint copy and literal lengths followed by the literal bytes. Copies use the same offset in both bodies. The suffix is excluded from the loop. No compression dictionaries are shared across terminals. Bad lengths, missing state or checksum failure terminate the connection.

The v2 sender may omit a queued, complete, synchronized alternate-screen redraw only when the next buffered frame covers the same locations with an explicit rendition reset. Multi-cell runs require a full clear. Ambiguous modes, split control sequences, observer attachments, interaction, resizing and unsupported glyphs bypass supersession. A separate writer returns the omitted credit to hc. Other traffic stays ordered. This is deliberately a subset of terminal emulation. It does not reconstruct arbitrary interactive TUIs from a complete remote VT model.

### V3 screen synchronization

V3 uses QUIC datagrams when both peers support them. A paired sender tracks each writable attachment on the PTY host with a headless VT emulator. The real client owns input, the primary buffer and replies to terminal queries. Each compatible alternate-screen paint must be a single complete synchronized update, delimited by rendition resets. A reliable first paint establishes known cells. Partial paints leave unaddressed positions unknown. The first full erase establishes a complete screen baseline.

The sender compares cells, preserving the original SGR, cursor, wide glyph boundaries and the distinction between a space and an erased cell. An update covers every position changed since the last reliable frame, including edits that reverted. A receiver can apply generation 8 after generation 2 without generations 3–7. A full-clear paint can instead use a smaller byte delta against the reliable frame. The sender forces an ordered update after 32 diverted generations and limits outstanding state to 64 generations and 64 KiB per channel.

Datagrams begin with three unsigned varints for lane epoch, generation and channel, followed by a mode byte. Mode 0 carries a varint output length and v2 delta. Mode 1 carries absolute cell edits without the common synchronized-update and reset delimiters. Mode 2 encodes a single run using four varints for start row, start column, cursor row and cursor column followed by the run. Packets stay within 1,000 bytes. Oversized updates use ordered delivery.

The receiver accepts a datagram only after delivering its exact reliable lane baseline and matching channel. The epoch is the reliable record count. Generations increase across the connection. Duplicates and delayed updates from prior epochs are ignored. After 85 ms of quiet, before ordered output, or at stream end, the sender writes the latest unacknowledged update on the reliable lane. That record has both flag bits set, zero dependency and zero original length. Its payload contains the epoch and generation as two u64 values, channel and output length as two u32 values, then mode 0 or mode 1 with full ANSI delimiters for mode 1. A zero-payload barrier retires an epoch before channel reuse. Only the barrier advances the reliable count.

One reverse unidirectional stream carries ordered receipts as pairs of unsigned varints for channel and generation. The receiver batches receipts for up to 36 ms or until the batch reaches 32 encoded bytes. Each channel and generation pair uses unsigned varints. A receipt confirms a write to the local hc consumer. Each receipt refunds only the skipped generations and the difference between original and delivered bytes. Normal hc credits cover delivered bytes. A missing receipt never causes input replay.

### Compatibility limits

The model handles bounded alternate screens up to 16,384 cells, cursor addressing and movement, SGR, default-background erasure, ASCII, common spinner glyphs and selected double-width CJK characters. Shell output, queries, private modes, unsupported graphemes, ambiguous controls and incomplete paints travel in order. Unknown coordinate modes or a detected resize disable projection for the attachment. Input and focus changes keep delivery reliable for 300 ms. An external resize that produces no attach, resize frame or subscribed size event cannot be detected by the helper. Applications requiring exact raw output can set `REFLEX_LINK_BYTES=1` on the dialing helper to force v1.

This is a screen model for compatible active paints. It cannot recover arbitrary terminal state after a connection is destroyed. A fresh attachment relies on hc replay. Screen updates can supersede one another across datagram loss, while the initial baseline, commands, queries and barriers still depend on reliable delivery.

## Reproduce the comparison

Use a disposable Linux VM with Go, Python 3, OpenSSH server, Mosh and a UTF-8 locale. Run `python3 scripts/bench-terminal-links.py build/reflex-link` as root only in that isolated VM. It starts a temporary loopback SSH server and uses a synthetic framed hc peer. The workload redraws 28 rows at 60 Hz for 120 frames, changing one counter. The test checks the final marker. It does not measure presentation latency, all terminal cells or real app throughput.

| Transport | Downstream median bytes | Upstream median bytes |
| --- | ---: | ---: |
| OpenSSH | 342,292 | 108 |
| OpenSSH with compression | 8,524 | 108 |
| Mosh | 9,891 | 1,438 |
| Reflex Link v3 | 9,865 | 7,105 |

Three runs in batch `20261213-164217-lulei4` counted transport payloads after the ready marker through 150 ms beyond the final marker. TCP ACKs and IP/TCP/UDP headers are outside the meter. QUIC ACKs are inside UDP payloads. The Reflex fixture attaches a writable terminal with a 110 by 34 grid. It includes v3 state receipts but does not model an hc consumer returning ordinary credit. Downstream traffic was essentially tied with Mosh, while upstream traffic was higher. These tests do not establish an overall winner.

An earlier v2 comparison in batch `20261213-154732-yyl4cx` measured 8,906 bytes downstream and 6,145 upstream. Its synthetic peer omitted the attach request, so that fixture cannot exercise the v3 screen model.

Run `go test -race ./...` in `link/`, then run `python3 scripts/test-relay-path.py build/reflex-link` and `python3 scripts/test-machine-link.py build/reflex-link` from the repository root. The first script uses a fake peer, and the second requires installed hc. Real provider NAT, roaming between Wi-Fi and cellular, and device render latency require separate field checks.
