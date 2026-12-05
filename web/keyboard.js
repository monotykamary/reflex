// Reflex Code Keys — Unexpected-Keyboard-style programmer On-Screen Keyboard
// for mobile terminals, aligned with LocalTerm's 5-row QWERTY + number layout.
//
// Features:
//   - 5-row layout matching LocalTerm: number row + QWERTY + bottom modifiers/space/return
//   - Single-glyph Unicode & SVG corner/edge symbols (zero word overlaps like Home/End/PgUp/PgDn)
//   - Dynamic tap zones: SDF rect hit-testing + shell/code/English next-char expansion + clamped thumb-offset adaptation
//   - Angle-gated 8-direction corner/edge slides with WYSIWYG drag-to-correct onto neighboring keys
//   - Spacebar 4-edge arrow navigation (← ↑ → ↓), remapped by fn to ↖ Home / ⇞ PgUp / ↘ End / ⇟ PgDn
//   - Readline-safe editing chords (⌥/⌃+←/→ word nav, ⌘+arrows line boundaries, ⌘+⌫ kill line, fn+⌫ forward delete)
//   - Multi-touch chords, one-shot, locked modifiers, and shift long-press Caps Lock
//   - Key repeat on hold (350ms delay / 60ms interval) and floating magnified callout previews
//   - Corner actions on bottom row: Ctrl↙ attach image, Alt↙ settings, Return↘ dismiss

