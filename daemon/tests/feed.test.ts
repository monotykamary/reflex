import {ChildEvents} from '../src/child-events.ts'
import {afterEach, describe, expect, test} from 'bun:test'
import {mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {
  buildFeedScoreRequest,
  buildPassiveExtractRequest,
  buildResolutionCheckRequest,
  parseFeedScoreResponse,
  parsePassiveExtractResponse,
  parseResolutionCheckResponse,
  summarizeTurnTitle,
} from '../src/feed-decision.ts'
import * as FP from '../src/feed-policy.ts'
import {readAmpFinalAnswer, readCodexFinalAnswer, readPiFinalAnswer} from '../src/context.ts'
import {codexRolloutId} from '../src/hc.ts'
import {codexScreenAnswer, cleanTurnBody, clipTurnBodyTail, FeedRuntime} from '../src/feed-runtime.ts'
import * as Host from '../src/host.ts'
import {Daemon, type Cfg} from '../src/main.ts'
import type {Agent} from '../src/model.ts'

const temps: string[] = []
const runtimes: FeedRuntime[] = []

function mkTmp(): string {
  const d = mkdtempSync(join('/tmp', 'rx-feed-'))
  temps.push(d)
  return d
}

function mkAgent(overrides: Partial<Agent> & {pane: string}): Agent {
  return {
    name: overrides.pane,
    kind: 'claude',
    status: 'working',
    cwd: '/Users/dev/VCS/acme',
    title: '',
    seq: 1,
    session: '',
    screen: '',
    parent: '',
    profile: '',
    ...overrides,
  }
}

async function querySockOrDirect(rt: FeedRuntime, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await Host.unixCall(rt.sockPath, JSON.stringify(payload) + '\n', 65536, 2000)
  if (r.ok) return JSON.parse(r.v) as Record<string, unknown>
  // Inside macOS Seatbelt sandboxes AF_UNIX connect is blocked; exercise the same handler directly.
  return rt.handleSocketRequest(payload)
}

afterEach(() => {
  while (runtimes.length > 0) runtimes.pop()!.stop()
  while (temps.length > 0) rmSync(temps.pop()!, {recursive: true, force: true})
})

describe('For You feed policy & media path extraction', () => {
  test('extracts relative, absolute, tilde, and remote media paths while skipping URLs', () => {
    const body = [
      'Side-by-side comparison ready at qa/clip_a_vs_b.mp4.',
      'Keyframes: `qa/frame_preview_24fps.jpg`, /tmp/preview_final.png, and ~/Desktop/shot.webp.',
      'Voiceover take: qa/narration_v2.mp3 and mini:/Users/dev/renders/clip.mov.',
      'Do not treat https://example.com/fake.png as local.',
    ].join('\n')

    const media = FP.extractMediaPaths(body, '/Users/dev/VCS/acme', '', ['research/CHECKLIST.md'], '/Users/dev')
    expect(media.map((m) => [m.kind, m.machine, m.path])).toEqual([
      ['file', '', '/Users/dev/VCS/acme/research/CHECKLIST.md'],
      ['video', '', '/Users/dev/VCS/acme/qa/clip_a_vs_b.mp4'],
      ['image', '', '/Users/dev/VCS/acme/qa/frame_preview_24fps.jpg'],
      ['image', '', '/tmp/preview_final.png'],
      ['image', '', '/Users/dev/Desktop/shot.webp'],
      ['audio', '', '/Users/dev/VCS/acme/qa/narration_v2.mp3'],
      ['video', 'mini', '/Users/dev/renders/clip.mov'],
    ])
    expect(FP.isPreviewableMediaPath('/tmp/take.m4a')).toBe(true)
    expect(FP.classifyMediaExt('/tmp/take.wav')).toEqual({kind: 'audio', mime: 'audio/wav'})
    // Inline scoped .md files are extracted as readable file artifacts while URLs are skipped
    const docMedia = FP.extractMediaPaths(
      'Cue table at gate/edit_cues.md and ignore https://example.com/guide.md',
      '/Users/dev/VCS/acme',
      '',
      [],
      '/Users/dev',
    )
    expect(docMedia.map((m) => [m.kind, m.mime, m.path])).toEqual([
      ['file', 'text/markdown', '/Users/dev/VCS/acme/gate/edit_cues.md'],
    ])
  })

  test('decision-model builders support multi-provider decide protocol (gemini, openai, typesafe)', () => {
    const post = {
      id: 'f_0001',
      kind: 'decision' as const,
      authorPane: 't145',
      authorName: 'acme-lead',
      authorKind: 'claude',
      project: 'acme',
      machine: '',
      cwd: '/Users/dev/VCS/acme',
      title: 'Accept minor DEMO flaws or fix first?',
      body: '10 videos have minor flaws; 1 is flawless.',
      mentions: [],
      tags: ['demo'],
      media: [],
    }
    const subs = [
      {id: 'user', isUser: true, name: 'user', kind: 'human', project: '', machine: '', cwd: '', parent: '', title: '', brief: '', recent: ''},
      {id: 'mini/t9', isUser: false, name: 'renderer', kind: 'codex', project: 'reflex', machine: 'mini', cwd: '/Users/dev/VCS/reflex', parent: '', title: 'render demo', brief: 'DEMO pipeline', recent: ''},
    ]

    const {line, keyToId} = buildFeedScoreRequest(post, subs, {useDecide: true, provider: 'gemini'})
    expect(line).toContain('"op":"decide"')
    expect(line).toContain('"provider":"gemini"')
    expect(JSON.parse(line).request.model).toBe('gemini-decision-2')

    const fakeOut =
      '{"ready":{}}\n' +
      JSON.stringify({
        id: 1,
        ok: true,
        result: {
          answers: {
            sub_0: {choice: 'urgent', probabilities: {ignore: 0.02, queue: 0.13, urgent: 0.85}},
            sub_1: {choice: 'queue', probabilities: {ignore: 0.15, queue: 0.75, urgent: 0.1}},
          },
        },
      })
    const parsed = parseFeedScoreResponse(fakeOut, keyToId)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.scores.get('user')?.tier).toBe('urgent')
      expect(parsed.scores.get('mini/t9')?.tier).toBe('queue')
    }
  })

  test('passive extraction and auto-resolution parsers handle noul probabilities and refusals', () => {
    const a = mkAgent({pane: 't145', name: 'acme-lead'})
    const req = buildPassiveExtractRequest(a, 'acme', '', 'Please judge qa/18.mp4', [], [], {useDecide: true, provider: 'openai'})
    expect(req).toContain('"provider":"openai"')

    const okResp =
      '{"ready":{}}\n' +
      JSON.stringify({
        id: 1,
        ok: true,
        result: {
          answers: {
            has_decision_for_user: {noul: 0.88},
            has_artifact_for_user_review: {noul: 0.92},
            has_cross_agent_signal: {noul: 0.2},
          },
        },
      })
    const parsed = parsePassiveExtractResponse(okResp)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.judgments.pDecision).toBe(8800)
      expect(parsed.judgments.pReview).toBe(9200)
    }

    const {keyToPostId} = buildResolutionCheckRequest('Accept the 10 minor ones', [{id: 'f_0001', kind: 'decision', title: 'DEMO minors?', body: 'accept or fix?'}])
    const resOut = '{"ready":{}}\n' + JSON.stringify({id: 1, ok: true, result: {answers: {post_0: {noul: 0.91}}}})
    expect(parseResolutionCheckResponse(resOut, keyToPostId)).toEqual(['f_0001'])
  })
})

