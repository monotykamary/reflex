# Reflex Doomscroll Film (`v0.1.194`) — Production Specification

```text
GOAL:    Make developers immediately grasp — and want to share on X — that Reflex turns
         their coding agents' builds, videos, audio, docs, and blocking prompts into a
         TikTok/Instagram Reels-style "For You" feed synced across Mac and phone.
OUTPUT:  HyperFrames, 1920 x 1080 (landscape 16:9), 30 fps
TIME:    48.61 s x 30 fps = 1458 frames; 92 BPM (1 beat = 0.6522 s / 19.57 f, 1 bar = 2.6087 s / 78.26 f)
```

## 1. LOOK (Strict `Reflex.app` & `film/relaunch` Visual Standard)
- **Ground:** ONE calm obsidian ground across all 8 scenes — `#08090c` with a single 4% radial center lift `radial-gradient(1100px 760px at 50% 52%, #101218, #08090c)`.
- **Ink:** Primary `#ededef`, secondary `rgba(237, 237, 239, 0.64)`, muted `rgba(237, 237, 239, 0.40)`.
- **Exact `Design.swift` & `InboxView.swift` Accents (rationed strictly to real UI badges, pills & beads):**
  - `--working: #5c8cff`, `--action-blue: #4073fa` (`rgb(64, 115, 250)`), `--note-blue: #619eff`
  - `--blocked: #ffb021` (cinema: `#ffc957`), `--done: #40d187`, `--route: #9e7aff` (cinema: `#ccbdff`), `--remote: #29b3c7`, `--danger: #ff5c6c`
  - Audio EQ gradient: `linear-gradient(to top, #4073fa, #8f6bf5)`
- **Typography:** Local `SF` (`assets/fonts/SFNS.ttf`), `SF Mono` (`assets/fonts/SFNSMono.ttf`), `Geist Mono` (`assets/fonts/GeistMono.ttf`).
  - Scene headlines (`.say`): `62px` SF Pro Bold (`weight 700`), `-0.035em` tracking, masked word-rise (`RF.lineIn`) and blur-out (`RF.lineOut`), held dead still once landed.
  - Sub-copy (`.sub`): `26px` SF Pro Medium (`weight 500`), `-0.015em` tracking, `rgba(237, 237, 239, 0.58)`.
  - Claim display (`.big`): `128px` SF Pro Bold, `-0.045em` tracking, line-height `1.04`.
  - In-UI copy: Verbatim SwiftUI / `web/` `pt` sizing (`13pt` uniform terminal markdown everywhere per `FeedMarkdownView.swift`), enlarged cleanly via CSS `zoom` (`1.24×–1.28×` on `InboxView`, `1.10×` on Phone PWA) so rendered text stays sharp and legible at 360px mobile width.
- **Material & Depth:** `.raySurface` dark glass `#18191e` with `1px solid rgba(255, 255, 255, 0.11)` hairline border and `0 28px 70px rgba(0, 0, 0, 0.58)` shadow; cinema photo/video reels sit on `#060609` with exact bottom gradient scrim (`0% transparent → 98% black`); zero decorative glows, lens flares, dot grids, or particles.

## 2. OBJECTS (Zero Private Data — Clean Synthetic & Open-Source Visuals)
- **`InboxView` (`InboxView.swift`, `460×720pt`, `r=20pt`):** Floating right-anchored Reels stage with top segmented `StoryProgressBar` (`2.5pt`), floating glass header (`For You`, `All`, `Resolved`, counter `1/4 ▲ ▼`, `eye.slash` Hide HUD, `×`), right-side overlaid TikTok/Reels action rail (`Mute`/`Fullscreen` capsule, harness avatar + `Open`, `Comments` + blue badge, `Done`, `Snooze`, `Less`, `Skip`, hover tooltips), bottom cinema scrim / adaptive `ReelBackdrop`, horizontal artifact chip strip + blue slide-note pill, rounded reply composer (`photo.badge.plus` + text + blue send), bottom hairline `ReelScrubBar`, and Instagram-style split `Comments` bottom sheet (`r=22pt`, `62%` height, top shrunk `r=16pt` preview card).
- **`EdgeStrip` (`EdgeStrip.swift`):** Right-edge concave-ear `EdgeTabShape` (`26×99pt`) and vertical column rail (`tray` button with amber `4` badge + spinning blue working rings + amber waiting dot).
- **Clean Synthetic Reel Media (`assets/media/`, zero private data):**
  - Slide 1/3 (`renders/prism-loop.mp4` visual): `slide1-hero.jpg` (studio refractive glass & brushed aluminum 3D shader wave) animated smoothly with slow orbital drift + caustic shimmer + ticking bottom scrubber.
  - Slide 2/3 (`shots/terrain-v2.png`): `slide2-terrain.jpg` (golden-hour 3D WebGL alpine contour terrain shader).
  - Slide 3/3 (`shots/studio-light.png`): `slide3-light.jpg` (high-key daylight travertine & frosted glass study proving bright-frame scrim contrast).
  - Attached reference (`ref-basalt.jpg`): `ref-thumb.jpg` (dark matte basalt contour lighting reference).
