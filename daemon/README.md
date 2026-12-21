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
REFLEX_TEST_BIN="$PWD/build/reflexd" python3 scripts/test-core-daemon.py
bun scripts/test-media-stream.ts
sh scripts/test-native-observer.sh
```

The Core test uses an isolated socket, Pi home and project. It checks both
automatic recovery and manual resume after the foreground process is lost.
The native observer check requires a Swift release build.

Build the web assets before running the browser checks. These use the
Rust adapter in `native/examples` with a synthetic terminal.

```sh
(cd frontend && bun install --frozen-lockfile && bun run build)
(cd daemon && bun install --frozen-lockfile && bun test tests)
uv run --with playwright python scripts/test-mobile-link.py
uv run --with playwright python scripts/test-spinner-link.py
uv run --with playwright --with aioquic==1.3.0 --with websockets==15.0.1 python scripts/test-quic-link.py
```

Install the matching Playwright Chromium and WebKit browsers first.

## Scope of the experiment

- Active terminal owners use a lossless byte stream with compression and
  batching. Passive views can use screen diffs. The old shared observer
  pool and active grid optimization have no Rust equivalent yet.
- Incomplete permission previews and Codex terminal prompts can require
  manual review. Hook decisions and stale-answer checks run in Rust.
- Remote hosts without Reflex still use transport helpers. The permission
  bridge collects local context through Python, the feed relays socket
  requests through Python, and desktop setup uses shell scripts. The CUA
  driver and its worker remain separate programs.
- The former Bun implementation and its internal test and benchmark
  harnesses are available at revision `7907070`. The Rust tests cover
  native behavior directly. Their passing count does not establish parity
  with every old law, benchmark or device configuration.
