import {init, step} from '../src/echo-continuation.generated'

// Reflex Optimistic Typing — non-destructive cell-grid predictive echo for
// high-latency terminals (remote Macs, Google Cloud/Boat/Instabox cloud sandboxes, and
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

;(() => {
  const RTT_THRESHOLD_MS = 45
  const RTT_FAST_SKIP_MS = 25
  const RTT_STALE_MS = 10_000
  const MAX_RTT_SAMPLE_MS = 5_000
  const BURST_IDLE_MS = 400
  const EMA_ALPHA = 0.3
  const WATCHDOG_MS = 1_200
  const WATCHDOG_MAX_MS = 2_400
  const MAX_SPAN_AGE_MS = 6_000
  const FREEZE_MAX_MS = 400
  const FREEZE_CAP_MS = 1_200
  const COOLDOWN_MS = 5_000
  const POPPED_TTL_MS = 600
  const POPPED_MAX_TTL_MS = 2_000
  const MAX_PENDING = 64
  const emptyQueue = init()

  const SENSITIVE_TERM =
    '(?:password|passphrase|passcode|pin|secret(?:\\s+access)?(?:\\s+key)?|api[\\s_-]?key|access[\\s_-]?key|private[\\s_-]?key|signing[\\s_-]?key|recovery[\\s_-]?(?:key|code)|token|otp|totp|(?:2fa|mfa|auth(?:entication|orization)?|verification|security|one[-\\s]?time|6[-\\s]?digit)\\s+code|enter\\s+(?:key|pass))'
  const PASSWORD_DELIM_RE = new RegExp(
    `\\b${SENSITIVE_TERM}(?:\\s*(?:(?:for|of)\\s+[^\\r\\n]{1,80}|\\([^)\\r\\n]{1,60}\\)|\\[[^\\]\\r\\n]{1,40}\\])?\\s*[:?>]\\s*$)`,
    'i',
  )
  const PASSWORD_BARE_RE = new RegExp(`\\b${SENSITIVE_TERM}\\s*$`, 'i')
  const PROMPT_CHROME_ONLY_RE = /^\s*(?:[│┃║▎▌]\s*)?(?:[❯>$%#›:]\s*)?$/
  const MASK_CHARS = new Set(['*', '•', '●'])
  const MENU_ROW_RE =
    /(?:^\s*(?:[│┃║▎▌]\s*)?[❯>▸•›]\s*\d+[.)]\s|\[(?:[yYnN]\/[yYnN]|yes\/no)\]\s*$|\((?:[yYnN]\/[yYnN]|yes\/no)\)\s*$|\bpress\s+(?:any\s+key|enter)\b)/i
  const PROMPT_ROW_RE = /^\s*(?:[│┃║▎▌]\s*)?(?:[❯>$%#]|›)\s/
  const ALT_PROMPT_ROW_RE = /^\s*(?:[│┃║▎▌]\s*)?(?:[❯>$%]|›)\s/
  const LEADING_BORDER_PROMPT_RE = /^\s*[│┃║▎▌]\s*(?:>>>|\.\.\.|[❯›>$%#])\s/
  const LEADING_BORDER_ONLY_RE = /^\s*[│┃║▎▌]\s?/
  const LEADING_PROMPT_ONLY_RE = /^\s*(?:>>>|\.\.\.|[❯›>$%#])\s/
  const SHELL_PROMPT_END_RE = /^.{1,120}?[~)\]\w/-]\s?[$%#❯›➜λ✗]\s/
  const TUI_EDITOR_PROMPT_RE = /^\s*(?:[│┃║▎▌]\s*)?(?:[❯›>])(?:\s|$)/
  const TUI_GLYPH_PROMPT_RE = /^\s*(?:[│┃║▎▌]\s*)?[❯›](?:\s|$)/
  const ACCENT_ROW_RE = /^\s*[┃▎▌]\s/
  const RULE_ROW_RE = /^[\s─━═╌┄▀▄╭╮╰╯┌┐└┘├┤┬┴┼╹╻\-=_]+$/
  const RULE_GLYPH_RE = /[─━═╌┄▀▄]/g
  const VIM_STATUS_RE = /(?:--\s*(?:NORMAL|VISUAL|REPLACE|SELECT)\b|\b\d+,\d+(?:-\d+)?\s+(?:Top|Bot|All|\d+%)\s*$)/
  const PAGER_STATUS_RE = /^(?::|lines\s+\d+|Manual page|\(END\)|byte\s+\d+)/
  const NANO_STATUS_RE = /\^G\s+(?:Get\s+)?Help\b|\^X\s+Exit\b/
  const EMACS_MODELINE_RE = /^-[A-Z?:*-]{3,}[:-]/
  const HTOP_RE = /F1Help.*F10Quit|^\s*PID\s+USER\s+/
  const ROW_SHIFT_OFFSETS = [-1, 1, -2, 2, -3, 3, -4, 4]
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
    const bottomStart = Math.max(0, screen.rows - 3)
    for (let r = bottomStart; r < screen.rows; r++) {
      const t = screen.getRowText(r).trim()
      if (!t) continue
      if (
        VIM_STATUS_RE.test(t) ||
        PAGER_STATUS_RE.test(t) ||
        HTOP_RE.test(t) ||
        NANO_STATUS_RE.test(t) ||
        EMACS_MODELINE_RE.test(t)
      ) {
        return true
      }
    }
    const topEnd = Math.min(screen.rows, 6)
    for (let r = 0; r < topEnd; r++) {
      const t = screen.getRowText(r)
      if (HTOP_RE.test(t)) return true
    }
    return false
  }

  // Tall displays can put a live agent composer well above the bottom
  // band. Outside that band require a real prompt, not just shaded output.
  function editorStart(screen, row) {
    for (let r = row; r >= Math.max(0, row - 12); r--) {
      const line = screen.getRowText(r)
      if (MENU_ROW_RE.test(line) || isRuleLine(line) || matchesSensitiveText(line.trimEnd())) return -1
      if (TUI_GLYPH_PROMPT_RE.test(line)) return r
      if (r !== row && !line.trim()) break
    }
    return -1
  }

  function isInsideInputBox(screen, row) {
    const text = screen.getRowText(row)
    if (MENU_ROW_RE.test(text)) return false
    if (row < Math.max(0, screen.rows - 16)) return editorStart(screen, row) >= 0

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

  function matchesSensitiveText(text) {
    if (!text) return false
    return PASSWORD_DELIM_RE.test(text) || PASSWORD_BARE_RE.test(text)
  }

  function isSensitivePrompt(screen, row, col) {
    const line = screen.getRowText(row)
    const before = line.slice(0, col)
    if (matchesSensitiveText(before)) return true
    if (MENU_ROW_RE.test(line)) return true
    if (PROMPT_CHROME_ONLY_RE.test(before) && row > 0) {
      for (let up = 1; up <= 2 && row - up >= 0; up++) {
        const prev = screen.getRowText(row - up)
        const trimmed = prev.trim()
        if (!trimmed || isRuleLine(prev)) continue
        if (matchesSensitiveText(prev)) return true
        break
      }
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

  function computeMinDeleteCol(screen, row, col, surfaceBg, hasRightRealText, hadRuleAbove) {
    if (hasRightRealText || col <= 0) return {minDeleteCol: col, rowHasOwnPrompt: false}
    const before = screen.getRowText(row).slice(0, col)
    let minCol = col
    let rowHasOwnPrompt = false

    const mBorderPrompt = before.match(LEADING_BORDER_PROMPT_RE)
    const mPrompt = mBorderPrompt ? null : before.match(LEADING_PROMPT_ONLY_RE)
    const mBorderOnly = mBorderPrompt || mPrompt ? null : before.match(LEADING_BORDER_ONLY_RE)

    if (mBorderPrompt) {
      minCol = mBorderPrompt[0].length
      rowHasOwnPrompt = true
    } else if (mPrompt) {
      minCol = mPrompt[0].length
      rowHasOwnPrompt = true
    } else if (mBorderOnly) {
      minCol = mBorderOnly[0].length
      rowHasOwnPrompt = hadRuleAbove
    } else if (isInsideInputBox(screen, row)) {
      if (surfaceBg !== null) {
        let c = col
        while (c > 0) {
          const prev = screen.getCell(row, c - 1)
          if (cellBg(prev) !== surfaceBg || BORDER_CHARS.has(cellChar(prev))) break
          c--
        }
        minCol = c
      } else {
        minCol = 0
      }
      rowHasOwnPrompt = hadRuleAbove
    } else {
      const mShell = before.match(SHELL_PROMPT_END_RE)
      if (mShell) {
        minCol = mShell[0].length
        rowHasOwnPrompt = true
      } else if (rowHasPromptContext(screen, row, true)) {
        minCol = 0
        rowHasOwnPrompt = false
      } else {
        return {minDeleteCol: col, rowHasOwnPrompt: false}
      }
    }

    minCol = Math.min(col, Math.max(0, minCol))
    for (let c = col - 1; c >= minCol; c--) {
      const cell = screen.getCell(row, c)
      if (BORDER_CHARS.has(cellChar(cell)) || (surfaceBg !== null && cellBg(cell) !== surfaceBg)) {
        minCol = c + 1
        break
      }
    }
    return {minDeleteCol: Math.min(col, Math.max(0, minCol)), rowHasOwnPrompt}
  }

  function buildAnchorAt(screen, row, col, wasFakeCursor, isCursorBgCell, forDelete = false) {
    if (row < 0 || row >= screen.rows || col < 0 || col >= (forDelete ? screen.cols : screen.cols - 1)) return null
    if (isSensitivePrompt(screen, row, col)) return null

    // On alternate screen (OpenCode, Claude Code fullscreen, Codex alt-screen, pi, agy, amp,
    // legacy herdr attach), require recognizable TUI input-box or bottom-region prompt geometry
    // so full-screen editors/pagers (vim, less, htop, man) remain completely untouched.
    if (screen.isAlternate) {
      if (looksLikePagerOrEditor(screen)) return null
      const inBox = isInsideInputBox(screen, row)
      const nearBottomPrompt = row >= Math.max(0, screen.rows - 12) && rowHasPromptContext(screen, row, false)
      if (!inBox && !nearBottomPrompt && editorStart(screen, row) < 0) return null
    }

    const atCell = screen.getCell(row, col)
    const nextCell = col + 1 < screen.cols ? screen.getCell(row, col + 1) : null
    const atIsPlaceholder =
      !isBlank(atCell) && (isCellMuted(atCell) || (wasFakeCursor && !isBlank(nextCell) && isCellMuted(nextCell)))

    // Never stomp non-muted real text during mid-line insertion.
    if (!isBlank(atCell) && !atIsPlaceholder) return null

    const surfaceBg = sampleSurfaceBg(screen, row, col, isCursorBgCell)

    // Find safe horizontal span before hitting a box border, card edge, or real non-muted text.
    let stopCol = screen.cols
    let hasRightRealText = false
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
        hasRightRealText = true
        break
      }
    }

    const rowText = screen.getRowText(row)
    const hadRuleAbove = row > 0 && isRuleLine(screen.getRowText(row - 1))
    const {minDeleteCol, rowHasOwnPrompt} = computeMinDeleteCol(
      screen,
      row,
      col,
      surfaceBg,
      hasRightRealText,
      hadRuleAbove,
    )

    // Reserve 1 column for the predicted caret so it never collides with borders/edges.
    const maxLen = Math.max(0, Math.min(MAX_PENDING, stopCol - col - 1))
    if (maxLen < 1 && !(forDelete && minDeleteCol < col)) return null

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

    const prefixStart = Math.max(0, col - 8)
    const prefixBeforeCol = rowText.slice(prefixStart, col)
    const promptPrefixStart = Math.max(0, minDeleteCol - 8)
    const promptPrefix = rowText.slice(promptPrefixStart, minDeleteCol)

    return {
      row,
      col,
      stopCol,
      minDeleteCol,
      rowHasOwnPrompt,
      maxLen,
      placeholderClearCols,
      surfaceBg,
      origCells,
      prefixStart,
      prefixBeforeCol,
      promptPrefixStart,
      promptPrefix,
      hadRuleAbove,
      wasFakeCursor,
    }
  }

  function findTypingAnchor(screen, forDelete = false) {
    if (!screen || screen.isScrolledUp) return null
    if (screen.cols < 4 || screen.rows < 2) return null

    if (!screen.cursorHidden) {
      const direct = buildAnchorAt(screen, screen.cursorY, screen.cursorX, false, false, forDelete)
      if (direct) return direct
    }

    // Hidden hardware cursor (?25l), or TUI that parked the hardware cursor outside its input box:
    // locate the unique isolated fake cursor (SGR 7 inverse or cursor-block bg) in a recognized input box.
    for (let r = screen.rows - 1; r >= 0; r--) {
      if (!screen.cursorHidden && r === screen.cursorY) continue
      if (r < screen.rows - 16 && editorStart(screen, r) < 0) continue
      const found = findIsolatedCursorCol(screen, r)
      if (!found) continue
      if (!rowHasPromptContext(screen, r, !screen.isAlternate)) continue
      const anchor = buildAnchorAt(screen, r, found.col, true, found.kind === 'bg', forDelete)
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
    for (const dr of [0, ...ROW_SHIFT_OFFSETS]) {
      const r = preferredRow + dr
      if (r < 0 || r >= screen.rows) continue
      const found = findIsolatedCursorCol(screen, r)
      if (found) return {row: r, col: found.col}
    }
    if (!screen.cursorHidden) return {row: screen.cursorY, col: screen.cursorX}
    // The physical cursor may be parked on a status row while a TUI draws
    // its caret elsewhere. Never treat a status glyph as a continuation.
    const anchor = findTypingAnchor(screen)
    return anchor ? {row: anchor.row, col: anchor.col} : null
  }

  function cursorPast(liveCursor, row, col) {
    if (!liveCursor) return false
    if (liveCursor.row > row) return true
    return liveCursor.row === row && liveCursor.col > col
  }

  class OptimisticEcho {
    declare readScreen: EchoOptions['readScreen']
    declare onRender: EchoOptions['onRender']
    declare now: EchoOptions['now']
    declare setTimer: EchoOptions['setTimer']
    declare clearTimer: EchoOptions['clearTimer']
    declare enabled: boolean
    declare isRemote: boolean
    declare anchor: ReturnType<typeof buildAnchorAt>
    declare pending: {ch: string; sentAt: number}[]
    declare deletedCells: {ch: string; sentAt: number}[]
    declare recentlyPopped: {row: number; col: number; ch: string; at: number; seen: boolean; prefix: string}[]
    declare silentProbe: {
      row: number
      col: number
      ch: string
      origCh: string
      sentAt: number
      prefixStart: number
      prefixBeforeCol: string
      hadRuleAbove: boolean
    }
    declare probePending: boolean
    declare frozen: boolean
    declare suspended: boolean
    declare suspendSnap: {row: number; col: number; rowText: string} | null
    declare untrackedChars: {ch: string; sentAt: number}[]
    declare pendingDeletes: number
    declare overflowChars: {ch: string; sentAt: number}[]
    declare disposed: boolean
    declare emaRttMs: number
    declare jitterMs: number
    declare lastRttSampleMs: number
    declare lastProgressMs: number
    declare lastInputMs: number
    declare cooldownUntilMs: number
    declare consecutiveMismatches: number
    declare watchdogId: number
    declare freezeId: number

    constructor(opts: EchoOptions = {}) {
      this.readScreen = opts.readScreen || (() => null)
      this.onRender = opts.onRender || (() => {})
      this.now = opts.now || (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()))
      this.setTimer = opts.setTimer || ((fn, ms) => setTimeout(fn, ms))
      this.clearTimer = opts.clearTimer || ((id) => clearTimeout(id))

      this.enabled = opts.enabled !== false
      this.isRemote = !!opts.isRemote

      this.anchor = null
      this.pending = [] // Array<{ch: string, sentAt: number}>
      this.deletedCells = [] // Array<{ch: string, sentAt: number}> ordered right-to-left (FIFO delete confirmation)
      this.recentlyPopped = [] // Array<{row: number, col: number, ch: string, at: number}>
      this.silentProbe = null // {row, col, ch, origCh, sentAt, prefixStart, prefixBeforeCol, hadRuleAbove} | null
      this.probePending = false
      this.frozen = false
      this.suspended = false
      this.suspendSnap = null
      this.untrackedChars = []
      this.pendingDeletes = 0
      this.overflowChars = []
      this.disposed = false
      this.emaRttMs = null
      this.jitterMs = 0
      this.lastRttSampleMs = 0
      this.lastProgressMs = 0
      this.lastInputMs = -1_000_000
      this.cooldownUntilMs = 0
      this.consecutiveMismatches = 0
      this.watchdogId = null
      this.freezeId = null
    }

    configure({enabled, isRemote}: EchoOptions = {}) {
      if (this.disposed) return
      if (typeof enabled === 'boolean') {
        this.enabled = enabled
        if (!enabled) this.reset()
      }
      if (typeof isRemote === 'boolean') {
        this.isRemote = isRemote
      }
    }

    _hasActiveSpan() {
      return this.anchor !== null
    }

    hasPending() {
      return this._hasActiveSpan()
    }

    needsReconcile() {
      return this._hasActiveSpan() || this.frozen || this.suspended || this.silentProbe !== null
    }

    getOverlayState() {
      if (!this._hasActiveSpan()) return null
      const a = this.anchor
      const d = this.deletedCells.length
      const editCol = a.col - d
      let poppedClearCols = 0
      for (const p of this.recentlyPopped) {
        if (p.row === a.row && p.col >= editCol) {
          poppedClearCols = Math.max(poppedClearCols, p.col + 2 - editCol)
        }
      }
      const rawClear = Math.max(
        this.pending.length + 1,
        d + 1,
        d + a.placeholderClearCols,
        poppedClearCols,
      )
      const clearCols = Math.min(Math.max(1, a.stopCol - editCol), rawClear)
      return {
        row: a.row,
        col: editCol,
        text: this.pending.map((p) => p.ch).join(''),
        clearCols,
        showCaret: !this.frozen,
        bgHex: a.surfaceBg || null,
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

    _clearPrediction(matchedRow?: number) {
      this._cancelTimers()
      const had = this.anchor !== null || this.pending.length > 0 || this.deletedCells.length > 0
      this.anchor = null
      this.pending = []
      this.deletedCells = []
      this.overflowChars = []
      this.recentlyPopped = []
      this.frozen = false
      this.lastProgressMs = 0
      if (had) this.onRender(null, matchedRow)
    }

    reset() {
      this._clearPrediction()
      this.silentProbe = null
      this.probePending = false
      this.suspended = false
      this.suspendSnap = null
      this.untrackedChars = []
      this.pendingDeletes = 0
    }

    _captureSuspendSnap(screen) {
      if (!screen) return null
      const live = locateLiveCursor(screen, screen.cursorY, screen.cursorHidden)
      if (!live) return null
      return {row: live.row, col: live.col, rowText: screen.getRowText(live.row)}
    }

    _enterSuspended(screen = null) {
      this.suspended = true
      this.untrackedChars = []
      this.pendingDeletes = 0
      this.suspendSnap = this._captureSuspendSnap(screen || this.readScreen())
    }

    _matchedUntrackedPrefix(screen, live) {
      const n = this.untrackedChars.length
      if (n === 0 || !screen || !live || live.col < 1) return 0
      const snap = this.suspendSnap
      const sameRow = !!(snap && live.row === snap.row)

      const cellsMatchPrefix = (k) => {
        if (k <= 0 || k > n || live.col < k) return false
        for (let i = 0; i < k; i++) {
          const cell = screen.getCell(live.row, live.col - k + i)
          if (isCellMuted(cell) || cellChar(cell) !== this.untrackedChars[i].ch) return false
        }
        return true
      }

      // Fast path: cursor advanced rightward on the same row.
      if (sameRow && live.col > snap.col) {
        const delta = live.col - snap.col
        if (delta <= n && cellsMatchPrefix(delta)) return delta
        // Also catch a coalesced first-char retype whose previous cell matched,
        // now confirmed because the cursor moved right on the next char.
        const maxK = Math.min(n, live.col)
        for (let k = maxK; k > delta; k--) {
          if (cellsMatchPrefix(k)) return k
        }
      }

      // Coalesced path (delete + first typed char in one frame, or row changed after Enter/wrap).
      const rowText = screen.getRowText(live.row)
      if (sameRow && live.col === snap.col && rowText === snap.rowText) return 0

      const prevRowText = sameRow ? snap.rowText : null
      const maxK = Math.min(n, live.col)
      for (let k = maxK; k >= 1; k--) {
        if (!cellsMatchPrefix(k)) continue
        let hasProof = false
        for (let i = 0; i < k; i++) {
          const ch = this.untrackedChars[i].ch
          if (ch === ' ') continue
          if (prevRowText === null) {
            hasProof = true
            break
          }
          const c = live.col - k + i
          if (prevRowText[c] !== ch) {
            hasProof = true
            break
          }
        }
        if (hasProof) return k
      }
      return 0
    }

    // Only the ordered, already-transmitted tail can move to a new anchor.
    // The generated transition also handles zero room and partial redraws.
    _continueAt(queue, matched, fresh, now) {
      const {confirmed, paint, wait} = step({}, emptyQueue, {
        depth: queue.length, matched, safe: !!fresh && now >= this.cooldownUntilMs,
        capacity: fresh?.maxLen ?? 0,
      })
      if (!paint) return false
      this.suspended = false
      this.untrackedChars = []
      this.suspendSnap = null
      this.silentProbe = null
      this.probePending = false
      this.anchor = fresh
      this.pending = queue.slice(confirmed, confirmed + paint)
      this.overflowChars = queue.slice(confirmed + paint, confirmed + paint + wait)
      this.recentlyPopped = []
      this.lastProgressMs = now
      this._rearmWatchdog()
      this._emitRender()
      return true
    }

    _tryReleaseSuspend(screen, now) {
      if (!this.suspended) return
      if (!screen) return
      const preferredRow = this.suspendSnap ? this.suspendSnap.row : screen.cursorY
      const live = locateLiveCursor(screen, preferredRow, screen.cursorHidden)

      if (this.untrackedChars.length > 0) {
        const matched = this._matchedUntrackedPrefix(screen, live)
        if (matched > 0) {
          const matchedSentAt = this.untrackedChars[matched - 1].sentAt
          this._recordEcho(Math.max(0, now - matchedSentAt), now)
          const remaining = this.untrackedChars.slice(matched)
          this.pendingDeletes = 0
          if (remaining.length === 0) {
            this.suspended = false
            this.untrackedChars = []
            this.suspendSnap = null
            return
          }
          // Promote the remaining in-flight suffix straight into a live prediction span
          // so rapid delete-then-type catches up on the very first echoed character.
          if (now >= this.cooldownUntilMs && this._shouldPredictImmediately(now)) {
            const fresh = findTypingAnchor(screen)
            if (fresh && fresh.row === live.row && fresh.col === live.col &&
                this._continueAt(this.untrackedChars, matched, fresh, now)) return
          }
          this.untrackedChars = remaining
          if (live) this.suspendSnap = {row: live.row, col: live.col, rowText: screen.getRowText(live.row)}
          return
        }
        if (live) {
          if (this.suspendSnap && live.row === this.suspendSnap.row && live.col < this.suspendSnap.col) {
            this.pendingDeletes = Math.max(0, this.pendingDeletes - (this.suspendSnap.col - live.col))
          }
          this.suspendSnap = {row: live.row, col: live.col, rowText: screen.getRowText(live.row)}
        }
        return
      }

      if (!this.suspendSnap || !live) {
        this.suspended = false
        this.pendingDeletes = 0
        this.suspendSnap = null
        return
      }
      const sameRow = live.row === this.suspendSnap.row
      const rowText = screen.getRowText(live.row)
      const changed = !sameRow || live.col !== this.suspendSnap.col || rowText !== this.suspendSnap.rowText
      if (!changed) return
      if (sameRow && live.col < this.suspendSnap.col) {
        this.pendingDeletes = Math.max(0, this.pendingDeletes - (this.suspendSnap.col - live.col))
      } else if (!sameRow) {
        this.pendingDeletes = Math.max(0, this.pendingDeletes - 1)
      } else {
        this.pendingDeletes = 0
      }
      if (this.pendingDeletes === 0) {
        this.suspended = false
        this.suspendSnap = null
      } else {
        this.suspendSnap = {row: live.row, col: live.col, rowText}
      }
    }

    // Sample only a confirmed cell. A transport ACK may precede PTY echo
    // by another machine hop. Expire old estimates across idle periods and
    // clamp extreme sleep/resume gaps so estimates stay bounded.
    _recordEcho(rtt, now) {
      const clamped = Math.min(MAX_RTT_SAMPLE_MS, Math.max(0, Number.isFinite(rtt) ? rtt : 0))
      const prev = now - this.lastRttSampleMs > RTT_STALE_MS ? null : this.emaRttMs
      this.jitterMs = prev === null ? 0 : 0.75 * this.jitterMs + 0.25 * Math.abs(clamped - prev)
      this.emaRttMs = nextEma(prev, clamped)
      this.lastRttSampleMs = now
    }

    _echoBudget() {
      return (this.emaRttMs || 0) + 2 * this.jitterMs
    }

    _poppedTtlMs() {
      return Math.min(POPPED_MAX_TTL_MS, Math.max(POPPED_TTL_MS, Math.round(2 * this._echoBudget())))
    }

    _prunePopped(now) {
      if (this.recentlyPopped.length === 0) return
      const ttl = this._poppedTtlMs()
      this.recentlyPopped = this.recentlyPopped.filter((p) => now - p.at <= ttl)
      if (this.recentlyPopped.length > MAX_PENDING) {
        this.recentlyPopped = this.recentlyPopped.slice(-MAX_PENDING)
      }
    }

    _screenMatchesPredicted(screen) {
      if (!screen || !this._hasActiveSpan()) return false
      const a = this.anchor
      const d = this.deletedCells.length
      const editCol = a.col - d
      const live = locateLiveCursor(screen, a.row, a.wasFakeCursor)
      if (!live || live.row !== a.row || live.col !== editCol + this.pending.length) return false
      for (let i = 0; i < this.pending.length; i++) {
        const cell = screen.getCell(a.row, editCol + i)
        if (isCellMuted(cell) || cellChar(cell) !== this.pending[i].ch) return false
      }
      for (let c = editCol + this.pending.length; c < a.col; c++) {
        const cell = screen.getCell(a.row, c)
        if (!isBlank(cell) && !isCellMuted(cell)) return false
      }
      return true
    }

    _rearmWatchdog() {
      this._cancelTimers()
      if (this.disposed || !this.enabled || !this._hasActiveSpan()) return
      const now = this.now()
      const oldest = this.deletedCells[0]?.sentAt ?? this.pending[0]?.sentAt ?? this.recentlyPopped[0].at
      // Allow up to three measured round trips since the last confirmed char
      // so slow chunked/partial echoes keep draining, while enforcing both a
      // per-stall ceiling (2400 ms) and a hard per-char ceiling (6000 ms).
      const progressBudget = Math.min(WATCHDOG_MAX_MS, Math.max(WATCHDOG_MS, Math.round(3 * this._echoBudget())))
      const progressBase = Math.max(oldest, this.lastProgressMs || oldest)
      const deadline = Math.min(progressBase + progressBudget, oldest + MAX_SPAN_AGE_MS)
      const delay = Math.min(WATCHDOG_MAX_MS, Math.max(40, deadline - now))
      this.watchdogId = this.setTimer(() => {
        this.watchdogId = null
        if (!this.disposed && this._hasActiveSpan()) {
          const alreadyMatched = this._screenMatchesPredicted(this.readScreen())
          this._clearPrediction()
          if (!alreadyMatched) this.cooldownUntilMs = this.now() + COOLDOWN_MS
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
      if (this.disposed || !this.enabled || !chunk) return
      const now = this.now()
      const burstStart = now - this.lastInputMs > BURST_IDLE_MS
      // A typing pause isn't evidence that the remote editor consumed the
      // text after a newline. Retain that barrier until a frame or hard expiry.
      const oldestWaiting = this.untrackedChars[0]
      if (burstStart && !this._hasActiveSpan() && !this.frozen &&
          (!oldestWaiting || now - oldestWaiting.sentAt >= MAX_SPAN_AGE_MS)) {
        this.suspended = false
        this.suspendSnap = null
        this.untrackedChars = []
        this.pendingDeletes = 0
        this.probePending = false
      }
      this.lastInputMs = now

      // If frozen after Enter, a new keystroke discards the old frozen span cleanly.
      if (this.frozen) {
        this._clearPrediction()
      }

      // Optimistic Backspace: pops unconfirmed pending chars first, then
      // optimistically erases confirmed chars left to anchor.minDeleteCol at 0ms.
      if (isBackspace(chunk)) {
        if (this.overflowChars.length > 0) {
          this.overflowChars.pop()
          return
        }
        if (this.pending.length > 0 && this.anchor) {
          const popped = this.pending.pop()
          const editCol = this.anchor.col - this.deletedCells.length
          const poppedCol = editCol + this.pending.length
          // Even an empty edit owns the cells until the remote erase lands.
          this.recentlyPopped.push({
            row: this.anchor.row, col: poppedCol, ch: popped.ch, at: now,
            seen: false, prefix: this.pending.map((p) => p.ch).join(''),
          })
          this._prunePopped(now)
          this._rearmWatchdog()
          this._emitRender()
          return
        }

        // Continuing an active optimistic-delete span backward toward minDeleteCol.
        if (this.anchor) {
          const editCol = this.anchor.col - this.deletedCells.length
          if (editCol > this.anchor.minDeleteCol && this.deletedCells.length < MAX_PENDING) {
            const screen = this.readScreen()
            const ch = screen ? cellChar(screen.getCell(this.anchor.row, editCol - 1)) : ' '
            this.deletedCells.push({ch, sentAt: now})
            this._rearmWatchdog()
            this._emitRender()
            return
          }
          if (editCol === this.anchor.minDeleteCol && this.anchor.rowHasOwnPrompt) {
            // At the start of a single-line/prompt row: extra backspaces are remote no-ops.
            return
          }
          const prevDeletes = this.deletedCells.length
          this._clearPrediction()
          this._enterSuspended()
          this.pendingDeletes = Math.min(MAX_PENDING, prevDeletes + 1)
          return
        }

        // Starting a fresh optimistic-delete span on confirmed text.
        if (!this.suspended && now >= this.cooldownUntilMs && this._shouldPredictImmediately(now)) {
          const screen = this.readScreen()
          const anchor = findTypingAnchor(screen, true)
          if (anchor) {
            if (anchor.minDeleteCol < anchor.col) {
              this.silentProbe = null
              this.probePending = false
              this.anchor = anchor
              this.pending = []
              this.deletedCells = [{ch: cellChar(screen.getCell(anchor.row, anchor.col - 1)), sentAt: now}]
              this._prunePopped(now)
              this.recentlyPopped = this.recentlyPopped.filter((p) => p.row === anchor.row)
              this.lastProgressMs = now
              this._rearmWatchdog()
              this._emitRender()
              return
            }
            if (anchor.minDeleteCol === anchor.col && anchor.rowHasOwnPrompt) {
              // Already at prompt start on a single-line prompt: backspace is a remote no-op.
              return
            }
          }
        }

        this.silentProbe = null
        this.probePending = false
        this.recentlyPopped = []
        if (this.suspended && this.untrackedChars.length > 0) {
          this.untrackedChars.pop()
        } else if (this.suspended) {
          this.pendingDeletes = Math.min(MAX_PENDING, this.pendingDeletes + 1)
        } else {
          this._enterSuspended()
          this.pendingDeletes = 1
        }
        return
      }

      // On Enter with active prediction: freeze briefly until the next PTY frame
      // arrives so typed text doesn't vanish for one RTT before submitting.
      if (isEnter(chunk)) {
        this.silentProbe = null
        this.probePending = false
        this.recentlyPopped = []
        if (this._hasActiveSpan()) {
          this.frozen = true
          this._enterSuspended()
          this._cancelTimers()
          const freezeDelay = Math.min(FREEZE_CAP_MS, Math.max(FREEZE_MAX_MS, Math.round(this._echoBudget() + 80)))
          this.freezeId = this.setTimer(() => {
            this.freezeId = null
            if (!this.disposed && this.frozen) this._clearPrediction()
          }, freezeDelay)
          this._emitRender()
        } else {
          this._enterSuspended()
        }
        return
      }

      // Any other control sequence (arrows, Esc, Ctrl-*, Tab, mouse reports) or
      // multi-char paste/IME chunk suspends prediction until PTY output resyncs.
      if (isControl(chunk) || !isSingleCellPrintable(chunk)) {
        this.silentProbe = null
        this.probePending = false
        this._clearPrediction()
        this._enterSuspended()
        return
      }

      if (this.suspended) {
        if (this.untrackedChars.length < MAX_PENDING) this.untrackedChars.push({ch: chunk, sentAt: now})
        return
      }

      if (now < this.cooldownUntilMs) {
        this.suspended = true
        this.pendingDeletes = 0
        this.suspendSnap = this._captureSuspendSnap(this.readScreen())
        if (this.untrackedChars.length < MAX_PENDING) this.untrackedChars.push({ch: chunk, sentAt: now})
        return
      }

      // Continuing an active prediction or optimistic-delete span (instant retype after delete!).
      if (this._hasActiveSpan()) {
        const editCol = this.anchor.col - this.deletedCells.length
        const limit = Math.min(MAX_PENDING, Math.max(0, this.anchor.stopCol - editCol - 1))
        if (this.overflowChars.length || this.pending.length >= limit) {
          if (this.overflowChars.length < MAX_PENDING) this.overflowChars.push({ch: chunk, sentAt: now})
          return
        }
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
        if (burstStart && chunk === ' ') {
          this.probePending = true
        } else if ((burstStart || this.probePending) && !this.silentProbe && chunk !== ' ') {
          this.probePending = false
          this.silentProbe = {
            row: anchor.row,
            col: anchor.col,
            ch: chunk,
            origCh: anchor.origCells[0]?.ch ?? ' ',
            sentAt: now,
            prefixStart: anchor.prefixStart,
            prefixBeforeCol: anchor.prefixBeforeCol,
            hadRuleAbove: anchor.hadRuleAbove,
          }
        }
        return
      }

      this.silentProbe = null
      this.probePending = false
      this.anchor = anchor
      this.pending = [{ch: chunk, sentAt: now}]
      this._prunePopped(now)
      this.recentlyPopped = this.recentlyPopped.filter((p) => p.row === anchor.row)
      this.lastProgressMs = now
      this._rearmWatchdog()
      this._emitRender()
    }

    _trackRowShift(screen, state, live = null, usePromptPrefix = false) {
      if (!state) return false
      const minLiveCol = usePromptPrefix ? Math.max(0, state.col - this.deletedCells.length) : state.col
      const pStart = usePromptPrefix ? state.promptPrefixStart : state.prefixStart
      const pEnd = usePromptPrefix ? state.minDeleteCol : state.col
      const pText = usePromptPrefix ? state.promptPrefix : state.prefixBeforeCol
      // The top rule and previous line can move up while the insertion
      // point stays put. Follow a verified editor cursor before matching rows.
      if (
        live &&
        Math.abs(live.row - state.row) <= 4 &&
        live.row >= 0 &&
        live.row < screen.rows &&
        rowHasPromptContext(screen, live.row, !screen.isAlternate)
      ) {
        if (live.col < minLiveCol) return false // reflow invalidated the horizontal span
        if (screen.getRowText(live.row).slice(pStart, pEnd) !== pText) return false
        state.row = live.row
        return true
      }
      if (pText) {
        const curPrefix = screen.getRowText(state.row).slice(pStart, pEnd)
        if (curPrefix === pText) return true
        for (const dr of ROW_SHIFT_OFFSETS) {
          const r = state.row + dr
          if (r < 0 || r >= screen.rows) continue
          if (screen.getRowText(r).slice(pStart, pEnd) === pText) {
            state.row = r
            return true
          }
        }
        return false
      }
      if (state.hadRuleAbove) {
        if (state.row > 0 && isRuleLine(screen.getRowText(state.row - 1))) return true
        for (const dr of ROW_SHIFT_OFFSETS) {
          const r = state.row + dr
          if (r <= 0 || r >= screen.rows) continue
          if (isRuleLine(screen.getRowText(r - 1))) {
            state.row = r
            return true
          }
        }
        return false
      }
      return true
    }

    _reconcileSilentProbe(screen, now) {
      const p = this.silentProbe
      if (!p) return
      if (now - p.sentAt > 1500) {
        this.silentProbe = null
        return
      }
      if (!this._trackRowShift(screen, p) || isSensitivePrompt(screen, p.row, p.col)) {
        this.silentProbe = null
        return
      }
      const cell = screen.getCell(p.row, p.col)
      const ch = cellChar(cell)
      if (ch === p.ch && !isCellMuted(cell)) {
        const rtt = Math.max(0, now - p.sentAt)
        this._recordEcho(rtt, now)
        this.silentProbe = null
      } else if (ch !== p.origCh && !isCellMuted(cell)) {
        this.silentProbe = null
      }
    }

    _trackPromptRowShift(screen, live) {
      const a = this.anchor
      if (!a) return false
      const oldRow = a.row
      if (!this._trackRowShift(screen, a, live, this.deletedCells.length > 0)) return false
      if (a.row !== oldRow && this.recentlyPopped.length > 0) {
        for (const p of this.recentlyPopped) {
          if (p.row === oldRow) p.row = a.row
        }
      }
      return true
    }

    _resampleForwardAnchor(screen, a) {
      a.maxLen = Math.min(MAX_PENDING, Math.max(0, a.stopCol - a.col - 1))
      a.origCells = []
      for (let i = 0; i < a.maxLen; i++) {
        const cell = screen.getCell(a.row, a.col + i)
        a.origCells.push({
          ch: cellChar(cell),
          isDim: !!cell?.isDim,
          isMuted: isCellMuted(cell),
          isInverse: !!cell?.isInverse,
          bgHex: cellBg(cell),
        })
      }
      a.placeholderClearCols = 0
      const rowText = screen.getRowText(a.row)
      a.prefixStart = Math.max(0, a.col - 8)
      a.prefixBeforeCol = rowText.slice(a.prefixStart, a.col)
    }

    // A final-looking prefix can precede a longer echo and its backspaces.
    // Retire an observed character only once the cursor retreats over it.
    // Coalesced, indistinguishable edits settle via the matching watchdog.
    _waitingForErase(screen, live) {
      const a = this.anchor
      if (!live || live.row !== a.row) return true
      const start = a.col - this.deletedCells.length
      const end = start + this.pending.length
      // The cursor can retreat before the erase sequence clears the cells.
      if (this.recentlyPopped.some((p) => {
        if (p.col < live.col) return false
        const cell = screen.getCell(a.row, p.col)
        return !isBlank(cell) && !isCellMuted(cell) && cellChar(cell) === p.ch
      })) return true
      this.recentlyPopped = this.recentlyPopped.filter((p) => !(p.seen && live.col <= p.col))
      const desired = this.pending.map((c) => c.ch).join('')
      let waiting = false
      for (const p of this.recentlyPopped) {
        if (live.col > p.col && cellChar(screen.getCell(a.row, p.col)) === p.ch) {
          p.seen = true
          if (live.col === p.col + 1) waiting = true
        }
        if (p.col === end && live.col === end && p.prefix.endsWith(desired) && this._screenMatchesPredicted(screen)) {
          waiting = true
        }
      }
      return waiting
    }

    _reconcileWithDeletes(screen, liveCursor, now, oldRow) {
      const a = this.anchor
      const d = this.deletedCells.length
      const editCol = a.col - d
      const origDeletedCh = (col) => {
        const idx = a.col - 1 - col
        return idx >= 0 && idx < d ? this.deletedCells[idx].ch : null
      }

      if (!liveCursor) {
        if (a.row !== oldRow) this._emitRender()
        return
      }

      if (liveCursor.row !== a.row) {
        const remaining = this.pending.slice()
        this._clearPrediction()
        if (remaining.length > 0) {
          this.suspended = true
          this.pendingDeletes = 0
          this.untrackedChars = remaining.slice(0, MAX_PENDING)
          this.suspendSnap = this._captureSuspendSnap(screen)
          this._tryReleaseSuspend(screen, now)
        } else {
          this.suspended = false
        }
        return
      }

      // 1. Coalesced full-delete + k >= 1 pending chars confirmed in one frame.
      // Requires anti-aliasing proof: cursor strictly passed a.col, OR at least
      // one cell in [editCol, a.col) holds a char different from origDeletedCh.
      if (this.pending.length > 0) {
        const k = liveCursor.col - editCol
        if (k >= 1 && k <= this.pending.length && editCol + k <= screen.cols) {
          let allMatch = true
          let hasProof = liveCursor.col > a.col
          for (let i = 0; i < k; i++) {
            const c = editCol + i
            const cell = screen.getCell(a.row, c)
            const expected = this.pending[i].ch
            if (isCellMuted(cell) || cellChar(cell) !== expected) {
              allMatch = false
              break
            }
            if (c < a.col && expected !== origDeletedCh(c)) {
              hasProof = true
            }
          }
          if (allMatch && hasProof) {
            let tailCleared = true
            for (let c = liveCursor.col; c < a.col; c++) {
              const cell = screen.getCell(a.row, c)
              if (!isBlank(cell) && !isCellMuted(cell)) {
                tailCleared = false
                break
              }
            }
            if (tailCleared) {
              const sampleSentAt = this.pending[k - 1].sentAt
              this._recordEcho(Math.max(0, now - sampleSentAt), now)
              this.lastProgressMs = now
              this.consecutiveMismatches = 0
              this.deletedCells = []
              a.col = liveCursor.col
              this.pending.splice(0, k)
              this._resampleForwardAnchor(screen, a)
              if (this.pending.length === 0) {
                const overflow = this.overflowChars.slice()
                this._clearPrediction(a.row)
                if (overflow.length > 0) {
                  this.suspended = true
                  this.pendingDeletes = 0
                  this.untrackedChars = overflow
                  this.suspendSnap = this._captureSuspendSnap(screen)
                  this._tryReleaseSuspend(screen, now)
                } else {
                  this.suspended = false
                  this.pendingDeletes = 0
                  this.untrackedChars = []
                  this.suspendSnap = null
                }
              } else {
                this._rearmWatchdog()
                if (a.row !== oldRow) this._emitRender()
              }
              return
            }
          }
        }
      }

      // 2. Pure delete progress: cursor retreated left into [editCol, a.col).
      if (liveCursor.col >= editCol && liveCursor.col < a.col) {
        const delta = a.col - liveCursor.col
        let erasedClean = true
        for (let c = liveCursor.col; c < a.col; c++) {
          const cell = screen.getCell(a.row, c)
          if (!isBlank(cell) && !isCellMuted(cell)) {
            erasedClean = false
            break
          }
        }
        if (erasedClean) {
          const sampleSentAt = this.deletedCells[delta - 1].sentAt
          this._recordEcho(Math.max(0, now - sampleSentAt), now)
          this.lastProgressMs = now
          this.consecutiveMismatches = 0
          this.deletedCells.splice(0, delta)
          a.col = liveCursor.col
          if (this.deletedCells.length === 0) {
            if (this.pending.length === 0) {
              this._clearPrediction(a.row)
              this.suspended = false
              this.pendingDeletes = 0
              this.untrackedChars = []
              this.suspendSnap = null
              return
            }
            this._resampleForwardAnchor(screen, a)
          }
          this._rearmWatchdog()
          if (a.row !== oldRow) this._emitRender()
          return
        }
      }

      // 3. A redraw may split cursor motion and erasure across frames.
      if (liveCursor.col >= editCol && liveCursor.col <= a.col) {
        let steady = true
        for (let c = editCol; c < a.col; c++) {
          const cell = screen.getCell(a.row, c)
          const ch = cellChar(cell)
          if (isBlank(cell) || isCellMuted(cell) || ch === origDeletedCh(c)) continue
          if (this.recentlyPopped.some((p) => p.row === a.row && p.col === c && p.ch === ch)) continue
          steady = false
          break
        }
        if (steady) {
          if (a.row !== oldRow) this._emitRender()
          return
        }
      }

      // 4. Transient cursor bump rightward from characters we optimistically backspaced.
      if (liveCursor.col > a.col && this.recentlyPopped.length > 0) {
        let allPopped = true
        for (let c = a.col; c < liveCursor.col; c++) {
          const cell = screen.getCell(a.row, c)
          const ch = cellChar(cell)
          if (isBlank(cell)) continue
          if (!this.recentlyPopped.some((p) => p.row === a.row && p.col === c && p.ch === ch)) {
            allPopped = false
            break
          }
        }
        if (allPopped) {
          if (a.row !== oldRow) this._emitRender()
          return
        }
      }

      // 5. Unexpected divergence: clear cleanly, preserving pending tail in suspend barrier.
      const remainingTail = this.pending.slice(0, MAX_PENDING)
      this._clearPrediction()
      if (remainingTail.length > 0) {
        this.suspended = true
        this.pendingDeletes = 0
        this.untrackedChars = remainingTail
        this.suspendSnap = this._captureSuspendSnap(screen)
      } else {
        this.suspended = false
        this.pendingDeletes = 0
        this.untrackedChars = []
        this.suspendSnap = null
      }
      this.consecutiveMismatches++
      if (this.consecutiveMismatches >= 2) {
        this.cooldownUntilMs = now + COOLDOWN_MS
        this.consecutiveMismatches = 0
      }
    }

    // A continuation can briefly expose column zero before the editor paints
    // its margin. Count typed spaces first, then verify every echoed cell.
    _editorIndent(screen, a, live) {
      if (a.col !== 0 || !live || live.row !== a.row || live.col <= 0 || live.col >= screen.cols) return 0
      if (!rowHasPromptContext(screen, a.row, !screen.isAlternate)) return 0
      let blanks = 0
      while (blanks < live.col && isBlank(screen.getCell(a.row, blanks))) blanks++
      let typedSpaces = 0
      while (this.pending[typedSpaces]?.ch === ' ') typedSpaces++
      const indent = blanks - typedSpaces
      if (indent <= 0 || live.col - indent > this.pending.length) return 0
      for (let col = blanks; col < live.col; col++) {
        const cell = screen.getCell(a.row, col)
        if (isCellMuted(cell) || cellChar(cell) !== this.pending[col - indent].ch) return 0
      }
      return indent
    }

    // A word wrap can move the caret down, or scroll the entire editor up
    // under a stationary cursor. Verify both sides of the break before
    // carrying a suffix across it. A matching prompt alone is not a receipt.
    _followWrap(screen, live, now) {
      const a = this.anchor
      if (!live || !this.pending.length || this.deletedCells.length || this.recentlyPopped.length ||
          live.row < 1 || live.col >= a.col || Math.abs(live.row - a.row) > 4 ||
          !a.prefixBeforeCol.trim() || editorStart(screen, live.row - 1) < 0) return false
      const previous = screen.getRowText(live.row - 1)
      if (previous.slice(a.prefixStart, a.col) !== a.prefixBeforeCol) return false
      const queue = this.pending.concat(this.overflowChars)
      const end = previous.replace(/[│┃║]?\s*$/, '').trimEnd().length
      if (end < a.col || end - a.col > queue.length) return false
      let matched = 0
      for (let c = a.col; c < end; c++) {
        const cell = screen.getCell(live.row - 1, c)
        if (isCellMuted(cell) || cellChar(cell) !== queue[matched].ch) return false
        matched++
      }
      const line = screen.getRowText(live.row).slice(0, live.col)
      const indent = line.match(/^\s*/)[0].length
      if (indent > 8 || indent === live.col) return false
      for (let c = indent; c < live.col; c++) {
        const cell = screen.getCell(live.row, c)
        if (isCellMuted(cell) || cellChar(cell) !== queue[matched]?.ch) return false
        matched++
      }
      const fresh = findTypingAnchor(screen)
      if (!fresh || fresh.row !== live.row || fresh.col !== live.col) return false
      this._recordEcho(now - queue[matched - 1].sentAt, now)
      if (matched === queue.length) this._clearPrediction()
      else if (!this._continueAt(queue, matched, fresh, now)) return false
      return true
    }

    _frozenInputChanged(screen) {
      const a = this.anchor
      if (!a) return true
      if (screen.isScrolledUp || (screen.isAlternate && looksLikePagerOrEditor(screen))) return true
      const oldRow = a.row
      const live = locateLiveCursor(screen, oldRow, a.wasFakeCursor)
      if (!this._trackPromptRowShift(screen, live)) return true
      if (live && (live.row !== a.row || live.col !== a.col)) return true
      const orig = a.origCells[0]
      if (orig) {
        const cell = screen.getCell(a.row, a.col)
        if (cellChar(cell) !== orig.ch || isCellMuted(cell) !== orig.isMuted || !!cell?.isInverse !== orig.isInverse) {
          return true
        }
      }
      if (a.row !== oldRow) this._emitRender()
      return false
    }

    onOutputApplied() {
      if (this.disposed) return
      const now = this.now()
      const screen = this.readScreen()

      if (this.silentProbe && screen) {
        this._reconcileSilentProbe(screen, now)
      }

      if (this.frozen) {
        if (screen && !this._frozenInputChanged(screen)) {
          // Keep the frozen prediction steady across unrelated spinner/clock frames.
          return
        }
        this._clearPrediction()
        this._tryReleaseSuspend(screen, now)
        return
      }

      if (!this._hasActiveSpan()) {
        this._tryReleaseSuspend(screen, now)
        return
      }

      if (!screen || screen.isScrolledUp || (screen.isAlternate && looksLikePagerOrEditor(screen))) {
        this._clearPrediction()
        this.suspended = false
        return
      }

      const oldRow = this.anchor.row
      const liveCursor = locateLiveCursor(screen, oldRow, this.anchor.wasFakeCursor)
      if (this._followWrap(screen, liveCursor, now)) return
      if (!this._trackPromptRowShift(screen, liveCursor)) {
        const hadDeletes = this.deletedCells.length > 0
        const remaining = hadDeletes ? this.pending.slice(0, MAX_PENDING) : []
        this._clearPrediction()
        if (remaining.length > 0) {
          this.suspended = true
          this.pendingDeletes = 0
          this.untrackedChars = remaining
          this.suspendSnap = null
          this._tryReleaseSuspend(screen, now)
        } else {
          this.suspended = false
        }
        return
      }

      const a = this.anchor
      if (isSensitivePrompt(screen, a.row, a.col)) {
        this._clearPrediction()
        this.suspended = false
        return
      }

      if (this.recentlyPopped.length && this._waitingForErase(screen, liveCursor)) {
        if (a.row !== oldRow) this._emitRender()
        return
      }
      if (!this.pending.length && !this.deletedCells.length) {
        this._clearPrediction(this._screenMatchesPredicted(screen) ? a.row : undefined)
        return
      }

      if (this.deletedCells.length > 0) {
        this._reconcileWithDeletes(screen, liveCursor, now, oldRow)
        return
      }

      // Determine how many leading pending chars are confirmed in the live buffer.
      // For spaces and muted/ghost cells (e.g. zsh-autosuggestions / placeholders),
      // require proof that the cursor moved past that cell so pre-existing blanks
      // or dim inline suggestions never falsely confirm un-echoed input.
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
        if (isCellMuted(cell)) {
          return cursorPast(liveCursor, a.row, c)
        }
        if (sameAsOrig) {
          return cursorPast(liveCursor, a.row, c) || !!orig?.isMuted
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

      const indent = this._editorIndent(screen, a, liveCursor)
      if (indent > 0) {
        confirmed = liveCursor.col - indent
        // Resample bounds, placeholder and background at the real caret.
        const fresh = findTypingAnchor(screen)
        if (!fresh || fresh.row !== a.row || fresh.col !== liveCursor.col || this.pending.length - confirmed > fresh.maxLen) {
          this._clearPrediction()
          return
        }
        this.recentlyPopped = []
        this.anchor = fresh
        if (confirmed === 0) {
          this._emitRender()
          return
        }
      }

      // Text and the editor's simulated caret can arrive in separate frames.
      if (indent === 0 && confirmed === this.pending.length &&
          (liveCursor?.row !== a.row || liveCursor.col !== a.col + confirmed)) {
        if (a.row !== oldRow) this._emitRender()
        return
      }
      if (confirmed > 0) {
        const sampleSentAt = this.pending[confirmed - 1].sentAt
        const rtt = Math.max(0, now - sampleSentAt)
        this._recordEcho(rtt, now)
        this.lastProgressMs = now
        this.consecutiveMismatches = 0

        if (indent === 0) {
          a.col += confirmed
          a.maxLen = Math.min(MAX_PENDING, Math.max(0, a.stopCol - a.col - 1))
          a.placeholderClearCols = Math.max(0, a.placeholderClearCols - confirmed)
          a.origCells.splice(0, confirmed)
          if (a.placeholderClearCols > 0) {
            let hasPlaceholder = false
            const limit = Math.min(screen.cols, a.col + a.placeholderClearCols)
            for (let c = a.col; c < limit; c++) {
              const cell = screen.getCell(a.row, c)
              if (!isBlank(cell) && isCellMuted(cell)) {
                hasPlaceholder = true
                break
              }
            }
            if (!hasPlaceholder) a.placeholderClearCols = 0
          }
          const rowText = screen.getRowText(a.row)
          a.prefixStart = Math.max(0, a.col - 8)
          a.prefixBeforeCol = rowText.slice(a.prefixStart, a.col)
        }
        this.pending.splice(0, confirmed)

        // Immediately refill slots freed by partial acknowledgments. New
        // keystrokes must never jump ahead of an older overflow character.
        if (this.overflowChars.length && this.anchor.maxLen > this.pending.length &&
            this._continueAt(this.pending.concat(this.overflowChars), 0, this.anchor, now)) return
        if (this.pending.length === 0) {
          const overflow = this.overflowChars.slice()
          this._clearPrediction(a.row)
          if (overflow.length > 0) {
            this.suspended = true
            this.pendingDeletes = 0
            this.untrackedChars = overflow
            this.suspendSnap = this._captureSuspendSnap(screen)
            this._tryReleaseSuspend(screen, now)
          } else {
            this.suspended = false
            this.pendingDeletes = 0
            this.untrackedChars = []
            this.suspendSnap = null
          }
        } else {
          this._rearmWatchdog()
          // Advance the acknowledgment boundary without repainting the local edit.
          if (indent > 0 || a.row !== oldRow) this._emitRender()
        }
        return
      }

      // Nothing confirmed yet: check whether the anchor cell itself diverged to an
      // unexpected character (true mismatch) vs remained untouched (e.g. a spinner
      // ticking on another row of Claude Code / pi / OpenCode).
      const headCell = screen.getCell(a.row, a.col)
      const headActual = cellChar(headCell)
      const headOrig = a.origCells[0]
      const headExpected = this.pending[0].ch

      // Masked secret echo (* or •) when plaintext was predicted: stop immediately
      // and enter cooldown on the very first keystroke so no further chars flash.
      if (MASK_CHARS.has(headActual) && !MASK_CHARS.has(headExpected) && !isCellMuted(headCell)) {
        this._clearPrediction()
        this.suspended = false
        this.cooldownUntilMs = now + COOLDOWN_MS
        this.consecutiveMismatches = 0
        return
      }

      const headUnchanged =
        headOrig &&
        headActual === headOrig.ch &&
        isCellMuted(headCell) === headOrig.isMuted &&
        !!headCell?.isInverse === headOrig.isInverse

      // Layout-only frames need a render even without a confirmed character.
      if (a.row !== oldRow) this._emitRender()
      if (headUnchanged) {
        // Unrelated redraw (spinner/timer/status line) — keep prediction steady!
        return
      }

      // Check if headActual is just a transient echo of a char we optimistically backspaced.
      if (this.recentlyPopped.some((p) => p.row === a.row && p.col === a.col && p.ch === headActual)) {
        return
      }

      // After a partial echo, a TUI moves its fake cursor (inverse or cursor bg)
      // onto a blank cell at a.col, or clears a muted placeholder to blank.
      // Keep waiting unless the live cursor clearly retreated left/off-row.
      if (headActual === ' ' && headOrig && (headOrig.ch === ' ' || headOrig.isMuted)) {
        if (!liveCursor || (liveCursor.row === a.row && liveCursor.col >= a.col)) {
          return
        }
      }

      // Dim/muted inline autosuggestion ahead of the cursor (zsh/fish/TUI ghost text):
      // do not treat as a mismatch while our real char has not echoed yet.
      if (isCellMuted(headCell) && !cursorPast(liveCursor, a.row, a.col)) {
        return
      }

      // True mismatch (autocomplete, mode switch, vim command, etc.): clear cleanly.
      // If additional predicted characters were already sent behind the mismatched
      // head, keep them in the suspend barrier so new typing won't anchor behind them.
      const remainingTail = this.pending.slice(1)
      this._clearPrediction()
      if (remainingTail.length > 0) {
        this.suspended = true
        this.pendingDeletes = 0
        this.untrackedChars = remainingTail.slice(0, MAX_PENDING)
        this.suspendSnap = this._captureSuspendSnap(screen)
      } else {
        this.suspended = false
        this.pendingDeletes = 0
        this.untrackedChars = []
        this.suspendSnap = null
      }
      this.consecutiveMismatches++
      if (this.consecutiveMismatches >= 2) {
        this.cooldownUntilMs = now + COOLDOWN_MS
        this.consecutiveMismatches = 0
      }
    }

    dispose() {
      this.disposed = true
      this.enabled = false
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