- **Audio Preview Reel (`FeedMediaView.swift` `ReelAudioCanvas`):** Adaptive dark `.raySurface`, `WAV · AUDIO` mono pill, 16-bar `#4073fa → #8f6bf5` animated equalizer, `66pt` circular pause/play button, `score-v2.wav`, live timecode, bottom `ReelScrubBar` expanding `2.5pt → 5pt` on drag.
- **Live Blocking Prompt (`InboxView.swift` `LivePromptReelCard`):** Amber `ReelBackdrop`, `claude · api` + amber `Needs you` capsule + dot, uniform `13pt` terminal markdown with 3-line SQL/WAL snippet, 3 choice buttons with amber monospace keycaps (`1`, `2`, `3`).
- **Portrait Mobile PWA (`web/index.html`, `web/styles.css`):** Matte `#14151a` portrait bezel (`r=48px`), edge-to-edge full-bleed `For You` feed (`‹` Back + `For You 3 | All 6 | Resolved 12` + eye Hide HUD, hidden bottom tab bar), horizontal edge-fade artifact strip (`prism-loop.mp4 1/3`, `💬 2`, `SPEC.md`), and slide-up `.doc-reader-sheet` Markdown Document Reader (`SPEC.md`, `Copy`, `×`, uniform `13pt` terminal markdown + flat-header GFM pipe table).

## 3. MOTION
- **Arrival (`enter`):** `expo.out`, `0.45–0.65 s` (Emil Kowalski long tail, never from zero — `scale: 0.96`, `y: 12px`, brief blur clear).
- **Vertical Reel Snap (`snap`):** `power4.out`, `0.52 s` vertical `y` translation mimicking iOS/macOS paging `ScrollView`.
- **UI Spring (`spring`):** `power3.out` (`0.42–0.50 s`, damping ~0.92, zero sloppy cartoon bounce) for Comments sheet rise + media preview shrink, Doc Reader slide-up, and Hide HUD fade.
- **Micro (`micro`):** `power2.out`, `0.14–0.22 s` for keycap press, hover tooltips, Story segment step, and HUD hide.
- **Exit (`exit`):** `power2.in`, `0.20–0.28 s` (40–50% shorter than arrival).
- **Cursor:** `24px` crisp macOS pointer (`#i-cursor`) entering from off-stage, `0.48–0.62 s` `power3.inOut`, click causes next UI state on the exact same frame (`sfx` 1 frame after).

## 4. SHOTS (9 Beat-Locked Scenes · 48.61 s · 92 BPM)

