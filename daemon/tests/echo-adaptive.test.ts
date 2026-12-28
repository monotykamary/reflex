import {expect, test} from 'bun:test'
import {readFileSync} from 'node:fs'
import {join, resolve} from 'node:path'
import vm from 'node:vm'

function loadEchoApi() {
  const webDir = resolve(import.meta.dir, '../../web')
  const code = readFileSync(join(webDir, 'optimistic-echo.js'), 'utf8')
  const ctx: any = {
    console,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Map,
    Set,
    RegExp,
    performance: {now: () => 0},
  }
  ctx.window = ctx
  ctx.self = ctx
  ctx.globalThis = ctx
  vm.runInNewContext(code, ctx, {filename: 'web/optimistic-echo.js'})
  return ctx.ReflexOptimisticEcho
}

function makeGrid(cols = 80, rows = 24) {
  const cells = Array.from({length: rows}, () =>
    Array.from({length: cols}, () => ({
      ch: ' ',
      isInverse: false,
      isDim: false,
      isMuted: false,
      bgHex: null as string | null,
    })),
  )
  const screen: any = {
    cols,
    rows,
    themeBgHex: '#1a1b26',
    isAlternate: false,
    isScrolledUp: false,
    cursorHidden: false,
    cursorX: 0,
    cursorY: 0,
    getCell(r: number, c: number) {
      if (r < 0 || r >= rows || c < 0 || c >= cols) {
        return {ch: ' ', isInverse: false, isDim: false, isMuted: false, bgHex: null}
      }
      return cells[r]![c]!
    },
    getRowText(r: number) {
      if (r < 0 || r >= rows) return ''
      return cells[r]!.map((cell) => cell.ch).join('')
    },
    put(
      r: number,
      c: number,
      text: string,
      opts: {isInverse?: boolean; isDim?: boolean; isMuted?: boolean; bgHex?: string | null} = {},
    ) {
      const chars = Array.from(text)
      for (let i = 0; i < chars.length && c + i < cols; i++) {
        cells[r]![c + i] = {
          ch: chars[i]!,
          isInverse: !!opts.isInverse,
          isDim: !!opts.isDim,
          isMuted: !!(opts.isDim || opts.isMuted),
          bgHex: opts.bgHex ?? null,
        }
      }
    },
    clearRow(r: number) {
      for (let c = 0; c < cols; c++) {
        cells[r]![c] = {ch: ' ', isInverse: false, isDim: false, isMuted: false, bgHex: null}
      }
    },
  }
  return screen
}

function makeHarness(opts: {isRemote?: boolean; enabled?: boolean} = {}) {
  const api = loadEchoApi()
  let nowMs = 1000
  let nextTimerId = 1
  const timers = new Map<number, {at: number; delay: number; fn: () => void}>()
  const scheduledDelays: number[] = []
  let maxConcurrentTimers = 0
  const screen = makeGrid(80, 24)
  const renders: any[] = []

  const echo = new api.OptimisticEcho({
    enabled: opts.enabled ?? true,
    isRemote: opts.isRemote ?? true,
    readScreen: () => screen,
    onRender: (s: any) => renders.push(s),
    now: () => nowMs,
    setTimer: (fn: () => void, ms: number) => {
      const id = nextTimerId++
      scheduledDelays.push(ms)
      timers.set(id, {at: nowMs + ms, delay: ms, fn})
      if (timers.size > maxConcurrentTimers) maxConcurrentTimers = timers.size
      return id
    },
    clearTimer: (id: number) => {
      timers.delete(id)
    },
  })

  const advance = (ms: number) => {
    nowMs += ms
    let fired = true
    while (fired) {
      fired = false
      for (const [id, t] of Array.from(timers.entries())) {
        if (t.at <= nowMs) {
          timers.delete(id)
          t.fn()
          fired = true
        }
      }
    }
  }

  return {
    api,
    echo,
    screen,
    renders,
    timers,
    scheduledDelays,
    advance,
    getNow: () => nowMs,
    getMaxConcurrentTimers: () => maxConcurrentTimers,
  }
}

test('delayed partial echoes drain cleanly past WATCHDOG_MS without false cooldown, then expire boundedly on stall', () => {
  const h = makeHarness({isRemote: true})
  h.screen.put(5, 0, '$ ')
  h.screen.cursorY = 5
  h.screen.cursorX = 2

  const word = 'abcdefghij'
  for (const ch of word) {
    h.echo.onInput(ch)
    h.advance(20)
  }
  expect(h.echo.getOverlayState()?.text).toBe(word)

  // First partial echo arrives after 700 ms; subsequent chars trickle every 300 ms
  // (total > 2600 ms, exceeding WATCHDOG_MS and WATCHDOG_MAX_MS from keystroke 0).
  h.advance(700)
  for (let i = 0; i < 6; i++) {
    h.screen.put(5, 2 + i, word[i]!)
    h.screen.cursorX = 3 + i
    h.echo.onOutputApplied()
    expect(h.echo.getOverlayState()?.text).toBe(word.slice(i + 1))
    expect(h.echo.getOverlayState()?.col).toBe(3 + i)
    h.advance(300)
  }

  // If echoes stall completely now, watchdog must still fire within 2400 ms and enter cooldown.
  h.advance(2450)
  expect(h.echo.getOverlayState()).toBeNull()
  expect(h.timers.size).toBe(0)

  h.echo.onInput('z')
  expect(h.echo.getOverlayState()).toBeNull()
})

