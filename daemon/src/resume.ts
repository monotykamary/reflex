// Single owner per remote conversation. UI wake, automatic restoration and
// feed replies can all arrive before terminal.run has even returned a pane.
import {newClaim} from './policies.ts'
import * as Hc from './hc.ts'
import * as Js from './js.ts'
import type {J, Res} from './js.ts'

type Target = {machine: string; kind: string; session: string; profile: string}
export type Receipt = Res<{pane: string; detail: string}>

export function keyOf(t: Target) {
  const id = /^pi(-fabric)?$/.test(t.kind) ? t.session.match(/_([^/_]+)\.jsonl$/)?.[1] ?? t.session : t.session
  return JSON.stringify([t.machine, t.kind, t.profile, id])
}

export class RemoteResumes {
  constructor(private readonly now = () => Date.now()) {}
  private pending = new Map<string, {step: ReturnType<typeof newClaim>; work: Promise<Receipt>}>()
  // A new terminal can still have its login shell in front on the next list.
  private starting = new Map<string, {pane: string; until: number}>()

  async run(t: Target, list: () => Promise<Res<J>>, restarting: () => Set<string>,
    launch: () => Promise<Receipt>, reuse: (pane: string) => Promise<Receipt>): Promise<Receipt> {
    const key = keyOf(t)
    const other = this.pending.get(key)
    const step = other?.step ?? newClaim()
    if (!step(true).claim) {
      const result = await other!.work
      return result.ok ? reuse(result.v.pane) : result
    }
    // Publish ownership before the first async lookup, even for a reentrant list().
    const work = Promise.resolve().then(async (): Promise<Receipt> => {
      const snapshot = await list()
      if (!snapshot.ok) return snapshot
      const terminals = Js.get(snapshot.v, 'terminals')
      if (terminals?.t !== 'arr') return Js.fail(1, 'missing terminal snapshot for ' + t.machine)
      const machines = Js.asList(Js.get(snapshot.v, 'machines'))
      const connected = machines.some(m => Js.textAt(m, 'name') === t.machine && Js.textAt(m, 'state') === 'connected')
      const recent = restarting()
      for (const [id, {pane, until}] of this.starting) {
        if (until <= this.now()) this.starting.delete(id)
        else recent.add(pane)
      }
      const owner = terminals.items.find(x => {
        const pane = Js.textAt(x, 'address')
        return pane.startsWith(t.machine + '/') && Js.textAt(x, 'state') !== 'finished' &&
          (recent.has(pane) ? Hc.kindOfAny(x) : Hc.kindOf(x)) === t.kind &&
          Hc.label(x, 'reflex.profile') === t.profile && Hc.sameSession(Hc.label(x, 'reflex.session'), t.session)
      })
      // terminal.run can answer before the remote list contains its new pane.
      // Treat this as an uncertain snapshot, never as permission to launch again.
      const start = this.starting.get(key)
      const awaitingPane = !!start && !owner && !terminals.items.some(x => Js.textAt(x, 'address') === start.pane)
      if (!step(false, connected && !awaitingPane, !!owner).launch) {
        if (!connected || !owner) return Js.fail(1, 'cannot confirm active sessions on ' + t.machine)
        return reuse(Js.textAt(owner, 'address'))
      }
      const result = await launch()
      if (result.ok) this.starting.set(key, {pane: result.v.pane, until: this.now() + 15_000})
      return result
    })
    this.pending.set(key, {step, work})
    try { return await work } finally { this.pending.delete(key) }
  }
}
