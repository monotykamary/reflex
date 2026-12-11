# Reflex Doomscroll Film (`v0.1.194`) — Review Log

## Revision Summary
- **Project:** `film/doomscroll/` (`1920×1080`, `30 fps`, `48.61 s`, 9 beat-locked scenes on a 92 BPM instrumental score with soft solo piano intro, Bar 4 beat drop, bright chorus lift, and natural solo piano outro).
- **Chosen Storyline:** **Storyline A ("Your agents made a feed for you")** — Feature as the hook · Object-to-object chain.
  - *Not built:* Storyline B ("Coffee run, five agents shipping", phone-first continuous take) and Storyline C ("Finally, productive doomscrolling", bold kinetic verb smash-cuts) — both preserved in `STORYLINES.md`.
- **Privacy Guarantee:** Zero real screenshots or private user data. All in-reel media uses clean synthetic visuals (`slide1-hero.jpg`, `slide2-terrain.jpg`, `slide3-light.jpg`, `ref-thumb.jpg`) and open-source demo SQL/Markdown.
- **Visual Standard:** Strict `Reflex.app` (`InboxView.swift`, `FeedMediaView.swift`, `FeedMarkdownView.swift`, `EdgeStrip.swift`, `Design.swift`) and `web/` (`styles.css`, `app.js`) fidelity on ONE `#08090c` obsidian ground (`#101218` 4% radial lift), verbatim `pt` surfaces enlarged cleanly via CSS `zoom`.

## Automated Verification & Measurements (`hyperframes check --json`)
- **`lint`:** `ok: true` (`0` errors; `5` benign duplicate `<img>` warnings where `claude.png`, `ref-thumb.jpg`, or `slide2-terrain.jpg` intentionally appear twice in the same scene, e.g., Mac + Phone sync or composer preview + sent comment).
- **`runtime`:** `ok: true` (`0` errors, `0` warnings).
- **`layout`:** `ok: true` (`0` errors, `0` warnings after adding `data-layout-allow-overlap` on the intentional floating `#ap-stime` scrubber pill).
- **`motion`:** `ok: true` (`0` errors, `0` warnings).
- **`contrast`:** `ok: true` (`0` errors, `0` warnings — WCAG AA verified across all scenes, including over daylight `slide3-light.jpg`).
- **`craft`:** `ok: true` (`0` errors; remaining warnings are expected unzoomed `pt` font-size notices on CSS-`zoom`ed native UI chrome and compact in-UI body descriptions).
- **`audio`:** `ok: true` (`0` errors, `0` warnings; custom Google Lyria 3.5 piano + punchy bass score in `assets/score.wav` mastered with two-pass linear `loudnorm` to `-14.9 LUFS` / `-1.6 dBTP` at 48 kHz stereo PCM on native `91.9 BPM`, preserving the `10 dB` dynamic ramp from gentle solo piano intro `0.00–10.43 s` into the Bar 4 beat drop at `10.43 s`, bright final chorus at `31.30 s`, and natural `6.86 s` solo piano outro `41.74–48.61 s`; 18 dry UI foley cues on Track 3 with zero overlaps).
- **Audio Caveat:** Audio loudness, beat grid (`92 BPM`), and onset alignments were measured programmatically — not listened to by human ears.

## Visual Review Passes (51 Review Frames + 11 Targeted Full-Res Peak QA Frames)
- **Pass 1 catches fixed & verified:**
  1. **P0 (`audio-prompt.html`):** `#ap-pending` (`"Sent 1 to claude · api — Resolved"`) was occluded beneath `.r-overlay` (`z-index: 6`). Raised `#ap-pending` to `z-index: 12` at `bottom: 56px` with crisp green confirmation styling — verified crystal-clear at `30.45 s`.
  2. **P0 (`stories-hud.html`, `comments.html`, `audio-prompt.html`, `phone-sync.html`):** CSS `zoom` scaled outer `left`/`top` coordinates, clipping `#sh-inbox` past `1920px`. Moved `zoom` onto inner `.inbox-shell` elements inside unzoomed pixel-exact wrappers — `0` canvas overflow warnings.
  3. **P0 (`comments.html`, `audio-prompt.html`):** Replaced GSAP `left`/`top` layout animations on `#cm-media-box` and `#ap-sthumb` with pure sub-pixel GPU transforms (`scale` + `y` and `x`) — `0` lint errors.
  4. **P1 (`comments.html`):** Adjusted right-rail Comments cursor target (`y: 432 → 404`) dead center on the speech-bubble circle, and parked cursor cleanly to the right (`x: 344`) while typing `"Match basalt shadow depth"` so typed characters stay unobstructed.
  5. **P1 (`audio-prompt.html`):** Shortened line 3 of `.prompt-pre` (`feed_events` → `feed`) for clean right padding, and bound `#ap-stime` horizontally (`x: 138 → 251`) to track directly above the dragged scrubber thumb.
  6. **P1 (`index.html`):** Refined `--action` (`#3362e8`) and right-rail cinema label pills so all badges and daylight-frame labels pass WCAG AA (`0` contrast warnings), and tightened scene sublines to crisp 5–8 word phrases.
- **Pass 2 (User preview feedback refinements):**
  1. **`stories-hud.html`:** Hide HUD eye button now glides `+32px` right into the trailing corner slot when the close `×` button hides (matching `InboxView.swift`'s `if !hideChrome`).
  2. **`phone-sync.html`:** Slimmed phone frame to true iPhone Pro proportions (`404×848`, `393×852 pt` inner viewport, `1:2.10`) with subtle home indicator and re-centered `SPEC.md` tap ripple.
  3. **`index.html`:** Updated `.erail-dots` capsule padding to exact `EdgeStrip.swift` geometry (`14px` top/bottom = `dotsPad(6)` + `8px` row half-height, `16px` dot-to-dot gap = `28pt` row height).
- **Pass 4 (Proper opener + natural intro-to-drop musical arc):**
  1. Added `compositions/opener.html` (`0.00–5.22 s`) opening calmly on `"What if you could doomscroll your agents’ progress?"` over the Lyria track's true uncut 4-bar solo piano intro (`0.081 s → 10.52 s`), handing the Meniscus `EdgeTabShape` straight into `chaos.html` (`5.22–10.43 s`) where terminals collapse on the natural piano hush (`8.4–9.7 s`) and 1-beat drum fill (`9.78 s`).
  2. Moved `hook.html` to `10.43–15.65 s` right on the Bar 4 beat drop (`10.43 s`, `+10 dB` bass & drum entrance) so `InboxView` unfolds cleanly out of the EdgeTab on the exact downbeat, and remastered `score.wav` (`48.61 s`) using the tighter Verse 1 + Final Chorus + full `6.86 s` solo piano outro (`claim` + `end`) with zero `atempo` stretching (`$0.00` extra cost).
  3. Deepened `.r-kind.review-c` pill backdrop (`rgba(74, 52, 148, 0.68)`) so `Review` passes WCAG AA cleanly (`0` contrast warnings).

## Weakest Shot & What Would Improve With More Time
- **`chaos.html` (`5.22–10.43 s`):** The 4 stacked Tokyo Night terminals make the contrast clear, though showing live terminal output scrolling inside one pane before collapsing into the Meniscus EdgeTab would heighten the "old way churning" contrast even further.