test('fake inverse cursor after partial echo survives intervening spinner ticks and multi-row shifts', () => {
  const h = makeHarness({isRemote: true})
  h.screen.isAlternate = true
  h.screen.cursorHidden = true
  h.screen.put(15, 0, '─'.repeat(60))
  h.screen.put(16, 0, '❯ ')
  h.screen.put(16, 2, ' ', {isInverse: true})
  h.screen.put(17, 0, '─'.repeat(60))

  h.echo.onInput('h')
  h.echo.onInput('e')
  h.echo.onInput('y')
  expect(h.echo.getOverlayState()?.text).toBe('hey')

  // Partial echo 'h' arrives AND prompt shifts down by 4 rows (16 -> 20) with fake inverse cursor at col 3.
  h.advance(140)
  h.screen.clearRow(15)
  h.screen.clearRow(16)
  h.screen.clearRow(17)
  h.screen.put(19, 0, '─'.repeat(60))
  h.screen.put(20, 0, '❯ h')
  h.screen.put(20, 3, ' ', {isInverse: true})
  h.screen.put(21, 0, '─'.repeat(60))
  h.echo.onOutputApplied()
  expect(h.echo.getOverlayState()).toEqual({row: 20, col: 3, text: 'ey', clearCols: 3, showCaret: true, bgHex: null})

  // Multiple spinner ticks arrive while fake inverse cursor sits on blank col 3: must NOT mismatch!
  for (let tick = 0; tick < 4; tick++) {
    h.advance(40)
    h.screen.put(10, 0, `✻ Working ${tick}`)
    h.echo.onOutputApplied()
    expect(h.echo.getOverlayState()?.text).toBe('ey')
  }

  // Remaining 'ey' echoes -> cleanly clears with zero mismatch cooldown.
  h.screen.put(20, 3, 'ey')
  h.screen.put(20, 5, ' ', {isInverse: true})
  h.echo.onOutputApplied()
  expect(h.echo.getOverlayState()).toBeNull()
  expect(h.echo.consecutiveMismatches).toBe(0)
})

test('muted inline autosuggestions neither falsely confirm un-echoed input nor cause false mismatches', () => {
  const h = makeHarness({isRemote: true})
  h.screen.put(5, 0, '$ ')
  h.screen.cursorY = 5
  h.screen.cursorX = 2

  // Case 1: autosuggestion matches what user typed ("git s"), only "g" actually echoed.
  for (const ch of 'git s') h.echo.onInput(ch)
  h.advance(160)
  h.screen.put(5, 2, 'g')
  h.screen.put(5, 3, 'it status', {isMuted: true})
  h.screen.cursorX = 3
  h.echo.onOutputApplied()
  // Only 'g' confirmed; 'it s' must stay predicted instead of collapsing into dim ghost text.
  expect(h.echo.getOverlayState()).toEqual({row: 5, col: 3, text: 'it s', clearCols: 5, showCaret: true, bgHex: null})
  expect(h.echo.emaRttMs).toBe(160)

  // Case 2: user typed "grep" while shell suggests muted "it status" ahead of cursor -> no mismatch wipe!
  h.echo.reset()
  h.screen.clearRow(5)
  h.screen.put(5, 0, '$ ')
  h.screen.cursorX = 2
  for (const ch of 'grep') h.echo.onInput(ch)
  h.advance(150)
  h.screen.put(5, 2, 'g')
  h.screen.put(5, 3, 'it status', {isMuted: true})
  h.screen.cursorX = 3
  h.echo.onOutputApplied()
  expect(h.echo.getOverlayState()?.text).toBe('rep')

  // Extra frame before 'rep' arrives: dim 'i' at col 3 is still not a mismatch.
  h.advance(50)
  h.echo.onOutputApplied()
  expect(h.echo.getOverlayState()?.text).toBe('rep')
  expect(h.echo.consecutiveMismatches).toBe(0)

  // Real non-muted 'rep' arrives -> confirms and clears.
  h.screen.put(5, 3, 'rep')
  h.screen.cursorX = 6
  h.echo.onOutputApplied()
  expect(h.echo.getOverlayState()).toBeNull()
})

test('delayed backspace-to-empty retype (a⌫b) suppresses late pre-backspace echo across high RTT', () => {
  const h = makeHarness({isRemote: true})
  h.screen.put(5, 0, '$ ')
  h.screen.cursorY = 5
  h.screen.cursorX = 2

  // Establish a high-RTT estimate (800 ms) so popped TTL adapts above 600 ms.
  h.echo.onInput('x')
  h.advance(800)
  h.screen.put(5, 2, 'x')
  h.screen.cursorX = 3
  h.echo.onOutputApplied()
  expect(h.echo.emaRttMs).toBe(800)

  // Type 'a', immediately backspace to empty, then type 'b'.
  h.echo.onInput('a')
  h.echo.onInput('\x7f')
  expect(h.echo.getOverlayState()).toMatchObject({text: '', clearCols: 2})
  h.echo.onInput('b')
  expect(h.echo.getOverlayState()?.text).toBe('b')

  // Delayed pre-backspace 'a' arrives 800 ms later -> suppressed, NOT a mismatch!
  h.advance(800)
  h.screen.put(5, 3, 'a')
  h.screen.cursorX = 4
  h.echo.onOutputApplied()
  expect(h.echo.getOverlayState()?.text).toBe('b')
  expect(h.echo.consecutiveMismatches).toBe(0)

  // Server processes backspace + 'b' -> settles cleanly.
  h.advance(100)
  h.screen.put(5, 3, 'b')
  h.screen.cursorX = 4
  h.echo.onOutputApplied()
  expect(h.echo.getOverlayState()).toBeNull()
})

