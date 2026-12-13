# Terminal streaming

Reflex has two independent connection settings. Neither changes the running program or replaces its PTY.

## Direct machine connection

See [Reflex Link](reflex-link.md) for invitations, outbound-only paths, wire records, and the OpenSSH and Mosh benchmark.

A paired route tries Reflex Link first. The local core passes its normal machine traffic to the bundled helper. The remote helper listens on an explicit UDP address and runs a fixed `hc connect` for one session. This works without a running SSH server once the route is paired and the remote core is installed. A peer with access to this session can run programs as the serving user. Pair only trusted devices.

Both machines need Reflex Link. The Mac app builds it with Go 1.26 or later. On a Linux sandbox build it with `(cd link && CGO_ENABLED=0 go build -o "$HOME/.local/bin/reflex-link" .)` and use `reflex-link` wherever the examples say `reflex link`. Choose an address reachable directly from the client, such as a private network address. A provider that exposes only an SSH gateway needs an additional UDP route for this to work.

1. Run `reflex link init` on each machine. It prints a public certificate. Exchange and verify those strings through an independently trusted channel. Keep each machine's private `~/.reflex/link/identity.json` local.
2. On the remote machine run `reflex link allow laptop CLIENT_CERT`, then `reflex link serve 192.0.2.10:47825`. Replace the address with the remote machine's actual interface address. Keep the listener under a supervisor as the intended user with hc on PATH.
3. On the client run `reflex link pair mini 192.0.2.10:47825 SERVER_CERT`, then `reflex link probe mini`. Use the exact SSH target including any user prefix, or `instabox-m_...` or `boat-bx_...` for a provider machine. For a named hc session, append its name to both serve and probe.
4. Add the target with **Prefer Reflex Link with SSH fallback** enabled. Existing machine registrations using the bundled reflex-stream wrapper pick up the pairing on reconnect. Plain SSH registrations still need to be migrated. New provider provisioning and administrative shell commands may still use the provider CLI or SSH.

Pairing refuses to overwrite files. Stop the listener before removing a revoked peer's file from `allowed/`, then restart to reload trust. To replace an endpoint, move its file out of `routes/` and pair again. Certificates last three years. Rotate before expiration.

