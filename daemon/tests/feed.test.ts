import {afterEach, describe, expect, test} from 'bun:test'
import {mkdtempSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {
  buildFeedScoreRequest,
  buildPassiveExtractRequest,
  buildResolutionCheckRequest,
  parseFeedScoreResponse,
  parsePassiveExtractResponse,
  parseResolutionCheckResponse,
} from '../src/feed-decision.ts'
import * as FP from '../src/feed-policy.ts'
import {FeedRuntime} from '../src/feed-runtime.ts'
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
    cwd: '/Users/tom/VCS/linkme',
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
      'Side-by-side comparison ready at qa/18_A_master_vs_v2_13.25-17.0.mp4.',
      'Keyframes: `qa/18_v2_D_fan_24fps.jpg`, /tmp/preview_final.png, and ~/Desktop/shot.webp.',
      'Remote render: mini:/Users/tom/renders/clip.mov.',
      'Do not treat https://example.com/fake.png as local.',
    ].join('\n')

    const media = FP.extractMediaPaths(body, '/Users/tom/VCS/linkme', '', ['research/FLAWLESS.md'], '/Users/tom')
    expect(media.map((m) => [m.kind, m.machine, m.path])).toEqual([
      ['file', '', '/Users/tom/VCS/linkme/research/FLAWLESS.md'],
      ['video', '', '/Users/tom/VCS/linkme/qa/18_A_master_vs_v2_13.25-17.0.mp4'],
      ['image', '', '/Users/tom/VCS/linkme/qa/18_v2_D_fan_24fps.jpg'],
      ['image', '', '/tmp/preview_final.png'],
      ['image', '', '/Users/tom/Desktop/shot.webp'],
      ['video', 'mini', '/Users/tom/renders/clip.mov'],
    ])
  })

  test('decision-model builders support multi-provider decide protocol (gemini, openai, typesafe)', () => {
    const post = {
      id: 'f_0001',
      kind: 'decision' as const,
      authorPane: 't145',
      authorName: 'linkme-lead',
      authorKind: 'claude',
      project: 'linkme',
      machine: '',
      cwd: '/Users/tom/VCS/linkme',
      title: 'Accept minor SKYX flaws or fix first?',
      body: '10 videos have minor flaws; 1 is flawless.',
      mentions: [],
      tags: ['skyx'],
      media: [],
    }
    const subs = [
      {id: 'user', isUser: true, name: 'user', kind: 'human', project: '', machine: '', cwd: '', parent: '', title: '', brief: '', recent: ''},
      {id: 'mini/t9', isUser: false, name: 'renderer', kind: 'codex', project: 'reflex', machine: 'mini', cwd: '/Users/tom/VCS/reflex', parent: '', title: 'render skyx', brief: 'SKYX pipeline', recent: ''},
    ]

    const {line, keyToId} = buildFeedScoreRequest(post, subs, {useDecide: true, provider: 'gemini'})
    expect(line).toContain('"op":"decide"')
    expect(line).toContain('"provider":"gemini"')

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
    const a = mkAgent({pane: 't145', name: 'linkme-lead'})
    const req = buildPassiveExtractRequest(a, 'linkme', '', 'Please judge qa/18.mp4', [], [], {useDecide: true, provider: 'openai'})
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

    const {keyToPostId} = buildResolutionCheckRequest('Accept the 10 minor ones', [{id: 'f_0001', kind: 'decision', title: 'SKYX minors?', body: 'accept or fix?'}])
    const resOut = '{"ready":{}}\n' + JSON.stringify({id: 1, ok: true, result: {answers: {post_0: {noul: 0.91}}}})
    expect(parseResolutionCheckResponse(resOut, keyToPostId)).toEqual(['f_0001'])
  })
})