test('sensitive prompts, masked echo, and non-typing screens stay blocked without blocking normal shell commands', () => {
  const api = loadEchoApi()

  // Expanded sensitive prompts must all block anchoring.
  const sensitiveCases = [
    'Enter passphrase (empty for no passphrase): ',
    'AWS Secret Access Key [None]: ',
    'Enter your OpenAI API key: ',
    '2FA code: ',
    'Enter MFA code: ',
    '6-digit code: ',
    'Recovery key: ',
    'Confirm? [yes/no] ',
    'Press any key to continue',
    '❯ Password ',
    '$ Enter passphrase ',
  ]
  for (const prompt of sensitiveCases) {
    const s = makeGrid(80, 24)
    s.put(5, 0, prompt)
    s.cursorY = 5
    s.cursorX = prompt.length
    expect(api.findTypingAnchor(s)).toBeNull()
  }

  // Multi-line TUI password modal (prompt chrome "│ > " below "│ Enter API key:").
  {
    const s = makeGrid(80, 24)
    s.put(18, 0, '╭' + '─'.repeat(40) + '╮')
    s.put(19, 0, '│ Enter API key:')
    s.put(20, 0, '│ > ')
    s.put(21, 0, '╰' + '─'.repeat(40) + '╯')
    s.cursorY = 20
    s.cursorX = 4
    expect(api.findTypingAnchor(s)).toBeNull()
  }

  // Normal shell commands without sensitive prompt endings still anchor cleanly.
  for (const cmd of ['$ git status ', '$ echo hello ']) {
    const s = makeGrid(80, 24)
    s.put(5, 0, cmd)
    s.cursorY = 5
    s.cursorX = cmd.length
    expect(api.findTypingAnchor(s)).not.toBeNull()
  }

  // Masked echo ('*' or '•') on an unrecognized prompt immediately clears AND cools down on keystroke 1.
  {
    const h = makeHarness({isRemote: true})
    h.screen.put(5, 0, 'Input: ')
    h.screen.cursorY = 5
    h.screen.cursorX = 7
    h.echo.onInput('s')
    expect(h.echo.getOverlayState()?.text).toBe('s')
    h.screen.put(5, 7, '•')
    h.screen.cursorX = 8
    h.echo.onOutputApplied()
    expect(h.echo.getOverlayState()).toBeNull()
    // Next secret character must NOT flash (immediate cooldown on first masked mismatch).
    h.echo.onInput('e')
    expect(h.echo.getOverlayState()).toBeNull()
  }

  // Dynamic password prompt appearing mid-prediction immediately clears overlay.
  {
    const h = makeHarness({isRemote: true})
    h.screen.put(5, 0, '$ ')
    h.screen.cursorY = 5
    h.screen.cursorX = 2
    h.echo.onInput('a')
    expect(h.echo.getOverlayState()?.text).toBe('a')
    h.screen.clearRow(5)
    h.screen.put(4, 0, 'Password:')
    h.screen.put(5, 0, '$ ')
    h.echo.onOutputApplied()
    expect(h.echo.getOverlayState()).toBeNull()
  }

  // nano / emacs alt-screen editors remain blocked.
  {
    const nano = makeGrid(80, 24)
    nano.isAlternate = true
    nano.put(20, 0, '> quoted line')
    nano.put(22, 0, '^G Get Help  ^O Write Out  ^W Where Is  ^K Cut Text')
    nano.put(23, 0, '^X Exit      ^R Read File')
    nano.cursorY = 20
    nano.cursorX = 2
    expect(api.findTypingAnchor(nano)).toBeNull()
  }
})

test('silent probe handles leading space, ignores muted cells, tracks row shifts, and clamps RTT spikes', () => {
  const h = makeHarness({isRemote: false})
  h.screen.put(10, 0, '❯ ')
  h.screen.cursorY = 10
  h.screen.cursorX = 2

  // Leading space arms probePending; next non-space char arms silentProbe cleanly.
  h.echo.onInput(' ')
  h.screen.cursorX = 3
  h.echo.onInput('a')
  expect(h.echo.getOverlayState()).toBeNull()

  // Muted ghost 'a' must NOT falsely trigger silentProbe RTT measurement.
  h.advance(10)
  h.screen.put(10, 3, 'a', {isMuted: true})
  h.echo.onOutputApplied()
  expect(h.echo.emaRttMs).toBeNull()

  // Row shifts down by 3 rows and real non-muted 'a' arrives after 120 ms total.
  h.advance(110)
  h.screen.clearRow(10)
  h.screen.put(13, 0, '❯  a')
  h.screen.cursorY = 13
  h.screen.cursorX = 4
  h.echo.onOutputApplied()
  expect(h.echo.emaRttMs).toBe(120)

  // Next keystroke now predicts immediately because measured RTT > RTT_THRESHOLD_MS.
  h.echo.onInput('b')
  expect(h.echo.getOverlayState()?.text).toBe('b')
})

