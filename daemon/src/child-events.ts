import type {CreatePostInput} from './feed-runtime.ts'
import * as Core from './core.ts'
import {analyzeScreenPrompt, normalizeForPromptSig} from './gate.ts'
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
type State = {event: Event; since: number; sent: boolean; command?: string}
// Ignore the prompt and footer below a harness's last response. Never
// forward terminal text to the parent.
function lastResponse(screen: string): string {
  return screen.trim().split('\n').slice(-10).map(line => line.trim())
    .filter(line => line && !/^(?:[─━╭╰]+|[❯›>]\s*|\? for shortcuts|⏵⏵|context left)/i.test(line)).at(-1) ?? ''
}

export function graceMs(value: string): number {
  const seconds = Number(value)
  return value.trim() && Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 30_000
}

// Only the daemon owning the child observes it. Never infer an exit from
// absence (a sleeping Mac, lost tunnel or incomplete poll).
export class ChildEvents {
  private children = new Map<string, Child>()
  private states = new Map<string, State>()
  private early = new Map<string, {verdict: GateVerdict; at: number}>()
  constructor(private publish: (post: CreatePostInput) => void, public grace: number,
              private exits: Set<string> = new Set()) {}

  private emit(h: Child, state: State, reason: string, forUser = false) {
    if (state.sent) return
    state.sent = true
    const who = h.name && h.name !== h.pane ? h.pane + ' ' + h.name : h.pane
    const success = state.event === 'exit' && h.exit === 'with code 0'
    this.publish({
      authorPane: h.pane, authorName: h.name, parentPane: h.parent,
      title: who + ' ' + reason,
      kind: success ? 'update' : state.event === 'question' ? 'question' : 'blocker',
      mentions: forUser ? ['parent', 'user'] : ['parent'],
      tags: ['child', state.event],
    })
  }

  decision(pane: string, verdict: GateVerdict, now = Date.now()) {
    if (!pane) return
    const h = this.children.get(pane)
    if (!h) {
      // A hook can run before the first terminal listing.
      if (verdict !== 'approve') this.early.set(pane, {verdict, at: now})
      return
    }
    if (verdict === 'approve') return // still watch for a failed key press
    const state = this.observe(pane, 'permission', now)
    this.emit(h, state, verdict === 'defer' ? 'had a permission deferred' :
      verdict === 'reject_hard' ? 'had a permission denied' : 'needs human permission', verdict === 'defer')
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
    for (const [pane, d] of this.early) if (now - d.at > 30_000) this.early.delete(pane)
    for (const h of children) {
      const pane = h.pane
      this.children.set(pane, h)
      const early = this.early.get(pane)
      if (early) {
        this.early.delete(pane)
        this.decision(pane, early.verdict, early.at)
      }
      if (h.exit !== undefined) {
        this.children.delete(pane)
        this.states.delete(pane)
        const key = pane + '@' + h.created
        if (this.exits.has(key)) continue
        this.exits.add(key)
        this.emit(h, {event: 'exit', since: now, sent: false}, 'exited ' + h.exit)
        continue
      }
      const a = agents.find(a => a.pane === pane)
      if (!a) continue
      const ready = Core.isReady(a.status)
      const blocked = Core.isBlocked(a.status)
      const opts = blocked ? Core.options(a.screen, pane) : []
      const prompt = opts.length ? analyzeScreenPrompt(a.screen, opts) : undefined
      const message = h.message.trim()
      const tail = lastResponse(a.screen)
      if (blocked && (h.kind === 'permission' || prompt?.isPermissionPrompt)) {
        const state = this.observe(pane, 'permission', now, normalizeForPromptSig(prompt?.command || prompt?.reason || ''))
        if (now - state.since >= this.grace) this.emit(h, state, 'is still waiting for permission')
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
        if (now - state.since >= this.grace) this.emit(h, state, 'is still blocked')
      } else if (!ready || message || tail || this.states.get(pane)?.event === 'permission') {
        this.states.delete(pane)
      }
    }
  }
}