describe('FeedRuntime end-to-end (cross-project, non-duplicative, media, persistence)', () => {
  test('routes across projects & machines via decision model, pops per-agent feed, delivers user replies, and persists', async () => {
    const dir = mkTmp()
    const promptsSent: Array<{pane: string; text: string}> = []
    let agents: Agent[] = [
      mkAgent({pane: 't145', name: 'linkme-lead', cwd: '/Users/tom/VCS/linkme', status: 'idle'}),
      mkAgent({pane: 't1g8', name: 'skyx-audio', cwd: '/Users/tom/VCS/linkme', parent: 't145', status: 'working'}),
      mkAgent({pane: 'mini/t4', name: 'cross-repo-worker', cwd: '/Users/tom/VCS/video-tools', status: 'idle', title: 'ffmpeg pipeline'}),
    ]

    const rt = new FeedRuntime({
      home: '/Users/tom',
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
      title: 'SKYX v2 comparison ready',
      body: 'Judge qa/18_A_master_vs_v2.mp4 — blades spin now; accept minors or fix first?',
      kind: 'decision',
      authorPane: 't145',
      options: ['Accept minors', 'Fix top 4 minors first'],
    })

    // Allow async decision model scoring to settle.
    await new Promise((r) => setTimeout(r, 25))

    expect(post.media).toHaveLength(1)
    expect(post.media[0]!.kind).toBe('video')
    expect(post.media[0]!.path).toBe('/Users/tom/VCS/linkme/qa/18_A_master_vs_v2.mp4')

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
      home: '/Users/tom',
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

  test('passive extraction captures unresolved turns non-duplicatively and explicit post supersedes passive', async () => {
    const dir = mkTmp()
    let now = 1_700_000_000_000
    let agents: Agent[] = [
      mkAgent({pane: 't145', name: 'linkme-lead', status: 'working', screen: 'working...'}),
    ]
    const rt = new FeedRuntime({
      home: '/Users/tom',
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
        name: 'linkme-lead',
        status: 'idle',
        screen: 'Net bar was flawless, only 1 of 16 is flawless. Decide whether minor is acceptable or fix first. Side-by-side at qa/18_A_master_vs_v2.mp4 for you to judge.',
      }),
    ]
    rt.onPolled(agents)
    await new Promise((r) => setTimeout(r, 20))

    const snap1 = rt.userFeedSnapshot()
    expect(snap1.forYou).toHaveLength(1)
    expect(snap1.forYou[0]!.source).toBe('passive')
    expect(snap1.forYou[0]!.media[0]!.path).toBe('/Users/tom/VCS/linkme/qa/18_A_master_vs_v2.mp4')
    const passiveId = snap1.forYou[0]!.id

    // Repeating working -> idle with the same content does NOT create a duplicate!
    agents = [mkAgent({pane: 't145', name: 'linkme-lead', status: 'working', screen: 'thinking'})]
    rt.onPolled(agents)
    agents = [
      mkAgent({
        pane: 't145',
        name: 'linkme-lead',
        status: 'idle',
        screen: 'Net bar was flawless, only 1 of 16 is flawless. Decide whether minor is acceptable or fix first. Side-by-side at qa/18_A_master_vs_v2.mp4 for you to judge.',
      }),
    ]
    rt.onPolled(agents)
    await new Promise((r) => setTimeout(r, 20))
    expect(rt.userFeedSnapshot().forYou).toHaveLength(1)

    // Explicit post covering the same video/topic supersedes the passive post cleanly!
    const explicit = await rt.createPost({
      title: 'SKYX flawless bar decision',
      body: 'Only 1 of 16 is flawless; decide whether minor is acceptable. Preview qa/18_A_master_vs_v2.mp4.',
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
    const agents = [mkAgent({pane: 't145', name: 'linkme-lead', cwd: '/Users/tom/VCS/linkme', status: 'idle'})]

    const rt = new FeedRuntime({
      home: '/Users/tom',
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
      title: 'Accept minor SKYX flaws?',
      body: `Check ${imgPath}`,
      mentions: ['user'],
    })
    expect(resp.ok).toBe(true)
    const postId = (resp.post as {id: string}).id

    // Media security gate: referenced image allowed; secrets & non-media denied.
    expect(rt.isMediaPathAllowed(imgPath, '').ok).toBe(true)
    expect(rt.isMediaPathAllowed('/Users/tom/.ssh/id_ed25519', '').ok).toBe(false)
    expect(rt.isMediaPathAllowed('/Users/tom/VCS/linkme/.env', '').ok).toBe(false)
    expect(rt.isMediaPathAllowed('/etc/passwd', '').ok).toBe(false)

    // User answers directly in terminal -> auto-resolves!
    rt.onUserSentToPane('t145', 'Yes, accept the minor SKYX flaws and ship.')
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
      home: '/Users/tom',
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

      const partial = await d.serveMedia(new Request('http://127.0.0.1/api/media', {headers: {range: 'bytes=4-9'}}), videoPath, '')
      expect(partial.status).toBe(206)
      expect(partial.headers.get('content-range')).toBe('bytes 4-9/16')
      expect(await partial.text()).toBe('456789')

      const denied = await d.serveMedia(new Request('http://127.0.0.1/api/media'), '/Users/tom/.ssh/id_rsa', '')
      expect(denied.status).toBe(403)
    } finally {
      d.close()
    }
  })
})