test('timers remain strictly bounded (<=1 concurrent, clamped delays) and dispose prevents zombie timers', () => {
  const h = makeHarness({isRemote: true})
  h.screen.put(5, 0, '$ ')
  h.screen.cursorY = 5
  h.screen.cursorX = 2

  for (const ch of 'testing bounded timers') {
    h.echo.onInput(ch)
    expect(h.timers.size).toBeLessThanOrEqual(1)
  }
  h.echo.onInput('\x7f')
  expect(h.timers.size).toBeLessThanOrEqual(1)
  h.echo.onInput('\r')
  expect(h.timers.size).toBe(1)

  for (const d of h.scheduledDelays) {
    expect(d).toBeGreaterThanOrEqual(40)
    expect(d).toBeLessThanOrEqual(2400)
  }
  expect(h.getMaxConcurrentTimers()).toBe(1)

  // dispose clears active timer and ignores any subsequent calls.
  h.echo.dispose()
  expect(h.timers.size).toBe(0)
  expect(h.echo.getOverlayState()).toBeNull()

  h.echo.configure({enabled: true})
  h.echo.onInput('x')
  h.echo.onOutputApplied()
  expect(h.timers.size).toBe(0)
  expect(h.echo.getOverlayState()).toBeNull()
})

test('layout-only redraw moves the rendered overlay before the next echo', () => {
  for (const hidden of [false, true]) {
    const {screen, echo, renders} = makeHarness()
    screen.cursorHidden = hidden
    screen.cursorX = 2
    screen.cursorY = 20
    screen.put(20, 0, '❯ ')
    screen.put(20, 2, ' ', {isInverse: hidden})
    echo.onInput('x')
    expect(renders.at(-1)?.row).toBe(20)
    screen.clearRow(20)
    screen.cursorY = 19
    screen.put(19, 0, '❯ ')
    screen.put(19, 2, ' ', {isInverse: hidden})
    echo.onOutputApplied()
    expect(renders.at(-1)).toMatchObject({row: 19, col: 2, text: 'x'})
  }
})

test('pi-style editor grows upward with the insertion point pinned at column zero', () => {
  const {screen, echo, renders} = makeHarness()
  screen.cursorHidden = screen.isAlternate = true
  screen.put(19, 0, '─'.repeat(80))
  screen.put(20, 0, ' ', {isInverse: true})
  screen.put(21, 0, '─'.repeat(80))
  echo.onInput('h')
  echo.onInput('i')
  screen.put(18, 0, '─'.repeat(80))
  screen.clearRow(19)
  screen.put(19, 0, 'previous line')
  screen.put(20, 0, 'h')
  screen.put(20, 1, ' ', {isInverse: true})
  echo.onOutputApplied()
  expect(renders.at(-1)).toMatchObject({row: 20, col: 0, text: 'hi'})
})

test('soft wrap invalidates the old span even if its prefix survived one row above', () => {
  const {screen, echo, renders} = makeHarness()
  screen.cursorY = 20
  screen.cursorX = 72
  const line = '› ' + 'a'.repeat(70)
  screen.put(20, 0, line)
  echo.onInput('x')
  echo.onInput('y')
  expect(renders.at(-1)?.text).toBe('xy')
  screen.put(19, 0, line + 'x')
  screen.clearRow(20)
  screen.put(20, 2, 'x')
  screen.cursorX = 3
  echo.onOutputApplied()
  expect(renders.at(-1)).toBeNull()
  echo.onInput('z')
  expect(renders.at(-1)).toMatchObject({row: 20, col: 3, text: 'z'})
})

test('late editor indentation moves pending text with or without a partial echo', () => {
  for (const hidden of [false, true]) {
    for (const combined of [false, true]) {
      const {screen, echo, renders} = makeHarness()
      screen.cursorHidden = hidden
      screen.cursorY = 20
      screen.cursorX = 5
      screen.put(20, 0, '❯ abc')
      echo.onInput('\n')
      screen.put(19, 0, '❯ abc')
      function redraw(text: string) {
        screen.clearRow(20)
        screen.put(20, 0, text)
        screen.cursorX = text.length
        screen.put(20, text.length, ' ', {isInverse: hidden})
        echo.onOutputApplied()
      }
      redraw('')
      echo.onInput('x')
      echo.onInput('y')
      expect(renders.at(-1)).toMatchObject({col: 0, text: 'xy'})
      if (!combined) {
        redraw('  ')
        expect(renders.at(-1)).toMatchObject({col: 2, text: 'xy'})
      }
      redraw('  x')
      expect(renders.at(-1)).toMatchObject(combined ? {col: 3, text: 'y'} : {col: 2, text: 'xy'})
      redraw('  xy')
      expect(echo.getOverlayState()).toBeNull()
    }
  }
})

