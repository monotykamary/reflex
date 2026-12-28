// The keyboard host uses the same paired cookie, live snapshot and dispatch
// receipts as Feed, New and the terminal. No native copy of the session index.
type PaletteRow = {
  id: string
  group: 'Commands' | 'Machines' | 'Sessions' | 'Resume' | 'Folders' | 'Other'
  title: string
  detail: string
  spec?: string
  machine?: string
  cwd?: string
  pane?: string
  session?: string
  mode?: string
  token?: string
  bp?: number
}
type PaletteHost = {
  api: (path: string, payload?: object) => Promise<any>
  agents: () => import('../src/contracts.generated').AgentInfo[]
  receipts: () => {id: number; ok: boolean; detail: string}[]
  config: () => {
    harness: string
    defaults: Record<string, string>
    decisionImages: boolean
    canCreateFolder: boolean
    newFolderParent: string
    newKeyword: string
  }
  choices: (scope: string) => string[]
  machines: () => string[]
  esc: (text: string) => string
  leaf: (path: string) => string
  pathMachine: (path: string) => string
  machineOf: (agent: any) => string
  normSession: (session: any) => any
  harnessLogoTile: (kind: string, small: boolean) => string
  splitHarnessSpec: (spec: string) => {kind: string; profile: string}
  uploadImageFile: (file: File) => Promise<string>
  askPreview: (file: File) => Promise<string>
  refreshState: () => Promise<void>
  hostEvent: (event: 'created' | 'exit', pane?: string) => void
}

// Keep lookup text out of prompts. Mirror CommandModel.looksLikeProse.
function paletteRequest(text: string) {
  const words = text
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/^\p{P}+|\p{P}+$/gu, ''))
  if (text.endsWith('?') || words.length >= 4) return true
  if (words.length < 2) return false
  const verbs =
    "is are was were be been has have had does do did can can't cannot won't doesn't isn't aren't didn't don't should would could will keeps keep fails failing failed broke broken breaks crashes crashing hangs works working".split(
      ' ',
    )
  const starts =
    'fix add make why what how when where who which can could should would please run update write explain refactor remove delete create build test deploy check review implement rename move help show tell find investigate debug change set install upgrade bump release publish merge rebase commit push revert is are does do did summarize summarise document clean optimize port migrate try'.split(
      ' ',
    )
  return /[?!.,:;]/.test(text) || starts.includes(words[0]) || words.slice(1).some((w) => verbs.includes(w))
}

