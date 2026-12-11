# Reflex Doomscroll Film (`v0.1.194`)

HyperFrames motion graphics project for the Reflex **For You** doomscroll feed (`1920×1080`, `30 fps`, `43.39 s`), rebuilt verbatim from `app/Sources/Reflex/` (`InboxView.swift`, `FeedMediaView.swift`, `FeedMarkdownView.swift`, `EdgeStrip.swift`, `Design.swift`) and `web/` (`styles.css`, `app.js`) on Reflex's `#08090c` obsidian ground.

Zero real user screenshots or private data are used — all in-reel media renders are clean synthetic visuals (`assets/media/`) and open-source demo snippets.

## Structure
- `index.html` — Master `43.39 s` composition, shared `Design.swift` & `InboxView.swift` styles, SF Symbol `<symbol>` library, re-brandable CSS variables, and 92 BPM audio tracks (`assets/score.wav` + 16 dry UI foley hits in `assets/sfx/`).
- `compositions/hook.html` (`0.00–5.22 s`) — Frame 0 live `InboxView` Reel (`@claude · Review`, `prism-loop.mp4`, Stories bar, action rail, scrubber) beside right-edge `EdgeStrip` rail → tactile `J` keycap vertical snap-scroll into `@codex · Review` Audio EQ Reel.
- `compositions/chaos.html` (`5.22–10.43 s`) — 4 stacked Tokyo Night terminals hiding media paths & prompts → collapse into the Meniscus `EdgeTabShape` (`For You 4` badge bumps) → `"For You, for your agents."`
- `compositions/stories-hud.html` (`10.43–18.26 s`) — 3-slide Instagram Stories auto-advance (`prism-loop.mp4` → `terrain-v2.png` with blue note segment → daylight `studio-light.png`) + `H` Hide HUD clean edge-to-edge mode.
- `compositions/comments.html` (`18.26–26.09 s`) — Right-rail `Comments` tooltip (`"Comments (1) · C"`) → live media shrinks smoothly into a centered `r=16pt` top preview card while the Instagram-style Comments bottom sheet slides up → clicking `2/3 · terrain-v2.png` jumps the top preview → typing `"Match basalt shadow depth"` + attaching `ref-thumb.jpg` → sending live with green confirmation pill.
- `compositions/audio-prompt.html` (`26.09–31.30 s`) — Adaptive `.raySurface` `WAV · AUDIO` reel with 16-bar `#4073fa → #8f6bf5` equalizer + expanding bottom-edge `ReelScrubBar` → `J` snap-scroll to live `Needs you` prompt (`claude · api`, uniform `13pt` terminal markdown + `1`/`2`/`3` keycaps) → pressing `1` resolves.
- `compositions/phone-sync.html` (`31.30–36.52 s`) — Mac `InboxView` + matte portrait Phone PWA side-by-side (`herdr-core CRDT · Tailscale HTTPS`), exact mobile header (`‹` Back · `For You 3 | All 6 | Resolved 12`), edge-fade artifact chips (`💬 2`, `SPEC.md`) → touch tap opens the slide-up Markdown Document Reader sheet.
- `compositions/claim.html` (`36.52–39.13 s`) — `"Doomscroll"` / `"your agents."`
- `compositions/end.html` (`39.13–43.39 s`) — Reflex mark + `reflex.farm` end card over the open chord release.
