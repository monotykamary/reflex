// Reflex Optimistic Typing — non-destructive cell-grid predictive echo for
// high-latency terminals (remote Macs, Instabox/Boat cloud sandboxes, and
// phones over Tailscale/cellular).
//
// Why a cell-grid overlay instead of mutating the VT100 byte stream:
//   - Coding agent TUIs (Claude Code, pi, Codex, agy, opencode) redraw with
//     DEC 2026 synchronized frames and cursor-relative escape sequences, and
//     animate spinners/timers on other rows while you type.
//   - Mutating xterm's buffer directly fights cursor-relative redraws, stomps
//     box borders, and flickers on every spinner frame.
//   - Here xterm's buffer stays 100% pure. Predictions render in a lightweight
//     overlay aligned to exact cell coordinates and reconcile against the
//     actual rendered buffer cells after xterm parses each incoming frame.
//
// Safety invariants:
//   - Hard-blocked on alternate screen (vim/less/htop), scrolled-up views,
//     password/secret prompts, numbered choice menus, and mid-line real text.
//   - Never overwrites right-side box borders (│ ┃ ║) or right-aligned hints.
//   - Silent RTT probe on local links -> zero visual change on fast localhost.
//   - Watchdog (1200–2400 ms) + cooldown (5000 ms) clears any unconfirmed prediction
//     on silent/no-echo prompts or command-mode programs.

