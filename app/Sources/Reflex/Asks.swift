import Foundation

// StateInfo.railAgents and ItemInfo prompt helpers live in ReflexShared/Models.swift.

// What a blocked agent is asking, for the question card. Claude writes the
// call it is waiting on (AskUserQuestion, or a tool that needs your OK) to its
// session file before it asks, so the card reads the whole question, each
// choice's description and the command's own one-line summary from there.
// The keys you press still come from the screen; when the two disagree, or
// for other agents, the card reads the screen as before.

/// One choice, as the card words it.
struct AskChoice: Equatable {
    var label: String
    var detail: String?
    /// Comes with a preview (a diagram, a mockup) that only the terminal shows.
    var preview = false
}

struct AskDetail: Equatable {
    /// AskUserQuestion's short header ("Approach"), or the tool's name.
    var header: String?
    var question: String
    /// Question `n` of `of`, when the agent asked several at once.
    var step: (n: Int, of: Int)?
    /// The command, plan, file or address it wants to use.
    var code: String?
    /// Beside the code: "+12 −3", "40 lines".
    var note: String?
    /// Screen option key → how the card shows it.
    var choices: [String: AskChoice] = [:]

    static func == (l: AskDetail, r: AskDetail) -> Bool {
        l.header == r.header && l.question == r.question && l.step?.n == r.step?.n && l.step?.of == r.step?.of
            && l.code == r.code && l.note == r.note && l.choices == r.choices
    }
}

// The same item can be redrawn with new options. Never reuse a parsed
// label across screens, even when the daemon item ID did not change.
struct ScreenPrompt {
    let item: ItemInfo
    let detail: AskDetail?

    init(_ item: ItemInfo) {
        self.item = item
        detail = item.kind == "route" || item.options.isEmpty ? nil : Asks.fromScreen(item, item.body)
    }

    func detail(for current: ItemInfo) -> AskDetail? {
        current == item ? detail : nil
    }
}

@MainActor
final class Asks: ObservableObject {
    static let shared = Asks()

    /// Pane → the latest item read for it and what it asks. Kept per pane so
    /// a question whose item is replaced (its choices changed) keeps showing
    /// while the new one is read.
    @Published private(set) var detail: [String: (item: Int, ask: AskDetail)] = [:]
    private var paths: [String: URL] = [:]

    func ask(for item: ItemInfo) -> AskDetail? {
        guard let entry = detail[item.pane] else { return nil }
        if entry.item == item.id { return entry.ask }
        // While a replacement item for a multi-select question is loading
        // (ticking a checkbox changes the item id), keep showing the current
        // detail to avoid flicker; for a new prompt, fall back immediately.
        let isMulti = item.options.contains { o in
            let l = o.label.bare
            return l.hasPrefix("[ ]") || l.hasPrefix("[✔]") || l.hasPrefix("[✓]") || l.hasPrefix("[x]")
        }
        return isMulti ? entry.ask : nil
    }

    func load(_ item: ItemInfo, agent: AgentInfo?) async {
        // A pane with no question any more: its last one is not shown again.
        forget(keeping: Set(Store.shared.state.inbox.filter { $0.kind == "ask" }.map(\.pane)))
        if item.options.isEmpty || item.isQueuedCodexQuestion || item.isCodexFolderAccess || item.isArrowFolderAccess || item.isCodexHooksReview || detail[item.pane]?.item == item.id { return }
        let screen = await Client.local.pane(item.pane, lines: 30)
        var url: URL?
        if let a = agent, a.kind == "claude", !a.session.isEmpty {
            let profile = a.profile ?? ""
            let cacheKey = "\(profile):\(a.session)"
            url = paths[cacheKey]
            if url == nil {
                let id = a.session
                url = await Blocking.run { Replies.locate(kind: "claude", id: id, profile: profile) }
                if let url { paths[cacheKey] = url }
            }
        }
        let found = await Blocking.run { [url] in
            Asks.read(item, screen: screen.isEmpty ? item.body : screen, transcript: url)
        }
        guard !Task.isCancelled else { return }
        if let found { detail[item.pane] = (item.id, found) } else { detail[item.pane] = nil }
    }

    func forget(keeping panes: Set<String>) {
        for p in detail.keys where !panes.contains(p) { detail[p] = nil }
    }

    // MARK: Reading

    nonisolated static func read(_ item: ItemInfo, screen: String, transcript: URL?) -> AskDetail? {
        let calls = transcript.map(pending) ?? []
        let active = activeRegion(screen, item: item)
        if let ask = calls.first(where: { $0.name == "AskUserQuestion" }), let d = question(ask.input, item, active) { return d }
        if prompting(active), let call = permission(calls, active), let d = tool(call, item) { return d }
        return fromScreen(item, screen)
    }

