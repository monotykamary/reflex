# Reflex Relaunch Film (`v0.1.162`) — Review Log

## Revision Summary
- **Project:** `film/relaunch/` (1920×1080, 30 fps, 46.00 s, 8 beat-locked compositions on a 92 BPM LAKEY INSPIRED soundtrack).
- **Checked Revision:** `de7202f0-1db1-4ff3-98d5-13d395c5a99d`
- **Automated Verification (`hyperframes check --json`):**
  - `lint`: `ok: true` (`0` errors, `5` benign duplicate logo `<img>` warnings)
  - `runtime`: `ok: true` (`0` errors, `0` warnings)
  - `layout`: `ok: true` (`0` errors, `0` warnings)
  - `motion`: `ok: true` (`0` errors, `0` warnings)
  - `craft`: `ok: true` (`0` errors; unzoomed CSS `zoom` font-size notices only)
  - `audio`: `ok: true` (`0` errors, `0` warnings)
- **Audio Note:** Audio levels (`-14.8 LUFS`, `-1.8 dBTP`, 48 kHz stereo PCM), exact 92 BPM beat grid (`hyperframes beats`), and dry UI foley cue placement were measured and verified programmatically — not listened to by human ears yet.

## Rebuild Against Draft 1 Feedback
1. **Strict Visual Fidelity to `Reflex.app` & `film/other-macs`:** Removed all gradient/colored backdrops, dot grids, glowing lens graphics, and invented UI panels. Rebuilt every single scene on ONE calm `#08090c` ground (4% radial lift `#101218`) using verbatim SwiftUI / `web/` strings, colors (`Design.swift`), and `pt` layouts enlarged cleanly via CSS `zoom`.
2. **Permission Guard in its Real Home:** Removed Permission Guard from the terminal window. It now lives exclusively in **Settings → Routing** (`routing-guard.html`, exact `RoutingPane.swift`: `Off` / `Harmless` / `Intent-aligned` mode cards, `Active` / `Away` status pills, `When away`, `Harness hooks` chips, and `Recent decisions` rows).
3. **Provider-Agnostic Move to Sandbox:** Replaced hardcoded Instabox UI with the real `AgentPopout` borderless `shippingbox` `MoveButton`, opening the real native macOS `Menu` (`MoveButton.swift`) listing both **`instabox`** (`New instabox Box`) and **`boat.dev`** (`New Boat Machine`) alongside **`Machines`** (`Move to studio`), followed by the real `.raySurface(Capsule)` `MoveBanner`.
4. **Authentic `voxl` Desktops + Mic & Camera Passthrough:** Rebuilt the real floating `DesktopsCard` (`DesktopsPanel.swift`, `Ready · voxl · BlackHole 2ch · Reflex Camera · HTTPS`) beside the `EdgeStrip` tab, followed by a restrained matte landscape phone running the real `web/index.html` `.dview-bar` (`Mic` `.mic-on` `#ff8c91`, `Cam` `.cam-on` `#5ee6a5`), corner `#tools` (`Front Camera`), `#rx-cam-toast` (`"Reflex Camera live"`), and streamed `studio` desktop showing `BlackHole 2ch` and `Reflex Camera` live.

## Visual Review Passes (51 Review Frames: 16 Beats + 7 Seams + Phone Sheet)
- **Pass 1 catches fixed before sign-off:**
  1. Removed CSS `transform: translateX(-50%)` conflict on `#tm-banner` and `#vp-toast` using flex wrappers (`0` lint errors).
  2. Widened native macOS `MoveButton` menu (`226px → 258px`) so footer `"claude copies what its work needs, then moves"` stays cleanly inside bounds.
  3. Removed 90 ms overlap on `"Sessions"` → `"Jev's pick"` label swap in `bar.html`.
  4. Adjusted Settings camera framing (`routing-guard.html`, `profiles.html`) so sidebar icon tiles never clip at the left edge and `Recent decisions` rows land smoothly as the camera arrives.
  5. Adjusted `voxl-phone.html` top window offsets (`top: 76px`) and touch tap coordinates (`Mic: x=1102`, `Cam: x=1172`) so `"Reflex Camera live"` floats cleanly above the desktop windows and tap ripples hit dead center.
- **Pass 2 (`f0a303d8-cd81-404b-9fc4-0936008577d6`):** Verified `review-beats.jpg` and full-resolution `beat-02`, `beat-04`, `beat-06`, `beat-08`, `beat-12` — all 5 fixes confirmed clean.
