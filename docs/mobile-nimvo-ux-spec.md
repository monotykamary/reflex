# Reflex Mobile UX & Visual Specification: Meniscus × Nimvo (v1.14)

> **Version:** `1.14` (Meniscus × Nimvo 1.14 shipped architecture).
> See the [mobile workspace](../mobile/README.md) for current ownership. Both native apps load the live web terminal, KeyDeck, and streaming controls from the paired Mac while bridging native hardware posture, lock-screen approvals, WidgetKit quick-connect, and host-confirmed unlock state.
> **Design Lineage:** Unifies Reflex's **Meniscus** visual language ([docs/design.md](design.md), [Design.swift](../app/Sources/Reflex/Design.swift)) with the tactile, playful mobile remote-Mac ergonomics pioneered by **Nimvo** (`nimvo.cwb.sh`).
> **Scope:** Unified Slim Toolbar & Independent Input Modes, Playful Mac Virtual Keyboard (`KeyDeck`), Live Focus + Command Grid, Host-Confirmed Lock Pill, Actionable Lock-Screen Approvals & WidgetKit Quick-Connect, Opt-In macOS TCC Observer, Foldable 5-Posture Zero-Reload Bridge (`reflex:native-posture`), and `gdp-wired` Formally Proven Laws.

---

## 1. Design Philosophy: Meniscus Meets Nimvo

Reflex's desktop philosophy is **Meniscus**: *controls live in liquid glass that refracts what is behind them; dense content sits on solid surfaces; agents live as beads of light; motion is swift, interruptible, and spent on outcomes rather than high-frequency keystrokes.*

On mobile, Reflex manages two intertwined workflows:
1. **Agentic Supervision** — Agents, Reels Feed / Inbox, Ask (`⌥⌥`), Terminal panes.
2. **Live Remote Mac / Linux Control** — Streaming a real desktop over `voxl` (LAN or Tailscale HTTPS) with trackpad, playful Mac keyboard, live dictation, mic/camera passthrough, and multi-display control.

Nimvo solves the hardest ergonomic problem on mobile remote desktops: **making a full macOS workstation feel effortless, tactile, and joyful on glass—without shrinking macOS chrome or covering the screen with clunky utility bars.**

### Core Principles
1. **Glass is for controls, never for content.** Floating hotbar capsules, keyboard decks, dictation pills, drag-lock badges, and unlock sheets use Liquid Glass; remote desktop video frames, terminal output, and feed cards remain crisp, unobstructed content.
2. **Playful hardware craft, zero visual clutter.** Keycaps are chunky, soft-matte, rounded tiles nested inside a recessed double-bordered keywell—reminiscent of backlit physical Mac hardware rather than flat generic web buttons.
3. **One unified KeyDeck across Terminals and Remote Desktops.** Replace both the current programmer-only `rkbd` ([frontend/src/keyboard/](../frontend/src/keyboard/)) and `voxl-overlay.ts`'s separate `#rx-holdbar` ([voxl-overlay.ts](../frontend/runtime/voxl-overlay.ts)) with one consistent Mac virtual keyboard that adapts its output encoding (ANSI/Kitty CSI-u for terminal panes vs. discrete `keydown`/`keyup` + Homerow chords for remote desktops).
4. **Thumb-zone ergonomics & progressive disclosure.** Primary actions (Mic, Keyboard/Trackpad toggle, Dictation Commit `✓`, Return) live within natural thumb arcs. Secondary controls collapse into a single floating edge pill or hide completely in clean fullscreen.
5. **Posture-first adaptability.** Folding an iPhone Duo or Android foldable halfway immediately turns the device into a mini MacBook (top = unobstructed Mac display, bottom = full 6-row backlit keyboard or trackpad deck); unfolding flat snaps to edge-to-edge desktop + 3-capsule Liquid Glass bottom hotbar; closing to the cover screen reveals a one-handed trackpad with a machined right-edge vertical scroll wheel.
6. **Agentic awareness everywhere.** Even inside a fullscreen remote Mac stream, a subtle Meniscus **Agent Bead** inside the hotbar breathes blue when agents work and pulses amber when an agent needs input—one tap opens a floating Meniscus Peek/Ask sheet without disconnecting the stream.

---

## 2. Design Tokens (Meniscus Mobile Extension)

All mobile surfaces extend the canonical tokens in [app/Sources/Reflex/Design.swift](../app/Sources/Reflex/Design.swift) and [web/styles.css](../web/styles.css).

### 2.1 Color & Material Tokens

| Token | Role | Dark Scheme (Default on Stream/Kbd) | Light Scheme | SwiftUI (`Design.swift`) | CSS Custom Property |
|---|---|---|---|---|---|
| `canvas.bg` | App backdrop behind stream / workspace | `#0B0B0D` | `#F4F4F6` | `Color(hex: 0x0B0B0D)` / `0xF4F4F6` | `--bg` |
| `glass.veil` | Frosted chrome tint over backdrop blur | `rgba(22, 24, 30, 0.72)` | `rgba(246, 247, 250, 0.76)` | `.glassEffect` / `SurfaceVeil` (40% veil + blur) | `--glass-bg` |
| `glass.capsule` | 3-capsule hotbar & floating pill fill | `rgba(28, 30, 38, 0.66)` | `rgba(255, 255, 255, 0.74)` | `.glassEffect(.regular, in: Capsule())` | `--glass-capsule` |
| `glass.rim` | Outer specular 1px glass border | `rgba(255, 255, 255, 0.16)` | `rgba(16, 16, 22, 0.11)` | `Color.primary.opacity(0.16)` | `--glass-rim` |
| `glass.rimTop` | Top specular highlight inset (refraction catchlight) | `rgba(255, 255, 255, 0.24)` | `rgba(255, 255, 255, 0.85)` | Linear top inner stroke `0.5pt` | `--glass-rim-top` |
| `deck.shell` | Outer keyboard / trackpad deck tray | `rgba(24, 26, 32, 0.90)` | `rgba(238, 240, 244, 0.92)` | `.ultraThinMaterial` + veil | `--deck-shell` |
| `deck.keywell` | Recessed inner keywell frame background | `rgba(14, 15, 20, 0.42)` | `rgba(216, 220, 228, 0.48)` | Recessed inner fill | `--deck-well` |
| `deck.keywellRim` | Double-bordered recessed keywell hairline | `rgba(255, 255, 255, 0.13)` | `rgba(16, 16, 22, 0.12)` | `1pt` hairline stroke | `--deck-well-rim` |
| `key.fill` | Standard alpha / number keycap face | `rgba(52, 56, 67, 0.84)` | `rgba(255, 255, 255, 0.94)` | Soft matte tile | `--key-bg` |
| `key.modFill` | Modifier / function / utility keycap face | `rgba(38, 41, 50, 0.86)` | `rgba(226, 229, 236, 0.92)` | Slightly recessed vs alpha | `--key-mod-bg` |
| `key.rim` | Keycap border & subtle top inner bevel | `rgba(255, 255, 255, 0.09)` | `rgba(16, 16, 22, 0.08)` | `0.75pt` stroke + top bevel | `--key-rim` |
| `key.pressedGlow` | **Electric-blue backlit LED press state** | `#3B82F6` + `0 0 18px rgba(59,130,246,0.65)` | `#2563EB` + `0 0 14px rgba(37,99,235,0.45)` | `Tone.working` + outer bloom | `--key-press-glow` |
| `key.latched` | One-shot latched modifier (`⌃ ⌥ ⌘ ⇧ fn`) | `rgba(92, 140, 255, 0.82)` | `#3B6CF6` | `Tone.working.opacity(0.85)` | `--key-latched` |
| `key.locked` | Caps / Modifier locked (with bottom LED bar) | `#3B82F6` + `inset 0 -2.5px 0 #FFF` | `#2563EB` + `inset 0 -2.5px 0 #FFF` | `Tone.working` + `2.5pt` cap indicator | `--key-locked` |
| `key.legendPrimary` | Main glyph (`q`, `1`, `return`, `⌘`) | `rgba(244, 245, 248, 0.94)` | `rgba(20, 20, 24, 0.92)` | `Ink.text` | `--key-ink` |
| `key.legendSecondary` | Dual-legend shifted symbol (`! @ # $`) & flicks | `rgba(244, 245, 248, 0.44)` | `rgba(20, 20, 24, 0.44)` | `Ink.dim` | `--key-ink-sub` |
| `pad.surface` | Trackpad interactive region | `rgba(38, 41, 50, 0.72)` | `rgba(255, 255, 255, 0.84)` | Soft low-friction matte | `--pad-bg` |
| `pad.touchHalo` | Translucent blue finger contact ring on trackpad | `rgba(59, 130, 246, 0.36)` + rim `0.65` | `rgba(59, 108, 246, 0.24)` + rim `0.55` | Radial circle `44pt` dia | `--pad-halo` |
| `pad.dragLockOutline` | Luminous border during long-press drag-lock | `rgba(92, 160, 255, 0.78)` | `rgba(59, 108, 246, 0.72)` | `1.5pt` outer glow stroke | `--drag-lock-rim` |
| `tone.working` | Active control / primary CTA / working bead | `#5C8CFF` (`rgb(92,140,255)`) | `#3B6CF6` | `Tone.working` | `--blue` |
| `tone.blocked` | Agent asking / warning badge | `#FFB021` (`rgb(255,176,33)`) | `#D98200` | `Tone.blocked` | `--amber` |
| `tone.done` | Connected / battery charging / commit ready | `#40D187` (`rgb(64,209,135)`) | `#1D9A5A` | `Tone.done` | `--green` |
| `tone.micLive` | **Mac Mic active** (live audio streaming to Mac) | `#FF8A2B` (`rgb(255,138,43)`) | `#E66A00` | Distinct from dictation blue/white | `--mic-live` |
| `tone.remote` | Multi-Mac / Tailscale remote badge | `#29B3C7` (`rgb(41,179,199)`) | `#0E8FA3` | `Tone.remote` | `--remote` |
| `tone.route` | Jev AI routing / ThinkingLine shimmer | `#9E7AFF` (`rgb(158,122,255)`) | `#7856EE` | `Tone.route` | `--violet` |
| `commit.primary` | Dictation `✓` & active clamshell Mic button | `#FFFFFF` bg, `#121318` glyph | `#141418` bg, `#FFFFFF` glyph | Inverted high-contrast circle | `--commit-bg` / `--commit-ink` |

