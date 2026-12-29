#!/bin/sh
# Regression test for Asks.swift screen & permission detail extraction across
# agy, Codex, remote Claude, trust arrow menus, and scrollback prose noise.
set -eu
cd "$(dirname "$0")/.."

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT

cat > "$d/stubs.swift" <<'EOF'
import Foundation
import Combine

struct ActionInfo: Hashable {
    var type: String = "press"
    var pane: String? = nil
    var key: String? = nil
}

struct OptionInfo: Hashable, Identifiable {
    var key: String
    var label: String
    var action: ActionInfo = ActionInfo()
    var id: String { key }
}

struct ItemInfo: Hashable, Identifiable {
    var id: Int = 1
    var kind: String = "ask"
    var pane: String = "t1"
    var agent: String = "agy · app"
    var title: String = "needs you"
    var body: String = ""
    var options: [OptionInfo] = []
    var at: Int = 0
}

struct AgentInfo: Hashable {
    var status = "working"
    var pane: String = "t1"
    var kind: String = "claude"
    var session: String = ""
    var profile: String? = nil
}

struct StateInfo {
    var agents: [AgentInfo] = []
    var inbox: [ItemInfo] = []
}

@MainActor
final class Store {
    static let shared = Store()
    var state = StateInfo()
}

final class Client {
    static let local = Client()
    func pane(_ id: String, lines: Int = 160) async -> String { "" }
}

enum Blocking {
    static func run<T: Sendable>(_ work: @escaping @Sendable () -> T) async -> T { work() }
}

enum Replies {
    nonisolated static func locate(kind: String, id: String, profile: String = "") -> URL? { nil }
    nonisolated static func plain(_ s: String) -> String { s }
}

enum SessionArchive {
    nonisolated static func lines(_ data: Data, dropFirst: Bool) -> [[String: Any]] {
        guard let text = String(data: data, encoding: .utf8) else { return [] }
        let raw = text.components(separatedBy: "\n")
        let slice = dropFirst ? Array(raw.dropFirst()) : raw
        return slice.compactMap { line in
            guard let d = line.data(using: .utf8),
                  let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return nil }
            return obj
        }
    }
    nonisolated static func text(_ content: Any?) -> String? {
        if let s = content as? String { return s }
        if let arr = content as? [[String: Any]] {
            return arr.compactMap { $0["text"] as? String }.joined(separator: "\n")
        }
        return nil
    }
    nonisolated static func prompt(_ s: String?) -> String? {
        guard let t = s?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty else { return nil }
        return t
    }
}

