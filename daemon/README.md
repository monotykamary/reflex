# reflexd

The executable is built from `native` with Cargo. It serves the bundled web
client and exposes the same HTTP, WebSocket and Unix socket entry points
to Swift, the browser, hooks and CLI tools. There is no TypeScript daemon
or runtime fallback. The web build and workflow compiler still use Bun.

## Building and checking

Run these from `daemon/` with Rust and OpenSSL development headers installed.

```sh
./build.sh check
./build.sh build
```

The first command runs the native gdp-wired checks and the service and
socket tests. The second writes `../build/reflexd`. On macOS the build
links OpenSSL statically. Set `OPENSSL_DIR` if the libraries are outside
the Homebrew prefix. Use `./build.sh linux` on x86-64 Linux.

The [shared rules](policies/README.md) are Rust source. The daemon links
them directly. When they change, regenerate and commit the workflow bridge.
The workflow CLI reports the Rust prover's results and executes the Wasm
export. Its optional user-supplied models still go through gdp-wired's
TypeScript compiler.

## Integration checks

From the repository root after a release build, the macOS checks include

```sh
REFLEX_TEST_HANDOFF=1 REFLEX_TEST_BIN="$PWD/build/reflexd" uv run --with websockets==15.0.1 python scripts/test-core-daemon.py
bun scripts/test-media-stream.ts
sh scripts/test-native-observer.sh
```

The Core test uses an isolated socket, Pi home and project. It checks both
automatic recovery and manual resume after the foreground process is lost.
With REFLEX_TEST_HANDOFF it also uses a synthetic Mac window signal and real PTY to check native reclamation, automatic handoff and rejection of stale phone commands. The native observer check requires a Swift release build.

Build the web assets before running the browser checks. These use the
Rust adapter in `native/examples` with a synthetic terminal.

```sh
(cd frontend && bun install --frozen-lockfile && bun run build)
(cd daemon && bun install --frozen-lockfile && bun test tests)
uv run --with playwright python scripts/test-mobile-link.py
uv run --with playwright python scripts/test-spinner-link.py
scripts/build-tools.sh host streaming
uv run --with playwright python scripts/test-quic-link.py
```

Install the matching Playwright Chromium and WebKit browsers first.

## Migration boundaries

- Active owners have private input channels. Eligible alternate-screen redraws use a compact grid. Unknown sequences or a resize switch to ordered output. Passive viewers of the same pane and geometry share a read-only attachment while its exact replay prefix fits in 2 MiB. New viewers beyond that bound get a fresh attachment.
- Permission decisions, Codex terminal prompts and transcript recovery run in Rust. Incomplete previews that cannot be reconstructed safely require manual review.
- Swift and web clients consume full snapshots on a common WebSocket, with HTTP recovery. The feed revision invalidates the filtered view. Addressed posts and replies also trigger targeted agent delivery independently of open UI connections.
- Rust helpers handle credentials, remote indexing, hook and feed traffic, supervised computer use and terminal transports. The external Cua Driver is a separate binary. The Rust CLI owns command dispatch, machine provisioning, profile setup and session transfers. Remote file operations, service startup and hardware probes use host commands. New routes execute the native streaming binary. Old saved routes can invoke the Python-compatible launcher, which forwards to the same binary.
- Revision `7907070` contains the former Bun implementation and its benchmarks. Native proofs cover the modeled decisions. Integration tests cover real adapters and protocol boundaries. Neither establishes equivalence for every workload or deployment.

### Where the old law groups are checked

| Area from the TypeScript suite | Rust decisions and behavior checks |
| --- | --- |
| Machine lifecycle | `../helpers/src/cli/machine/` (power transitions and Link enrollment), `../helpers/src/cli/supervisor.rs` (native scheduling, idle, renewal, wake and recovery) |
| Resume | `policies/src/lib.rs` (Ownership), `native/src/feed/delivery.rs`, disposable Core restart and resume fixture |
| Undo and inbox | `native/src/state.rs` (Dispatch, Transition, Lifetime), deadline partitioning and stale-menu tests |
| Routing | `native/src/routing.rs` (Select), live targets and uncertainty |
| Permissions | `policies/src/lib.rs`, `native/src/gate/`, `native/tests/gate.rs`, hook installation and restart fixtures |
| Feed | `native/src/feed.rs`, `native/src/feed/`, `native/tests/feed.rs`, including buried handoffs, retries and restart |
| Size and terminal delivery | `native/src/terminal/{stream,grid,paint,observers}.rs`, `../link/src/paint.rs`, native observer and xterm replay fixtures |
| Desktop | `native/src/desktop.rs` (DesktopPolicy), admission in `policies/src/lib.rs` and workflow bridge checks |

The service runs the native state machines that the step proofs check. Each pending dispatch owns a one-shot clock. The pane gate tracks vetoes, duplicate rejections and turn boundaries. Feed receipts, queue bounds and the send budget live in `feed/push.rs`. The desktop lifecycle tracks launch, credentials, viewers, idle ticks, exits and crash backoff. The HTTP middleware checks authentication and cookie origin separately from the desktop upstream checks.

For each interactive socket, `terminal/ownership.rs` models one phone and its competing native viewer. A changed Mac window signal or authoritative grid change can cause a handoff. Query replies and stale size events cannot take ownership. The wire generation belongs to the attachment, so a reconnect starts a new sequence. Clients that omit the generation remain compatible. The side-paint repair clock uses the first unacknowledged sequence and time even if more paints arrive. The active grid accepts only complete synchronized redraws, so it has no timer for partial escape sequences.

These proofs cover the model inputs and transitions. The Core, browser and Link fixtures exercise observation and delivery across process boundaries.
