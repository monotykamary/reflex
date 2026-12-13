// Pure decisions exercised against daemon/laws/stream.ts.
export function syncStart(start: number, begin: boolean, now: number) {
  return begin ? start || now : 0
}

export function bypassParser(passthrough: boolean, queued: boolean) {
  return passthrough && !queued
}

export function schedulePaint(ready: boolean, dirty: boolean, armed: boolean, hidden: boolean, full: boolean,
  recovering: boolean, outstanding: boolean) {
  const active = ready && dirty && !armed && !hidden && !(recovering && outstanding)
  return {paint: active && !full, watchdog: active && full}
}

// Compare completed deltas only. A reattach costs a replay, so ignore
// small absolute differences as well as small relative differences.
export function preferBytes(samples: number, input: number, output: number) {
  return samples >= 120 && output >= input + 8192 && output * 4 >= input * 5
}
