# Terminal streaming

Reflex has two independent connection settings. Neither changes the running program or replaces its PTY.

## Machine connection

Compression is on by default when adding a compatible SSH alias in Settings → Machines or creating a new Instabox or Boat machine through Reflex. Existing registrations stay unchanged. Uncheck **Compress output over SSH** or use `REFLEX_STREAM=raw reflex machine new` for a direct connection. Use an SSH config alias for nonstandard ports or IPv6 addresses.

The saved route falls back to the original transport if the app helper is missing or local Python 3 with zlib is unavailable. A small remote encoder travels in the command. It executes the requested shell command once, passes stdin and stderr through unchanged and leaves no installed files. A remote without Python 3 or zlib returns `RS2R` followed by the original bytes. A broken stream fails closed without trying the remote command again.

`RS2Z` wraps stdout in records with a big-endian 32-bit length. A zero length ends the stream. A set high bit means the payload starts with the channel id and continues with DEFLATE data. A channel id alone clears that dictionary. The encoder recognizes the framed hc hello and terminal attach replies. It uses a separate dictionary of up to 32 KiB per terminal (at most 64), drops it on close or reuse, and sends unrecognized channels, control messages and file traffic literally. Blocks under 128 bytes and blocks that would expand also pass through literally. The relay reproduces every byte. Compression can reveal repeated data through sizes within the same terminal. Use the direct route for sensitive workloads.

## Phone connection

Select **Connection → Terminal stream** in web settings and reopen the terminal. Query parameters `?stream=bytes` and `?stream=raw` override the saved mode for one page.

- **Auto** is the default. Active viewers and primary buffers get ordered PTY bytes. Compatible alternate-screen observers share a headless xterm when the pane, dimensions, display facts and core match. Each viewer tracks its own outstanding updates. Unsupported controls such as mouse tracking, OSC 8 links, inline graphics and cursor styling select the byte path. Returning to the shell or losing compatibility after a snapshot requests a fresh paint before detaching the observer. If that fails, the browser reconnects.
- **Bytes** bypasses projection while retaining compression and flow control. Use it if a TUI depends on unusual controls, complex glyph widths or exact emulator behavior. A grid snapshot cannot represent every side effect or restore previous scrollback.
- **Raw** requests the original unframed WebSocket stream. Legacy herdr and older clients keep that format.

Auto tracks the cost of visible patches separately for each observer. After at least 120 patches, it switches that observer to Bytes if uncompressed patch payloads exceed the original PTY bytes by both 25% and 8 KiB or more. It samples at most 480 patches and starts a new sample on a snapshot or background delivery. Both counts exclude headers and gzip. Visibility changes reset the sample even when a hidden tab receives no paints. A switch requires one fresh replay and holds until the socket reconnects. Short bursts and compressible raw input can still favor Bytes.

Mac windows batch SwiftTerm writes at up to 60 Hz focused, 20 Hz visible in the background and 5 Hz occluded. Initial paints, stream end and 64 KiB batches bypass the delay.

## Phone wire format

The client requests `stream=screen-v1` (Auto) or `stream=v1` (Bytes) on `/ws/term`. It decodes packets after the server announces version 1. The nine-byte header carries a kind (0 original bytes, 1 snapshot, 2 patch), a little-endian uint32 id and a little-endian uint32 base id (zero except for patches). With `codec=gzip`, bit 7 of the kind marks an independently compressed payload. Only terminal output of at least 512 bytes is considered and only smaller results are used. Server-wide WebSocket compression stays off.

Raw writes batch for up to 4 ms or 32 KiB. After xterm parses them, the browser sends cumulative `{"type":"applied","id":N}` acknowledgments. The daemon returns the consumed byte count to hc. Mismatched patches request `{"type":"resync"}`. Scheduled updates target up to 60 Hz, slowing as parser RTT rises. Up to six dependent screen packets can be outstanding over the ordered connection. When full, the server keeps parsing and samples the newest state once space opens. After five seconds with a full window and pending changes, the server slows to a 250 ms interval and sends a single recovery snapshot. It waits for acknowledgment before continuing. An ACK from before recovery can still return earlier raw credit. Only an ACK for the new snapshot resumes painting. Hidden observers stop sampling. Visible byte and screen streams with outstanding packets and no ACK progress for 30 seconds reconnect.

## Reproduce measurements

```sh
MEASURE_MS=5000 bun scripts/measure-stream.ts t1 t2
python3 scripts/test-reflex-stream.py
uv run --with playwright python scripts/test-mobile-spin.py  # requires Playwright Chromium
uv run --with aioquic==1.3.0 scripts/bench-stream-quic.py
```

The observer reports aggregate counters only. It separates the first 250 ms of attach traffic and estimates a continuous DEFLATE baseline on subsequent PTY chunks. It does not simulate the RS2 record codec. This excludes hc framing, encryption, and actual network overhead.

The QUIC experiment runs entirely in memory with a fixed 80 ms RTT and seeded packet loss. It compares ordered QUIC stream delivery to independent datagrams with one 512-byte update per tick at 60 Hz. At 0%, 1% and 5% loss, p95 screen age was 50/83/150 ms for ordered delivery and 50/50/83 ms for datagrams in one run. This experiment does not model congestion from large snapshots, fragmentation, patch dependencies or provider UDP availability. Production connections still use the existing secure transports.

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
