import {expect, test} from 'bun:test'
import {chmodSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {budgetExhausted, jevEnv, JevSession, needsRespawn, responseId, withRequestId} from '../src/jev.ts'
import {decisionOpts, pingRequest} from '../src/main.ts'
import {buildGateJevRequest} from '../src/gate.ts'
import {buildPassiveExtractRequest} from '../src/feed-decision.ts'
import * as R from '../src/route.ts'

test('jev framing helpers: rewrite id, extract responseId, detect budget respawn', () => {
  expect(withRequestId('{"id":1,"op":"jev","request":{}}\n', 1)).toBe('{"id":1,"op":"jev","request":{}}\n')
  expect(withRequestId('{"id":1,"op":"jev","request":{}}\n', 42)).toBe('{"id":42,"op":"jev","request":{}}\n')
  expect(withRequestId('{"op":"jev","request":{}}\n', 7)).toBe('{"id":7,"op":"jev","request":{}}\n')
  expect(responseId('{"id":42,"ok":true,"result":{}}')).toBe(42)
  expect(responseId('{"id":null,"ok":false}')).toBeNull()
  expect(needsRespawn('{"id":1,"ok":false,"error":{"code":1,"message":"Jev budget exhausted"}}')).toBe(true)
  expect(needsRespawn('{"id":1,"ok":false,"error":{"code":124,"message":"session deadline passed"}}')).toBe(true)
  for (const message of ['jev session recycled', 'jev-fabric serve exited'])
    expect(needsRespawn(JSON.stringify({ok: false, error: {code: 1, message}}))).toBe(true)
  expect(needsRespawn('{"id":1,"ok":false,"error":{"code":1,"message":"network timeout"}}')).toBe(false)
  expect(needsRespawn('{"id":1,"ok":true,"result":{}}')).toBe(false)
})

test('JevSession keeps one warm serve child across calls and respawns on budget exhaustion', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-jev-'))
  try {
    const bin = join(dir, 'fake-jev-fabric')
    // Warm mock: prints {"ready":...}, handles 2 calls per process, then returns budget exhausted.
    writeFileSync(
      bin,
      `#!/usr/bin/env python3
import json, os, sys
print(json.dumps({"ready": {"protocol": 2, "pid": os.getpid()}}), flush=True)
n = 0
def strict_pairs(pairs):
    d = {}
    for k, v in pairs:
        if k in d:
            raise ValueError("duplicate key: " + k)
        d[k] = v
    return d
for line in sys.stdin:
    line = line.strip()
    if not line: continue
    req = json.loads(line, object_pairs_hook=strict_pairs)
    n += 1
    if n > 2:
        print(json.dumps({"id": req.get("id"), "ok": False, "error": {"code": 1, "message": "Jev budget exhausted"}}), flush=True)
        continue
    print(json.dumps({"id": req.get("id"), "ok": True, "result": {"answers": {"ready": {"noul": 0.99}}, "pid": os.getpid(), "call": n}}), flush=True)
`,
    )
    chmodSync(bin, 0o755)
    const s = new JevSession(bin, 1500)
    try {
      const req = '{"id":1,"op":"jev","request":{"state":"hi","questions":{"ready":{"type":"noul","instructions":"ok?"}}}}\n'
      const out1 = await s.call(req, 1048576, 5000)
      const out2 = await s.call(req, 1048576, 5000)
      const out3 = await s.call(req, 1048576, 5000)

      expect(R.response(out1).ok).toBe(true)
      expect(R.response(out2).ok).toBe(true)
      expect(R.response(out3).ok).toBe(true)

      const pid1 = JSON.parse(out1.split('\n')[1]!).result.pid
      const pid2 = JSON.parse(out2.split('\n')[1]!).result.pid
      const pid3 = JSON.parse(out3.split('\n')[1]!).result.pid
      // First two calls reuse the exact same warm child; third hits budget and transparently respawns.
      expect(pid1).toBe(pid2)
      expect(pid3).not.toBe(pid1)
    } finally {
      s.close()
    }
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

test('JevSession falls back cleanly for one-shot EOF mocks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-jev-oneshot-'))
  try {
    const bin = join(dir, 'oneshot')
    writeFileSync(
      bin,
      `#!/bin/sh
cat > /dev/null
echo banner
echo '{"ok":true,"result":{"answers":{"ready":{"noul":0.95}}}}'
`,
    )
    chmodSync(bin, 0o755)
    const s = new JevSession(bin, 150)
    try {
      const out = await s.call('{"id":1,"op":"jev","request":{}}\n', 1048576, 5000)
      expect(R.response(out).ok).toBe(true)
    } finally {
      s.close()
    }
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

test('TypeSafe pins Jev 1.16 across setup, routing, feed and guard with either context setting', () => {
  for (const jevLongContext of [false, true]) {
    const opts = decisionOpts({jevProvider: 'typesafe', jevLongContext})
    const lines = [
      pingRequest(opts),
      R.request('fix', '/', [], [], [], '', opts),
      buildPassiveExtractRequest({pane:'t1', name:'worker', kind:'claude', cwd:'/', title:''}, '', '', 'done', [], [], opts),
      buildGateJevRequest({source:'hook', harness:'claude', cwd:'/', machine:'', isolatedEnvironment:false,
        hasVerifiedUserMessages:false, userMessages:[], tool:'Bash', command:'pwd', promptReason:''}, opts),
    ]
    for (const line of lines) {
      const {op, request} = JSON.parse(line)
      expect(op).toBe('decide')
      expect(request.provider).toBe('typesafe')
      expect(request.model).toBe('jev-1.16.0')
      expect(request.providerOptions).toEqual(jevLongContext ? {longContext:true} : undefined)
    }
  }
})

test('decide protocol: gemini, openai, typesafe longContext, 1-folder fallback, errors, refusals and budget recycle', async () => {
  expect(decisionOpts({jevProvider: 'typesafe', jevLongContext: true})).toEqual({useDecide: true, provider: 'typesafe', longContext: true})
  expect(decisionOpts({jevProvider: 'gemini', jevLongContext: false})).toEqual({useDecide: true, provider: 'gemini', longContext: false})
  expect(decisionOpts({jevProvider: 'openai', jevLongContext: false})).toEqual({useDecide: true, provider: 'openai', longContext: false})
  expect(decisionOpts({jevProvider: 'subq', jevLongContext: false})).toEqual({useDecide: false, provider: 'subq', longContext: false})

  // jevEnv strips non-legacy providers from JEV_PROVIDER so `jev-fabric serve` boots cleanly.
  const gemEnv = jevEnv({JEV_PROVIDER: 'gemini', JEV_CREDENTIAL_COMMAND: '["op","read"]'})
  expect(gemEnv.DECISION_PROVIDER).toBe('gemini')
  expect(gemEnv.JEV_PROVIDER).toBeUndefined()
  expect(gemEnv.DECISION_CREDENTIAL_COMMAND).toBe('["op","read"]')
  const tsEnv = jevEnv({JEV_PROVIDER: 'typesafe'})
  expect(tsEnv.JEV_PROVIDER).toBe('typesafe')
  expect(tsEnv.DECISION_PROVIDER).toBe('typesafe')

  const pingGemini = JSON.parse(pingRequest({useDecide: true, provider: 'gemini'}))
  expect(pingGemini.op).toBe('decide')
  expect(pingGemini.request.provider).toBe('gemini')
  expect(pingGemini.request.model).toBe('gemini-decision-2')
  expect(pingGemini.request.providerOptions).toBeUndefined()

  const pingLong = JSON.parse(pingRequest({useDecide: true, provider: 'typesafe', longContext: true}))
  expect(pingLong.op).toBe('decide')
  expect(pingLong.request.provider).toBe('typesafe')
  expect(pingLong.request.providerOptions).toEqual({longContext: true})

  // Single folder emits 2 choice options (f0 + none) so Gemini/OpenAI minItems:2 succeeds.
  const oneFolder = [{path: '/Users/me/VCS/app', name: 'app', desc: 'demo', recent: '', branch: 'main', age: 1, uses: 1}]
  const reqGemini = JSON.parse(R.request('fix bug', '/Users/me', [], oneFolder, [], '', {useDecide: true, provider: 'gemini'}))
  expect(reqGemini.op).toBe('decide')
  expect(reqGemini.request.provider).toBe('gemini')
  expect(reqGemini.request.model).toBe('gemini-decision-2')
  expect(Object.keys(reqGemini.request.questions.folder.criteria)).toEqual(['f0', 'none'])

  // Choosing 'none' falls back to choose instead of acting.
  const noneOut =
    '{"ready":{}}\n' +
    JSON.stringify({
      id: 1,
      ok: true,
      result: {
        status: 'ok',
        answers: {folder: {type: 'choice', choice: 'none', probabilities: {f0: 0.1, none: 0.9}}},
      },
    })
  const dNone = R.decideOutput(noneOut, 'fix bug', '/Users/me', 'claude', 6000, [], oneFolder, [])
  expect(dNone.d).toBe('choose')

  // Provider refusal on a routing choice asks the user rather than acting.
  const refusedOut =
    '{"ready":{}}\n' +
    JSON.stringify({
      id: 1,
      ok: true,
      result: {
        status: 'ok',
        answers: {folder: {type: 'refusal', reason: 'SAFETY', message: 'blocked'}},
      },
    })
  const dRefused = R.decideOutput(refusedOut, 'fix bug', '/Users/me', 'claude', 6000, [], oneFolder, [])
  expect(dRefused.d).toBe('choose')

  // Decide status:"error" surfaces provider raw error cleanly.
  const errOut =
    '{"ready":{}}\n' +
    JSON.stringify({
      id: 1,
      ok: true,
      result: {
        status: 'error',
        httpStatus: 403,
        error: {code: 403, message: 'decision HTTP status 403'},
        raw: {error: {message: 'API key not valid'}},
        budget: {callsRemaining: 499, tokensRemaining: 5000000, exhausted: true},
      },
    })
  const rErr = R.response(errOut)
  expect(rErr.ok).toBe(false)
  if (!rErr.ok) expect(rErr.msg).toContain('API key not valid')

  expect(budgetExhausted(errOut.split('\n')[1]!)).toBe(true)
  expect(needsRespawn('{"id":1,"ok":false,"error":{"code":1,"message":"decision budget exhausted"}}')).toBe(true)

  // Warm session recycles AFTER returning a decide envelope whose budget.exhausted is true.
  const dir = mkdtempSync(join(tmpdir(), 'rx-decide-recycle-'))
  try {
    const bin = join(dir, 'fake-jev-fabric')
    writeFileSync(
      bin,
      `#!/usr/bin/env python3
import json, os, sys
print(json.dumps({"ready": {"protocol": 2, "pid": os.getpid()}}), flush=True)
n = 0
for line in sys.stdin:
    line = line.strip()
    if not line: continue
    req = json.loads(line)
    n += 1
    if n == 1:
        print(json.dumps({"id": req.get("id"), "ok": True, "result": {"status": "error", "httpStatus": 500, "raw": {"error": {"message": "upstream 500"}}, "budget": {"exhausted": True}, "pid": os.getpid()}}), flush=True)
    else:
        print(json.dumps({"id": req.get("id"), "ok": True, "result": {"status": "ok", "answers": {"ready": {"type": "boolean", "probability": 0.98}}, "budget": {"exhausted": False}, "pid": os.getpid()}}), flush=True)
`,
    )
    chmodSync(bin, 0o755)
    const s = new JevSession(bin, 1500)
    try {
      const p = pingRequest({useDecide: true, provider: 'gemini'})
      const out1 = await s.call(p, 1048576, 5000)
      const out2 = await s.call(p, 1048576, 5000)
      const pid1 = JSON.parse(out1.split('\n')[1]!).result.pid
      const pid2 = JSON.parse(out2.split('\n')[1]!).result.pid
      expect(R.response(out1).ok).toBe(false)
      expect(pid2).not.toBe(pid1)
    } finally {
      s.close()
    }
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

test('Ask sends bounded inline previews with state references only to vision providers', () => {
  const data = '/9j/2Q=='
  const items = ['/tmp/private', 'https://example.org', '/9j/!!!!', '/9j/' + 'A'.repeat(524288), ...Array(6).fill(data)]
    .map(v => ({t: 'str' as const, v}))
  for (const provider of ['typesafe', 'subq', 'gemini', 'openai', 'vercel', 'openrouter', 'unknown']) {
    const opts = decisionOpts({jevProvider: provider, jevLongContext: false})
    expect(R.previews({t: 'arr', items}, provider)).toEqual([])
    const images = R.previews({t: 'arr', items: items.slice(4)}, provider)
    const line = (pics?: string[]) => R.request('fix', '/', [], [], [], '', opts, pics)
    expect(line([])).toBe(line())
    expect(line()).not.toContain('attachment-')
    expect(R.previews(undefined, provider)).toEqual([])
    if (['vercel', 'openrouter', 'unknown'].includes(provider)) {
      expect(line(images)).toBe(line())
      continue
    }
    const {op, request} = JSON.parse(line(images))
    expect(op).toBe('decide')
    expect(request.provider).toBe(provider)
    expect(request.images).toHaveLength(4)
    for (let n = 1; n <= 4; n++) {
      const ref = 'attachment-' + n
      expect(request.state).toContain(ref)
      expect(request.images[n-1]).toEqual({ref, mimeType: 'image/jpeg', data})
    }
  }
})
