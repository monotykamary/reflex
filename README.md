<p align="center">
  <a href="https://reflex.farm/">
    <img src="docs/assets/hero.svg" alt="Reflex — Say what. Reflex finds where." width="100%" />
  </a>
</p>

<p align="center">
  <a href="https://github.com/monotykamary/reflex/releases/latest"><strong>Download for Mac</strong></a>
  &nbsp;·&nbsp;
  <a href="https://reflex.farm/">Website</a>
  &nbsp;·&nbsp;
  <a href="https://reflex.farm/docs/">Docs</a>
  &nbsp;·&nbsp;
  <a href="docs/design.md">Design: Meniscus</a>
  &nbsp;·&nbsp;
  <a href="docs/profiles.md">Profiles</a>
  &nbsp;·&nbsp;
  <a href="LICENSE">MIT License</a>
</p>

---

**Reflex** is one place to see, answer, and talk to every coding agent you run — on **this Mac**, your **other Macs**, **cloud sandboxes**, and your **phone** — routed by a fast **System 1** model instead of a chat wrapper.

Inspired by [One](https://getone.one), built with three deliberate principles:

- **Terminal-native, subscription-native.** Your agents (**Claude Code**, **Codex**, **pi**, **pi-fabric**, **agy**, **opencode**, **amp**, **Grok**) keep running in their real TUIs inside [herdr-core](https://herdr.dev/core/), on the plans you already pay for. Reflex never wraps them in an SDK, ACP, or chat API.
- **System 1 routing — never a middleman LLM.** Instead of an LLM rewriting your prompt, Reflex sends typed questions to a System 1 decision model — [TypeSafe Jev](https://typesafe.ai/blog/introducing-system-one-models-and-jev), **Gemini Decision** (`gemini-decision-2`), **OpenAI Decisions** (`gpt-6-luna`), [SubQ Snap](https://docs.subq.ai/), OpenRouter, or Vercel via [jev-fabric](https://github.com/fabric-runtime/jev-fabric) — over candidates it built deterministically. Your words and images arrive **verbatim** in about a second. Reflex decides *where* and *when*; your agents decide *what*.
- **Formally proven core.** The daemon (`reflexd`) is written in TypeScript, compiled into a single native [Bun](https://bun.sh) binary, and its core safety rules are stated as laws and proven with [gdp-wired](https://github.com/monotykamary/gdp-wired).

---

## Quick Start

**Option 1 — Download the signed Mac app**

Grab the latest notarized DMG from [GitHub Releases](https://github.com/monotykamary/reflex/releases/latest) (or [reflex.farm](https://reflex.farm/)), open it, and drag **Reflex** to Applications.

**Option 2 — Build from source**

Requires an **Apple Silicon Mac on macOS 26+**, [Bun](https://bun.sh) 1.4+, and Xcode / Swift 6 with the Metal Toolchain (`xcodebuild -downloadComponent MetalToolchain`).

```sh
scripts/build-app.sh          # builds reflexd, reflex-keys & Reflex.app → build/Reflex.app
open build/Reflex.app
```

The build also compiles the [React mobile client](frontend/README.md). For web-only development or standalone daemon tests, run `cd frontend && bun install --frozen-lockfile && bun run build` first.

On first launch, onboarding walks you through installing `herdr-core`, connecting a System 1 provider (optional), picking project roots, and setting up `⌥⌥` and the edge rail. Everything can be revisited anytime in **Settings → Setup**.

---

## Say What. Reflex Finds Where.

<p align="center">
  <img src="docs/assets/routing.svg" alt="System 1 routing pipeline: Ask bar to candidates to System 1 decision model to herdr-core terminal" width="100%" />
</p>

Double-tap **`⌥` (Option)** anywhere and start typing:

- **Short keywords** instantly search live sessions (most recently used first), earlier conversations, and git repos. Press **`⏎`** to jump straight into a terminal or start a new session in a folder.
- **A sentence or task** becomes a routed request: Reflex ranks live sessions, nested repos, multi-repo parent folders, and earlier conversations, then asks System 1 to score them.
- **Unsure? It asks.** Below the confidence threshold (60%), nothing is sent on its own — Reflex highlights its best guess for you to confirm, and remembers your corrections locally.

| Shortcut / Prefix | What it does |
|---|---|
| `⌥⌥` | Open or hide the Ask bar (unsent drafts stay put until `Esc`) |
| `⏎` / `⌘⏎` | Send in the background / send and open the terminal window |
| `⇧⏎` or `⌥⏎` | Insert a newline in multi-line requests (`Tab` / `⌃N` / `⌃P` pick rows) |
| `/claude`, `/codex`, `/pi`, `/pi-fabric`, `/agy`… | Pick the harness for a new session (`/new` creates a folder, `/folder` picks any folder, `/resume` searches past sessions) |
| `@work`, `@mini`, `@instabox` | Scope search, routing, and new sessions to another Mac or a fresh cloud sandbox |
| Paste or drop images | Supported decision models receive previews while you type. The selected agent receives the original attachments. Disable previews in Settings → Routing → Use images for routing. |

---

## What It Does

### Meniscus Edge Tab, Rail, Feed & Menu Bar
- **Live agent beads** sit on a slim liquid-glass tab at your right screen edge: spinning blue rings for working agents, pulsing amber for questions waiting on you, green for done.
- **Peek cards** bud out next to waiting agents — answer numbered prompts, Claude's multi-select `AskUserQuestion`, and folder-trust menus with **`1` `2` `3`** right from the edge or your phone.
- **Shared Board & Feed** sits above raw terminal chat for both you and your agents across every session, project, and machine:
  - Agents explicitly post decisions, review artifacts, blockers, or handoffs (`reflex post`) and check what is relevant to them (`reflex feed`), while `reflexd` passively surfaces unresolved decisions and media artifacts without duplicating explicit posts.
  - Start a child with `reflex run --bg --name review claude "Review the diff"`. Exits stay quiet. Reach a child by name or pane with `reflex post "Check the parser" --for review`. Use `reflex post "Review complete" --for parent` in the child and `reflex feed --children` in the parent. Direct posts bypass ranking.
  - Your configured System 1 decision model scores discovery posts per recipient (user and each active agent), filtering out chatter. Open the feed for the newest unseen update, with live prompts first. Scroll down for older posts. If a new post arrives while you’re scrolled down, tap the pill at the top to return to the newest posts. Viewing a post for 1.5 seconds marks it read across devices. A new agent reply makes it unread again. Questions, blockers, decisions, and posts with choices stay pending until answered. Choosing an option leaves your answer on the same post. Slide comments keep the thread open.
  - **Inline image & video previews**: local and remote image/video paths (explicit `--media` or inline paths in post bodies) render directly in swipeable carousels with native video playback (`AVKit` on Mac, HTTP `206` Range streaming on phone), quick choices, inline replies delivered back to the author's terminal, and automatic resolution when answered directly in a terminal.
  - **Zero-interrupt agent delivery**: relevant cross-agent posts ride piggyback on hook tool calls (`Claude` / `pi`) and only direct messages wake idle agents.
- **Stopped recovery**: agents lost to a core restart or crash wait under **Stopped** for one-click **Resume**.
- **Prefer a clean edge?** Switch to **Menu Bar mode** in *Settings → Edge & Rail* for live amber/blue counts in the menu bar and no Dock icon unless a terminal is open.
- **Keep awake** prevents idle sleep while agents are working (releasing automatically on low battery).

### Terminal-Native `herdr-core` Windows
- [Terminal streaming](docs/terminal-streaming.md) automatically compresses compatible new machine connections and sends changed rows to phone observers when the terminal supports it.
- Real **SwiftTerm** terminals streaming directly from `herdr-core` — full 24-bit color, Ghostty light/dark themes, Geist Mono, `⌘`-click OSC 8 and wrapped file links, `⌘V` image path pasting, and familiar Ghostty shortcuts (`⌘⌫`, `⇧⏎`, `⌃⏎`, `⌥↑/↓`).
- **Zero-contention multi-viewer sizing**: open the same live terminal on multiple Macs and your phone simultaneously; whichever surface you focus, resize, or type in cleanly owns the size, with zero resize flicker.
- **Seamless updates**: `hc update` restarts `herdr-core` in place without dropping your running agents or windows.

### Permission Guard
**Intent-aligned** approves routine work by default. Two independent checks run in parallel. One examines the command and workspace for serious harm, external changes and runaway cost. The other checks verified instructions for permission and explicit restrictions. A known machine can receive routine task files. Publishing or deploying from it still requires verified authorization for that action and target.

Workflow conventions belong to the agent. Put standing safety constraints under a `## Permission Guard` heading in your global instructions to include them explicitly. The guard also extracts common prohibitions and limits outside that section. Missing transcripts cannot grant external authority. Ambiguous prompts, failed checks and incomplete commands go to you. **Harmless** also requires positive evidence that a command is routine.

The audit log records the separate scores in basis points. To replay the fixed examples against a configured Gemini decision provider, run `REFLEX_LIVE_GATE_REPLAY=1 bun test tests/gate-replay.test.ts` in `daemon`. The replay submits example text for evaluation and never executes the commands.

- Both modes support native hooks for **Claude Code**, **agy**, **pi** / **pi-fabric**, **opencode**, and **Codex**. The TUI watcher handles fallback prompts.
- For Codex, check `/hooks` for the trusted Reflex `PermissionRequest` entry. Current Codex uses `hooks = true` under `[features]`. Reflex profile launches use `--no-daemon` on supported local Codex TUIs so hooks inherit the correct terminal ID. The Codex badge shows the latest recorded decision source when available. Restart the TUI to pick up launcher changes.
- **Deterministic hard-never guardrails** block force-pushes, `git reset --hard`, destructive `rm -rf`, `DROP TABLE`, `terraform destroy`, and Keychain/SSH exfiltration in code *before* a model ever sees them.
- **Scope and safety** come from the requested action, verified user messages and applicable user rules. Your agent handles workflow preferences such as where to run tests. Permission Guard checks the effects of nested commands, including remote commands, for unsafe or unauthorized actions.
- **Overnight away mode** blocks catastrophic commands while parking genuine judgment calls cleanly in your Inbox. Inspect every decision with `reflex permissions`.

### Other Macs, Cloud Sandboxes & Parallel Lanes
- **Other Macs**: add any Mac over SSH in *Settings → Machines* (`hc machine add`). Remote agents, folders, and past sessions merge into your rail, Ask bar, and `/resume`, tagged with the machine name (`@mini`, `@studio`).
- **Move live sessions anywhere**: click the move button in any terminal header to move a live Claude, pi, pi-fabric, or Codex session between Macs or to an [Instabox](https://instabox.sh) / Boat cloud sandbox — conversation, repos, worktrees, and referenced files synced to identical `~` paths.
- **Smart auto-pause**: sandboxes build from your private template snapshot (no secrets inside) and auto-pause after 15 idle minutes (10 minutes for lanes). Waiting questions stay in your rail — answering one wakes the box right where it left off.
- **[Supervised computer use](docs/computer-use.md)** lets agents use `reflex cua` on a Mac, workbench or a fresh `reflex lane new NAME --desktop`. Local and linked Mac sessions start automatically. Watch from your phone and take over in Desktops. Run TypeScript workflows with [verified gdp-wired decisions](docs/computer-use.md#typescript-workflows).
- **Parallel lanes & `reflex files`**: agents can fork an isolated box in seconds (`reflex lane new`), bring branches back (`reflex lane fetch`), and pull missing files from your Mac over `reflex files fetch home`.

### Phone, Remote Desktops & Hardware Passthrough

[Reflex for Android](docs/android.md) can also share your phone screen back to a Mac over Tailscale, with remote input and optional playback audio. [Download the signed APK](https://github.com/monotykamary/reflex/releases/download/v0.1.299/Reflex-Android-Control.apk).

<p align="center">
  <img src="docs/assets/remote-voxl.svg" alt="Phone and voxl remote desktop streaming with camera and microphone passthrough over Tailscale HTTPS" width="100%" />
</p>

Scan a one-time 10-minute QR code (*⋯ → Take Reflex with You*) over private **Tailscale Serve HTTPS** — no App Store install, no third-party relay:

- **Mobile agent control**: answer questions with large tap buttons, manage sessions (including two-step **Close session** from both the Agents list and session menu), and type into an **xterm.js 6.0 WebGL** terminal with **Code Keys** (5-row programmer keyboard) and **Optimistic Echo** for snappy typing over high-latency links.
- **Direct-tab 60 fps desktops (`voxl`)**: stream any of your Macs or Instabox Linux desktops straight from each Mac's own Tailscale HTTPS origin using single-use 60-second bootstrap grants (zero hub hairpinning, survives the hub Mac sleeping). Tuned out of the box to x264 High Profile (`CRF 18`, still paint-over `CRF 12`).
- **Two-way mic & camera passthrough**: **Reflex Camera** ships as a native macOS `CMIOExtension` (`NV12 720p30`) and **Reflex Microphone** provides 48 kHz mono audio through a bundled Core Audio driver — letting you pass your phone's mic and camera straight into macOS Google Meet, Zoom, or FaceTime.
- **Linux desktop inputs** — [Set up camera and microphone passthrough](docs/desktop-media.md) with PipeWire or v4l2loopback for video and PulseAudio for voice. The live stats overlay shows microphone jitter, stalls and dropped frames.
- **Built for mobile & Android Desktop Mode**: compact portrait bottom dock, built-in touchpad mode with automatic text-field virtual keyboard, non-overflowing Mac `⌘`/`⌃` keyboard toggle, and Hold Keys bar (Homerow, modifiers, arrows).

See [Amp in Reflex](docs/amp.md) for local and Orb execution, Guard coverage, and optional single-session imports.

### Harness Profiles & Live Usage (`reflex-keys`)
Keep work and personal subscriptions cleanly separated as named profiles (`claude[work]`, `codex[personal]`, `agy[tom]`) while sharing your repos, SSH, and git config:
- **`reflex-keys`** elects a single lease holder per profile (proven with `gdp-wired`) to refresh rotating OAuth tokens proactively and push fresh access tokens to your other Macs and sandboxes — no more cross-machine logouts.
- Live read-only **5-hour and weekly usage bars** in *Settings → Profiles*. See [docs/profiles.md](docs/profiles.md) for details.

---

## Architecture & Formal Proofs

<p align="center">
  <img src="docs/assets/architecture.svg" alt="Reflex architecture: Swift app and mobile web UI over reflexd pure proven core and backend adapters" width="100%" />
</p>

Pure decision modules (`core.ts`, `route.ts`, `folders.ts`, `feed-policy.ts`, `size-policy.ts`, `voxl-policy.ts`) import **no IO**. Every state transition passes through one actor (`core.step(State, Msg) → (State, dispatches)`), and core safety invariants are checked in `daemon/laws/` with `gdp-wired` (`cd daemon && bun run laws` → `ALL LAWS PROVEN`):

<details>
<summary><strong>Proven invariants (gdp-wired)</strong></summary>

- **Scheduling (`core.ts`)**: `fired_are_ripe`, `kept_are_unripe`, `fire_partitions`, `cancel_removes`, `tick_runs_ripe`, `tick_keeps_unripe`, `enqueue_runs_nothing`, `answer_runs_nothing` — scheduled dispatches run once when due, never after cancellation, and only the clock fires them.
- **Inbox (`core.ts`)**: `new_blocked_agent_asks`, `finished_turn_reports`, `answered_question_clears`.
- **Routing safety (`route.ts`, `folders.ts`)**: `unsure_target_never_acts`, `unsure_folder_never_acts`, `unsure_resume_changes_nothing`, `live_session_beats_resume`, `rank_is_bounded` — when the decision model is unsure Reflex always asks; old sessions never supersede a live fit; candidate lists stay bounded.
- **Shared board & Feed (`feed-policy.ts`)**: no self-delivery, strict passive de-duplication & explicit-post superseding, bounded per-agent queues, zero-interrupt nudging (never interrupts working agents, bounded nudges per turn), and media path allowlisting.
- **Multi-viewer terminal size ownership (`size-policy.ts`)**: read-only repaints and sub-cell layout jitter never steal size ownership from an active viewer.
- **Desktop sidecar & reverse-proxy access (`voxl-policy.ts`)**: enforces auth, same-origin CSRF, valid machine IDs, per-launch secrets, loopback upstreams, and bounded crash backoff.
- **Single-holder OAuth leases (`keys/`)**: prevents concurrent refresh-token collisions across machines.

*Trust boundary*: the laws cover `reflexd`'s pure policy and `reflex-keys`; `herdr-core`, System 1 decision model providers, harnesses, Bun, and the IO shell (`main.ts`) are runtime assumptions verified by integration tests.

</details>

---

## Security & Privacy

- **Authenticated everywhere**: every `/api/*` and WebSocket call requires a bearer token or `HttpOnly; SameSite=Lax` session cookie. The Mac app generates a fresh token per launch; phones pair via a 10-minute one-time QR code (never embedding permanent tokens in URLs), and remote direct-tab launches use 60-second single-use `?g=` grants atomically unlinked on first read.
- **Private by default**: phone and desktop remotes bind over your private **Tailscale** WireGuard tailnet with automatic Tailscale Serve HTTPS. Local Wi-Fi is opt-in only with an explicit warning.
- **Zero telemetry, local data**: Reflex stores routing memory and the session index locally. Remote agents receive the files attached to their requests.
- **Transparent model context**: Ask sends your text and candidate context. By default TypeSafe, SubQ, Gemini and OpenAI also receive up to four JPEG previews (1024 px, 384 KiB each) while you type, even before submission. Turn off **Use images for routing** on the Mac for text-only decisions across clients, or disable it just for this browser under **Settings → Ask**. `POST /api/explain` shows text context only.

---

## Requirements

| Requirement | Notes |
|---|---|
| **Mac** | Apple Silicon Mac running **macOS 26** or later |
| **Terminal backend** | [herdr-core](https://herdr.dev/core/) 0.1.14+ (`hc`, one-click Install & auto-update checks in *Settings → Setup*). Legacy [herdr](https://herdr.dev) 0.9+ stays supported with one-click *Move from herdr* migration. |
| **Coding agents** | At least one CLI agent: [Claude Code](https://claude.com/claude-code), Codex, pi, pi-fabric, agy, opencode, amp, or Grok |
| **System 1 routing** *(optional)* | `jev-fabric` + a key for TypeSafe Jev, Gemini Decision, OpenAI Decisions, SubQ Snap, OpenRouter, or Vercel (stored in Keychain). Without it, everything else works and you pick targets manually. |
| **Phone & remote desktops** *(optional)* | [Tailscale](https://tailscale.com) on Mac and phone; `voxl-server` (`brew install x264 opus pkgconf esbuild && cargo install voxl-server`) for desktop streaming. Install Reflex Microphone from Settings for mic passthrough. |

---

## Developer Reference

<details>
<summary><strong>Testing</strong></summary>

```sh
cd daemon && bun run check        # TypeScript typecheck + gdp-wired laws + all unit/integration tests
```

Additional targeted harnesses in `scripts/`:
- `scripts/test-terminal-links.sh` — macOS SwiftTerm link-padding & OSC 8 regression tests (run `scripts/prepare-swiftterm.sh` before invoking `swift build` / `swift test` directly).
- `python3 scripts/test-agent-status.py` — `herdr` status adapter against a disposable socket.
- `python3 scripts/test-core.py` & `python3 scripts/test-core-daemon.py` — `herdr-core` adapter & live `reflexd` end-to-end tests against a disposable core.
- `scripts/test-corelink.sh`, `scripts/test-resize.sh`, `scripts/test-phone-open.sh`, `scripts/test-size-ownership.sh`, `scripts/test-machine-removal.sh` — streaming, resize, concurrent phone viewer, and machine lifecycle regressions.
- `scripts/test-gate-hooks.sh`, `scripts/test-instabox.sh`, `scripts/test-optimistic-echo.sh`, `scripts/test-profiles-choices.sh` — Permission Guard hooks, Instabox sandboxes, optimistic typing, and harness profiles.
- `REFLEX_PROFILE=<dir> build/Reflex.app/Contents/MacOS/Reflex` — launch an isolated clean-slate profile (`REFLEX_PATH=/usr/bin:/bin` simulates a fresh machine).

</details>

<details>
<summary><strong>Building a Signed Release</strong></summary>

```sh
# Ad-hoc local DMG (hardened runtime check on this Mac)
scripts/release.sh

# Signed, notarized, stapled DMG + signed Sparkle appcast (site/appcast.xml)
DEVELOPER_ID="Developer ID Application: Name (TEAMID)" \
  NOTARY_PROFILE=reflex \
  scripts/release.sh
```

Store `NOTARY_PROFILE` once with `xcrun notarytool store-credentials reflex --apple-id … --team-id …`. Set `PUBLISH=1` (or run `gh release create`) to publish the DMG to GitHub Releases, then push `site/appcast.xml` so Reflex clients receive the Sparkle update.

</details>

<details>
<summary><strong>Daemon-Only Mode & Environment Variables</strong></summary>

```sh
scripts/build-app.sh --daemon
REFLEX_TOKEN=dev REFLEX_SCAN=$PWD/scripts/reflex-scan.sh \
  REFLEX_WEB=$PWD/web JEV_PROVIDER=typesafe TYPESAFE_API_KEY=... build/reflexd
curl -H 'authorization: Bearer dev' localhost:47823/api/state
```

| Variable | Default | Purpose |
|---|---|---|
| `REFLEX_PORT` / `REFLEX_BIND` | `47823` / `127.0.0.1` | Listen port and bind address |
| `REFLEX_TOKEN` | generated (printed once) | Bearer token for `/api/*` and WebSockets |
| `REFLEX_CORE_SOCKET` / `HC_SESSION` | `~/.local/state/herdr-core/default/default.sock` | `herdr-core` control socket |
| `REFLEX_BACKEND` | `core` | Backend for new sessions (`core` or `herdr`) |
| `REFLEX_HERDR_SOCKET` / `HERDR_SESSION` | default herdr session | Legacy `herdr` socket |
| `REFLEX_HARNESS` | `claude` | Default harness for new sessions |
| `REFLEX_THRESHOLD` | `6000` | Auto-route confidence threshold in basis points (60%) |
| `REFLEX_ROOTS` / `REFLEX_SCAN_DEPTH` | `~/VCS` / `6` | Folder index roots and scan depth |
| `REFLEX_FOLDERS_FILE` | — | Extra folder paths to index (one per line) |
| `REFLEX_JEV` | `jev-fabric` | Path to `jev-fabric` binary |
| `DECISION_PROVIDER` / `JEV_PROVIDER` | `typesafe` | Decision provider (`typesafe`, `gemini`, `openai`, `subq`, `openrouter`, `vercel`) |
| `REFLEX_JEV_LONG_CONTEXT` | `0` | Set `1` to opt into TypeSafe Jev's 262k extended-context header (`jev-fabric` 0.10+) |
| `REFLEX_DATA` | `~/Library/Application Support/Reflex` | Memory, session index, grants, and pairing state |

</details>

<details>
<summary><strong>HTTP & WebSocket API</strong></summary>

All endpoints except `/api/health` and `/api/pair` require bearer or session-cookie auth:

- **State & routing**: `GET /api/state` · `WS /ws/state` · `POST /api/route {text, dry?, memory?, harness?, profile?}` · `POST /api/candidates {text, harness?, profile?, memory?, machine?}` · `POST /api/explain {text}` · `POST /api/cancel {id}` · `GET /api/decision/ping` (alias `/api/jev/ping`)
- **Feed & media**: `GET /api/feed?scope=user|all` · `POST /api/feed/post` · `POST /api/feed/reply` · `POST /api/feed/read` · `POST /api/feed/resolve` · `POST /api/feed/dismiss` · `POST /api/feed/snooze` · `GET|POST /api/feed/prefs` · `GET /api/media?path=&machine=` (supports HTTP `Range` 206 video streaming)
- **Sessions & terminals**: `POST /api/send {pane, text}` · `POST /api/spawn {cwd, kind?, profile?, text}` · `POST /api/resume {cwd, kind, profile?, session, mode, text}` · `POST /api/answer {item, key}` · `POST /api/dismiss {item}` · `POST /api/note {pane, agent, title, body}` · `GET /api/pane?id=&lines=&format=ansi` · `WS /ws/term?pane=&cols=&rows=` · `POST /api/keys {pane, key}` · `POST /api/text {pane, text}` · `POST /api/term` · `POST /api/focus {pane}` · `POST /api/close {pane}` · `GET /api/stopped` · `GET /api/folders?q=&machine=` · `GET /api/sessions` · `POST /api/reindex {machines?}`
- **Desktops, camera & auth**: `GET /api/desktops` · `POST /api/desktops/launch {machine}` · `POST /api/desktops/start {machine, readOnly?}` · `POST /api/desktops/stop {machine}` · `GET /api/desktops/stats?machine=` · `GET|POST /api/desktops/settings` · `WS /ws/cam?role=source|sink` · `/desktop/<machine>/*` · `POST /api/upload` · `POST /api/auth/grant` · `POST /api/pair {code}` · `GET /api/health`

Remote paths use `<machine>:<path>` (e.g. `studio:/Users/you/VCS/app`). `profile` selects a harness profile (`claude[work]` → `profile: "work"`).

</details>

<details>
<summary><strong>Development Notes</strong></summary>

- Pure logic (`model`, `core`, `route`, `folders`, `past`, `js`, `http`, `str`, `feed-policy`, `size-policy`, `voxl-policy` in `daemon/src/`) performs zero IO; IO lives in `main.ts`, `feed-runtime.ts`, `hc.ts`, `herdr.ts`, `term.ts`, `term-ws.ts`, `voxl.ts`, `link.ts`, and `host.ts`.
- `cd daemon && bun run build:linux` builds a standalone `linux-x64` `reflexd` binary.
- `docs/design.md` documents the **Meniscus** visual language and motion tokens (`app/Sources/Reflex/Design.swift`).
- Dev hooks (`REFLEX_SHOW=bar|inbox|rail|agents|settings|onboarding|pairing|…`) open any surface directly at launch for screenshots and testing.

</details>

---

## License

[MIT](LICENSE). The JSON reader in `daemon/src/js.ts` is a port of the strict-json reader, Apache-2.0 (see `daemon/vendor/strict-json`'s `LICENSE` and `PROVENANCE.md`).