(() => {
  const RTT_THRESHOLD_MS = 45
  const RTT_FAST_SKIP_MS = 25
  const RTT_STALE_MS = 10_000
  const BURST_IDLE_MS = 400
  const EMA_ALPHA = 0.3
  const WATCHDOG_MS = 1_200
  const FREEZE_MAX_MS = 400
  const COOLDOWN_MS = 5_000
  const POPPED_TTL_MS = 600
  const MAX_PENDING = 64

  const PASSWORD_RE =
    /\b(?:password|passphrase|passcode|pin|secret|token|otp|verification\s+code|enter\s+(?:key|pass))(?:\s*[:?>]?\s*$|\s+(?:for|of)\s+[^\r\n]{1,80}[:?>]\s*$)/i
  const MENU_ROW_RE = /(?:^\s*(?:[│┃║▎▌]\s*)?[❯>▸•›]\s*\d+[.)]\s|\[[yYnN]\/[yYnN]\]\s*$|\([yYnN]\/[yYnN]\)\s*$)/
  const PROMPT_ROW_RE = /^\s*(?:[│┃║▎▌]\s*)?(?:[❯>$%#]|›)\s/
  const ALT_PROMPT_ROW_RE = /^\s*(?:[│┃║▎▌]\s*)?(?:[❯>$%]|›)\s/
  const TUI_EDITOR_PROMPT_RE = /^\s*(?:[│┃║▎▌]\s*)?(?:[❯›>])(?:\s|$)/
  const TUI_GLYPH_PROMPT_RE = /^\s*(?:[│┃║▎▌]\s*)?[❯›](?:\s|$)/
  const ACCENT_ROW_RE = /^\s*[┃▎▌]\s/
  const RULE_ROW_RE = /^[\s─━═╌┄▀▄╭╮╰╯┌┐└┘├┤┬┴┼╹╻\-=_]+$/
  const RULE_GLYPH_RE = /[─━═╌┄▀▄]/g
  const VIM_STATUS_RE = /(?:--\s*(?:NORMAL|VISUAL|REPLACE|SELECT)\b|\b\d+,\d+(?:-\d+)?\s+(?:Top|Bot|All|\d+%)\s*$)/
  const PAGER_STATUS_RE = /^(?::|lines\s+\d+|Manual page|\(END\)|byte\s+\d+)/
  const HTOP_RE = /F1Help.*F10Quit|^\s*PID\s+USER\s+/
  const BORDER_CHARS = new Set(['│', '┃', '║', '▏', '▕', '┤', '╡', '╢', '╣', '┐', '┘', '╮', '╯'])

  function isSingleCellPrintable(chunk) {
    if (typeof chunk !== 'string' || chunk.length === 0) return false
    const chars = Array.from(chunk)
    if (chars.length !== 1) return false
    const cp = chars[0].codePointAt(0) || 0
    return (cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff)
  }

  function isBackspace(chunk) {
    return chunk === '\x7f' || chunk === '\x08'
  }

  function isEnter(chunk) {
    return chunk === '\r' || chunk === '\n'
  }

  function isControl(chunk) {
    if (typeof chunk !== 'string' || chunk.length === 0) return false
    const code = chunk.charCodeAt(0)
    return code < 0x20 || code === 0x7f
  }

  function cellChar(cell) {
    if (!cell || !cell.ch) return ' '
    return cell.ch
  }

  function isBlank(cell) {
    const ch = cellChar(cell)
    return ch === ' ' || ch === '\u0000'
  }

  function isCellMuted(cell) {
    return !!(cell && (cell.isDim || cell.isMuted))
  }

  function cellBg(cell) {
    return cell && typeof cell.bgHex === 'string' && cell.bgHex ? cell.bgHex : null
  }

  function hexLum(hex) {
    if (!hex || hex.length < 7 || hex[0] !== '#') return 0
    const n = parseInt(hex.slice(1, 7), 16)
    if (Number.isNaN(n)) return 0
    const r = (n >> 16) & 255
    const g = (n >> 8) & 255
    const b = n & 255
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
  }

  function isRuleLine(text) {
    if (!text) return false
    const trimmed = text.trim()
    if (trimmed.length < 6) return false
    if (!RULE_ROW_RE.test(text)) return false
    const glyphs = text.match(RULE_GLYPH_RE)
    return !!(glyphs && glyphs.length >= 6) || /^[-=_]{8,}$/.test(trimmed)
  }

  function nextEma(prev, sample) {
    return prev === null ? sample : prev * (1 - EMA_ALPHA) + sample * EMA_ALPHA
  }

  function findIsolatedInverseCol(screen, row) {
    const cols = screen.cols
    let found = -1
    for (let c = 0; c < cols; c++) {
      const cell = screen.getCell(row, c)
      if (!cell || !cell.isInverse) continue
      const leftInv = c > 0 && !!screen.getCell(row, c - 1)?.isInverse
      const rightInv = c + 1 < cols && !!screen.getCell(row, c + 1)?.isInverse
      if (leftInv || rightInv) continue
      if (found >= 0) return -1 // ambiguous: multiple isolated inverse cells
      found = c
    }
    return found
  }

  function findIsolatedCursorBgCol(screen, row) {
    const cols = screen.cols
    const themeBg = typeof screen.themeBgHex === 'string' ? screen.themeBgHex : '#1a1b26'
    let found = -1
    for (let c = 0; c < cols; c++) {
      const cell = screen.getCell(row, c)
      const bg = cellBg(cell)
      if (!bg) continue
      const leftBg = c > 0 ? cellBg(screen.getCell(row, c - 1)) : null
      const rightBg = c + 1 < cols ? cellBg(screen.getCell(row, c + 1)) : null
      // Isolated 1-cell block whose neighbors share the surrounding surface bg.
      if (leftBg === bg || rightBg === bg) continue
      if (c > 0 && c + 1 < cols && leftBg !== rightBg) continue
      const surround = c > 0 ? leftBg || themeBg : rightBg || themeBg
      if (Math.abs(hexLum(bg) - hexLum(surround)) < 0.25) continue
      if (found >= 0) return -1
      found = c
    }
    return found
  }

  function findIsolatedCursorCol(screen, row) {
    const inv = findIsolatedInverseCol(screen, row)
    if (inv >= 0) return {col: inv, kind: 'inverse'}
    const bgCol = findIsolatedCursorBgCol(screen, row)
    if (bgCol >= 0) return {col: bgCol, kind: 'bg'}
    return null
  }

  function looksLikePagerOrEditor(screen) {
    const bottomStart = Math.max(0, screen.rows - 2)
    for (let r = bottomStart; r < screen.rows; r++) {
      const t = screen.getRowText(r).trim()
      if (!t) continue
      if (VIM_STATUS_RE.test(t) || PAGER_STATUS_RE.test(t) || HTOP_RE.test(t)) return true
    }
    const topEnd = Math.min(screen.rows, 6)
    for (let r = 0; r < topEnd; r++) {
      const t = screen.getRowText(r)
      if (HTOP_RE.test(t)) return true
    }
    return false
  }

  function isInsideInputBox(screen, row) {
    const text = screen.getRowText(row)
    if (MENU_ROW_RE.test(text)) return false
    if (row < Math.max(0, screen.rows - 16)) return false

    // 1. Rule-sandwiched input box (pi, Claude Code, Codex, agy, amp):
    //    horizontal rule within 1..6 rows above AND within 1..6 rows below.
    let ruleAbove = false
    for (let up = 1; up <= 6 && row - up >= 0; up++) {
      const prev = screen.getRowText(row - up)
      if (MENU_ROW_RE.test(prev)) break
      if (isRuleLine(prev)) {
        ruleAbove = true
        break
      }
    }
    let ruleBelow = false
    for (let dn = 1; dn <= 6 && row + dn < screen.rows; dn++) {
      const next = screen.getRowText(row + dn)
      if (MENU_ROW_RE.test(next)) break
      if (isRuleLine(next)) {
        ruleBelow = true
        break
      }
    }
    if (ruleAbove && ruleBelow) return true

    // 2. Left-accent / shaded card input box (OpenCode, amp, agy):
    //    leading ┃ / ▎ / ▌ bar near bottom, with shaded bg or bottom rule.
    if (ACCENT_ROW_RE.test(text)) {
      if (ruleBelow || ruleAbove) return true
      // Check if interior cells carry a non-default card background color.
      for (let c = 1; c < Math.min(screen.cols, 12); c++) {
        if (cellBg(screen.getCell(row, c))) return true
      }
    }
    return false
  }

  function rowHasPromptContext(screen, row, allowShellHash = true) {
    const text = screen.getRowText(row)
    if (MENU_ROW_RE.test(text)) return false
    if (isInsideInputBox(screen, row)) return true
    const re = allowShellHash ? PROMPT_ROW_RE : ALT_PROMPT_ROW_RE
    if (re.test(text)) return true
    // Multi-line TUI input box continuation row: look up to 3 lines above for a prompt start
    // without crossing a horizontal rule divider.
    for (let up = 1; up <= 3 && row - up >= 0; up++) {
      const prev = screen.getRowText(row - up)
      if (isRuleLine(prev)) return false
      if (MENU_ROW_RE.test(prev)) return false
      if (re.test(prev)) return true
    }
    return false
  }

  function isSensitivePrompt(screen, row, col) {
    const line = screen.getRowText(row)
    const before = line.slice(0, col)
    if (PASSWORD_RE.test(before)) return true
    if (MENU_ROW_RE.test(line)) return true
    if (before.trim().length === 0 && row > 0) {
      const prev = screen.getRowText(row - 1)
      if (PASSWORD_RE.test(prev)) return true
    }
    return false
  }

  function sampleSurfaceBg(screen, row, col, isCursorBgCell) {
    const at = screen.getCell(row, col)
    if (at && !at.isInverse && !isCursorBgCell) {
      const b = cellBg(at)
      if (b) return b
    }
    if (col + 1 < screen.cols) {
      const next = screen.getCell(row, col + 1)
      if (next && !next.isInverse) {
        const b = cellBg(next)
        if (b) return b
      }
    }
    if (col > 0) {
      const prev = screen.getCell(row, col - 1)
      if (prev && !prev.isInverse && isBlank(prev)) {
        const b = cellBg(prev)
        if (b) return b
      }
    }
    return null
  }

  function buildAnchorAt(screen, row, col, wasFakeCursor, isCursorBgCell) {
    if (row < 0 || row >= screen.rows || col < 0 || col >= screen.cols - 1) return null
    if (isSensitivePrompt(screen, row, col)) return null

    // On alternate screen (OpenCode, Claude Code fullscreen, Codex alt-screen, pi, agy, amp,
    // legacy herdr attach), require recognizable TUI input-box or bottom-region prompt geometry
    // so full-screen editors/pagers (vim, less, htop, man) remain completely untouched.
    if (screen.isAlternate) {
      if (looksLikePagerOrEditor(screen)) return null
      const inBox = isInsideInputBox(screen, row)
      const nearBottomPrompt = row >= Math.max(0, screen.rows - 12) && rowHasPromptContext(screen, row, false)
      if (!inBox && !nearBottomPrompt) return null
    }

    const atCell = screen.getCell(row, col)
    const nextCell = col + 1 < screen.cols ? screen.getCell(row, col + 1) : null
    const atIsPlaceholder =
      !isBlank(atCell) &&
      (isCellMuted(atCell) || (wasFakeCursor && (isBlank(nextCell) || isCellMuted(nextCell))))

    // Never stomp non-muted real text during mid-line insertion.
    if (!isBlank(atCell) && !atIsPlaceholder) return null

    const surfaceBg = sampleSurfaceBg(screen, row, col, isCursorBgCell)

    // Find safe horizontal span before hitting a box border, card edge, or real non-muted text.
    let stopCol = screen.cols
    for (let c = col + 1; c < screen.cols; c++) {
      const cell = screen.getCell(row, c)
      const ch = cellChar(cell)
      if (BORDER_CHARS.has(ch)) {
        stopCol = c
        break
      }
      if (surfaceBg !== null && cellBg(cell) !== surfaceBg) {
        stopCol = c
        break
      }
      if (!isBlank(cell) && !isCellMuted(cell)) {
        stopCol = c
        break
      }
    }

    // Reserve 1 column for the predicted caret so it never collides with borders/edges.
    const maxLen = Math.max(0, Math.min(MAX_PENDING, stopCol - col - 1))
    if (maxLen < 1) return null

    // Measure any contiguous muted/dim placeholder right at/after the cursor (e.g. Claude Code's
    // `Try "fix..."`, OpenCode's `Ask anything...`, Codex's `Ask Codex...`) so the overlay cleanly
    // masks it on keystroke 1 without covering right-aligned status hints separated by 2+ spaces.
    let placeholderClearCols = 0
    if (atIsPlaceholder || (!isBlank(nextCell) && isCellMuted(nextCell))) {
      let gapSpaces = 0
      let lastPlaceholderCol = col
      for (let c = col; c < stopCol; c++) {
        const cell = screen.getCell(row, c)
        const isFirstFake = c === col && atIsPlaceholder
        if (!isBlank(cell) && (isFirstFake || isCellMuted(cell))) {
          lastPlaceholderCol = c
          gapSpaces = 0
        } else if (isBlank(cell)) {
          gapSpaces++
          if (gapSpaces >= 2) break
        } else {
          break
        }
      }
      placeholderClearCols = Math.max(0, lastPlaceholderCol - col + 1)
    }

    const origCells = []
    for (let i = 0; i < maxLen; i++) {
      const cell = screen.getCell(row, col + i)
      origCells.push({
        ch: cellChar(cell),
        isDim: !!cell?.isDim,
        isMuted: isCellMuted(cell),
        isInverse: !!cell?.isInverse,
        bgHex: cellBg(cell),
      })
    }

    const rowText = screen.getRowText(row)
    const prefixStart = Math.max(0, col - 8)
    const prefixBeforeCol = rowText.slice(prefixStart, col)
    const hadRuleAbove = row > 0 && isRuleLine(screen.getRowText(row - 1))

    return {
      row,
      col,
      maxLen,
      placeholderClearCols,
      surfaceBg,
      origCells,
      prefixStart,
      prefixBeforeCol,
      hadRuleAbove,
      wasFakeCursor,
    }
  }

  function findTypingAnchor(screen) {
    if (!screen || screen.isScrolledUp) return null
    if (screen.cols < 4 || screen.rows < 2) return null

    if (!screen.cursorHidden) {
      const direct = buildAnchorAt(screen, screen.cursorY, screen.cursorX, false, false)
      if (direct) return direct
    }

    // Hidden hardware cursor (?25l), or TUI that parked the hardware cursor outside its input box:
    // locate the unique isolated fake cursor (SGR 7 inverse or cursor-block bg) in a bottom input box.
    const minRow = Math.max(0, screen.rows - 16)
    for (let r = screen.rows - 1; r >= minRow; r--) {
      if (!screen.cursorHidden && r === screen.cursorY) continue
      const found = findIsolatedCursorCol(screen, r)
      if (!found) continue
      if (!rowHasPromptContext(screen, r, !screen.isAlternate)) continue
      const anchor = buildAnchorAt(screen, r, found.col, true, found.kind === 'bg')
      if (anchor) return anchor
    }
    return null
  }

  function rowHasMutedPlaceholder(screen, row) {
    const limit = Math.min(screen.cols, 48)
    for (let c = 0; c < limit; c++) {
      const cell = screen.getCell(row, c)
      if (!isBlank(cell) && isCellMuted(cell)) return true
    }
    return false
  }

  function rowCardBg(screen, row) {
    const cols = screen.cols
    if (cols < 6) return null
    const themeBg = typeof screen.themeBgHex === 'string' ? screen.themeBgHex : null
    const start = Math.min(2, cols - 1)
    const end = Math.min(cols - 2, 26)
    if (end <= start) return null
    const counts = new Map()
    let total = 0
    for (let c = start; c < end; c += 2) {
      total++
      const bg = cellBg(screen.getCell(row, c))
      if (bg && bg !== themeBg) counts.set(bg, (counts.get(bg) || 0) + 1)
    }
    if (total === 0) return null
    let bestBg = null
    let bestCnt = 0
    for (const [bg, cnt] of counts.entries()) {
      if (cnt > bestCnt) {
        bestBg = bg
        bestCnt = cnt
      }
    }
    return bestBg && bestCnt >= Math.ceil(total * 0.6) ? bestBg : null
  }

  function isBorderRuleLine(text) {
    if (isRuleLine(text)) return true
    if (!text) return false
    const glyphs = text.match(RULE_GLYPH_RE)
    if (!glyphs || glyphs.length < 10) return false
    const nonSpace = text.replace(/\s+/g, '').length
    return nonSpace > 0 && glyphs.length / nonSpace >= 0.5
  }

  // Locate the [top, bottom] row range of the active TUI editor / prompt input box
  // near the bottom of the screen so mobile taps inside the editor open Code Keys
  // while taps elsewhere (transcript, scrollback, menus, pagers) stay untouched for
  // reading, link taps, and text selection/copy.
  function findTuiEditorRange(screen) {
    if (!screen || screen.isScrolledUp) return null
    if (screen.cols < 4 || screen.rows < 2) return null
    if (screen.isAlternate && looksLikePagerOrEditor(screen)) return null

    const rows = screen.rows

    // 1. Bottom rule-sandwiched TUI input box (Claude Code, Pi, Codex, Agy, Amp):
    //    bottom horizontal rule within the last 8 rows, paired with an upper rule 2..12 rows above.
    const bottomScanMin = Math.max(0, rows - 8)
    for (let bottomRule = rows - 1; bottomRule >= bottomScanMin; bottomRule--) {
      if (!isBorderRuleLine(screen.getRowText(bottomRule))) continue
      const topLimit = Math.max(0, bottomRule - 12)
      let topRule = -1
      let hasMenu = false
      let hasPrompt = false
      let hasCursor = false
      let hasMuted = false
      let allBlank = true
      for (let r = bottomRule - 1; r >= topLimit; r--) {
        const text = screen.getRowText(r)
        if (isBorderRuleLine(text)) {
          topRule = r
          break
        }
        if (MENU_ROW_RE.test(text)) {
          hasMenu = true
          break
        }
        if (text.trim().length > 0) allBlank = false
        if (TUI_EDITOR_PROMPT_RE.test(text)) hasPrompt = true
        if (!screen.cursorHidden && screen.cursorY === r) hasCursor = true
        if (!hasCursor && findIsolatedCursorCol(screen, r) !== null) hasCursor = true
        if (!hasMuted && rowHasMutedPlaceholder(screen, r)) hasMuted = true
      }
      if (topRule >= 0 && bottomRule - topRule >= 2 && !hasMenu && topRule >= Math.max(0, rows - 18)) {
        if (hasCursor || hasPrompt || allBlank || hasMuted) {
          return {top: topRule, bottom: bottomRule}
        }
      }
    }

    // 2. Left-accent or shaded card TUI input box near bottom (OpenCode, Amp, Codex shaded card, Agy).
    const cardScanMin = Math.max(0, rows - 10)
    for (let r = rows - 1; r >= cardScanMin; r--) {
      const text = screen.getRowText(r)
      if (MENU_ROW_RE.test(text)) continue
      const isAccent = ACCENT_ROW_RE.test(text)
      const bg = rowCardBg(screen, r)
      if (!isAccent && !bg) continue
      let top = r
      let bottom = r
      while (top > Math.max(0, rows - 18) && bottom - top < 11) {
        const prev = top - 1
        const prevText = screen.getRowText(prev)
        if (MENU_ROW_RE.test(prevText) || isRuleLine(prevText)) break
        const same = isAccent ? ACCENT_ROW_RE.test(prevText) : rowCardBg(screen, prev) === bg
        if (!same) break
        top = prev
      }
      let hasMenu = false
      let hasSignal = false
      for (let k = top; k <= bottom; k++) {
        const kt = screen.getRowText(k)
        if (MENU_ROW_RE.test(kt)) {
          hasMenu = true
          break
        }
        if (TUI_EDITOR_PROMPT_RE.test(kt)) hasSignal = true
        if (!screen.cursorHidden && screen.cursorY === k) hasSignal = true
        if (!hasSignal && findIsolatedCursorCol(screen, k) !== null) hasSignal = true
        if (!hasSignal && rowHasMutedPlaceholder(screen, k)) hasSignal = true
        if (!hasSignal && isAccent && kt.replace(/^\s*[┃▎▌]\s*/, '').trim().length === 0) hasSignal = true
      }
      if (!hasMenu && (hasSignal || (isAccent && bottom >= rows - 6))) {
        return {top, bottom}
      }
    }

    // 3. Borderless bottom TUI prompt (e.g. Codex `› ` or Claude `❯ ` without a bottom rule).
    const promptScanMin = Math.max(0, rows - 8)
    for (let r = rows - 1; r >= promptScanMin; r--) {
      const text = screen.getRowText(r)
      if (MENU_ROW_RE.test(text)) continue
      if (!TUI_GLYPH_PROMPT_RE.test(text)) continue
      let top = r
      if (top > 0 && isRuleLine(screen.getRowText(top - 1))) top -= 1
      let bottom = r
      const maxBottom = Math.min(rows - 1, r + 4)
      while (bottom < maxBottom) {
        const nextText = screen.getRowText(bottom + 1)
        if (isRuleLine(nextText)) {
          bottom += 1
          break
        }
        if (MENU_ROW_RE.test(nextText)) break
        if (nextText.trim().length === 0) {
          // Include 1 blank line immediately below a single-line prompt for ergonomic tap height.
          if (bottom === r) bottom += 1
          break
        }
        if (!screen.cursorHidden && screen.cursorY === bottom + 1) {
          bottom += 1
          continue
        }
        if (findIsolatedCursorCol(screen, bottom + 1) !== null) {
          bottom += 1
          continue
        }
        break
      }
      return {top, bottom}
    }

    // 4. Plain shell active prompt line (non-alternate screen with visible hardware cursor).
    if (!screen.isAlternate && !screen.cursorHidden) {
      const cy = screen.cursorY
      if (cy >= 0 && cy < rows) {
        const curText = screen.getRowText(cy)
        if (!MENU_ROW_RE.test(curText)) {
          let top = cy
          if (!PROMPT_ROW_RE.test(curText)) {
            for (let up = 1; up <= 3 && cy - up >= 0; up++) {
              const prev = screen.getRowText(cy - up)
              if (!prev.trim() || isRuleLine(prev) || MENU_ROW_RE.test(prev)) break
              if (PROMPT_ROW_RE.test(prev)) {
                top = cy - up
                break
              }
            }
          }
          let bottom = cy
          if (bottom + 1 < rows && screen.getRowText(bottom + 1).trim().length === 0) {
            bottom += 1
          }
          return {top, bottom}
        }
      }
    }

    return null
  }

  function locateLiveCursor(screen, preferredRow, preferFake = false) {
    if (!screen) return null
    if (!screen.cursorHidden && !preferFake) {
      return {row: screen.cursorY, col: screen.cursorX}
    }
    for (const dr of [0, -1, 1, -2, 2]) {
      const r = preferredRow + dr
      if (r < 0 || r >= screen.rows) continue
      const found = findIsolatedCursorCol(screen, r)
      if (found) return {row: r, col: found.col}
    }
    return !screen.cursorHidden ? {row: screen.cursorY, col: screen.cursorX} : null
  }

  function cursorPast(liveCursor, row, col) {
    if (!liveCursor) return false
    if (liveCursor.row > row) return true
    return liveCursor.row === row && liveCursor.col > col
  }

  class OptimisticEcho {
    constructor(opts = {}) {
      this.readScreen = opts.readScreen || (() => null)
      this.onRender = opts.onRender || (() => {})
      this.now = opts.now || (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()))
      this.setTimer = opts.setTimer || ((fn, ms) => setTimeout(fn, ms))
      this.clearTimer = opts.clearTimer || ((id) => clearTimeout(id))

      this.enabled = opts.enabled !== false
      this.isRemote = !!opts.isRemote

      this.anchor = null
      this.pending = [] // Array<{ch: string, sentAt: number}>
      this.recentlyPopped = [] // Array<{col: number, ch: string, at: number}>
      this.silentProbe = null // {row, col, ch, origCh, sentAt} | null
      this.frozen = false
      this.suspended = false
      this.emaRttMs = null
      this.jitterMs = 0
      this.lastRttSampleMs = 0
      this.lastInputMs = -1_000_000
      this.cooldownUntilMs = 0
      this.consecutiveMismatches = 0
      this.watchdogId = null
      this.freezeId = null
    }

    configure({enabled, isRemote} = {}) {
      if (typeof enabled === 'boolean') {
        this.enabled = enabled
        if (!enabled) this.reset()
      }
      if (typeof isRemote === 'boolean') {
        this.isRemote = isRemote
      }
    }

    hasPending() {
      return this.pending.length > 0
    }

    needsReconcile() {
      return this.pending.length > 0 || this.frozen || this.suspended || this.silentProbe !== null
    }

    getOverlayState() {
      if (!this.anchor || this.pending.length === 0) return null
      return {
        row: this.anchor.row,
        col: this.anchor.col,
        text: this.pending.map((p) => p.ch).join(''),
        clearCols: Math.max(this.pending.length + 1, this.anchor.placeholderClearCols),
        showCaret: !this.frozen,
        bgHex: this.anchor.surfaceBg || null,
      }
    }

    _emitRender() {
      this.onRender(this.getOverlayState())
    }

    _cancelTimers() {
      if (this.watchdogId !== null) {
        this.clearTimer(this.watchdogId)
        this.watchdogId = null
      }
      if (this.freezeId !== null) {
        this.clearTimer(this.freezeId)
        this.freezeId = null
      }
    }

    _clearPrediction() {
      this._cancelTimers()
      const had = this.anchor !== null || this.pending.length > 0
      this.anchor = null
      this.pending = []
      this.recentlyPopped = []
      this.frozen = false
      if (had) this._emitRender()
    }

    reset() {
      this._clearPrediction()
      this.silentProbe = null
      this.suspended = false
    }

    // Sample only a confirmed cell. A transport ACK may precede PTY echo
    // by another machine hop. Expire old estimates across idle periods.
    _recordEcho(rtt, now) {
      const prev = now - this.lastRttSampleMs > RTT_STALE_MS ? null : this.emaRttMs
      this.jitterMs = prev === null ? 0 : 0.75 * this.jitterMs + 0.25 * Math.abs(rtt - prev)
      this.emaRttMs = nextEma(prev, rtt)
      this.lastRttSampleMs = now
    }

    _echoBudget() {
      return (this.emaRttMs || 0) + 2 * this.jitterMs
    }

    _rearmWatchdog() {
      if (this.watchdogId !== null) {
        this.clearTimer(this.watchdogId)
        this.watchdogId = null
      }
      if (this.pending.length === 0) return
      const oldest = this.pending[0].sentAt
      // Allow up to three measured round trips on slow links. Keep a
      // strict upper bound for unconfirmed input and silent prompts.
      const budget = Math.min(2400, Math.max(WATCHDOG_MS, 3 * this._echoBudget()))
      const delay = Math.max(40, budget - (this.now() - oldest))
      this.watchdogId = this.setTimer(() => {
        this.watchdogId = null
        if (this.pending.length > 0) {
          this._clearPrediction()
          this.cooldownUntilMs = this.now() + COOLDOWN_MS
        }
      }, delay)
    }

    _shouldPredictImmediately(now) {
      const rttStale = this.emaRttMs === null || now - this.lastRttSampleMs > RTT_STALE_MS
      if (this.isRemote) {
        if (this.emaRttMs !== null && !rttStale && this._echoBudget() < RTT_FAST_SKIP_MS) {
          return false
        }
        return true
      }
      // Local link: stay completely silent unless measured RTT is slow.
      return !rttStale && this._echoBudget() > RTT_THRESHOLD_MS
    }

    onInput(chunk) {
      if (!this.enabled || !chunk) return
      const now = this.now()
      const burstStart = now - this.lastInputMs > BURST_IDLE_MS
      if (burstStart && this.pending.length === 0 && !this.frozen) {
        this.suspended = false
      }
      this.lastInputMs = now

      // If frozen after Enter, a new keystroke discards the old frozen span cleanly.
      if (this.frozen) {
        this._clearPrediction()
      }

      // Optimistic Backspace while unconfirmed predictions are pending.
      if (isBackspace(chunk)) {
        if (this.pending.length > 0 && this.anchor) {
          const popped = this.pending.pop()
          const poppedCol = this.anchor.col + this.pending.length
          this.recentlyPopped.push({col: poppedCol, ch: popped.ch, at: now})
          if (this.pending.length === 0) {
            this._clearPrediction()
          } else {
            this._rearmWatchdog()
            this._emitRender()
          }
          return
        }
        this.silentProbe = null
        this.suspended = true
        return
      }

      // On Enter with active prediction: freeze briefly until the next PTY frame
      // arrives so typed text doesn't vanish for one RTT before submitting.
      if (isEnter(chunk)) {
        this.silentProbe = null
        if (this.pending.length > 0 && this.anchor) {
          this.frozen = true
          this.suspended = true
          if (this.watchdogId !== null) {
            this.clearTimer(this.watchdogId)
            this.watchdogId = null
          }
          this.freezeId = this.setTimer(() => {
            this.freezeId = null
            if (this.frozen) this._clearPrediction()
          }, Math.min(1200, Math.max(FREEZE_MAX_MS, this._echoBudget() + 80)))
          this._emitRender()
        } else {
          this.suspended = true
        }
        return
      }

      // Any other control sequence (arrows, Esc, Ctrl-*, Tab, mouse reports) or
      // multi-char paste/IME chunk suspends prediction until PTY output resyncs.
      if (isControl(chunk) || !isSingleCellPrintable(chunk)) {
        this.silentProbe = null
        this._clearPrediction()
        this.suspended = true
        return
      }

      if (this.suspended || now < this.cooldownUntilMs) return

      // Continuing an active prediction span.
      if (this.anchor && this.pending.length > 0) {
        if (this.pending.length >= this.anchor.maxLen) return
        this.pending.push({ch: chunk, sentAt: now})
        this._rearmWatchdog()
        this._emitRender()
        return
      }

      // Starting a new prediction span.
      const screen = this.readScreen()
      const anchor = findTypingAnchor(screen)
      if (!anchor) return

      if (!this._shouldPredictImmediately(now)) {
        // Probe each new burst so a fast-to-slow handoff doesn't have to
        // wait ten seconds for the last fast sample to expire.
        if (burstStart && chunk !== ' ') {
          this.silentProbe = {
            row: anchor.row,
            col: anchor.col,
            ch: chunk,
            origCh: anchor.origCells[0]?.ch ?? ' ',
            sentAt: now,
          }
        }
        return
      }

      this.silentProbe = null
      this.anchor = anchor
      this.pending = [{ch: chunk, sentAt: now}]
      this.recentlyPopped = []
      this._rearmWatchdog()
      this._emitRender()
    }

    _reconcileSilentProbe(screen, now) {
      const p = this.silentProbe
      if (!p) return
      if (now - p.sentAt > 1500) {
        this.silentProbe = null
        return
      }
      const cell = screen.getCell(p.row, p.col)
      const ch = cellChar(cell)
      if (ch === p.ch && (p.origCh !== p.ch || !isCellMuted(cell))) {
        const rtt = Math.max(0, now - p.sentAt)
        this._recordEcho(rtt, now)
        this.silentProbe = null
      } else if (ch !== p.origCh) {
        this.silentProbe = null
      }
    }

    _trackPromptRowShift(screen) {
      const a = this.anchor
      if (!a) return false
      if (a.prefixBeforeCol) {
        const curPrefix = screen.getRowText(a.row).slice(a.prefixStart, a.col)
        if (curPrefix === a.prefixBeforeCol) return true
        for (const dr of [-1, 1, -2, 2]) {
          const r = a.row + dr
          if (r < 0 || r >= screen.rows) continue
          if (screen.getRowText(r).slice(a.prefixStart, a.col) === a.prefixBeforeCol) {
            a.row = r
            return true
          }
        }
        return false
      }
      if (a.hadRuleAbove) {
        if (a.row > 0 && isRuleLine(screen.getRowText(a.row - 1))) return true
        for (const dr of [-1, 1, -2, 2]) {
          const r = a.row + dr
          if (r <= 0 || r >= screen.rows) continue
          if (isRuleLine(screen.getRowText(r - 1))) {
            a.row = r
            return true
          }
        }
        return false
      }
      return true
    }

    onOutputApplied() {
      const now = this.now()
      const screen = this.readScreen()

      if (this.silentProbe && screen) {
        this._reconcileSilentProbe(screen, now)
      }

      if (this.frozen) {
        this._clearPrediction()
        this.suspended = false
        return
      }

      if (this.pending.length === 0 || !this.anchor) {
        this.suspended = false
        return
      }

      if (!screen || screen.isScrolledUp || (screen.isAlternate && looksLikePagerOrEditor(screen))) {
        this._clearPrediction()
        this.suspended = false
        return
      }

      if (!this._trackPromptRowShift(screen)) {
        this._clearPrediction()
        this.suspended = false
        return
      }

      const a = this.anchor
      const liveCursor = locateLiveCursor(screen, a.row, a.wasFakeCursor)
      this.recentlyPopped = this.recentlyPopped.filter((p) => now - p.at <= POPPED_TTL_MS)

      // Determine how many leading pending chars are confirmed in the live buffer.
      // For spaces, require proof that the cursor moved past that cell OR a later
      // non-space pending char was confirmed (so pre-existing blank cells never
      // falsely confirm an un-echoed space).
      const charConfirmedAt = (idx) => {
        const c = a.col + idx
        if (c >= screen.cols) return false
        const cell = screen.getCell(a.row, c)
        const expected = this.pending[idx].ch
        const actual = cellChar(cell)
        if (actual !== expected) return false
        const orig = a.origCells[idx]
        const sameAsOrig = orig ? orig.ch === expected : false
        if (expected === ' ') {
          return cursorPast(liveCursor, a.row, c)
        }
        if (sameAsOrig) {
          return cursorPast(liveCursor, a.row, c) || (!isCellMuted(cell) && !!orig?.isMuted)
        }
        return true
      }

      // First find the furthest index where a non-space char (or cursor-proven space) confirmed
      // with every intervening cell matching its expected char.
      let confirmed = 0
      for (let i = 0; i < this.pending.length; i++) {
        const c = a.col + i
        if (c >= screen.cols) break
        const cell = screen.getCell(a.row, c)
        const expected = this.pending[i].ch
        if (cellChar(cell) !== expected) break
        if (charConfirmedAt(i)) {
          confirmed = i + 1
        }
      }

      if (confirmed > 0) {
        const sampleSentAt = this.pending[confirmed - 1].sentAt
        const rtt = Math.max(0, now - sampleSentAt)
        this._recordEcho(rtt, now)
        this.consecutiveMismatches = 0

        a.col += confirmed
        a.maxLen = Math.max(0, a.maxLen - confirmed)
        a.placeholderClearCols = Math.max(0, a.placeholderClearCols - confirmed)
        a.origCells.splice(0, confirmed)
        const rowText = screen.getRowText(a.row)
        a.prefixStart = Math.max(0, a.col - 8)
        a.prefixBeforeCol = rowText.slice(a.prefixStart, a.col)
        this.pending.splice(0, confirmed)

        if (this.pending.length === 0) {
          this._clearPrediction()
          this.suspended = false
        } else {
          this._rearmWatchdog()
          this._emitRender()
        }
        return
      }

      // Nothing confirmed yet: check whether the anchor cell itself diverged to an
      // unexpected character (true mismatch) vs remained untouched (e.g. a spinner
      // ticking on another row of Claude Code / pi / OpenCode).
      const headCell = screen.getCell(a.row, a.col)
      const headActual = cellChar(headCell)
      const headOrig = a.origCells[0]
      const headUnchanged =
        headOrig &&
        headActual === headOrig.ch &&
        isCellMuted(headCell) === headOrig.isMuted &&
        !!headCell?.isInverse === headOrig.isInverse

      if (headUnchanged) {
        // Unrelated redraw (spinner/timer/status line) — keep prediction steady!
        return
      }

      // Check if headActual is just a transient echo of a char we optimistically backspaced.
      if (this.recentlyPopped.some((p) => p.col === a.col && p.ch === headActual)) {
        return
      }

      // If placeholder text disappeared into a blank space while we wait for our char,
      // only treat non-blank unexpected chars as mismatch.
      if (headActual === ' ' && headOrig && headOrig.ch !== ' ' && headOrig.isMuted) {
        return
      }

      // True mismatch (autocomplete, mode switch, vim command, etc.): clear cleanly.
      this._clearPrediction()
      this.suspended = false
      this.consecutiveMismatches++
      if (this.consecutiveMismatches >= 2) {
        this.cooldownUntilMs = now + COOLDOWN_MS
        this.consecutiveMismatches = 0
      }
    }

    dispose() {
      this.reset()
    }
  }

  window.ReflexOptimisticEcho = {
    OptimisticEcho,
    findTypingAnchor,
    findTuiEditorRange,
    isSingleCellPrintable,
    constants: {
      RTT_THRESHOLD_MS,
      RTT_FAST_SKIP_MS,
      WATCHDOG_MS,
      FREEZE_MAX_MS,
      COOLDOWN_MS,
      MAX_PENDING,
    },
  }
})()