extension String {
    nonisolated var bare: String {
        replacingOccurrences(of: #"\u{001B}\[[0-9;?]*[A-Za-z]"#, with: "", options: .regularExpression)
    }
    nonisolated var abbreviatingHome: String { self }
}
EOF

cat > "$d/main.swift" <<'EOF'
import Foundation

func check(_ cond: @autoclosure () -> Bool, _ msg: String) {
    if !cond() {
        fputs("FAIL: \(msg)\n", stderr)
        exit(1)
    }
}

func makeItem(_ opts: [(String, String)], body: String = "") -> ItemInfo {
    ItemInfo(body: body, options: opts.map { OptionInfo(key: $0.0, label: $0.1) })
}

// A focused Codex terminal still gets a card and retains it across refreshes.
let approval = makeItem([("1", "Yes, proceed (y)"), ("2", "No (esc)")])
let now = Date()
var remote = approval
remote.pane = "desk-1/t3v"
check(remote.shouldSurface(seen: nil, lastAsked: nil, now: now), "lost remote prompt on startup")
check(!remote.shouldSurface(seen: [remote.id], lastAsked: now, now: now), "duplicate remote prompt")
check(Asks.prompting("Allow creation of this file?"), "missing Agy creation")
check(!approval.clearsOnFocus(of: approval.pane), "focus dismissed a live approval")
check(approval.shouldSurface(seen: [], lastAsked: nil, now: now), "missing approval popup")
check(!approval.shouldSurface(seen: [approval.id], lastAsked: nil, now: now), "repeat popup")
check(!approval.shouldSurface(seen: [], lastAsked: now, now: now), "redraw popup")
check(!ItemInfo(kind: "route").clearsOnFocus(of: "t1"), "dismissed routing question")
check(ItemInfo(kind: "ready").clearsOnFocus(of: "t1"), "kept completion notice")
check(!ItemInfo(kind: "ready").clearsOnFocus(of: "t2"), "cleared another pane")
let written = ItemInfo(body: "Which screen?")
check(written.isLivePrompt && !written.clearsOnFocus(of: "t1"), "lost written question on focus")
check(written.shouldSurface(seen: [], lastAsked: nil, now: now), "missing written popup")
var waiting = StateInfo(agents: [AgentInfo(), AgentInfo(pane: "t2")], inbox: [written])
check(waiting.railAgents.map(\.status) == ["blocked", "working"], "wrong waiting indicator")
check(waiting.agents.first?.status == "working", "changed real status")
waiting.inbox = []
check(waiting.railAgents.first?.status == "working", "stale waiting indicator")

let queued = ItemInfo(options: [OptionInfo(key: "r", label: "Review question", action: ActionInfo(key: "shift-left"))])
check(queued.shouldSurface(seen: nil, lastAsked: nil, now: now), "lost queue on restart")
check(approval.shouldSurface(seen: nil, lastAsked: nil, now: now), "lost local approval on restart")
check(queued.shouldSurface(seen: [], lastAsked: now, now: now), "queue hidden by redraw delay")
check(!queued.shouldSurface(seen: [queued.id], lastAsked: now, now: now), "duplicate queue popup")

let folder = makeItem([("1", "Trust and continue"), ("2", "Back to Agent Command Center")],
                      body: "Trust this folder?\n/Users/test/pi-fabric\nYour trust decision will be saved.")
check(folder.shouldSurface(seen: nil, lastAsked: nil, now: now), "lost folder prompt at startup")
check(!folder.shouldSurface(seen: [folder.id], lastAsked: nil, now: now), "repeated folder popup")
check(Asks.fromScreen(folder, folder.body)?.code == "/Users/test/pi-fabric", "missing trust path")

// 1. agy command permission with earlier numbered prose in scrollback
let agyScreen = """
Why option B loses badly on cost
1. Enable auto-suspend on staging-demo: currently set to 0
2. Tighten auto-suspend from 30m to 10m on batch boxes
3. Check whether you need Team vs. Builder

● Running (printf 'echo ok') (ctrl+o to expand)
Command
─────────────────────────────────────────────────────────────────────────
Reason: The install script quits any running app process, overwrites /Applications/Example.app outside the workspace, and deletes its backup.
Requesting permission for:
  HOME=/Users/dev sh build/install-release.sh 0.1.118 abcdef123456 95af305 build/App-0.1.118.dmg

Run this command?
> 1. Yes, run command
  2. Yes, and always allow in this conversation for commands that start with 'sh build/install-release.sh 0.1.118 ...'
  3. Yes, and always allow for commands that start with 'sh build/install-release.sh 0.1.118 ...' (Persist to settings.json)
  4. No, cancel

↑/↓ Navigate · tab Amend · ctrl+g edit/expand command
esc to cancel
"""
let agyItem = makeItem([
    ("1", "Yes, run command"),
    ("2", "Yes, and always allow in this conversation for commands that start with 'sh build/install-release.sh 0.1.118 ...'"),
    ("3", "Yes, and always allow for commands that start with 'sh build/install-release.sh 0.1.118 ...' (Persist to settings.json)"),
    ("4", "No, cancel"),
])
let agy = Asks.fromScreen(agyItem, agyScreen)
check(agy != nil, "agy detail parsed")
check(agy?.header == "Command", "agy header == Command, got \(String(describing: agy?.header))")
check(agy?.question == "The install script quits any running app process, overwrites /Applications/Example.app outside the workspace, and deletes its backup.",
      "agy question uses Reason, got \(String(describing: agy?.question))")
check(agy?.code == "HOME=/Users/dev sh build/install-release.sh 0.1.118 abcdef123456 95af305 build/App-0.1.118.dmg",
      "agy code extracted, got \(String(describing: agy?.code))")
check(agy?.choices["1"]?.label == "Yes, run command", "agy choice 1")
check(agy?.choices["2"]?.label == "Yes, always allow in this conversation", "agy choice 2 label: \(String(describing: agy?.choices["2"]))")
check(agy?.choices["2"]?.detail == "for commands that start with 'sh build/install-release.sh 0.1.118 ...'", "agy choice 2 detail")
check(agy?.choices["3"]?.label == "Yes, always allow (persist)", "agy choice 3 label: \(String(describing: agy?.choices["3"]))")
check(agy?.choices["3"]?.detail == "for commands that start with 'sh build/install-release.sh 0.1.118 ...'", "agy choice 3 detail")
check(agy?.choices["4"]?.label == "No, cancel", "agy choice 4")

// 2. agy command permission without Reason
let agyNoReason = """
Command
──────────────────────────────
Requesting permission for:
  git push origin main

Run this command?
> 1. Yes, run command
  2. No, cancel
"""
let agy2 = Asks.fromScreen(makeItem([("1", "Yes, run command"), ("2", "No, cancel")]), agyNoReason)
check(agy2?.header == "Command", "agy2 header")
check(agy2?.question == "Run this command?", "agy2 question: \(String(describing: agy2?.question))")
check(agy2?.code == "git push origin main", "agy2 code: \(String(describing: agy2?.code))")

// 3. Codex command permission with scrollback prose list and shortcut suffixes
let codexScreen = """
Summary:
1. Updated parser
2. Added tests

Would you like to run the following command?

Reason: Push the release commit to origin.

$ git push origin main

› 1. Yes, proceed (y)
  2. Yes, and don't ask again for commands that start with `git push` (p)
  3. No, and tell Codex what to do differently (esc)

Press enter to confirm or esc to cancel
"""
let codexItem = makeItem([
    ("1", "Yes, proceed (y)"),
    ("2", "Yes, and don't ask again for commands that start with `git push` (p)"),
    ("3", "No, and tell Codex what to do differently (esc)"),
])
let codex = Asks.fromScreen(codexItem, codexScreen)
check(codex?.header == "Command", "codex header: \(String(describing: codex?.header))")
check(codex?.question == "Push the release commit to origin.", "codex question: \(String(describing: codex?.question))")
check(codex?.code == "git push origin main", "codex code: \(String(describing: codex?.code))")
check(codex?.choices["1"]?.label == "Yes, proceed", "codex choice 1: \(String(describing: codex?.choices["1"]))")
check(codex?.choices["2"]?.label == "Yes, don't ask again", "codex choice 2 label")
check(codex?.choices["2"]?.detail == "for commands that start with `git push`", "codex choice 2 detail")
check(codex?.choices["3"]?.label == "No, tell Codex what to do instead", "codex choice 3 label")

// 4. Remote Claude Bash permission (no local transcript, scrollback prose list above)
let claudeRemoteScreen = """
Plan:
1. Build release binary
2. Publish artifact

────────────────────────────────────────────────────
 Bash command

   npm run deploy -- --env staging
   Deploy staging build

 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and don't ask again for npm run deploy commands in /Users/dev/app
   3. No
"""
let claudeRemote = Asks.fromScreen(makeItem([
    ("1", "Yes"),
    ("2", "Yes, and don't ask again for npm run deploy commands in /Users/dev/app"),
    ("3", "No"),
]), claudeRemoteScreen)
check(claudeRemote?.header == "Command", "remote claude header: \(String(describing: claudeRemote?.header))")
check(claudeRemote?.question == "Do you want to proceed?", "remote claude question: \(String(describing: claudeRemote?.question))")
check(claudeRemote?.code?.contains("npm run deploy -- --env staging") == true, "remote claude code: \(String(describing: claudeRemote?.code))")
check(claudeRemote?.choices["2"]?.label == "Yes, don't ask again", "remote claude choice 2")

// 5. Unnumbered arrow menu (trust prompt) with numbered prose list above it
let trustScreen = """
Notes:
1. First note
2. Second note

Quick safety check: Is this a project you created or one you trust?

Claude Code'll be able to read, edit, and execute files here.

Security guide

 ❯ No, exit
   Yes, I trust this folder

 Enter to confirm · Esc to cancel
"""
let claudeTrust = makeItem([("1", "No, exit"), ("2", "Yes, I trust this folder")], body: trustScreen)
check(claudeTrust.shouldSurface(seen: nil, lastAsked: nil, now: now), "lost Claude trust at startup")
check(!claudeTrust.shouldSurface(seen: [claudeTrust.id], lastAsked: now, now: now), "duplicate Claude trust")
let trust = Asks.fromScreen(claudeTrust, "/Users/test/project\n" + trustScreen)
check(trust?.code == "/Users/test/project", "missing Claude trust path")
check(trust?.question == "Quick safety check: Is this a project you created or one you trust?",
      "trust question: \(String(describing: trust?.question))")

let agyTrust = makeItem([("1", "Yes, I trust this folder"), ("2", "No, exit")],
                        body: "Do you trust the contents of this project?\n/private/tmp/project\nAntigravity CLI requires permission to read, edit, and execute files here.\n1. Yes, I trust this folder\n2. No, exit")
check(agyTrust.shouldSurface(seen: nil, lastAsked: nil, now: now), "lost agy trust at startup")
check(!agyTrust.shouldSurface(seen: [agyTrust.id], lastAsked: now, now: now), "duplicate agy trust")
check(Asks.fromScreen(agyTrust, agyTrust.body)?.code == "/private/tmp/project", "missing agy trust path")

let agyRealTrustScreen = """
Accessing workspace:

/Users/monotykamary/VCS/working-remote/open-source/supercomputer

Do you trust the contents of this project?

Antigravity CLI requires permission to read, edit, and execute files here.

> Yes, I trust this folder
  No, exit

  ↑/↓ Navigate · enter Confirm                              Gemini Neon · high
"""
let agyRealTrust = makeItem([("1", "Yes, I trust this folder"), ("2", "No, exit")], body: agyRealTrustScreen)
check(agyRealTrust.isArrowFolderAccess, "real agy trust prompt must match isArrowFolderAccess")
check(agyRealTrust.shouldSurface(seen: nil, lastAsked: nil, now: now), "lost real agy trust at startup")
let agyRealDetail = Asks.fromScreen(agyRealTrust, agyRealTrustScreen)
check(agyRealDetail?.header == "Folder access", "real agy trust header: \(String(describing: agyRealDetail?.header))")
check(agyRealDetail?.question == "Do you trust the contents of this project?", "real agy trust question: \(String(describing: agyRealDetail?.question))")
check(agyRealDetail?.code == "/Users/monotykamary/VCS/working-remote/open-source/supercomputer", "real agy trust path: \(String(describing: agyRealDetail?.code))")

// 6. Claude multi-select AskUserQuestion fallback
let multiScreen = """
←  ☒ Season  ☐ Fruits  ✔ Submit  →

Which fruits do you like?

❯ 1. [✔] Apple
         Crisp and sweet.
  2. [ ] Banana
         Soft.
"""
let multi = Asks.fromScreen(makeItem([("1", "[✔] Apple"), ("2", "[ ] Banana")]), multiScreen)
check(multi?.question == "Which fruits do you like?", "multi question: \(String(describing: multi?.question))")

// 7. Transcript-backed Claude read ignores old scrollback command and picks active command
let tmp = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("asks-transcript-\(UUID().uuidString).jsonl")
defer { try? FileManager.default.removeItem(at: tmp) }
let jsonl = """
{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"echo old-cmd","description":"Old command"}},{"type":"tool_use","id":"t2","name":"Bash","input":{"command":"git tag v0.1.119","description":"Tag release"}}]}}
"""
try jsonl.write(to: tmp, atomically: true, encoding: .utf8)
let activeScrollback = """
────────────────────────────────────────
 Bash command
   echo old-cmd
 Do you want to proceed?
 ❯ 1. Yes
   2. No

● Ran echo old-cmd
────────────────────────────────────────
 Bash command

   git tag v0.1.119

 Do you want to proceed?
 ❯ 1. Yes
   2. No
"""
let claudeActive = Asks.read(makeItem([("1", "Yes"), ("2", "No")]), screen: activeScrollback, transcript: tmp)
check(claudeActive?.header == "Command", "transcript claude header")
check(claudeActive?.question == "Tag release", "transcript claude picked active tool: \(String(describing: claudeActive?.question))")
check(claudeActive?.code == "git tag v0.1.119", "transcript claude picked active cmd: \(String(describing: claudeActive?.code))")

// 8. Claude Code 2.1+ dashed Bash command box (remote / screen-only, with default "Run shell command" + warning + countdown)
let claudeDashedScreen = """
────────────────────────────────────────────────────────────────────────────────
 Bash command
 Run shell command
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 S=/tmp/work; rm -rf $S/gate
 instabox push lane $S/gate/changed.tgz /data/gate/changed.tgz
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 Dangerous rm operation targeting variable path
 ⚠ Claude Code will automatically block this request in 0:42, to avoid holding up an unattended session

 Do you want to proceed?
 ❯ 1. Yes
   2. No
"""
let claudeDashed = Asks.fromScreen(makeItem([("1", "Yes"), ("2", "No")]), claudeDashedScreen)
check(claudeDashed?.header == "Command", "claude dashed header: \(String(describing: claudeDashed?.header))")
check(claudeDashed?.code == "S=/tmp/work; rm -rf $S/gate\ninstabox push lane $S/gate/changed.tgz /data/gate/changed.tgz",
      "claude dashed code: \(String(describing: claudeDashed?.code))")
check(claudeDashed?.question == "Do you want to proceed?", "claude dashed question: \(String(describing: claudeDashed?.question))")

let clippedClaude = """
  trailing shell command
  date
╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 Do you want to proceed?
   1. Yes
   2. No
↑ 69 more lines
 Send or clear your message to answer · ctrl+s to stash
 ❯ 1
"""
let previewItem = makeItem([("1", "Yes"), ("2", "No")], body: clippedClaude)
let preview = ScreenPrompt(previewItem)
check(preview.detail(for: previewItem)?.header == "Command", "missing prepared prompt")
var changed = previewItem
changed.body += "\nnew command"
check(preview.detail(for: changed) == nil, "reused a stale screen with the same item ID")
changed = previewItem
changed.options[0].label = "Different choice"
check(preview.detail(for: changed) == nil, "reused a stale choice with the same item ID")
let clippedAsk = Asks.fromScreen(makeItem([("1", "Yes"), ("2", "No")]), clippedClaude)
check(clippedAsk?.header == "Command" && clippedAsk?.code == nil, "clipped Claude: \(String(describing: clippedAsk))")

// 13. agy propagated subagent approval alert card: badge, unwrapped command, formatted hotkey choices
let agySubagentApprovalScreen = """
│ self needs approval for Bash
│ ──────────────────────────────────────────────────────────
│
│ ● Bash(gh pr edit 2455 --repo acme-org/platform-app --add-reviewer teammate)
│
│ ctrl+k approve · alt+j manage
────────────────────────────────────────────────────────────
>
────────────────────────────────────────────────────────────
  ● Agent(self · Codebase Researcher)  needs approval
  ● Agent(self · Tests)                running
  ? for shortcuts
"""
let agySubApp = Asks.fromScreen(
    makeItem([("1", "Approve (ctrl+k)"), ("2", "Manage (alt+j)")]),
    agySubagentApprovalScreen
)
check(agySubApp?.header == "Subagent · Bash", "agy subagent approval header: \(String(describing: agySubApp?.header))")
check(agySubApp?.question == "self needs approval for Bash", "agy subagent approval question: \(String(describing: agySubApp?.question))")
check(agySubApp?.code == "gh pr edit 2455 --repo acme-org/platform-app --add-reviewer teammate",
      "agy subagent approval code: \(String(describing: agySubApp?.code))")
check(agySubApp?.choices["1"]?.label == "Approve" && agySubApp?.choices["1"]?.detail == "ctrl+k",
      "agy subagent choice 1: \(String(describing: agySubApp?.choices["1"]))")
check(agySubApp?.choices["2"]?.label == "Manage in terminal" && agySubApp?.choices["2"]?.detail == "alt+j",
      "agy subagent choice 2: \(String(describing: agySubApp?.choices["2"]))")

// 14. agy propagated subagent question alert card: opens question picker cleanly
let agySubagentQuestionScreen = """
│ research has a question
│ ──────────────────────────────────────────────────────────
│
│ Should we preserve backwards compatibility with v1 hooks?
│
│ ctrl+k answer · alt+j manage
────────────────────────────────────────────────────────────
>
────────────────────────────────────────────────────────────
  ? for shortcuts
"""
let agySubQ = Asks.fromScreen(
    makeItem([("1", "Answer (ctrl+k)"), ("2", "Manage (alt+j)")]),
    agySubagentQuestionScreen
)
check(agySubQ?.header == "Subagent · Question", "agy subagent question header: \(String(describing: agySubQ?.header))")
check(agySubQ?.question == "research: Should we preserve backwards compatibility with v1 hooks?",
      "agy subagent question text: \(String(describing: agySubQ?.question))")
check(agySubQ?.code == nil, "agy subagent question code should be nil: \(String(describing: agySubQ?.code))")
check(agySubQ?.choices["1"]?.label == "Open question picker" && agySubQ?.choices["1"]?.detail == "ctrl+k",
      "agy subagent question choice 1: \(String(describing: agySubQ?.choices["1"]))")
check(agySubQ?.choices["2"]?.label == "Manage in terminal" && agySubQ?.choices["2"]?.detail == "alt+j",
      "agy subagent question choice 2: \(String(describing: agySubQ?.choices["2"]))")

// 15. Claude session-scoped subagents/*.jsonl unanswered tool call enriches Asks.pending
let claudeTmpDir = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("test-asks-sub-\(UUID().uuidString)")
let claudeSubDir = claudeTmpDir.appendingPathComponent("sess1/subagents", isDirectory: true)
try! FileManager.default.createDirectory(at: claudeSubDir, withIntermediateDirectories: true)
defer { try? FileManager.default.removeItem(at: claudeTmpDir) }
let mainTranscript = claudeTmpDir.appendingPathComponent("sess1.jsonl")
try! "{\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":\"Check PR\"}}\n".write(to: mainTranscript, atomically: true, encoding: .utf8)
let subTranscript = claudeSubDir.appendingPathComponent("agent-1.jsonl")
try! "{\"type\":\"assistant\",\"isSidechain\":true,\"message\":{\"role\":\"assistant\",\"content\":[{\"type\":\"tool_use\",\"id\":\"tu-sub\",\"name\":\"Bash\",\"input\":{\"command\":\"gh pr edit 2455 --add-reviewer teammate\",\"description\":\"Add PR reviewer\"}}]}}\n".write(to: subTranscript, atomically: true, encoding: .utf8)
let subPending = Asks.pending(mainTranscript)
check(subPending.contains { $0.name == "Bash" && ($0.input["command"] as? String) == "gh pr edit 2455 --add-reviewer teammate" },
      "claude subagent pending tool call missing: \(subPending)")

// 16. Codex startup "Hooks need review" modal surfaces immediately and parses cleanly without raw bleed
let hooksScreen = """
Hooks need review
1 hook is new or changed.
Hooks can run outside the sandbox after you trust them.

› 1. Review hooks
  2. Trust all and continue
  3. Continue without trusting (hooks won't run)

enter confirm · esc skip
"""
let hooksItem = makeItem([
    ("1", "Review hooks"),
    ("2", "Trust all and continue"),
    ("3", "Continue without trusting (hooks won't run)"),
], body: hooksScreen)
check(hooksItem.isCodexHooksReview, "hooks review item recognized")
check(hooksItem.shouldSurface(seen: nil, lastAsked: nil, now: now), "hooks review surfaces at startup")
check(hooksItem.shouldSurface(seen: [], lastAsked: now, now: now), "hooks review bypasses redraw cooldown")
let hooksDetail = Asks.fromScreen(hooksItem, hooksScreen)
check(hooksDetail?.header == "Hooks", "hooks header: \(String(describing: hooksDetail?.header))")
check(hooksDetail?.question == "Hooks need review", "hooks question: \(String(describing: hooksDetail?.question))")
check(hooksDetail?.note == "1 hook is new or changed. Hooks can run outside the sandbox after you trust them.",
      "hooks note: \(String(describing: hooksDetail?.note))")

// 17. Queued Codex question parses clean question text without raw body fallback
let queuedBody = ItemInfo(
    body: "Codex has 1 question for you.\nDraft focused · answering will stash it",
    options: [OptionInfo(key: "r", label: "Review question", action: ActionInfo(key: "shift-left"))]
)
let queuedDetail = Asks.fromScreen(queuedBody, queuedBody.body)
check(queuedDetail?.header == "Question", "queued header: \(String(describing: queuedDetail?.header))")
check(queuedDetail?.question == "Codex has 1 question for you.", "queued question: \(String(describing: queuedDetail?.question))")

print("Asks.swift permission & question parsing: ok")
EOF

export CLANG_MODULE_CACHE_PATH="${CLANG_MODULE_CACHE_PATH:-$d/clang-cache}"
mkdir -p "$CLANG_MODULE_CACHE_PATH"
python3 - "$d/models-ext.swift" <<'PY'
import pathlib, re, sys
src = pathlib.Path("app/Sources/ReflexShared/Models.swift").read_text()
m_item = re.search(r"extension ItemInfo: Identifiable \{.*?\n\}", src, re.S)
m_rail = re.search(r"    public var railAgents: \[AgentInfo\] \{.*?\n    \}", src, re.S)
assert m_item and m_rail, "failed to extract ItemInfo / StateInfo.railAgents from ReflexShared/Models.swift"
out = "import Foundation\n\n" + m_item.group(0).replace("extension ItemInfo: Identifiable", "extension ItemInfo") + "\n\nextension StateInfo {\n" + m_rail.group(0) + "\n}\n"
pathlib.Path(sys.argv[1]).write_text(out)
PY
swiftc -module-cache-path "$CLANG_MODULE_CACHE_PATH" \
  app/Sources/Reflex/Asks.swift "$d/stubs.swift" "$d/models-ext.swift" "$d/main.swift" -o "$d/test-asks"
"$d/test-asks"