test('continuous typing past 64 characters keeps predicting without cutting off or dropping chars', () => {
  const api = loadEchoApi()
  let nowMs = 1000
  const screen = makeGrid(120, 24)
  screen.put(5, 0, '$ ')
  screen.cursorY = 5
  screen.cursorX = 2
  const echo = new api.OptimisticEcho({
    enabled: true,
    isRemote: true,
    readScreen: () => screen,
    onRender: () => {},
    now: () => nowMs,
    setTimer: () => 1,
    clearTimer: () => {},
  })

  // Type 90 characters while remote echoes lag 2 chars behind (pending never hits 0).
  const text = 'abcdefghijklmnopqrstuvwxyz'.repeat(4).slice(0, 90)
  for (let i = 0; i < text.length; i++) {
    nowMs += 40
    echo.onInput(text[i]!)
    if (i >= 2) {
      const echoedIdx = i - 2
      screen.put(5, 2 + echoedIdx, text[echoedIdx]!)
      screen.cursorX = 2 + echoedIdx + 1
      echo.onOutputApplied()
    }
    const state = echo.getOverlayState()
    expect(state).not.toBeNull()
    if (i >= 2) {
      expect(state!.col).toBe(2 + i - 1)
      expect(state!.text).toBe(text.slice(i - 1, i + 1))
    }
  }
  expect(echo.consecutiveMismatches).toBe(0)
})

test('suspend barrier ignores spinner ticks and prevents typing behind in-flight chars after control edit', () => {
  const h = makeHarness({isRemote: true})
  h.screen.put(5, 0, '$ hello ')
  h.screen.cursorY = 5
  h.screen.cursorX = 8

  // Control key (Ctrl-W word delete) suspends prediction until echoed.
  h.echo.onInput('\x17')
  h.advance(30)

  // Unrelated spinner tick on another row must NOT release suspend.
  h.screen.put(2, 0, '✻ Working')
  h.echo.onOutputApplied()

  // User types 'w', 'o' before Ctrl-W echoes.
  h.echo.onInput('w')
  h.advance(30)
  h.echo.onInput('o')
  expect(h.echo.getOverlayState()).toBeNull()

  // Ctrl-W echoes first (row changes, but 'wo' is still in flight): must stay suspended!
  h.advance(60)
  h.screen.put(5, 2, '      ')
  h.screen.cursorX = 2
  h.echo.onOutputApplied()

  // Typing 'r' now must NOT anchor at col 2 behind in-flight 'w' and 'o'.
  h.echo.onInput('r')
  expect(h.echo.getOverlayState()).toBeNull()

  // 'w', 'o', 'r' echo -> untracked tail matches immediately before cursor -> resumes cleanly!
  h.advance(40)
  h.screen.put(5, 2, 'wor')
  h.screen.cursorX = 5
  h.echo.onOutputApplied()

  h.echo.onInput('l')
  expect(h.echo.getOverlayState()).toMatchObject({row: 5, col: 5, text: 'l'})
  expect(h.echo.consecutiveMismatches).toBe(0)
})

test('fake cursor moved left onto last real character never overwrites it as a placeholder', () => {
  const api = loadEchoApi()
  const screen = makeGrid(80, 24)
  screen.isAlternate = true
  screen.cursorHidden = true
  screen.put(19, 0, '─'.repeat(60))
  screen.put(20, 0, '❯ hell')
  screen.put(20, 6, 'o', {isInverse: true})
  screen.put(21, 0, '─'.repeat(60))

  // 'o' is non-muted real text followed by blank cells: must NOT anchor on top of 'o'.
  expect(api.findTypingAnchor(screen)).toBeNull()

  // By contrast, a non-muted fake cursor on the first char of a muted placeholder still anchors.
  screen.clearRow(20)
  screen.put(20, 0, '❯ ')
  screen.put(20, 2, 'A', {isInverse: true, isMuted: false})
  screen.put(20, 3, 'sk anything...', {isMuted: true})
  const anchor = api.findTypingAnchor(screen)
  expect(anchor).not.toBeNull()
  expect(anchor.col).toBe(2)
  expect(anchor.placeholderClearCols).toBe('Ask anything...'.length)
})

test('Enter followed by unrelated spinner tick keeps suspend barrier until prompt changes', () => {
  const h = makeHarness({isRemote: true})
  h.screen.put(5, 0, '❯ ls')
  h.screen.cursorY = 5
  h.screen.cursorX = 4

  h.echo.onInput('a')
  h.echo.onInput('\r')
  expect(h.echo.getOverlayState()?.showCaret).toBe(false)

  // Spinner ticks before Enter is processed: frozen overlay clears, but suspend stays active.
  h.advance(40)
  h.screen.put(2, 0, '✻ Running')
  h.echo.onOutputApplied()
  expect(h.echo.getOverlayState()).toBeNull()

  // Typing immediately before Enter settles must not anchor on the old prompt line.
  h.echo.onInput('n')
  expect(h.echo.getOverlayState()).toBeNull()

  // Once Enter + 'n' land on the new prompt row, prediction resumes cleanly.
  h.advance(60)
  h.screen.put(6, 0, '❯ n')
  h.screen.cursorY = 6
  h.screen.cursorX = 3
  h.echo.onOutputApplied()

  h.echo.onInput('e')
  expect(h.echo.getOverlayState()).toMatchObject({row: 6, col: 3, text: 'e'})
})