    /// The calls the agent is still waiting on: since your last prompt, made
    /// and not yet answered.
    nonisolated static func pending(_ url: URL) -> [(name: String, input: [String: Any])] {
        guard let h = try? FileHandle(forReadingFrom: url) else { return [] }
        defer { try? h.close() }
        let size = (try? h.seekToEnd()) ?? 0
        let from = size > 512 * 1024 ? size - 512 * 1024 : 0
        try? h.seek(toOffset: from)
        let data = (try? h.readToEnd()) ?? Data()
        var calls: [(id: String, name: String, input: [String: Any])] = []
        var answered: Set<String> = []
        for line in SessionArchive.lines(data, dropFirst: from > 0) {
            if (line["isSidechain"] as? Bool) == true { continue }
            let type = line["type"] as? String
            guard type == "assistant" || type == "user", let m = line["message"] as? [String: Any] else { continue }
            let parts = m["content"] as? [[String: Any]] ?? []
            if m["role"] as? String == "user" {
                if (line["isMeta"] as? Bool) != true, parts.allSatisfy({ $0["type"] as? String != "tool_result" }),
                   SessionArchive.prompt(SessionArchive.text(m["content"])) != nil {
                    calls = []; answered = []
                }
                for p in parts where p["type"] as? String == "tool_result" {
                    if let id = p["tool_use_id"] as? String { answered.insert(id) }
                }
            } else {
                for p in parts where p["type"] as? String == "tool_use" {
                    if let id = p["id"] as? String, let name = p["name"] as? String {
                        calls.append((id, name, p["input"] as? [String: Any] ?? [:]))
                    }
                }
            }
        }
        var pendingCalls = calls.filter { !answered.contains($0.id) }.map { ($0.name, $0.input) }
        // Also inspect recently active session-scoped subagent transcripts
        // (<session>/subagents/*.jsonl) for unanswered tool calls so propagated
        // Claude subagent prompts get full command/description enrichment too.
        if url.pathExtension == "jsonl" {
            let subDir = url.deletingPathExtension().appendingPathComponent("subagents", isDirectory: true)
            let cutoff = Date().addingTimeInterval(-60)
            if let entries = try? FileManager.default.contentsOfDirectory(
                at: subDir,
                includingPropertiesForKeys: [.contentModificationDateKey, .isRegularFileKey],
                options: [.skipsHiddenFiles]
            ) {
                let recent = entries.compactMap { u -> (url: URL, mtime: Date)? in
                    guard u.pathExtension == "jsonl",
                          let rv = try? u.resourceValues(forKeys: [.contentModificationDateKey, .isRegularFileKey]),
                          rv.isRegularFile == true,
                          let m = rv.contentModificationDate,
                          m >= cutoff else { return nil }
                    return (u, m)
                }.sorted { $0.mtime < $1.mtime }.suffix(6)
                for sub in recent {
                    guard let sh = try? FileHandle(forReadingFrom: sub.url) else { continue }
                    defer { try? sh.close() }
                    let sSize = (try? sh.seekToEnd()) ?? 0
                    let sFrom = sSize > 128 * 1024 ? sSize - 128 * 1024 : 0
                    try? sh.seek(toOffset: sFrom)
                    let sData = (try? sh.readToEnd()) ?? Data()
                    var sCalls: [(id: String, name: String, input: [String: Any])] = []
                    var sAnswered: Set<String> = []
                    for line in SessionArchive.lines(sData, dropFirst: sFrom > 0) {
                        let type = line["type"] as? String
                        guard type == "assistant" || type == "user", let m = line["message"] as? [String: Any] else { continue }
                        let parts = m["content"] as? [[String: Any]] ?? []
                        if m["role"] as? String == "user" {
                            for p in parts where p["type"] as? String == "tool_result" {
                                if let id = p["tool_use_id"] as? String { sAnswered.insert(id) }
                            }
                        } else {
                            for p in parts where p["type"] as? String == "tool_use" {
                                if let id = p["id"] as? String, let name = p["name"] as? String {
                                    sCalls.append((id, name, p["input"] as? [String: Any] ?? [:]))
                                }
                            }
                        }
                    }
                    pendingCalls.append(contentsOf: sCalls.filter { !sAnswered.contains($0.id) }.map { ($0.name, $0.input) })
                }
            }
        }
        return pendingCalls
    }

    /// A tool permission prompt is on screen.
    nonisolated static func prompting(_ screen: String) -> Bool {
        [
            "Do you want to",
            "Would you like to proceed",
            "Would you like to run",
            "Would you like to make",
            "Would you like to allow",
            "Would you like to grant",
            "Do you want to approve",
            "Codex wants to edit",
            "Run this command?",
            "Allow creation of this file?",
            "Accept this file edit?",
            "Requesting permission for:",
            "needs approval for",
            "needs permission for",
            "needs approval (asked by",
            "needs your approval",
            "Approval requested",
        ].contains { screen.contains($0) }
    }

    /// Which waiting call the prompt is about: the one whose command, file or
    /// address is on screen, else the only one that can need asking.
    nonisolated static func permission(_ calls: [(name: String, input: [String: Any])], _ screen: String) -> (name: String, input: [String: Any])? {
        let quiet: Set<String> = ["Read", "Grep", "Glob", "LS", "TodoWrite", "ToolSearch", "AskUserQuestion"]
        let asking = calls.filter { !quiet.contains($0.name) }
        let flat = squash(screen)
        if let hit = asking.first(where: { c in
            let mark = (c.input["command"] ?? c.input["file_path"] ?? c.input["url"]) as? String
            return mark.map { squash(String($0.prefix(40))) }.map { !$0.isEmpty && flat.contains($0) } ?? false
        }) { return hit }
        if screen.contains("Would you like to proceed"), let plan = asking.first(where: { $0.name == "ExitPlanMode" }) { return plan }
        return asking.count == 1 ? asking[0] : nil
    }

    /// Without whitespace: a wrapped, indented command still matches.
    nonisolated private static func squash(_ s: String) -> String {
        String(s.unicodeScalars.filter { !CharacterSet.whitespacesAndNewlines.contains($0) && !"│┃║".unicodeScalars.contains($0) }.map(Character.init))
    }

