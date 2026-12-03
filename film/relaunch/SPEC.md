# Reflex Relaunch Film (`v0.1.162`) — Production Specification

## 1. Visual Standard (Strict `Reflex.app` & `film/other-macs` Fidelity)
- **Format:** 1920×1080 landscape, 30 fps, 46.00 s total (`1380` frames).
- **Ground:** ONE calm obsidian ground across all 8 scenes — `#08090c` with a single 4% radial center lift `radial-gradient(1100px 760px at 50% 52%, #101218, #08090c)`.
  - **Banned:** colored/gradient backdrops, dot grids, glowing lens orbs, decorative halos, invented marketing diagrams.
- **Surfaces:** Every UI element is reconstructed verbatim from `app/Sources/Reflex/` and `web/` in real SwiftUI `pt` units and enlarged cleanly via CSS `zoom` so typography stays razor sharp:
  - `CommandBar` (`CommandBar.swift`): `680pt` at `zoom: 1.85` (split `field` r=24pt + `list` r=18pt + footer bar).
  - `AgentPopout` (`AgentPopout.swift` + `MoveButton.swift`): `1440×780` Tokyo Night `#1a1b26`, `28pt × 2×` titlebar, real borderless `shippingbox` `MoveButton`, native macOS `Menu` listing `instabox`, `boat.dev`, and `Machines`, and real `.raySurface(Capsule)` `MoveBanner`.
  - macOS 26 Settings (`SettingsView.swift`, `RoutingPane.swift`, `ProfilesPane.swift`): `820×690pt` at `zoom: 1.3`, `#232427` detail, `#1c1d20` sidebar, `#2b2c2f` grouped cards.
  - `DesktopsCard` + `EdgeStrip` (`DesktopsPanel.swift`, `EdgeStrip.swift`): `376pt` floating card beside the right-edge tab at `zoom: 1.95`.
  - Mobile `voxl` viewer (`web/index.html`, `web/styles.css`, `web/voxl-overlay.js`): matte `#0b0b0d` frame, exact `.dview-bar` (`Mic` `.mic-on` `#ff8c91`, `Cam` `.cam-on` `#5ee6a5`), corner `#tools`, and `#rx-cam-toast` (`"Reflex Camera live"`).
- **Exact `Design.swift` Tone Tokens:**
  - `--working: #5c8cff`, `--blocked: #ffb021`, `--done: #40d187`, `--route: #9e7aff`, `--remote: #29b3c7`.
  - Harness tints (`ProfilesPane.swift`): `claude #d97857`, `codex #6b73fa`, `agy #4285f5`.
- **Typography:** Local `SF` (`SFNS.ttf`), `SF Mono` (`SFNSMono.ttf`), `Geist Mono` (`GeistMono.ttf`). Headlines use `.line.say` (`64px`, bold, `-0.035em`) rising from behind a word mask (`RF.lineIn`) and blurring out (`RF.lineOut`), matching `film/other-macs`.

## 2. Audio Plan (92 BPM LAKEY INSPIRED Score + Dry UI Foley)
- **Music (`assets/score.wav`, Track 2, vol `0.92`):** 46.00 s instrumental LAKEY INSPIRED chillhop (`eleven_music_v2_5`, mastered to `-14.8 LUFS`, `-1.8 dBTP`, 48 kHz stereo PCM). Measured via `hyperframes beats`: exact **92 BPM** (`1 beat = 0.6522 s`, `1 bar = 2.6087 s`, 16 bars ending at `41.74 s`, open Cmaj9 tail to `46.00 s`).
- **SFX (`assets/sfx/*.wav`, Track 3):** Five dry UI foley sounds (`eleven_text_to_sound_v2`), placed 1 frame after each visual hit, never overlapping.

## 3. Beat-Locked Scene Map (46.00 s)

| # | Composition | Start (s) | Duration (s) | Bars | Real Reflex Surface & Action | Copy |
|---|---|---|---|---|---|---|
| 1 | `bar` | `0.00` | `5.22` | 1–2 | `EdgeStrip` tab + `CommandBar` (`⌥⌥`), types prompt, Jev ranks `claude · mobile` to top (`92%`), `⌘⏎` morphs row into terminal | `"Say what you need."` |
| 2 | `term-move` | `5.22` | `7.82` | 3–5 | `AgentPopout` (`herdr-core`, Tokyo Night) → clicks `shippingbox` `MoveButton` → native macOS `Menu` (`instabox`, `boat.dev`, `Machines`) → `MoveBanner` → resumes in sandbox (`box-mobile` chip + `pause.circle`) | `"Live on herdr-core."` / `"Move to a sandbox."` |
| 3 | `routing-guard` | `13.04` | `7.83` | 6–8 | macOS 26 **Settings → Routing**: zooms onto **Permission Guard**, clicks `Intent-aligned` card (`Active` + `Away` pills), shows harness hooks (`claude`, `agy`, `pi`, `opencode`, `codex TUI`) and pans to `Recent decisions` (`Approved` + `Blocked`) | `"Guard permissions automatically."` |
| 4 | `profiles` | `20.87` | `5.22` | 9–10 | Same macOS 26 **Settings** window: cursor clicks **Profiles** in sidebar → `Accounts` 2-col `LoginCard`s (`claude[work]`, `codex[team]`) with dual week/5h `UsageBars` + green synced chips + `Default on each machine` | `"Every account, synced."` |
| 5 | `desktops` | `26.09` | `5.21` | 11–12 | Right-edge `EdgeStrip` rail (Mac + `studio` + `box-mobile`) + floating `DesktopsCard`: `studio` (`Direct HTTPS · BlackHole 2ch`), `Ready · voxl · BlackHole 2ch · Reflex Camera · HTTPS` → cursor clicks `Stream` | `"Desktops, ready."` |
| 6 | `voxl-phone` | `31.30` | `7.83` | 13–15 | Landscape phone running matte Reflex PWA `voxl` viewer (`.dview-bar`, `#tools`, `#rx-cam-toast`): taps `Mic` (`.mic-on` → `BlackHole 2ch`) and `Cam` (`.cam-on` → `Reflex Camera live`) while streaming `studio`'s desktop | `"Stream your Mac."` / `"Phone mic and camera, live."` |
| 7 | `claim` | `39.13` | `2.61` | 16 | Two-beat statement on `#08090c` (`128px`) | `"Every agent."` / `"Every screen."` |
| 8 | `end` | `41.74` | `4.26` | Tail | Reflex icon (`240px`) + `reflex.farm` wipe-in + release meta | `"reflex.farm"` / `"Reflex 0.1.162 · herdr-core · sandboxes · voxl"` / `"Free and open source · for the Mac"` |