test('deleting many words and immediately typing promotes remaining suffix on the very first echoed char', () => {
  const h = makeHarness({isRemote: true})
  h.screen.put(5, 0, '❯ what old words to delete here')
  h.screen.cursorY = 5
  h.screen.cursorX = 31

  // Delete many words with repeated Ctrl-W / Backspace (including extra backspaces past prompt),
  // then immediately start typing a continuous sentence without pausing.
  h.echo.onInput('\x17')
  h.echo.onInput('\x17')
  for (let i = 0; i < 15; i++) h.echo.onInput('\x7f')
  h.advance(30)

  for (const ch of 'that works fast') {
    h.echo.onInput(ch)
    h.advance(30)
  }
  expect(h.echo.getOverlayState()).toBeNull()

  // Intermediate delete drain leaves '❯ what' (which ends with 't', matching 'that'[0]!),
  // but 't' at col 5 was unchanged from before the delete -> must NOT falsely promote yet!
  h.screen.clearRow(5)
  h.screen.put(5, 0, '❯ what')
  h.screen.cursorX = 6
  h.echo.onOutputApplied()
  expect(h.echo.getOverlayState()).toBeNull()

  // Remaining delete finishes leaving '❯ ', then the very first typed char 't' echoes at col 2!
  h.screen.clearRow(5)
  h.screen.put(5, 0, '❯ t')
  h.screen.cursorX = 3
  h.echo.onOutputApplied()

  // Immediately promotes the remaining in-flight suffix ('hat works fast') into live prediction!
  expect(h.echo.getOverlayState()).toMatchObject({row: 5, col: 3, text: 'hat works fast'})

  // Continuing to type without any pause appends immediately to the promoted overlay.
  h.echo.onInput('!')
  expect(h.echo.getOverlayState()).toMatchObject({row: 5, col: 3, text: 'hat works fast!'})
  expect(h.echo.consecutiveMismatches).toBe(0)
})

test('optimistic backspace deletes confirmed chars at 0ms and lets retyping start immediately', () => {
  const h = makeHarness({isRemote: true})
  h.screen.put(5, 0, '$ alpha beta')
  h.screen.cursorY = 5
  h.screen.cursorX = 12

  // 5 backspaces immediately erase " beta" visually (covering stale cursor at col 12).
  for (let i = 0; i < 5; i++) h.echo.onInput('\x7f')
  expect(h.echo.getOverlayState()).toMatchObject({row: 5, col: 7, text: '', clearCols: 6, showCaret: true})

  // Unrelated spinner tick keeps the optimistic delete rock-steady.
  h.advance(20)
  h.screen.put(2, 0, '✻ Working')
  h.echo.onOutputApplied()
  expect(h.echo.getOverlayState()).toMatchObject({row: 5, col: 7, text: '', clearCols: 6, showCaret: true})

  // Remote echoes 2 of 5 deletes: editCol stays stationary at col 7, clearCols shrinks to 4.
  h.advance(50)
  h.screen.put(5, 10, '  ')
  h.screen.cursorX = 10
  h.echo.onOutputApplied()
  expect(h.echo.getOverlayState()).toMatchObject({row: 5, col: 7, text: '', clearCols: 4, showCaret: true})

  // Immediately type 'x', 'y' while 3 deletes are still in flight: 0ms lag!
  h.echo.onInput('x')
  h.echo.onInput('y')
  expect(h.echo.getOverlayState()).toMatchObject({row: 5, col: 7, text: 'xy', clearCols: 4, showCaret: true})

  // Remaining 3 deletes land (cursorX = 7): transitions seamlessly into forward mode at col 7.
  h.advance(50)
  h.screen.put(5, 7, '   ')
  h.screen.cursorX = 7
  h.echo.onOutputApplied()
  expect(h.echo.getOverlayState()).toMatchObject({row: 5, col: 7, text: 'xy', showCaret: true})

  // 'x' echoes (col 8), then 'y' echoes (col 9) -> clears cleanly.
  h.advance(40)
  h.screen.put(5, 7, 'x')
  h.screen.cursorX = 8
  h.echo.onOutputApplied()
  expect(h.echo.getOverlayState()).toMatchObject({row: 5, col: 8, text: 'y'})

  h.advance(40)
  h.screen.put(5, 8, 'y')
  h.screen.cursorX = 9
  h.echo.onOutputApplied()
  expect(h.echo.getOverlayState()).toBeNull()
  expect(h.echo.consecutiveMismatches).toBe(0)
})