(() => {
  const ESC = '\x1b'
  const TAB = '\t'
  const BACKSPACE = '\x7f'
  const CR = '\r'

  const ALL_DIRECTIONS = [
    'north',
    'northEast',
    'east',
    'southEast',
    'south',
    'southWest',
    'west',
    'northWest',
  ]

  const DIR_CLASS = {
    north: 'n',
    northEast: 'ne',
    east: 'e',
    southEast: 'se',
    south: 's',
    southWest: 'sw',
    west: 'w',
    northWest: 'nw',
  }

  // Screen-space angles clockwise from +x (east), matching LocalTerm.
  const DIRECTION_ANGLES = {
    east: 0,
    southEast: Math.PI / 4,
    south: Math.PI / 2,
    southWest: (3 * Math.PI) / 4,
    west: Math.PI,
    northWest: -(3 * Math.PI) / 4,
    north: -Math.PI / 2,
    northEast: -Math.PI / 4,
  }

  const SLIDE_THRESHOLD_PX = 18
  const SLIDE_TOLERANCE_RAD = Math.PI / 6
  const REPEAT_INITIAL_DELAY_MS = 350
  const REPEAT_INTERVAL_MS = 60
  const SHIFT_LONG_PRESS_MS = 400

  // Dynamic tap-zone geometry & adaptation limits.
  // Bounds ensure every key preserves its central ~74% core while predicted neighbors
  // smoothly expand across inter-key gaps and up to ~4.5px into unlikely neighbor rims.
  const DYNAMIC_MAX_BONUS_PX = 14
  const DYNAMIC_BONUS_RATIO = 0.38
  const DYNAMIC_SPACE_BONUS_FACTOR = 0.72
  const DYNAMIC_PROB_FLOOR = 0.015
  const DYNAMIC_PROB_EXPONENT = 0.55
  const TOUCH_OFFSET_ALPHA = 0.08
  const TOUCH_OFFSET_CORRECT_ALPHA = 0.12
  const TOUCH_OFFSET_MAX_X = 3.5
  const TOUCH_OFFSET_MAX_Y = 4.5
  const HISTORY_MAX_LEN = 48
  const SESSION_VOCAB_MAX = 96

  // Curated rank-ordered vocabulary blending shell commands, coding keywords,
  // and high-frequency English prompt words used with terminal agents.
  const COMMON_WORDS = (
    'the and for that this with from have not but you can all are was were will would should could ' +
    'git bun npm npx pnpm yarn node python pytest cargo swift make docker kubectl ssh scp curl grep find ' +
    'status commit push pull diff checkout branch stash log merge rebase add remove test build run dev ' +
    'start stop restart check lint fix clean install update upgrade deploy help version clear exit quit ' +
    'const let var function return async await import export class interface type struct enum impl def pub ' +
    'true false null undefined void string number boolean array object map set promise error result value ' +
    'if else elif switch case break continue while try catch throw finally new self super main init ' +
    'src lib bin dist docs web app daemon scripts tests config json yaml toml html css tsx jsx readme ' +
    'just make sure please change use using into also when where what why how which there their they them ' +
    'then than only some more most like need want work working file files code line lines bug issue plan ' +
    'first next now here back still after before without instead between default button screen keyboard ' +
    'session terminal mobile phone mac desktop window panel menu icon bar top bottom left right hide show ' +
    'open close save load read write send get list create delete move copy rename review verify pass fail ' +
    'failed passing broken works does dont cant wont its see look keep same both each other over under ' +
    'above below yes okay thanks good great looks seems think maybe actually really already always never ' +
    'every about around through because since until though however again once too very much many few old ' +
    'full real wrong fast slow small large long short high low state props data text name path port host ' +
    'url key keys token auth user server client local remote cache proxy build watch focus click tap zone ' +
    'zones dynamic layout style styles theme font size width height scale offset rect view panel sheet ' +
    'claude codex agy reflex herdr voxl localterm instabox supercomputer tmux vim nvim nano echo cat head ' +
    'tail less mkdir chmod chown kill env pwd sed awk'
  ).split(' ')

  const SUBCOMMANDS = {
    git: ['status', 'commit', 'push', 'pull', 'diff', 'checkout', 'branch', 'add', 'log', 'stash', 'merge', 'rebase', 'fetch', 'show', 'reset', 'switch', 'restore', 'tag', 'clone', 'init', 'cherry-pick'],
    bun: ['test', 'run', 'install', 'build', 'dev', 'add', 'remove', 'check', 'x', 'upgrade', 'init', 'link'],
    npm: ['run', 'test', 'install', 'ci', 'build', 'start', 'exec', 'publish', 'update', 'audit', 'init'],
    pnpm: ['run', 'test', 'install', 'build', 'dev', 'add', 'remove', 'exec', 'dlx'],
    yarn: ['run', 'test', 'install', 'build', 'dev', 'add', 'remove', 'dlx'],
    docker: ['ps', 'logs', 'exec', 'build', 'run', 'compose', 'up', 'down', 'stop', 'rm', 'images', 'pull'],
    kubectl: ['get', 'describe', 'logs', 'exec', 'apply', 'delete', 'rollout', 'port-forward', 'ctx', 'ns'],
    cargo: ['test', 'build', 'run', 'check', 'clippy', 'fmt', 'add', 'clean', 'bench'],
    swift: ['build', 'test', 'run', 'package'],
    tmux: ['ls', 'attach', 'new', 'kill-session', 'list-sessions', 'detach'],
    herdr: ['agent', 'list', 'attach', 'send', 'status', 'stop'],
    reflex: ['status', 'start', 'stop', 'restart', 'logs', 'pair'],
    instabox: ['create', 'ssh', 'exec', 'ls', 'rm', 'pause', 'resume', 'snapshot', 'fork'],
    supercomputer: ['run', 'batch', 'status', 'reap', 'image'],
  }

  const CLI_FLAGS = [
    'help', 'version', 'all', 'fix', 'force', 'check', 'watch', 'verbose', 'quiet', 'json',
    'stat', 'oneline', 'cached', 'staged', 'no-edit', 'frozen-lockfile', 'dry-run', 'out',
    'port', 'host', 'filter', 'env', 'size', 'name', 'file', 'dir', 'path', 'branch', 'delete',
    'list', 'status', 'diff', 'log', 'init', 'open', 'close', 'reset', 'clean', 'amend', 'hard',
    'soft', 'mixed', 'rebase', 'squash', 'message', 'body-file', 'no-verify', 'jobs', 'keep',
  ]

  const SINGLE_DASH_FLAGS = 'afrlvnmpsiocdehqxutgkwb'

  const SLASH_CMDS = [
    'plan', 'compact', 'goal', 'help', 'clear', 'model', 'status', 'diff', 'review', 'exit',
    'quit', 'init', 'mcp', 'cost', 'resume', 'schedule', 'learn', 'boost', 'swarm', 'grill-me',
    'browser', 'teamwork', 'src', 'web', 'app', 'daemon', 'tests', 'docs', 'scripts', 'lib',
    'bin', 'usr', 'tmp', 'etc', 'var', 'home', 'users',
  ]

  const DOT_TOKENS = [
    'ts', 'js', 'tsx', 'jsx', 'py', 'rs', 'go', 'md', 'json', 'yaml', 'yml', 'toml', 'css',
    'html', 'sh', 'swift', 'txt', 'log', 'env', 'lock', 'map', 'length', 'push', 'pop',
    'filter', 'foreach', 'trim', 'split', 'join', 'slice', 'includes', 'replace', 'match',
    'test', 'then', 'catch', 'error', 'warn', 'get', 'set', 'has', 'add', 'clear', 'keys',
    'values', 'entries', 'tostring',
  ]

  const WORD_START_ORDER = 'tascipfwbdrmheonlguvkjyqxz'

  // Descending-probability next-letter rankings per preceding letter (English + code).
  const BIGRAMS = {
    a: 'ntsrldcimpvbgkuyf',
    b: 'eoulariysj',
    c: 'oheairtlukys',
    d: 'eioarsuyglvn',
    e: 'rsndtlcmvaipxbfgw',
    f: 'orieautlfys',
    g: 'ehiorautlnsy',
    h: 'eaioyurtlsn',
    i: 'ntscolrdmevgfpab',
    j: 'uoeai',
    k: 'eiynsaolru',
    l: 'eioalydstufkmp',
    m: 'eaoipbuysm',
    n: 'tdgesoicaklynfv',
    o: 'nruwtmlfspcdvkgb',
    p: 'eorailhtsupy',
    q: 'u',
    r: 'eioastdnclmgkupy',
    s: 'tehiouapclmnswky',
    t: 'heioarsuytwlnc',
    u: 'rnsltcpmdgbia',
    v: 'eiaouy',
    w: 'haieornysl',
    x: 'ptcieaouy',
    y: 'soetaiplncmr',
    z: 'eiaoyul',
  }

  // High-signal 2-char prefixes -> top next characters (English + dev/shell corpus).
  const TRIGRAMS = {
    th: 'eiaory',
    he: 'rnlasy',
    in: 'gtdecskl',
    er: 'esainvt',
    an: 'dytcsg',
    re: 'astdnmlcp',
    on: 'estlgdc',
    at: 'eiotshc',
    en: 'tdscvga',
    nd: 'seiato',
    ti: 'oncmve',
    es: 'tsicpao',
    or: 'tedgikmns',
    te: 'srxmdnl',
    of: 'ftea',
    ed: 'ias',
    is: 'tsheac',
    it: 'sheyca',
    al: 'lsotiye',
    ar: 'egratys',
    st: 'areiuy',
    to: 'opkmlrnw',
    nt: 'seiorah',
    ng: 'seilto',
    se: 'trsnlec',
    ha: 'vtrnsdl',
    as: 'stkeiy',
    ou: 'trnlspg',
    io: 'nsu',
    le: 'tnsfacdr',
    ve: 'rnsdl',
    co: 'mndrulps',
    me: 'ntsrda',
    de: 'fvlsbpct',
    hi: 'snclt',
    ri: 'ngstpdv',
    ro: 'mpnguwct',
    ic: 'keahst',
    ne: 'wxetrds',
    ea: 'rdstlnc',
    ra: 'ntmlcsg',
    ce: 'sdnpt',
    ch: 'eaioru',
    sh: 'oiaeu',
    wh: 'aeioy',
    pr: 'oeia',
    tr: 'yuaei',
    pl: 'eayou',
    cl: 'aeio',
    br: 'aeo',
    cr: 'eaoiu',
    dr: 'aioeu',
    fr: 'oea',
    gr: 'eaoiu',
    sc: 'raehio',
    sp: 'aeilo',
    sw: 'iaeo',
    qu: 'eiao',
    ex: 'pitaec',
    im: 'pagoe',
    un: 'ditsc',
    di: 'fsrnvtc',
    ma: 'kinptx',
    pa: 'tsrgcn',
    ca: 'ntrlps',
    la: 'ystndr',
    fi: 'xlnrt',
    bu: 'nitgf',
    ke: 'yenr',
    mo: 'dvrbns',
    sy: 'nsm',
    py: 't',
    js: 'ox',
    ts: 'x',
    gh: 't',
    ck: 'seio',
    ll: 'soeiya',
    ss: 'iehoa',
    tt: 'eoia',
    dd: 'reia',
    rr: 'oeai',
    pp: 'leai',
    gi: 'tvn',
    np: 'mx',
    do: 'cwnes',
    fu: 'nrl',
    au: 'tsh',
  }

  const clampNum = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v)

  // Signed distance from point (px, py) to axis-aligned rect:
  //   negative inside (depth from nearest edge), 0 on edge, positive Euclidean distance outside.
  function rectSignedDistance(px, py, rect) {
    const right = rect.left + rect.width
    const bottom = rect.top + rect.height
    const ox = px < rect.left ? rect.left - px : px > right ? px - right : 0
    const oy = py < rect.top ? rect.top - py : py > bottom ? py - bottom : 0
    if (ox > 0 || oy > 0) return Math.hypot(ox, oy)
    return -Math.min(px - rect.left, right - px, py - rect.top, bottom - py)
  }

  function addScore(scores, ch, weight) {
    if (!ch || weight <= 0) return
    scores[ch] = (scores[ch] || 0) + weight
  }

  function addRankedChars(scores, chars, baseWeight, decay = 1.25) {
    for (let i = 0; i < chars.length; i++) {
      addScore(scores, chars[i], baseWeight / Math.pow(i + 1, decay))
    }
  }

  function scoreWordList(scores, words, prefix, baseWeight, allowSpace = true) {
    const pLen = prefix.length
    for (let i = 0; i < words.length; i++) {
      const w = words[i]
      if (pLen > 0 && !w.startsWith(prefix)) continue
      const rankWeight = baseWeight / (1 + 0.012 * i)
      if (w.length > pLen) {
        const next = w[pLen]
        if ((next >= 'a' && next <= 'z') || (next >= '0' && next <= '9')) {
          addScore(scores, next, rankWeight)
        }
      } else if (allowSpace && pLen >= 2) {
        addScore(scores, ' ', rankWeight * 0.9)
      }
    }
  }

  function createTapZoneModel() {
    let history = ''
    const sessionVocab = new Map() // token (lowercase) -> {count, seq}
    let vocabSeq = 0

    const learnToken = (raw) => {
      if (!raw || raw.length < 2 || raw.length > 32) return
      const lower = raw.toLowerCase()
      if (!/^[a-z0-9]+$/.test(lower)) return
      const prev = sessionVocab.get(lower)
      if (prev) {
        prev.count = Math.min(20, prev.count + 1)
        prev.seq = ++vocabSeq
      } else {
        if (sessionVocab.size >= SESSION_VOCAB_MAX) {
          let oldestKey = null
          let oldestSeq = Number.POSITIVE_INFINITY
          for (const [k, v] of sessionVocab) {
            if (v.seq < oldestSeq) {
              oldestSeq = v.seq
              oldestKey = k
            }
          }
          if (oldestKey !== null) sessionVocab.delete(oldestKey)
        }
        sessionVocab.set(lower, {count: 1, seq: ++vocabSeq})
      }
    }

    const extractTrailingToken = (str) => {
      let i = str.length - 1
      while (i >= 0 && /[a-zA-Z0-9]/.test(str[i])) i--
      return str.slice(i + 1)
    }

    const commitTrailingToken = () => {
      const tok = extractTrailingToken(history)
      if (tok.length >= 2) learnToken(tok)
    }

    const recordOutput = (seq, mods = {}) => {
      if (!seq) return
      if (isOn(mods.control) || isOn(mods.alternate) || isOn(mods.command) || isOn(mods.function)) {
        history = ''
        return
      }
      if (seq === CR || seq === '\n' || seq === TAB) {
        commitTrailingToken()
        history = ''
        return
      }
      if (seq.length === 1) {
        const code = seq.charCodeAt(0)
        if (code >= 0x20 && code <= 0x7e) {
          if (!/[a-zA-Z0-9]/.test(seq)) commitTrailingToken()
          history += seq
          if (history.length > HISTORY_MAX_LEN) {
            history = history.slice(history.length - HISTORY_MAX_LEN)
          }
          return
        }
      }
      // Escape sequences (arrows, Home/End, Alt+keys, etc.) move cursor externally.
      history = ''
    }

    const recordBackspace = (mods = {}) => {
      if (isOn(mods.function)) return
      if (isOn(mods.command)) {
        history = ''
        return
      }
      if (isOn(mods.alternate)) {
        history = history.replace(/\S+\s*$/, '')
        return
      }
      if (history.length > 0) {
        history = history.slice(0, -1)
      }
    }

    const reset = () => {
      history = ''
      sessionVocab.clear()
      vocabSeq = 0
    }

    const predict = (maxBonus = DYNAMIC_MAX_BONUS_PX, pendingSuffix = '') => {
      const bonuses = new Map()
      if (maxBonus <= 0) return bonuses

      const ctx = pendingSuffix ? (history + pendingSuffix).slice(-HISTORY_MAX_LEN) : history
      const scores = Object.create(null)
      const len = ctx.length

      if (len === 0) {
        addRankedChars(scores, WORD_START_ORDER, 1.0, 0.9)
      } else {
        // Parse trailing alphanumeric token and its immediate preceding delimiter.
        let tokStart = len
        while (tokStart > 0 && /[a-zA-Z0-9]/.test(ctx[tokStart - 1])) tokStart--
        const rawTok = ctx.slice(tokStart)
        const tok = rawTok.toLowerCase()
        const delim = tokStart > 0 ? ctx[tokStart - 1] : ''
        const prevDelim = tokStart > 1 ? ctx[tokStart - 2] : ''

        // Find the previous alphanumeric word before whitespace (e.g. `git ` -> `git`).
        let prevWord = ''
        if (delim === ' ') {
          let wEnd = tokStart - 1
          while (wEnd > 0 && ctx[wEnd - 1] === ' ') wEnd--
          let wStart = wEnd
          while (wStart > 0 && /[a-zA-Z0-9_-]/.test(ctx[wStart - 1])) wStart--
          prevWord = ctx.slice(wStart, wEnd).toLowerCase()
        }

        const isDoubleDash = delim === '-' && prevDelim === '-'
        const isSingleDash = delim === '-' && prevDelim !== '-' && (tokStart === 1 || prevDelim === ' ')

        if (isDoubleDash) {
          scoreWordList(scores, CLI_FLAGS, tok, 3.2, true)
          if (tok.length > 0) scoreWordList(scores, COMMON_WORDS, tok, 1.4, true)
        } else if (isSingleDash && tok.length === 0) {
          addRankedChars(scores, SINGLE_DASH_FLAGS, 2.2, 0.85)
        } else if (delim === '/') {
          scoreWordList(scores, SLASH_CMDS, tok, 2.8, false)
          if (tok.length > 0) scoreWordList(scores, COMMON_WORDS, tok, 1.4, false)
        } else if (delim === '.' && !(tokStart >= 2 && /[0-9]/.test(prevDelim))) {
          scoreWordList(scores, DOT_TOKENS, tok, 2.8, true)
        } else if (prevWord && SUBCOMMANDS[prevWord]) {
          scoreWordList(scores, SUBCOMMANDS[prevWord], tok, 3.8, true)
          if (tok.length > 0) scoreWordList(scores, COMMON_WORDS, tok, 1.5, true)
        } else if (tok.length > 0) {
          scoreWordList(scores, COMMON_WORDS, tok, 3.0, true)
        } else if (delim === ' ') {
          addRankedChars(scores, WORD_START_ORDER, 1.0, 0.9)
        } else if ('),;:}!?'.includes(delim)) {
          addScore(scores, ' ', 2.4)
          addRankedChars(scores, WORD_START_ORDER, 0.6, 1.0)
        } else {
          addRankedChars(scores, WORD_START_ORDER, 0.9, 0.95)
        }

        // Session vocabulary: strongly predicts project/identifier names typed in this session.
        if (tok.length > 0 && sessionVocab.size > 0) {
          for (const [word, meta] of sessionVocab) {
            if (!word.startsWith(tok)) continue
            const recencyBoost = 2.6 + Math.min(2.0, meta.count * 0.4)
            if (word.length > tok.length) {
              const next = word[tok.length]
              if ((next >= 'a' && next <= 'z') || (next >= '0' && next <= '9')) {
                addScore(scores, next, recencyBoost)
              }
            } else if (tok.length >= 2) {
              addScore(scores, ' ', recencyBoost * 0.8)
            }
          }
        }

        // CamelCase sub-word matching (e.g. `openSe` -> also match `se` in COMMON_WORDS).
        if (rawTok.length >= 2) {
          let lastUpper = -1
          for (let i = rawTok.length - 1; i > 0; i--) {
            const c = rawTok[i]
            if (c >= 'A' && c <= 'Z') {
              lastUpper = i
              break
            }
          }
          if (lastUpper > 0) {
            const sub = rawTok.slice(lastUpper).toLowerCase()
            if (sub.length >= 1) scoreWordList(scores, COMMON_WORDS, sub, 2.0, false)
          }
        }

        // Trigram & bigram fallback/smoothing for any arbitrary word or identifier.
        if (tok.length >= 2) {
          const pair = tok.slice(-2)
          if (TRIGRAMS[pair]) addRankedChars(scores, TRIGRAMS[pair], 2.0, 1.15)
        }
        if (tok.length >= 1) {
          const last = tok[tok.length - 1]
          if (BIGRAMS[last]) {
            const biWeight = last === 'q' ? 4.0 : 1.15
            addRankedChars(scores, BIGRAMS[last], biWeight, 1.25)
          }
          if (last >= '0' && last <= '9') {
            for (let d = 0; d <= 9; d++) addScore(scores, String(d), 0.75)
            addScore(scores, ' ', 0.4)
          } else if (tok.length >= 4) {
            // Mild word-end space likelihood for longer tokens not in COMMON_WORDS.
            addScore(scores, ' ', 0.35)
          }
        } else if ((delim === ':' || delim === '.') && tokStart >= 2 && /[0-9]/.test(prevDelim)) {
          // Port numbers / IPs / semver (e.g. `:8080`, `127.0`).
          for (let d = 0; d <= 9; d++) addScore(scores, String(d), 1.0)
        }
      }

      let total = 0
      for (const ch in scores) total += scores[ch]
      if (total <= 0) return bonuses

      for (const ch in scores) {
        const prob = scores[ch] / total
        if (prob < DYNAMIC_PROB_FLOOR) continue
        let bonus = maxBonus * Math.pow(prob, DYNAMIC_PROB_EXPONENT)
        if (ch === ' ') bonus = Math.min(bonus, maxBonus * DYNAMIC_SPACE_BONUS_FACTOR)
        bonuses.set(ch, bonus)
      }
      return bonuses
    }

    return {
      recordOutput,
      recordBackspace,
      reset,
      predict,
      getHistory: () => history,
    }
  }

  // Unified key hit-tester using rectangle SDF (fixing wide-key edge bias)
  // plus optional dynamic next-key expansion and finger-offset adjustment.
  function resolveKeyHit(clientX, clientY, entries, opts = {}) {
    const useDynamic = opts.useDynamic === true
    const bonuses = useDynamic ? opts.bonuses : null
    const offset = useDynamic && opts.offset ? opts.offset : null
    const px = offset ? clientX - offset.x : clientX
    const py = offset ? clientY - offset.y : clientY

    let best = null
    let bestScore = Number.POSITIVE_INFINITY
    let bestTie = Number.POSITIVE_INFINITY

    for (const entry of entries) {
      const {left, top, width, height} = entry.rect
      const sdf = rectSignedDistance(px, py, entry.rect)

      // Never allow dynamic char bonuses to steal a tap that landed directly inside
      // a special/action/modifier key (shift, backspace, ctrl, alt, enter).
      if (entry.cell.type === 'special' && sdf <= 0) {
        return entry
      }

      let bonus = 0
      if (bonuses && entry.cell.type === 'char') {
        const out = entry.cell.center?.output
        const keyChar = typeof out === 'string' && out.length === 1 ? out.toLowerCase() : ''
        if (keyChar) {
          bonus = (bonuses instanceof Map ? bonuses.get(keyChar) : bonuses[keyChar]) || 0
        }
      }

      const score = sdf - bonus
      const r = Math.min(width, height) / 2
      const coreX = clampNum(px, left + r, left + width - r)
      const coreY = clampNum(py, top + r, top + height - r)
      const tie = (px - coreX) ** 2 + (py - coreY) ** 2

      if (score < bestScore - 1e-6 || (Math.abs(score - bestScore) <= 1e-6 && tie < bestTie)) {
        bestScore = score
        bestTie = tie
        best = entry
      }
    }

    return best
  }

  // Crisp Lucide-style inline SVGs (never fall back to platform emoji fonts).
  const ICONS = {
    delete:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 5a2 2 0 0 0-1.344.519l-6.328 5.74a1 1 0 0 0 0 1.481l6.328 5.741A2 2 0 0 0 10 19h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2z"/><path d="m12 9 6 6"/><path d="m18 9-6 6"/></svg>',
    forwardDelete:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 5a2 2 0 0 1 1.344.519l6.328 5.74a1 1 0 0 1 0 1.481l-6.328 5.741A2 2 0 0 1 14 19H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/><path d="m6 9 6 6"/><path d="m12 9-6 6"/></svg>',
    enter:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 10 4 15 9 20"/><path d="M20 4v7a4 4 0 0 1-4 4H4"/></svg>',
    control:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg>',
    space:
      '<svg viewBox="0 0 24 10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 3v2.5c0 .8-.7 1.5-1.5 1.5h-15C3.7 7 3 6.3 3 5.5V3"/></svg>',
    image:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>',
    settings:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>',
    dismiss:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
  }

  function buildAlternates(entries) {
    if (!entries) return undefined
    const out = {}
    for (const dir of ALL_DIRECTIONS) {
      const entry = entries[dir]
      if (entry == null) continue
      out[dir] = typeof entry === 'string' ? {label: entry, output: entry} : entry
    }
    return out
  }

  function charKey(label, alternates, grow) {
    return {
      type: 'char',
      center: {label, output: label},
      alternates: buildAlternates(alternates),
      grow: grow ?? 1,
    }
  }

  function specialKey(action, label, grow, opts = {}) {
    return {
      type: 'special',
      action,
      label,
      symbol: opts.symbol,
      icon: opts.icon,
      alternates: buildAlternates(opts.alternates),
      grow: grow ?? 1,
    }
  }

  const SPACE_KEY = {
    type: 'char',
    icon: 'space',
    center: {label: 'space', output: ' '},
    alternates: buildAlternates({
      west: {label: '←', fnLabel: '↖', fnName: 'home', output: ESC + '[D'},
      north: {label: '↑', fnLabel: '⇞', fnName: 'pgup', output: ESC + '[A'},
      east: {label: '→', fnLabel: '↘', fnName: 'end', output: ESC + '[C'},
      south: {label: '↓', fnLabel: '⇟', fnName: 'pgdn', output: ESC + '[B'},
    }),
    grow: 4,
  }

  // 5-row QWERTY + number row matching LocalTerm's qwertyLayout:
  //   Row 0: 1..0 with ` ~ on 1; !..* on 1..8; _ ( - on 9; + ) = on 0
  //   Row 1: q..p with ⎋ esc on q NW; { } [ ] on o; | \ on p
  //   Row 2: a..l with ⇥ tab on a NW; : ; on k; " ' on l
  //   Row 3: ⇧ shift(1.5), z..m with < , on n and > ? . / on m, ⌫ delete(1.5)
  //   Row 4: ⌃ ctrl(1) [NE fn, SW image], ⌥ alt(1) [NE ⌘, SW settings],
  //          space(4) [← ↑ → ↓; under fn: ↖ ⇞ ↘ ⇟], ⏎ return(2) [SE hide]
  const LAYOUT = {
    rows: [
      {
        cells: [
          charKey('1', {northEast: '!', northWest: '`', southWest: '~'}),
          charKey('2', {northEast: '@'}),
          charKey('3', {northEast: '#'}),
          charKey('4', {northEast: '$'}),
          charKey('5', {northEast: '%'}),
          charKey('6', {northEast: '^'}),
          charKey('7', {northEast: '&'}),
          charKey('8', {northEast: '*'}),
          charKey('9', {northEast: '(', southEast: '-', northWest: '_'}),
          charKey('0', {northEast: ')', southEast: '=', northWest: '+'}),
        ],
      },
      {
        cells: [
          charKey('q', {northWest: {label: '⎋', output: ESC, name: 'esc'}}),
          charKey('w'),
          charKey('e'),
          charKey('r'),
          charKey('t'),
          charKey('y'),
          charKey('u'),
          charKey('i'),
          charKey('o', {southWest: '[', southEast: ']', northWest: '{', northEast: '}'}),
          charKey('p', {southEast: '\\', northEast: '|'}),
        ],
      },
      {
        cells: [
          charKey('a', {northWest: {label: '⇥', shiftLabel: '⇤', output: TAB, name: 'tab', shiftName: '⇧tab'}}),
          charKey('s'),
          charKey('d'),
          charKey('f'),
          charKey('g'),
          charKey('h'),
          charKey('j'),
          charKey('k', {southEast: ';', northEast: ':'}),
          charKey('l', {southEast: "'", northEast: '"'}),
        ],
      },
      {
        cells: [
          specialKey('shift', 'shift', 1.5, {symbol: '⇧'}),
          charKey('z'),
          charKey('x'),
          charKey('c'),
          charKey('v'),
          charKey('b'),
          charKey('n', {southWest: ',', northWest: '<'}),
          charKey('m', {southWest: '.', northWest: '>', southEast: '/', northEast: '?'}),
          specialKey('backspace', 'delete', 1.5, {icon: 'delete'}),
        ],
      },
      {
        cells: [
          specialKey('control', 'ctrl', 1, {
            icon: 'control',
            alternates: {
              northEast: {label: 'fn', output: '', action: 'function', name: 'fn'},
              southWest: {label: 'image', output: '', action: 'attach-image', icon: 'image'},
            },
          }),
          specialKey('alternate', 'alt', 1, {
            symbol: '⌥',
            alternates: {
              northEast: {label: '⌘', output: '', action: 'command', name: 'command'},
              southWest: {label: 'settings', output: '', action: 'keyboard-settings', icon: 'settings'},
            },
          }),
          SPACE_KEY,
          specialKey('enter', 'return', 2, {
            icon: 'enter',
            alternates: {
              southEast: {label: 'hide', output: '', action: 'dismiss', icon: 'dismiss'},
            },
          }),
        ],
      },
    ],
  }

  const FUNCTION_ARROW_REMAP = {
    [ESC + '[A']: ESC + '[5~', // PgUp
    [ESC + '[B']: ESC + '[6~', // PgDn
    [ESC + '[C']: ESC + '[F', // End
    [ESC + '[D']: ESC + '[H', // Home
  }

  const ARROW_NAME_BY_OUTPUT = {
    [ESC + '[A']: 'ArrowUp',
    [ESC + '[B']: 'ArrowDown',
    [ESC + '[C']: 'ArrowRight',
    [ESC + '[D']: 'ArrowLeft',
  }

  const MODIFIER_POPUP_LABEL = {
    command: 'command',
    function: 'fn',
  }

  const isOn = (mode) => mode != null && mode !== 'off' && mode !== false
  const isAsciiLetter = (ch) => /^[a-zA-Z]$/.test(ch)

  function buildTerminalEditingOutput(key, mods) {
    if (isOn(mods.command)) {
      if (key === 'ArrowLeft' || key === 'ArrowUp') return '\x01'
      if (key === 'ArrowRight' || key === 'ArrowDown') return '\x05'
      if (key === 'Backspace') return '\x15'
    }
    if (isOn(mods.alternate) || isOn(mods.control)) {
      if (key === 'ArrowLeft') return ESC + 'b'
      if (key === 'ArrowRight') return ESC + 'f'
    }
    return null
  }

  function buildCharOutput(glyph, mods = {}) {
    const out = typeof glyph === 'string' ? glyph : glyph.output
    if (isOn(mods.function) && FUNCTION_ARROW_REMAP[out]) {
      return FUNCTION_ARROW_REMAP[out]
    }
    const arrowKey = ARROW_NAME_BY_OUTPUT[out]
    if (arrowKey) {
      return buildTerminalEditingOutput(arrowKey, mods) ?? out
    }
    if (out === TAB && isOn(mods.shift)) {
      return ESC + '[Z'
    }

    const activeControl = isOn(mods.control)
    const activeMeta = isOn(mods.alternate) || isOn(mods.command)
    const activeShift = isOn(mods.shift)

    let base = out
    if (activeControl && base.length === 1) {
      if (isAsciiLetter(base)) {
        base = String.fromCharCode(base.charCodeAt(0) & 0x1f)
      } else if (base === '[' || base === '3') {
        base = ESC
      } else if (base === '\\' || base === '4') {
        base = '\x1c'
      } else if (base === ']' || base === '5') {
        base = '\x1d'
      } else if (base === '^' || base === '6') {
        base = '\x1e'
      } else if (base === '_' || base === '/' || base === '7') {
        base = '\x1f'
      } else if (base === ' ') {
        base = '\x00'
      }
    } else if (activeShift && isAsciiLetter(base) && base === base.toLowerCase()) {
      base = base.toUpperCase()
    }
    return activeMeta ? ESC + base : base
  }

  function buildKittyEnterSequence(mods) {
    let modifier = 1
    if (isOn(mods.shift)) modifier += 1
    if (isOn(mods.alternate)) modifier += 2
    if (isOn(mods.control)) modifier += 4
    if (isOn(mods.command)) modifier += 8
    return `${ESC}[13;${modifier}u`
  }

  function buildSpecialOutput(action, mods = {}, opts = {}) {
    if (action === 'backspace') {
      if (isOn(mods.function)) return ESC + '[3~'
      const editing = buildTerminalEditingOutput('Backspace', mods)
      if (editing !== null) return editing
      if (isOn(mods.alternate)) return ESC + BACKSPACE
      return opts.backspaceSequence ?? BACKSPACE
    }
    if (action === 'enter') {
      const hasMod = isOn(mods.shift) || isOn(mods.alternate) || isOn(mods.control) || isOn(mods.command)
      if (hasMod && ((opts.kittyKeyboardFlags ?? 0) & 1) !== 0) {
        return buildKittyEnterSequence(mods)
      }
      if (isOn(mods.shift) || isOn(mods.alternate) || isOn(mods.command)) {
        return ESC + CR
      }
      return CR
    }
    return ''
  }

  function computeSlideTarget(dx, dy, threshold, alternates) {
    if (!alternates) return null
    const defined = ALL_DIRECTIONS.filter((d) => alternates[d] != null)
    if (defined.length === 0) return null
    if (Math.hypot(dx, dy) < threshold) return null
    const angle = Math.atan2(dy, dx)
    let nearestDir = defined[0]
    let nearestDelta = Number.POSITIVE_INFINITY
    for (const dir of defined) {
      let delta = Math.abs(angle - DIRECTION_ANGLES[dir])
      if (delta > Math.PI) delta = 2 * Math.PI - delta
      if (delta < nearestDelta) {
        nearestDelta = delta
        nearestDir = dir
      }
    }
    if (nearestDelta > SLIDE_TOLERANCE_RAD) return null
    const glyph = alternates[nearestDir]
    return glyph == null ? null : {direction: nearestDir, glyph}
  }

  const cycleModifier = (mode) => (mode === 'off' ? 'oneShot' : mode === 'oneShot' ? 'locked' : 'off')

  const isPrimaryModKey = (cell) =>
    cell.type === 'special' && (cell.action === 'shift' || cell.action === 'control' || cell.action === 'alternate')

  function create(container, opts = {}) {
    const emit = opts.onData || (() => {})
    const getHaptics = opts.getHaptics || (() => true)
    const getPreview = opts.getPreview || (() => true)
    const getRepeat = opts.getRepeat || (() => true)
    const getDynamicZones = opts.getDynamicZones || (() => true)
    const getKittyFlags = opts.getKittyKeyboardFlags || (() => 0)
    const onAttachImage = opts.onAttachImage || (() => {})
    const onSettings = opts.onSettings || (() => {})
    const onDismiss = opts.onDismiss || (() => {})

    const modifiers = {
      shift: 'off',
      control: 'off',
      alternate: 'off',
      command: 'off',
      function: 'off',
    }
    const heldMods = {shift: 0, control: 0, alternate: 0}
    const gestures = new Map()
    const repeatTimers = new Map()
    const callouts = new Map()
    const keyEls = new Map()
    const keyCells = new Map()
    const keyHits = new Map()
    const tapModel = createTapZoneModel()
    const touchOffset = {x: 0, y: 0}
    let lastLayoutSig = ''
    let nominalUnitPx = 34
    const letterRefs = []
    const fnAltRefs = []
    const shiftAltRefs = []
    let shiftFaceEl = null
    let backspaceFaceEl = null
    let controlSubEl = null
    let commandSubEl = null
    let shiftHold = {timeout: null, fired: false, pointerId: null}

    container.innerHTML = ''
    container.classList.add('rkbd')

    const calloutLayer = document.createElement('div')
    calloutLayer.className = 'rkbd-callouts'
    container.appendChild(calloutLayer)

    const buzz = (ms = 8) => {
      if (getHaptics() && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate(ms)
        } catch {}
      }
    }

    const effectiveMods = () => ({
      shift: heldMods.shift > 0 ? (modifiers.shift === 'locked' ? 'locked' : 'oneShot') : modifiers.shift,
      control: heldMods.control > 0 ? (modifiers.control === 'locked' ? 'locked' : 'oneShot') : modifiers.control,
      alternate: heldMods.alternate > 0 ? (modifiers.alternate === 'locked' ? 'locked' : 'oneShot') : modifiers.alternate,
      command: modifiers.command,
      function: modifiers.function,
    })

    const consumeOneShot = () => {
      let changed = false
      for (const name of ['shift', 'control', 'alternate', 'command', 'function']) {
        if (modifiers[name] === 'oneShot') {
          modifiers[name] = 'off'
          changed = true
        }
      }
      if (changed) syncUI()
    }

    const clearShiftHold = () => {
      if (shiftHold.timeout) clearTimeout(shiftHold.timeout)
      shiftHold = {timeout: null, fired: false, pointerId: null}
    }

    const clearRepeat = (pointerId) => {
      const st = repeatTimers.get(pointerId)
      if (!st) return
      if (st.timeout) clearTimeout(st.timeout)
      if (st.interval) clearInterval(st.interval)
      repeatTimers.delete(pointerId)
    }

    const syncUI = () => {
      const eff = effectiveMods()
      const shiftActive = isOn(eff.shift)
      const fnActive = isOn(eff.function)
      const cmdActive = isOn(eff.command)

      for (const {el, key} of letterRefs) {
        el.textContent = shiftActive ? key.toUpperCase() : key
      }
      for (const {el, glyph} of fnAltRefs) {
        el.textContent = fnActive && glyph.fnLabel ? glyph.fnLabel : glyph.label
      }
      for (const {el, glyph} of shiftAltRefs) {
        el.textContent = shiftActive && glyph.shiftLabel ? glyph.shiftLabel : glyph.label
      }
      if (shiftFaceEl) {
        shiftFaceEl.textContent = eff.shift === 'locked' ? '⇪' : '⇧'
      }
      if (backspaceFaceEl) {
        backspaceFaceEl.innerHTML = fnActive ? ICONS.forwardDelete : ICONS.delete
      }

      const modState = (primary, secondary) => {
        if (primary === 'locked' || secondary === 'locked') return 'locked'
        if (isOn(primary) || isOn(secondary)) return 'on'
        return 'off'
      }

      const shiftEl = keyEls.get('3-0')
      if (shiftEl) shiftEl.dataset.state = modState(eff.shift, 'off')

      const ctrlEl = keyEls.get('4-0')
      if (ctrlEl) ctrlEl.dataset.state = modState(eff.control, eff.function)
      if (controlSubEl) controlSubEl.dataset.active = fnActive ? '1' : '0'

      const altEl = keyEls.get('4-1')
      if (altEl) altEl.dataset.state = modState(eff.alternate, eff.command)
      if (commandSubEl) commandSubEl.dataset.active = cmdActive ? '1' : '0'
    }

    const calloutLabelFor = (gesture) => {
      const eff = effectiveMods()
      const shiftActive = isOn(eff.shift)
      const fnActive = isOn(eff.function)
      const cell = gesture.activeCell
      if (cell.type === 'char') {
        const glyph = gesture.selected ?? cell.center
        if (fnActive && glyph.fnLabel && glyph.fnName) {
          return `${glyph.fnLabel} ${glyph.fnName}`
        }
        if (shiftActive && glyph.shiftName) {
          return glyph.shiftName
        }
        if (shiftActive && glyph === cell.center && /^[a-z]$/.test(glyph.label)) {
          return glyph.label.toUpperCase()
        }
        return glyph.name ?? glyph.label
      }
      if (cell.action === 'shift') {
        return shiftHold.fired && shiftHold.pointerId === gesture.pointerId
          ? 'caps lock'
          : modifiers.shift === 'off'
            ? 'shift'
            : 'off'
      }
      if (cell.action === 'backspace' && fnActive) {
        return '⌦ del'
      }
      if (gesture.selected != null) {
        const altAction = gesture.selected.action
        return altAction ? (MODIFIER_POPUP_LABEL[altAction] ?? gesture.selected.label) : gesture.selected.label
      }
      return cell.label
    }

    const syncCallouts = () => {
      if (!getPreview()) {
        for (const [, el] of callouts) el.remove()
        callouts.clear()
        return
      }
      const cr = container.getBoundingClientRect()
      const liveIds = new Set(gestures.keys())
      for (const [pid, el] of callouts) {
        if (!liveIds.has(pid)) {
          el.remove()
          callouts.delete(pid)
        }
      }
      for (const [pid, g] of gestures) {
        const text = calloutLabelFor(g)
        if (!text) continue
        let el = callouts.get(pid)
        if (!el) {
          el = document.createElement('div')
          el.className = 'rkbd-callout'
          calloutLayer.appendChild(el)
          callouts.set(pid, el)
        }
        el.textContent = text
        const rect = g.activeRect
        const estW = Math.max(rect.width + 16, Math.ceil(text.length * 13) + 22)
        const half = estW / 2
        const cx = rect.left - cr.left + rect.width / 2
        const clampedX = cr.width > estW ? Math.max(half, Math.min(cr.width - half, cx)) : cr.width / 2
        const top = rect.top - cr.top - 8
        el.style.left = `${clampedX}px`
        el.style.top = `${top}px`
      }
    }

    const setKeyVisual = (keyId, down, cornerDir) => {
      const el = keyEls.get(keyId)
      if (!el) return
      el.classList.toggle('down', down)
      if (cornerDir) el.dataset.corner = cornerDir
      else delete el.dataset.corner
    }

    const refreshActiveVisuals = () => {
      const activeByKey = new Map()
      for (const g of gestures.values()) {
        activeByKey.set(g.activeKeyId, g.selectedDir || '')
      }
      for (const [keyId] of keyEls) {
        if (activeByKey.has(keyId)) {
          setKeyVisual(keyId, true, activeByKey.get(keyId))
        } else {
          setKeyVisual(keyId, false, '')
        }
      }
      syncCallouts()
    }

    const buildKeyHits = () => {
      keyHits.clear()
      let minUnit = Number.POSITIVE_INFINITY
      for (const [keyId, el] of keyEls) {
        const cell = keyCells.get(keyId)
        if (!cell) continue
        const r = el.getBoundingClientRect()
        if (r.width > 0 && r.height > 0 && (cell.grow ?? 1) <= 1) {
          minUnit = Math.min(minUnit, r.width, r.height)
        }
        keyHits.set(keyId, {
          keyId,
          cell,
          rect: {left: r.left, top: r.top, width: r.width, height: r.height},
        })
      }
      if (Number.isFinite(minUnit) && minUnit > 0) nominalUnitPx = minUnit
      const cr = container.getBoundingClientRect()
      const sig = `${Math.round(cr.width)}x${Math.round(cr.height)}`
      if (lastLayoutSig && lastLayoutSig !== sig) {
        touchOffset.x = 0
        touchOffset.y = 0
      }
      lastLayoutSig = sig
    }

    const hasCommandModifier = () => {
      const eff = effectiveMods()
      return isOn(eff.control) || isOn(eff.alternate) || isOn(eff.command) || isOn(eff.function)
    }

    const currentMaxBonus = () => Math.min(DYNAMIC_MAX_BONUS_PX, nominalUnitPx * DYNAMIC_BONUS_RATIO)

    const pendingTypedChars = () => {
      if (gestures.size === 0) return ''
      let out = ''
      for (const g of gestures.values()) {
        if (g.activeCell.type !== 'char') continue
        const glyph = g.selected ?? g.activeCell.center
        const seq = typeof glyph === 'string' ? glyph : glyph?.output
        if (typeof seq === 'string' && seq.length === 1) {
          const code = seq.charCodeAt(0)
          if (code >= 0x20 && code <= 0x7e) out += seq
        }
      }
      return out
    }

    const findNearestKey = (clientX, clientY, allowDynamic = false) => {
      const useDynamic = allowDynamic && getDynamicZones() && !hasCommandModifier()
      const bonuses = useDynamic ? tapModel.predict(currentMaxBonus(), pendingTypedChars()) : null
      return resolveKeyHit(clientX, clientY, keyHits.values(), {
        useDynamic,
        bonuses,
        offset: touchOffset,
      })
    }

    const updateTouchOffset = (rawX, rawY, targetRect, alpha, maxSample) => {
      const cx = targetRect.left + targetRect.width / 2
      const cy = targetRect.top + targetRect.height / 2
      const dx = maxSample ? clampNum(rawX - cx, -maxSample, maxSample) : rawX - cx
      const dy = maxSample ? clampNum(rawY - cy, -maxSample, maxSample) : rawY - cy
      touchOffset.x = clampNum(touchOffset.x * (1 - alpha) + dx * alpha, -TOUCH_OFFSET_MAX_X, TOUCH_OFFSET_MAX_X)
      touchOffset.y = clampNum(touchOffset.y * (1 - alpha) + dy * alpha, -TOUCH_OFFSET_MAX_Y, TOUCH_OFFSET_MAX_Y)
    }

    const fireRepeat = (pointerId) => {
      const g = gestures.get(pointerId)
      if (!g) return
      const eff = effectiveMods()
      if (g.activeCell.type === 'char') {
        const out = buildCharOutput(g.selected ?? g.activeCell.center, eff)
        tapModel.recordOutput(out, eff)
        emit(out)
      } else if (g.activeCell.type === 'special' && !g.selected?.action) {
        const seq = buildSpecialOutput(g.activeCell.action, eff, {kittyKeyboardFlags: getKittyFlags()})
        if (seq) {
          if (g.activeCell.action === 'backspace') tapModel.recordBackspace(eff)
          else tapModel.recordOutput(seq, eff)
          emit(seq)
        }
      }
    }

    const startRepeat = (pointerId) => {
      if (!getRepeat()) return
      const st = {timeout: null, interval: null, fired: false}
      st.timeout = setTimeout(() => {
        if (!gestures.has(pointerId)) return
        st.fired = true
        buzz(4)
        fireRepeat(pointerId)
        st.interval = setInterval(() => {
          if (!gestures.has(pointerId)) {
            clearRepeat(pointerId)
            return
          }
          fireRepeat(pointerId)
        }, REPEAT_INTERVAL_MS)
      }, REPEAT_INITIAL_DELAY_MS)
      repeatTimers.set(pointerId, st)
    }

    const handleSpecialAction = (action) => {
      buzz(8)
      switch (action) {
        case 'shift':
          modifiers.shift = modifiers.shift === 'off' ? 'oneShot' : 'off'
          syncUI()
          return
        case 'control':
          modifiers.control = cycleModifier(modifiers.control)
          syncUI()
          return
        case 'alternate':
          modifiers.alternate = cycleModifier(modifiers.alternate)
          syncUI()
          return
        case 'command':
          modifiers.command = cycleModifier(modifiers.command)
          syncUI()
          return
        case 'function':
          modifiers.function = cycleModifier(modifiers.function)
          syncUI()
          return
        case 'attach-image':
          onAttachImage()
          return
        case 'keyboard-settings':
          onSettings()
          return
        case 'dismiss':
          onDismiss()
          return
        default: {
          const eff = effectiveMods()
          const seq = buildSpecialOutput(action, eff, {kittyKeyboardFlags: getKittyFlags()})
          if (seq) {
            if (action === 'backspace') tapModel.recordBackspace(eff)
            else tapModel.recordOutput(seq, eff)
            emit(seq)
          }
          consumeOneShot()
        }
      }
    }

    // Render 5-row keyboard DOM
    for (let rIdx = 0; rIdx < LAYOUT.rows.length; rIdx++) {
      const row = LAYOUT.rows[rIdx]
      const isBottom = rIdx === LAYOUT.rows.length - 1
      const rowEl = document.createElement('div')
      rowEl.className = 'rkbd-row' + (isBottom ? ' bottom' : '')

      for (let cIdx = 0; cIdx < row.cells.length; cIdx++) {
        const cell = row.cells[cIdx]
        const keyId = `${rIdx}-${cIdx}`
        const keyEl = document.createElement('div')
        const isMod = isPrimaryModKey(cell)
        const isSpace = cell.type === 'char' && cell.icon === 'space'

        keyEl.className =
          'rkbd-key' +
          (isMod ? ' mod' : '') +
          (cell.type === 'special' && cell.action === 'enter' ? ' primary' : cell.type === 'special' && !isMod ? ' fn' : '') +
          (isSpace ? ' space' : '')
        keyEl.style.flexGrow = String(cell.grow ?? 1)
        keyEl.style.flexBasis = '0'
        keyEl.dataset.keyId = keyId
        keyEl.setAttribute('role', 'button')
        keyEl.setAttribute('aria-label', cell.type === 'char' ? cell.center.label : cell.label)
        if (isMod) keyEl.dataset.state = 'off'

        if (cell.alternates) {
          for (const dir of ALL_DIRECTIONS) {
            const glyph = cell.alternates[dir]
            if (!glyph) continue
            const sub = document.createElement('i')
            sub.className = 'sub ' + DIR_CLASS[dir] + (glyph.icon ? ' has-icon' : '')
            if (glyph.icon && ICONS[glyph.icon]) {
              sub.innerHTML = ICONS[glyph.icon]
            } else {
              sub.textContent = glyph.label
            }
            if (glyph.fnLabel) fnAltRefs.push({el: sub, glyph})
            if (glyph.shiftLabel) shiftAltRefs.push({el: sub, glyph})
            if (glyph.action === 'function') controlSubEl = sub
            if (glyph.action === 'command') commandSubEl = sub
            keyEl.appendChild(sub)
          }
        }

        const main = document.createElement('span')
        main.className = 'main' + (cell.icon ? ' has-icon' : '')
        if (cell.icon && ICONS[cell.icon]) {
          main.innerHTML = ICONS[cell.icon]
          if (cell.type === 'special' && cell.action === 'backspace') backspaceFaceEl = main
        } else if (cell.type === 'special' && cell.symbol) {
          main.textContent = cell.symbol
          if (cell.action === 'shift') shiftFaceEl = main
        } else {
          const text = cell.type === 'char' ? cell.center.label : cell.label
          main.textContent = text
          if (cell.type === 'char' && /^[a-z]$/.test(text)) {
            letterRefs.push({el: main, key: text})
          }
        }
        keyEl.appendChild(main)

        keyEls.set(keyId, keyEl)
        keyCells.set(keyId, cell)
        rowEl.appendChild(keyEl)
      }
      container.appendChild(rowEl)
    }

    const releaseHeldFor = (gesture) => {
      if (gesture.heldMod) {
        heldMods[gesture.heldMod] = Math.max(0, heldMods[gesture.heldMod] - 1)
        gesture.heldMod = null
      }
    }

    const onPointerDown = (e) => {
      e.preventDefault()
      try {
        container.setPointerCapture(e.pointerId)
      } catch {}
      buildKeyHits()
      const hit = findNearestKey(e.clientX, e.clientY, true)
      if (!hit) return

      const isMod = isPrimaryModKey(hit.cell)
      if (!isMod) {
        // Any currently-held primary modifier becomes a multi-touch chord.
        for (const g of gestures.values()) {
          if (g.heldMod) g.chordUsed = true
        }
        clearShiftHold()
      }

      const gesture = {
        pointerId: e.pointerId,
        keyId: hit.keyId,
        cell: hit.cell,
        rect: hit.rect,
        startX: e.clientX,
        startY: e.clientY,
        selected: hit.cell.type === 'char' ? hit.cell.center : null,
        selectedDir: '',
        activeKeyId: hit.keyId,
        activeCell: hit.cell,
        activeRect: hit.rect,
        heldMod: isMod ? hit.cell.action : null,
        chordUsed: false,
      }

      if (gesture.heldMod) {
        heldMods[gesture.heldMod]++
      }
      gestures.set(e.pointerId, gesture)

      if (!isMod) {
        startRepeat(e.pointerId)
      }
      if (hit.cell.type === 'special' && hit.cell.action === 'shift') {
        clearShiftHold()
        shiftHold.pointerId = e.pointerId
        shiftHold.timeout = setTimeout(() => {
          const cur = gestures.get(e.pointerId)
          if (!cur || cur.chordUsed || cur.activeKeyId !== cur.keyId) return
          shiftHold.fired = true
          modifiers.shift = 'locked'
          buzz(12)
          syncUI()
          syncCallouts()
        }, SHIFT_LONG_PRESS_MS)
      }

      syncUI()
      refreshActiveVisuals()
    }

    const onPointerMove = (e) => {
      const g = gestures.get(e.pointerId)
      if (!g) return
      e.preventDefault()
      const dx = e.clientX - g.startX
      const dy = e.clientY - g.startY
      const dist = Math.hypot(dx, dy)

      if (dist < SLIDE_THRESHOLD_PX) {
        const defaultSelected = g.cell.type === 'char' ? g.cell.center : null
        if (g.selected !== defaultSelected || g.activeKeyId !== g.keyId || g.selectedDir !== '') {
          g.selected = defaultSelected
          g.selectedDir = ''
          g.activeKeyId = g.keyId
          g.activeCell = g.cell
          g.activeRect = g.rect
          clearRepeat(e.pointerId)
          if (!isPrimaryModKey(g.activeCell)) startRepeat(e.pointerId)
          refreshActiveVisuals()
        }
        return
      }

      if (shiftHold.pointerId === e.pointerId) clearShiftHold()

      let nextSelected = g.selected
      let nextDir = ''
      let nextKeyId = g.activeKeyId
      let nextCell = g.activeCell
      let nextRect = g.activeRect
      let resolved = false

      if (g.cell.alternates) {
        const target = computeSlideTarget(dx, dy, SLIDE_THRESHOLD_PX, g.cell.alternates)
        if (target) {
          nextSelected = target.glyph
          nextDir = DIR_CLASS[target.direction]
          nextKeyId = g.keyId
          nextCell = g.cell
          nextRect = g.rect
          resolved = true
          // Sliding a modifier key to an alternate (fn / ⌘ / image / settings) ends held chord.
          if (g.heldMod) {
            releaseHeldFor(g)
            syncUI()
          }
        }
      }

      if (!resolved) {
        const hit = findNearestKey(e.clientX, e.clientY, false)
        if (hit && hit.keyId !== g.keyId) {
          nextSelected = hit.cell.type === 'char' ? hit.cell.center : null
          nextDir = ''
          nextKeyId = hit.keyId
          nextCell = hit.cell
          nextRect = hit.rect
          if (g.heldMod) {
            releaseHeldFor(g)
            syncUI()
          }
        } else {
          nextSelected = g.cell.type === 'char' ? g.cell.center : null
          nextDir = ''
          nextKeyId = g.keyId
          nextCell = g.cell
          nextRect = g.rect
        }
      }

      if (nextSelected === g.selected && nextKeyId === g.activeKeyId && nextDir === g.selectedDir) return

      g.selected = nextSelected
      g.selectedDir = nextDir
      g.activeKeyId = nextKeyId
      g.activeCell = nextCell
      g.activeRect = nextRect

      clearRepeat(e.pointerId)
      if (!isPrimaryModKey(nextCell) && !nextSelected?.action) {
        startRepeat(e.pointerId)
      }
      refreshActiveVisuals()
    }

    const finishPointer = (e, cancelled) => {
      const g = gestures.get(e.pointerId)
      const didRepeat = repeatTimers.get(e.pointerId)?.fired ?? false
      clearRepeat(e.pointerId)
      const wasShiftHold = shiftHold.pointerId === e.pointerId && shiftHold.fired
      if (shiftHold.pointerId === e.pointerId) clearShiftHold()
      if (!g) return

      gestures.delete(e.pointerId)

      if (cancelled) {
        releaseHeldFor(g)
        syncUI()
        refreshActiveVisuals()
        return
      }

      if (didRepeat) {
        releaseHeldFor(g)
        consumeOneShot()
        syncUI()
        refreshActiveVisuals()
        return
      }

      const moved = Math.hypot(e.clientX - g.startX, e.clientY - g.startY)
      const isTap = moved < SLIDE_THRESHOLD_PX
      const active = g.activeCell
      const isDragCorrect = g.activeKeyId !== g.keyId

      if (active.type === 'special') {
        releaseHeldFor(g)
        if (active.action === 'shift') {
          if (!g.chordUsed && (isDragCorrect || (isTap && !wasShiftHold))) {
            handleSpecialAction('shift')
          }
        } else if (g.selected?.action) {
          handleSpecialAction(g.selected.action)
        } else if (!g.chordUsed && (isDragCorrect || isTap)) {
          handleSpecialAction(active.action)
        }
        syncUI()
        refreshActiveVisuals()
        return
      }

      const eff = effectiveMods()
      const out = buildCharOutput(g.selected ?? active.center, eff)
      buzz(6)
      tapModel.recordOutput(out, eff)
      if (getDynamicZones() && active.type === 'char' && (active.grow ?? 1) <= 1 && active.icon !== 'space') {
        if (isTap && !isDragCorrect && g.selected === active.center) {
          if (rectSignedDistance(g.startX, g.startY, g.rect) < -2) {
            updateTouchOffset(g.startX, g.startY, g.rect, TOUCH_OFFSET_ALPHA, 0)
          }
        } else if (isDragCorrect && g.activeRect && g.rect) {
          const origCx = g.rect.left + g.rect.width / 2
          const origCy = g.rect.top + g.rect.height / 2
          const nextCx = g.activeRect.left + g.activeRect.width / 2
          const nextCy = g.activeRect.top + g.activeRect.height / 2
          const maxNeighborStep = Math.max(nominalUnitPx * 1.6, 56)
          if (Math.hypot(nextCx - origCx, nextCy - origCy) <= maxNeighborStep) {
            updateTouchOffset(g.startX, g.startY, g.activeRect, TOUCH_OFFSET_CORRECT_ALPHA, 8)
          }
        }
      }
      emit(out)
      releaseHeldFor(g)
      consumeOneShot()
      syncUI()
      refreshActiveVisuals()
    }

    const onPointerUp = (e) => finishPointer(e, false)
    const onPointerCancel = (e) => finishPointer(e, true)

    container.addEventListener('pointerdown', onPointerDown)
    container.addEventListener('pointermove', onPointerMove)
    container.addEventListener('pointerup', onPointerUp)
    container.addEventListener('pointercancel', onPointerCancel)

    syncUI()

    return {
      setScale(scale) {
        container.dataset.scale = scale || 'normal'
        touchOffset.x = 0
        touchOffset.y = 0
        lastLayoutSig = ''
      },
      resetModifiers() {
        for (const name of Object.keys(modifiers)) modifiers[name] = 'off'
        for (const name of Object.keys(heldMods)) heldMods[name] = 0
        syncUI()
      },
      resetContext() {
        tapModel.reset()
        touchOffset.x = 0
        touchOffset.y = 0
      },
      getTapZoneState() {
        return {
          history: tapModel.getHistory(),
          offset: {x: touchOffset.x, y: touchOffset.y},
          bonuses: tapModel.predict(currentMaxBonus()),
        }
      },
      destroy() {
        clearShiftHold()
        for (const pid of [...repeatTimers.keys()]) clearRepeat(pid)
        gestures.clear()
        tapModel.reset()
        touchOffset.x = 0
        touchOffset.y = 0
        for (const [, el] of callouts) el.remove()
        callouts.clear()
        container.removeEventListener('pointerdown', onPointerDown)
        container.removeEventListener('pointermove', onPointerMove)
        container.removeEventListener('pointerup', onPointerUp)
        container.removeEventListener('pointercancel', onPointerCancel)
        container.innerHTML = ''
      },
    }
  }

  window.ReflexKeyboard = {
    create,
    LAYOUT,
    buildCharOutput,
    buildSpecialOutput,
    computeSlideTarget,
    rectSignedDistance,
    createTapZoneModel,
    resolveKeyHit,
  }
})()
