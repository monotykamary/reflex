// Amp system plugin. Only track the foreground thread of a Reflex Amp pane.
// Never send prompts, tool results or thinking blocks to the feed.
import {mkdirSync, renameSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {execFile, execFileSync} from 'node:child_process'
import type {PluginAPI} from '@ampcode/plugin'

export default function reflex(amp: PluginAPI) {
  const pane = process.env.HC_TERMINAL_ID || process.env.HERDR_PANE_ID
  if (!pane || !/^[\w.:-]+$/.test(pane) || !process.env.REFLEX_HARNESS_PROFILE?.startsWith('amp[')) return
  const dir = join(process.env.XDG_DATA_HOME || join(process.env.HOME!, '.local/share'), 'amp/reflex')
  const realHome = process.env.HOME!.replace(/\/\.reflex\/profiles\/amp\/[^/]+\/home$/, '')
  const gate = join(realHome, '.local/lib/reflex/amp/reflex-gate.sh')
  let active = ''
  function save(id: string, title: string, body: string) {
    if (!/^T-[\da-f-]+$/i.test(id)) return
    const path = join(dir, id + '.json')
    const tmp = path + '.' + process.pid
    mkdirSync(dir, {recursive: true, mode: 0o700})
    const uri = String(amp.system.workspaceRoot || '')
    writeFileSync(tmp, JSON.stringify({id, pane, at: Date.now(), title: title.slice(0, 120),
      env: {initial: {trees: [{uri}]}}, body: body.slice(0, 16000)}), {mode: 0o600})
    renameSync(tmp, path)
  }
  amp.on('session.start', ({thread}) => {
    if (!/^T-[\da-f-]+$/i.test(thread.id)) return
    active = thread.id
    try {
      execFileSync('hc', ['label', pane, 'reflex.session=' + active], {timeout: 2000, stdio: 'ignore'})
    } catch { amp.logger.log('Reflex could not label the Amp thread') }
  })
  amp.on('agent.start', event => {
    if (event.thread.id === active) save(active, event.message, '')
  })
  amp.on('agent.end', async event => {
    if (event.thread.id !== active) return
    const last = event.messages.at(-1)
    if (event.status !== 'done' || last?.role !== 'assistant' || last.stopReason !== 'end_turn') return
    const body = last.content.flatMap(c => c.type === 'text' ? [c.text] : []).join('\n\n').trim()
    save(active, event.message, body)
    const id = active
    const feed = await import(join(realHome, '.local/lib/reflex/turn.mjs')).catch(() => null)
    return feed?.handoff(pane, 'amp', id, (reason: string) =>
      active === id ? {action: 'continue' as const, userMessage: reason} : undefined)
  })
  amp.on('tool.call', async (event, ctx) => {
    const shell = amp.helpers.shellCommandFromToolCall(event)
    const input = shell ? {command: shell.command} : event.input
    const req = {tool_name: shell ? 'Bash' : event.tool, tool_input: input,
      session_id: event.thread.id, cwd: shell?.dir || process.env.PWD,
      agent_id: active && event.thread.id !== active ? event.thread.id : ''}
    // A missing socket, an offline bridge or invalid output is never approval.
    const decision = await new Promise<{behavior?: string, message?: string}>(resolve => {
      const child = execFile(gate, ['amp'], {timeout: 22000}, (err, stdout) => {
        if (err) return resolve({})
        try { resolve(JSON.parse(stdout).hookSpecificOutput.decision ?? {}) }
        catch { resolve({}) }
      })
      child.stdin?.on('error', () => resolve({}))
      child.stdin?.end(JSON.stringify(req))
    })
    if (decision.behavior === 'allow') return {action: 'allow' as const}
    if (decision.behavior === 'deny') {
      return {action: 'reject-and-continue' as const, message: decision.message || 'Denied by Reflex'}
    }
    // Indent every line as code so tool inputs cannot add Markdown links.
    const message = JSON.stringify(event.input, null, 2).replace(/^/gm, '    ')
    const confirmed = await ctx.ui.confirm({title: 'Reflex: allow ' + event.tool + '?', message,
      requireHuman: true, confirmButtonText: 'Allow once'}).catch(() => false)
    return confirmed ? {action: 'allow' as const} :
      {action: 'reject-and-continue' as const, message: 'No human approval for this tool call'}
  })
}