describe('FeedRuntime end-to-end (cross-project, non-duplicative, media, persistence)', () => {
  test('routes across projects & machines via decision model, pops per-agent feed, delivers user replies, and persists', async () => {
    const dir = mkTmp()
    const promptsSent: Array<{pane: string; text: string}> = []
    let agents: Agent[] = [
      mkAgent({pane: 't145', name: 'acme-lead', cwd: '/Users/dev/VCS/acme', status: 'idle'}),
      mkAgent({pane: 't1g8', name: 'demo-audio', cwd: '/Users/dev/VCS/acme', parent: 't145', status: 'working'}),
      mkAgent({pane: 'mini/t4', name: 'cross-repo-worker', cwd: '/Users/dev/VCS/video-tools', status: 'idle', title: 'ffmpeg pipeline'}),
    ]

    const rt = new FeedRuntime({
      home: '/Users/dev',
      data: dir,
      agents: () => agents,
      decisionOpts: () => ({useDecide: true, provider: 'gemini'}),
      callDecision: async (line) => {
        const parsed = JSON.parse(line) as {request: {questions: Record<string, unknown>}}
        const answers: Record<string, unknown> = {}
        for (const k of Object.keys(parsed.request.questions)) {
          if (k === 'sub_0') answers[k] = {choice: 'urgent', probabilities: {ignore: 0.01, queue: 0.09, urgent: 0.9}}
          else answers[k] = {choice: 'queue', probabilities: {ignore: 0.1, queue: 0.8, urgent: 0.1}}
        }
        return '{"ready":{}}\n' + JSON.stringify({id: 1, ok: true, result: {answers}})
      },
      prompt: async (pane, text) => {
        promptsSent.push({pane, text})
        return true
      },
    })
    runtimes.push(rt)

    const post = await rt.createPost({
      title: 'DEMO v2 comparison ready',
      body: 'Judge qa/clip_a_vs_b.mp4 — blades spin now; accept minors or fix first?',
      kind: 'decision',
      authorPane: 't145',
      options: ['Accept minors', 'Fix top 4 minors first'],
    })

    // Allow async decision model scoring to settle.
    await new Promise((r) => setTimeout(r, 25))

    expect(post.media).toHaveLength(1)
    expect(post.media[0]!.kind).toBe('video')
    expect(post.media[0]!.path).toBe('/Users/dev/VCS/acme/qa/clip_a_vs_b.mp4')

    // User For You feed shows it as urgent.
    const userSnap = rt.userFeedSnapshot()
    expect(userSnap.urgent).toBe(1)
    expect(userSnap.forYou[0]!.id).toBe(post.id)

    // Cross-project & cross-machine agent (mini/t4 in video-tools) got it in its personal queue!
    const remoteFeed = rt.popAgentFeed('mini/t4')
    expect(remoteFeed.items.map((i) => i.id)).toContain(post.id)
    expect(rt.popAgentFeed('mini/t4').items).toHaveLength(0)

    // Hook piggyback hint works for working sibling t1g8 without interrupting PTY.
    const hint = rt.consumeHookHint('t1g8')
    expect(hint.hint).toContain('reflex feed')
    expect(hint.unread).toBeGreaterThanOrEqual(1)
    // Author t145 never receives its own post.
    expect(rt.popAgentFeed('t145').items).toHaveLength(0)

    // User replies with choice 2 -> resolves post + delivers structured reply to idle author t145.
    const replied = await rt.replyToPost(post.id, {author: 'user', body: '', choiceKey: '2', resolve: true, via: 'ui'})
    expect(replied.ok).toBe(true)
    if (replied.ok) {
      expect(replied.post.status).toBe('resolved')
      expect(replied.delivered).toBe(true)
    }
    expect(promptsSent.some((p) => p.pane === 't145' && p.text.includes('Fix top 4 minors first'))).toBe(true)

    // Persists across restart.
    rt.persistNow()
    const rt2 = new FeedRuntime({
      home: '/Users/dev',
      data: dir,
      agents: () => agents,
      callDecision: async () => '',
      prompt: async () => true,
      enableDecisionModel: false,
    })
    runtimes.push(rt2)
    expect(rt2.findPost(post.id)?.status).toBe('resolved')
    expect(rt2.findPost(post.id)?.replies).toHaveLength(1)
  })

  test('Codex rollout recovery accepts only a single thread under the active profile', () => {
    const sid = crypto.randomUUID()
    const row = 'n/profiles/work/sessions/2026/12/14/rollout-2026-12-14T19-58-38-' + sid + '.jsonl'
    const root = '/profiles/work/sessions'
    expect(codexRolloutId(row + '\n' + row, root)).toBe(sid)
    expect(codexRolloutId(row, '/profiles/other/sessions')).toBe('')
    expect(codexRolloutId(row + '\n' + row.replace(sid, crypto.randomUUID()), root)).toBe('')
    expect(codexRolloutId(row.replace('/2026/', '/../'), root)).toBe('')
  })

  test('Codex fallback excludes the tool block, timing and composer', () => {
    const screen = '• Ran hc ls | python3\n  └ output\n• Fixed the feed.\n  All checks passed.\nWorked for 12m 2s · 20:39\n› Ask Codex to do anything\nGPT-6 · ~/reflex'
    expect(codexScreenAnswer(screen)).toBe('Fixed the feed.\nAll checks passed.')
    expect(codexScreenAnswer('• Ran hc ls\n  └ output\n› Ask Codex to do anything')).toBe('')
  })

  test('a late Codex transcript replaces the fallback before publishing', async () => {
    const home = mkTmp()
    const session = crypto.randomUUID()
    const dir = join(home, '.codex', 'sessions')
    mkdirSync(dir, {recursive: true})
    const a = mkAgent({pane: 't1', kind: 'codex'})
    const rt = new FeedRuntime({
      home, data: home, agents: () => [a], callDecision: async () => '', prompt: async () => true, enableDecisionModel: false,
    })
    runtimes.push(rt)
    rt.onPolled([a])
    a.status = 'idle'
    a.screen = '• Should we keep these changes in the feed?'
    rt.onPolled([a])
    await Bun.sleep(40)
    a.session = session
    const body = '**Should we keep these changes in the feed?**\n\n| Host | Version |\n|---|---|\n| Mini | 219 |'
    writeFileSync(join(dir, 'rollout-' + session + '.jsonl'), JSON.stringify({
      timestamp: new Date().toISOString(), type: 'event_msg', payload: {type: 'task_complete', last_agent_message: body},
    }))
    for (let i = 0; i < 100 && !rt.exportSyncPosts().length; i++) await Bun.sleep(10)
    expect(rt.exportSyncPosts().map(p => p.body)).toEqual([body])
  })

  test('continuous snapshots keep answered media, old snoozes and displaced cards accessible', async () => {
    const home = mkTmp()
    const rt = new FeedRuntime({home, data: home, agents: () => [mkAgent({pane: 't1'})],
      callDecision: async () => '', prompt: async () => true, enableDecisionModel: false})
    runtimes.push(rt)
    const post = (title: string) => rt.createPost({title, authorPane: 't1', mentions: ['user'],
      kind: 'question', options: [{key: '1', label: 'Keep'}], media: ['/tmp/demo.mp4']})
    const older = await post('Earlier')
    const latest = await post('Latest')
    older.userUrgency = 'urgent'
    older.updatedAt = latest.updatedAt - 1
    latest.userUrgency = 'queue'
    const snapshot = () => rt.userFeedSnapshot({limit: 1, includeAll: false, continuous: true})
    expect(snapshot().forYou.map(p => p.id)).toEqual([latest.id])
    expect(rt.timeline(1)).toMatchObject({posts: [{id: latest.id, read: false, priority: true}], overflow: [older.id]})
    expect(snapshot().overflow?.forYou).toEqual([older.id])
    rt.snoozePost(older.id, 5)
    expect(snapshot().history.map(p => p.id)).toEqual([older.id])
    const result = await rt.replyToPost(latest.id, {author: 'user', body: 'Keep', choiceKey: '1', resolve: true, via: 'ui'})
    expect(result.ok).toBe(true)
    expect(snapshot().history[0]).toMatchObject({id: latest.id, status: 'resolved',
      media: [{path: '/tmp/demo.mp4'}], replies: [{choiceKey: '1'}]})
    expect(snapshot().overflow?.history).toEqual([older.id])
    expect(snapshot().open).toBe(0)
    const unread = await post('Unread')
    const pending = await post('Seen, still pending')
    pending.updatedAt = unread.updatedAt + 1
    expect(rt.markRead(pending.id, [])).toBe(true)
    expect(rt.timeline(2).posts.map(p => p.id)).toEqual([unread.id, pending.id])
  })

  test('a read decision stays open without pinning it above newer activity after session close', async () => {
    const home = mkTmp()
    const agents = [mkAgent({pane: 't1', session: 'original'})]
    const rt = new FeedRuntime({home, data: home, agents: () => agents,
      callDecision: async () => '', prompt: async () => true, enableDecisionModel: false})
    runtimes.push(rt)
    const post = (kind: 'decision' | 'update') => rt.createPost({title: kind, kind, authorPane: 't1', mentions: ['user']})
    const decision = await post('decision')
    const update = await post('update')
    decision.updatedAt = update.updatedAt - 1000
    rt.markRead(update.id, [])
    expect(rt.timeline(1).posts[0]?.id).toBe(decision.id)
    rt.markRead(decision.id, [])
    agents.length = 0
    expect(rt.timeline(1)).toMatchObject({open: 0, posts: [{id: update.id}], overflow: [decision.id]})
    expect(rt.timeline().posts[1]).toMatchObject({id: decision.id, status: 'open', needsAnswer: true, read: true})
  })

  test('Read syncs separately from resolution and a new reply survives stale reads', async () => {
    const home = mkTmp()
    const opts = {home, data: home, selfHost: 'air', agents: () => [mkAgent({pane: 't1'})],
      callDecision: async () => '', prompt: async () => true, enableDecisionModel: false}
    const rt = new FeedRuntime(opts)
    const peer = new FeedRuntime({...opts, data: mkTmp(), selfHost: 'mini', agents: () => []})
    runtimes.push(rt, peer)
    const post = await rt.createPost({title: 'Review', body: 'Check this', kind: 'decision', authorPane: 't1', mentions: ['user']})
    const before = rt.userFeedSnapshot()
    expect(before.forYou).toHaveLength(1)
    const prefs = JSON.stringify(before.prefs)
    peer.mergeRemoteSync({fromHost: 'air', posts: structuredClone(rt.exportSyncPosts())})
    expect(rt.markRead(post.id, [])).toBe(true)
    expect(rt.alertIds()).toEqual([])
    const read = rt.userFeedSnapshot()
    expect(rt.timeline()).toMatchObject({open: 0, posts: [{id: post.id, read: true, needsAnswer: true, priority: false}]})
    expect(read).toMatchObject({open: 0, urgent: 0, resolved: [], forYou: [], history: [{id: post.id, status: 'open'}]})
    expect(JSON.stringify(read.prefs)).toBe(prefs)
    expect(rt.markRead(post.id, [])).toBe(true)
    expect(rt.summary().rev).toBe(read.rev)
    const old = structuredClone(rt.exportSyncPosts())
    peer.mergeRemoteSync({fromHost: 'air', posts: old})
    expect(peer.summary().open).toBe(0)
    const reply = await rt.replyToPost(post.id, {author: 't2', body: 'New detail', resolve: false, via: 'agent'})
    expect(reply.ok).toBe(true)
    rt.mergeRemoteSync({fromHost: 'mini', posts: peer.exportSyncPosts()})
    expect(rt.markRead(post.id, [])).toBe(false)
    expect(rt.timeline().posts[0]).toMatchObject({read: false, priority: true})
    expect(rt.alertIds()).toEqual([post.id, post.id + '/' + post.replies[0]!.id])
    expect(rt.userFeedSnapshot().forYou).toHaveLength(1)
    expect(rt.markRead(post.id, post.replies.map(r => r.id))).toBe(true)
    expect(rt.summary().open).toBe(0)
  })

  test('after restart a late session repairs only the matching Codex card and syncs its Markdown', async () => {
    const home = mkTmp()
    const dir = join(home, '.codex', 'sessions')
    mkdirSync(dir, {recursive: true})
    const session = crypto.randomUUID()
    const a = mkAgent({pane: 't1', kind: 'codex', status: 'idle'})
    const opts = {home, data: home, selfHost: 'air', agents: () => [a], callDecision: async () => '', prompt: async () => true, enableDecisionModel: false}
    const before = new FeedRuntime(opts)
    const body = '• Ran hc ls\n• Fixed the release for all machines.\nMachine   Update\nAir  ✅ 0.1.219\n› Ask Codex to do anything'
    const input = {authorPane: a.pane, kind: 'discovery' as const, title: 'Ran hc ls', body, turnSig: 'same'}
    const post = await before.createPost({...input, source: 'passive'})
    const other = await before.createPost({...input, body: 'Unrelated terminal output for another project.\n› Ask Codex to do anything', source: 'passive', turnSig: 'other'})
    before.stop()
    const peer = new FeedRuntime({...opts, data: mkTmp(), selfHost: 'mini', agents: () => []})
    const rt = new FeedRuntime(opts)
    runtimes.push(rt, peer)
    peer.mergeRemoteSync({fromHost: 'air', posts: rt.exportSyncPosts()})
    const answer = '**Fixed the release for all machines.**\n\n| Machine | Update |\n|---|---|\n| Air | ✅ 0.1.219 |'
    writeFileSync(join(dir, 'rollout-' + session + '.jsonl'), [answer, 'Unrelated terminal output for another project.'].map((last_agent_message, i) =>
      JSON.stringify({timestamp: new Date(post.at + i * 60_000).toISOString(), type: 'event_msg', payload: {type: 'task_complete', last_agent_message}})).join('\n'))
    rt.onPolled([a])
    a.session = session
    rt.onPolled([a])
    for (let i = 0; i < 50 && !rt.findPost(post.id)?.codexMarkdown; i++) await Bun.sleep(10)
    expect(rt.findPost(post.id)?.body).toBe(answer)
    expect(rt.findPost(post.id)?.title).not.toContain('Ran hc')
    expect(rt.findPost(other.id)?.body).toBe(other.body)
    peer.mergeRemoteSync({fromHost: 'air', posts: rt.exportSyncPosts()})
    expect(peer.findPost(post.id)?.body).toBe(answer)
    expect(peer.exportSyncPosts()).toHaveLength(2)
  })

  test('Codex passive cards preserve original Markdown instead of terminal tool logs and flattened tables', async () => {
    const home = mkTmp()
    const session = crypto.randomUUID()
    const dir = join(home, '.reflex', 'profiles', 'codex', 'work', 'codex', 'sessions', '2026', '12', '12')
    mkdirSync(dir, {recursive: true})
    const answer = [
      '**Verified on all four Reflex machines.**',
      '',
      '| Machine | Prompt loaded | Content matches |',
      '|---|---|---|',
      '| MacBook Air | ✅ | ✅ |',
      '| workbench | ✅ | ✅ |',
      '',
      'Should we keep `AGENTS.md` on all four machines?',
    ].join('\n')
    writeFileSync(join(dir, 'rollout-' + session + '.jsonl'), JSON.stringify({
      timestamp: new Date().toISOString(), type: 'event_msg', payload: {type: 'task_complete', last_agent_message: answer},
    }))
    const a = mkAgent({pane: 't1', kind: 'codex', profile: 'work', session})
    const rt = new FeedRuntime({
      home, data: home, agents: () => [a], callDecision: async () => '', prompt: async () => true, enableDecisionModel: false,
    })
    runtimes.push(rt)
    rt.onPolled([a])
    rt.onPolled([{...a, status: 'idle', screen: '• Ran hc exec --on workbench\n• Verified on all four Reflex machines.\nMachine   Prompt loaded   Content matches\nWorked for 2m 25s'}])
    for (let i = 0; i < 50 && !rt.userFeedSnapshot().forYou.length; i++) await Bun.sleep(10)
    const post = rt.userFeedSnapshot().forYou[0]
    expect(post?.body).toBe(answer)
    expect(post?.title).toBe('Should we keep AGENTS.md on all four machines?')
  })

  test('agy restores wrapped tables from the matching completed answer and syncs the repair', async () => {
    const home = mkTmp()
    const session = crypto.randomUUID()
    const dir = join(home, '.reflex', 'profiles', 'agy', 'work', 'home', '.gemini', 'antigravity-cli', 'brain', session, '.system_generated', 'logs')
    mkdirSync(dir, {recursive: true})
    const a = mkAgent({pane: 't1', kind: 'agy', profile: 'work', session})
    const opts = {home, data: home, selfHost: 'air', agents: () => [a], callDecision: async () => '', prompt: async () => true, enableDecisionModel: false}
    const rt = new FeedRuntime(opts)
    const peer = new FeedRuntime({...opts, data: mkTmp(), selfHost: 'mini', agents: () => []})
    runtimes.push(rt, peer)
    const body = '1 │ #123[1] │ feature-long- │ main │ +556 (8 files) │ branch │'
    const post = await rt.createPost({authorPane: a.pane, kind: 'discovery', title: '1 │ #123', body, turnSig: 'same', source: 'passive'})
    peer.mergeRemoteSync({fromHost: 'air', posts: rt.exportSyncPosts()})
    const answer = 'Opened the draft for review.\n\n| PR | Branch | Base | Diff |\n|---|---|---|---|\n| [#123](https://example.com/123) | feature-long-branch | main | +556 (8 files) |'
    const next = 'Should we merge the other release now?\n\n| Status | Count |\n|---|---|\n| Open | 5 |'
    writeFileSync(join(dir, 'transcript.jsonl'), [answer, next].map(content => JSON.stringify({
      created_at: new Date(post.at).toISOString(), type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', content, thinking: 'private',
    })).join('\n'))
    rt.onPolled([a])
    rt.onPolled([{...a, status: 'idle', screen: 'Flattened terminal text'}])
    for (let i = 0; i < 50 && (!rt.findPost(post.id)?.agyMarkdown || rt.exportSyncPosts().length < 2); i++) await Bun.sleep(10)
    expect(rt.findPost(post.id)?.body).toBe(answer)
    expect(rt.exportSyncPosts().some(p => p.body === next)).toBe(true)
    peer.mergeRemoteSync({fromHost: 'air', posts: rt.exportSyncPosts()})
    expect(peer.findPost(post.id)?.body).toBe(answer)
  })

  test('Amp publishes only current, pane-bound final Markdown, once', async () => {
    const home = mkTmp()
    const session = 'T-1234-abcd'
    const dir = join(home, '.reflex/profiles/amp/work/home/.local/share/amp/reflex')
    mkdirSync(dir, {recursive: true})
    const a = mkAgent({pane: 't1', kind: 'amp', session, profile: 'work'})
    const body = '## Test results\n\n| Suite | Status |\n|---|---|\n| CLI | Passed |\n\nShould I review the new draft too?'
    const now = Date.now()
    writeFileSync(join(dir, session + '.json'), JSON.stringify({id: session, pane: a.pane, at: now, body}))
    for (const [profile, id, pane, at] of [
      ['work', session, 't2', now], ['', session, 't1', now], ['work', session, 't1', now + 120001],
      ['work', '../' + session, 't1', now], ['../work', session, 't1', now],
    ] as const) expect(await readAmpFinalAnswer(home, profile, id, pane, at)).toBeNull()
    let live = a
    const rt = new FeedRuntime({
      home, data: home, agents: () => [live], callDecision: async () => '', prompt: async () => true, enableDecisionModel: false,
    })
    runtimes.push(rt)
    rt.onPolled([a])
    const done = {...a, status: 'idle' as const, screen: 'tool output must never appear in a feed card'}
    live = done
    rt.onPolled([done])
    rt.onPolled([done])
    for (let i = 0; i < 50 && !rt.userFeedSnapshot().forYou.length; i++) await Bun.sleep(10)
    expect(rt.userFeedSnapshot().forYou).toHaveLength(1)
    expect(rt.userFeedSnapshot().forYou[0]).toMatchObject({body, authorSession: session, authorKind: 'amp'})
  })

  test('remote Amp reads the named profile on its own machine and drops stale replies after switching threads', async () => {
    const home = mkTmp(), session = 'T-abc', pane = 'box/t9'
    const body = '## Review ready\n\nShould I review the new draft too? Here are the integration results for this release.'
    const row = JSON.stringify({id: session, pane: 't9', at: Date.now(), body})
    let reads = 0
    const a = mkAgent({pane, kind: 'amp', session, profile: 'work'})
    for (const changed of [false, true]) {
      const live = {...a, status: 'idle' as const, screen: 'private tool results'}
      const data = mkTmp()
      mkdirSync(join(data, 'boat/machines/box'), {recursive: true})
      const rt = new FeedRuntime({
        home, data, agents: () => [live], callDecision: async () => '', prompt: async () => true, enableDecisionModel: false,
        remoteExec: async (machine, line) => {
          if (machine !== 'box' || !line.includes('$HOME/.reflex/profiles/amp/work/home/.local/share/amp/reflex/T-abc.json')) return ''
          reads++
          if (changed) live.session = 'T-def'
          return row
        },
      })
      runtimes.push(rt)
      rt.onPolled([a])
      rt.onPolled([live])
      await Bun.sleep(60)
      const posts = rt.userFeedSnapshot().forYou
      expect(posts).toHaveLength(changed ? 0 : 1)
      if (!changed) expect(posts[0]).toMatchObject({body, authorSession: session, machine: 'box'})
    }
    expect(reads).toBe(2)
    expect(await readAmpFinalAnswer(home, 'work', session, 'box/t8', Date.now(), async () => row)).toBeNull()
    expect(await readAmpFinalAnswer(home, 'work', session, pane, Date.now(), async () => 'broken')).toBeNull()
  })

  test('Pi passive cards use the final Markdown table without terminal stats, tools or thinking', async () => {
    const home = mkTmp()
    const session = join(home, 'time_' + crypto.randomUUID() + '.jsonl')
    const answer = [
      '**Reviewed** after a reload.',
      '',
      '| Date | Entry |',
      '|---|---|',
      '| Dec 8 | 9432 |',
      '| Dec 9 | 9433 |',
      '',
      'Should I review the new draft too?',
    ].join('\n')
    const timestamp = new Date().toISOString()
    writeFileSync(session, [
      JSON.stringify({type: 'message', timestamp, message: {role: 'toolResult', content: 'tool logs'}}),
      JSON.stringify({type: 'message', timestamp, message: {
        role: 'assistant', stopReason: 'stop', content: [{type: 'thinking', thinking: 'private'}, {type: 'text', text: answer}],
      }}),
      JSON.stringify({type: 'custom', timestamp, data: 'stats'}),
    ].join('\n'))
    const a = mkAgent({pane: 't1', kind: 'pi', session})
    const rt = new FeedRuntime({
      home, data: home, agents: () => [a], callDecision: async () => '', prompt: async () => true, enableDecisionModel: false,
    })
    runtimes.push(rt)
    rt.onPolled([a])
    rt.onPolled([{...a, status: 'idle', screen: '✓ Tools · 2 calls\n| Date | Entry |\n| Dec 8 | 9432 |\nTPS 361 tok/s'}])
    for (let i = 0; i < 50 && !rt.userFeedSnapshot().forYou.length; i++) await Bun.sleep(10)
    const post = rt.userFeedSnapshot().forYou[0]
    expect(post?.body).toBe(answer)
    expect(post?.title).toBe('Should I review the new draft too?')
  })

  test('Pi Fabric requires an exact session and a recent completed assistant message', async () => {
    const home = mkTmp()
    const dir = join(home, '.reflex', 'profiles', 'pi-fabric', 'work', 'pi-fabric', 'sessions', '--project--')
    mkdirSync(dir, {recursive: true})
    const session = crypto.randomUUID()
    const path = join(dir, 'time_' + session + '.jsonl')
    const now = Date.now()
    const read = (id: string = session, at = now) => readPiFinalAnswer(home, 'pi-fabric', 'work', id, '/project', at)
    const row = (message: object) => JSON.stringify({type: 'message', timestamp: new Date(now).toISOString(), message})
    const message = {role: 'assistant', stopReason: 'stop', content: [{type: 'text', text: '**Done**'}]}
    writeFileSync(path, row(message))
    expect(await read()).toBe('**Done**')
    expect(await read('')).toBeNull()
    expect(await read(session.slice(0, 8))).toBeNull()
    expect(await read(crypto.randomUUID())).toBeNull()
    expect(await read(session, now + 180_000)).toBeNull()
    for (const next of [
      row({role: 'user'}), row({role: 'toolResult'}), row({...message, stopReason: 'aborted'}),
      row({...message, stopReason: 'error'}), row({...message, stopReason: 'toolUse'}),
      row({...message, content: [...message.content, {type: 'toolCall'}]}), '{"type":',
    ]) {
      writeFileSync(path, row(message) + '\n' + next)
      expect(await read()).toBeNull()
    }
  })

  test('Codex final answers require the right session and a recent, finished turn', async () => {
    const home = mkTmp()
    const session = crypto.randomUUID()
    const dir = join(home, '.codex', 'sessions')
    mkdirSync(dir, {recursive: true})
    const now = Date.now()
    const timestamp = new Date(now).toISOString()
    const final = JSON.stringify({timestamp, type: 'response_item', payload: {
      type: 'message', role: 'assistant', phase: 'final_answer', content: [{type: 'output_text', text: '**Done**'}],
    }})
    const path = join(dir, 'rollout-' + session + '.jsonl')
    writeFileSync(path, final)
    expect(await readCodexFinalAnswer(home, '', session, now)).toBe('**Done**')
    expect(await readCodexFinalAnswer(home, '', '', now)).toBeNull()
    expect(await readCodexFinalAnswer(home, '', crypto.randomUUID(), now)).toBeNull()
    expect(await readCodexFinalAnswer(home, '', session, now + 180_000)).toBeNull()
    for (const payload of [{type: 'task_started'}, {type: 'turn_aborted'}, {type: 'agent_message', phase: 'commentary', message: 'working'}]) {
      writeFileSync(path, final + '\n' + JSON.stringify({timestamp, type: 'event_msg', payload}))
      expect(await readCodexFinalAnswer(home, '', session, now)).toBeNull()
    }
  })

  test('passive extraction captures unresolved turns non-duplicatively and explicit post supersedes passive', async () => {
    const dir = mkTmp()
    let now = 1_700_000_000_000
    let agents: Agent[] = [
      mkAgent({pane: 't145', name: 'acme-lead', status: 'working', screen: 'working...'}),
    ]
    const rt = new FeedRuntime({
      home: '/Users/dev',
      data: dir,
      agents: () => agents,
      callDecision: async () => '',
      prompt: async () => true,
      enableDecisionModel: false,
      now: () => now,
    })
    runtimes.push(rt)

    rt.onPolled(agents)

    // Transition working -> idle with a decision + video artifact in output.
    agents = [
      mkAgent({
        pane: 't145',
        name: 'acme-lead',
        status: 'idle',
        screen: 'Net bar was flawless, only 1 of 16 is flawless. Decide whether minor is acceptable or fix first. Side-by-side at qa/clip_a_vs_b.mp4 for you to judge.',
      }),
    ]
    rt.onPolled(agents)
    await new Promise((r) => setTimeout(r, 20))

    const snap1 = rt.userFeedSnapshot()
    expect(snap1.forYou).toHaveLength(1)
    expect(snap1.forYou[0]!.source).toBe('passive')
    expect(snap1.forYou[0]!.media[0]!.path).toBe('/Users/dev/VCS/acme/qa/clip_a_vs_b.mp4')
    const passiveId = snap1.forYou[0]!.id

    // Repeating working -> idle with the same content does NOT create a duplicate!
    agents = [mkAgent({pane: 't145', name: 'acme-lead', status: 'working', screen: 'thinking'})]
    rt.onPolled(agents)
    agents = [
      mkAgent({
        pane: 't145',
        name: 'acme-lead',
        status: 'idle',
        screen: 'Net bar was flawless, only 1 of 16 is flawless. Decide whether minor is acceptable or fix first. Side-by-side at qa/clip_a_vs_b.mp4 for you to judge.',
      }),
    ]
    rt.onPolled(agents)
    await new Promise((r) => setTimeout(r, 20))
    expect(rt.userFeedSnapshot().forYou).toHaveLength(1)

    // Explicit post covering the same video/topic supersedes the passive post cleanly!
    const explicit = await rt.createPost({
      title: 'DEMO flawless bar decision',
      body: 'Only 1 of 16 is flawless; decide whether minor is acceptable. Preview qa/clip_a_vs_b.mp4.',
      kind: 'decision',
      authorPane: 't145',
      mentions: ['user'],
    })
    expect(rt.findPost(passiveId)?.status).toBe('superseded')
    expect(rt.findPost(passiveId)?.supersededBy).toBe(explicit.id)
    expect(rt.userFeedSnapshot().forYou.map((p) => p.id)).toEqual([explicit.id])
  })

  test('auto-resolves open For You post when answered directly in terminal and enforces media safety', async () => {
    const dir = mkTmp()
    const imgPath = join(dir, 'sample.png')
    writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const agents = [mkAgent({pane: 't145', name: 'acme-lead', cwd: '/Users/dev/VCS/acme', status: 'idle'})]

    const rt = new FeedRuntime({
      home: '/Users/dev',
      data: dir,
      agents: () => agents,
      callDecision: async (line) => {
        if (line.includes('open_items')) {
          return '{"ready":{}}\n' + JSON.stringify({id: 1, ok: true, result: {answers: {post_0: {noul: 0.93}}}})
        }
        return ''
      },
      prompt: async () => true,
    })
    runtimes.push(rt)
    await rt.startSocket()
    expect(statSync(rt.sockPath).mode & 0o777).toBe(0o600)

    const resp = await querySockOrDirect(rt, {
      op: 'post',
      pane: 't145',
      kind: 'decision',
      title: 'Accept minor DEMO flaws?',
      body: `Check ${imgPath}`,
      mentions: ['user'],
    })
    expect(resp.ok).toBe(true)
    const postId = (resp.post as {id: string}).id

    // Media security gate: referenced image allowed; secrets & non-media denied.
    expect(rt.isMediaPathAllowed(imgPath, '').ok).toBe(true)
    expect(rt.isMediaPathAllowed('/Users/dev/.ssh/id_ed25519', '').ok).toBe(false)
    expect(rt.isMediaPathAllowed('/Users/dev/VCS/acme/.env', '').ok).toBe(false)
    expect(rt.isMediaPathAllowed('/etc/passwd', '').ok).toBe(false)

    // User answers directly in terminal -> auto-resolves!
    rt.onUserSentToPane('t145', 'Yes, accept the minor DEMO flaws and ship.')
    await new Promise((r) => setTimeout(r, 30))
    expect(rt.findPost(postId)?.status).toBe('resolved')
    expect(rt.findPost(postId)?.resolvedBy).toBe('terminal')
  })

  test('Daemon.serveMedia supports 200 full and 206 HTTP Range video streaming and rejects unsafe paths', async () => {
    const dir = mkTmp()
    const videoPath = join(dir, 'clip.mp4')
    writeFileSync(videoPath, Buffer.from('0123456789ABCDEF'))

    const cfg: Cfg = {
      sock: join(dir, 'herdr.sock'),
      core: join(dir, 'core.sock'),
      shell: '/bin/sh',
      backend: 'core',
      link: join(dir, 'link.sock'),
      bind: '127.0.0.1',
      port: 0,
      token: 'tok',
      jev: '/usr/bin/false',
      harness: 'claude',
      threshold: 6000,
      home: '/Users/dev',
      data: dir,
      web: dir,
      scan: '/usr/bin/true',
      undo: 0,
      shown: false,
    }
    const d = new Daemon(cfg)
    try {
      await d.feed.createPost({title: 'Demo clip', body: `Preview ${videoPath}`, kind: 'review', authorPane: 't1'})

      const full = await d.serveMedia(new Request('http://127.0.0.1/api/media'), videoPath, '')
      expect(full.status).toBe(200)
      expect(full.headers.get('content-type')).toBe('video/mp4')
      expect(full.headers.get('accept-ranges')).toBe('bytes')
      expect(await full.text()).toBe('0123456789ABCDEF')

      // Readable markdown artifacts are served safely with nosniff, while HTML & secrets stay denied
      const mdPath = join(dir, 'notes.md')
      const htmlPath = join(dir, 'unsafe.html')
      writeFileSync(mdPath, '# Cue Table\n\n- Check **audio** timing.\n')
      writeFileSync(htmlPath, '<script>alert(1)</script>')
      await d.feed.createPost({title: 'Cues', body: `See ${mdPath}`, kind: 'review', authorPane: 't1'})
      const mdRes = await d.serveMedia(new Request('http://127.0.0.1/api/media'), mdPath, '')
      expect(mdRes.status).toBe(200)
      expect(mdRes.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
      expect(mdRes.headers.get('x-content-type-options')).toBe('nosniff')
      expect(await mdRes.text()).toContain('# Cue Table')
      const htmlDenied = await d.serveMedia(new Request('http://127.0.0.1/api/media'), htmlPath, '')
      expect(htmlDenied.status).toBe(403)

      const partial = await d.serveMedia(new Request('http://127.0.0.1/api/media', {headers: {range: 'bytes=4-9'}}), videoPath, '')
      expect(partial.status).toBe(206)
      expect(partial.headers.get('content-range')).toBe('bytes 4-9/16')
      expect(await partial.text()).toBe('456789')

      const denied = await d.serveMedia(new Request('http://127.0.0.1/api/media'), '/Users/dev/.ssh/id_rsa', '')
      expect(denied.status).toBe(403)
    } finally {
      d.close()
    }
  })

  test('prevents idle nudge spam/loops, prunes resolved posts before nudging, deduplicates nonexistent inline media, and resolves git-root projects', async () => {
    const dir = mkTmp()
    const repo = join(dir, 'acme')
    const subA = join(repo, 'documents', 'research', 'sleepme', 'v720', 'A')
    const board = join(subA, 'board')
    mkdirSync(join(repo, '.git'), {recursive: true})
    mkdirSync(board, {recursive: true})
    writeFileSync(join(board, 'pvA_all.mp4'), Buffer.from('mp4'))
    writeFileSync(join(board, 'pvA_sheet.jpg'), Buffer.from('jpg'))

    let now = 1_700_000_000_000
    const nudges: Array<{pane: string; text: string}> = []
    let agents: Agent[] = [
      mkAgent({pane: 't1', name: 'chilipad', cwd: subA, status: 'idle'}),
      mkAgent({pane: 't2', name: 'whatsapp-approvals', cwd: repo, status: 'idle'}),
    ]

    const rt = new FeedRuntime({
      home: dir,
      data: dir,
      now: () => now,
      agents: () => agents,
      enableDecisionModel: false,
      callDecision: async () => '',
      prompt: async (pane, text) => {
        nudges.push({pane, text})
        return true
      },
    })
    runtimes.push(rt)

    // 1. Nested git subdir resolves to repo root ("acme"), NOT "A",
    //    and nonexistent shorthand "pvA_all.mp4" does not duplicate real "board/pvA_all.mp4".
    const p1 = await rt.createPost({
      title: 'Previz ready',
      body: 'Set = board/pvA_sheet.jpg + board/pvA_all.mp4 + pvA_all.mp4 + missing_file.png',
      kind: 'review',
      authorPane: 't1',
      mentions: ['user'],
    })
    expect(p1.project).toBe('acme')
    expect(p1.media.map((m) => m.displayPath)).toEqual(['board/pvA_sheet.jpg', 'board/pvA_all.mp4'])

    // 2. Heuristic/user-only posts & passive posts NEVER send idle PTY nudges to other agents.
    rt.onPolled(agents)
    now += 120_000
    rt.onPolled(agents)
    expect(nudges).toHaveLength(0)

    // 3. Direct @mention nudges ONCE and NEVER loops across subsequent turns/polls.
    const p2 = await rt.createPost({
      title: 'Need whatsapp check',
      body: 'Please verify webhook.',
      kind: 'decision',
      authorPane: 't1',
      mentions: ['t2'],
    })
    now += 120_000
    rt.onPolled(agents)
    expect(nudges).toHaveLength(1)
    expect(nudges[0]!.pane).toBe('t2')

    // Even after t2 works and becomes idle again without popping, p2 MUST NOT nudge a second time.
    agents = [agents[0]!, {...agents[1]!, status: 'working'}]
    now += 120_000
    rt.onPolled(agents)
    agents = [agents[0]!, {...agents[1]!, status: 'idle'}]
    now += 120_000
    rt.onPolled(agents)
    expect(nudges).toHaveLength(1)

    // 4. Resolved posts are pruned before nudging and NEVER nudge idle agents.
    const p3 = await rt.createPost({
      title: 'Already answered',
      body: 'Direct ping',
      kind: 'decision',
      authorPane: 't1',
      mentions: ['t2'],
    })
    rt.resolvePost(p3.id, 'user')
    now += 120_000
    rt.onPolled(agents)
    expect(nudges).toHaveLength(1)

    // 5. Newly spawned agent seeded with open explicit posts is NOT nudged on startup.
    agents = [...agents, mkAgent({pane: 't3', name: 'fresh-agent', cwd: repo, status: 'idle'})]
    now += 120_000
    rt.onPolled(agents)
    expect(nudges.filter((n) => n.pane === 't3')).toHaveLength(0)
    expect(p2.status).toBe('open')

    // 6. Multi-Mac ownership: peer Mac panes (e.g. "air/t99") are NOT passively extracted or nudged by another Mac.
    agents = [...agents, mkAgent({pane: 'air/t99', name: 'remote-mac-agent', cwd: repo, status: 'idle'})]
    await rt.createPost({
      title: 'Direct mention to remote Mac pane',
      body: 'Wait for remote Mac reflexd to own it.',
      kind: 'decision',
      authorPane: 't1',
      mentions: ['air/t99'],
    })
    now += 120_000
    rt.onPolled(agents)
    expect(nudges.filter((n) => n.pane === 'air/t99')).toHaveLength(0)
    // Queue entry still exists if air/t99 queries this feed directly:
    expect(rt.popAgentFeed('air/t99', {peek: true}).items.some((i) => i.title === 'Direct mention to remote Mac pane')).toBe(true)
  })

  test('replicates posts, media machine tags, replies, cross-Mac @mentions, and clock-skew-safe resolutions across peer Macs without sync loops', async () => {
    const dirAir = mkTmp()
    const dirMini = mkTmp()
    let nowAir = 1_700_000_000_000
    let nowMini = 1_700_000_005_000 // mini clock is 5s fast (tests clock-skew safety!)
    const nudgesAir: Array<{pane: string; text: string}> = []
    const nudgesMini: Array<{pane: string; text: string}> = []

    const airAgents: Agent[] = [
      mkAgent({pane: 't145', name: 'acme-lead', cwd: '/Users/dev/VCS/acme', status: 'idle'}),
      mkAgent({pane: 'mini/t4', name: 'mini-renderer', cwd: '/Users/dev/VCS/acme', status: 'idle'}),
    ]
    const miniAgents: Agent[] = [
      mkAgent({pane: 't4', name: 'mini-renderer', cwd: '/Users/dev/VCS/acme', status: 'idle'}),
      mkAgent({pane: 'air/t145', name: 'acme-lead', cwd: '/Users/dev/VCS/acme', status: 'idle'}),
    ]

    let air!: FeedRuntime
    let mini!: FeedRuntime

    air = new FeedRuntime({
      home: '/Users/dev',
      data: dirAir,
      selfHost: 'toms-macbook-air',
      now: () => nowAir,
      agents: () => airAgents,
      peers: () => [{name: 'mini', host: 'toms-mac-mini', state: 'connected'}],
      syncPeer: async (_peer, payload) => JSON.stringify(await mini.handleSocketRequest(JSON.parse(payload) as Record<string, unknown>)),
      enableDecisionModel: false,
      callDecision: async () => '',
      prompt: async (pane, text) => {
        nudgesAir.push({pane, text})
        return true
      },
    })
    mini = new FeedRuntime({
      home: '/Users/dev',
      data: dirMini,
      selfHost: 'toms-mac-mini',
      now: () => nowMini,
      agents: () => miniAgents,
      peers: () => [{name: 'air', host: 'toms-macbook-air', state: 'connected'}],
      syncPeer: async (_peer, payload) => JSON.stringify(await air.handleSocketRequest(JSON.parse(payload) as Record<string, unknown>)),
      enableDecisionModel: false,
      callDecision: async () => '',
      prompt: async (pane, text) => {
        nudgesMini.push({pane, text})
        return true
      },
    })
    runtimes.push(air, mini)

    // 1. Agent on mini posts an explicit review mentioning @air/t145 with a local image on mini.
    const miniPost = await mini.createPost({
      title: 'Render ready on mini',
      body: 'Check this frame on mini.',
      kind: 'review',
      authorPane: 't4',
      cwd: '/Users/dev/VCS/acme',
      media: ['/Users/dev/VCS/acme/qa/frame.png'],
      mentions: ['air/t145', 'user'],
    })
    expect(miniPost.id).toMatch(/^f_[a-f0-9]{6}_0001$/)
    expect(miniPost.machine).toBe('')
    expect(miniPost.media[0]!.machine).toBe('')

    // 2. Sync mini -> air: air translates authorPane -> mini/t4, machine -> mini, media.machine -> mini,
    //    and routes @air/t145 straight to air's owned local pane t145!
    await mini.syncWithPeers()
    const onAir = air.findPost(miniPost.id)
    expect(onAir).toBeDefined()
    expect(onAir!.authorPane).toBe('mini/t4')
    expect(onAir!.machine).toBe('mini')
    expect(onAir!.media[0]!.machine).toBe('mini')

    // Only air (owner of t145) nudges t145; mini NEVER nudges air/t145!
    nowAir += 60_000
    nowMini += 60_000
    air.onPolled(airAgents)
    mini.onPolled(miniAgents)
    expect(nudgesAir.map((n) => n.pane)).toEqual(['t145'])
    expect(nudgesMini).toHaveLength(0)

    // 3. Re-syncing identical state produces zero rev churn (idempotent, no sync loop).
    const airRevBefore = air.summary().rev
    const miniRevBefore = mini.summary().rev
    await air.syncWithPeers()
    await mini.syncWithPeers()
    expect(air.summary().rev).toBe(airRevBefore)
    expect(mini.summary().rev).toBe(miniRevBefore)

    // 4. User resolves the post on air (even though mini's clock is 5s ahead!):
    //    sync propagates resolved status + reply to mini, and mini's fast-clock open copy NEVER resurrects it!
    await air.replyToPost(miniPost.id, {author: 'user', body: 'Looks great, ship it!', resolve: true, via: 'ui'})
    expect(air.findPost(miniPost.id)?.status).toBe('resolved')
    await air.syncWithPeers()
    expect(mini.findPost(miniPost.id)?.status).toBe('resolved')
    expect(mini.findPost(miniPost.id)?.replies.some((r) => r.body === 'Looks great, ship it!')).toBe(true)

    // Syncing back from mini -> air keeps it resolved on both Macs.
    await mini.syncWithPeers()
    expect(air.findPost(miniPost.id)?.status).toBe('resolved')
    expect(mini.findPost(miniPost.id)?.status).toBe('resolved')
  })

  test('feed reads and posts with only their own author as a candidate spend no decision calls', async () => {
    let calls = 0
    const rt = new FeedRuntime({
      home: '/tmp', data: mkTmp(), agents: () => [], prompt: async () => true,
      callDecision: async () => { calls++; return '' },
    })
    runtimes.push(rt)
    const own = await rt.createPost({title: 'Personal update', kind: 'update', authorKind: 'user'})
    const visible = await rt.createPost({title: 'Check the preview', kind: 'review', authorPane: 't1', mentions: ['user']})
    const full = rt.userFeedSnapshot()
    expect(full.all.map(p => p.id)).toContain(own.id)
    expect(full.forYou.map(p => p.id)).toEqual([visible.id])
    expect(rt.userFeedSnapshot({includeAll: false})).toEqual({...full, all: []})
    expect(calls).toBe(0)
  })

  test('minimizes Decisions API calls: 0 calls for routine turns, direct --to user posts, slash commands, and peer syncs; <=1 batched call for 20-agent broadcasts', async () => {
    const dir = mkTmp()
    const now = 1_700_000_000_000
    let apiCalls = 0
    const manyAgents: Agent[] = Array.from({length: 20}, (_, i) =>
      mkAgent({
        pane: `t${i + 1}`,
        name: `worker-${i + 1}`,
        cwd: i < 5 ? '/Users/dev/VCS/acme' : `/Users/dev/VCS/other-${i}`,
        status: 'working',
        screen: 'working...',
      }),
    )

    const rt = new FeedRuntime({
      home: '/Users/dev',
      data: dir,
      selfHost: 'air',
      agents: () => manyAgents,
      now: () => now,
      callDecision: async (line) => {
        apiCalls++
        const parsed = JSON.parse(line) as {request: {questions: Record<string, unknown>}}
        const answers: Record<string, unknown> = {}
        for (const k of Object.keys(parsed.request.questions)) {
          answers[k] = {choice: 'queue', probabilities: {ignore: 0.1, queue: 0.8, urgent: 0.1}}
        }
        return '{"ready":{}}\n' + JSON.stringify({id: 1, ok: true, result: {answers}})
      },
      prompt: async () => true,
    })
    runtimes.push(rt)

    rt.onPolled(manyAgents)

    // 1. Routine finished turn across multiple agents (no media, no question, no cross-agent cue) -> 0 API calls!
    manyAgents[0] = {...manyAgents[0]!, status: 'idle', screen: 'Updated 3 lines in helper.ts and ran unit tests. All 42 tests passed.'}
    manyAgents[1] = {...manyAgents[1]!, status: 'idle', screen: 'Watcher re-armed and waiting for the next event.'}
    rt.onPolled(manyAgents)
    await new Promise((r) => setTimeout(r, 25))
    expect(apiCalls).toBe(0)

    // 2. Explicit direct --to user post with 20 agents running -> 0 API calls!
    const direct = await rt.createPost({
      title: 'Please check hero render',
      body: 'Ready for review on your phone.',
      kind: 'review',
      authorPane: 't1',
      mentions: ['user'],
    })
    await new Promise((r) => setTimeout(r, 25))
    expect(apiCalls).toBe(0)
    expect(direct.userUrgency).toBe('urgent')

    // 3. Terminal slash commands (/compact, /clear) and direct post-ID reply -> 0 API calls!
    rt.onUserSentToPane('t1', '/compact')
    rt.onUserSentToPane('t1', `Resolved ${direct.id} — looks good`)
    await new Promise((r) => setTimeout(r, 25))
    expect(apiCalls).toBe(0)
    expect(rt.findPost(direct.id)?.status).toBe('resolved')

    // 4. Open broadcast post with 20 agents -> capped to AT MOST 1 single batched API call!
    await rt.createPost({
      title: 'Auth schema updated across services',
      body: 'Changed session token format in shared auth helper.',
      kind: 'discovery',
      authorPane: 't1',
    })
    await new Promise((r) => setTimeout(r, 25))
    expect(apiCalls).toBe(1)

    // 5. Peer Mac receiving synced user-targeted post -> 0 API calls & preserves originating userReason!
    const peerDir = mkTmp()
    let peerCalls = 0
    const peer = new FeedRuntime({
      home: '/Users/dev',
      data: peerDir,
      selfHost: 'mini',
      agents: () => [],
      now: () => now,
      callDecision: async () => {
        peerCalls++
        return ''
      },
      prompt: async () => true,
    })
    runtimes.push(peer)
    peer.mergeRemoteSync({
      fromHost: 'air',
      fromName: 'air',
      toName: 'mini',
      posts: [
        {
          ...direct,
          id: 'f_aabbcc_0099',
          status: 'open',
          userScore: 18500,
          userUrgency: 'urgent',
          userReason: 'decision model: urgent (94%)',
        },
      ],
    })
    await new Promise((r) => setTimeout(r, 25))
    expect(peerCalls).toBe(0)
    expect(peer.findPost('f_aabbcc_0099')?.userReason).toBe('decision model: urgent (94%)')
  })

  test('per-story replies keep multi-media posts open, tag exact slide/path for the agent, and re-enqueue repeated replies', async () => {
    const dir = mkTmp()
    let now = 1_760_000_000_000
    let agentStatus: Agent['status'] = 'idle'
    const prompts: Array<{pane: string; text: string}> = []

    const rt = new FeedRuntime({
      home: '/Users/dev',
      data: dir,
      selfHost: 'air',
      agents: () => [mkAgent({pane: 't145', name: 'canvas-v2', status: agentStatus, cwd: '/Users/dev/VCS/canvas'})],
      now: () => now,
      enableDecisionModel: false,
      callDecision: async () => '',
      prompt: async (pane, text) => {
        prompts.push({pane, text})
        return true
      },
    })
    runtimes.push(rt)

    const post = await rt.createPost({
      title: 'Canvas probe 1 gate',
      body: 'Review all 3 clips before render.',
      kind: 'review',
      authorPane: 't145',
      mentions: ['user'],
      media: ['out/preview_p1.mp4', 'out/preview_p2.mp4', 'out/sheet.png'],
      options: ['GO probe', 'Revise first'],
    })
    expect(post.media.length).toBe(3)

    // 1. Reply on story 1/3 while keeping post open (resolve: false)
    const r1 = await rt.replyToPost(post.id, {
      author: 'user',
      body: 'Cut at 0:04 feels abrupt',
      mediaTimeMs: 4250,
      mediaIndex: 1,
      resolve: false,
      via: 'ui',
    })
    expect(r1.ok).toBe(true)
    expect(rt.findPost(post.id)?.status).toBe('open')
    expect(rt.findPost(post.id)?.replies[0]).toMatchObject({
      body: 'Cut at 0:04 feels abrupt',
      mediaTimeMs: 4250,
      mediaIndex: 1,
      mediaCount: 3,
      mediaDisplayPath: 'out/preview_p1.mp4',
      mediaPath: '/Users/dev/VCS/canvas/out/preview_p1.mp4',
    })
    expect(prompts.length).toBe(1)
    expect(prompts[0]!.text).toContain('time_ms="4250"')
    expect(prompts[0]!.text).toContain('slide="1/3"')
    expect(prompts[0]!.text).toContain('media="out/preview_p1.mp4"')
    expect(prompts[0]!.text).toContain('path="/Users/dev/VCS/canvas/out/preview_p1.mp4"')

    // Agent pops its feed (marks post.id as seen) and starts working
    rt.popAgentFeed('t145')
    agentStatus = 'working'
    now += 5000

    // 2. Reply on story 2/3 while agent is busy: MUST clear seen/nudged and re-enqueue as urgent!
    const r2 = await rt.replyToPost(post.id, {
      author: 'user',
      body: 'Audio is 0.3s late on door slam',
      mediaPath: '/Users/dev/VCS/canvas/out/preview_p2.mp4',
      resolve: false,
      via: 'ui',
    })
    expect(r2.ok).toBe(true)
    expect(rt.findPost(post.id)?.status).toBe('open')
    expect(rt.findPost(post.id)?.replies.length).toBe(2)
    expect(rt.findPost(post.id)?.replies[1]).toMatchObject({
      mediaIndex: 2,
      mediaCount: 3,
      mediaDisplayPath: 'out/preview_p2.mp4',
    })
    // Even though agent had already read post.id earlier, the 2nd story reply re-enqueued it!
    const popped = rt.popAgentFeed('t145', {peek: true})
    expect(popped.items.length).toBe(1)
    expect(popped.items[0]!.replies.length).toBe(2)
    expect(popped.items[0]!.reason).toContain('2/3 out/preview_p2.mp4')

    // 3. Image-only reply (empty text + attached reference screenshot) succeeds, delivers [image: ...], and allows preview serving!
    agentStatus = 'idle'
    const refImg = '/Users/dev/Desktop/reference_crop.png'
    const r3 = await rt.replyToPost(post.id, {
      author: 'user',
      body: '',
      images: [refImg],
      mediaTimeMs: 500,
      mediaIndex: 3,
      resolve: false,
      via: 'ui',
    })
    expect(r3.ok).toBe(true)
    expect(rt.findPost(post.id)?.replies[2]?.mediaTimeMs).toBeUndefined()
    expect(rt.findPost(post.id)?.replies[2]).toMatchObject({
      body: '',
      images: [refImg],
      mediaIndex: 3,
      mediaCount: 3,
    })
    expect(prompts[prompts.length - 1]!.text).toContain('slide="3/3"')
    expect(prompts[prompts.length - 1]!.text).toContain(`[image: ${refImg}]`)
    expect(rt.isMediaPathAllowed(refImg, '').ok).toBe(true)

    // 4. Follow-up reply AFTER post is resolved: keeps status === 'resolved' while still queueing/delivering to busy agent!
    rt.resolvePost(post.id, 'user')
    expect(rt.findPost(post.id)?.status).toBe('resolved')
    agentStatus = 'working'
    const r4 = await rt.replyToPost(post.id, {
      author: 'user',
      body: 'One more note after closing: also trim 0.2s from the outro',
      resolve: false,
      via: 'ui',
    })
    expect(r4.ok).toBe(true)
    expect(rt.findPost(post.id)?.status).toBe('resolved')
    expect(rt.findPost(post.id)?.replies.length).toBe(4)
    // Follow-up reply on closed post is NOT pruned from agent queue before the agent reads it!
    const afterClosePop = rt.popAgentFeed('t145', {peek: true})
    expect(afterClosePop.items.length).toBe(1)
    expect(afterClosePop.items[0]!.replies.length).toBe(4)

    // 5. Cross-Mac follow-up reply on a resolved post when owning agent is busy on mini:
    // mini merges the undelivered user reply from air and pings its local agent once it goes idle!
    const dirAir = mkTmp()
    const dirMini = mkTmp()
    let miniStatus: Agent['status'] = 'working'
    const miniPrompts: Array<{pane: string; text: string}> = []
    const rtMini = new FeedRuntime({
      home: '/Users/dev',
      data: dirMini,
      selfHost: 'mini',
      enableDecisionModel: false,
      now: () => now,
      agents: () => [mkAgent({pane: 't200', name: 'canvas-mini', cwd: '/Users/dev/VCS/canvas', status: miniStatus})],
      callDecision: async () => '',
      prompt: async (pane, text) => {
        miniPrompts.push({pane, text})
        return true
      },
    })
    const rtAir = new FeedRuntime({
      home: '/Users/dev',
      data: dirAir,
      selfHost: 'air',
      enableDecisionModel: false,
      now: () => now,
      agents: () => [mkAgent({pane: 'mini/t200', name: 'canvas-mini', cwd: '/Users/dev/VCS/canvas', status: 'working'})],
      peers: () => [{name: 'mini', host: 'mini', state: 'connected'}],
      callDecision: async () => '',
      prompt: async () => false,
    })
    runtimes.push(rtMini, rtAir)

    const miniPost = await rtMini.createPost({
      title: 'Mini resolved clip',
      body: 'Clip ready.',
      kind: 'review',
      authorPane: 't200',
      mentions: ['user'],
    })
    rtMini.resolvePost(miniPost.id, 'user')
    rtAir.mergeRemoteSync({fromHost: 'mini', fromName: 'mini', toName: 'air', posts: rtMini.exportSyncPosts()})
    // User replies from air to the resolved post while mini's agent is busy
    const crossReply = await rtAir.replyToPost(miniPost.id, {
      author: 'user',
      body: 'Actually please double check the audio fade at 0:07',
      resolve: false,
      via: 'ui',
    })
    expect(crossReply.ok).toBe(true)
    if (crossReply.ok) expect(crossReply.delivered).toBe(false)
    // Peer sync lands on mini while mini's agent is still working -> queued with followUpReply
    rtMini.mergeRemoteSync({fromHost: 'air', fromName: 'air', toName: 'mini', posts: rtAir.exportSyncPosts()})
    expect(rtMini.popAgentFeed('t200', {peek: true}).items.length).toBe(1)
    expect(miniPrompts.length).toBe(0)
    // When mini's agent goes idle, mini pings it once!
    miniStatus = 'idle'
    now += 60_000
    rtMini.onPolled([mkAgent({pane: 't200', name: 'canvas-mini', cwd: '/Users/dev/VCS/canvas', status: 'idle'})])
    expect(miniPrompts.length).toBe(1)
    expect(miniPrompts[0]!.pane).toBe('t200')
    expect(miniPrompts[0]!.text).toContain('Mini resolved clip')
  })

  test('cleanTurnBody, clipTurnBodyTail, and summarizeTurnTitle strip TUI dividers/code snippets and unwrap bullets', () => {
    const rawScreen = [
      '─────────────────────────────────────── Conversation compacted ───────────────────────────────────────',
      "  p='/Users/dev/VCS/projects/acme/documents/handoff/canvas-v3-status.md'; L=open(p)",
      '  eet with avatars, timestamps, and a docked comment + photo composer',
      '  (app/Sources/Reflex/InboxView.swift, web/app.js).',
      '  • Always-on follow-up replies: busy agents receive queued follow-up replies',
      '  cleanly via followUpReply: true.',
      '  Release & Fleet Verification',
      '  • air: 0.1.187 installed, reflex feed --all --json → ok:',
      '  True',
    ].join('\n')

    const cleaned = cleanTurnBody(rawScreen)
    expect(cleaned).not.toContain('Conversation compacted')
    expect(cleaned).not.toContain('────')
    // Wrapped bullet continuations unwrapped cleanly
    expect(cleaned).toContain('- Always-on follow-up replies: busy agents receive queued follow-up replies cleanly via followUpReply: true.')
    expect(cleaned).toContain('- air: 0.1.187 installed, reflex feed --all --json → ok: True')
    // Standalone TUI section heading promoted cleanly with blank line spacing
    expect(cleaned).toContain('\n\n### Release & Fleet Verification\n')

    // clipTurnBodyTail never slices mid-word and drops orphaned leading lowercase fragments
    const longBody = `${'a'.repeat(50)}\n\n### Section One\n- First complete bullet point here.\n\n### Section Two\n- Second complete bullet point here.`
    const clipped = clipTurnBodyTail(longBody, 90)
    expect(clipped.startsWith('### Section') || clipped.startsWith('- ')).toBe(true)

    const fragBody = clipTurnBodyTail('eet with avatars.\n- Real bullet starts here.', 1600)
    expect(fragBody).toBe('- Real bullet starts here.')

    // summarizeTurnTitle skips divider banners, code assignments, and leading fragments
    const title = summarizeTurnTitle(cleaned, 'reflex', 'discovery', [])
    expect(title).not.toContain('────')
    expect(title).not.toContain("p='/Users/")
    expect(title).not.toContain('Conversation compacted')
    expect(title).toBe('Release & Fleet Verification')
  })

  test('openPostSession and replyToPost resume closed sessions, rebind sibling posts, coalesce concurrent resumes, and wake paused sandboxes', async () => {
    const dir = mkTmp()
    let now = 2_000_000
    let agents: Agent[] = [
      mkAgent({pane: 't10', name: 'feed-worker', kind: 'claude', cwd: '/Users/dev/VCS/acme', status: 'idle', session: 'sess-aaa', profile: 'tom'}),
    ]
    const prompts: Array<{pane: string; text: string}> = []
    const resumes: Array<{postId: string; authorPane: string; authorSession: string; authorKind: string; authorProfile: string; promptText: string; machine: string}> = []
    let nextResumedPane = 80
    let paneLiveOverride: ((pane: string) => boolean) | null = null
    const downMachines = new Set<string>()
    const wokenMachines: string[] = []
    let resumeDelayMs = 0

    const rt = new FeedRuntime({
      home: '/Users/dev',
      data: dir,
      enableDecisionModel: false,
      now: () => now,
      agents: () => agents,
      isPaneLive: async (pane) => (paneLiveOverride ? paneLiveOverride(pane) : agents.some((a) => a.pane === pane)),
      isMachineDown: (m) => downMachines.has(m),
      wakeMachine: async (m) => {
        wokenMachines.push(m)
        downMachines.delete(m)
        return true
      },
      resumePostSession: async (req) => {
        resumes.push({
          postId: req.postId,
          authorPane: req.authorPane,
          authorSession: req.authorSession,
          authorKind: req.authorKind,
          authorProfile: req.authorProfile,
          promptText: req.promptText,
          machine: req.machine,
        })
        if (resumeDelayMs > 0) await new Promise((r) => setTimeout(r, resumeDelayMs))
        const bare = `t${nextResumedPane++}`
        const pane = req.machine ? `${req.machine}/${bare}` : bare
        return {ok: true, pane, session: req.authorSession || 'sess-recovered'}
      },
      callDecision: async () => '',
      prompt: async (pane, text) => {
        prompts.push({pane, text})
        return agents.some((a) => a.pane === pane) && (paneLiveOverride ? paneLiveOverride(pane) : true)
      },
    })
    runtimes.push(rt)

    // 1. Posts capture authorSession from live agent
    const post1 = await rt.createPost({title: 'First post', body: 'Check clip', kind: 'review', authorPane: 't10', mentions: ['user']})
    const post2 = await rt.createPost({title: 'Second post', body: 'Follow-up', kind: 'update', authorPane: 't10', mentions: ['user']})
    expect(post1.authorSession).toBe('sess-aaa')
    expect(post2.authorSession).toBe('sess-aaa')

    // While live: openPostSession returns live pane with zero resumes
    const openLive = await rt.openPostSession(post1.id)
    expect(openLive.ok).toBe(true)
    if (openLive.ok) {
      expect(openLive.pane).toBe('t10')
      expect(openLive.resumed).toBe(false)
    }
    expect(resumes).toHaveLength(0)

    // 2. Session closes -> openPostSession resumes and rebinds BOTH sibling posts
    agents = []
    resumeDelayMs = 25
    const [openA, openB] = await Promise.all([rt.openPostSession(post1.id), rt.openPostSession(post1.id)])
    resumeDelayMs = 0
    expect(openA.ok && openB.ok).toBe(true)
    expect(resumes).toHaveLength(1) // Coalesced concurrent opens -> never double-spawns
    expect(resumes[0]!.authorSession).toBe('sess-aaa')
    expect(resumes[0]!.authorProfile).toBe('tom')
    expect(resumes[0]!.promptText).toBe('')
    if (openA.ok && openB.ok) {
      expect(openA.pane).toBe('t80')
      expect(openB.pane).toBe('t80')
      expect(openA.resumed).toBe(true)
    }
    expect(rt.findPost(post1.id)?.authorPane).toBe('t80')
    expect(rt.findPost(post2.id)?.authorPane).toBe('t80')

    // 3. Rapid reply right after resume (before poll adds t80 to agents) enqueues on t80 instead of double-resuming!
    const rapidReply = await rt.replyToPost(post1.id, {author: 'user', body: 'Also check fade-out', resolve: false, via: 'ui'})
    expect(rapidReply.ok).toBe(true)
    if (rapidReply.ok) {
      expect(rapidReply.resumed).toBe(false)
      expect(rapidReply.delivered).toBe(false)
      expect(rapidReply.pane).toBe('t80')
    }
    expect(resumes).toHaveLength(1)
    expect(rt.popAgentFeed('t80', {peek: true}).items.map((i) => i.id)).toContain(post1.id)

    // 4. Advance past boot window while t80 is closed -> replyToPost resumes & continues with reply as initial prompt!
    now += 35_000
    const replyResume = await rt.replyToPost(post2.id, {author: 'user', body: 'Ship v2 with tighter timing', resolve: true, via: 'ui'})
    expect(replyResume.ok).toBe(true)
    if (replyResume.ok) {
      expect(replyResume.delivered).toBe(true)
      expect(replyResume.resumed).toBe(true)
      expect(replyResume.pane).toBe('t81')
      expect(replyResume.post.authorPane).toBe('t81')
      expect(replyResume.post.replies[replyResume.post.replies.length - 1]!.delivered).toBe(true)
    }
    expect(resumes).toHaveLength(2)
    expect(resumes[1]!.promptText).toContain('<reflex-feed reply to=')
    expect(resumes[1]!.promptText).toContain('Ship v2 with tighter timing')
    expect(rt.findPost(post1.id)?.authorPane).toBe('t81')

    // 5. Stale poll cache: agents still briefly lists t81 as idle, but terminal exited right before next poll
    agents = [mkAgent({pane: 't81', name: 'feed-worker', kind: 'claude', cwd: '/Users/dev/VCS/acme', status: 'idle', session: 'sess-aaa', profile: 'tom'})]
    rt.onPolled(agents) // clears t81 from recentlyResumedPanes
    paneLiveOverride = (p) => p !== 't81'
    const staleFallback = await rt.replyToPost(post2.id, {author: 'user', body: 'One more tweak after exit', resolve: false, via: 'ui'})
    paneLiveOverride = null
    expect(staleFallback.ok).toBe(true)
    if (staleFallback.ok) {
      expect(staleFallback.delivered).toBe(true)
      expect(staleFallback.resumed).toBe(true)
      expect(staleFallback.pane).toBe('t82')
    }
    expect(resumes).toHaveLength(3)

    // 6. Paused sandbox wakes first and attaches/prompts live if session survived pause (zero duplicate resume!)
    agents = [mkAgent({pane: 'workbench/t3', name: 'wb-agent', kind: 'agy', cwd: '/home/user/repo', status: 'idle', session: 'agy-conv-1'})]
    const wbPost = await rt.createPost({title: 'Workbench build', body: 'Ready', kind: 'review', authorPane: 'workbench/t3', mentions: ['user']})
    downMachines.add('workbench')
    const wbOpen = await rt.openPostSession(wbPost.id)
    expect(wokenMachines).toEqual(['workbench'])
    expect(wbOpen.ok).toBe(true)
    if (wbOpen.ok) {
      expect(wbOpen.pane).toBe('workbench/t3')
      expect(wbOpen.resumed).toBe(false)
    }
    expect(resumes).toHaveLength(3) // Did NOT double-resume surviving sandbox session!
  })

  test('onPolled backfills authorSession, rebinds manually resumed sessions, and cross-Mac sync auto-resumes offline replies', async () => {
    const dirMini = mkTmp()
    const dirAir = mkTmp()
    let now = 3_000_000
    let miniAgents: Agent[] = [mkAgent({pane: 't50', name: 'agy-dev', kind: 'agy', cwd: '/Users/dev/VCS/reflex', status: 'working', session: ''})]
    let cachedSession = ''
    const miniResumes: Array<{authorSession: string; promptText: string}> = []

    const rtMini = new FeedRuntime({
      home: '/Users/dev',
      data: dirMini,
      selfHost: 'mini',
      enableDecisionModel: false,
      now: () => now,
      agents: () => miniAgents,
      sessionForPane: (pane) => (pane === 't50' ? cachedSession : ''),
      resumePostSession: async (req) => {
        miniResumes.push({authorSession: req.authorSession, promptText: req.promptText})
        return {ok: true, pane: 't99', session: req.authorSession}
      },
      callDecision: async () => '',
      prompt: async () => false,
    })
    const rtAir = new FeedRuntime({
      home: '/Users/dev',
      data: dirAir,
      selfHost: 'air',
      enableDecisionModel: false,
      now: () => now,
      agents: () => [],
      peers: () => [{name: 'mini', host: 'mini', state: 'connected'}],
      // Simulate mini unreachable from air when replying
      resumePostSession: async () => ({ok: false, error: 'mini offline'}),
      callDecision: async () => '',
      prompt: async () => false,
    })
    runtimes.push(rtMini, rtAir)

    // Post created before gate hook cached the agy session id
    const p = await rtMini.createPost({title: 'Agy draft', body: 'Needs review', kind: 'review', authorPane: 't50', mentions: ['user']})
    expect(p.authorSession).toBeUndefined()

    // Hook later learns session id -> onPolled backfills p.authorSession
    cachedSession = 'agy-uuid-777'
    rtMini.onPolled(miniAgents)
    expect(rtMini.findPost(p.id)?.authorSession).toBe('agy-uuid-777')

    // If user manually resumes agy-uuid-777 in another pane (t61) while t50 is gone, onPolled rebinds authorPane
    miniAgents = [mkAgent({pane: 't61', name: 'agy-dev', kind: 'agy', cwd: '/Users/dev/VCS/reflex', status: 'idle', session: 'agy-uuid-777'})]
    rtMini.onPolled(miniAgents)
    expect(rtMini.findPost(p.id)?.authorPane).toBe('t61')

    // Sync to air, then close t61 on mini while mini is offline from air
    rtAir.mergeRemoteSync({fromHost: 'mini', fromName: 'mini', toName: 'air', posts: rtMini.exportSyncPosts()})
    expect(rtAir.findPost(p.id)?.authorSession).toBe('agy-uuid-777')
    expect(rtAir.findPost(p.id)?.authorPane).toBe('mini/t61')
    miniAgents = []

    // User replies on air while mini is offline -> reply saved undelivered
    const airReply = await rtAir.replyToPost(p.id, {author: 'user', body: 'Go ahead and ship', resolve: true, via: 'ui'})
    expect(airReply.ok).toBe(true)
    if (airReply.ok) {
      expect(airReply.delivered).toBe(false)
      expect(airReply.resumed).toBe(false)
    }

    // Mini reconnects and syncs -> mini owns closed session and auto-resumes with the synced user reply!
    rtMini.mergeRemoteSync({fromHost: 'air', fromName: 'air', toName: 'mini', posts: rtAir.exportSyncPosts()})
    await new Promise((r) => setTimeout(r, 20))
    expect(miniResumes).toHaveLength(1)
    expect(miniResumes[0]!.authorSession).toBe('agy-uuid-777')
    expect(miniResumes[0]!.promptText).toContain('Go ahead and ship')
    expect(rtMini.findPost(p.id)?.authorPane).toBe('t99')
    expect(rtMini.findPost(p.id)?.replies[0]?.delivered).toBe(true)

    // Re-syncing back to air propagates the rebound pane (mini/t99) cleanly
    rtAir.mergeRemoteSync({fromHost: 'mini', fromName: 'mini', toName: 'air', posts: rtMini.exportSyncPosts()})
    expect(rtAir.findPost(p.id)?.authorPane).toBe('mini/t99')
  })

  test('POST /api/feed/open endpoint resolves and resumes closed author sessions cleanly', async () => {
    const dir = mkTmp()
    const cfg: Cfg = {
      sock: join(dir, 'h.sock'),
      core: join(dir, 'c.sock'),
      shell: '/bin/zsh',
      backend: 'core',
      link: join(dir, 'l.sock'),
      bind: '127.0.0.1',
      port: 0,
      token: 'tok',
      jev: '/usr/bin/true',
      harness: 'claude',
      threshold: 6000,
      home: '/Users/dev',
      data: dir,
      web: dir,
      scan: '/usr/bin/true',
      undo: 0,
      shown: false,
    }
    const d = new Daemon(cfg)
    try {
      const post = await d.feed.createPost({
        title: 'Closed author post',
        body: 'Check me',
        kind: 'review',
        authorPane: 't40',
        authorKind: 'claude',
        authorSession: 'sess-http-1',
        cwd: '/Users/dev/VCS/acme',
        mentions: ['user'],
      })
      d.resumeFeedPostSession = async (req) => ({ok: true, pane: 't41', session: req.authorSession})
      const raw = String(
        await d.endpoint(
          '/api/feed/open',
          {method: 'POST', path: '/api/feed/open', query: [], headers: [], body: JSON.stringify({id: post.id})},
          {t: 'obj', fields: [['id', {t: 'str', v: post.id}]]},
        ),
      )
      const parsed = JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4)) as {ok: boolean; pane: string; resumed: boolean}
      expect(parsed.ok).toBe(true)
      expect(parsed.pane).toBe('t41')
      expect(parsed.resumed).toBe(true)
      expect(d.feed.findPost(post.id)?.authorPane).toBe('t41')
    } finally {
      d.close()
    }
  })

  test('busy replies on passive open posts survive PreToolUse hints, coalesce with zero cooldown, and skip duplicate flush if popped early', async () => {
    const dir = mkTmp()
    let now = 4_000_000
    let status: Agent['status'] = 'working'
    const prompts: Array<{pane: string; text: string}> = []

    const rt = new FeedRuntime({
      home: '/Users/dev',
      data: dir,
      selfHost: 'air',
      enableDecisionModel: false,
      now: () => now,
      agents: () => [mkAgent({pane: 't1', name: 'video-worker', kind: 'claude', cwd: '/Users/dev/VCS/canvas', status})],
      callDecision: async () => '',
      prompt: async (pane, text) => {
        prompts.push({pane, text})
        return true
      },
    })
    runtimes.push(rt)

    // Open PASSIVE post (previously silently dropped on idle nudge because source !== 'explicit' && status === 'open')
    const passivePost = await rt.createPost({
      title: 'Draft preview clip ready',
      body: 'Rendered preview frame.',
      kind: 'review',
      source: 'passive',
      authorPane: 't1',
      mentions: ['user'],
    })

    // 1. User replies while t1 is working -> queued directly (never interrupts mid-turn)
    const r1 = await rt.replyToPost(passivePost.id, {author: 'user', body: 'Hold off on rendering v3', resolve: false, via: 'ui'})
    expect(r1.ok).toBe(true)
    if (r1.ok) {
      expect(r1.delivered).toBe(false)
      expect(r1.queued).toBe(true)
    }
    expect(prompts).toHaveLength(0)

    // 2. Simulate Claude PreToolUse consuming the lightweight hook hint mid-turn (clears pendingHint!)
    const hint = rt.consumeHookHint('t1')
    expect(hint.hint).toContain('reflex feed')

    // 3. Second rapid user reply 1s later while still working -> coalesced with reply #1
    now += 1_000
    const r2 = await rt.replyToPost(passivePost.id, {author: 'user', body: 'Also bump fps to 24', resolve: false, via: 'ui'})
    expect(r2.ok).toBe(true)
    expect(prompts).toHaveLength(0)

    // 4. Agent transitions to idle just 1s later (zero 15s cooldown wait!) -> flushes ACTUAL reply payloads directly
    now += 1_000
    status = 'idle'
    rt.onPolled([mkAgent({pane: 't1', name: 'video-worker', kind: 'claude', cwd: '/Users/dev/VCS/canvas', status: 'idle'})])
    await new Promise((r) => setTimeout(r, 15))
    expect(prompts).toHaveLength(1)
    expect(prompts[0]!.pane).toBe('t1')
    expect(prompts[0]!.text).toContain('<reflex-feed reply to=')
    expect(prompts[0]!.text).toContain('Hold off on rendering v3')
    expect(prompts[0]!.text).toContain('Also bump fps to 24')
    expect(prompts[0]!.text).not.toContain('Run `reflex feed` to read')
    expect(rt.findPost(passivePost.id)?.replies.every((r) => r.delivered)).toBe(true)

    // 5. If the agent DOES pop its feed mid-turn before going idle, onPolled MUST NOT double-deliver!
    status = 'working'
    rt.onPolled([mkAgent({pane: 't1', name: 'video-worker', kind: 'claude', cwd: '/Users/dev/VCS/canvas', status: 'working'})])
    await rt.replyToPost(passivePost.id, {author: 'user', body: 'Read this via CLI', resolve: false, via: 'ui'})
    const popped = rt.popAgentFeed('t1')
    expect(popped.items.map((i) => i.id)).toContain(passivePost.id)
    status = 'idle'
    now += 2_000
    rt.onPolled([mkAgent({pane: 't1', name: 'video-worker', kind: 'claude', cwd: '/Users/dev/VCS/canvas', status: 'idle'})])
    await new Promise((r) => setTimeout(r, 15))
    expect(prompts).toHaveLength(1) // Still 1 — never double-delivered!
  })

  test('agent-to-agent replies deliver instantly when ready, flush on idle when busy, continue two-way threads, and auto-resume closed sessions within cap', async () => {
    const dir = mkTmp()
    let now = 5_000_000
    let agents: Agent[] = [
      mkAgent({pane: 't1', name: 'author-bot', kind: 'claude', cwd: '/Users/dev/VCS/reflex', status: 'idle', session: 'sess-author'}),
      mkAgent({pane: 't2', name: 'reviewer-bot', kind: 'codex', cwd: '/Users/dev/VCS/reflex', status: 'working', session: 'sess-reviewer'}),
    ]
    const prompts: Array<{pane: string; text: string}> = []
    const resumes: Array<{authorPane: string; authorSession: string; authorKind: string; promptText: string}> = []
    let nextPaneNum = 90

    const rt = new FeedRuntime({
      home: '/Users/dev',
      data: dir,
      selfHost: 'air',
      enableDecisionModel: false,
      now: () => now,
      agents: () => agents,
      resumePostSession: async (req) => {
        resumes.push({
          authorPane: req.authorPane,
          authorSession: req.authorSession,
          authorKind: req.authorKind,
          promptText: req.promptText,
        })
        return {ok: true, pane: `t${nextPaneNum++}`, session: req.authorSession}
      },
      callDecision: async () => '',
      prompt: async (pane, text) => {
        prompts.push({pane, text})
        return true
      },
    })
    runtimes.push(rt)

    const post = await rt.createPost({
      title: 'Auth refactor ready',
      body: 'Please verify token handling.',
      kind: 'review',
      authorPane: 't1',
    })

    // 1. Agent B replies to ready Agent A -> INSTANT delivery with from/pane attributes (0 polls!)
    const bReply = await rt.replyToPost(post.id, {
      author: 't2',
      body: 'Found race condition in refreshToken()',
      resolve: false,
      via: 'agent',
    })
    expect(bReply.ok).toBe(true)
    if (bReply.ok) {
      expect(bReply.delivered).toBe(true)
      expect(bReply.resumed).toBe(false)
      expect(bReply.pane).toBe('t1')
    }
    expect(prompts).toHaveLength(1)
    expect(prompts[0]!.pane).toBe('t1')
    expect(prompts[0]!.text).toContain('from="codex · reviewer-bot"')
    expect(prompts[0]!.text).toContain('pane="t2"')
    expect(prompts[0]!.text).toContain('Found race condition in refreshToken()')

    // 2. Agent A replies back on its OWN post while thread participant Agent B (t2) is busy -> queued direct, flushed on idle!
    const aReply = await rt.replyToPost(post.id, {
      author: 't1',
      body: 'Good catch — can you patch refreshToken() too?',
      resolve: false,
      via: 'agent',
    })
    expect(aReply.ok).toBe(true)
    if (aReply.ok) {
      expect(aReply.delivered).toBe(false)
      expect(aReply.queued).toBe(true)
      expect(aReply.pane).toBe('t2')
    }
    expect(prompts).toHaveLength(1) // Still 1 while t2 is busy

    agents = [
      agents[0]!,
      {...agents[1]!, status: 'idle'},
    ]
    now += 1_000
    rt.onPolled(agents)
    await new Promise((r) => setTimeout(r, 15))
    expect(prompts).toHaveLength(2)
    expect(prompts[1]!.pane).toBe('t2')
    expect(prompts[1]!.text).toContain('from="claude · author-bot"')
    expect(prompts[1]!.text).toContain('Good catch — can you patch refreshToken() too?')

    // 3. Thread participant Agent B closes -> Agent A replies on its own post -> AUTO-RESUMES Agent B!
    agents = [agents[0]!] // t2 closed
    now += 35_000
    const aReplyClosed = await rt.replyToPost(post.id, {
      author: 't1',
      body: 'Also add a regression test for concurrent refresh.',
      resolve: false,
      via: 'agent',
    })
    expect(aReplyClosed.ok).toBe(true)
    if (aReplyClosed.ok) {
      expect(aReplyClosed.delivered).toBe(true)
      expect(aReplyClosed.resumed).toBe(true)
      expect(aReplyClosed.pane).toBe('t90')
    }
    expect(resumes).toHaveLength(1)
    expect(resumes[0]!.authorSession).toBe('sess-reviewer')
    expect(resumes[0]!.authorKind).toBe('codex')
    expect(resumes[0]!.promptText).toContain('Also add a regression test for concurrent refresh.')

    // 4. Bounded per-post cap on agent-triggered auto-resumes (MAX_AGENT_AUTO_RESUMES_PER_POST = 4):
    //    We already used 1 on this post. Now close Agent A and have Agent B (t90) send 4 more replies across close cycles:
    //    3 more auto-resumes succeed (total = 4), the 5th stays bounded (no resume!), while a USER reply STILL resumes!
    agents = [mkAgent({pane: 't90', name: 'reviewer-bot', kind: 'codex', cwd: '/Users/dev/VCS/reflex', status: 'idle', session: 'sess-reviewer'})]
    for (let i = 0; i < 3; i++) {
      now += 35_000 // expire recentlyResumedPanes boot window so target is offline again
      const r = await rt.replyToPost(post.id, {author: 't90', body: `Ping author #${i + 2}`, resolve: false, via: 'agent'})
      expect(r.ok && r.resumed).toBe(true)
    }
    expect(resumes).toHaveLength(FP.MAX_AGENT_AUTO_RESUMES_PER_POST)

    // 5th agent reply while offline -> over per-post cap -> MUST NOT auto-resume!
    now += 35_000
    const capped = await rt.replyToPost(post.id, {author: 't90', body: 'Over cap ping', resolve: false, via: 'agent'})
    expect(capped.ok).toBe(true)
    if (capped.ok) {
      expect(capped.resumed).toBe(false)
      expect(capped.delivered).toBe(false)
    }
    expect(resumes).toHaveLength(FP.MAX_AGENT_AUTO_RESUMES_PER_POST)

    // User reply on the same post STILL auto-resumes immediately (human always overrides agent cap)!
    const userOverride = await rt.replyToPost(post.id, {author: 'user', body: 'Human override: resume and finish', resolve: false, via: 'ui'})
    expect(userOverride.ok).toBe(true)
    if (userOverride.ok) {
      expect(userOverride.resumed).toBe(true)
      expect(userOverride.delivered).toBe(true)
    }
    expect(resumes).toHaveLength(FP.MAX_AGENT_AUTO_RESUMES_PER_POST + 1)
  })

  test('cross-Mac agent-to-agent replies auto-resume closed sessions and flush busy sessions via mergeRemoteSync', async () => {
    const dirAir = mkTmp()
    const dirMini = mkTmp()
    let now = 6_000_000
    let airAgents: Agent[] = [
      mkAgent({pane: 't10', name: 'air-lead', kind: 'claude', cwd: '/Users/dev/VCS/reflex', status: 'idle', session: 'sess-air-10'}),
    ]
    const miniAgents: Agent[] = [
      mkAgent({pane: 't20', name: 'mini-worker', kind: 'codex', cwd: '/Users/dev/VCS/reflex', status: 'idle', session: 'sess-mini-20'}),
    ]
    const airPrompts: Array<{pane: string; text: string}> = []
    const airResumes: Array<{authorSession: string; promptText: string}> = []

    const rtAir = new FeedRuntime({
      home: '/Users/dev',
      data: dirAir,
      selfHost: 'air',
      enableDecisionModel: false,
      now: () => now,
      agents: () => airAgents,
      peers: () => [{name: 'mini', host: 'mini', state: 'connected'}],
      resumePostSession: async (req) => {
        airResumes.push({authorSession: req.authorSession, promptText: req.promptText})
        return {ok: true, pane: 't95', session: req.authorSession}
      },
      callDecision: async () => '',
      prompt: async (pane, text) => {
        airPrompts.push({pane, text})
        return true
      },
    })
    const rtMini = new FeedRuntime({
      home: '/Users/dev',
      data: dirMini,
      selfHost: 'mini',
      enableDecisionModel: false,
      now: () => now,
      agents: () => miniAgents,
      peers: () => [{name: 'air', host: 'air', state: 'connected'}],
      resumePostSession: async () => ({ok: false, error: 'air temporarily unreachable'}),
      callDecision: async () => '',
      prompt: async () => false,
    })
    runtimes.push(rtAir, rtMini)

    const p = await rtAir.createPost({title: 'Cross-Mac task', body: 'Need mini benchmark.', kind: 'review', authorPane: 't10'})
    rtMini.mergeRemoteSync({fromHost: 'air', fromName: 'air', toName: 'mini', posts: rtAir.exportSyncPosts()})

    // Close t10 on air; mini's agent replies while air is unreachable -> synced later -> air auto-resumes t10 as t95!
    airAgents = []
    const miniReply1 = await rtMini.replyToPost(p.id, {
      author: 't20',
      body: 'Benchmark done: p99 dropped 40%',
      resolve: false,
      via: 'agent',
    })
    expect(miniReply1.ok).toBe(true)

    rtAir.mergeRemoteSync({fromHost: 'mini', fromName: 'mini', toName: 'air', posts: rtMini.exportSyncPosts()})
    await new Promise((r) => setTimeout(r, 20))
    expect(airResumes).toHaveLength(1)
    expect(airResumes[0]!.authorSession).toBe('sess-air-10')
    expect(airResumes[0]!.promptText).toContain('from="codex · mini-worker"')
    expect(airResumes[0]!.promptText).toContain('pane="mini/t20"')
    expect(airResumes[0]!.promptText).toContain('Benchmark done: p99 dropped 40%')
    expect(rtAir.findPost(p.id)?.authorPane).toBe('t95')

    // Sync rebound pane + delivery receipt back to mini
    rtMini.mergeRemoteSync({fromHost: 'air', fromName: 'air', toName: 'mini', posts: rtAir.exportSyncPosts()})
    expect(rtMini.findPost(p.id)?.authorPane).toBe('air/t95')
    expect(rtMini.findPost(p.id)?.replies[0]?.delivered).toBe(true)

    // Now t95 is live & working on air; mini sends a 2nd agent reply -> queued direct on air -> flushes full payload on idle!
    now += 35_000
    airAgents = [mkAgent({pane: 't95', name: 'air-lead', kind: 'claude', cwd: '/Users/dev/VCS/reflex', status: 'working', session: 'sess-air-10'})]
    rtAir.onPolled(airAgents)
    await rtMini.replyToPost(p.id, {
      author: 't20',
      body: 'Also uploaded flamegraph CSV',
      resolve: false,
      via: 'agent',
    })
    rtAir.mergeRemoteSync({fromHost: 'mini', fromName: 'mini', toName: 'air', posts: rtMini.exportSyncPosts()})
    expect(airPrompts).toHaveLength(0)

    airAgents = [{...airAgents[0]!, status: 'idle'}]
    now += 1_000
    rtAir.onPolled(airAgents)
    await new Promise((r) => setTimeout(r, 15))
    expect(airPrompts).toHaveLength(1)
    expect(airPrompts[0]!.pane).toBe('t95')
    expect(airPrompts[0]!.text).toContain('Also uploaded flamegraph CSV')
    expect(airPrompts[0]!.text).toContain('from="codex · mini-worker"')
  })
})

