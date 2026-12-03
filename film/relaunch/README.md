# Reflex Relaunch Film (`v0.1.162`)

HyperFrames motion graphics project for the Reflex `v0.1.162` relaunch (`1920×1080`, `30 fps`, `46.00 s`), rebuilt to match `Reflex.app` (`app/Sources/Reflex/` + `web/`) and `film/other-macs/` on a single calm `#08090c` ground.

## Structure
- `index.html` — Master 46.00 s composition, shared `Design.swift` tokens, SF Symbol `<symbol>` library, and 92 BPM audio tracks (`assets/score.wav` + dry UI foley in `assets/sfx/`).
- `compositions/bar.html` (`0.00–5.22 s`) — `EdgeStrip` tab + `CommandBar` (`⌥⌥`, Jev ranking, `⌘⏎` morph).
- `compositions/term-move.html` (`5.22–13.04 s`) — `AgentPopout` (`herdr-core`, Tokyo Night), `shippingbox` `MoveButton` native macOS menu (`instabox`, `boat.dev`, `Machines`), and `MoveBanner` move to sandbox.
- `compositions/routing-guard.html` (`13.04–20.87 s`) — macOS 26 **Settings → Routing → Permission Guard** (`Off` / `Harmless` / `Intent-aligned`, `When away`, `Harness hooks`, `Recent decisions`).
- `compositions/profiles.html` (`20.87–26.09 s`) — macOS 26 **Settings → Profiles** (`Accounts` dual week/5h `UsageBars`, `reflex-keys` synced chips, `Default on each machine`).
- `compositions/desktops.html` (`26.09–31.30 s`) — Right-edge `EdgeStrip` + floating `DesktopsCard` (`Ready · voxl · BlackHole 2ch · Reflex Camera · HTTPS`).
- `compositions/voxl-phone.html` (`31.30–39.13 s`) — Landscape phone streaming `studio` via `voxl` (`.dview-bar` + `#tools` + `#rx-cam-toast`) activating phone `Mic` (`BlackHole 2ch`) and `Cam` (`Reflex Camera`).
- `compositions/claim.html` (`39.13–41.74 s`) — `"Every agent."` / `"Every screen."`
- `compositions/end.html` (`41.74–46.00 s`) — Reflex mark + `reflex.farm` end card.

## Soundtrack & Assets
- Generated with ElevenLabs (`eleven_music_v2_5` LAKEY INSPIRED 92 BPM chillhop instrumental + 5 dry `eleven_text_to_sound_v2` UI foley cues), mastered to 48 kHz stereo PCM (`assets/score.wav`, `assets/sfx/*.wav`).
- Large binary assets (`assets/`, `renders/`, `.hyperframes/`) are gitignored via `.gitignore`.