test('coalesced delete+retype confirms immediately while anti-aliasing blocks identical prefixes', () => {
  // Part A: coalesced delete + different replacement ("world" -> "reflex")
  const h = makeHarness({isRemote: true})
  h.screen.put(5, 0, '❯ hello world')
  h.screen.cursorY = 5
  h.screen.cursorX = 13

  for (let i = 0; i < 5; i++) h.echo.onInput('\x7f')
  for (const ch of 'reflex') h.echo.onInput(ch)
  expect(h.echo.getOverlayState()).toMatchObject({row: 5, col: 8, text: 'reflex', clearCols: 7, showCaret: true})

  // Single coalesced remote frame: all 5 deletes + 're' landed together!
  h.advance(120)
  h.screen.put(5, 8, 're   ')
  h.screen.cursorX = 10
  h.echo.onOutputApplied()
  expect(h.echo.getOverlayState()).toMatchObject({row: 5, col: 10, text: 'flex', showCaret: true})

  // Remaining 'flex' lands -> clears cleanly.
  h.advance(60)
  h.screen.put(5, 10, 'flex')
  h.screen.cursorX = 14
  h.echo.onOutputApplied()
  expect(h.echo.getOverlayState()).toBeNull()

  // Part B: anti-aliasing ("world" -> 5× BS + "wo"). Frame showing "hello wo" could be just 3 deletes!
  const a = makeHarness({isRemote: true})
  a.screen.put(5, 0, '❯ hello world')
  a.screen.cursorY = 5
  a.screen.cursorX = 13

  for (let i = 0; i < 5; i++) a.echo.onInput('\x7f')
  a.echo.onInput('w')
  a.echo.onInput('o')
  expect(a.echo.getOverlayState()).toMatchObject({row: 5, col: 8, text: 'wo', clearCols: 6})

  // Frame 1: only 3 deletes landed -> screen shows "❯ hello wo" (identical to retyped prefix!)
  a.advance(80)
  a.screen.put(5, 10, '   ')
  a.screen.cursorX = 10
  a.echo.onOutputApplied()
  // Must keep overlay steady at col 8 ("wo"), NOT prematurely clear deletedCells!
  expect(a.echo.getOverlayState()).toMatchObject({row: 5, col: 8, text: 'wo', clearCols: 3})

  // If this really was coalesced and user stops typing, watchdog sees screen already matches -> clears WITHOUT cooldown!
  a.advance(2500)
  expect(a.echo.getOverlayState()).toBeNull()
  // Verify no cooldown: next keystroke predicts immediately!
  a.echo.onInput('!')
  expect(a.echo.getOverlayState()).toMatchObject({row: 5, col: 10, text: '!'})
})

test('prompt wall protects prompt prefix, cross-pending backspace absorbs popped echoes, and mid-line stays safe', () => {
  // Part A: hammering Backspace past prompt start stops cleanly at minDeleteCol and allows 0ms retyping
  const h = makeHarness({isRemote: true})
  h.screen.put(5, 0, '❯ hi')
  h.screen.cursorY = 5
  h.screen.cursorX = 4

  for (let i = 0; i < 15; i++) h.echo.onInput('\x7f')
  expect(h.echo.getOverlayState()).toMatchObject({row: 5, col: 2, text: '', clearCols: 3, showCaret: true})

  h.echo.onInput('o')
  h.echo.onInput('k')
  expect(h.echo.getOverlayState()).toMatchObject({row: 5, col: 2, text: 'ok', clearCols: 3, showCaret: true})

  // Part B: backspacing across pending ("wor") into confirmed ("hello ") hides late popped echoes
  const b = makeHarness({isRemote: true})
  b.screen.put(5, 0, '$ hello ')
  b.screen.cursorY = 5
  b.screen.cursorX = 8

  for (const ch of 'wor') b.echo.onInput(ch)
  for (let i = 0; i < 5; i++) b.echo.onInput('\x7f') // pops 'r','o','w' + deletes ' ','o'
  expect(b.echo.getOverlayState()).toMatchObject({row: 5, col: 6, text: '', showCaret: true})
  // clearCols covers the popped cols (up to col 10 + 1 cursor = col 11 -> width >= 6)
  expect(b.echo.getOverlayState().clearCols).toBeGreaterThanOrEqual(6)

  // Late 'w','o','r' echo arrives before the 5 backspaces -> must NOT mismatch!
  b.advance(80)
  b.screen.put(5, 8, 'wor')
  b.screen.cursorX = 11
  b.echo.onOutputApplied()
  expect(b.echo.getOverlayState()).toMatchObject({row: 5, col: 6, text: ''})
  expect(b.echo.consecutiveMismatches).toBe(0)

  // All 5 backspaces land (cursor back to col 6) -> clears cleanly!
  b.advance(80)
  b.screen.put(5, 6, '     ')
  b.screen.cursorX = 6
  b.echo.onOutputApplied()
  expect(b.echo.getOverlayState()).toBeNull()

  // Part C: mid-line cursor before real right-hand text does NOT optimistically delete
  const m = makeHarness({isRemote: true})
  m.screen.put(5, 0, '$ hello   world')
  m.screen.cursorY = 5
  m.screen.cursorX = 7
  m.echo.onInput('\x7f')
  expect(m.echo.getOverlayState()).toBeNull()
})