test('a peer pull repairs a hostname from an earlier push even without a live session label', async () => {
  const rt = new FeedRuntime({
    home: '/tmp', data: mkTmp(), selfHost: 'air', enableDecisionModel: false,
    agents: () => [mkAgent({pane: 'desk-1/t3b', session: ''})],
    peers: () => [{name: 'desk-1', host: 'anh', state: 'connected'}],
    callDecision: async () => '', prompt: async () => false,
  })
  runtimes.push(rt)
  const post = await rt.createPost({title: 'Discovery', kind: 'discovery', authorPane: 'anh.localnet/t3b', mentions: ['user']})
  post.authorSession = 'remote-session'
  rt.mergeRemoteSync({fromHost: 'anh.localnet', fromName: 'desk-1', posts: []})
  expect(post.machine).toBe('desk-1')
  expect(await rt.openPostSession(post.id)).toMatchObject({ok: true, resumed: false, pane: 'desk-1/t3b'})
})

test('parent posts skip scoring, target the exact terminal, coalesce and remain browsable after read', async () => {
  const parent = mkAgent({pane: 't1', status: 'working'})
  const agents = [parent, mkAgent({pane: 'mini/t1', name: 'parent'}), mkAgent({pane: 't2', parent: 't1'})]
  const prompts: string[] = []
  let calls = 0
  const rt = new FeedRuntime({
    home: '/tmp', data: mkTmp(), agents: () => agents,
    callDecision: async () => { calls++; return '' },
    prompt: async (pane, text) => { prompts.push(pane + ' ' + text); return true },
  })
  runtimes.push(rt)
  const post = {op: 'post', title: 'Need input', pane: 't2', mentions: ['parent'], kind: 'question'}
  expect(await rt.handleSocketRequest({...post, pane: 't1'})).toMatchObject({ok: false})
  rt.onPolled(agents)
  await rt.handleSocketRequest(post)
  await rt.handleSocketRequest({...post, title: 'Review ready'})
  rt.onPolled(agents)
  expect(calls).toBe(0)
  expect(prompts).toHaveLength(0)
  expect(rt.popAgentFeed('mini/t1').items).toHaveLength(0)
  expect(rt.userFeedSnapshot().forYou).toHaveLength(0)
  parent.status = 'idle'
  rt.onPolled(agents)
  await Bun.sleep(5)
  rt.onPolled(agents)
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('t1 [reflex feed: 2 child updates')
  expect(rt.popAgentFeed('t1').items).toHaveLength(2)
  expect(rt.popAgentFeed('t1').items).toHaveLength(0)
  const history = await rt.handleSocketRequest({op: 'feed', pane: 't1', scope: 'children'})
  expect(history.posts).toHaveLength(2)
  expect(rt.allPostsSnapshot({parentPane: 'mini/t1'}).posts).toHaveLength(0)
})