    /// An option's label, without the multi-select box.
    nonisolated static func bareLabel(_ s: String) -> String {
        var t = s.bare.trimmingCharacters(in: .whitespaces)
        if let r = t.range(of: #"^\[[ ✔✓xX×]\]\s*"#, options: .regularExpression) { t.removeSubrange(r) }
        return t
    }

    nonisolated private static func same(_ screen: String, _ record: String) -> Bool {
        let s = screen.trimmingCharacters(in: CharacterSet(charactersIn: " …."))
        return !s.isEmpty && (record == s || record.hasPrefix(s))
    }

    /// AskUserQuestion: the question whose every choice is on screen (and,
    /// when two share their choices, whose words are).
    nonisolated static func question(_ input: [String: Any], _ item: ItemInfo, _ screen: String) -> AskDetail? {
        let qs = input["questions"] as? [[String: Any]] ?? []
        let shown = item.options.map { ($0.key, bareLabel($0.label)) }
        var fits: [AskDetail] = []
        for (i, q) in qs.enumerated() {
            let opts = q["options"] as? [[String: Any]] ?? []
            var choices: [String: AskChoice] = [:]
            for o in opts {
                guard let label = o["label"] as? String,
                      let key = shown.first(where: { same($0.1, label) })?.0 else { choices = [:]; break }
                let desc = (o["description"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
                let preview = (o["preview"] as? String).map { !$0.isEmpty } ?? false
                choices[key] = AskChoice(label: label, detail: desc?.isEmpty == false ? desc : nil, preview: preview)
            }
            guard !opts.isEmpty, choices.count == opts.count, let text = q["question"] as? String else { continue }
            let header = (q["header"] as? String).flatMap { $0.isEmpty ? nil : $0 }
            fits.append(AskDetail(header: header, question: text.trimmingCharacters(in: .whitespacesAndNewlines),
                                  step: qs.count > 1 ? (i + 1, qs.count) : nil, choices: choices))
        }
        let flat = squash(screen)
        return fits.first { flat.contains(squash(String($0.question.prefix(40)))) } ?? fits.first
    }

    /// A tool waiting for your OK: what it is for, then what it would run.
    nonisolated static func tool(_ call: (name: String, input: [String: Any]), _ item: ItemInfo) -> AskDetail? {
        let i = call.input
        func s(_ k: String) -> String? { (i[k] as? String).flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 } }
        func lines(_ t: String?) -> Int { t.map { $0.isEmpty ? 0 : $0.components(separatedBy: "\n").count } ?? 0 }
        let file = s("file_path").map { ($0 as NSString).lastPathComponent }
        var d: AskDetail
        switch call.name {
        case "Bash":
            d = AskDetail(header: "Command", question: s("description") ?? "Run this command?", code: s("command"))
        case "Edit", "MultiEdit":
            let edits = i["edits"] as? [[String: Any]] ?? [i]
            let gone = edits.map { lines($0["old_string"] as? String) }.reduce(0, +)
            let added = edits.map { lines($0["new_string"] as? String) }.reduce(0, +)
            d = AskDetail(header: "Edit", question: "Edit \(file ?? "a file")?", code: s("file_path")?.abbreviatingHome, note: "+\(added) −\(gone)")
        case "Write":
            let n = lines(s("content"))
            let exists = s("file_path").map { FileManager.default.fileExists(atPath: $0) } ?? false
            d = AskDetail(header: "Write", question: "\(exists ? "Overwrite" : "Create") \(file ?? "a file")?",
                          code: s("file_path")?.abbreviatingHome, note: n == 1 ? "1 line" : "\(n) lines")
        case "NotebookEdit":
            d = AskDetail(header: "Edit", question: "Edit \(file ?? "a notebook")?", code: s("notebook_path")?.abbreviatingHome)
        case "WebFetch":
            let host = s("url").flatMap { URL(string: $0)?.host } ?? "a page"
            d = AskDetail(header: "Fetch", question: "Fetch \(host)?", code: s("url"))
        case "WebSearch":
            d = AskDetail(header: "Search", question: "Search the web?", code: s("query"))
        case "ExitPlanMode":
            d = AskDetail(header: "Plan", question: "Start on this plan?", code: s("plan").map(Replies.plain))
        default:
            // An MCP tool: mcp__server__tool.
            let parts = call.name.components(separatedBy: "__")
            let name = parts.count >= 3 ? "\(parts[2...].joined(separator: "__")) from \(parts[1])" : call.name
            let body = (try? JSONSerialization.data(withJSONObject: i, options: [.sortedKeys, .withoutEscapingSlashes]))
                .flatMap { String(data: $0, encoding: .utf8) }
            d = AskDetail(header: "Tool", question: s("description") ?? "Use \(name)?", code: body.map { String($0.prefix(2000)) })
        }
        for o in item.options { d.choices[o.key] = choice(o.label.bare) }
        return d
    }

    /// Permission choices, shorter: "Yes, and don't ask again for
    /// npm test commands in /Users/…/app" → "Yes, don't ask again", with the
    /// rest under it. Handles Claude, agy, and Codex phrasings.
    nonisolated static func choice(_ label: String) -> AskChoice {
        var t = label.trimmingCharacters(in: .whitespaces)
        if let r = t.range(of: #"\s*\((esc|shift\+tab|tab|[ypan])\)$"#, options: [.regularExpression, .caseInsensitive]) {
            t.removeSubrange(r)
        }
        if t.hasPrefix("Yes, and don't ask again for ") {
            let rest = String(t.dropFirst("Yes, and don't ask again for ".count))
            return AskChoice(label: "Yes, don't ask again", detail: "for " + rest)
        }
        if t.hasPrefix("Yes, and always allow in this conversation for ") {
            let rest = String(t.dropFirst("Yes, and always allow in this conversation for ".count))
            return AskChoice(label: "Yes, always allow in this conversation", detail: "for " + rest)
        }
        if t.hasPrefix("Yes, and always allow for ") {
            var rest = String(t.dropFirst("Yes, and always allow for ".count))
            let persistSuffix = " (Persist to settings.json)"
            let persist = rest.hasSuffix(persistSuffix)
            if persist { rest.removeLast(persistSuffix.count) }
            return AskChoice(label: persist ? "Yes, always allow (persist)" : "Yes, always allow", detail: "for " + rest)
        }
        if t.hasPrefix("No, and tell Claude what to do differently") { return AskChoice(label: "No, tell Claude what to do instead") }
        if t.hasPrefix("No, and tell Codex what to do differently") { return AskChoice(label: "No, tell Codex what to do instead") }
        return AskChoice(label: t)
    }

    /// The screen alone: extracts the active prompt block at the bottom of the
    /// screen (never older scrollback prose), including header, reason, command
    /// or target code block, and formatted choices across harnesses.
    nonisolated static func fromScreen(_ item: ItemInfo, _ screen: String) -> AskDetail? {
        if item.isQueuedCodexQuestion {
            let first = item.body.components(separatedBy: "\n")
                .map { $0.trimmingCharacters(in: .whitespaces) }
                .first { !$0.isEmpty } ?? "Codex has a question for you."
            return AskDetail(header: "Question", question: first)
        }
        if item.isCodexFolderAccess {
            let parts = item.body.components(separatedBy: "\n")
            return AskDetail(header: "Folder access", question: parts[0], code: parts[1], note: parts.dropFirst(2).joined(separator: " "))
        }
        let rawLines = screen.components(separatedBy: "\n")
        if item.isArrowFolderAccess {
            let rows = rawLines.map { $0.trimmingCharacters(in: .whitespaces) }
            let question = rows.last { $0.hasPrefix("Quick safety check:") || $0.hasPrefix("Do you trust ") }
            let path = rows.last { $0.hasPrefix("/") || $0.hasPrefix("~/") }
            return AskDetail(header: "Folder access", question: question ?? "Trust this folder?", code: path)
        }
        if item.isCodexHooksReview {
            let rows = rawLines.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
            let start = rows.lastIndex { $0.lowercased() == "hooks need review" } ?? 0
            let stop = rows[start...].firstIndex {
                $0.hasPrefix("›") || $0.hasPrefix("❯") || $0.hasPrefix(">") || $0.hasPrefix("1.")
            } ?? rows.endIndex
            let details = rows[min(start + 1, stop)..<stop].joined(separator: " ")
            return AskDetail(header: "Hooks", question: "Hooks need review", note: details.isEmpty ? nil : details)
        }
        guard let anchor = optionsAnchor(rawLines, item: item) else { return nil }
        if rawLines[..<anchor.start].last(where: { !stripBox($0).isEmpty }).map({ stripBox($0) }) == "Do you want to proceed?",
           rawLines[anchor.start...].contains(where: {
               stripBox($0).range(of: #"^↑\s*\d+ more lines?$"#, options: .regularExpression) != nil
           }) {
            return AskDetail(header: "Command", question: "Part of this command is hidden. Open terminal to review.")
        }
        let sec = extractSection(rawLines, above: anchor.start)
        let sectionText = sec.lines.joined(separator: "\n")
        let isPerm = prompting(sectionText) || sec.ruleHeader != nil

        func formattedChoices(_ force: Bool) -> [String: AskChoice] {
            var out: [String: AskChoice] = [:]
            for o in item.options {
                let raw = o.label.bare
                let c = choice(raw)
                if force || c.detail != nil || c.label != raw.trimmingCharacters(in: .whitespaces) {
                    out[o.key] = c
                }
            }
            return out
        }

        // 0. Bordered subagent alert cards (agy: "<agent> needs approval for <Tool>" or "<agent> has a question").
        if let parsed = parseSubagentAlertBlock(rawLines, footerIndex: anchor.start, item: item) {
            return parsed
        }

        // 1. Structured permission blocks with "Reason:" and/or "Requesting permission for:" (agy, etc.)
        if let parsed = parsePermissionBlock(sec.lines, ruleHeader: sec.ruleHeader) {
            return AskDetail(header: parsed.header, question: parsed.question, code: parsed.code,
                             note: parsed.note, choices: formattedChoices(true))
        }

        // 2. Codex-style command block ("Would you like to run…" + "$ <command>")
        if let parsed = parseDollarCommandBlock(sec.lines, ruleHeader: sec.ruleHeader) {
            return AskDetail(header: parsed.header, question: parsed.question, code: parsed.code,
                             note: parsed.note, choices: formattedChoices(true))
        }

        // 3. Claude-style ruled/titled permission block ("Bash command" / "Edit file …" + body + "Do you want to…")
        if sec.hitRule || isPerm, let parsed = parseTitledBlock(sec.lines, ruleHeader: sec.ruleHeader) {
            return AskDetail(header: parsed.header, question: parsed.question, code: parsed.code,
                             note: parsed.note, choices: formattedChoices(true))
        }

        // 4. Plain question above the active choices (multi-choice, trust menu, etc.)
        guard let q = questionParagraph(sec.lines) else { return nil }
        return AskDetail(header: canonicalHeader(sec.ruleHeader), question: q, choices: formattedChoices(isPerm))
    }

    /// The bounded bottom region of `screen` holding the active prompt (so
    /// transcript-backed matching never matches an older turn in scrollback).
    nonisolated static func activeRegion(_ screen: String, item: ItemInfo?) -> String {
        let rawLines = screen.components(separatedBy: "\n")
        guard let anchor = optionsAnchor(rawLines, item: item) else {
            return rawLines.suffix(30).joined(separator: "\n")
        }
        if let alert = findSubagentAlertBounds(rawLines, footerIndex: anchor.start) {
            return rawLines[alert.headerIndex...].joined(separator: "\n")
        }
        let sec = extractSection(rawLines, above: anchor.start)
        let start = min(sec.startIndex, anchor.start)
        return rawLines[start...].joined(separator: "\n")
    }

    nonisolated static func paragraph(_ screen: String) -> String? {
        let rawLines = screen.components(separatedBy: "\n")
        guard let anchor = optionsAnchor(rawLines, item: nil) else { return nil }
        let sec = extractSection(rawLines, above: anchor.start)
        return questionParagraph(sec.lines)
    }

    // MARK: Screen structure helpers

    private nonisolated static let borderChars: Set<Character> = ["│", "┃", "║", "╭", "╮", "╰", "╯"]
    private nonisolated static let ruleChars: Set<Character> = ["─", "━", "═", "-", "_", "╌", "┄"]
    private nonisolated static let numMarkers: Set<Character> = ["❯", ">", "›", "▶", "●"]
    private nonisolated static let arrowMarkers: Set<Character> = ["❯", ">", "›", "▶"]

    nonisolated private static func stripBoxKeepIndent(_ s: String) -> String {
        var chars = Array(s)
        while let last = chars.last, last == "\r" || last == " " || last == "\t" || borderChars.contains(last) {
            chars.removeLast()
        }
        let leadSpaces = chars.prefix(while: { $0 == " " }).count
        if leadSpaces < chars.count, borderChars.contains(chars[leadSpaces]) {
            chars.removeFirst(leadSpaces)
            while let first = chars.first, borderChars.contains(first) {
                chars.removeFirst()
            }
        }
        return String(chars)
    }

    nonisolated private static func stripBox(_ s: String) -> String {
        stripBoxKeepIndent(s).trimmingCharacters(in: .whitespaces)
    }

    nonisolated private static func isRule(_ trimmed: String) -> Bool {
        trimmed.count >= 4 && trimmed.allSatisfy { ruleChars.contains($0) }
    }

    nonisolated private static func isDashedRule(_ trimmed: String) -> Bool {
        trimmed.count >= 4 && trimmed.allSatisfy { $0 == "╌" || $0 == "┄" }
    }

    nonisolated private static func isTabBar(_ trimmed: String) -> Bool {
        trimmed.contains("☐") || trimmed.contains("☒") || trimmed.contains("✔ Submit") || trimmed.hasPrefix("←")
    }

    nonisolated private static func isTranscriptBoundary(_ trimmed: String) -> Bool {
        let prefixes = ["● ", "• ", "◦ ", "▸ ", "⏺ ", "✻ ", "✽ ", "✶ ", "✳ ", "✢ ", "⎿ ", "⏵"]
        if prefixes.contains(where: { trimmed.hasPrefix($0) }) { return true }
        if trimmed == "❯" || trimmed.hasPrefix("❯ ") { return true }
        return false
    }

    nonisolated private static func isShortHeader(_ trimmed: String) -> Bool {
        guard !trimmed.isEmpty, trimmed.count <= 32 else { return false }
        if isRule(trimmed) || isTabBar(trimmed) || isTranscriptBoundary(trimmed) { return false }
        if parseNumberedOption(trimmed) != nil { return false }
        let words = trimmed.split(whereSeparator: \.isWhitespace)
        guard words.count <= 4 else { return false }
        if let first = trimmed.first, "●•◦▸⏺✻❯>›$-*#".contains(first) { return false }
        if let last = trimmed.last, ".?:,;".contains(last) { return false }
        return true
    }

    nonisolated private static func parseNumberedOption(_ line: String) -> (num: Int, marked: Bool, label: String)? {
        var t = stripBox(line)
        guard !t.isEmpty else { return nil }
        var marked = false
        if let first = t.first, numMarkers.contains(first) {
            marked = true
            t = String(t.dropFirst()).trimmingCharacters(in: .whitespaces)
        }
        let chars = Array(t)
        guard chars.count >= 3,
              let ascii = chars[0].asciiValue, ascii >= 49 && ascii <= 57,
              (chars[1] == "." || chars[1] == ")"),
              chars[2] == " " else { return nil }
        let label = String(chars[3...]).trimmingCharacters(in: .whitespaces)
        return (Int(ascii - 48), marked, label)
    }

    nonisolated private static func parseHotkeyBar(_ rawLines: [String], at idx: Int) -> (firstLabel: String, headerIndex: Int)? {
        guard rawLines[idx].localizedCaseInsensitiveContains("ctrl+k") else { return nil }
        let cleaned = stripBox(rawLines[idx]).replacingOccurrences(
            of: #"\s+\(?(?:\+\d+\s+more|\d+/\d+)\)?$"#,
            with: "",
            options: [.regularExpression, .caseInsensitive]
        )
        let lower = cleaned.lowercased()
        guard !cleaned.isEmpty, lower.contains("ctrl+k"), lower.contains("alt+j") else { return nil }
        let segs = cleaned.components(separatedBy: CharacterSet(charactersIn: "·•|"))
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
        guard segs.count >= 2 else { return nil }
        var firstLabel: String?
        var hasCtrlK = false
        var hasAltJ = false
        for seg in segs {
            let parts = seg.split(separator: " ", maxSplits: 1, omittingEmptySubsequences: true)
            guard parts.count == 2 else {
                if seg.range(of: #"^\(?(?:\+?\d+\s*(?:more|pending|waiting|alerts?)|\d+/\d+)\)?$"#, options: [.regularExpression, .caseInsensitive]) != nil {
                    continue
                }
                return nil
            }
            let key = String(parts[0]).lowercased()
            let verb = String(parts[1]).trimmingCharacters(in: .whitespaces)
            guard !verb.isEmpty,
                  key.range(of: #"^(?:(?:ctrl|alt|shift|meta)\+[a-z0-9]|esc|enter|tab)$"#, options: .regularExpression) != nil else {
                return nil
            }
            if key == "ctrl+k" { hasCtrlK = true }
            if key == "alt+j" { hasAltJ = true }
            if firstLabel == nil {
                let cap = verb.prefix(1).uppercased() + verb.dropFirst()
                firstLabel = "\(cap) (\(key))"
            }
        }
        guard hasCtrlK, hasAltJ, let firstLabel else { return nil }
        guard let bounds = findSubagentAlertBounds(rawLines, footerIndex: idx) else { return nil }
        return (firstLabel, bounds.headerIndex)
    }

    nonisolated private static func findSubagentAlertBounds(
        _ rawLines: [String],
        footerIndex: Int
    ) -> (headerIndex: Int, bodyStart: Int, isQuestion: Bool, agent: String, toolLabel: String)? {
        let lo = max(0, footerIndex - 48)
        var j = footerIndex - 1
        var topBordered: Int?
        var hitTopOrRule = false
        while j >= lo {
            let rawT = rawLines[j].trimmingCharacters(in: .whitespaces)
            if isRule(rawT) {
                if j <= 2 { hitTopOrRule = true }
                break
            }
            if rawT.hasPrefix("│") || rawT.hasPrefix("┃") || rawT.hasPrefix("║") {
                topBordered = j
            }
            let bt = stripBox(rawLines[j])
            let btLower = bt.lowercased()
            if let r = btLower.range(of: " has a question") {
                let agent = String(bt[..<r.lowerBound]).trimmingCharacters(in: .whitespaces)
                if !agent.isEmpty {
                    return (j, j + 1, true, agent, "")
                }
            }
            if let r = btLower.range(of: " needs approval for ") {
                let agent = String(bt[..<r.lowerBound]).trimmingCharacters(in: .whitespaces)
                var tool = String(bt[r.upperBound...]).trimmingCharacters(in: .whitespaces)
                tool = tool.replacingOccurrences(
                    of: #"\s+(?:\(\+\d+\s+more\)|\d+/\d+)$"#,
                    with: "",
                    options: [.regularExpression, .caseInsensitive]
                )
                if !agent.isEmpty, !tool.isEmpty {
                    return (j, j + 1, false, agent, tool)
                }
            }
            if j == 0 { hitTopOrRule = true }
            j -= 1
        }
        // Clipped subagent alert card: header scrolled above the viewport/top border.
        let footerTrim = rawLines[footerIndex].trimmingCharacters(in: .whitespaces)
        let footerBordered = footerTrim.hasPrefix("│") || footerTrim.hasPrefix("┃") || footerTrim.hasPrefix("║")
        let below = footerIndex + 1 < rawLines.count ? Array(rawLines[(footerIndex + 1)...]) : []
        let hasLiveChrome = below.contains { line in
            let low = line.lowercased()
            return low.contains("alt+[ agents") || low.contains("needs you") || low.contains("blocked · ")
        }
        guard footerBordered, hitTopOrRule, hasLiveChrome, let start = topBordered else { return nil }
        let footerLower = stripBox(rawLines[footerIndex]).lowercased()
        let isQuestion = !footerLower.contains("ctrl+k approve")
        var tool = "Tool"
        for line in below {
            if let r = line.range(of: "Blocked · ") {
                let rest = String(line[r.upperBound...])
                if let first = rest.components(separatedBy: " · ").first?.trimmingCharacters(in: .whitespaces), !first.isEmpty {
                    tool = first
                    break
                }
            }
        }
        return (start, start, isQuestion, "Subagent", tool)
    }

    nonisolated private static func optionsAnchor(_ rawLines: [String], item: ItemInfo?) -> (start: Int, end: Int)? {
        struct Group { var start: Int; var end: Int; var marked: Bool; var firstLabel: String; var count: Int }

        // 1. Sequential numbered option groups starting at 1.
        var groups: [Group] = []
        var cur: Group?
        let numbered = rawLines.map(parseNumberedOption)
        for (i, candidate) in numbered.enumerated() {
            guard let opt = candidate else { continue }
            if opt.num == 1 {
                if let g = cur { groups.append(g) }
                cur = Group(start: i, end: i, marked: opt.marked, firstLabel: opt.label, count: 1)
            } else if var g = cur, opt.num == g.count + 1, i - g.end <= 10 {
                g.end = i
                g.marked = g.marked || opt.marked
                g.count += 1
                cur = g
            }
        }
        if let g = cur { groups.append(g) }
        let validGroups = groups.filter { $0.count >= 2 || ($0.count == 1 && $0.marked) }

        // 2. Unnumbered arrow menu runs (exactly 1 marked line, >= 2 lines at same indent).
        struct MenuLine { var idx: Int; var col: Int; var text: String; var sel: Bool }
        struct MenuRun { var start: Int; var end: Int; var firstLabel: String }
        var menus: [MenuRun] = []
        var col = Int.max
        var run: [MenuLine] = []
        func flushMenu() {
            if run.count >= 2, run.filter(\.sel).count == 1, let first = run.first, let last = run.last {
                menus.append(MenuRun(start: first.idx, end: last.idx, firstLabel: first.text))
            }
            col = Int.max
            run = []
        }
        var nonEmpty = [Int](repeating: 0, count: rawLines.count + 1)
        for (i, line) in rawLines.enumerated() {
            let cleaned = stripBoxKeepIndent(line)
            let lead = cleaned.prefix(while: { $0 == " " }).count
            let t = cleaned.trimmingCharacters(in: .whitespaces)
            nonEmpty[i + 1] = nonEmpty[i] + (t.isEmpty ? 0 : 1)
            if t.isEmpty || numbered[i] != nil {
                flushMenu()
                continue
            }
            let ml: MenuLine
            let chars = Array(t)
            if chars.count >= 2, arrowMarkers.contains(chars[0]), chars[1] == " " {
                ml = MenuLine(idx: i, col: lead + 2, text: String(chars[2...]).trimmingCharacters(in: .whitespaces), sel: true)
            } else {
                ml = MenuLine(idx: i, col: lead, text: t, sel: false)
            }
            if ml.col == col {
                run.append(ml)
            } else {
                flushMenu()
                col = ml.col
                run = [ml]
            }
        }
        flushMenu()

        func nonEmptyAfter(_ idx: Int) -> Int {
            nonEmpty[rawLines.count] - nonEmpty[idx + 1]
        }

        // 3. Bordered subagent alert hotkey bars (`ctrl+k ... · alt+j manage`).
        var hotkeys: [(idx: Int, firstLabel: String)] = []
        for i in stride(from: rawLines.count - 1, through: 0, by: -1) {
            if nonEmptyAfter(i) > 16 { break }
            if let hb = parseHotkeyBar(rawLines, at: i) {
                hotkeys.append((i, hb.firstLabel))
            }
        }
        hotkeys.reverse()

        // If we know the card's first option label, prefer the bottom-most group matching it.
        if let firstOpt = item?.options.first {
            let want = bareLabel(firstOpt.label)
            let matchedNum = firstOpt.key == "1"
                ? validGroups.last { let l = bareLabel($0.firstLabel); return same(l, want) || same(want, l) }
                : nil
            let matchedMenu = menus.last { same($0.firstLabel, want) || same(want, $0.firstLabel) }
            let matchedHot = hotkeys.last { same($0.firstLabel, want) || same(want, $0.firstLabel) }
            var best: (start: Int, end: Int)?
            if let g = matchedNum { best = (g.start, g.end) }
            if let m = matchedMenu, best == nil || m.start > best!.end { best = (m.start, m.end) }
            if let h = matchedHot, best == nil || h.idx > best!.end { best = (h.idx, h.idx) }
            if let best { return best }
        }

        let lastMarked = validGroups.last(where: \.marked)
        let lastUnmarked = validGroups.last { !$0.marked && nonEmptyAfter($0.end) <= 6 }
        let numGroup: Group?
        if let m = lastMarked, let u = lastUnmarked {
            numGroup = u.start > m.end ? u : m
        } else {
            numGroup = lastMarked ?? lastUnmarked
        }
        let lastMenu = menus.last { nonEmptyAfter($0.end) <= 8 }
        let lastHot = hotkeys.last
        if let m = lastMenu, (numGroup == nil || m.start > numGroup!.end), (lastHot == nil || m.start > lastHot!.idx) {
            return (m.start, m.end)
        }
        if let g = numGroup, lastHot == nil || g.start > lastHot!.idx {
            return (g.start, g.end)
        }
        if let h = lastHot {
            return (h.idx, h.idx)
        }
        return nil
    }

    nonisolated private static func extractSection(_ rawLines: [String], above optStart: Int) -> (lines: [String], startIndex: Int, ruleHeader: String?, hitRule: Bool) {
        var collected: [String] = []
        var ruleHeader: String?
        var hitRule = false
        var startIndex = optStart
        var inDashedBox = false
        var i = optStart - 1
        while i >= 0, collected.count < 40 {
            let raw = stripBoxKeepIndent(rawLines[i])
            let t = raw.trimmingCharacters(in: .whitespaces)
            if isDashedRule(t) {
                if inDashedBox {
                    inDashedBox = false
                    collected.insert(raw, at: 0)
                    startIndex = i
                    i -= 1
                    continue
                }
                // Claude Code 2.1+ wraps Bash/Run command bodies inside a pair of `╌` dashed rules:
                // keep walking past the inner box so the title and command stay inside the section.
                var hasMatchingTop = false
                var k = i - 1
                let lo = max(0, i - 35)
                while k >= lo {
                    let kt = stripBox(rawLines[k])
                    if isDashedRule(kt) { hasMatchingTop = true; break }
                    if isRule(kt) || isTabBar(kt) || isTranscriptBoundary(kt) { break }
                    k -= 1
                }
                if hasMatchingTop {
                    inDashedBox = true
                    collected.insert(raw, at: 0)
                    startIndex = i
                    i -= 1
                    continue
                }
            }
            if isRule(t) {
                hitRule = true
                var j = i - 1
                while j >= 0, stripBox(rawLines[j]).isEmpty { j -= 1 }
                if j >= 0 {
                    let cand = stripBox(rawLines[j])
                    // An unmatched closing dash belongs to a scrolled command.
                    // The preceding row is shell text, even if it is just "date".
                    if !isDashedRule(t) && isShortHeader(cand) { ruleHeader = cand }
                }
                break
            }
            if !inDashedBox && (isTabBar(t) || isTranscriptBoundary(t)) { break }
            collected.insert(raw, at: 0)
            startIndex = i
            i -= 1
        }
        while let first = collected.first, first.trimmingCharacters(in: .whitespaces).isEmpty {
            collected.removeFirst()
            startIndex += 1
        }
        while let last = collected.last, last.trimmingCharacters(in: .whitespaces).isEmpty { collected.removeLast() }
        return (collected, startIndex, ruleHeader, hitRule)
    }

    nonisolated private static func splitParagraphs(_ lines: [String]) -> [[String]] {
        var paras: [[String]] = []
        var cur: [String] = []
        for l in lines {
            if l.trimmingCharacters(in: .whitespaces).isEmpty {
                if !cur.isEmpty { paras.append(cur); cur = [] }
            } else {
                cur.append(l)
            }
        }
        if !cur.isEmpty { paras.append(cur) }
        return paras
    }

    nonisolated private static func joinProse(_ lines: [String]) -> String {
        lines.map { $0.trimmingCharacters(in: .whitespaces) }
            .joined(separator: " ")
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
    }

    nonisolated private static func dedent(_ lines: [String]) -> String {
        let nonEmpty = lines.filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
        let minIndent = nonEmpty.map { $0.prefix(while: { $0 == " " }).count }.min() ?? 0
        return lines.map { l in
            let trimmed = l.trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty { return "" }
            return String(l.dropFirst(min(minIndent, l.count)))
        }.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    nonisolated private static func isGenericPrompt(_ s: String) -> Bool {
        let l = s.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return [
            "run this command?",
            "do you want to proceed?",
            "proceed?",
            "allow this command?",
            "allow this action?",
            "would you like to run the following command?",
            "would you like to proceed?",
            "approve this command?",
        ].contains(l)
    }

    nonisolated private static func canonicalHeader(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return nil }
        let l = t.lowercased()
        if l == "bash command" || l == "shell command" || l == "run command" || l == "command"
            || l.hasPrefix("bash command (") || l.hasPrefix("run command (") { return "Command" }
        if l.hasPrefix("edit") || l.hasPrefix("update file") || l.hasPrefix("patch") { return "Edit" }
        if l.hasPrefix("write") || l.hasPrefix("create file") { return "Write" }
        if l.hasPrefix("read file") { return "Read" }
        if l.hasPrefix("webfetch") || l.hasPrefix("fetch") { return "Fetch" }
        if l.hasPrefix("websearch") || l.hasPrefix("search") { return "Search" }
        if l.hasPrefix("mcp") || l == "tool" { return "Tool" }
        return t
    }

    private struct ParsedPrompt {
        var header: String?
        var question: String
        var code: String?
        var note: String?
    }

    /// Parses bordered agy subagent alert cards (`<agent> needs approval for <Tool>`
    /// and `<agent> has a question` above `ctrl+k ... · alt+j manage`).
    nonisolated private static func parseSubagentAlertBlock(_ rawLines: [String], footerIndex: Int, item: ItemInfo) -> AskDetail? {
        guard parseHotkeyBar(rawLines, at: footerIndex) != nil,
              let bounds = findSubagentAlertBounds(rawLines, footerIndex: footerIndex) else {
            return nil
        }
        var bodyLines: [String] = []
        var reasonLines: [String] = []
        if bounds.bodyStart < footerIndex {
            for i in bounds.bodyStart..<footerIndex {
                let raw = stripBoxKeepIndent(rawLines[i])
                let t = raw.trimmingCharacters(in: .whitespaces)
                if t.isEmpty || isRule(t) { continue }
                if t.lowercased().hasPrefix("reason:") {
                    let rest = String(t.dropFirst("reason:".count)).trimmingCharacters(in: .whitespaces)
                    if !rest.isEmpty { reasonLines.append(rest) }
                    continue
                }
                bodyLines.append(raw)
            }
        }

        var choices: [String: AskChoice] = [:]
        for o in item.options {
            let raw = o.label.bare.trimmingCharacters(in: .whitespaces)
            if let open = raw.lastIndex(of: "("), raw.hasSuffix(")") {
                let verb = String(raw[..<open]).trimmingCharacters(in: .whitespaces)
                let keyHint = String(raw[raw.index(after: open)..<raw.index(before: raw.endIndex)]).lowercased()
                if keyHint == "ctrl+k" {
                    let lbl = bounds.isQuestion ? "Open question picker" : verb
                    choices[o.key] = AskChoice(label: lbl, detail: keyHint)
                } else if keyHint == "alt+j" {
                    choices[o.key] = AskChoice(label: "Manage in terminal", detail: keyHint)
                } else {
                    choices[o.key] = AskChoice(label: verb, detail: keyHint)
                }
            } else {
                choices[o.key] = AskChoice(label: raw)
            }
        }

        if bounds.isQuestion {
            let body = joinProse(bodyLines)
            let q = body.isEmpty ? "\(bounds.agent) has a question" : "\(bounds.agent): \(body)"
            return AskDetail(header: "Subagent · Question", question: q, code: nil, note: nil, choices: choices)
        }

        let maxInner = bodyLines.map { $0.replacingOccurrences(of: #"\s+$"#, with: "", options: .regularExpression).count }.max() ?? 0
        var joined = ""
        for (idx, raw) in bodyLines.enumerated() {
            let t = raw.trimmingCharacters(in: .whitespaces)
            if idx == 0 {
                joined = t
                continue
            }
            let prevRaw = bodyLines[idx - 1]
            let prevTrim = prevRaw.trimmingCharacters(in: .whitespaces)
            let prevWidth = prevRaw.replacingOccurrences(of: #"\s+$"#, with: "", options: .regularExpression).count
            let hitMargin = prevWidth >= max(50, maxInner - 6)
            if hitMargin,
               let lastCh = prevTrim.last, "/_.-:=".contains(lastCh),
               let firstCh = t.first, firstCh.isLetter || firstCh.isNumber || "._/~=-".contains(firstCh) {
                joined += t
            } else {
                joined += " " + t
            }
        }
        var cleaned = joined.trimmingCharacters(in: .whitespaces)
        for prefix in ["● ", "⏺ ", "• "] where cleaned.hasPrefix(prefix) {
            cleaned.removeFirst(prefix.count)
            break
        }
        var code = cleaned
        if let lp = cleaned.firstIndex(of: "("), cleaned.hasSuffix(")") {
            let fn = String(cleaned[..<lp]).trimmingCharacters(in: .whitespaces)
            let inner = String(cleaned[cleaned.index(after: lp)..<cleaned.index(before: cleaned.endIndex)]).trimmingCharacters(in: .whitespaces)
            let shellTools: Set<String> = ["bash", "command", "run", "run_command", "shell", "shell_command", "exec_command", "local_shell"]
            if !inner.isEmpty && (shellTools.contains(fn.lowercased()) || fn.lowercased() == bounds.toolLabel.lowercased()) {
                code = inner
            }
        }
        let reason = reasonLines.isEmpty ? nil : joinProse(reasonLines)
        return AskDetail(
            header: "Subagent · \(bounds.toolLabel)",
            question: "\(bounds.agent) needs approval for \(bounds.toolLabel)",
            code: code.isEmpty ? nil : code,
            note: reason,
            choices: choices
        )
    }

    /// Parses agy-style permission blocks ("Reason: …", "Requesting permission for:\n  <cmd>", "Run this command?").
    nonisolated private static func parsePermissionBlock(_ lines: [String], ruleHeader: String?) -> ParsedPrompt? {
        var reasonLines: [String] = []
        var codeLines: [String] = []
        var promptLines: [String] = []
        enum Mode { case none, reason, code, other }
        var mode: Mode = .none
        var sawPermLabel = false

        for raw in lines {
            let t = raw.trimmingCharacters(in: .whitespaces)
            if t.isEmpty {
                mode = .none
                continue
            }
            let lower = t.lowercased()
            if lower.hasPrefix("reason:") {
                mode = .reason
                let rest = String(t.dropFirst("reason:".count)).trimmingCharacters(in: .whitespaces)
                if !rest.isEmpty { reasonLines.append(rest) }
                continue
            }
            if lower.hasPrefix("requesting permission for:") {
                sawPermLabel = true
                mode = .code
                let rest = String(t.dropFirst("requesting permission for:".count)).trimmingCharacters(in: .whitespaces)
                if !rest.isEmpty { codeLines.append(rest) }
                continue
            }
            if t.hasPrefix("$ ") {
                // Handled by parseDollarCommandBlock unless we already saw Requesting permission for:
                if !sawPermLabel { return nil }
            }
            switch mode {
            case .reason:
                if t.hasSuffix("?") {
                    mode = .other
                    promptLines.append(t)
                } else {
                    reasonLines.append(t)
                }
            case .code:
                if t.hasSuffix("?") && !raw.hasPrefix("  ") {
                    mode = .other
                    promptLines.append(t)
                } else {
                    codeLines.append(raw)
                }
            case .none, .other:
                promptLines.append(t)
            }
        }

        guard sawPermLabel || (!reasonLines.isEmpty && ruleHeader != nil) else { return nil }
        let reason = reasonLines.isEmpty ? nil : joinProse(reasonLines)
        let code = codeLines.isEmpty ? nil : dedent(codeLines)
        let promptQ = promptLines.isEmpty ? nil : joinProse(promptLines)
        let header = canonicalHeader(ruleHeader)
            ?? (promptQ?.lowercased().contains("command") == true ? "Command" : "Permission")
        let question: String
        let note: String?
        if let reason {
            if promptQ == nil || isGenericPrompt(promptQ!) {
                question = reason
                note = nil
            } else {
                question = promptQ!
                note = reason
            }
        } else {
            question = promptQ ?? (header == "Command" ? "Run this command?" : "Allow this action?")
            note = nil
        }
        return ParsedPrompt(header: header, question: question, code: code, note: note)
    }

    /// Parses Codex-style command permission blocks ("Would you like to run…", optional "Reason: …", "$ <command>").
    nonisolated private static func parseDollarCommandBlock(_ lines: [String], ruleHeader: String?) -> ParsedPrompt? {
        let paras = splitParagraphs(lines)
        guard let cmdIdx = paras.lastIndex(where: { $0.first?.trimmingCharacters(in: .whitespaces).hasPrefix("$ ") == true }) else {
            return nil
        }
        var cmdRaw = paras[cmdIdx]
        if let first = cmdRaw.first {
            let t = first.trimmingCharacters(in: .whitespaces)
            cmdRaw[0] = String(t.dropFirst(2))
        }
        let code = dedent(cmdRaw)
        guard !code.isEmpty else { return nil }

        var reason: String?
        var promptQ: String?
        for (idx, p) in paras.enumerated() where idx != cmdIdx {
            let text = joinProse(p)
            if text.lowercased().hasPrefix("reason:") {
                let r = String(text.dropFirst("reason:".count)).trimmingCharacters(in: .whitespaces)
                if !r.isEmpty { reason = r }
            } else {
                promptQ = text
            }
        }

        let header = canonicalHeader(ruleHeader) ?? "Command"
        let question: String
        let note: String?
        if let reason {
            if promptQ == nil || isGenericPrompt(promptQ!) {
                question = reason
                note = nil
            } else {
                question = promptQ!
                note = reason
            }
        } else {
            question = promptQ ?? "Run this command?"
            note = nil
        }
        return ParsedPrompt(header: header, question: question, code: code, note: note)
    }

    /// Parses Claude-style ruled/titled permission blocks ("Bash command\n\n  git push\n\nDo you want to proceed?"),
    /// including Claude Code 2.1+'s `╌` dashed command box layout.
    nonisolated private static func parseTitledBlock(_ lines: [String], ruleHeader: String?) -> ParsedPrompt? {
        if let openDash = lines.firstIndex(where: { isDashedRule($0.trimmingCharacters(in: .whitespaces)) }),
           let closeDash = lines.lastIndex(where: { isDashedRule($0.trimmingCharacters(in: .whitespaces)) }),
           closeDash > openDash {
            let above = lines[..<openDash].map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
            let inside = Array(lines[(openDash + 1)..<closeDash])
            let below = Array(lines[(closeDash + 1)...])
            let titleLine = above.first
            let header = canonicalHeader(titleLine) ?? canonicalHeader(ruleHeader) ?? "Command"
            let descLines = Array(above.dropFirst()).filter { $0.lowercased() != "run shell command" }
            let code = dedent(inside)
            let belowParas = splitParagraphs(below).map { joinProse($0) }.filter { !$0.isEmpty }
            let promptQ = belowParas.last
            let reason = descLines.isEmpty ? nil : joinProse(descLines)
            let noteLines = belowParas.count > 1 ? Array(belowParas.dropLast()) : []
            let question: String
            let note: String?
            if let reason, promptQ == nil || isGenericPrompt(promptQ!) {
                question = reason
                note = noteLines.isEmpty ? nil : noteLines.joined(separator: "\n")
            } else {
                question = promptQ ?? reason ?? "Run this command?"
                let extras = ([reason].compactMap { $0 }) + noteLines
                note = extras.isEmpty ? nil : extras.joined(separator: "\n")
            }
            if !code.isEmpty {
                return ParsedPrompt(header: header, question: question, code: code, note: note)
            }
        }

        let paras = splitParagraphs(lines)
        guard paras.count >= 2 else { return nil }
        let firstText = joinProse(paras[0])
        let lastText = joinProse(paras[paras.count - 1])
        guard !lastText.isEmpty else { return nil }

        let knownTool = [
            "bash command", "shell command", "run command", "command",
            "edit file", "update file", "write file", "create file", "read file",
            "webfetch", "websearch", "mcp",
        ].contains { firstText.lowercased() == $0 || firstText.lowercased().hasPrefix($0 + " ") }

        if knownTool {
            let header = canonicalHeader(firstText) ?? canonicalHeader(ruleHeader)
            let mid = paras.dropFirst().dropLast()
            var code: String?
            if !mid.isEmpty {
                let joined = mid.map { dedent($0) }.joined(separator: "\n\n")
                if !joined.isEmpty { code = joined }
            } else {
                // Single-line tool title with target, e.g. "Edit file foo.swift"
                for prefix in ["Edit file ", "Update file ", "Write file ", "Create file ", "Read file "] {
                    if firstText.hasPrefix(prefix) {
                        let target = String(firstText.dropFirst(prefix.count)).trimmingCharacters(in: .whitespaces)
                        if !target.isEmpty { code = target }
                    }
                }
            }
            return ParsedPrompt(header: header, question: lastText, code: code, note: nil)
        }

        if let header = canonicalHeader(ruleHeader), lastText.hasSuffix("?") {
            let mid = paras.dropLast()
            let joined = mid.map { dedent($0) }.joined(separator: "\n\n")
            return ParsedPrompt(header: header, question: lastText, code: joined.isEmpty ? nil : joined, note: nil)
        }

        return nil
    }

    nonisolated private static func questionParagraph(_ lines: [String]) -> String? {
        let paras = splitParagraphs(lines).map { joinProse($0) }.filter { !$0.isEmpty }
        guard let last = paras.last else { return nil }
        if !last.hasSuffix("?"), let q = paras.last(where: { $0.hasSuffix("?") }) {
            return q
        }
        return last
    }

}