### 2.2 Five-Tier Surface Elevation Ladder

| Tier | Component Examples | Material Implementation | Shadow / Border |
|---|---|---|---|
| **0 — Canvas** | Remote desktop video (`voxl`), Terminal (`SwiftTerm`/`xterm.js`), Reels video | Solid `#000` / theme bg. Zero blur. | None |
| **1 — Deck Shell** | Keyboard tray, Trackpad deck, Modal bottom sheets | `deck.shell` + `blur(32px) saturate(160%)` | Top `1px glass.rimTop`, outer `1px glass.rim`, `0 -8px 32px rgba(0,0,0,0.35)` |
| **2 — Recessed Well** | Inner keycap housing, Trackpad well, Scroll-wheel trough | `deck.keywell` (inset shadow) | `1px deck.keywellRim`, `inset 0 1px 4px rgba(0,0,0,0.28)` |
| **3 — Keycap / Tile** | Individual Mac keys, Shortcut builder keys | `key.fill` / `key.modFill` | `0.75px key.rim`, `inset 0 0.75px 0 rgba(255,255,255,0.12)`, `0 1px 1.5px rgba(0,0,0,0.28)` |
| **4 — Floating Liquid Glass** | 3-capsule hotbar, Dictation pill, App-shortcut capsule, Top-right HUD, Drag-lock badge, Biometric unlock card | Native iOS 26 `glassEffect(.regular)` inside `GlassEffectContainer(spacing: 10)` / Android `RenderEffect` / PWA `backdrop-filter: blur(28px) saturate(180%)` | Specular rim `1px glass.rim` + `inset 0 0.5px 0 glass.rimTop`, `0 10px 30px rgba(0,0,0,0.38)` |

### 2.3 Typography Tokens

| Token | Font Family | Size | Weight | Tracking | Usage |
|---|---|---|---|---|---|
| `type.keyAlpha` | SF Pro Rounded / system rounded sans | `18pt` (portrait) / `15.5pt` (clamshell) | `500` Medium | `0` | Letter keycaps (`q`..`p`, `Q`..`P`) |
| `type.keyNumPrimary` | SF Pro Rounded | `15.5pt` (portrait) / `14pt` (clamshell) | `600` Semibold | `0` | Top primary digit on dual-legend row (`1`..`0`) |
| `type.keyNumSub` | SF Pro Rounded | `10pt` (portrait) / `9.5pt` (clamshell) | `500` Medium | `0` | Bottom shifted symbol on dual-legend row (`!`..`)`) |
| `type.keyWord` | SF Pro Rounded | `11.5pt` (portrait) / `10.5pt` (clamshell) | `500` Medium | `-0.01em` | Word labels (`esc`, `tab`, `caps lock`, `delete`, `return`, `U.S.`) |
| `type.keyFlick` | Reflex Mono / SF Mono | `9pt` | `600` Semibold | `0` | Optional Code Keys corner-flick alternates |
| `type.shortcutChip` | SF Pro Text / Mono numerals | `13pt` | `600` Semibold | `0.01em` | App-context shortcut buttons (`⌘T`, `⌘W`, `⌘K`, `⌃⌥→`) |
| `type.dictationLive` | SF Pro Text | `14pt` | `400` Regular | `-0.01em` | Streaming live dictation transcript inside glass pill |
| `type.hudClock` | SF Pro Rounded | `12pt` | `600` Semibold | `0.01em` (`tabular-nums`) | Top-right HUD clock (`12:09`, `6:02`) |
| `type.hudPill` | SF Pro Text | `12pt` | `600` Semibold | `0` | `Tap to let go`, `100% Fit`, `2.5×`, `Connected` |

### 2.4 Spacing, Radii & Touch Targets

| Token | Value | Notes |
|---|---|---|
| `radius.deckTop` | `26pt` (portrait) / `22pt` (clamshell) | Concentric with modern iPhone/foldable corner radius |
| `radius.keywell` | `15pt` (portrait) / `14pt` (clamshell) | `radius.deckTop - padding(8–10pt)` concentric inner well |
| `radius.keycap` | `8pt` (portrait) / `7.5pt` (clamshell) | Continuous squircle (`style: .continuous`) |
| `radius.keycapFn` | `6pt` | Half-height clamshell Row 0 media/function pill keys |
| `radius.capsule` | `9999pt` (`Capsule()`) | All 3 hotbar capsules, dictation pill, app-shortcut pill |
| `gap.keyPortrait` | `4.5pt` horizontal, `5.5pt` vertical | Generous gutters prevent accidental neighbor taps |
| `gap.keyClamshell` | `4pt` horizontal, `4.5pt` vertical | Fits 14 columns cleanly across ~6.5–7.6" width |
| `gap.capsules` | `8pt` (phone) / `10pt` (Duo/tablet) | Triggers iOS 26 `GlassEffectContainer` liquid merge proximity |
| `height.hotbar` | `44pt` (compact) / `48pt` (tablet/Duo) | Minimum `44×44pt` Apple HIG / `48×48dp` Material hit targets |
| `height.accessoryBar` | `44pt` | Top strip inside keyboard tray (App shortcuts + Dictation/Mic) |
| `gutter.hingeCrease` | `14pt` (minimum `12pt` total dead zone centered on fold axis) | Zero interactive hit targets may straddle the physical hinge |

### 2.5 Motion & Haptics Specification (Emil Kowalski / Meniscus Alignment)

| Interaction | Curve / Spring | Duration | Visual Behavior | Haptic Feedback |
|---|---|---|---|---|
| **Key tap down** | Instant (no delay) | `0ms` down, `110ms` release fade `ease-out` | **Clamshell/Full:** Electric-blue backlit LED glow (`key.pressedGlow`) + `scale(0.96)`. **Portrait:** Immediate illuminated fill + `scale(0.96)`; floating callout popup appears only after `90ms` hold or on corner-flick slide (no noisy popups during fast typing bursts). | iOS: `UIImpactFeedbackGenerator(.light, intensity: 0.65)` (or `UIDevice.playInputClick`) · Android: `KEYBOARD_TAP` · PWA: `vibrate(6)` |
| **Modifier latch / lock** | `Motion.micro` `(0.23, 1, 0.32, 1)` | `120ms` | Fill transitions to `key.latched` (one-shot) or `key.locked` with glowing white `2.5pt` bottom bar. | iOS: `.medium` · Android: `VIRTUAL_KEY` · PWA: `vibrate(10)` |
| **Dictation start / commit** | `Motion.swap` `(0.23, 1, 0.32, 1)` | `200ms` | Live dictation pill surfaces with `SurfaceFX(opacity: 0, scale: 0.96, y: 6, blur: 4)` above tray; App-Shortcut Capsule compresses horizontally while Dictation Commit Capsule (`× ↵ ✓`) expands from trailing edge. Commit dissolves pill with `160ms` exit blur. | Start: `.soft` · Commit `✓`/`↵`: `UINotificationFeedbackGenerator(.success)` · Cancel `×`: `.light` |
| **Hotbar collapse / expand** | `Motion.spring` (`bounce: 0`) | `280ms` | 3 capsules converge smoothly into single centered grabber pill (`56×26pt` or `40×5pt` edge pill) via `matchedGeometryEffect` / `glassEffectID`. | `.light` |
| **Drag-lock engage** | `Motion.enter` `(0.23, 1, 0.32, 1)` | `220ms` | After `350ms` stationary press on trackpad/screen: faint blue outline illuminates pad perimeter + `[🔒 Tap to let go]` pill surfaces at top-center. | Distinct double-tick: `UIImpactFeedbackGenerator(.rigid)` (Android: `LONG_PRESS`) |
| **Posture fold / unfold** | `Motion.spring` (`bounce: 0`) | `300ms` | Interruptible layout morph between Cover, Clamshell, and Unfolded Flat. Remote virtual-display resolution resize is **debounced `250ms`** after hinge settles to prevent macOS window thrash. | None (physical hinge provides mechanical feedback) |
| **Biometric unlock card** | `Motion.enter` / `Motion.exit` | `240ms` in / `160ms` out | Slides up over Mac lockscreen with blur-fade; dissolves immediately on unlock. | Biometric system haptic |
| **Reduced Motion** | `.linear(duration: 0.12)` | `120ms` | Keeps opacity & backlit color state changes; drops translation, scale, blur, and bead breathing. | Unchanged (respects OS haptics toggle) |

---

## 3. Playful Mac Virtual Keyboard Specification (`Reflex KeyDeck`)

### 3.1 Structural Anatomy

Every keyboard layout renders inside a consistent 3-layer shell:

```
┌─────────────────────────────────────────────────────────┐  ← Layer 1: Deck Shell (radius 22–26pt, frosted glass)
│                    ━━━━━━━━━━━━                         │  ← Centered drag/collapse grabber (36×3.5pt, opacity 0.22)
│  [ Top Accessory Strip: 44pt height — App Pills / Mic ] │  ← Context-aware bar (Section 3.5)
│  ┌───────────────────────────────────────────────────┐  │  ← Layer 2: Recessed Inner Keywell (radius 14–15pt, 1px hairline)
│  │  [ Row 0 / Row 1 ... Keycap Grid ... Row N ]      │  │  ← Layer 3: Soft-Matte Floating Keycaps (continuous squircles)
│  └───────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────┘
```

#### Visual & Ergonomic Details (Verified from Reference Screenshots & Videos)
- **Case sensitivity matches hardware expectation:**
  - Compact Portrait displays **lowercase** glyphs (`q`..`m`) when unshifted and **UPPERCASE** (`Q`..`M`) when Shift or Caps Lock is active—immediately signaling shift state without looking at the Shift key.
  - Full Clamshell displays classic Mac hardware **UPPERCASE** legends (`Q`..`M`) on keycaps with a glowing blue LED dot/highlight on `caps lock` and `⇧` when active (user-toggleable between *Hardware Uppercase* and *Dynamic Case*).