test('only the deferred permission survives exit and restart, retrying a failed wake', async () => {
  const data = mkTmp()
  const agents = [mkAgent({pane: 't1', status: 'idle'})]
  const h = {pane: 't2', parent: 't1', name: 'review', created: '42', kind: 'permission', stop: '', message: ''}
  let now = 100000
  let attempts = 0
  function start() {
    const rt = new FeedRuntime({
      data, home: '/tmp', agents: () => agents, now: () => now,
      callDecision: async () => '', prompt: async () => ++attempts > 1,
    })
    const events = new ChildEvents(post => { void rt.createPost(post) }, 30000)
    return {rt, events}
  }
  const {rt, events} = start()
  events.poll([h], [])
  events.decision('t2', 'defer')
  expect(rt.userFeedSnapshot().forYou).toHaveLength(1)
  const exited = {...h, finished: true}
  events.poll([exited], [])
  rt.onPolled(agents)
  await Bun.sleep(5)
  now += 6000
  rt.onPolled(agents)
  await Bun.sleep(5)
  expect(attempts).toBe(2)
  rt.stop()
  const next = start()
  runtimes.push(next.rt)
  next.events.poll([exited], [])
  next.rt.onPolled(agents)
  expect(attempts).toBe(2)
  const posts = next.rt.popAgentFeed('t1').items
  expect(posts).toHaveLength(1)
  expect(posts[0]?.title).toContain('deferred')
})

