import {type Cell, type Mods, CR, TAB, isOn} from './layout'
export type Rect = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>
export type Hit = {keyId: string; cell: Cell; rect: Rect}
type Scores = Record<string, number>
type Options = {useDynamic?: boolean; bonuses?: Map<string, number> | Scores | null; offset?: {x: number; y: number}}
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
  'claude codex agy reflex herdr voxl localterm gcloud boat instabox tmux vim nvim nano echo cat head ' +
  'tail less mkdir chmod chown kill env pwd sed awk'
).split(' ')

const SUBCOMMANDS: Record<string, string[]> = {
  git: [
    'status',
    'commit',
    'push',
    'pull',
    'diff',
    'checkout',
    'branch',
    'add',
    'log',
    'stash',
    'merge',
    'rebase',
    'fetch',
    'show',
    'reset',
    'switch',
    'restore',
    'tag',
    'clone',
    'init',
    'cherry-pick',
  ],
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
  gcloud: ['compute', 'auth', 'config', 'projects', 'ssh', 'instances', 'images', 'storage'],
  boat: ['new', 'ssh', 'ls', 'delete', 'stop', 'resume', 'snapshot', 'extend', 'info'],
  instabox: ['create', 'ssh', 'exec', 'ls', 'rm', 'pause', 'resume', 'snapshot', 'fork'],
}

const CLI_FLAGS = [
  'help',
  'version',
  'all',
  'fix',
  'force',
  'check',
  'watch',
  'verbose',
  'quiet',
  'json',
  'stat',
  'oneline',
  'cached',
  'staged',
  'no-edit',
  'frozen-lockfile',
  'dry-run',
  'out',
  'port',
  'host',
  'filter',
  'env',
  'size',
  'name',
  'file',
  'dir',
  'path',
  'branch',
  'delete',
  'list',
  'status',
  'diff',
  'log',
  'init',
  'open',
  'close',
  'reset',
  'clean',
  'amend',
  'hard',
  'soft',
  'mixed',
  'rebase',
  'squash',
  'message',
  'body-file',
  'no-verify',
  'jobs',
  'keep',
]

const SINGLE_DASH_FLAGS = 'afrlvnmpsiocdehqxutgkwb'

const SLASH_CMDS = [
  'plan',
  'compact',
  'goal',
  'help',
  'clear',
  'model',
  'status',
  'diff',
  'review',
  'exit',
  'quit',
  'init',
  'mcp',
  'cost',
  'resume',
  'schedule',
  'learn',
  'boost',
  'swarm',
  'grill-me',
  'browser',
  'teamwork',
  'src',
  'web',
  'app',
  'daemon',
  'tests',
  'docs',
  'scripts',
  'lib',
  'bin',
  'usr',
  'tmp',
  'etc',
  'var',
  'home',
  'users',
]

const DOT_TOKENS = [
  'ts',
  'js',
  'tsx',
  'jsx',
  'py',
  'rs',
  'go',
  'md',
  'json',
  'yaml',
  'yml',
  'toml',
  'css',
  'html',
  'sh',
  'swift',
  'txt',
  'log',
  'env',
  'lock',
  'map',
  'length',
  'push',
  'pop',
  'filter',
  'foreach',
  'trim',
  'split',
  'join',
  'slice',
  'includes',
  'replace',
  'match',
  'test',
  'then',
  'catch',
  'error',
  'warn',
  'get',
  'set',
  'has',
  'add',
  'clear',
  'keys',
  'values',
  'entries',
  'tostring',
]

const WORD_START_ORDER = 'tascipfwbdrmheonlguvkjyqxz'

// Descending-probability next-letter rankings per preceding letter (English + code).
const BIGRAMS: Record<string, string> = {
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
const TRIGRAMS: Record<string, string> = {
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

const clampNum = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)

// Signed distance from point (px, py) to axis-aligned rect:
//   negative inside (depth from nearest edge), 0 on edge, positive Euclidean distance outside.
function rectSignedDistance(px: number, py: number, rect: Rect) {
  const right = rect.left + rect.width
  const bottom = rect.top + rect.height
  const ox = px < rect.left ? rect.left - px : px > right ? px - right : 0
  const oy = py < rect.top ? rect.top - py : py > bottom ? py - bottom : 0
  if (ox > 0 || oy > 0) return Math.hypot(ox, oy)
  return -Math.min(px - rect.left, right - px, py - rect.top, bottom - py)
}

function addScore(scores: Scores, ch: string, weight: number) {
  if (!ch || weight <= 0) return
  scores[ch] = (scores[ch] || 0) + weight
}

function addRankedChars(scores: Scores, chars: string, baseWeight: number, decay = 1.25) {
  for (let i = 0; i < chars.length; i++) {
    addScore(scores, chars[i], baseWeight / Math.pow(i + 1, decay))
  }
}

function scoreWordList(scores: Scores, words: string[], prefix: string, baseWeight: number, allowSpace = true) {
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
  const sessionVocab = new Map<string, {count: number; seq: number}>() // token (lowercase) -> {count, seq}
  let vocabSeq = 0

  const learnToken = (raw: string) => {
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

  const extractTrailingToken = (str: string) => {
    let i = str.length - 1
    while (i >= 0 && /[a-zA-Z0-9]/.test(str[i])) i--
    return str.slice(i + 1)
  }

  const commitTrailingToken = () => {
    const tok = extractTrailingToken(history)
    if (tok.length >= 2) learnToken(tok)
  }

  const recordOutput = (seq: string, mods: Mods = {}) => {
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

  const recordBackspace = (mods: Mods = {}) => {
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
    const bonuses = new Map<string, number>()
    if (maxBonus <= 0) return bonuses

    const ctx = pendingSuffix ? (history + pendingSuffix).slice(-HISTORY_MAX_LEN) : history
    const scores: Scores = Object.create(null)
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
function resolveKeyHit(clientX: number, clientY: number, entries: Iterable<Hit>, opts: Options = {}) {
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

export {
  clampNum,
  createTapZoneModel,
  rectSignedDistance,
  resolveKeyHit,
  DYNAMIC_MAX_BONUS_PX,
  DYNAMIC_BONUS_RATIO,
  TOUCH_OFFSET_ALPHA,
  TOUCH_OFFSET_CORRECT_ALPHA,
  TOUCH_OFFSET_MAX_X,
  TOUCH_OFFSET_MAX_Y,
}