- **Dual-legend number/symbol keys:** Primary unshifted character sits in the upper 58% (`type.keyNumPrimary`, `94%` opacity); shifted symbol sits cleanly centered beneath in the lower 42% (`type.keyNumSub`, `44%` opacity). When `⇧` is active, opacity inverts (`44%` top / `96%` bottom) so the symbol that will actually type visually pops forward!
- **Tactile Backlit LED Press Feedback:** Pressing any key in Clamshell/Full mode lights the entire keycap face with electric blue (`#3B82F6`) and an outward soft bloom (`0 0 18px`), making touch-typing on glass unmistakably physical without visual popups obscuring the row above.
- **Dynamic Tap-Zone Prediction & Drift Adaptation:** Preserve Reflex's existing probabilistic tap-zone model ([frontend/src/keyboard/prediction.ts](../frontend/src/keyboard/prediction.ts)) on both native and PWA builds:
  - Keeps each key's central ~74% core inviolate while smoothly expanding hit zones across inter-key gaps (up to `min(14px, 0.38 × unit)`) toward high-probability next letters/CLI tokens.
  - Learns gentle per-session thumb offset drift (clamped `±3.5px` X / `±4.5px` Y, reset on posture/orientation change) and disables automatically whenever `⌃ ⌥ ⌘ fn` modifiers are active so shortcuts hit exact physical coordinates.