test('CLI posts to the parent and reads child history over the real feed socket', async () => {
  const data = mkTmp()
  const rt = new FeedRuntime({
    data, home: data, agents: () => [mkAgent({pane: 't1'}), mkAgent({pane: 't2', parent: 't1'})],
    callDecision: async () => '', prompt: async () => true,
  })
  runtimes.push(rt)
  await rt.startSocket()
  async function cli(pane: string, ...args: string[]) {
    const proc = Bun.spawn(['sh', join(import.meta.dir, '../../scripts/reflex.sh'), ...args, '--json'], {
      env: {...process.env, HOME: data, REFLEX_DATA: data, REFLEX_FEED_SOCKET: rt.sockPath, HC_TERMINAL_ID: pane},
      stdout: 'pipe', stderr: 'pipe',
    })
    const [code, out, err] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    expect(code, err).toBe(0)
    return JSON.parse(out)
  }
  const result = await cli('t2', 'post', 'Review complete', '--for', 'parent')
  expect(result.post.parentPane).toBe('t1')
  expect((await cli('t1', 'feed', '--children')).posts[0].id).toBe(result.post.id)
  expect((await cli('t1', 'feed')).items[0].id).toBe(result.post.id)
  expect((await cli('t1', 'feed')).items).toHaveLength(0)
})

