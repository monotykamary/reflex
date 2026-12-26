# Reflex web client

Run these commands in `frontend/` with Bun 1.4+ and Node 24. The app build calls the frontend build automatically.

```sh
bun install --frozen-lockfile
bun run check
```

The check verifies the gdp-wired modifier policy, type-checks the frontend, builds the client, runs component tests and runs React Doctor with telemetry disabled. The browser receives a generated lookup table covering the 15 modifier transitions. After changing the policy, regenerate it with `node laws/modifiers.ts --write` and run the checks again. The proof covers modifier transitions. Pointer timing, chord detection and terminal sequences have separate tests.

The build writes generated files into the daemon's static directory.

| Output | Source |
| --- | --- |
| `web/index.html` | HTML template and React server rendering of `src/App.tsx` |
| `web/reflex-ui.js` | Hydration and React components from `src/main.tsx` |
| `web/keyboard.js` | Standalone Code Keys API for the film tooling and daemon tests |
| `web/app.js` | State, browser events and feed lifecycle from `runtime/app.ts` and `runtime/feed.ts` |
| `web/term.js`, `web/optimistic-echo.js` | xterm integration and local echo |
| `web/voxl-overlay.js`, `web/voxl-audio.js` | Desktop overlay and AudioWorklet entry points |

The daemon serves the generated HTML and scripts directly. Rebuild after changes. For the mobile browser test, use Playwright Chromium or set `CHROME_PATH` to a local Chromium executable.

```sh
bunx playwright-core install chromium
bun run smoke
cd ../daemon
bun install --frozen-lockfile
bun test tests/mobile-voxl.test.ts
```

The smoke test uses a mobile viewport, serves the built assets and intercepts API and WebSocket traffic. It does not require a paired Mac.

## Embedded terminal

Native hosts install the paired origin's HttpOnly `reflex_session` cookie and load `/#terminal/<encoded-pane>`. Encode the entire pane identifier with `encodeURIComponent`, including any slashes. Changing the fragment switches panes. The embedded view opens in observer mode and skips the normal tab bar, composer, feed and desktop requests.

An optional `terminalPrefs` query parameter before the fragment carries URL-encoded JSON. The fields are `appearance`, `theme`, `stream` (auto, single, bytes or raw), `font` (number), `scale` (keyboard height), and the booleans `observer`, `echo`, `haptics`, `preview`, `repeat`, `flicks`, `uppercase` and `dynamicZones`. These preferences live in memory for this document. Keep credentials out of the URL.

The first pane notification signals that the web terminal opened. Subsequent notifications identify the new pane, with an empty pane on close. iOS receives `{pane}` through `webkit.messageHandlers.reflexTerminal`. Android receives the JSON string through `ReflexTerminal.postMessage`. Hardware keyboard input can use `window.reflexTerminalInput(text)`, which returns false when the terminal cannot accept the event.

## Embedded Feed, Desktops and session creation

The same paired cookie and optional `terminalPrefs` apply to these native WebView routes.

| Route | Behavior |
| --- | --- |
| `/?reflexHost=feed#feed` | Opens author terminals in place. Saves the active post, slide, reply text, attachment paths and pinned comment times in the paired origin's WebView storage. |
| `/?reflexHost=desktops#desktops` | Opens Stream and Watch in a same-origin iframe. The host can pass hardware keys to the parent. Android's Share this phone link uses `reflex-app://phone`. |
| `/?reflexHost=new` | Shows New Session and Resume Recent. The optional `profile` query parameter selects a configured harness such as `codex[work]`. |

The host calls `window.reflexHostBack()` to unwind overlays and sessions. The main frame posts `{surface, event, streaming, terminal}` over the terminal bridge. The host can update its navigation on `ready` or `state`, dismiss on `exit`, and select the returned `pane` on `created`. A queued launch waits for the matching receipt. Clear site storage on sign-out or pairing changes.

## Ownership

React hydrates the shell and renders each route inside `#shell`. Page snapshots drive the agent list, filters, keyed feed cards and media, desktop controls, pairing and settings. Motion handles the settings entrance and respects reduced motion. The browser sanitizes formatted HTML fragments such as feed replies before rendering them.

`runtime/app.ts` handles daemon connections, history, delegated events and imperative widgets including the session picker and document reader. The terminal and desktop overlay keep separate browser entry points. React components and keyboard code use strict TypeScript. The classic scripts use `tsconfig.runtime.json`, with implicit parameter types and nullable values allowed during browser API interop.

While the feed is open, surviving IDs retain their order and incoming items append. Reopening or tapping the current subtab adopts the latest ranking. React keys each card by its ID and media identity. Removing or replacing a card retires its players. A playback owner checks the active reel, slide and fullscreen state before starting or advancing media. The Chromium test simulates media events and WebSocket updates, including late events from detached players.

Code Keys mounts through `src/CodeKeys.tsx`. The TypeScript controller owns the key surface and handles pointer capture, repeat timers and callouts. It is disposed when the keyboard unmounts. The layout and encoding functions in `src/keyboard/layout.ts` and the tap model in `src/keyboard/prediction.ts` have no browser runtime dependencies.

## Shared UI decisions

From the repository root, regenerate the Swift and TypeScript response types and the shared session-close and comment timing decisions after changing their Rust sources.

```sh
scripts/contracts.sh --write
cargo run --locked --manifest-path daemon/native/Cargo.toml --example ui -- --write
(cd frontend && node laws/session-close.ts --write && node laws/check-comment-time.ts --write)
frontend/node_modules/.bin/gdp-wired emit frontend/laws/comment-time.ts#commentTime --out frontend/src/comment-time.generated.ts --from any --verify
(cd frontend && bun run laws)
```

The daemon checks the Rust decision tables. The frontend checks generated files and temporal properties across UI events. On macOS, `scripts/prove-comment-time.sh` checks the emitted Swift implementation and a deliberately broken variant.
