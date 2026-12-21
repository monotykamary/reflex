# Reflex Link protocol and rollout

The direct helper is built by `scripts/build-app.sh`. The Rust implementation uses Quinn and rustls. Run `scripts/build-tools.sh host link` for a standalone `build/reflex-link`. Execute that binary in place of `reflex link` on hosts without the app. It transports an installed hc client. It does not provide a general-purpose login shell.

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

## Sandbox provisioning

For a new Linux template use `reflex machine new --no-link`. Install the
[official Tailscale package](https://tailscale.com/download/linux) without
starting or signing in to tailscaled. Check user systemd and passwordless
sudo for the enrollment commands. Save only a clean template. Reflex checks
for credentials and known machine state before saving or forking. A lane
uses a new machine and project sync if that check fails. Review custom images
and custom Tailscale state locations separately.

For unattended creation, configure an executable at
`~/.reflex/link/enroll` on the controlling Mac. It receives the provider
target (for example `instabox-m_example`) and machine name as separate
arguments. Use it to enforce your enrollment policy and print one short-lived,
[single-use auth key](https://tailscale.com/docs/features/access-control/auth-keys)
on stdout. Keep provisioner credentials on the Mac. Use ephemeral nodes for
disposable machines only. The hook runs for new machines or an explicit
`reflex machine link NAME` when sign-in is needed. It never runs on resume.
Omit it to keep enrollment manual. Use `--no-link` to skip it for one creation.

The bundled app deploys the appropriate Linux amd64 or arm64 binary, exchanges
public certificates through the connected provider session, and starts
`reflex-link.service` under user systemd on the sandbox's Tailscale IPv4
address, UDP 47825. Allow private UDP between the paired machines. Verify
the negotiated version with `reflex link probe instabox-ID` or
`reflex link probe boat-ID`. The fresh registration reconnects after a
successful probe. Existing connections keep their current transport until
reconnect. A probe verifies reachability independently of the active hc path.
Mesh sharing preserves each Mac's own wrapper and requires its own pairing.
An existing unmanaged service must be paired manually. Retire the device
and its pins on permanent removal.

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

The TLS ALPN preference is `reflex-hc/6`, `reflex-hc/5`, `reflex-hc/4`, `reflex-hc/3`, `reflex-hc/2`, then `reflex-hc/1`. The client initiates a bidirectional stream with a one-byte session-name length and that many ASCII bytes. The server sends `READY` on an exact match. Byte 1 from the client commits to one fixed hc process. The client forwards its normal hc hello and input on that stream. The server forwards the newline-terminated hello unchanged. Nonframed sessions continue verbatim.

Framed traffic uses the bidirectional stream for RPC replies and eight server-initiated unidirectional streams for other outputs. Each starts with its one-byte lane number, 1 through 8. A nonzero channel maps to 1 + (channel modulo 8). Integers below are little endian.

| Full record field | Width | Meaning |
| --- | ---: | --- |
| Dependency | 8 | Preceding RPC count for data. For an attach reply, the low four bits name the lane and the remainder counts records to drain before reuse. |
| Wire length and flags | 4 | Low 27 bits in v5 and v6 or 30 bits in older versions count payload bytes. Bit 30 establishes a redraw base. Bit 31 refers to the prior base. V3 reserves both bits together for state repairs and barriers. |
| Original hc header | 9 | Channel u32, kind u8, uncompressed length u32 |
| Payload | variable | Literal, shorter independent DEFLATE block, v2 delta or v5 resource reference |

V2 data lanes prefix a full record with zero. A nonzero prefix instead gives the length of a delta using the previous redraw header on that lane. The channel, RPC dependency and reconstructed length must be unchanged. A delta contains the IEEE CRC32 of the reconstructed frame body, an unsigned varint suffix length copied from the end of the old body, then pairs of unsigned varint copy and literal lengths followed by the literal bytes. Copies use the same offset in both bodies. The suffix is excluded from the loop. No compression dictionaries are shared across terminals. Bad lengths, missing state or checksum failure terminate the connection.

The v2 sender may omit a queued, complete, synchronized alternate-screen redraw only when the next buffered frame covers the same locations with an explicit rendition reset. Multi-cell runs require a full clear. Ambiguous modes, split control sequences, observer attachments, interaction, resizing and unsupported glyphs bypass supersession. A separate writer returns the omitted credit to hc. Other traffic stays ordered. This is deliberately a subset of terminal emulation. It does not reconstruct arbitrary interactive TUIs from a complete remote VT model.

### V6 compact screen updates

V6 inherits V5. On state datagrams of at least 128 bytes, the sender tries
raw DEFLATE on the bytes after the mode. It sets bit 7 of modes 0–2 only
when this saves more than 16 bytes. Each packet has a fresh dictionary.
The receiver rejects trailing data and expansion past the 1,000-byte limit.
Reliable repairs retain their original form.

For v6 receipts, the first unsigned varint is `(channel << 3) | (count - 1)`
and the second is the first generation. A run covers one to eight consecutive
applied generations. A gap or channel change starts a new run. Receivers
account for every generation separately. Earlier versions use individual pairs.

### V5 terminal graphics

V5 adds a cache to the reliable terminal output lanes. A record from 256 bytes through 1 MiB can contain complete Kitty direct uploads, Sixel strings or iTerm2 File and FilePart payloads. Repeated image bytes can use a reference even when placement parameters change. The receiver reconstructs the entire original hc record before delivery. Every placement, deletion and query still executes in order. The viewer needs its own graphics support. A partial escape proceeds immediately without waiting for another frame.

Each lane caches at most 64 payloads totaling 256 KiB for one channel. Payloads below 64 bytes or above 256 KiB bypass storage. Switching cache owners or reusing a channel resets the dictionary. A channel close discards its entries. RPC and file transfers never populate this cache.

Bit 29 marks a literal seed, possibly compressed. Both sides scan the same complete resources and update an LRU in wire order. Bit 28 marks a reference. Bit 27 clears the dictionary before either kind of record, including one with repeated images inside it. The resource flags are exclusive with the redraw flags. A reference contains version byte 1, a little-endian IEEE CRC32 of the original body and unsigned varint operations. The low two bits select literal (0), reference (1) or literal with storage (2). The high bits give a byte count for literals or a monotonically assigned ID starting at 1 for references. Malformed references, missing IDs, length mismatches and checksum failures terminate delivery. A reference over 64 bytes competes with independent DEFLATE on the original body.

### V4 connection replacement

The application handshake still uses the exact session name and pinned mutual TLS. A new commit receives a random 32-byte capability. Before hc traffic begins, both directions open the full set of unidirectional streams and write a one-byte lane preface to each. This preface sits outside the logical v3 byte stream. The retained parser still sees the original lane headers.

On transport loss, the dialing helper retries its configured routes for up to 50 seconds. The listener keeps the original process for up to 60 seconds after detecting a break. Commit byte 2 followed by the capability requests a replacement from the same pinned certificate. The listener consumes that capability once and issues another. The two helpers stop old I/O, recreate the physical streams, then each send nine little-endian u64 read positions for control and lanes 1–8. The reverse receipts use lane 1. Positions include bytes already held in retained parser buffers. Each side verifies the peer's positions and sends byte 1 to confirm agreement before continuing.

The server retains the most recent 256 KiB per reliable output stream. The client retains up to 256 KiB of receipts and no stdin history. If accepted input may be missing at the server, the reconnect fails. A peer requesting an evicted range, an expired capability or incompatible protocol version or datagram support also cannot resume. Replacement preserves the existing dependency counters, redraw dictionaries, v5 resource caches and pending reliable repairs. An intentional close ends the attachment. A helper restart requires a fresh attachment.

### Browser recovery

Authenticated WebSocket and WebTransport clients request `continuity=1` and send a continuation message before input. Active core attachments can be parked for 60 seconds with a maximum of 16 parked sessions. A capability is scoped to the core, pane, codec and stream mode. It rotates after use. The tab stores only that capability in session storage. The live controller counts decompressed bytes in xterm write callbacks and drains pending writes before reconnecting.

A retained parser can receive only the suffix after its last completed write. A fresh page gets a reset and a complete checkpoint from the current replay boundary, including the primary buffer, alternate buffer transitions and parser-affecting control sequences. A validated alternate grid can replace older redraws after the primary prefix. The retained suffix and checkpoint each have a 1 MiB and 4,096-write budget. A stale offset can use the checkpoint. If neither is available, if geometry changes or if the daemon restarts, the client requests normal hc replay. Observers keep their existing screen snapshot path. Terminal queries are suppressed during cold replay. Input is never included in either journal.

A cold browser checkpoint omits completed BEL and OSC 52 effects offered to the previous socket. This prioritizes avoiding a second bell or clipboard write. An effect lost just before disconnect can be missed. Unfinished controls and bytes queued while detached stay intact. Warm continuation uses the unfiltered suffix. These guarantees apply within the retained journal. A fresh hc replay has no record of the previous browser’s delivery position.

### V3 screen synchronization

V3 uses QUIC datagrams when both peers support them. A paired sender tracks each writable attachment on the PTY host with a headless VT emulator. The real client owns input, the primary buffer and replies to terminal queries. The emulator follows ordered output as well as candidate paints, preserving parser state across split control sequences and UTF-8. The sender can project a complete synchronized update, an update bracketed by rendition resets or a plain alternate-screen edit with a known default pen. The first frame establishes a reliable baseline.

For eligible paints, the sender also carries cumulative assignments for cursor keys, cursor visibility, application keypad, selected mouse protocols, bracketed paste and explicit palette or foreground, background and cursor colors. Mouse transitions retain enable and disable operations so a skipped generation cannot resurrect an earlier tracking mode. Standalone mode changes, ambiguous combinations, queries, bells, clipboard operations and unknown extensions stay on the reliable lane. OSC 8 hyperlinks and inline graphics travel on the reliable lane. After the link closes, a reliable baseline lets projection resume. Overwriting linked text removes the old link even if the glyphs are identical. For Kitty, Sixel and iTerm2 graphics, the sender waits for a full alternate-screen clear (ED2), a fresh alternate screen or a terminal reset. This avoids replaying placement effects. Neither path needs a new connection.

The sender compares visible cells, rendition and cursor position. An update covers every position changed since the last reliable frame, including edits that reverted. A receiver can apply generation 8 after generation 2 without generations 3–7. A full-clear paint can instead use a smaller byte delta against the reliable frame. The sender forces an ordered update after 32 diverted generations and limits outstanding state to 64 generations and 64 KiB per channel.

Datagrams begin with three unsigned varints for lane epoch, generation and channel, followed by a mode byte. Mode 0 carries a varint output length and v2 delta. Mode 1 carries absolute cell edits without the common synchronized-update and reset delimiters. Mode 2 encodes an edit, including styled and multi-run bodies, using four varints for start row, start column, cursor row and cursor column followed by the edit body. Packets stay within 1,000 bytes. Oversized updates use ordered delivery.

The receiver accepts a datagram only after delivering its exact reliable lane baseline and matching channel. The epoch is the reliable record count. Generations increase across the connection. Duplicates and delayed updates from prior epochs are ignored. After 85 ms of quiet, before ordered output, or at stream end, the sender writes the latest unacknowledged update on the reliable lane. That record has both flag bits set, zero dependency and zero original length. Its payload contains the epoch and generation as two u64 values, channel and output length as two u32 values, then mode 0 or mode 1 with full ANSI delimiters for mode 1. A zero-payload barrier retires an epoch before channel reuse. Only the barrier advances the reliable count.

One reverse unidirectional stream carries ordered receipts as pairs of unsigned varints for channel and generation. The receiver flushes after eight receipts, 36 ms of quiet (18 ms when arrivals are at least 24 ms apart) or 128 ms from the first receipt, whichever comes first. A receipt confirms a write to the local hc consumer. Each receipt refunds only the skipped generations and the difference between original and delivered bytes. Normal hc credits cover delivered bytes. A missing receipt never causes input replay.

### Traffic tuning

By default a healthy connection sends each compatible redraw immediately. Link measures the age of the oldest outstanding screen generation on each channel. This includes receipt batching and consumer delay. After 220 ms with seven generations or 12 KiB outstanding it spaces replaceable paints by 25 ms. After 400 ms with ten generations or 24 KiB outstanding the interval grows to 33 ms. At 48 KiB or 28 generations it reaches 40 ms regardless of age. Each slowdown holds for 300 ms after the last qualifying sample to avoid oscillation. Manual low-data pacing takes precedence. Ordered traffic and interactive input bypass pacing. The last unacknowledged update still settles reliably. Small repairs can share a write with the following reliable frame.

Set `REFLEX_LINK_LOW_DATA=1` on the serving helper to coalesce sustained redraws. After the immediate first paint the target interval increases through 25 and 50 ms to 100 ms. This trades animation smoothness for fewer datagrams. The dialing helper uses the same switch to shorten its receipt timers to 18 ms idle and 22 ms maximum. Set it on both ends for the measured configuration. `REFLEX_LINK_PACE_MS` overrides the target interval up to 250 ms. A value of zero disables the override and low-data pacing.

Link uses the minimum QUIC datagram size by default, avoiding padded path discovery probes during short sessions. Set `REFLEX_LINK_PMTUD=1` on either helper to enable path MTU discovery for its outgoing packets. Larger packets can improve bulk-transfer throughput. Probe overhead is most visible near connection startup, so results from the short benchmark below should not be extrapolated to the lifetime of a connection.

### Compatibility limits

The model handles bounded alternate screens up to 16,384 cells, cursor addressing and movement, insertions, deletions, scrolling, SGR, erasure, ASCII, common spinner glyphs and selected double-width CJK characters. Shell output, queries, unsupported private modes, unsupported graphemes, ambiguous controls and incomplete paints travel in order. Projection pauses during incompatible modes. A detected resize disables projection until reattachment. The emulator can normalize printed spaces and erased blanks. Selection, reflow and extension-specific state can differ between clients. Input and focus changes keep delivery reliable for 300 ms. An external resize that produces no attach, resize frame or subscribed size event cannot be detected by the helper. Applications requiring exact raw output can set `REFLEX_LINK_BYTES=1` on the dialing helper to force v1.

This is a screen model for compatible active paints. It cannot recover arbitrary terminal state after a connection is destroyed. A fresh attachment relies on hc replay. Screen updates can supersede one another across datagram loss, while the initial baseline, commands, queries and barriers still depend on reliable delivery.

## V6 loopback measurements

Median IP bytes across three two-second Linux loopback runs, including both
directions and transport headers. The fixture draws 28 rows at 60 Hz on a
110 × 34 terminal. The first workload changes a build counter. The second
also rotates the repeating letters on rows 4, 9, 15 and 22. These counts
exclude setup, VPN overhead and the browser hop.

| Workload | V5 | V6 | V6 paints delivered |
| --- | ---: | ---: | ---: |
| Counter | 12,983 | 12,720 | 120/120 |
| Counter and four changing rows | 62,214 | 30,599 | 120/120 |

V6 batch `20261213-185012-zjohsy` saved about 51% on the four-row case.
Packet count stayed near 207. One run had a 58.7 ms gap between reads.
These measurements establish byte savings, not a latency improvement.
The earlier comparison measured 21,040 bytes for compressed OpenSSH and
27,555 for Mosh on that workload. The older payload-only results below
use a different counter.

## Reproduce the comparison

Use a disposable Linux VM with Rust, Python 3, OpenSSH server, Mosh and a UTF-8 locale. Run `python3 scripts/bench-terminal-links.py build/reflex-link` as root only in that isolated VM. It starts a temporary loopback SSH server and uses a synthetic framed hc peer. The workload redraws 28 rows at 60 Hz for 120 frames, changing one counter. The test checks the final marker. It does not measure presentation latency, all terminal cells or real app throughput.

| Transport | Downstream median bytes | Upstream median bytes |
| --- | ---: | ---: |
| OpenSSH | 342,292 | 108 |
| OpenSSH with compression | 8,524 | 108 |
| Mosh | 9,834 | 1,430 |
| Reflex Link v4 default | 4,561 | 2,349 |
| Reflex Link v4 low data | 2,184 | 867 |
| Reflex Link v4 with MTU discovery | 7,568 | 6,691 |

Three runs in batch `20261213-172139-tlbmj0` counted transport payloads after the ready marker through 150 ms beyond the final marker. TCP ACKs and IP/TCP/UDP headers are outside the meter. QUIC ACKs are inside UDP payloads. The Reflex fixture attaches a writable terminal with a 110 by 34 grid. It includes v3 state receipts but does not model an hc consumer returning ordinary credit. Default v4 delivered all 120 paints in each run. Low data delivered 28, coalescing intermediate paints. The median upstream datagram counts were 74 for default Reflex, 26 for low data and 21 for Mosh. With MTU discovery enabled, upstream datagrams larger than 1,200 bytes accounted for 4,280 bytes in all three runs. This is startup overhead on a short session. The fixture counts synchronized updates reaching hc, not GPU presentation. Append `--reflex-only` to measure just Reflex without starting sshd or Mosh.

With the previous emulator and batching changes, v3 measured 8,919 down and 6,717 up in batch `20261213-165918-t5phr5`. The initial v3 measured 9,865 down and 7,105 up in batch `20261213-164217-lulei4`. A separate receipt experiment (`20261213-164642-zgxgou`) measured 7,053 bytes up with the original timer, 6,704 with larger batches and 6,088 with receipts disabled and credit artificially refunded. That last configuration is only a diagnostic. Dropping applied receipts in production would break flow control. Batch `20261213-171554-dfcle6` compared full-rate receipt schedules without path probing. The 18/22 ms schedule used 3,533 bytes up and the default 36/128 ms schedule used 2,349.

For a cross-emulator check, set `REFLEX_VT_TRACE=/tmp/trace.json` when running `cargo test --locked terminal_trace` in `link/`. Then run `bun run tests/check-link-vt.ts /tmp/trace.json` in `daemon/` with its dependencies installed. This checks the decoded updates against a directly fed xterm and a viewer that misses intermediate generations. It compares visible cells, attributes, wrap flags and cursor position, normalizing blanks and the right-margin cursor.

An earlier v2 comparison in batch `20261213-154732-yyl4cx` measured 8,906 bytes downstream and 6,145 upstream. Its synthetic peer omitted the attach request, so that fixture cannot exercise the v3 screen model.

Run `cargo test --locked` in `link/`, then run `python3 scripts/test-relay-path.py build/reflex-link` and `python3 scripts/test-machine-link.py build/reflex-link` from the repository root. The first script uses a fake peer, and the second requires installed hc. On Linux, run `python3 link/tests/roaming.py build/reflex-link` to change the live UDP address and port twice, lose a packet at each handoff and verify ordered delivery on the original session. This models NAT rebinding. Provider policies, Wi-Fi to cellular radio transitions and device render latency require field checks.

## Comparing Rex and Reflex Link

[Rex's public API](https://www.superlogical.com/rex/docs/reference/api) describes a ticket for each terminal data connection. An [archived server API, revision 19](https://github.com/kivlor/rex-start/blob/8a9d30603394e38221f3446cf3304e04eabe3e49/docs/API-rev19.md#data-connections) specifies the following behavior for that version. This describes the public interface. The shipping native clients may use additional transports or optimizations.

| Operation | Rex public terminal stream | Reflex Link v5 |
| --- | --- | --- |
| Attach | Ghostty snapshot, then program output and in-band metadata such as size and theme | hc replay over a reliable lane, plus a sender-side emulator on supported attachments |
| Input | Control connection separate from output | Ordered input with sequencing and duplicate suppression |
| Missed output | Continue the stream at an exact consumed byte offset with a rotating token, within a 60-second retention window in revision 19 | Skip missing compatible paints within an epoch. Deliver the latest pending state reliably at a barrier or after quiet |
| New connection | Resume when retained, otherwise request another snapshot | Per-lane resume on machine links, parser offsets or a retained checkpoint in browsers, hc replay on a cache miss |

The distinction is what has to arrive for the next update to make sense. In an ordered terminal stream, an earlier escape can change how every subsequent byte is interpreted. A retained offset lets a client continue even halfway through an escape if it kept the parser alive. A cumulative grid edit instead describes all changes since a known baseline. It can supersede a lost edit. A query, bell or clipboard write cannot be recovered from a picture of the resulting cells, so Reflex keeps those operations ordered.

[Rex documents direct UDP and relayed connectivity](https://www.superlogical.com/rex/docs/security/privacy). That alone does not establish which terminal updates can be skipped. The [changelog](https://www.superlogical.com/rex/changelog) reports terminal compression for compatible peers, so the older API's uncompressed data channel description should not be generalized to current builds. There is no Rex throughput or latency measurement in the table above.