The negotiated `reflex-hc/5`, `reflex-hc/4`, `reflex-hc/3`, `reflex-hc/2` or legacy `reflex-hc/1` protocol pins each peer certificate in addition to normal mutual TLS verification. The client sends a session name and waits up to 1.8 seconds for READY before committing. A probe stops there. Only a commit starts a child and consumes stdin. Unreachable routes and busy listeners can use the existing transport. Certificate errors and wrong sessions fail closed. V5 adds [per-lane graphics caching](reflex-link.md#v5-terminal-graphics). V4 and V5 can replace a lost connection while both helpers retain the attachment and all reliable stream positions agree. See [connection replacement](reflex-link.md#v4-connection-replacement). Older versions end the attachment on disconnect. A fresh connection can take the fallback path. Never replay commands whose delivery is uncertain.

Channel zero and client input each retain their order on a bidirectional QUIC stream. Eight independent output streams carry complete hc frames by channel number. Each output frame waits for earlier RPCs. A new attach reply waits for older data and close on its assigned lane. The receiver writes whole frames to the core and preserves byte credit. Only recognized terminal DATA can use independent DEFLATE blocks. Files, control and input remain literal. Frames are limited to 16 MiB. Channels sharing a lane, the core pipes, bounded queues and shared network congestion can still impose backpressure. A full UDP outage pauses delivery until recovery or the 12-second idle timeout.

Run `cd link && go test ./...` for loss and channel-reuse coverage. From the repository root run `python3 scripts/test-machine-link.py build/reflex-link` with hc installed for an isolated machine registration, real remote execution, rejected peer tests and an SSH tripwire.

## SSH fallback

Compression is on by default when adding a compatible SSH alias in Settings → Machines or creating a new Instabox or Boat machine through Reflex. Existing registrations stay unchanged. Uncheck **Prefer Reflex Link with SSH fallback** or use `REFLEX_STREAM=raw reflex machine new` for a direct connection. Use an SSH config alias for nonstandard ports or IPv6 addresses.

The saved route falls back to the original transport if the app helper is missing or local Python 3 with zlib is unavailable. A small remote encoder travels in the command. It executes the requested shell command once, passes stdin and stderr through unchanged and leaves no installed files. A remote without Python 3 or zlib returns `RS2R` followed by the original bytes. A broken stream fails closed without trying the remote command again.

The local decoder ships its matching encoder over SSH for each connection. The encoder recognizes framed hc hello and terminal attach replies. All hc frames, including their channel numbers, lengths and byte credit, are restored in order. Control, files and unknown channels stay literal.

After `RS2Z`, the first byte distinguishes the following records.

| Lead byte | Meaning |
| --- | --- |
| `00` | Big-endian uint32 length including this lead byte in the length field, then literal bytes. Zero terminates the stream. |
| `80` | Same length field with bit 31 set, then a big-endian channel id and compressed content. A channel id alone clears all its history. |
| `20–3f` | Store and emit a tiny terminal DATA frame. The low five bits select a slot. The next fields are a big-endian channel id, a one-byte payload length and the payload. |
| `40–5f` | Replay the exact frame in the selected slot. |
| `60–7f` | Store and emit an edit in the selected slot. Four bytes give the base slot, preserved prefix and suffix lengths, and literal length. Append that many literal bytes between the two preserved ranges. |

Larger updates use DEFLATE or a `D` edit with a prefix, suffix and Adler-32 check against the reconstructed bytes. The dictionary is bounded to 32 KiB per terminal across up to 64 terminals. The normal threshold is 256 bytes, raised to 1,024 on likely local networks. Low savings trigger a temporary backoff.

Tiny frames are a separate path for 12–255 byte ANSI updates containing a recognized spinner character. The encoder assembles a split hc header and candidate payload before choosing a representation. It never waits for a following frame. It searches only the same terminal's history, up to ten slots per channel and 32 total, evicting from the largest cache first under contention. Close and channel reuse clear history. Repetition may be observable through compressed sizes. Use the direct route for sensitive workloads.

## Phone connection

Select **Connection → Terminal stream** in web settings and reopen the terminal. Query parameters `?stream=single`, `?stream=bytes` and `?stream=raw` override the saved mode for one page.

- **Auto** is the default. Visible observers can use a second authenticated WebSocket for screen updates. Active viewers can receive ordered changed spans for complete, reset-delimited alternate-screen redraws with absolute row addressing. The active viewer keeps its real input channel. Unsupported output and primary buffers get ordered PTY bytes. Compatible alternate-screen observers share a headless xterm when the pane, dimensions, display facts and core match. Each viewer tracks its own outstanding updates. Unsupported controls such as mouse tracking, OSC 8 links, inline graphics and cursor styling select the byte path. Returning to the shell or losing compatibility after a snapshot requests a fresh paint before detaching the observer. If that fails, the browser reconnects.
- **Single** keeps projection and flow control on one WebSocket. Use it to compare performance or avoid a second handshake. The earlier `?stream=split` setting now selects Auto.
- **Bytes** bypasses projection while retaining compression and flow control. Use it if a TUI depends on unusual controls, complex glyph widths or exact emulator behavior. A grid snapshot cannot represent every side effect or restore previous scrollback.
- **Raw** requests the original unframed WebSocket stream. Legacy herdr and older clients keep that format.

Auto and Single track the cost of visible patches separately for each observer. After at least 120 patches, Reflex switches that observer to Bytes if uncompressed patch payloads exceed the original PTY bytes by both 25% and 8 KiB or more. Reflex samples at most 480 patches and starts a new sample on a snapshot or background delivery. Both counts exclude headers and gzip. Visibility changes reset the sample even when a hidden tab receives no paints. A switch requires one fresh replay and holds until the socket reconnects. Short bursts and compressible raw input can still favor Bytes.

### Active browser recovery

The daemon tracks printable ASCII cells, their SGR styling and cursor position across bounded, synchronized alternate-screen paints. It joins writes within the normal output batch. Absolute cursor moves, overlapping edits and default-background erases can all contribute to one update. A complete screen erase establishes the baseline for recovery. Until that point, Reflex can shorten known text spans but cannot replace the screen.

For a hidden viewer or one with four outstanding packets, the daemon can retain the latest compatible state and release the original PTY credits. It sends one replacement screen on recovery or before forwarding an ordered event such as a terminal query. Repairs clear the alternate buffer and restore the cursor without resetting the emulator or switching buffers. Unsupported modes, wrapping, complex text, incomplete batches and size changes end projection for the attachment. This browser model runs independently of the [v3 source-side VT model](reflex-link.md#v3-screen-synchronization). V3 can also supersede paints before they cross the machine link. Other interactive output stays ordered.

Typing predictions learn from confirmed terminal cells. A silent probe on each eligible new burst can pick up changes in delay even while a previous fast estimate is fresh. The estimate includes variation in echo time, expires after ten seconds, and caps the Enter overlay at 1.2 seconds and unconfirmed text at 2.4 seconds.

## Mac observers

When a Mac window follows another viewer’s grid, it opens an authenticated `/ws/observe` connection to its loopback daemon. This endpoint always requests a passive core attachment. It ignores user input, resize, takeover and terminal replies. The app keeps the interactive CoreLink for keys, focus and sizing. Active windows and own-size repaints use the original terminal bytes so programs can still receive query responses.

The native client requests uncompressed screen-v1 packets locally. It acknowledges after SwiftTerm parses each paint, checks side bases, restores the authoritative spinner glyph before new output, and clears SwiftTerm’s retained alternate rows before full snapshots. Motion follows the Mac Reduce Motion setting. The app falls back to the direct core observer when the daemon is unavailable, the grid exceeds 400 × 200, or the first paint takes 15 seconds. Set `REFLEX_NATIVE_OBSERVER=0` in the app environment to force the direct observer.

Direct SwiftTerm writes normally batch at 60 Hz focused, 20 Hz visible in the background and 5 Hz occluded. First paints, stream end and 64 KiB batches bypass the delay. Focus and input drain the pending batch and accelerate delivery for 300 ms. The remote machine connection remains a separate hop. A native follower can still receive data on both its control and observer streams.

## Phone wire format

The client requests `stream=screen-v1` (Auto and Single) or `stream=v1` (Bytes) on `/ws/term`. It decodes packets after the server announces version 1. The nine-byte header carries a kind (0 original bytes, 1 snapshot, 2 patch, 3 negotiated row repair), a little-endian uint32 id and a little-endian uint32 base id (zero except for patches). With `codec=gzip`, bit 7 of the kind marks an independently compressed payload. Only terminal output of at least 512 bytes is considered and only smaller results are used. Server-wide WebSocket compression stays off.

Raw writes normally batch for up to 4 ms or 32 KiB. When gzip is negotiated and an ACK is outstanding, repeated writes matching the same ANSI spinner envelope can accumulate up to the batch limit. The next different output, including a typed echo, schedules a flush even without an ACK. These writes are always delivered in full. After xterm parses them, the browser sends cumulative `{"type":"applied","id":N}` acknowledgments. The daemon returns the consumed byte count to hc. Mismatched patches on the primary socket request `{"type":"resync"}`. Scheduled updates target up to 60 Hz, slowing as parser RTT rises. The server pauses observer updates at six outstanding packets, at 8 KiB of outstanding uncompressed screen data including headers, or while the socket reports backpressure. One packet can cross the byte threshold. A parser acknowledgment taking 200 ms or longer reduces the window to one until a sample at or below 120 ms. During interaction one extra primary paint can carry a new update when the socket and byte budget permit. The server keeps parsing and samples the newest grid on drain or acknowledgment. After five seconds with a full window and pending changes, the server slows to a 250 ms interval and sends a single recovery snapshot. It waits for acknowledgment before continuing. An ACK from before recovery can still return earlier raw credit. Only an ACK for the new snapshot resumes painting. Hidden observers stop sampling. Visible byte and screen streams with outstanding packets and no ACK progress for 30 seconds reconnect.

## Separate observer connection

Auto advertises `visibility.split` and `visibility.repair`. A visible observer with a projected screen can receive a single-use `paint` ticket after replay. An observer with a slow parser acknowledgment stays on one socket until latency improves. The browser connects to `/ws/term?paint=1` with the usual authentication and origin checks and sends the ticket as the first message. The ticket and the unbound socket each expire after 15 seconds. The socket belongs to one observer and one replay. Older servers ignore these capabilities. A failed handshake leaves the existing connection usable.

The primary socket carries input, raw bytes, snapshots, repairs, acknowledgments and session control. Only a chain of projected patches and its motion hints can move to the second socket. The chain starts after all preceding primary packets have been acknowledged. Each socket decodes in order independently. The browser ignores side patches from a previous socket or with a stale base, including after asynchronous decompression.

The side socket sends one patch and waits for its acknowledgment. After a sample under 100 ms it can pipeline up to four patches. The age threshold is 1.5 times the smoothed acknowledgment time, clamped to 20–80 ms. It pauses when the oldest packet reaches this threshold, the unacknowledged packets total at least 1,024 bytes after compression, the socket is buffered or the user interacts. These are per-observer scheduling thresholds. A single patch can cross the byte threshold. Both sockets may still share one proxy or tunnel queue.

On interaction, the deadline for an outstanding side paint is 1.5 times the smoothed acknowledgment time, clamped to 120–350 ms since transmission, with at least 16 ms from input. If it still blocks progress, the daemon retires the side socket for that replay and sends one primary recovery packet. A dropped socket or five seconds without acknowledgment of the oldest side paint also triggers recovery.

For negotiated kind 3, the daemon tracks the rows changed by each unacknowledged side patch. It clears and rewrites the union of those rows and any newly changed rows, then restores the cursor and modes. This works even when a row changed and reverted and only a prefix reached the browser. The new id replaces the previous base. Missing coverage, wrapped lines or a client resync require a full snapshot. The server can upgrade one pending repair to a snapshot, then waits for an acknowledgment. Only projected updates can be superseded. Active PTY bytes, SSH, native Mac rendering and provider tunnels keep their existing ordering.

## HTTP/3 terminal relay

The relay is an opt-in browser transport for installations with a secure browser origin, a certificate trusted by that browser and a directly reachable UDP port. Without a relay, Auto uses WebSockets. The app bundles `scripts/reflex-quic.py`. Running it requires uv and Python 3.11 or newer. The script pins aioquic and websockets.

1. Configure the daemon with `REFLEX_QUIC_URL=https://terminal.example.org:47824/paint`, substituting the relay hostname. The relay and browser UI may have different origins.
2. Run the relay on the daemon host with `REFLEX_TOKEN` set to the same secret as the daemon in the service environment. Keep the token and TLS key out of command arguments and logs. Supply the exact browser origin, certificate chain and key. The default UDP bind address is loopback. Use an address reachable by the intended viewers.
3. Run the relay under a service supervisor and restart it after certificate or token rotation. The daemon must accept the relay connection on loopback. A TCP-only reverse proxy cannot serve the UDP endpoint.

```sh
uv run --script scripts/reflex-quic.py --bind 192.0.2.10 --port 47824 \
  --local-port 47823 --origin https://terminal.example.org \
  --cert /path/to/fullchain.pem --key /path/to/privkey.pem
```

With a configured relay, secure browsers supporting WebTransport try HTTP/3 first. A normal authenticated POST to `/ws/term` mints a single-use ticket for the requested pane and geometry. The relay checks the exact Origin and redeems the ticket within 15 seconds over a loopback WebSocket. The relay uses its own configured token for the loopback connection. The browser sends only the ticket to the relay. The browser accepts input after the relay signals readiness. Two reliable QUIC streams then carry input, acknowledgments, byte output, snapshots and repairs. Active terminals need no remote TCP connection for these messages. The daemon issues single-use renewal tickets over the live primary connection. Each lasts 40 seconds and the browser uses it for at most 30 seconds. A matching pane, geometry and stream can reconnect while HTTP is stalled. An expired or rejected renewal gets one fresh setup attempt. Initial page load, fresh tickets and other UI services can still depend on HTTPS over TCP.

New core viewers negotiate numbered input and key messages. The daemon serializes dispatch, ignores duplicate sequence numbers, rejects gaps and remembers dispatch counters for 30 seconds after close. Reconnects check the previous counter and warn on uncertainty. A receipt confirms dispatch to the local backend. It cannot prove execution on the remote PTY. The browser does not retransmit uncertain keystrokes.

Ticket acquisition and WebTransport setup each have a 1.8-second deadline before WebSocket fallback. Once connected, two-second heartbeats detect a silent path after eight seconds without a response. The controller reconnects with a 30-second cooldown on primary QUIC retries. It never replays unconfirmed input. The separate paint connection uses its own capability and can independently fall back to WebSocket.

Patches and motion hints up to 1,000 bytes and within the negotiated limit use QUIC datagrams. Larger paints use a reliable unidirectional stream. The side window pauses at 1,000 outstanding bytes for this transport. A lost datagram can invalidate dependent deltas. The daemon sends a primary repair or snapshot after four times the smoothed acknowledgment time, clamped to 300–1,500 ms. Input can trigger earlier recovery. Successful side acknowledgments reset the failure count. Three consecutive failed chains, a blocked bridge or a dead relay retire the side path. Input and authoritative recovery still require the primary connection. An outage affecting both paths delays confirmation.

## Replaceable motion

Projected observers can discard intermediate grid states. The machine link can also suppress a narrowly defined class of alternate-screen repaints. A single addressed spinner cell with an unchanged cursor and modes may wait for an outstanding paint. New output is compared with the last transmitted grid, so the final glyph and a changed prompt travel together. Input, keys and scrolling interrupt this wait and accelerate display scheduling for 300 ms.

A visible browser with motion enabled requests local playback through `visibility.motion`. After two matching cycles, a `motion` message identifies the base packet, glyph sequence and period. The browser substitutes only the glyph in a validated server-generated patch. Predictions have no packet id or ACK. They expire within 1.2 seconds, restore the authoritative patch before the next write, and stop on input, blur, replay or disconnect. A checkpoint sends any remaining change. Legacy clients keep receiving normal paints.

On SSH and WebSocket fallback routes, queued TCP data cannot be overtaken. The relay sends a reference for each recurring frame, so lower application byte counts do not guarantee fewer SSH packets.

## Reproduce measurements

```sh
MEASURE_MS=5000 bun scripts/measure-stream.ts t1 t2
python3 scripts/test-reflex-stream.py
python3 scripts/bench-spinner.py
uv run --with playwright python scripts/test-spinner-link.py
uv run --with playwright python scripts/test-mobile-spin.py  # requires Playwright Chromium
uv run --with aioquic==1.3.0 scripts/bench-stream-quic.py
```

The `rate-auto`, `rate-warm` and `rate-single` cases place all downstream WebSocket messages in one simulated queue. After 1.5 seconds offline it drains at 1,000 application bytes per second. A burst changes five rows over twelve frames while styled rows remain unchanged. Input is queued 850 ms into the outage. The test measures time from connectivity returning until the echoed input appears in xterm. The warm case first acknowledges a side patch on the unconstrained link. The fixture counts already queued bytes even if their socket subsequently closes.

The browser fixture also holds binary frames for 1.5 seconds starting at the first patch. It sends input 400 ms into the stall and measures time from input to the synthetic PTY echo in xterm. It compares a single connection, a stalled paint socket, a disconnected paint socket and a stall shared by both sockets. The early-input case sends input about 10 ms into a one-patch stall. These cases inject delivery delays in the browser and do not throttle throughput.

The spinner fixture emits six synthetic redraws per second and checks each restored hc frame before sending the next. The browser fixture drives Chromium and WebKit over loopback. It queues traffic for 1.5 seconds and paces downstream WebSocket application data at 1,000 bytes per second. A synthetic PTY echoes `wait`. It measures the first animation frame with a local overlay separately from the confirmed xterm text after recovery. The baseline disables gzip and the associated active batching. The idle run omits redraws. These are controlled tests, excluding transport headers and cellular radio behavior.

The observer reports aggregate counters only. It separates the first 250 ms of attach traffic and estimates a continuous DEFLATE baseline on subsequent PTY chunks. It does not simulate the RS2 record codec. This excludes hc framing, encryption, and actual network overhead.

The QUIC outage fixture separates a reliable input and reply stream from disposable, generation-numbered visual updates. It compares ordered delivery to datagrams across a 1.5-second black hole and 2% seeded recovery loss. Its link is not rate limited. The QUIC experiment runs entirely in memory with a fixed 80 ms RTT and seeded packet loss. It compares ordered QUIC stream delivery to independent datagrams with one 512-byte update per tick at 60 Hz. At 0%, 1% and 5% loss, p95 screen age was 50/83/150 ms for ordered delivery and 50/50/83 ms for datagrams in one run. This experiment does not model congestion from large snapshots, fragmentation, patch dependencies or provider UDP availability. The relay above carries actual observer paints. It keeps input on the primary WebSocket.

## Check for rendering artifacts

With daemon dependencies and Playwright Chromium and WebKit installed, run from the repository root.

```sh
export SUPERCOMPUTER_OUTPUT_DIR="${SUPERCOMPUTER_OUTPUT_DIR:-$(mktemp -d)}"
(cd daemon && STRESS_FRAMES=2000 STRESS_TRACE="$SUPERCOMPUTER_OUTPUT_DIR/render.json" bun run tests/stress-stream.ts)
uv run --with playwright --with pillow python scripts/test-stream-pixels.py
BROWSER=webkit uv run --with playwright --with pillow python scripts/test-stream-pixels.py
BROWSER=webkit uv run --with playwright python scripts/test-mobile-spin.py
uv run --with playwright python scripts/test-mobile-link.py
```

The seeded test splits synthetic PTY output into 1–29 byte pieces and checks projected frames against an independently fed xterm at four sizes. It forces a display tick per frame and periodic full resyncs. The browser test samples the first 40 frames per size using Chromium DOM, software WebGL and WebKit DOM. It also verifies the selected text of a URL spanning multiple rows and saves differing screenshots in the output directory. These tests check rendering fidelity. The raw counts exclude compression and packet headers. The `inputWire` and `patchWire` estimates include the nine-byte header and the production gzip policy, assuming one packet per nonempty frame. This forced-paint test intentionally bypasses Auto pacing and cost-based fallback. On the 8,000-frame mixed workload, the estimated projected total dropped from 2,242,766 to 1,988,335 bytes. Original packets totaled 1,159,435 bytes. Plain and styled rows can send changed spans, including wide glyphs. Detached continuation cells still use whole-row reconstruction. Long runs of spaces and block characters use REP.

The mobile link test runs a loopback Bun WebSocket server with a synthetic terminal, delayed acknowledgments, 800 ms pauses and two abrupt TCP disconnects. It verifies that Chromium and WebKit reconnect and paint the final session's text, colors and wide glyphs without stale rows.

### Physical phone verification

Use a disposable pane on an iPhone over a trusted Reflex connection. In Safari, watch a changing numbered counter surrounded by styled text and a long URL. Move from Wi-Fi to cellular, background Safari, rotate the phone and foreground it again. Confirm the final counter agrees with the host, the wrapped URL copies intact, and taking control accepts input exactly once. Repeat in Bytes mode for comparison. Record iOS version, connectivity changes and the observed recovery time. Browser emulation cannot validate the radio handoff or device GPU.

### Measuring frame encoding

Run `bun run tests/bench-paint.ts` from `daemon` to time snapshot creation and delta encoding after parsing finishes. It measures the middle and 95th percentile of 200 frames after 20 warmups at each size. Both workloads change a counter on styled text. The dense workload also rewrites the background. Use the same worker for comparisons. The timing excludes xterm parsing, compression, network transfer and browser paint.

Set `STRESS_SEED` to vary the randomized rendering workload. The original seed is 333857. To reproduce the split alternate-screen entry case use `STRESS_SEED=17`.

## What the streaming laws cover

Run `bun run laws` from `daemon`. The terminal streaming entries in `laws/stream.ts` check the following with gdp-wired.

- The byte fallback requires a sufficient sample and both cost thresholds.
- A side chain requires a bound socket and no outstanding primary dependencies. The side window pauses under pressure, while the first paint can start immediately.
- A partial repair requires negotiation, pending side updates, complete row coverage and no wrapped lines.
- The slow-link reserve requires a fresh update during interaction with exactly one outstanding primary paint. A recognized spinner tick cannot consume that slot.
- A synchronized redraw records its first start time, ignores repeated starts and releases on end.
- A raw write cannot use the direct path while an earlier parser callback is queued.
- Scheduling respects visibility, readiness, pending changes, an existing timer and the six-frame window. An active viewer blocked on that window schedules recovery. While its recovery snapshot is outstanding, the scheduler arms neither a second probe nor a delta.

The runner checks counterexamples for broken versions of these rules. It compares the production helpers with every Boolean combination for routing and scheduling, and with generated sequences for the timer. The proofs apply to the modeled decisions. Parser behavior, callback ordering and pixels still need the integration tests above.

## Delayed delivery

Run `bun run tests/stress-stall.ts` from `daemon` to exercise the five-second probe and 30-second disconnect with real timers.

Run `bun run tests/stress-latency.ts` from `daemon`. This drives the production terminal session and xterm parser with 120 updates, independently delayed data and acknowledgments, and a 400 ms stall on the eighth packet. It checks ordering, base IDs, the six-packet projection limit and convergence to the last counter. The synthetic link preserves TCP ordering. It does not model congestion control, cellular handoffs or physical display latency.

One run measured the following total bytes for terminal packets, including the nine-byte protocol header and negotiated gzip. WebSocket, TLS, control and ACK traffic are excluded. Auto coalesces intermediate frames under pressure, so these numbers reflect both frame pacing and encoding.

| Simulated RTT | Sparse Auto | Sparse Bytes | Redraw Auto | Redraw Bytes |
| --- | ---: | ---: | ---: | ---: |
| 80 ms | 2,615 | 4,485 | 2,804 | 23,737 |
| 250 ms | 1,247 | 4,485 | 1,328 | 23,737 |
| 500 ms | 864 | 4,485 | 915 | 23,737 |

In this run Auto delivered the last update 76–311 ms after it was produced, compared with 57–266 ms for Bytes. The workload changes a counter on a stable background. Applications that already emit compact styled updates can favor Bytes.

## Field regression checks

Run the browser fixture with Bun dependencies installed in `daemon` and Playwright Chromium installed. It launches a disposable loopback daemon fixture, generates an ephemeral certificate and pins it in the test browser only. It checks primary input and recovery without a browser WebSocket, a real HTTP/3 datagram, a large stream, a deliberately discarded received datagram, relay termination and a reconnect with UDP unavailable.

```sh
uv run --with playwright --with aioquic==1.3.0 --with websockets==15.0.1 python scripts/test-quic-link.py
```

After a macOS release build, run `sh scripts/test-native-observer.sh`, `sh scripts/test-observer-paint.sh`, `sh scripts/test-size-ownership.sh` and `sh scripts/test-corelink.sh`. The native observer fixture exercises a real URLSession client and SwiftTerm against a synthetic PTY.

For cellular validation, keep an active shell and a following TUI visible on separate devices. Type a unique short line while moving from Wi-Fi to cellular and back. Check the echoed line and final screen against the controlling device. Repeat with UDP unavailable, then take over and resize. Record confirmation delay, reconnections, duplicate text, stale rows and any size bounce. The automated fixtures do not exercise a cellular radio or live carrier handoff.

### Mobile power and diagnostics

A hidden page stops terminal heartbeat timers, clears typing predictions and releases its screen wake lock. When the browser exposes battery information, an unplugged device at 20% or less also suspends cursor blinking, local motion prediction and the wake lock. Charging or returning above 20% restores normal behavior. The terminal still sends input and processes ordered output.

Run `window.reflexStreamStats()` in the web console while a pane is open. The counters reset when another pane opens. The returned snapshot contains no terminal text, input bytes or tokens.

- Divide `payloadBytes` by `elapsedMs / 1000` for average received binary bytes per second including packet headers and excluding transport overhead. `packets` counts arrivals before decompression.
- `parsed` counts completed tracked parser writes. Divide `parseQueueMs` by that count for average queue and parsing time. GPU presentation is outside this measurement.
- `inputAckMs` measures the first outstanding sequenced input through its cumulative acknowledgment. Actual PTY echo can arrive later. `reconnectMs` measures socket close through replacement open and includes time spent offline or hidden.
- `daemonCpuPercent` measures CPU time across the entire daemon between two heartbeat replies. One busy core is 100%. Unavailable samples remain null. The browser stores these counters in memory only.