| # | Scene | Time (s) | Frames | Bars | Hero Move & Cause-and-Effect | On-Screen Copy | Audio Cues (Track 3) |
|---|---|---|---|---|---|---|---|
| 1 | `opener` | `0.00–5.22` | `0–156` | 0–1 | Soft solo piano intro (`-24.2 dB`, zero heavy bass/drums). Frame 0 opens calmly on centered `"What if you could doomscroll your agents’ progress?"` with quiet Reflex mark above; crisp blue hairline draws under `"doomscroll"` at `1.30 s`; on Bar 1 (`2.61 s`), quiet sub-copy rises and the Meniscus `EdgeTabShape` glides onto the right edge. | `"What if you could doomscroll your agents’ progress?"` / `"Not terminal scrollback. A real feed."` | `2.70 s` `card_glide.wav` (soft) |
| 2 | `chaos` | `5.22–10.43` | `157–312` | 2–3 | Inherits right-edge `EdgeTabShape`. 4 stacked Tokyo Night terminals cluttered with buried paths (`prism-loop.mp4`, `terrain-v2.png`, `score-v2.wav`, `SPEC.md`, `Allow WAL?`). On Bar 3 (`7.83 s`, right on the natural piano hush `-29.1 dB`), all 4 collapse cleanly rightward into the Meniscus `EdgeTabShape` (`For You` pill + amber `4` badge bumps once), followed by the natural 1-beat drum pickup (`9.78 s`). | `"Buried in terminal scrollback."` → `"For You, for your agents."` | `7.86 s` `card_glide.wav`, `8.60 s` `jev_lock.wav` |
| 3 | `hook` | `10.43–15.65` | `313–469` | 4–5 | **HUGE BEAT DROP (`10.43 s`, kick + deep bass + boom-bap drums enter!)**: Floating Mac `InboxView` unfolds smoothly out from the right edge already playing `@claude · Review` (`prism-loop.mp4`, Stories bar ticking, scrubber advancing). At `12.48 s`, tactile `J` keycap presses → snaps vertically upward to `@codex · Review` Audio EQ reel. | `"Your agents made a feed."` / `"Builds, videos, audio, and prompts in one feed."` | `10.46 s` `card_glide.wav`, `12.51 s` `opt_tap.wav` |
| 4 | `stories-hud` | `15.65–23.48` | `470–704` | 6–8 | `InboxView` on `@claude · Review` (3-slide carousel): Stories bar fills segment 1 → auto-advances to `2/3 terrain-v2.png` (blue note dot on seg 2 + `💬 1` pill). At `18.69 s`, `H` keycap + cursor tap `eye.slash` triggers **Hide HUD** (eye glides `+32px` into trailing corner, pure full-bleed `terrain-v2.png` breathes cleanly). At `21.25 s`, advances to bright daylight `3/3 studio-light.png` as HUD glides back over bright frame. | `"Stories autoplay across builds."` → `"Hide the HUD anytime."` | `17.37 s` `opt_tap.wav`, `18.74 s` `cam_toggle.wav` (`media-start=0.12`), `21.30 s` `opt_tap.wav` |
| 5 | `comments` | `23.48–31.30` | `705–938` | 9–11 | Carries `2/3 terrain-v2.png` across seam. Cursor hovers right-rail `Comments` (`"Comments (1) · C"` tooltip) → clicks at `24.79 s`: live media shrinks smoothly into centered `r=16pt` top preview card while `Comments` bottom sheet slides up (`62%`). Shows `@claude` + `Author` + clickable `2/3 · terrain-v2.png` pill. User types `"Match basalt shadow depth"`, attaches `ref-thumb.jpg`, clicks blue send at `28.85 s` → `You · now` comment + `44pt` thumb + green sent capsule land live. | `"Comment on any slide."` → `"Delivered straight to the agent."` | `24.82 s` `card_glide.wav`, `27.64 s` `opt_tap.wav`, `28.88 s` `ui_approve.wav` |
| 6 | `audio-prompt` | `31.30–36.52` | `939–1095` | 12–13 | **BRIGHT CHORUS LIFTS (`31.30 s`)**: Vertical snap lands on `@codex · Review` (`WAV · AUDIO`, 16-bar blue-violet equalizer pulsing, `score-v2.wav`). Cursor scrubs bottom hairline `ReelScrubBar` (`2.5pt → 5pt` + `0:19 / 0:36` pill). At `33.91 s`, `J` snaps vertically to `claude · api · Needs you` live prompt. Tactile `1` keycap presses at `35.24 s` → resolves! | `"Scrub audio."` → `"Answer blockers in one key."` | `31.36 s` `card_glide.wav`, `33.94 s` `opt_tap.wav`, `35.27 s` `ui_approve.wav` |
| 7 | `phone-sync` | `36.52–41.74` | `1096–1252` | 14–15 | Mac `InboxView` (`For You 3 | Resolved 12`) shifts cleanly left while slim iPhone Pro **Phone PWA** (`404×848`) arrives beside it synced via CRDT + Tailscale HTTPS. At `38.51 s`, touch tap hits `SPEC.md` on the phone → verbatim `.doc-reader-sheet` slides up showing uniform `13pt` terminal markdown + flat-header GFM table! | `"Synced on your Mac and phone."` | `36.60 s` `card_glide.wav`, `38.54 s` `ui_approve.wav` |
| 8 | `claim` | `41.74–44.35` | `1253–1330` | 16 | **DRUMS & BASS DROP AWAY → SOLO PIANO!** Clean centered `128px` statement on `#08090c`: `"Doomscroll"` (beat 1) / `"your agents."` (beat 2.2) in accent blue. Dead still once landed. | `"Doomscroll"` / `"your agents."` | `41.77 s` `jev_lock.wav` |
| 9 | `end` | `44.35–48.61` | `1331–1458` | Tail | **FINAL RESOLVING SOLO PIANO CHORD TO SILENCE!** `240px` Reflex icon rises cleanly, `reflex.farm` (`96px`) wipes left-to-right, version & feature meta fade sharp, held clean to natural silence. | `"reflex.farm"` / `"Reflex 0.1.194 · For You · Stories · Comments · Phone"` / `"Free and open source · for the Mac"` | `44.38 s` `jev_lock.wav` |