function mountReflexPalette(h: PaletteHost) {
  const {esc, leaf, splitHarnessSpec} = h
  const overlay = document.createElement('div')
  overlay.id = 'paletteOverlay'
  overlay.innerHTML = `<section role="dialog" aria-modal="true" aria-label="Command palette">
    <div class="pal-field">
      <div id="paletteTokens"></div>
      <div class="pal-line">
        <span aria-hidden="true" class="pal-mark">✦</span>
        <textarea rows="1" id="paletteQuery" autocapitalize="off" autocorrect="off" spellcheck="false"
          aria-label="Search sessions or ask" aria-controls="paletteResults"
          placeholder="Search sessions or ask…"></textarea>
        <input id="paletteFiles" type="file" accept="image/*" multiple hidden>
        <button data-attach aria-label="Attach image">＋</button>
        <button data-exit aria-label="Close command palette">×</button>
      </div>
    </div>
    <div class="pal-panel">
      <div id="paletteResults" role="listbox" aria-label="Destinations"></div>
      <div class="pal-foot"><span role="status"></span><button data-submit></button></div>
    </div>
  </section>`
  document.body.append(overlay)
  const query = overlay.querySelector<HTMLTextAreaElement>('#paletteQuery')
  const files = overlay.querySelector<HTMLInputElement>('#paletteFiles')
  const list = overlay.querySelector<HTMLElement>('#paletteResults')
  const tokens = overlay.querySelector<HTMLElement>('#paletteTokens')
  const status = overlay.querySelector<HTMLElement>('[role=status]')
  const submit = overlay.querySelector<HTMLButtonElement>('[data-submit]')
  let machine = '',
    harness = '',
    filter = '',
    pinnedFolder = '',
    nameFor = ''
  let folders = [],
    past = [],
    ranked = [],
    recommended = ''
  let rows: PaletteRow[] = []
  let selected = '',
    picked = false,
    waiting = false,
    submitting = false,
    queued = false
  let receipt: {id: number; open: boolean; pane?: string} | undefined
  let revision = 0,
    timer = 0,
    armed = '',
    armTimeout = 0,
    message = ''
  let images: {url: string; path: string; preview?: string}[] = []
  const input = () => query.value.trim()
  const keywordHit = () =>
    !machine &&
    !pinnedFolder &&
    h.config().canCreateFolder &&
    !!h.config().newKeyword &&
    input().toLowerCase().includes(h.config().newKeyword)
  const request = () =>
    filter !== '/resume' &&
    filter !== '/folder' &&
    (!!harness || !!images.length || filter === '/new' || !!pinnedFolder || keywordHit() || paletteRequest(input()))
  const current = () => rows.find((r) => r.id === selected)
  const scope = () => (machine === '.' ? '' : machine)
  const spec = (kind: string, profile?: string) => (profile && !kind.includes('[') ? kind + '[' + profile + ']' : kind)
  const titleFor = (key: string) => (key === '.' ? 'this-mac' : key)
  const choices = () => h.choices(machine)
  const targetSpec = (path: string) => {
    if (harness) return harness
    const d = h.config().harness || 'claude'
    return h.pathMachine(path) ? splitHarnessSpec(d).kind : d
  }
  function directives(): PaletteRow[] {
    const q = input().toLowerCase()
    if (/^@\S*$/.test(q))
      return ['.', ...h.machines()]
        .map((m) => ({
          id: '@' + m,
          group: 'Machines' as const,
          token: '@' + m,
          title: '@' + titleFor(m),
          detail: 'Sessions, folders and earlier conversations on ' + (m === '.' ? 'this Mac' : m),
        }))
        .filter((r) => r.title.toLowerCase().startsWith(q))
    if (!/^\/\S*$/.test(q)) return []
    const options = [
      ['/resume', 'Bring back an earlier session'],
      ...choices().map((name) => [
        '/' + name,
        'Start with ' + name + (name === h.config().harness ? ' · default' : ''),
      ]),
      ...(!scope() && h.config().canCreateFolder ? [['/new', 'Start in a new project folder']] : []),
      ['/folder', 'Choose a folder to start in'],
    ]
    return options
      .filter(([name]) => name.toLowerCase().startsWith(q))
      .map(([title, detail]) => ({
        id: title,
        title,
        detail,
        token: title,
        group: 'Commands',
      }))
  }
  function apply(token: string) {
    if (token.startsWith('@')) {
      machine = token.slice(1)
      if (scope() && filter === '/new') filter = ''
      pinnedFolder = ''
    } else if (['/resume', '/new', '/folder'].includes(token)) {
      filter = token
      pinnedFolder = ''
    } else harness = token.slice(1)
  }
  function tokenize() {
    if (nameFor) return
    // Consume completed tokens in either order, including pasted directives.
    while (true) {
      const match = query.value.match(/^([@/]\S+)\s+/)
      if (!match) return
      const word = match[1].toLowerCase()
      let token = ''
      if (word.startsWith('@')) {
        const keys = h.machines().filter((m) => m.toLowerCase().startsWith(word.slice(1)))
        const key = keys.find((k) => k.toLowerCase() === word.slice(1)) || (keys.length === 1 ? keys[0] : '')
        if (['@.', '@local', '@this-mac'].includes(word)) token = '@.'
        else if (key) token = '@' + key
      } else {
        const option = choices().find((n) => '/' + n.toLowerCase() === word)
        if (option) token = '/' + option
        else if (
          word === '/resume' ||
          word === '/folder' ||
          (word === '/new' && !scope() && h.config().canCreateFolder)
        )
          token = word
        else if (
          /^\/[\w-]+\[[\w.-]+\]$/.test(word) &&
          choices().some((n) => n.split('[')[0] === word.slice(1).split('[')[0])
        )
          token = match[1]
      }
      if (!token) return
      apply(token)
      query.value = query.value.slice(match[0].length)
    }
  }
  function rowKey(action) {
    if (action.type === 'prompt') return 's:' + action.pane
    if (action.type === 'spawn') return 'f:' + action.cwd
    if (action.type === 'resume') return 'r:' + JSON.stringify([action.cwd, action.session])
    return ''
  }
  function build(): PaletteRow[] {
    const q = input()
    if (nameFor)
      return [
        {
          id: 'confirm',
          group: 'Other',
          title: q || 'Name the project',
          detail: 'Create in ' + h.config().newFolderParent,
        },
      ]
    if (/^[@/]/.test(q) && filter !== '/folder') return directives()
    const words = q.toLowerCase().split(/\s+/)
    const matches = (text: string) => words.every((word) => text.includes(word))
    const ask = request()
    const live: PaletteRow[] = [],
      archived: PaletteRow[] = [],
      projects: PaletteRow[] = []
    const eligible = (m: string, s: string) =>
      (!machine || scope() === (m || '')) &&
      (!harness || (harness.includes('[') ? harness === s : harness === splitHarnessSpec(s).kind))
    if (filter !== '/folder' && filter !== '/new' && !pinnedFolder) {
      const active = new Set<string>()
      for (const a of h.agents()) {
        const m = h.machineOf(a),
          s = spec(a.kind, a.profile)
        if (a.session) active.add(JSON.stringify([m, a.session]))
        if (!eligible(m, s) || (filter === '/resume' && !q)) continue
        if (!ask && !matches([a.title, a.name, a.cwd, s, m].join(' ').toLowerCase())) continue
        live.push({
          group: 'Sessions',
          id: 's:' + a.pane,
          pane: a.pane,
          machine: m,
          spec: s,
          title: a.title || a.name || leaf(a.cwd),
          detail: [s, leaf(a.cwd), a.status].filter(Boolean).join(' · '),
        })
      }
      for (const a of past) {
        const s = spec(a.kind, a.profile)
        if (!a.session || !a.cwd || !eligible(a.machine, s)) continue
        if (active.has(JSON.stringify([a.machine, a.session]))) continue
        if (ask ? !ranked.some((r) => r.action.session === a.session) : !matches(a.lookup)) continue
        archived.push({
          id: rowKey({...a, type: 'resume'}),
          group: 'Resume',
          title: a.title || leaf(a.cwd),
          cwd: a.cwd,
          session: a.session,
          mode: a.mode,
          spec: s,
          machine: a.machine,
          detail: [s, a.short, a.age].filter(Boolean).join(' · '),
        })
      }
    }
    if (filter !== '/resume' && filter !== '/new') {
      const paths = pinnedFolder ? [{path: pinnedFolder}] : [...folders]
      for (const r of ranked) {
        const path = r.action.type === 'spawn' && r.action.cwd
        if (path && !paths.some((f) => f.path === path)) paths.push({path})
      }
      for (const folder of paths) {
        const path = folder.path,
          m = h.pathMachine(path)
        if (!path || (machine && m !== scope())) continue
        if (!ask && !matches([path, folder.name, folder.desc].join(' ').toLowerCase())) continue
        projects.push({
          id: 'f:' + path,
          group: 'Folders',
          cwd: path,
          title: folder.name || leaf(path),
          detail: [path, folder.desc].filter(Boolean).join(' · '),
          machine: m,
          spec: targetSpec(path),
        })
      }
      if (filter === '/folder' && /^\/(?!\/)[^\n\r\0]+$/.test(q)) {
        const path = scope() ? scope() + ':' + q : q
        if (!projects.some((r) => r.cwd === path))
          projects.push({
            id: 'f:' + path,
            group: 'Folders',
            cwd: path,
            title: leaf(path),
            detail: path,
            machine: scope(),
            spec: targetSpec(path),
          })
      }
    }
    const out = [...live, ...archived.slice(0, filter === '/resume' ? 30 : q ? 6 : 4), ...projects]
    if (ask && !pinnedFolder && !scope() && h.config().canCreateFolder) {
      out.push({group: 'Other', id: 'new', title: 'New project folder', detail: h.config().newFolderParent})
    }
    if (ask) {
      for (const row of out) row.bp = ranked.find((r) => rowKey(r.action) === row.id)?.bp
      out.sort((a, b) => Number(b.id === recommended) - Number(a.id === recommended) || (b.bp ?? -1) - (a.bp ?? -1))
    }
    return out
  }

  function chips() {
    const items: [string, string][] = []
    if (machine) items.push(['machine', '@' + titleFor(machine)])
    if (harness) items.push(['harness', '/' + harness])
    if (filter) items.push(['filter', filter])
    if (pinnedFolder) items.push(['folder', leaf(pinnedFolder)])
    tokens.innerHTML =
      items
        .map(([id, label]) => `<button data-remove="${id}" aria-label="Remove ${esc(label)}">${esc(label)} ×</button>`)
        .join('') +
      images
        .map(
          (img, i) =>
            `<button data-remove="${i}" aria-label="Remove image ${i + 1}">${img.url ? `<img src="${esc(img.url)}" alt="">` : 'Image ' + (i + 1)} ×</button>`,
        )
        .join('')
  }
  function remove(id: string) {
    if (id === 'machine') {
      machine = ''
      pinnedFolder = ''
    } else if (id === 'harness') harness = ''
    else if (id === 'filter') filter = ''
    else if (id === 'folder') pinnedFolder = ''
    else URL.revokeObjectURL(images.splice(Number(id), 1)[0].url)
    change()
    query.focus()
  }
  function actionLabel(row?: PaletteRow) {
    if (!row) return 'Choose a destination'
    if (row.token) return 'Select'
    if (row.id === 'new') return 'Name folder'
    if (row.id === 'confirm') return 'Create and start'
    if (filter === '/folder') return 'Choose folder'
    if (row.session) return 'Resume'
    if (row.pane) return request() && (input() || images.length) ? 'Send' : 'Open'
    return 'Start session'
  }
  function highlight(scroll = false) {
    const row = current()
    for (const el of list.querySelectorAll<HTMLElement>('[data-palette-row]')) {
      const active = el.dataset.paletteRow === selected
      el.setAttribute('aria-selected', String(active))
      if (active) {
        query.setAttribute('aria-activedescendant', el.id)
        if (scroll) el.scrollIntoView({block: 'nearest'})
      }
    }
    if (!row) query.removeAttribute('aria-activedescendant')
    submit.disabled = submitting || !row
    submit.textContent = actionLabel(row) + (row ? ' ↵' : '')
    status.textContent =
      message ||
      (armed && selected === armed
        ? 'Press ⌘⌫ again to close'
        : waiting
          ? 'Finding destinations…'
          : row?.session && forkable(row)
            ? '⌘↵ Fork'
            : request()
              ? '⌘↵ Send and open'
              : '↑↓ Move    / Commands    @ Machines')
  }
  function render() {
    rows = build()
    if (
      !picked &&
      request() &&
      !nameFor &&
      !pinnedFolder &&
      filter !== '/new' &&
      !/^[@/]/.test(input()) &&
      (input() || images.length)
    ) {
      // Never default a prompt to whichever live session happened to load first.
      selected = keywordHit() ? 'new' : recommended && currentRecommendation() ? recommended : ''
    } else if (!picked || !current()) {
      selected = picked ? '' : rows[0]?.id || ''
    }
    let group = ''
    const html =
      rows
        .map((r, i) => {
          const heading = r.group === group ? '' : `<h3>${r.group}</h3>`
          group = r.group
          const badge = r.machine ? `<small>@${esc(r.machine)}</small>` : ''
          const icon = r.group === 'Folders' ? '▱' : r.session ? '↺' : r.token?.[0] || '＋'
          const logo = r.spec ? h.harnessLogoTile(r.spec, true) : ''
          return `${heading}<button data-palette-row="${esc(r.id)}" id="pal-row-${i}" role="option" tabindex="-1">
        <span class="pal-icon">${logo || icon}</span><span class="pal-info"><b>${esc(r.title)}</b>
        <span>${esc(r.detail)}</span></span>${badge}
        ${r.bp == null ? '' : '<small>' + Math.round(r.bp / 100) + '%</small>'}
        <kbd>${i < 9 ? '⌘' + (i + 1) : ''}</kbd></button>`
        })
        .join('') || `<p>${waiting ? 'Searching…' : 'No matches'}</p>`
    if (html !== lastHTML) {
      list.innerHTML = html
      lastHTML = html
    }
    highlight()
  }
  function currentRecommendation() {
    return rows.some((r) => r.id === recommended)
  }
  let lastHTML = ''
  function resize() {
    query.style.height = 'auto'
    query.style.height = Math.min(114, query.scrollHeight) + 'px'
  }
  function change() {
    tokenize()
    clearTimeout(timer)
    const id = ++revision
    queued = picked = false
    armed = message = recommended = ''
    ranked = []
    folders = []
    list.scrollTop = 0
    resize()
    chips()
    const q = input()
    const command = /^[@/]/.test(q) && filter !== '/folder'
    const routing = request() && !keywordHit() && !!(q || images.length) && !pinnedFolder && !command && !filter
    waiting = !nameFor && !command && !filter.startsWith('/new') && !pinnedFolder && filter !== '/resume'
    render()
    if (!waiting) return
    timer = window.setTimeout(
      async () => {
        const scopeQuery = machine ? '&machine=' + encodeURIComponent(machine) : ''
        const findFolders = h
          .api('/api/folders?q=' + encodeURIComponent(q) + scopeQuery)
          .then((res) => {
            if (id !== revision) return
            folders = res.folders || []
            render()
          })
          .catch(() => {
            if (id === revision) message = 'Could not load folders'
          })
        const route = async () => {
          if (!routing) return
          const {kind, profile} = splitHarnessSpec(harness)
          const previews = h.config().decisionImages ? images.map((i) => i.preview).filter(Boolean) : []
          const res = await h.api('/api/candidates', {
            text: q,
            machine,
            harness: kind,
            profile,
            ...(previews.length ? {images: previews} : {}),
          })
          if (id !== revision) return
          ranked = res.ranked || []
          if (res.decision?.decision === 'go' && res.decision.action) recommended = rowKey(res.decision.action)
          else if (!picked) message = 'Choose where to send'
        }
        await Promise.all([
          findFolders,
          route().catch(() => {
            if (id === revision) message = 'Choose where to send'
          }),
        ])
        if (id !== revision) return
        waiting = false
        render()
        if (queued && current()) void activate(current(), queuedOpen)
      },
      q ? 100 : 0,
    )
  }
  let queuedOpen = false
  function forkable(row: PaletteRow) {
    return ['claude', 'pi', 'pi-fabric'].includes(splitHarnessSpec(row.spec).kind)
  }
  function busy(value: boolean, text = '') {
    submitting = query.readOnly = value
    message = text
    highlight()
  }
  function finish(open: boolean, pane?: string) {
    h.hostEvent(open && pane && pane !== 'sent' ? 'created' : 'exit', open && pane !== 'sent' ? pane : undefined)
  }
  function refresh() {
    if (receipt) {
      const item = h.receipts().find((r) => r.id === receipt.id)
      if (!item) return
      const pending = receipt
      receipt = undefined
      if (!item.ok) busy(false, item.detail || 'Request failed')
      else finish(pending.open, pending.pane || item.detail)
      return
    }
    if (!submitting) render()
  }
  async function activate(row?: PaletteRow, command = false) {
    if (submitting) return
    if (!row) {
      if (waiting && request()) {
        queued = true
        queuedOpen = command
      }
      return
    }
    if (row.token) {
      apply(row.token)
      query.value = ''
      change()
      query.focus()
      return
    }
    if (filter === '/folder') {
      pinnedFolder = row.cwd
      filter = ''
      query.value = ''
      change()
      query.focus()
      return
    }
    if (row.id === 'new') {
      nameFor = input()
      const words = input().toLowerCase()
      const keyword = h.config().newKeyword
      const name = (keywordHit() ? words.slice(words.indexOf(keyword) + keyword.length) : words)
        .match(/[\p{L}\p{N}]+/gu)
        ?.filter(
          (w) =>
            !'a an the called named for to of and with in on new project please make create start build me my that this it folder i want'
              .split(' ')
              .includes(w),
        )
        .slice(0, 3)
        .join('-')
      nameFor ||= ' '
      query.value = name || 'new-project'
      change()
      query.select()
      return
    }
    const text = nameFor ? nameFor.trim() : request() ? input() : ''
    const prompt = [...images.map((i) => i.path), text].filter(Boolean).join('\n')
    if (row.pane && !prompt) return finish(true, row.pane)
    if (
      row.id === 'confirm' &&
      (!input() ||
        input() !== query.value ||
        new TextEncoder().encode(input()).length > 255 ||
        /[:/\\\x00-\x1f]/.test(input()) ||
        /^\.{1,2}$/.test(input()))
    ) {
      busy(false, 'Enter a single folder name')
      return
    }
    const open = command || !prompt
    const {kind, profile} = splitHarnessSpec(row.spec || targetSpec(row.cwd || ''))
    const payload = {
      kind,
      profile: profile || (!row.machine && !row.session ? h.config().defaults[kind] : undefined),
      text: prompt,
    }
    const [path, body] = row.pane
      ? (['/api/send', {pane: row.pane, text: prompt, label: row.title}] as const)
      : row.session
        ? ([
            '/api/resume',
            {
              ...payload,
              cwd: row.cwd,
              session: row.session,
              label: row.title,
              mode: command && !prompt && forkable(row) ? 'fork' : row.mode,
            },
          ] as const)
        : (['/api/spawn', {...payload, ...(nameFor ? {newFolder: input()} : {cwd: row.cwd})}] as const)
    busy(true, 'Working…')
    try {
      const result = await h.api(path, body)
      if (result.ok === false) throw new Error(result.error || 'Request failed')
      if (typeof result.id !== 'number' || result.pane) return finish(open, row.pane || result.pane)
      receipt = {id: result.id, open, pane: row.pane}
      refresh()
      if (receipt) void h.refreshState()
    } catch (e) {
      busy(false, e.message || 'Could not reach your Mac')
    }
  }
  function pick(index: number) {
    if (index < 0 || index >= rows.length) return
    queued = false
    picked = true
    message = armed = ''
    selected = rows[index].id
    highlight(true)
  }
  async function closeSelected() {
    const row = current()
    if (!row?.pane || submitting) return
    if (armed !== row.id) {
      armed = row.id
      clearTimeout(armTimeout)
      armTimeout = window.setTimeout(() => {
        armed = ''
        highlight()
      }, 3000)
      highlight()
      return
    }
    armed = ''
    busy(true, 'Closing…')
    try {
      const res = await h.api('/api/close', {pane: row.pane})
      if (!res.ok) throw new Error(res.error || 'Could not close session')
      await h.refreshState()
      busy(false)
      change()
    } catch (e) {
      busy(false, e.message)
    }
  }
  // Like the Mac, keep only the last unsent request on this paired origin.
  const draftKey = 'reflex.palette.unsent'
  function saveDraft() {
    const text = nameFor ? nameFor.trim() : query.value
    if (submitting || !request() || (!text && !images.length)) return
    try {
      localStorage.setItem(
        draftKey,
        JSON.stringify({text, machine, harness, filter, pinnedFolder, paths: images.map((i) => i.path)}),
      )
    } catch {
      /* Private browsing or a full local store. */
    }
  }
  function restoreDraft() {
    if (query.value || images.length || nameFor) return false
    try {
      const draft = JSON.parse(localStorage.getItem(draftKey) || 'null')
      if (!draft || typeof draft.text !== 'string' || !Array.isArray(draft.paths)) return false
      localStorage.removeItem(draftKey)
      machine = draft.machine
      harness = draft.harness
      filter = draft.filter
      pinnedFolder = draft.pinnedFolder
      images = draft.paths.map((path) => ({url: '', path}))
      query.value = draft.text
      change()
      return true
    } catch {
      return false
    }
  }
  let lastEscape = -Infinity
  function escape() {
    // A single key can arrive through both GameController and WebKit.
    if (performance.now() - lastEscape < 120) return
    lastEscape = performance.now()
    if (nameFor) {
      query.value = nameFor.trim()
      nameFor = ''
      change()
    } else {
      saveDraft()
      queued = false
      revision++
      clearTimeout(timer)
      h.hostEvent('exit')
    }
  }
  query.oninput = (e) => {
    if (!(e as InputEvent).isComposing) change()
  }
  query.addEventListener('compositionend', change)
  // Some iPad input paths deliver Return only as an editing operation.
  let multiline = false
  query.onkeyup = () => {
    multiline = false
  }
  query.onbeforeinput = (e) => {
    if (e.isComposing || multiline || !['insertParagraph', 'insertLineBreak'].includes(e.inputType)) return
    e.preventDefault()
    void activate(current())
  }
  query.onkeydown = (e) => {
    if (e.isComposing) return
    if (e.repeat && (e.key === 'Enter' || (e.metaKey && e.key === 'Backspace'))) {
      e.preventDefault()
      return
    }
    const key = e.key,
      cmd = e.metaKey,
      index = rows.indexOf(current())
    multiline = key === 'Enter' && (e.altKey || e.shiftKey)
    if (multiline) return
    if (key === 'Escape') escape()
    else if (submitting) return
    else if (cmd && key === 'z' && !e.shiftKey && restoreDraft()) {
      /* handled */
    } else if (cmd && key === 'Backspace' && current()?.pane) void closeSelected()
    else if (key === 'Backspace' && !query.value && tokens.lastElementChild && !nameFor) {
      remove((tokens.lastElementChild as HTMLElement).dataset.remove)
    } else if (cmd && /^[1-9]$/.test(key) && rows[Number(key) - 1]) {
      pick(Number(key) - 1)
      void activate(current())
    } else if (key === 'Enter') void activate(current(), cmd)
    else if (key === 'Tab' || ['ArrowDown', 'ArrowUp'].includes(key) || (e.ctrlKey && (key === 'p' || key === 'n'))) {
      const up = key === 'ArrowUp' || (key === 'Tab' && e.shiftKey) || key === 'p'
      if (
        key.startsWith('Arrow') &&
        (cmd ||
          e.shiftKey ||
          e.altKey ||
          (up ? query.value.slice(0, query.selectionStart) : query.value.slice(query.selectionEnd)).includes('\n'))
      )
        return
      pick(index < 0 ? (up ? rows.length - 1 : 0) : index + (up ? -1 : 1))
    } else return
    e.preventDefault()
    e.stopPropagation()
  }
  let pressedRow = ''
  overlay.onpointerdown = (e) => {
    pressedRow = (e.target as Element).closest('button')?.dataset.paletteRow || ''
    if ((e.target as Element).closest('button')) e.preventDefault()
  }
  overlay.onclick = (e) => {
    const button = (e.target as Element).closest('button')
    if (e.target === overlay || button?.hasAttribute('data-exit')) return escape()
    if (!button || submitting) return
    if (button.hasAttribute('data-attach')) files.click()
    else if (button.dataset.remove) remove(button.dataset.remove)
    else if (button === submit) void activate(current())
    else if (button.dataset.paletteRow) {
      if (e.detail && pressedRow && pressedRow !== button.dataset.paletteRow) return
      const index = rows.findIndex((r) => r.id === button.dataset.paletteRow)
      if (index < 0) return
      const row = rows[index]
      const act = row.token || !request() || (picked && selected === row.id) || row.id === 'new'
      pick(index)
      if (act) void activate(row)
    }
  }
  async function attach(items: File[]) {
    if (submitting || !items.length) return
    queued = false
    if (items.length + images.length > 8) return busy(false, 'Attach up to 8 images')
    busy(true, 'Attaching…')
    try {
      for (const file of items) {
        const path = await h.uploadImageFile(file)
        const preview = h.config().decisionImages ? await h.askPreview(file) : undefined
        images.push({path, preview, url: URL.createObjectURL(file)})
      }
      busy(false)
      change()
    } catch (e) {
      change()
      busy(false, e.message)
    }
    query.focus()
  }
  overlay.ondragover = (e) => e.preventDefault()
  overlay.ondrop = (e) => {
    e.preventDefault()
    void attach(Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith('image/')))
  }
  files.onchange = () => {
    void attach(Array.from(files.files))
    files.value = ''
  }
  query.onpaste = (e) => {
    const pasted = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/'))
    if (pasted.length) {
      e.preventDefault()
      void attach(pasted)
    }
  }
  window.addEventListener('pagehide', () => images.forEach((img) => URL.revokeObjectURL(img.url)))
  let loading = false
  function loadSessions() {
    if (loading) return
    loading = true
    void h
      .api('/api/sessions')
      .then((res) => {
        past = (res.sessions || []).map(h.normSession).map((a) => ({
          ...a,
          lookup: [a.title, a.cwd, a.short, spec(a.kind, a.profile), a.machine].join(' ').toLowerCase(),
        }))
        refresh()
      })
      .catch(() => {
        message = 'Could not load earlier sessions'
        highlight()
      })
      .finally(() => {
        loading = false
      })
  }
  loadSessions()
  function keyboard() {
    query.inputMode = window.reflexHardwareKeyboard ? 'none' : 'text'
  }
  function configure(defaultMachine = '') {
    if (submitting || picked) return
    if (defaultMachine && !machine && !pinnedFolder && !filter && !nameFor && !input() && !harness) {
      machine = defaultMachine
      change()
    } else if (/^[@/]\S+\s/.test(query.value)) change()
    else refresh()
  }
  keyboard()
  change()
  window.reflexOpenPalette = () => {
    query.focus({preventScroll: true})
    // Render the live snapshot immediately. Refresh history off the key path.
    loadSessions()
    void h.refreshState().catch(() => {})
    return true
  }
  if (!window.reflexDeferPaletteFocus) query.focus()
  return {refresh, keyboard, configure, escape}
}