- **Zero-Relayout Performance:** Keycap DOM/View nodes stay permanently mounted across taps, shift changes, and gestures (preserving [controller.ts](../frontend/src/keyboard/controller.ts)'s mounted-ref pattern) for locked 120Hz responsiveness.

---

### 3.2 Layout A — Compact Portrait 5-Row Mac Layout

Used on regular portrait phones (375–430pt wide), folded cover displays in keyboard mode, and narrow split views. Matches `uploaded_media_2` and `claude-dictation-v1.mp4`.

**Grid Dimensions:** Container horizontal inset `8pt`, keywell inner padding `5pt`, key gaps `4.5pt` H × `5.5pt` V. Row heights: `42pt` (Normal) / `37pt` (Compact) / `47pt` (Tall); Bottom row `+2pt`.

#### Layer 1 — Primary QWERTY + Dual-Legend Number Row

```
Row 1 (11 keys, 1.0u each — Total = 11.0u):
┌───┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───┐
│ ` │ 1 │ 2 │ 3 │ 4 │ 5 │ 6 │ 7 │ 8 │ 9 │ 0 │
│ ~ │ ! │ @ │ # │ $ │ % │ ^ │ & │ * │ ( │ ) │
└───┴───┴───┴───┴───┴───┴───┴───┴───┴───┴───┘

Row 2 (11 keys, 1.0u each — Total = 11.0u):
┌───┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───┐
│ ⇥ │ q │ w │ e │ r │ t │ y │ u │ i │ o │ p │
└───┴───┴───┴───┴───┴───┴───┴───┴───┴───┴───┘

Row 3 (10 keys — ⇪=1.35u, a..k=1.0u, l=1.15u — Total = 10.5u):
┌─────┬───┬───┬───┬───┬───┬───┬───┬───┬────┐
│  ⇪  │ a │ s │ d │ f │ g │ h │ j │ k │  l │
└─────┴───┴───┴───┴───┴───┴───┴───┴───┴────┘

Row 4 (10 keys — ⇧=1.35u, z..m=1.0u, ⌫=1.75u — Total = 10.1u):
┌─────┬───┬───┬───┬───┬───┬───┬───┬───────┐
│  ⇧  │ z │ x │ c │ v │ b │ n │ m │   ⌫   │
└─────┴───┴───┴───┴───┴───┴───┴───┴───────┘

Row 5 (6 keys — Total = 9.4u):
┌────┬────┬────┬────┬─────────────┬───────┐
│esc │ ^  │ ⌥  │ ⌘  │    U.S.     │return │
│1.05│1.00│1.00│1.10│    3.45u    │ 1.80u │
└────┴────┴────┴────┴─────────────┴───────┘
```

#### Accessing Punctuation, Symbols & Arrows on Compact Portrait (Two Seamless Paths)

Because the compact portrait layout maximizes alpha target size (10–11 columns), symbols (`- = [ ] \ ; ' , . /`) and arrow keys are reachable via **both** instant gestures and a clean secondary layer:

1. **Path 1 — Long-Press / Directional Flicks (Zero Layer Switching, default ON in Terminal & optional ON in Desktop):**
   - **Row 1 flick down (or Shift + tap):** Types the bottom shifted symbol (`~ ! @ # $ % ^ & * ( )`) directly without tapping Shift!
   - **Code Keys Corner Flicks** (when *Corner Flicks* toggle is ON — subtle `9pt` `34%` opacity corner hints, matching [layout.ts](../frontend/src/keyboard/layout.ts)):
     - `9` → `SE: -`, `NW: _` | `0` → `SE: =`, `NW: +`
     - `o` → `SW: [`, `SE: ]`, `NW: {`, `NE: }` | `p` → `SE: \`, `NE: |`
     - `k` → `SE: ;`, `NE: :` | `l` → `SE: '`, `NE: "`
     - `n` → `SW: ,`, `NW: <` | `m` → `SW: .`, `NW: >`, `SE: /`, `NE: ?`
     - `U.S.` Spacebar → **4-way directional drag** (`← ↑ → ↓`; under `fn`: `↖ Home`, `⇞ PgUp`, `↘ End`, `⇟ PgDn`) OR horizontal cursor-scrub glide!
     - `esc` → swipe/long-press opens **Symbol & Fn Layer (Layer 2)** (or dedicated `#+=` pill in the accessory strip).
     - `^` → `NE: fn` | `⌥` → `NE: 123` (Symbol Layer toggle) | `return` → `SE: ⌄` (dismiss keyboard).
2. **Path 2 — Dedicated Symbol / Nav Layer (Layer 2 — tapped via `#+=` / `123` toggle or `esc` long-press):**
   - **Row 1:** `` ` `` `-` `=` `[` `]` `\` `;` `'` `,` `.` `/`
   - **Row 2:** `~` `_` `+` `{` `}` `|` `:` `"` `<` `>` `?`
   - **Row 3:** `F1` `F2` `F3` `F4` `F5` `F6` `F7` `F8` `F9` `F10`
   - **Row 4:** `F11` `F12` `Home` `PgUp` `PgDn` `End` `←` `↑` `↓` `→` `⌦`
   - **Row 5:** `ABC` (1.3u) | `^` | `⌥` | `⌘` | `U.S.` (3.2u) | `return` (1.8u)

---

### 3.3 Layout B — Full 6-Row Clamshell / Landscape / iPad Mac Layout

Used in iPhone Duo 90° clamshell laptop mode, Android foldable tabletop mode, unfolded landscape (when keyboard is open), and iPad. Matches `uploaded_media_0` and `duo-typing-v3.mp4` pixel-for-pixel.

**Grid Dimensions:** Horizontal inset `8pt`, keywell padding `5pt`, key gaps `4pt` H × `4.5pt` V.
- **Row 0 height:** `26–28pt` (~`0.68×` alpha row height).
- **Rows 1–5 height:** `38–42pt` (scales proportionally to fill bottom half cleanly below the `44pt` accessory strip and above bottom safe-area inset).

```
Row 0 — Mac Media / Function Strip (13 keys, height 0.68× — toggles to F1–F12 when fn active):
┌────┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───┐
│esc │ 🔅│ 🔆│ ◫ │ 🔍│ 🎙│ 🌙│ ⏪│ ⏯ │ ⏩│ 🔇│ 🔉│ 🔊│
│1.15│ 1 │ 1 │ 1 │ 1 │ 1 │ 1 │ 1 │ 1 │ 1 │ 1 │ 1 │ 1 │
└────┴───┴───┴───┴───┴───┴───┴───┴───┴───┴───┴───┴───┘
(When fn latched/held: esc | F1 | F2 | F3 | F4 | F5 | F6 | F7 | F8 | F9 | F10 | F11 | F12)

Row 1 — Dual-Legend Number Row (14 keys — Total = 14.65u):
┌───┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───────┐
│ ` │ 1 │ 2 │ 3 │ 4 │ 5 │ 6 │ 7 │ 8 │ 9 │ 0 │ - │ = │delete │
│ ~ │ ! │ @ │ # │ $ │ % │ ^ │ & │ * │ ( │ ) │ _ │ + │ 1.65u │
└───┴───┴───┴───┴───┴───┴───┴───┴───┴───┴───┴───┴───┴───────┘

Row 2 — QWERTY Row (14 keys — Total = 14.60u):
┌─────┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───┬────┐
│ tab │ Q │ W │ E │ R │ T │ Y │ U │ I │ O │ P │ [ │ ] │ \  │
│1.45u│   │   │   │   │   │   │   │   │   │   │ { │ } │ |  │
└─────┴───┴───┴───┴───┴───┴───┴───┴───┴───┴───┴───┴───┴────┘ (1.15u)

Row 3 — Home Row (13 keys — Total = 14.50u):
┌───────┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───────┐
│caps   │ A │ S │ D │ F │ G │ H │ J │ K │ L │ ; │ ' │return │
│lock   │   │   │   │   │   │   │   │   │   │ : │ " │ 1.80u │
└───────┴───┴───┴───┴───┴───┴───┴───┴───┴───┴───┴───┴───────┘ (caps: 1.70u)

Row 4 — Bottom Alpha Row (12 keys — Total = 14.30u):
┌─────────┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───┬─────────┐
│    ⇧    │ Z │ X │ C │ V │ B │ N │ M │ , │ . │ / │    ⇧    │
│  2.15u  │   │   │   │   │   │   │   │ < │ > │ ? │  2.15u  │
└─────────┴───┴───┴───┴───┴───┴───┴───┴───┴───┴───┴─────────┘

Row 5 — Modifiers, Space & Inverted-T Arrow Cluster (Total = 14.50u):
┌───┬───┬───┬────┬───────────────────┬────┬───┬───┬───┬───┐
│ 🌐│ ^ │ ⌥ │ ⌘  │                   │ ⌘  │ ⌥ │   │ ↑ │   │
│1.0│1.0│1.0│1.25│       5.00u       │1.25│1.0│ ← ├───┤ → │
└───┴───┴───┴────┴───────────────────┴────┴───┴───┴───┴───┘
                                               ↑↓ stacked half-height (18pt each, 2.5pt gap)
                                               ← (1.0u), ↑/↓ col (1.0u), → (1.0u)
```

**Clamshell Row 0 Media Keys Mapping:**
- `esc` → Escape (`0x35`)
- `🔅` / `🔆` → macOS Display Brightness Down / Up (NX_KEYTYPE_BRIGHTNESS)
- `◫` → Mission Control (`⌃↑`)
- `🔍` → macOS Spotlight (`⌘Space` sent directly on Mac — never intercepted by iOS!)
- `🎙️` → Start On-Device Dictation (or macOS Dictation)
- `🌙` → Do Not Disturb / Focus toggle
- `⏪` / `⏯` / `⏩` → Media Previous / Play-Pause / Next
- `🔇` / `🔉` / `🔊` → Mac Mute / Volume Down / Volume Up

---

### 3.4 Modifier State Machine & Dual Output Modes

Aligned strictly with Reflex's formal modifier transition law ([frontend/src/keyboard/transitions.ts](../frontend/src/keyboard/transitions.ts)):

| Modifier | Single Tap | Second Tap | Long-Press (`400ms`) | Multi-Touch Hold + Key | After Non-Mod Key |
|---|---|---|---|---|---|
| `⌃` Control, `⌥` Option, `⌘` Command, `fn` | `off → oneShot` | `oneShot → locked` → `locked → off` | Stays held (`chord` mode) while finger down | Fires real modifier-down chord; releases cleanly on finger up without latching | Consumes `oneShot → off`; keeps `locked` |
| `⇧` Shift | `off → oneShot` | `oneShot → off` | `400ms` hold → `locked` (Caps Lock `⇪`) | Fires held Shift chord | Consumes `oneShot → off`; keeps `locked` |
| `⇪` Caps Lock (dedicated key) | Toggles `off ↔ locked` | — | — | Sends real `CapsLock` `keydown`/`keyup` on remote desktop | Stays `locked` |

**Dual Output Pipeline:**
1. **Remote Desktop Mode (`voxl` stream):** Dispatches **real discrete hardware `keydown` / `keyup` events** (matching `voxl-overlay.ts`'s `dispatchVoxlKey` semantics) so hold-and-release Mac apps like **Homerow (`⌘⇧Space`)**, **Raycast (`⌥Space`)**, **Aqua Voice (`fn` hold)**, and **Finder drag-copy (`⌥` + drag)** work identically to a physical Apple keyboard!
2. **Reflex Terminal Mode (`SwiftTerm` / `xterm.js`):** Emits ANSI / xterm / Kitty keyboard protocol (`CSI 13;<mod>u` when Kitty flags bit 0 active) via `buildCharOutput` / `buildSpecialOutput` ([layout.ts](../frontend/src/keyboard/layout.ts)).

---

### 3.5 Top Accessory Strip, App-Context Pills & Live Dictation Bar

#### State 1 — Compact Portrait Normal Keyboard Mode
```
┌───────────────────────────────────────────────────────────┐
│  [ ••• ]   [ >_ | ⌘T | ⌘W | ⌘K | ⌄ ]       [ 🎙️ ] [ 👆▭ ] │
└───────────────────────────────────────────────────────────┘
```
- **`•••`** (`36×34pt` ghost button): Opens quick menu (`Keyboard layout`, `Symbols/Fn`, `Customize shortcuts`, `Paste from phone`, `Send photo/file`, `Keyboard settings`).
- **Frontmost App Context Capsule** (elevated frosted pill, `height: 36pt`, `glass.capsule`):
  - Leading `22×22pt` rounded squircle icon of the **currently focused macOS application** (reported live by Reflex Mac companion via `NSWorkspace.shared.frontmostApplication` — e.g. Ghostty/Terminal `>_`, Xcode, VS Code/Cursor, Safari, Finder, Figma, Slack) OR active **Reflex Agent Harness** icon when in a Reflex terminal pane!
  - `2–3` dynamically curated 1-tap shortcut buttons (`⌘T`, `⌘W`, `⌘K` for Terminal; `⌘L`, `⌘R`, `⌘[` for Safari; `⌘N`, `⌘⌫`, `Space` QuickLook for Finder; `⌘P`, `⌘⇧P`, `⌘S` for VS Code) + `⌄` disclosure chevron.
  - **Tapping `⌄`:** Expands a horizontal scrollable drawer of all app shortcuts + `+ Add shortcut` / `Search Mac menus`!
  - **Long-pressing any shortcut button:** Offers `Replace shortcut`, `Reorder`, `Delete`, `New shortcut…`.
- **`🎙️` Mic Button** (`36×36pt` circle):
  - **Tap:** Starts On-Device Dictation (default) OR toggles `Use as Mac mic` (configurable in `Settings → Controls → Mic button`).
  - **Long-press:** Opens Liquid Glass context menu (`iphone-mac-mic-menu.webp`):
    1. `Dictation history` (clock icon — tap any past phrase → `Type on Mac`)
    2. `Type last dictation again` (`A|` icon)
    3. `Use as Mac mic` (`⋮🎙️` — subtitle `Shows up as Reflex Microphone on your Mac`)
    4. `Start dictation` (`🎙️`)
- **`👆▭` Trackpad Toggle Button** (`36×36pt` circle):
  - **Tap:** Swaps keyboard deck back to Trackpad deck.
  - **Long-press:** Popover `[ Trackpad only | Keyboard only | Both (Split) | Hide controls ]`.

#### State 2 — Compact Portrait Active Dictation Mode (Exact `uploaded_media_2` & `claude-dictation-v1.mp4`)

When dictation starts, **two coordinated elements animate in (`Motion.swap`, `200ms`)**:

1. **Floating Live Dictation Transcript Pill** (floats `8pt` directly above the top edge of the keyboard deck, horizontal inset `12pt`, `height: 44pt`, `radius: 9999pt`, `glass.capsule` + luminous top rim):
   ```
   ┌─────────────────────────────────────────────────────────┐
   │  |ılı|  ...ange the background in the home screen.  [English] │
   └─────────────────────────────────────────────────────────┘
   ```
   - **Left:** Live audio-reactive 4-bar waveform (`20×16pt`, pulses with real mic RMS amplitude).
   - **Center:** Single-line streaming transcript with **head truncation (`...`)** so the most recently spoken words always remain legible as speech flows into the focused Mac field (or buffers locally when *After each phrase* settling mode is selected!).
   - **Right:** Tappable language pill (`English`, `Español`, etc. — `height: 26pt`, `rgba(255,255,255,0.12)`) that switches live between up to 2 configured dictation languages with one tap.
2. **Accessory Strip Morphs into Dictation Action Mode**:
   ```
   ┌───────────────────────────────────────────────────────────┐
   │  [ ••• ]  [ >_ | ⌘T | ⌄ ]   [ × | ↵ | (✓) ]     [ 👆▭ ]  │
   └───────────────────────────────────────────────────────────┘
   ```
   - App Context Capsule smoothly compresses from 3 shortcuts down to 1 primary shortcut (`[ >_ | ⌘T | ⌄ ]`) to yield space.
   - Right-side **Dictation Action Capsule** (`height: 38pt`, `glass.capsule`) expands with 3 unmistakable commit targets:
     - **`×` (Cancel):** Stops listening, dismisses pill (preserving partial transcript in local Dictation History so nothing is permanently lost).
     - **`↵` (Commit + Return):** Finalizes speech, flushes remaining text to Mac/Terminal, **and sends `Return`** (submitting a Claude Code / Codex prompt or chat message in one thumb tap!).
     - **`✓` (Commit Only — Solid White Circular Primary CTA, `34×34pt`):** Finalizes speech and commits text **without pressing Return**, allowing the user to review or edit before sending!

#### State 3 — Full Clamshell Top Accessory Strip (Exact `uploaded_media_0`)
```
┌───────────────────────────────────────────────────────────────────────────┐
│ US ⌄  [Claude][Term][Xcode][Chrome]    ━━━━━    (🎙️)  [⊞]  [↩]  [◫]  [•••] │
└───────────────────────────────────────────────────────────────────────────┘
```
- **Left:** `US ⌄` keyboard language switcher + **Pinned Mac App / Reflex Session Switcher** (up to 5 `26×26pt` squircle app icons with subtle active dot underneath; tap switches Mac app or Reflex agent pane instantly; long-press pins/unpins).
- **Center:** Subtle grabber bar (`34×4pt`) — drag vertically to adjust top/bottom split ratio or flick down to swap to Trackpad/Full-screen.
- **Right:**
  - `(🎙️)` Circular Mic button (`32×32pt`, solid white inverted highlight when ready/active, glowing **orange `#FF8A2B`** when streaming live Mac Mic).
  - `[⊞]` Grid button: toggles Reflex Agent Switcher / App Shortcuts / Emoji drawer.
  - `[↩]` Quick Return / Undo shortcut.
  - `[◫]` Toggle between Full Keyboard, Full Trackpad, or Overlay Controls.
  - `[•••]` Overflow menu (Display switcher, Audio, Camera, Settings).

---

### 3.6 Custom Shortcut Builder Sheet (`shortcut.webp` Spec)

Triggered via **long-pressing `esc` or any toolbar slot → `New shortcut`** or **`Settings → Customize toolbar → New shortcut`**:
- **Header:** `[ Cancel ]` · **`New shortcut`** · `[ Add ]` (pill buttons inside Liquid Glass sheet).
- **Live Preview Pill + `Try it` button:** Shows rendered keycap chord (e.g. `⌃⌥→` or `⌘L`) and lets the user test it directly against the live Mac before saving!
- **`Hold` Modifier Row (5 tactile keycaps in recessed well):** `🌐 fn` | `^ control` | `⌥ option` | `⇧ shift` | `⌘ command` — active modifiers illuminate in solid `#3B82F6` blue.
- **`Then press` Segmented Control:** `[ ABC | 123 | Keys | F1–F19 | ⊞ Numpad ]` with miniature playful Mac keycaps below (`Keys` tab includes `esc`, `tab`, `space`, `return`, `delete`, `⌦`, `↖ home`, `↘ end`, `⇞ pg up`, `⇟ pg dn`, `← ↑ ↓ →`).
- **Multi-step Chords (`+ Add a step`):** Supports Emacs/VS Code/tmux leader sequences (`For shortcuts like ⌘K then ⌘S` or `⌃B then c`).
- **Optional `Button label` field:** Custom short text (e.g. `URL`, `Homerow`, `Right ½`); if blank, displays the formatted glyphs (`⌘L`, `⌃⌥→`).
- **Direct Toolbar Reordering:** Touch and hold any button in the toolbar until it lifts (`scale(1.08)`, haptic `.medium`), then drag horizontally into thumb reach.

---

### 3.7 Physical Bluetooth & USB Keyboard Handling

Extends Reflex's existing guard and bridge in [frontend/runtime/voxl-overlay.ts](../frontend/runtime/voxl-overlay.ts):
1. **Zero phantom soft-keyboard popups:** When a hardware keyboard is detected (any trusted `keydown` outside soft-keyboard IME within 60s, or iOS `GCKeyboard.coalesced != nil`), suppress virtual KeyDeck auto-open on text-field focus while preserving a 1-tap `⌨️` manual override.
2. **Swap `⌘ ↔ ⌃` toggle:** Keep Reflex's Mac/PC modifier swap button for non-Apple Android/Windows keyboards so physical Mac keyboards paired to Android phones keep `⌘ = ⌘` and `⌃ = ⌃`.
3. **OS-Reserved Shortcut Escape Hatch:** Because iOS/iPadOS/Android intercept `⌘Space` (Spotlight) and `⌘Tab` (App Switcher) at the OS level, expose one-tap **`🔍 Spotlight`** and **`◫ All Mac windows (Mission Control)`** buttons in the hotbar and clamshell Row 0.
4. **Pause & Resume safety:** Automatically pause hardware forwarding while inside Reflex Settings, local search/Ask fields, or active dictation; offer `Input check` diagnostic counter in `Settings → Controls`.

---

## 4. Floating 3-Capsule Liquid Glass Bottom Hotbar & Status HUD

Used in **Unfolded Landscape (iPhone Duo / Android Fold)**, **iPad**, and **Landscape Fullscreen Phones** (exact layout from `uploaded_media_1`, `second-display-v1.mp4`, and `hero-tablet-portrait-v1.mp4`).

### 4.1 The 3-Capsule Floating Hotbar

Positioned `max(10pt, safeAreaBottom)` above the bottom edge, centered horizontally with `8–10pt` inter-capsule spacing inside an iOS 26 `GlassEffectContainer` (enabling liquid morphing when collapsing/expanding). Height: `46pt` (`42pt` on compact phones).

```
┌──────────────────────┐   ┌────────────────────────────────────────────────────────────┐   ┌─────────────────┐
│  ⚙️   🖥️   ◫   (🔵) │   │ [App]  🔊  📎  🌙  👆  ↩  ⌫  esc  ◫  🔍  ⊞  🖥️→  [+...]   │   │  🌐   🎙️   ⌨️  │
└──────────────────────┘   └────────────────────────────────────────────────────────────┘   └─────────────────┘
       Capsule 1                                    Capsule 2                                    Capsule 3
   System & Display                     Scrollable App-Context & Mac Actions                  Input & Reflex
```

#### Capsule 1 — System, Display & Input Mode (Fixed, 4 slots)
| Slot | Icon | Tap Action | Long-Press / Menu | Active State Visual |
|---|---|---|---|---|
| 1 | `⚙️` Gear | Open Reflex Settings & Connection Check sheet | Quick toggles (`High Quality` vs `Auto`, `Live Stats HUD`) | Subtle glass highlight |
| 2 | `🖥️` / `🖥️🖥️` Display | Open **Display Menu**: list physical Mac monitors + **Reflex Virtual Display** (`Larger text 960×600`, `Large 1120×700`, `Balanced 1280×800`, `More space 1440×900`, `Match device shape`, `Use only Virtual Display / Darken Mac screens`, `Bring back Mac screens`) + **Switch Machine (Your Macs / Instaboxes)** | Quick-toggle *Use only Virtual Display* | **Lit blue glyph** when Virtual Display solo mode is active |
| 3 | `◫` Controls Layout | Open **Controls Popover**: switch `Screen as trackpad` vs `Direct Touch` vs `Trackpad split`, `Overlay controls` vs `Resize display`, `Use mouse`, `Left-handed controls` | Toggle `Overlay controls` | Highlighted when split/overlay active |
| 4 | `🔵` Active Mode / Agent Badge | **Adaptive Context Slot:** Displays either active Input Mode pill (lit blue squircle when *Screen-as-Trackpad* / *Touch Mode* is engaged) OR **Reflex Agent Bead Pill** (pulsing amber count when any coding agent is waiting for approval — 1 tap opens floating Meniscus Peek/Ask card!) | Switch between Mode Indicator and Agent Bead | Electric blue squircle (mode) or breathing blue / amber-ringed Meniscus `Bead` |

#### Capsule 2 — Horizontally Scrollable App-Context & Customizable Action Strip
- **Leading Nested Pill:** Active Mac App icon (`26×26pt` rounded badge) — tapping expands/cycles that app's top shortcuts inline; fades softly at leading/trailing scroll edges via a `16pt` alpha gradient mask.
- **Default Action Order (all reorderable & customizable in `Settings → Customize toolbar`):**
  1. **`🔊` Mac Audio:** Toggle remote Mac playback audio (`voxl-audio.ts`). Auto-mutes if headphones unplug to prevent accidental speaker playback.
  2. **`📎` Send to Mac:** Native picker (`Camera` — captures directly without cluttering Photos library, `Photos`, `Videos`, `Screenshots`, `Files`). Lands in `~/Downloads/Reflex/` and auto-pastes path/image into focused Mac app or Claude/Codex terminal!
  3. **`🌙` Sleep / Wake Mac:** Puts Mac to sleep (changes to `☀️ Wake Mac` when sleeping). *Never placed on Home Screen widgets to prevent accidental taps.*
  4. **`👆` Touch Mode:** Toggle direct 1-finger touch-and-drag mode (lights up solid blue when active; ideal for Blender, Figma, timeline scrubbing).
  5. **`↩` Return** and **`⌫` Delete:** Fast thumb editing without raising the full keyboard.
  6. **`esc` Escape:** Always-reachable modal/Vim escape. Long-press → `New shortcut…`.
  7. **`◫` All Mac Windows (Mission Control):** Bypasses OS gesture conflicts.
  8. **`🔍` Spotlight:** Triggers Mac Spotlight (`⌘Space`) directly on Mac.
  9. **`⊞` Arrange Windows:** Quick submenu (`Bring window here`, `Left half`, `Right half`, `Maximize`, `Send window to next display` with toast `[Moved to Studio Display · Show]`).
  10. **`📹` Reflex Camera (Reflex-native):** Toggles phone camera passthrough to Mac `Reflex Camera` (CMIOExtension) / Linux PipeWire ([docs/desktop-media.md](desktop-media.md)); green glow when live, long-press flips front/back lens!
  11. **`📋` Paste from Phone:** Sends phone clipboard text/image straight to Mac cursor (`⌘V`).
  12. **Custom User Shortcuts:** User-created macros (`⌘L`, `⌃⌥→`, `Homerow ⌘⇧Space`, etc.).

#### Capsule 3 — Switcher, Microphone & Keyboard (Fixed, 3 slots)
| Slot | Icon | Tap Action | Long-Press Action | Active State |
|---|---|---|---|---|
| 1 | `🌐` / `✨` | Open **Reflex Ask (`⌥⌥`) & Agent Switcher** floating Meniscus bar | Quick-switch between paired Macs / open Terminals | Violet `Tone.route` shimmer while Jev routes |
| 2 | `🎙️` Mic | Start On-Device Dictation (or toggle Mac Mic per setting) | Context menu: `Dictation history`, `Type last dictation`, `Use as Mac mic`, `Start dictation` | **Blue/White** during dictation · **Solid Orange `#FF8A2B`** while streaming live audio to `Reflex Microphone` |
| 3 | `⌨️` / `▭` Keyboard | Toggle Playful Mac Virtual Keyboard (or Trackpad split) | `[ Keyboard | Trackpad | Both | Hide toolbar ]` | Lit white/blue pill when keyboard visible |

#### Collapse & Clean Fullscreen Behavior
- **Slim Collapse Handle:** A subtle `32×4pt` translucent grabber sits centered `5pt` above Capsule 3 (or swiping down on any capsule collapses the entire 3-capsule hotbar!).
- **Collapsed State:** All 3 capsules smoothly merge into a single low-profile floating grabber pill (`54×24pt` or `38×5pt` edge indicator, `opacity: 0.55`) anchored bottom-center above the home indicator. Tap or swipe up restores the 3 capsules in `280ms` (`Motion.spring`).
- **Zero-Chrome Clean Fullscreen:** Optional setting (and default when hardware keyboard + mouse are active) hides even the grabber pill after `3s` of inactivity; natural Android Back gesture / iOS bottom-edge tap restores it cleanly without colliding with OS system gestures.

---

### 4.2 Desktop Zoom

Pinch the desktop canvas to zoom. Keep the canvas unobstructed while zoomed. In the web overlay, the Display & Viewport menu offers `Zoom 2.5×` and `Zoom 100% Fit`.

---

### 4.3 Top-Right Minimal Status HUD & Top Notification Banners

#### Top-Right Status HUD (`uploaded_media_0`, `uploaded_media_1`, `compact-v1.mp4`, `shortcut.webp`)
Anchored top-right (`top: max(8pt, safeAreaTop)`, `right: max(10pt, safeAreaRight)`, auto-offset below camera punch-hole on folded covers):
- **Line 1:** Tiny `10pt` route/lock glyph (`🔒` encrypted LAN, `⚡` Tailscale, or battery lightning indicator).
- **Line 2:** Local clock (`12:09`, `type.hudClock`, crisp `0 1px 4px rgba(0,0,0,0.45)` text shadow so it reads over both light wallpapers and dark IDEs).
- **Line 3:** **Circular Battery + Link Quality Gauge (`30×30pt`)**:
  - Outer `270°` radial ring shows device battery level (`#40D187` green when charging, white `85%` normally, amber `<20%`).
  - Bottom `90°` open gap contains **5 radial quality dots** indicating live stream RTT/link health (`5` solid dots = `<15ms` LAN, `3–4` = healthy Tailscale, `1–2` amber = congested).
  - Center glyph shows `Wi-Fi` (LAN) or `Tailscale/Cellular` route icon.
- **Tap HUD:** Expands a compact Liquid Glass popover showing live `voxl` stats (`fps`, `Mbps`, `decode ms`, `pipe ms`, `mic buffer/jitter`), route label (`Same Wi-Fi` / `Tailscale`), and quick `Reconnect` / `Disconnect`.

#### Top Floating Notification Banners (Max 1 at a time, `top: max(12pt, safeAreaTop)`)
1. **Drag-Lock Pill (`hero-phone-v1.mp4`):**
   - `[ 🔒 Tap to let go ]` — luminous blue-tinted Liquid Glass capsule (`height: 34pt`, `padding: 0 14pt`) + `1.5pt` faint blue outline (`pad.dragLockOutline`) around the trackpad/canvas. Disappears on single tap release.
2. **Mac-Is-Listening Mic Banner (`iphone-mac-mic-banner.webp`):**
   - Triggered automatically when a macOS app opens `Reflex Microphone` and setting is `Ask`:
     - Translucent blue-rimmed Liquid Glass card: `⋮🎙️ Your Mac is listening` / `Use this phone as its mic?` with primary capsule `[ Use phone mic ]`, secondary `[ Always ]`, and `[ × ]`.
   - When active (`Always` or approved): compresses to slim top pill `[ 🟠 Your Mac hears this phone · Turn off ]` and turns the hotbar/deck Mic button **solid orange `#FF8A2B`**.
   - Auto-stops `1.5s` after the Mac app stops listening, or immediately on app background / phone lock / incoming call / starting on-device dictation (dictation always takes priority!).
   - If a Mac app records from a *different* mic while Reflex Mic is ready, shows quiet hint banner: `[ Zoom is using another mic · Select Reflex Microphone in app ]`.
3. **Host-Confirmed Minimal Lock Pill (`TopUnlockPill`, v1.14):**
   - Replaces the legacy bulky lower-third default card with a sleek top-center dark pill (`🔒 Unlock`, height `32pt`, anchored cleanly beneath the safe area / Dynamic Island) so the remote Mac lock screen remains completely unobstructed.
   - Tapping opens a compact biometric unlock sheet (`Continue with Face ID` / `Touch ID` + explicit `Type password` fallback that immediately raises KeyDeck).
   - **Live-Mode Truthfulness:** In live mode (`isDemoMode == false`), Reflex **never** silently clears `macScreenLocked` when `LocalAuthentication` is unavailable or fails, and never fabricates unlock success locally after Face ID. Biometric auth validates local intent and immediately opens password focus (`beginPasswordUnlock`) without spinning forever, keeping `macScreenLocked == true` until real host `locked == false` arrives. Local demo fallback is strictly gated on explicit `isDemoMode == true`.

---

## 5. Input Modes & Gesture Choreography Matrix

### 5.1 Three Pointer Modes

| Mode | When Active (Default) | 1-Finger Drag | 1-Finger Tap | 2-Finger Tap | 2-Finger Drag | 3-Finger Swipe | Visual Signifier |
|---|---|---|---|---|---|---|---|
| **1. Dedicated Trackpad** | Portrait split, Folded cover, Clamshell trackpad deck | **Pad:** Relative Mac cursor movement with velocity curve. **Canvas above (at `1.0×`):** Direct 1-finger scroll (or pan when zoomed `>1.0×`). | **Pad:** Left click at cursor. **Canvas:** Click at tapped coordinate (especially useful when pinched-in!). | Right-click (secondary click) at cursor | Inertial 2D scroll under cursor (natural direction, reversible in Settings) | Up: Mission Control · Down: App Exposé · L/R: Switch macOS Spaces | Dedicated dark/light matte pad + soft blue `44pt` finger halo (`pad.touchHalo`) |
| **2. Screen-as-Trackpad** | Whenever Trackpad is hidden (Fullscreen landscape, Unfolded flat, Keyboard-only) | **Entire desktop canvas** acts as a precision relative Mac trackpad (never fights tiny UI targets with fat fingers!) | Left click at Mac cursor (anywhere on screen) | Right-click at Mac cursor | Inertial 2D scroll under Mac cursor | Up: Mission Control · Down: App Exposé · L/R: Switch macOS Spaces | Mode badge lit blue in Capsule 1 |
| **3. Direct Touch Mode** | Manually toggled via `👆` button in Capsule 2 / Controls popover | **Immediate click-down + drag** at exact finger coordinate (ideal for Blender orbits, Figma canvas, scrubbing sliders, iOS-like dragging) | Click at exact finger coordinate | Right-click at midpoint | Inertial 2D scroll (and pinch-to-zoom) | Disabled (passes through to app / canvas) | `👆` button lit solid blue in Capsule 2 |

### 5.2 Precision Drag-and-Drop Choreography (Three Ergonomic Methods)

Dragging macOS windows or selecting text on glass fails if users run out of trackpad room. Reflex implements all three Nimvo drag methods:

1. **Long-Press Drag Lock (Primary — zero finger-cramp):**
   - Rest 1 finger stationary on Trackpad (or Screen-as-Trackpad) for **`350ms`**.
   - Device fires crisp rigid haptic tick; blue perimeter outline illuminates; `[ 🔒 Tap to let go ]` pill appears; macOS receives `mouseDown` and **locks it held**.
   - **Lift finger** and slide repeatedly across the pad (infinite clutch/ratchet distance — even across monitors!).
   - **Tap once anywhere** to send `mouseUp` and drop.
2. **Two-Finger Split Drag (Power users):**
   - Hold Finger 1 stationary until `350ms` haptic tick engages drag-lock; slide Finger 2 simultaneously to move the dragged object. (If both fingers land together within `<100ms`, it resolves as 2-finger scroll instead.)
3. **Double-Tap-and-Drag (MacBook Trackpad Muscle Memory):**
   - Rapid tap-down, tap-hold (`<220ms` inter-tap), and immediately drag; releases `mouseUp` on finger lift (`150ms` grace window for clutch).

### 5.3 Pointer Tracking Curve & Smart Auto-Keyboard

- **Velocity-Sensitive Tracking Speed:** Configurable `0.5×` to `2.0×` (default `1.0×`). Uses a macOS-like S-curve acceleration: sub-`120 pt/s` movement applies `0.65×` precision damping so users hit `8px` Xcode breakpoints or traffic-light window dots on the first try; fast flicks (`>600 pt/s`) scale up to `2.4×` so one thumb sweep crosses a 4K monitor.
- **Auto-Keyboard on Text Field Focus (Outside Fullscreen):** Reuse and extend Reflex's existing I-beam cursor analyzer in [voxl-overlay.ts](../frontend/runtime/voxl-overlay.ts) (`analyzeCursorUrl` + macOS AX focused-element signal from Reflex companion):
  - When tapping a text field on the Mac (and no physical keyboard was used in the last 60s), smoothly swap the lower Trackpad deck to KeyDeck (`Motion.enter`, `240ms`), and automatically return to Trackpad when clicking outside text fields (toggleable in `Settings → Controls → Auto-show keyboard`).
- **Zoom Interaction Rules:**
  - Pinch outward on the desktop canvas zooms smoothly (`1.0×`–`4.0×`) anchored at pinch midpoint.
  - Pinching on the **lower Trackpad** sends a native macOS pinch-zoom magnification event to the Mac app under the pointer (e.g., zooming a Figma artboard or Xcode canvas!).

---

## 6. Multi-Posture & Foldable Specifications

### 6.1 Five Supported Device Postures

| Posture | Detection Trigger | Screen Split / Layout | Primary Input Deck | Chrome Overlay |
|---|---|---|---|---|
| **1. Folded Cover Screen** (iPhone Duo 5.4" cover, Galaxy Z Fold / Magic V cover) | Narrow width `<380pt`, `isFolded == true` (or cover display ID) | **Top 48%:** Live Mac display (auto-matched aspect ratio) · **Bottom 52%:** One-handed Trackpad + **Machined Right-Edge Scroll Wheel** | Trackpad (`85%` width) + vertical scroll strip (`15%` width, `34pt` wide, engraved horizontal tick lines + centered `↕` thumb cue, blue press ripple). Bottom 3-part dock: Left capsule `[⌨️ ⚙️ Agent]`, Center **Big Blue Circular Mic (`44pt`)**, Right capsule `[↩ ⌘]`. | Top-right HUD tucked cleanly below punch-hole camera (`1:05` + quality ring). |
| **2. 90° Clamshell / Tabletop Mode** (iPhone Duo iOS 27.1+ hinge `65°–135°`; Android `FoldingFeature.State.HALF_OPENED` + `Orientation.HORIZONTAL`) | Native fold sensor / `FoldingFeature` / CSS `vertical-viewport-segments: 2` | **Top Half (above hinge − 7pt):** Edge-to-edge Remote Mac (zero bottom bar over macOS Dock!) · **Hinge Gutter (`14pt`):** Pure black/deck-shell dead zone · **Bottom Half (below hinge + 7pt):** Full-width Deck | **Keyboard Mode (default when typing):** Full 6-Row Playful Mac Keyboard + Clamshell Top Accessory Strip (`US ⌄` + pinned Mac apps + white circular Mic + `⊞ ↩ ◫ •••`). **Trackpad Mode:** Full-width glass Trackpad (`↖ Trackpad · Tap to click · Hold to drag`) + slim bottom strip (`[⌨️ >_ 💬]` \| `[Blue 🎙️]` \| `[return ⌘]`). | Top-right minimal clock + battery/signal ring only. Optional `🔒 Connected` / `100% Fit` / `⤢` corner pills in Trackpad mode. |
| **3. Unfolded Flat Landscape** (iPhone Duo 7.6" open, Android Fold open, iPad) | Unfolded `FLAT` state (`hinge > 155°`) or width `≥680pt` landscape | **100% Full-Bleed Remote Mac Display** (`Match device shape` virtual display fills entire canvas at `2×` HiDPI) | **Screen-as-Trackpad** by default. Raising KeyDeck either **Overlays** floating dark glass 6-row keyboard over lower 46% (default — zero macOS window reflow!) or **Resizes** virtual display to top 54%. | **Floating 3-Capsule Liquid Glass Bottom Hotbar** + Top-Right Status HUD (collapsible to slim grabber pill). |
| **4. Regular Portrait Phone** (iPhone 15–17 / Pro, Android slab) | Width `360–440pt`, height `> width`, not folded | **Top 56%:** Live Mac display · **Middle:** Floating compact pill (`[— \| 🖥️ \| app shortcuts \| ⌄]`) · **Bottom 44%:** Trackpad OR Compact 5-Row Mac Keyboard | **Trackpad Default:** Dark/Light matte pad with bottom corner thumb buttons: **`[⌨️]` bottom-left** and **`[🎙️]` bottom-right** (`44×44pt` Liquid Glass circles, swappable via *Left-handed controls*). **Keyboard Mode:** Compact 5-Row Playful Mac Keyboard + Top Action/Dictation Strip (`uploaded_media_2`). | Top-right minimal HUD (yields to Dynamic Island / iOS status bar safe area). |
| **5. Landscape Slab / Stand + External Keyboard & Mouse** | Regular phone rotated landscape OR hardware kbd + pointer attached | **100% Full-Bleed Remote Mac** | Hardware keyboard/mouse OR Screen-as-Trackpad | 3-Capsule Hotbar (auto-collapses to minimal grabber after `3s` when hardware keyboard active; natural Back/edge swipe exits cleanly). |

### 6.2 Virtual Display Shape Matching & Debounced Posture Transitions

1. **HiDPI Virtual Display Presets** (when macOS host enables Reflex Virtual Display):
   - `Larger text` (`960 × 600` @2×) — highest readability on 5.4" cover or portrait phone
   - `Large text` (`1120 × 700` @2×) — comfortable portrait / clamshell default
   - `Balanced` (`1280 × 800` @2×) — default on unfolded 7.6" Duo / Fold
   - `More space` (`1440 × 900` @2×) — code + simulator side-by-side in clamshell/iPad
2. **`Match device shape` (host-gated via stream resize setting):** Debounces posture and target aspect updates (`250ms`) via `reflex:native-posture` after physical hinge motion stops so layout never thrashes mid-fold; host-side display mode changes apply only when remote resize is enabled on the paired Mac. Toggleable OFF in Display Menu to lock a fixed resolution.
3. **Solo Virtual Display (`Use only Reflex Display`):** Mirrors Nimvo's couch/headless workflow—moves all open macOS windows onto the phone-shaped virtual display and darkens physical Mac monitors (`Darken other displays` ON by default). Restores physical screens immediately on clean disconnect (or after `10s` drop timeout) and when sitting back at the Mac.
4. **State Preservation Across Posture Morphs:** Unfolding from Cover → Clamshell → Flat **never** drops the WebSocket/`voxl` video stream, never clears an active dictation session, never loses latched modifiers, and preserves active camera/mic passthrough.

---

## 7. Reflex-Native Integration & PWA Alignment Requirements

### 7.1 Integrating Nimvo Ergonomics into Reflex's 5-Tab Shell

Reflex's mobile app has five primary destinations (`Agents`, `Feed`, `Desktops`, `Profiles`, `Settings` — see [web/index.html](../web/index.html)).

- **When on `Agents`, `Feed`, `Profiles`, `Settings`:** Retain Reflex's Meniscus bottom glass tabbar + floating Ask compose dock (`--tabbar-h: 58px` + safe area), upgraded with Meniscus Liquid Glass capsule styling (`glass.capsule`, `glass.rimTop`) and live breathing `Bead` indicators.
- **When opening a Terminal Pane (from `Agents`):** Replace the current `.sdock` / `.rkbd` programmer keyboard with **Reflex KeyDeck (Compact Portrait / Clamshell)** in **Terminal Mode**:
  - Top Accessory Strip shows `[ ••• ]` + **Active Harness/Session Pill** (`[ Claude icon | /clear | ⇧Tab | Esc | ⌄ ]`) + `[ 🎙️ Dictate ]` + `[ ⌄ Hide ]`.
  - Corner-flick alternates default **ON** in Terminal Mode so `~ - = [ ] { } | ; : ' " / ?` and Spacebar arrows remain 1-flick instant!
  - Live Dictation streams directly into the active agent prompt (with `↵` to submit and `✓` to review first!).
- **When streaming a Machine (from `Desktops`):** Enters the **Full Nimvo-Grade Remote Desktop Stage** described in Sections 3–6, hiding Reflex's 5-tab bar completely and surfacing:
  - **Exit/Back** via top-left subtle back pill (when HUD expanded) or native edge-swipe / Android Back gesture.
  - **Meniscus Agent Bead** inside Capsule 1/3 so blocked agents still surface instantly as a floating Meniscus Peek/Ask overlay right on top of your remote Mac!
  - **Native Reflex Mic & Camera Hooks:** Wire Capsule 2's `📹 Camera` and Capsule 3's `🎙️ Use as Mac mic` directly to Reflex's existing `ReflexMicrophone.driver` / PulseAudio `Reflex_Microphone` and `Reflex Camera` CMIOExtension / PipeWire pipeline ([docs/desktop-media.md](desktop-media.md)).

### 7.2 Cross-Platform Implementation & Graceful Degradation Matrix

| Capability | Native iOS / iPadOS (26+ / Duo 27.1+) | Native Android (API 30+, Foldables) | Reflex Web PWA (Safari / Chrome) |
|---|---|---|---|
| **Liquid Glass Chrome** | SwiftUI `.glassEffect(.regular, in:)` + `GlassEffectContainer(spacing: 10)` + `.glassEffectID` | Jetpack Compose `RenderEffect.createBlurEffect(28f)` / Haze library + `1dp` specular top gradient border | `backdrop-filter: blur(28px) saturate(180%)`, layered `box-shadow` top specular rim; `@supports not (backdrop-filter)` falls back to `rgba(24,26,32,0.95)` |
| **Fold / Hinge Detection** | iOS 27.1 Duo fold-angle & posture APIs (`UIWindowScene` fold geometry) | Jetpack WindowManager `WindowInfoTracker.windowLayoutInfo()` (`FoldingFeature.State.HALF_OPENED`, `bounds`, `orientation`) | CSS Viewport Segments API (`@media (vertical-viewport-segments: 2)`, `env(viewport-segment-top 0 1)`) + `window.viewport?.segments`; fallback to aspect-ratio + manual `Clamshell` toggle in Controls |
| **KeyDeck Rendering** | Native SwiftUI `Canvas`/pre-laid-out view grid + `CoreHaptics` | Native Jetpack Compose `Layout` with pointer-input coroutine loop + `HapticFeedbackConstants.KEYBOARD_TAP` | Mounted DOM grid (evolved [controller.ts](../frontend/src/keyboard/controller.ts)) with CSS variables for backlit blue glow, zero DOM reflows per keystroke, `touch-action: none` |
| **On-Device Dictation** | Apple on-device `Speech` (`SFSpeechRecognizer` `requiresOnDeviceRecognition = true`) + streaming partial results | Android on-device `SpeechRecognizer` (`createOnDeviceSpeechRecognizer`) + partial results | Web Speech API (`SpeechRecognition` `interimResults = true`) where supported; graceful fallback to hidden focused `<input>` for native OS keyboard dictation |
| **Live Mac Mic Passthrough** | `AVAudioEngine` 48kHz mono Opus → Reflex `voxl` mic WebSocket | Android `AudioRecord` 48kHz mono Opus → Reflex `voxl` mic WebSocket (already supported via WebView/native bridge) | Existing `getUserMedia` + WebAudio Opus publisher in `voxl-overlay.ts` over Tailscale HTTPS |
| **Biometric Unlock** | `LocalAuthentication` (Face ID / Touch ID) + `kSecAttrAccessibleWhenUnlockedThisDeviceOnly` Keychain | Android `BiometricPrompt` + hardware-backed Android Keystore `KeyGenParameterSpec` | WebAuthn / PRF where available, otherwise standard password prompt via KeyDeck (never store plaintext password in `localStorage`) |
| **Multi-Touch 3-Finger Gestures** | Native `UIPanGestureRecognizer` (`minimumNumberOfTouches = 3`) overriding system undo bar via `editingInteractionConfiguration = .none` | Native multi-pointer gesture detector (`MotionEvent.pointerCount == 3`) | `PointerEvent` active-pointer map (`activePointers.size === 3`) on `#surface` with `touch-action: none` (note: iOS Safari system 3-finger bar fallback is 1-tap `◫ Mission Control` button in hotbar!) |
| **Keyboard Safe Areas & Viewport** | Native `safeAreaInsets` + `.ignoresSafeArea(.keyboard)` when KeyDeck is active | `WindowInsets.ime` / `displayCutout` / `navigationBars` | `<meta name="viewport" content="... viewport-fit=cover, interactive-widget=resizes-content">` + `window.visualViewport` resize guard (already in [voxl-overlay.ts](../frontend/runtime/voxl-overlay.ts)) |

### 7.3 Required PWA CSS / Runtime Alignment Rules

To keep the PWA indistinguishable in craft from the native iOS and Android apps:
1. **Unify CSS tokens in [web/styles.css](../web/styles.css):** Add the `--glass-*`, `--deck-*`, `--key-*`, `--pad-*`, and `--mic-live` tokens from Section 2.1 under both `:root` (light) and dark-theme selectors, and migrate `.rkbd` to soft-matte rounded tiles inside a recessed double-bordered keywell.
2. **Replace `#rx-holdbar` with KeyDeck:** Remove the legacy `#rx-holdbar` strip in [frontend/runtime/voxl-overlay.ts](../frontend/runtime/voxl-overlay.ts) once KeyDeck supports `mode: 'desktop'` (discrete `keydown`/`keyup` + customizable Homerow/Spotlight shortcuts in the top accessory strip).
3. **Replace legacy `#tools` on touch with the 3-Capsule Hotbar:** On touch/mobile postures, upgrade voxl's `#tools.touch` bar into the collapsible **3-Capsule Liquid Glass Bottom Hotbar** (Section 4.1) while keeping clean fullscreen hide-on-back behavior intact.
4. **Single shared layout schema:** Define Compact Portrait (5-row), Full Clamshell (6-row), and Symbol/Fn layer definitions in one declarative JSON/TS schema (`frontend/src/keyboard/keydeck-layouts.ts` mirrored in Swift/Kotlin) so key weights, dual legends, flick alternates, and shortcut presets never drift across platforms.

---

## 8. Implementation Verification & Acceptance Criteria

Before marking any platform implementation complete, verify every item below:

- [ ] **Visual Craft Parity:**
  - [ ] KeyDeck renders outer frosted deck (`22–26pt` radius), centered grabber, `44pt` accessory strip, recessed double-bordered keywell (`14–15pt` radius), and soft-matte continuous-corner keycaps in both Dark and Light schemes.
  - [ ] Dual-legend number/symbol keys stack primary on top (`94%`) and shifted symbol below (`44%`), inverting contrast immediately when `⇧` is engaged.
  - [ ] Clamshell/full key presses illuminate with electric-blue backlit LED glow (`#3B82F6` + soft bloom) within `<16ms` (zero frame drop at 120Hz).
  - [ ] Unfolded landscape displays the 3 distinct separated Liquid Glass bottom capsules + top-right clock & circular battery/signal-dot ring.
- [ ] **Ergonomics & Input Fidelity:**
  - [ ] Compact Portrait supports both Nimvo clean typing AND optional Code Keys corner-flicks + dedicated Symbol/Fn layer without obstructing neighboring keys during fast typing bursts.
  - [ ] Clamshell Row 0 media/function strip switches cleanly to `F1–F12` under `fn`; Row 5 renders a true half-height inverted-T arrow cluster (`←`, stacked `↑`/`↓`, `→`).
  - [ ] Long-press drag-lock (`350ms` haptic tick → `[🔒 Tap to let go]` pill + faint blue perimeter outline → lift & multi-swipe drag → tap to drop) works reliably across monitors.
  - [ ] All 3 pointer modes (Dedicated Trackpad, Screen-as-Trackpad, Direct Touch) plus 2-finger right-click/scroll, 3-finger Mission Control/Spaces, and pinch-to-zoom match Section 5.
  - [ ] Dictation flow: floating live transcript pill surfaces above tray, App-Shortcut capsule compresses smoothly, `×` / `↵` / solid-white `✓` actions behave exactly as specified, and long-pressing Mic distinguishes on-device Dictation from orange live `Reflex Microphone` passthrough.
- [ ] **Foldable & Reflex Integration:**
  - [ ] Folded cover (right-edge machined scroll wheel + big blue mic), 90° clamshell (`14pt` crease dead zone, top display + bottom 6-row keyboard/trackpad), and 7.6" flat unfolded postures transition smoothly (`Motion.spring`, `250ms` debounced virtual-display resize) without dropping the stream or losing active modifiers/dictation.
  - [ ] Meniscus `Bead` inside the hotbar reflects live agent status (working blue / blocked amber) and opens a floating Ask/Peek overlay without disconnecting the desktop stream.
  - [ ] Reduced-motion mode disables movement/blur/breathing while preserving opacity and key-press feedback.

---

## 9. Meniscus × Nimvo 1.14 Architecture & Formal Laws

### 9.1 Unified Slim Toolbar, Independent Input Modes & Live Focus + Command Grid

- **Unified Slim Toolbar:** Collapses the desktop chrome into a single low-profile glass toolbar / 3-capsule dock (`44pt` target height) that dims cleanly during active pointer streams and collapses to a single floating grabber pill.
- **Independent Input Modes:** Pointer mode (`Trackpad`, `Screen as Trackpad`, `Direct Touch`), virtual keyboard visibility (`KeyDeck`), and overlay vs. split layout are tracked as orthogonal state variables—switching pointer mode never tears down an active stream, and hardware keyboard attachment suppresses virtual KeyDeck automatically while keeping manual override available.
- **Live Focus + Command Grid:** Combines live agent supervision (breathing Meniscus Agent Bead + floating Peek/Ask sheet + Command Palette via double-Option / `⌘K`) directly alongside the active desktop or terminal viewport without disconnecting the session.
- **Zero-Reload Native Posture Bridge (`reflex:native-posture`):** On iOS/iPadOS/iPhone Duo, `PairedWebScreen` observes `DuoPostureEngine.$geometry` (`transition: "folding"`) and `DuoPostureEngine.$settledDisplayTarget` (`transition: "settled"` after the `250ms` debounce), normalizes `DevicePosture.unfoldedFlat` to `"landscape"` to match voxl's `PostureName` contract, and delivers posture through a single bridge path without changing the document URL or reloading the WebView:
  ```js
  if (typeof window.__reflexNativePosture === 'function') window.__reflexNativePosture(detail);
  else window.dispatchEvent(new CustomEvent('reflex:native-posture', { detail }));
  ```
  so `#desktops` forwards the posture payload once into `#desktopViewer` without duplicate event dispatch.

### 9.2 Actionable Lock-Screen Approvals, WidgetKit Quick-Connect & macOS TCC Observer

- **Actionable Lock-Screen Notifications (`REFLEX_APPROVAL` & `REFLEX_APPROVAL_SHOW_ME`):**
  - Registers two `UNNotificationCategory` definitions:
    - `REFLEX_APPROVAL` (`SHOW_ME`, `DENY`, `APPROVE`) — attached **only** when the daemon explicitly supplies distinct `approveKey` and `denyKey` matching real item options AND a non-empty `approvalNonce` (or a pending CUA lease ID). Zero client-side substring matching or first/last option guessing is performed.
    - `REFLEX_APPROVAL_SHOW_ME` (`SHOW_ME` only) — used for all multi-option, reversed, localized, single-option, persistent-grant, or nonce-less prompts.
  - Actions:
    1. `SHOW_ME` (`.foreground`, `"Show Me"`): deep-links directly into the exact agent pane (`reflex://approval/<id>?pane=<pane>&machine=<machine>&mode=show`) or paired desktop stream (`reflex://desktop/<id>`), validating desktop IDs against paired inventory before opening.
    2. `DENY` (`.destructive`, `.authenticationRequired`, `"Deny"`): dispatches an authenticated denial (`source: "notification"`, `authenticated: true`, `approvalNonce`/`requestId`, `pane`, `intent: "deny"`) to `/api/answer` or pending-only `action: "deny"` (never `"stop"`) to `/api/desktops/control`.
    3. `APPROVE` (`.authenticationRequired`, `"Approve"`): rejects locally only when an explicit daemon-provided `expiresAtMs` is in the past; otherwise dispatches an authenticated approval (`source: "notification"`, `authenticated: true`, `approvalNonce`/`requestId`, `pane`, `intent: "approve"`) to `/api/answer` or `/api/desktops/control`.
  - **Honest Queued-vs-Executed Reporting & Lifecycle:** HTTP 200 from `/api/answer` enqueues a dispatch (`queued: true`, dispatch `id`) and reports `"Approval queued for Mac"` / `"Denial queued for Mac"` rather than claiming already-executed confirmation; 409/423/error responses surface explicit failure text. Notification identifiers are scoped to the paired server origin and invalidated on pairing/origin change; `UNNotificationDismissActionIdentifier` is ignored cleanly; foreground focus is checked before marking a revision delivered; failed `UNUserNotificationCenter.add` calls are retried instead of consuming the revision; and delivered notifications are reconciled on cold start.
  - **Honest Local Delivery Model:** Reflex schedules **local** `UNNotificationRequest`s while the app is connected/active (via `/ws/state` and REST polling) whenever `ReflexMobileStore` observes new pending prompts and the app is not foreground-focused on that item. There is no fabricated APNs push relay server.
- **WidgetKit Quick-Connect (`ReflexWidget` + App Group `group.ai.reflex.mobile`):**
  - Both `ReflexiOS` and `ReflexWidget` carry the real `com.apple.security.application-groups` entitlement (`group.ai.reflex.mobile`).
  - `ReflexMobileStore` persists live `ReflexWidgetSnapshot` payloads (`id`, `name`, `online`, `live`, `locked`, `workingAgents`, `blockedAgents`, `updatedAt`) to `UserDefaults(suiteName: "group.ai.reflex.mobile")` (never silently falling back to isolated `.standard` defaults — surfacing a visible diagnostic status if unprovisioned) and clears them on `unpair()`. Both `phase == "running"` (emitted by `daemon/native/src/desktop.rs`) and `phase == "live"` are treated as live.
  - Small & Medium Meniscus glass widgets render real persisted machines only (zero hardcoded fake machines in live timelines), deep-linking live machines to `reflex://desktop/<id>` (consumed only when `window.__reflexOpenDesktop(...)` confirms `{ ok: true }`) and routing empty/unpaired widget state to `reflex://pair` (never hardcoded `reflex://desktop/this-mac`), with **no Sleep or Shutdown buttons** on the Home Screen.
- **Host-Confirmed Unlock Bridge (`locked` / `unlock-request`):**
  - On live paired desktop streams, `PairedWebScreen` handles `locked` / `hostLocked` and `unlock-request` messages from the web bridge, updating per-machine lock state & widget snapshots and presenting a local Face ID / Touch ID (`LAContext`) confirmation sheet before returning focus to the stream for manual macOS password entry (never pretending Face ID unlocked macOS).
- **Opt-In macOS TCC / Permission Dialog Observer (`TCCObserver`):**
  - Strictly opt-in (`Settings.watchMacPermissions`, default `false`). Requires an actual supervised local desktop (`phase == "running"` / `"live"` or active remote viewer — not merely a working local terminal agent), rechecks the opt-in setting after async awaits, inspects on-screen WindowServer owner metadata (`UserNotificationCenter`, `CoreServicesUIAgent`, `SecurityAgent`) without leaking window titles, posts an owner-only view-only notice (`kind: "update"`) via `POST /api/feed/post` linking to `reflex://desktop/this-mac` with a `"Dismiss"` action, and marks a dialog seen only after receiving HTTP 2xx from `/api/feed/post`. Reflex **never** spoofs clicks or keystrokes on macOS security dialogs.

### 9.3 `gdp-wired` Formally Proven Laws

All critical state machines across the Reflex core and mobile bridges are governed by kernel-checked `gdp-wired` invariants:
- **Modifier Transition Law (`KeyboardModifiers`):** One-shot modifiers (`⌃ ⌥ ⌘ ⇧ fn`) clear atomically after emitting a single non-modifier chord, while locked modifiers survive `consumeOneShots()`.
- **Paired Hardware Key Dispatch Invariant:** Desktop shortcut helpers (including `triggerMissionControl()` `Ctrl+ArrowUp`) always emit paired `keydown` + `keyup` events—zero dangling held keys.
- **350ms Drag-Lock Law (`drag_lock_requires_350ms`):** Drag-lock cannot engage for holds `< 350ms`, preventing accidental sticky drags during normal taps.
- **Terminal Ownership Law (`TerminalOwnership`):** Observing a Mac-owned terminal blocks silent viewport resizes until explicit takeover (`Fit to phone`), preventing PTY layout thrash.
- **Feed Merge & Routing Laws (`Merge`, `FeedRoute`):** Stale peers cannot reopen closed posts; peer closures converge deterministically; direct human mentions route urgently.
- **Host-Confirmed Lock & Approval Truthfulness:** Neither remote unlock nor lock-screen approval/denial may fabricate local success without explicit host confirmation (except explicit `isDemoMode` unlock previews).
