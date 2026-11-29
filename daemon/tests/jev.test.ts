import {expect, test} from 'bun:test'
import {chmodSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {JevSession, needsRespawn, responseId, withRequestId} from '../src/jev.ts'
import * as R from '../src/route.ts'

test('jev framing helpers: rewrite id, extract responseId, detect budget respawn', () => {
  expect(withRequestId('{"id":1,"op":"jev","request":{}}\n', 1)).toBe('{"id":1,"op":"jev","request":{}}\n')
  expect(withRequestId('{"id":1,"op":"jev","request":{}}\n', 42)).toBe('{"id":42,"op":"jev","request":{}}\n')
  expect(withRequestId('{"op":"jev","request":{}}\n', 7)).toBe('{"id":7,"op":"jev","request":{}}\n')
  expect(responseId('{"id":42,"ok":true,"result":{}}')).toBe(42)
  expect(responseId('{"id":null,"ok":false}')).toBeNull()
  expect(needsRespawn('{"id":1,"ok":false,"error":{"code":1,"message":"Jev budget exhausted"}}')).toBe(true)
  expect(needsRespawn('{"id":1,"ok":false,"error":{"code":124,"message":"session deadline passed"}}')).toBe(true)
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
