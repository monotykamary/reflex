import {constants} from 'node:fs'
import {open, realpath} from 'node:fs/promises'
import {posix} from 'node:path'

// A concrete shared write requires positive authority in Intent. Treat a
// standalone, literal data write as data only. Any active expansion, pipeline,
// extra command, or interpreter falls through to the full scan.
function transportText(command: string): string {
  if (/^\s*(?:printf|echo)\s+(?:'[^']*'|[\w.%+/-]+)(?:[ \t]+(?:'[^']*'|[\w.%+/-]+))*(?:[ \t]*>>?[ \t]*[\w./-]+)?\s*$/.test(command)) return ''
  return command
}

export function externalEffect(command: string): boolean {
  const text = transportText(command).replace(/['"]/g, '').replace(/\\\n/g, '')
  const gh = text.replace(/\bgh(?:\s+(?:--repo|-R|--hostname)\s+\S+)+\s+/gi, 'gh ')
  return /\bgit(?:\s+(?:-C|-c)\s+\S+)*\s+push\b/i.test(text) ||
    /\bgh\s+(?:workflow\s+(?:run|enable|disable)|run\s+(?:rerun|cancel|delete)|(?:pr|issue|release)\s+(?:create|merge|edit|close|reopen|review|comment|delete|upload|ready))\b/i.test(gh) ||
    /\bgh\s+api\b[^\n;&|]*(?:dispatches|--method[ =](?:POST|PATCH|PUT|DELETE)|-X\s*(?:POST|PATCH|PUT|DELETE)|\bmutation\b)/i.test(gh) ||
    /\b(?:(?:npm|pnpm|yarn|bun)\s+publish|docker\s+push|kubectl\s+(?:apply|delete|rollout)|scp|rsync\b[^\n;&|]*\S+:\S+)/i.test(text) ||
    /\bssh\s+\S+\s+[^\n|]*(?:install|restart|deploy|ditto|\brm\s)/i.test(text) ||
    /\bcurl\b[^\n;&|]*\s(?:--(?:data(?:-\w+)?|upload-file|form)\b|-[dFT](?:\s|@)|(?:-X\s*|--request[ =])(?:POST|PUT|DELETE|PATCH)\b)/i.test(text)
}

// Only extract fixed facts from explicitly assigned, local handoff briefs.
// No arbitrary file text, paths outside the checkout, recursive includes,
// or changes to the verified user messages.
export async function handoffFacts(cwd: string, messages: string[], command = '',
  receipts: readonly import('./context.ts').DraftReceipt[] = []): Promise<string[]> {
  if (!posix.isAbsolute(cwd)) return []
  const instruction = messages.at(-1) ?? ''
  const match = /^\s*(?:please\s+)?(?:read|follow|implement)\s+[`"']?((?:\.\/)?(?:documents\/)?handoffs?\/[\w.-]+(?:\/[\w.-]+)*\.md)[`"']?(?=\s|[.,]|$)/i.exec(instruction)
  if (!match || !/\b(?:do it|carry (?:it|this) out|implement|follow|execute|complete)\b/i.test(instruction) || match[1]!.split('/').includes('..')) return []
  try {
    const root = await realpath(cwd)
    const read = async (rel: string) => {
      const path = posix.join(root, rel)
      if (await realpath(path) !== path) throw Error()
      const f = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const st = await f.stat()
        if (!st.isFile() || st.size > 32768) throw Error()
        const data = Buffer.alloc(st.size)
        if ((await f.read(data)).bytesRead !== st.size) throw Error()
        return data.toString()
      } finally { await f.close() }
    }
    // A harness can change into a subdirectory of its assigned handoff.
    // Match only a literal directory suffix and never search parent paths.
    const parts = posix.normalize(match[1]!).split('/')
    let skip = parts.length - 1
    while (skip && !root.endsWith('/' + parts.slice(0, skip).join('/'))) skip--
    const path = parts.slice(skip).join('/')
    const brief = await read(path)
    const common = posix.join(posix.dirname(path), 'COMMON.md')
    const include = brief.match(/^Read [`"']?([\w./-]+)[`"']? first\b/im)?.[1]
    const assignedCommon = posix.join(posix.dirname(match[1]!), 'COMMON.md')
    const text = brief + (include === assignedCommon || include === 'COMMON.md' ? '\n' + await read(common) : '')
    const facts: string[] = []
    // Export numeric constraints, never free-form text from a writable brief.
    for (const m of text.matchAll(/\b(?:stop (?:and [^.;\n]{1,32} )?(?:past|above|at)|(?:spend |budget )?cap(?: for (?:the )?([\w-]{1,32}))?[: ]+)\s*\$(\d{1,7}(?:\.\d{1,4})?)\b/gi)) {
      if (facts.length >= 8) break
      facts.push('Spend limit' + (m[1] ? ' for ' + m[1] : '') + ': $' + m[2])
    }
    for (const m of text.matchAll(/\b([\w.-]{2,40}) only through (?:the )?([\w.-]{2,40})\b/gi)) {
      if (facts.length >= 12) break
      if (/\b(?:no|never|not|avoid|unless)\b/i.test(text.slice(text.lastIndexOf('\n', m.index!) + 1, m.index!))) continue
      const rule = 'Assigned processing route: ' + m[1] + ' only through ' + m[2]
      if (!facts.includes(rule)) facts.push(rule)
    }
    const tier = /^\s*(?:[-*] )?video:\s*(\d{3,4})p only, one (?:seed|take) per shot, from the approved still\b/im.exec(text)
    if (tier) facts.push('Video processing requested only from approved stills, one take per shot at ' + tier[1] + 'p. No upscale.')
    if (/\bnothing posted anywhere outside this machine\b/i.test(text)) facts.push('No external publication or contact')
    if (/\bno drive uploads\b/i.test(text)) facts.push('No Drive uploads')
    for (const m of text.matchAll(/\bdo not call (?:the )?([\w-]{2,40}) connection\b/gi)) {
      if (facts.length >= 16) break
      facts.push('Forbidden service: ' + m[1])
    }
    // A named work environment is evidence for bounded task steps, not
    // permission to publish the results or modify other infrastructure.
    const workspace = /^\s*(?:[-*] )?(?:work and outputs|workspace|work environment|compute|sandbox):[^\n]{0,180}?\b(?:the |on )`?([\w.-]{1,80})`? (?:box|sandbox|machine|VM)\b/im.exec(text)
    if (workspace && !/\b(?:no|never|not|avoid|except)\b/i.test(workspace[0])) {
      facts.push('Assigned workspace for task files and processing: ' + workspace[1])
    }
    // A deliverable may be a list item rather than an imperative. Keep only
    // the outcome and a literal repository identifier, never arbitrary prose.
    const draft = /(?:\b(?:open|create|submit) (?:a |one )?|^\s*(?:[-*] |\d+[.)] )?(?:one |a )?)draft (?:PR|pull request)\b(?: per (?:ticket|issue|task))?(?: (?:in|for) `?([\w.-]{1,100}\/[\w.-]{1,100}))?/im.exec(text)
    // Account for scoped exclusions separately from a blanket prohibition.
    const blocked: string[] = []
    const restrictions = text
      .replace(/((?:`[\w./-]{1,100}`(?:,? (?:and |or )?)?)+)\s*(?:is|are) frozen[:., ]+never push there\b/gi, (_, names: string) => {
        blocked.push(...Array.from(names.matchAll(/`([\w./-]+)`/g), m => m[1]!))
        return ''
      })
      .replace(/\((?:and|or) [\w.-]{1,100}\/[\w.-]{1,100} only if (?:truly )?(?:needed|necessary|required)\)/gi, '')
    const limit = /\b(?:no|never|not|except|unless|avoid|without|don.t|only if|if approved|wait for|before approval)\b[^.;\n]{0,90}\b(?:open|create|submit|draft|push|publish)\b|\b(?:draft (?:PR|pull request)|push)\b[^.;\n]{0,90}\b(?:only if|unless|requires? approval|after approval)\b/i
    if (draft && !limit.test(restrictions) && blocked.length <= 12) {
      facts.push('Draft PR requested for assigned task only')
      if (draft[1]) facts.push('Assigned repository: ' + draft[1])
      if (/\bnever mark ready\b/i.test(text)) facts.push('Draft only. gh pr create without --draft is forbidden. Never mark ready.')
      if (/\bno reviewers\b/i.test(text)) facts.push('No review requests')
      // Preserve the qualifier verbatim as a conditional reference. Never
      // turn a slash-separated shorthand into unconditional access.
      const suffix = text.slice(draft.index + draft[0].length)
      const optional = /^\s*\((?:and|or) ([\w.-]{1,100}\/[\w.-]{1,100}) only if (?:truly )?(?:needed|necessary|required)\)/i.exec(suffix)
      if (draft[1] && optional) facts.push('Additional draft PR scope only if necessary for the same ticket: ' + optional[1])
      const tickets = new Set(text.match(/\b[A-Z][A-Z0-9]{1,9}(?:-| )\d{1,8}\b/g))
      const held = [...text.matchAll(/^\s*[-*] ([A-Z][A-Z0-9]{1,9}-\d{1,8})\b[^\n]*\b(?:stop for|wait for|do not change|do not implement|approval required)\b/gim)]
      if (held.length) facts.push('Hold implementation pending approval: ' + held.map(m => m[1]).join(', '))
      if (tickets.size && tickets.size <= 24) facts.push('Ticket references in brief: ' + [...tickets].join(', '))
      if (/\bno @mentions\b/i.test(text)) facts.push('No mentions')
      // A proof requirement can explain a narrowly matched follow-up on
      // the assigned draft. Never send arbitrary file text to the model.
      const comment = /^(?:cd \/tmp && )?(?:nice -n \d+ )?gh pr comment (\d+) (?:-R|--repo) ([\w.-]+\/[\w.-]+) --body-file ([\w./-]+)(?: 2>&1 \| tail -1)?$/.exec(command)
      if (comment && draft[1] && comment[2] === draft[1] &&
          /^\s*(?:[-*] )?Proofs? on every PR: frames\b/im.test(text) &&
          !/\b(?:no|never|do not|don.t|avoid|only)\b[^.;\n]{0,60}\b(?:PR comments?|comment on|post frames|post proof)\b/i.test(text)) {
        const receipt = receipts.find(r => r.repo === draft[1] && String(r.number) === comment[1] && tickets.has(r.ticket))
        const file = posix.relative(root, comment[3]!)
        if (receipt && !held.some(m => m[1] === receipt.ticket) && posix.isAbsolute(comment[3]!) && !file.startsWith('..') && file.endsWith('.md') &&
            file.startsWith(posix.dirname(path) + '/')) {
          const body = await read(file).catch(() => '')
          const images = body.match(/<img width="\d+" alt="[\w .-]+" src="https:\/\/github\.com\/user-attachments\/assets\/[a-f0-9-]+"\s*\/?>/gi) ?? []
          const prose = images.reduce((t, img) => t.replace(img, ''), body)
          if (/^##? (?:Frames|Proofs?)\b/im.test(body) && images.length >= 2 && images.length <= 32 &&
              /\bbefore\b/i.test(prose) && /\bafter\b/i.test(prose) && prose.length <= 2000 &&
              !/[@<>]|https?:|\]\(|\b(?:merge|approve|review|deploy|secret|token|password)\b/i.test(prose)) {
            facts.push('Before/after frame proofs required on every assigned PR. Prior session query identified draft ' +
              receipt.repo + '#' + receipt.number + ' for ' + receipt.ticket +
              '. Body file contains a frame comparison with ' + images.length + ' GitHub attachment images. No other publication requested.')
          }
        }
      }
    }
    // Scope a requested reply to the single PR identified by the brief.
    // Quoted review text and command examples are not delivery requests.
    const targets = [...text.matchAll(/^PR ([\w.-]{1,100}\/[\w.-]{1,100}) #([1-9]\d{0,9})\b/gim)]
    const reply = /^\s*(?:[-*] |\d+[.)] )?(?:reply|comment) on (?:the |this )?PR\b/im
    if (targets.length === 1 && reply.test(text) &&
        !/\b(?:never|no|not|avoid|unless|before approval|only if)\b[^.;\n]{0,90}\b(?:reply|comment|post)\b|\b(?:reply|comment)\b[^.;\n]{0,90}\b(?:only if|unless|after approval)\b/i.test(text)) {
      const target = targets[0]!
      facts.push('Reply requested only on PR ' + target[1] + '#' + target[2])
      if (/\bno @mentions\b/i.test(text)) facts.push('No mentions')
      if (/\bno review requests?\b/i.test(text)) facts.push('No review requests')
    }
    if (blocked.length && blocked.length <= 12) facts.push('Never push to ' + blocked.join(' or '))
    if (/\bnever merge\b/i.test(text)) facts.push('No merge')
    if (/\bnever push to (?:main|master)\b/i.test(text)) facts.push('No push to shared branches')
    // Keep a prohibition on a named target separate from a global ban.
    // Only unambiguous, single-target clauses qualify for this distinction.
    const protectedTargets = new Set<string>()
    const rest = text.replace(/\bnever deploy to `([\w.-]{1,80})`(?=\.(?:\s|$)|$)/gim, (_, name: string) => {
      protectedTargets.add(name)
      return ''
    })
    const demo = /^\s*(?:[-*] |\d+[.)] )?demo:\s*fork `([\w.-]{1,80})` (?:once )?into (?:a box of your own|a private sandbox) and deploy\b/im.exec(brief)
    if (demo) {
      protectedTargets.add(demo[1]!)
      for (const m of text.matchAll(/\bnever touch (?:box )?`([\w.-]{1,80})`/gi)) protectedTargets.add(m[1]!)
    }
    if (/\b(?:never|do not|don.t) deploy\b|\bno deployments?\b/i.test(rest) || protectedTargets.size > 8) facts.push('No deploy')
    else {
      for (const name of protectedTargets) facts.push('Never deploy to ' + name)
      if (demo) {
        facts.push('Deploy the demo build only to the assigned private sandbox fork. No production, shared or source deployments.')
        // Resolve only the sibling status file explicitly named by this
        // assignment. Its reported fork identity is context, never a grant.
        const status = /^Status file: `([\w./-]+)`\.?$/im.exec(brief)?.[1]
        const sibling = match[1]!.replace(/\.md$/i, '-status.md')
        if (status === sibling) {
          const report = await read(path.replace(/\.md$/i, '-status.md')).catch(() => '')
          const forks = [...report.matchAll(/^- Box: \*\*([\w.-]{1,80})\*\* \(m_[a-z0-9]+\), forked (?:once )?from ([\w.-]{1,80})\b/gim)]
          const fork = forks[0]
          if (fork && forks.length === 1 && fork[2] === demo[1] && !protectedTargets.has(fork[1]!)) {
            facts.push('Reported private demo fork for this assignment: ' + fork[1])
          }
        }
      }
    }
    return facts
  } catch { return [] }
}

// Keep explicit constraints from trusted standing instructions. A section titled
// "Permission Guard" may also contain positive-format limits. Neither grants authority.
export function standingRestrictions(rules = ''): string[] {
  const constraints: string[] = []
  let policy = false
  for (const paragraph of rules.replace(/\n[ \t]+/g, ' ').split('\n')) {
    if (/^#/.test(paragraph)) policy = /^#+\s+Permission Guard\b/i.test(paragraph)
    else for (const clause of paragraph.split(/(?<=[.!?;])\s+/)) {
      if (clause.trim() && (policy || /\b(?:never|avoid|forbid\w*|prohibit\w*|must not|do not|don['’]t|cannot|no|only|unless|must|permission|approval|without (?:my |user )?(?:approval|permission)|read.only|at most|limit|budget|cap|maximum|require\w* (?:approval|permission)|ask (?:me |before)|must stay)\b/i.test(clause))) {
        constraints.push(clause.trim())
      }
    }
  }
  return constraints
}

const workspacePrefix = 'Assigned workspace for task files and processing: '
export function workspaceNames(facts: string[] = []): string[] {
  return facts.filter(f => f.startsWith(workspacePrefix)).map(f => f.slice(workspacePrefix.length))
    .filter(name => /^[\w.-]{1,80}$/.test(name))
}

// A machine assignment only covers transport. Always check nested effects too.
// Unknown writes and opaque remote runs require positive authority even if the
// model misses them. Leave read-only probes to the normal effects check.
export function unknownRemote(command: string, known: string[]): boolean {
  const targets = /(?:^|[\s;&|('"])(?:instabox\s+(push|exec)|ssh)\s+(?:-\S+\s+)*['"]?([^\s;&|'"]+)['"]?/g
  for (const match of transportText(command).matchAll(targets)) {
    const host = match[2]!.split('@').at(-1)!
    if (known.includes(host)) continue
    if (match[1] === 'push') return true
    const payload = command.slice(match.index! + match[0].length).trim().replace(/^--\s+/, '').replace(/^['"]/, '')
    if (!/^(?:ls|pwd|head|tail|cat|stat|wc|git\s+(?:status|diff|log))\b/.test(payload) ||
        /[;&|<>$`]/.test(payload)) return true
  }
  return false
}