test('child permission reminders follow the live prompt and keep command text private', async () => {
  const h = {pane: 't2', parent: 't1', name: 'helper', created: '42', kind: 'permission', stop: '', message: ''}
  const screen = [' Bash command', '╌'.repeat(80), ' mysql -e "DROP DATABASE private_name"', '╌'.repeat(80),
    ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'].join('\n')
  const child = mkAgent({pane: h.pane, status: 'blocked', screen})
  const rt = new FeedRuntime({
    data: mkTmp(), home: '/tmp', agents: () => [mkAgent({pane: 't1'}), child],
    callDecision: async () => '', prompt: async () => true, enableDecisionModel: false,
  })
  runtimes.push(rt)
  const observe = () => new ChildEvents(p => { void rt.createPost(p) }, 0, key => rt.clearChildWait(key))
  const notes = observe()
  notes.poll([h], [child])
  const wait = rt.userFeedSnapshot().all[0]!
  expect(wait.body).toContain('database drop or truncate')
  expect(wait.body).not.toContain('private_name')
  const restarted = observe()
  restarted.poll([h], [child])
  restarted.poll([h], [])
  restarted.poll([h], [{...child, status: 'unknown'}])
  expect(rt.userFeedSnapshot().all).toHaveLength(1)
  restarted.poll([h], [{...child, status: 'working'}])
  expect(rt.findPost(wait.id)?.status).toBe('resolved')
  expect(rt.popAgentFeed('t1').items).toHaveLength(0)
  restarted.poll([h], [child])
  expect(rt.userFeedSnapshot().all).toHaveLength(1)
  restarted.poll([{...h, finished: true}], [])
  expect(rt.userFeedSnapshot().all).toEqual([])

  const next = {...h, created: '43'}
  restarted.poll([next], [child])
  restarted.decision(h.pane, 'defer')
  restarted.decision(h.pane, 'defer')
  restarted.poll([next], [{...child, status: 'idle'}])
  expect(rt.userFeedSnapshot().forYou.map(p => p.title)).toEqual(['t2 helper had a permission deferred'])
})

test('a parent can address a child that never posted, including after restart', async () => {
  const data = mkTmp()
  const agents = [mkAgent({pane: 't1'}), mkAgent({pane: 't2', parent: 't1', session: 'exact', profile: 'work'})]
  const h = {pane: 't2', name: 'review', parent: 't1', created: '42', kind: ''}
  let resumes = 0
  const prompts: string[] = []
  const start = () => new FeedRuntime({
    data, home: data, agents: () => agents, callDecision: async () => '',
    prompt: async pane => { prompts.push(pane); return true },
    resumePostSession: async req => {
      resumes++
      expect(req).toMatchObject({authorSession: 'exact', authorProfile: 'work', authorKind: 'claude', promptText: ''})
      await Bun.sleep(5)
      return {ok: true, pane: 't9'}
    },
  })
  const before = start()
  before.observeChildren([h])
  agents.pop()
  before.observeChildren([{...h, finished: true}])
  before.stop()
  const rt = start()
  runtimes.push(rt)
  expect(rt.userFeedSnapshot().all).toHaveLength(0)
  const send = (id: string) => rt.handleSocketRequest({op: 'post', pane: 't1', mentions: [id], title: 'Check @all in this example'})
  const results = await Promise.all([send('review'), send('t2')])
  expect(results.every(r => r.ok)).toBe(true)
  expect(resumes).toBe(1)
  agents.push(mkAgent({pane: 't9', session: 'exact', status: 'idle'}), mkAgent({pane: 'mini/t2', name: 'review'}))
  rt.onPolled(agents)
  await Bun.sleep(5)
  expect(prompts).toEqual(['t9'])
  expect(rt.popAgentFeed('mini/t2').items).toHaveLength(0)
  expect(rt.popAgentFeed('t9').items).toHaveLength(2)
  expect(await rt.handleSocketRequest({op: 'post', pane: 't9', mentions: ['parent'], title: 'Done'})).toMatchObject({ok: true})
  expect(rt.popAgentFeed('t1').items.map(p => p.title)).toEqual(['Done'])
  rt.cancelChild('t9')
  agents.splice(1)
  expect(await send('t2')).toMatchObject({ok: false})
  expect(resumes).toBe(1)
})

test('missing sessions, cancelled children and ambiguous names never start a replacement', async () => {
  let resumes = 0
  const rt = new FeedRuntime({
    data: mkTmp(), home: '/tmp', agents: () => [], callDecision: async () => '', prompt: async () => true,
    resumePostSession: async () => { resumes++; return {ok: true, pane: 't5'} },
  })
  runtimes.push(rt)
  const h = {pane: 't2', name: 'review', parent: 't1', created: '42', kind: '', finished: true, harness: 'claude', cwd: '/tmp'}
  rt.observeChildren([h, {...h, pane: 't3', session: 'cancelled', cancelled: true}])
  for (const id of ['review', 't2', 't3']) {
    expect(await rt.handleSocketRequest({op: 'post', pane: 't1', mentions: [id], title: 'Follow up'})).toMatchObject({ok: false})
  }
  expect(rt.userFeedSnapshot().all).toHaveLength(0)
  const post = await rt.createPost({authorPane: 't3', title: 'Review', authorKind: 'claude', cwd: '/tmp', authorSession: 'cancelled'})
  await rt.replyToPost(post.id, {author: 't1', via: 'cli', body: 'Continue'})
  expect(resumes).toBe(0)
})

test('retire old child notices on load and sync without removing authored updates', async () => {
  const data = mkTmp()
  const start = () => new FeedRuntime({data, home: data, agents: () => [], callDecision: async () => '', prompt: async () => true})
  const before = start()
  const input = {authorPane: 't2', authorName: 'review', parentPane: 't1', mentions: ['parent'], tags: ['child', 'exit']}
  const legacy = await before.createPost({...input, title: 't2 review exited with code 0'})
  await before.createPost({...input, title: 'Exit handling is fixed'})
  before.stop()
  const rt = start()
  runtimes.push(rt)
  rt.mergeRemoteSync({fromHost: 'mini', fromName: 'mini', posts: [legacy]})
  expect(rt.userFeedSnapshot().all.map(p => p.title)).toEqual(['Exit handling is fixed'])
})

test('explicit audiences and passive quotes cannot accidentally alert other agents', async () => {
  const agents = [mkAgent({pane: 't1'}), mkAgent({pane: 't2'})]
  const rt = new FeedRuntime({data: mkTmp(), home: '/tmp', agents: () => agents, callDecision: async () => '', prompt: async () => true})
  runtimes.push(rt)
  const input = {authorPane: 't1', title: 'Urgent decision needed @t2 @all', kind: 'blocker'}
  const post = await rt.createPost({...input, mentions: ['user']})
  expect(post.mentions).toEqual(['user'])
  expect(rt.popAgentFeed('t2').items).toHaveLength(0)
  expect((await rt.createPost({...input, source: 'passive'})).mentions).toEqual([])
})