test('editor keeps the last local paint through delayed typing and erases, including empty', () => {
  for (const [input, frames] of [
    ['hello\x7f\x7fp', ['h', 'hel', 'hello', 'hell', 'hel', 'help']],
    ['hello\x7f\x7f', ['h', 'hel', 'hello', 'hell', 'hel']],
    ['a\x7f', ['', 'a', '']],
    ['a\x7fa', ['a', '', 'a']],
  ] as const) {
    const {echo, screen, renders, advance} = makeHarness()
    screen.isAlternate = screen.cursorHidden = true
    screen.put(15, 0, '─'.repeat(60))
    screen.put(17, 0, '─'.repeat(60))
    function paint(text: string) {
      screen.clearRow(16)
      screen.put(16, 0, '❯ ' + text)
      screen.put(16, 2 + text.length, ' ', {isInverse: true})
    }
    paint('')
    for (const ch of input) echo.onInput(ch)
    const count = renders.length
    expect(renders.at(-1)).toMatchObject({col: 2, text: frames.at(-1), showCaret: true})
    advance(650)
    for (const frame of frames.slice(0, -1)) {
      paint(frame)
      echo.onOutputApplied()
      expect(renders.length).toBe(count)
    }
    paint(frames.at(-1)!)
    echo.onOutputApplied()
    expect(renders.at(-1)).toBeNull()
    expect(echo.needsReconcile()).toBe(false)
  }
})

test('split cursor and cell writes never uncover a stale editor frame', () => {
  const {echo, screen, renders, advance} = makeHarness()
  screen.put(5, 0, '❯ ab')
  screen.cursorY = 5
  screen.cursorX = 4
  echo.onInput('\x7f')
  echo.onInput('\x7f')
  const count = renders.length
  advance(100)
  screen.cursorX = 3
  echo.onOutputApplied()
  screen.put(5, 2, '  ')
  echo.onOutputApplied()
  expect(renders.length).toBe(count)
  screen.cursorX = 2
  echo.onOutputApplied()
  expect(renders.at(-1)).toBeNull()

  echo.onInput('x')
  screen.put(5, 2, 'x')
  echo.onOutputApplied()
  expect(renders.at(-1)?.text).toBe('x')
  screen.cursorX = 3
  echo.onOutputApplied()
  expect(renders.at(-1)).toBeNull()

  echo.onInput('y')
  echo.onInput('\x7f')
  advance(2500)
  expect(echo.needsReconcile()).toBe(false)
  echo.onInput('z')
  expect(renders.at(-1)?.text).toBe('z')
})

test('a tall alternate screen follows a middle editor and its caret across a newline', () => {
  for (const hidden of [false, true]) {
    const {screen, echo, advance} = makeHarness()
    screen.isAlternate = true
    screen.cursorHidden = hidden
    const place = (row: number, col: number) => {
      if (hidden) screen.put(row, col, ' ', {isInverse: true})
      else { screen.cursorY = row; screen.cursorX = col }
    }
    screen.put(5, 0, '› draft')
    place(5, 7)
    echo.onInput('!')
    expect(echo.getOverlayState()).toMatchObject({row: 5, col: 7, text: '!'})
    echo.onInput('\n')
    echo.onInput('a')
    advance(510)
    echo.onInput('b')
    screen.put(5, 7, '!')
    screen.put(6, 2, 'a')
    place(6, 3)
    echo.onOutputApplied()
    expect(echo.getOverlayState()).toMatchObject({row: 6, col: 3, text: 'b'})
    echo.onInput('c')
    expect(echo.getOverlayState()?.text).toBe('bc')
  }
})

test('a coalesced soft wrap drains the previous row and keeps the unseen suffix in order', () => {
  const {screen, echo, advance} = makeHarness()
  const line = '› ' + 'a'.repeat(74)
  screen.put(6, 0, line)
  screen.cursorY = 6
  screen.cursorX = line.length
  for (const c of 'bcdefg') echo.onInput(c)
  advance(140)
  screen.put(6, 76, 'bc')
  screen.put(7, 2, 'de')
  screen.cursorY = 7
  screen.cursorX = 4
  echo.onOutputApplied()
  expect(echo.getOverlayState()).toMatchObject({row: 7, col: 4, text: 'fg'})
  echo.onInput('h')
  expect(echo.getOverlayState()?.text).toBe('fgh')
  screen.put(7, 4, 'fgh')
  screen.cursorX = 7
  echo.onOutputApplied()
  expect(echo.getOverlayState()).toBeNull()
})

test('a middle fake caret needs an unambiguous prompt, never a menu or secret', () => {
  for (const prompt of ['notes', '› Password: ', '› 1. choose', '› API key: ']) {
    const {screen, echo} = makeHarness()
    screen.cursorHidden = screen.isAlternate = true
    screen.put(4, 0, prompt)
    screen.put(4, prompt.length, ' ', {isInverse:true})
    echo.onInput('x')
    expect(echo.getOverlayState()).toBeNull()
  }
})

test('a paused burst promotes overflow as the first acknowledged cells arrive', () => {
  const {echo, screen, advance} = makeHarness()
  screen.put(5, 0, '› ')
  screen.cursorY = 5
  screen.cursorX = 2
  const text = 'a'.repeat(64) + 'bcd'
  for (const c of text) echo.onInput(c)
  advance(510)
  screen.put(5, 2, text.slice(0, 10))
  screen.cursorX = 12
  echo.onOutputApplied()
  echo.onInput('e')
  expect(echo.getOverlayState()?.text).toBe(text.slice(10) + 'e')
})