## 5. AUDIO PLAN
- **Music (`assets/score.wav`, Track 2, `data-volume="0.92"`):** Custom `48.61 s` 92 BPM F major upbeat jazzhop/chillhop instrumental generated via Google Lyria 3.5 (`treg` `google-ai.music-gen.lyria-3-5`, call `01a264ff81e27082b12d7410f09749df`, `$0.08`) featuring warm acoustic grand piano chords & melody, deep melodic bass + sub-bass pocket, and crisp boom-bap drums. Assembled from the track's true uncut opening (`0.081 s → 31.390 s`: 4-bar gentle solo piano intro `-24.2 dB` → natural hush `-29.1 dB` + 1-beat drum fill at `9.78 s` → massive beat drop at `10.43 s` → 8-bar steady verse) with one phase-locked `20 ms` crossfade on the Bar 12 downbeat (`31.30 s`) into the matching bright final 4-bar chorus (`145.150 s → 155.63 s`) and its full natural `6.86 s` solo-piano outro (`41.74 → 48.61 s`). Zero `atempo` stretching (native `91.9 BPM`), `+1.5 dB` bass shelf @ `85 Hz`, two-pass linear `loudnorm` preserving the full `10 dB` intro-to-drop dynamic arc (`-14.9 LUFS` integrated, `-1.6 dBTP`, 48 kHz 16-bit stereo PCM, `0` clipping).
- **SFX (`assets/sfx/*.wav`, Track 3, single non-overlapping lane):** Five dry UI foley takes (`opt_tap.wav`, `card_glide.wav`, `ui_approve.wav`, `jev_lock.wav`, `cam_toggle.wav` trimmed `data-media-start="0.12"`), 18 non-overlapping cues placed 1 frame (`~0.03 s`) after each visual action.

## 6. BANNED (Explicit Defaults Excluded)
- Generic dark void with small floating windows (< 40% hero height)
- Glow orbs, neon halos, particles, purple/blue gradient backdrops, dot grids
- Cream-paper editorial serif/mono templates, numbered `01 / 02` labels, three-card feature rows
- Floating/breathing loops on UI windows or titles that drift after landing
- CSS `transform` conflicts with GSAP transforms; tweening `display`/`visibility` on `.clip`
- Invented UI chrome, private user data, docked corner logos

## 7. QA FRAMES TO VERIFY
- `0.15 s` (Frame 0 thumbnail: crisp `InboxView` playing `prism-loop.mp4`, Stories bar, action rail, zero clipping)
- `2.45 s` (Mid-vertical snap from Video Reel to Audio EQ Reel)
- `6.80 s` & `9.00 s` (4 stacked terminals → Meniscus EdgeTab reveal)
- `14.20 s` & `16.80 s` (Hide HUD pure full-bleed `terrain-v2.png` → bright daylight `studio-light.png` scrim contrast)
- `20.80 s` & `24.60 s` (Instagram Comments split-sheet: shrunk `r=16pt` top preview + new comment + `ref-thumb.jpg` + green sent pill)
- `27.80 s` & `30.25 s` (16-bar Audio EQ + expanded `ReelScrubBar` → `Needs you` prompt answered with keycap `1`)
- `34.80 s` (Mac + Phone side-by-side sync with `.doc-reader-sheet` open on phone)
- `37.90 s` & `41.50 s` (`"Doomscroll your agents."` claim + `reflex.farm` end card)
