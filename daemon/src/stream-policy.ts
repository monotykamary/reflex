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

// Only wait for a renderer ACK on replaceable motion. A different
// envelope, a replay or a final write must not wait behind that ACK.
export function deferSpinner(cosmetic: boolean, outstanding: boolean, replay: boolean, final: boolean) {
  return {hold: cosmetic && outstanding && !replay && !final}
}

// The first paint always gets a chance to establish progress. Subsequent
// paints wait for drain or ACK when a slow parser or link is saturated.
export function paintBlocked(outstanding: boolean, full: boolean, slow: boolean, buffered: boolean, overBudget: boolean) {
  return {blocked: outstanding && (full || slow || buffered || overBudget)}
}

// A side chain starts at an acknowledged primary base. Pressure pauses
// scheduling, it must never redirect a dependent patch onto another socket.
export function sideRoute(bound: boolean, primaryPending: boolean, sidePending: boolean, priority: boolean) {
  return {side: bound && !primaryPending && (sidePending || !priority)}
}

export function sidePressure(outstanding: boolean, fast: boolean, aged: boolean, large: boolean, full: boolean, priority: boolean, buffered: boolean) {
  return {pause: outstanding && (!fast || aged || large || full || priority || buffered)}
}

export function repairAllowed(negotiated: boolean, pending: boolean, covered: boolean, wrapped: boolean) {
  return {repair: negotiated && pending && covered && !wrapped}
}

export function echoReserve(fresh: boolean, interactive: boolean, one: boolean, side: boolean) {
  return {reserve: fresh && interactive && one && !side}
}

export function keepQuic(datagrams: boolean, connected: boolean, buffered: boolean, exhausted: boolean) {
  return {keep: datagrams && connected && !buffered && !exhausted}
}
