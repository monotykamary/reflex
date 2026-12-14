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
  message: string
  stop: string
  exit?: string
}

type Event = 'permission' | 'question' | 'limit' | 'exit'
type State = {event: Event; since: number; sent: boolean; deferred?: boolean; command?: string}
// Ignore the prompt and footer below a harness's last response. Never
// forward terminal text to the parent.
function lastResponse(screen: string): string {
  return screen.trim().split('\n').slice(-10).map(line => line.trim())
    .filter(line => line && !/^(?:[─━╭╰]+|[❯›>]\s*|\? for shortcuts|⏵⏵|context left)/i.test(line)).at(-1) ?? ''
}

export function graceMs(value: string): number {
  const seconds = Number(value)
  return value.trim() && Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 60_000
}

// Only the daemon owning the child observes it. Never infer an exit from
// absence (a sleeping Mac, lost tunnel or incomplete poll).
export class ChildEvents {
  private children = new Map<string, Child>()
  private states = new Map<string, State>()
  private early = new Map<string, number>()
  constructor(private publish: (post: CreatePostInput) => void, public grace: number,
              private exits: Set<string> = new Set(),
              private clearWait?: (key: string) => void,
              private auditWait?: (agent: Agent, command: string, since: number) => void) {}

  private emit(h: Child, state: State, reason: string, forUser = false, command = '') {
    if (state.sent) return
    state.sent = true
    const who = h.name && h.name !== h.pane ? h.pane + ' ' + h.name : h.pane
    const success = state.event === 'exit' && h.exit === 'with code 0'
    const waiting = state.event === 'permission' && !forUser
    // Only share a fixed rule name. Command text can contain secrets.
    const rule = waiting && command ? checkHardNever(command).reason : ''
    this.publish({
      ...(waiting ? {
        childWait: h.pane + '@' + h.created,
        body: (rule ? 'Permission Guard flagged ' + rule + '. ' : '') + 'Open the terminal to review the pending prompt.',
      } : {}),
      authorPane: h.pane, authorName: h.name, parentPane: h.parent,
      title: who + ' ' + reason,
      kind: success ? 'update' : state.event === 'question' ? 'question' : 'blocker',
      mentions: forUser ? ['parent', 'user'] : ['parent'],
      tags: ['child', state.event],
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
    const state = this.observe(pane, 'permission', now)
    if (state.deferred) return
    // A later deferral must outlive a temporary reminder for the same prompt.
    this.clearWait?.(pane + '@' + h.created)
    state.deferred = true
    state.sent = false
    this.emit(h, state, 'had a permission deferred', true)
  }

  private observe(pane: string, event: Event, now: number, command?: string): State {
    const prev = this.states.get(pane)
    if (prev?.event === event && !(command && prev.command && command !== prev.command)) {
      if (command) prev.command = command
      return prev
    }
    const state = {event, since: now, sent: false, command}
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
      this.children.set(pane, h)
      const early = this.early.get(pane)
      if (early !== undefined) {
        this.early.delete(pane)
        this.decision(pane, 'defer', early)
      }
      if (h.exit !== undefined) {
        this.children.delete(pane)
        this.states.delete(pane)
        if (this.exits.has(key)) continue
        this.clearWait?.(key)
        this.exits.add(key)
        this.emit(h, {event: 'exit', since: now, sent: false}, 'exited ' + h.exit)
        continue
      }
      const a = agents.find(a => a.pane === pane)
      if (!a) continue
      // A missing or unknown observation says nothing about a pending prompt.
      if (a.status === 'unknown') continue
      const prior = this.states.get(pane)
      const ready = Core.isReady(a.status)
      const blocked = Core.isBlocked(a.status)
      const opts = blocked ? Core.options(a.screen, pane) : []
      const prompt = opts.length ? analyzeScreenPrompt(a.screen, opts) : undefined
      const message = h.message.trim()
      const tail = lastResponse(a.screen)
      if (blocked && (h.kind === 'permission' || prompt?.isPermissionPrompt)) {
        const state = this.observe(pane, 'permission', now, normalizeForPromptSig(prompt?.command || prompt?.reason || ''))
        if (prior?.event === 'permission' && prior !== state) this.clearWait?.(key)
        if (!state.sent && now - state.since >= this.grace) {
          this.auditWait?.(a, prompt?.command || '', state.since)
          this.emit(h, state, 'is still waiting for permission', false, prompt?.command)
        }
      } else if ((ready || blocked) && (/^(usage[_ -]?)?limit$|^rate_limit$/i.test(h.stop || h.kind) ||
        /(?:hit|reached|exceeded) (?:your |the )?(?:usage |session |weekly |rate )?limit\b|usage limit reached/i.test(message + ' ' + tail))) {
        this.emit(h, this.observe(pane, 'limit', now), 'stopped at a usage limit')
      } else if (((ready || blocked) && (h.kind === 'question' || h.stop === 'question')) ||
        (ready && (/[?？]$/.test(message) || /[?？]$/.test(tail))) ||
        (a.kind === 'codex' && (Core.codexQuestion(a.screen, pane) || Core.codexWrittenQuestion(a.screen) || Core.queuedCodexQuestion(a.screen, pane)))) {
        this.emit(h, this.observe(pane, 'question', now), 'is waiting on a question')
      } else if (blocked && !h.kind) {
        // Some harnesses report blocked before the permission menu paints.
        const state = this.observe(pane, 'permission', now)
        if (!state.sent && now - state.since >= this.grace) {
          this.auditWait?.(a, '', state.since)
          this.emit(h, state, 'is still blocked')
        }
      } else if (!ready || message || tail || this.states.get(pane)?.event === 'permission') {
        this.states.delete(pane)
      }
      if (this.states.get(pane)?.event !== 'permission') this.clearWait?.(key)
    }
  }
}
