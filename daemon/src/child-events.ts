import type {CreatePostInput} from './feed-runtime.ts'
import * as Core from './core.ts'
import {analyzeScreenPrompt, checkHardNever, normalizeForPromptSig} from './gate.ts'
import type {GateVerdict} from './gate-policy.ts'
import type {Agent} from './model.ts'

export type Child = {
  pane: string
  parent: string
  name: string
  created: string
  kind: string
  finished?: boolean
  cancelled?: boolean
  session?: string
  harness?: string
  cwd?: string
  profile?: string
}

type State = {since: number; sent: boolean; deferred?: boolean; command?: string}

export function graceMs(value: string): number {
  const seconds = Number(value)
  return value.trim() && Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 60_000
}

// Only the daemon owning the child observes it. Never infer an exit from
// absence (a sleeping Mac, lost tunnel or incomplete poll).
export class ChildEvents {
  private children = new Map<string, Child>()
  private states = new Map<string, State>()
  private finished = new Map<string, string>()
  private early = new Map<string, number>()
  constructor(private publish: (post: CreatePostInput) => void, public grace: number,
              private clearWait?: (key: string) => void,
              private auditWait?: (agent: Agent, command: string, since: number) => void) {}

  private emit(h: Child, state: State, reason: string, forUser = false, command = '') {
    if (state.sent) return
    state.sent = true
    const who = h.name && h.name !== h.pane ? h.pane + ' ' + h.name : h.pane
    const waiting = !forUser
    // Only share a fixed rule name. Command text can contain secrets.
    const rule = waiting && command ? checkHardNever(command).reason : ''
    this.publish({
      ...(waiting ? {
        childWait: h.pane + '@' + h.created,
        body: (rule ? 'Permission Guard flagged ' + rule + '. ' : '') + 'Open the terminal to review the pending prompt.',
      } : {}),
      authorPane: h.pane, authorName: h.name, parentPane: h.parent,
      title: who + ' ' + reason,
      kind: 'blocker',
      mentions: forUser ? ['parent', 'user'] : ['parent'],
      tags: ['child', 'permission'],
    })
  }

  decision(pane: string, verdict: GateVerdict, now = Date.now()) {
    // A verdict alone doesn't mean a child is stuck. The blocked poll below
    // owns the grace timer, including for asks and automatically denied calls.
    if (!pane || verdict !== 'defer') return
    const h = this.children.get(pane)
    if (!h) {
      // A hook can run before the first terminal listing.
      this.early.set(pane, now)
      return
    }
    const state = this.observe(pane, now)
    if (state.deferred) return
    // A later deferral must outlive a temporary reminder for the same prompt.
    this.clearWait?.(pane + '@' + h.created)
    state.deferred = true
    state.sent = false
    this.emit(h, state, 'had a permission deferred', true)
  }

  private observe(pane: string, now: number, command?: string): State {
    const prev = this.states.get(pane)
    if (prev && !(command && prev.command && command !== prev.command)) {
      if (command) prev.command = command
      return prev
    }
    const state = {since: now, sent: false, command}
    this.states.set(pane, state)
    return state
  }

  poll(children: Child[], agents: Agent[], now = Date.now()) {
    for (const [pane, d] of this.early) if (now - d > 30_000) this.early.delete(pane)
    for (const h of children) {
      const pane = h.pane
      const key = pane + '@' + h.created
      const previous = this.children.get(pane)
      if (previous && previous.created !== h.created) {
        this.clearWait?.(pane + '@' + previous.created)
        this.states.delete(pane)
      }
      if (h.finished) {
        this.children.delete(pane)
        this.states.delete(pane)
        this.early.delete(pane)
        if (this.finished.get(pane) !== key) this.clearWait?.(key)
        this.finished.set(pane, key)
        continue
      }
      this.finished.delete(pane)
      this.children.set(pane, h)
      const early = this.early.get(pane)
      if (early !== undefined) {
        this.early.delete(pane)
        this.decision(pane, 'defer', early)
      }
      const a = agents.find(a => a.pane === pane)
      if (!a) continue
      // A missing or unknown observation says nothing about a pending prompt.
      if (a.status === 'unknown') continue
      const prior = this.states.get(pane)
      const blocked = Core.isBlocked(a.status)
      const opts = blocked ? Core.options(a.screen, pane) : []
      const prompt = opts.length ? analyzeScreenPrompt(a.screen, opts) : undefined
      if (blocked && (h.kind === 'permission' || prompt?.isPermissionPrompt)) {
        const state = this.observe(pane, now, normalizeForPromptSig(prompt?.command || prompt?.reason || ''))
        if (prior && prior !== state) this.clearWait?.(key)
        if (!state.sent && now - state.since >= this.grace) {
          this.auditWait?.(a, prompt?.command || '', state.since)
          this.emit(h, state, 'is still waiting for permission', false, prompt?.command)
        }
      } else if (blocked && !h.kind) {
        // Some harnesses report blocked before the permission menu paints.
        const state = this.observe(pane, now)
        if (!state.sent && now - state.since >= this.grace) {
          this.auditWait?.(a, '', state.since)
          this.emit(h, state, 'is still blocked')
        }
      } else {
        this.states.delete(pane)
        this.clearWait?.(key)
      }
    }
  }
}
