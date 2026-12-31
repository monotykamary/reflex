import AppKit
import SwiftUI

// ⌥⌥ opens the Ask bar — instantly: it is used all day, so it does not
// animate in. Like Dia's bar it has two modes, told apart as you type:
//
//   search  a few words ("reflex", "jev fab") find a session; ⏎ opens its
//           terminal. No Jev call: instant.
//   ask     prose or a question ("fix the flaky test in jev fabric", "why
//           is staging red?") is a request. No step between: the list below
//           is where it could go — live sessions, folders to start one in, a
// new folder, any folder you choose. A local match fills the list at once;
// Jev's ranking replaces it a moment after you stop typing, with its pick on
// top. ⏎ sends to the selected row.
//
// Nothing moves the selection but you and Jev: hovering never does, a click
// on a row that has just moved under the pointer is ignored, and once you
// pick a row Jev's later rankings leave it alone.

/// A row in the Ask bar's list.
struct Candidate: Identifiable, Equatable {
    enum Kind: Equatable { case session, folder, newFolder, chooseFolder, command, ask, resume }
    var id: String
    var kind: Kind
    var title: String
    var detail: String
    /// Jev's weight, 0…10000, once Jev has answered for this text.
    var bp: Int?
    var agent: AgentInfo?
    var path: String?
    var command: SlashCommand?
    /// An earlier session (resume rows).
    var past: PastSession?
    /// The Mac it's on, "" for this one.
    var machine: String { agent?.machine ?? past?.machine ?? Place.machine(path ?? "") }
}

/// What a leading "/word" does.
enum SlashCommand: Equatable, Hashable {
    case harness(String)
    case newFolder
    case folder
    case resume
    /// "@work": only that Mac's sessions, folders and earlier sessions.
    case machine(String)

    var token: String {
        switch self {
        case .harness(let h): return "/" + h
        case .newFolder: return "/new"
        case .folder: return "/folder"
        case .resume: return "/resume"
        case .machine(let m): return "@" + m
        }
    }

    @MainActor var help: String {
        switch self {
        case .harness(let h):
            return h == Settings.shared.harness ? "Start new sessions with \(h) (your default)" : "Start new sessions with \(h) instead of \(Settings.shared.harness)"
        case .newFolder: return "Start in a new project folder"
        case .folder: return "Choose any folder to start in"
        case .resume: return "Bring back an earlier session — Claude, pi, pi-fabric or Codex"
        case .machine(let m):
            if let p = Sandbox(rawValue: m) { return "New sessions start on a new \(p.noun) from your template, with this Mac's project" }
            return "Only \(m)'s sessions, folders and earlier sessions; new sessions start there"
        }
    }

    @MainActor static var all: [SlashCommand] {
        all(remoteProfiles: nil)
    }

    @MainActor static func all(remoteProfiles: [String]?) -> [SlashCommand] {
        let harnesses = remoteProfiles.map(Profiles.remoteChoices) ?? Profiles.choices(signedIn: ProfilesModel.shared.signedIn)
        return [.resume] + harnesses.map { .harness($0) } + [.newFolder, .folder]
    }
}

@MainActor
final class CommandModel: ObservableObject {
    enum Phase: Equatable {
        case typing
        case sending(String)
        case sent(String)
        case failed(String)
    }

    @Published var text = "" { didSet { if text != oldValue { textChanged() } } }
    /// What the list is built from: the text, about 90 ms behind while you
    /// type. The field shows every keystroke at once; the list (sessions,
    /// earlier conversations, folders, Jev) catches up when you pause, so fast
    /// typing never waits on it. ⏎ catches up first.
    @Published private(set) var listText = ""
    private var listDebounce: Task<Void, Never>?
    /// Bumped when Jev's answer lands: the one list change that animates.
    private(set) var jevStamp = 0
    @Published var phase: Phase = .typing
    @Published var focusTick = 0
    @Published var shake: CGFloat = 0
    @Published var arrivals = 0
    /// False while the bar animates away (it appears instantly: used all day).
    @Published var shown = true
    /// The bar's measured size; its window fits it.
    @Published var size: CGSize = .zero

    // Tokens set by slash commands.
    @Published var harness: String?
    /// /resume: the words filter earlier sessions, nothing else.
    @Published var resumeOnly = false
    @Published var newForced = false
    /// "@work": the request, the search and new sessions stay on that Mac.
    /// "@gcp", "@boat", "@instabox": new sessions start on a new machine there; the rest is this Mac's.
    @Published var machine: String? {
        didSet {
            loadMachineProfiles()
            if let scope { RemoteIndex.shared.refreshSessions(for: scope) }
        }
    }
    /// nil selects local commands. An empty list still offers bare remote commands.
    @Published private var remoteProfiles: [String]?
    private var profileRead: Task<Void, Never>?

    private func loadMachineProfiles() {
        profileRead?.cancel()
        guard let machine else { remoteProfiles = nil; return }
        guard Sandbox(rawValue: machine) == nil else { remoteProfiles = []; return }
        remoteProfiles = ProfilesModel.shared.places.first { $0.name == machine }?.profiles ?? []
        profileRead = Task { [weak self] in
            guard let place = await ProfilesModel.remotePlace(machine),
                  !Task.isCancelled, let self, self.machine == machine else { return }
            self.remoteProfiles = place.profiles
            if self.commandQuery != nil { self.settle() }
        }
    }
    /// Whose sessions, folders and earlier sessions the list offers: "@work"'s,
    /// or everyone's (with "@boat" too: its projects are this Mac's).
    private var scope: String? { machine.flatMap(Sandbox.init(rawValue:)) != nil ? nil : machine }
    /// Settings → Machines' default target: the token a fresh bar starts with.
    static var defaultMachine: String? {
        let m = Settings.shared.defaultMachine
        if let p = Sandbox(rawValue: m), !p.installed { return nil }
        return m.isEmpty ? nil : m
    }

    // The list.
    @Published private(set) var jev: CandidatesResponse?
    /// The text Jev's answer is for; a stale answer is not shown as a pick.
    @Published private(set) var jevText = ""
    @Published private(set) var thinking = false
    @Published private(set) var local: [FolderInfo] = []
    @Published var selection: String?
    /// The user chose a row (keys or a deliberate click): Jev stops moving it.
    @Published var userPicked = false {
        didSet { if userPicked != oldValue { heldOrder = userPicked ? rows.map(\.id) : nil } }
    }
    /// The list's order when you picked a row yourself. Jev's answer landing
    /// after that adds its weights but moves nothing under you, until you
    /// type again.
    private var heldOrder: [String]?
    /// The folder the user chose with the chooser, offered on top.
    /// Naming a new folder: ⏎ on the New folder row asks first.
    @Published var naming = false
    @Published var newName = ""
    /// When the rows last changed order (a click right after is ignored).
    private(set) var reorderedAt = Date.distantPast
    /// The list is scrolled down (the view says so): Jev's answer landing
    /// leaves it where it is, and the list points up at the pick instead.
    var listScrolled = false
    /// Jev's pick, selected while the list was scrolled down: not scrolled to.
    var quietPick: String?

    /// The session whose terminal was in front when the bar opened.
    var frontPane: String?
    /// ⌘⌫ armed on this session: a second ⌘⌫ closes it.
    @Published var armedClose: String?
    private var disarm: Task<Void, Never>?

    var close: () -> Void = {}
    /// Show the bar again (after the folder chooser was cancelled).
    var reopen: () -> Void = {}
    /// Open an agent's terminal.
    var openPane: (String) -> Void = { _ in }
    var openSetup: (Onboarding.Step) -> Void = { _ in }
    private var debounce: Task<Void, Never>?
    private var generation = 0
    /// The generation of the Jev call in flight.
    private var asking: Int?
    /// A pause came while a call was in flight: ask again when it is back.
    private var queued = false
    /// Jev's answers from the last minute, by `answerKey`.
    private var answers: [String: (at: Date, r: CandidatesResponse)] = [:]
    private var sendWhenReady = false
    /// Which bar a send belongs to: one that finishes after the bar was
    /// cleared (Esc) must not mark the next request sent, or close it.
    private var ticket = 0

    /// An agent picked from elsewhere (the rail): select it, as if by hand.
    var target: String? {
        get { selection?.hasPrefix("s:") == true ? String(selection!.dropFirst(2)) : nil }
        set {
            selection = newValue.map { "s:" + $0 }
            userPicked = newValue != nil
        }
    }

    /// Images pasted or dropped in: they go to the agent with the prompt.
    @Published var attachments: [Attachment] = []

    /// ⌘V or a drop with images: they become attachments. False when there
    /// were none (the paste is text, for the field).
    @discardableResult
    func attach(_ found: [Attachment]) -> Bool {
        guard !found.isEmpty else { return false }
        attachments += found
        focusTick += 1
        schedule()
        return true
    }

    func reset() {
        // Let go unsent (Esc, or a request left too long): ⌘Z still has it.
        if let d = draft { lost = d; Draft.write(d) }
        ticket += 1
        debounce?.cancel()
        queued = false
        listDebounce?.cancel()
        generation += 1
        text = ""
        listText = ""
        attachments = []
        phase = .typing
        harness = nil
        resumeOnly = false
        newForced = false
        machine = Self.defaultMachine
        jev = nil
        jevText = ""
        thinking = false
        selection = nil
        userPicked = false
        naming = false
        newName = ""
        sendWhenReady = false
        armedClose = nil
        focusTick += 1
        let gen = generation
        Task {
            let folders = await Client.local.folders("", machine: folderScope)
            guard generation == gen else { return }
            local = folders
        }
    }

    // MARK: Coming back

    /// Words, images or a slash command in force: something to come back to.
    var hasDraft: Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty
            || harness != nil || resumeOnly || newForced || machine != Self.defaultMachine
    }

    /// When the bar last went away with its request unsent.
    private var leftAt = Date.distantPast

    /// The bar went away, the request did not: you clicked into another app
    /// (to copy the next image), or pressed ⌥⌥.
    func left() { leftAt = Date(); saveForRestart() }

    /// The last request that went unsent: ⌘Z on an empty bar brings it back,
    /// after a restart too.
    @Published private(set) var lost: Draft? = Draft.read()

    /// What is in the bar, while it is a request still to send.
    private var draft: Draft? {
        guard hasDraft, phase == .typing || isFailed, mode == .ask || !attachments.isEmpty else { return nil }
        return Draft(text: text, images: attachments.map(\.url.path), harness: harness, machine: machine)
    }

    /// Reflex quitting (an update, a restart): what is in the bar is the one
    /// to bring back next time.
    func saveForRestart() { Draft.write(draft ?? lost) }

    @discardableResult
    func restore() -> Bool {
        guard let d = lost, text.isEmpty, attachments.isEmpty else { return false }
        lost = nil
        harness = d.harness ?? harness
        machine = d.machine ?? machine
        attachments = d.images.compactMap { Attachments.file(URL(fileURLWithPath: $0)) }
        text = d.text
        Draft.write(draft)
        focusTick += 1
        schedule()
        return true
    }

    /// The bar opens with what was left in it, or fresh. A request waits
    /// until it is sent or Esc lets it go. A lookup is only worth a minute
    /// and a half: after that, ⌥⌥ ⏎ is the session before this one again.
    func open() {
        catchUp()
        guard hasDraft, mode == .ask || Date().timeIntervalSince(leftAt) < 90 else { return reset() }
        naming = false
        armedClose = nil
        sendWhenReady = false
        focusTick += 1
        // Sessions and folders may have changed while you were away.
        schedule()
    }

    // MARK: Words

    /// The request, trimmed.
    var request: String { listText.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// The list now: no waiting for the pause (before ⏎ acts on it).
    func catchUp() {
        guard listText != text else { return }
        listDebounce?.cancel()
        heldOrder = nil
        listText = text
        schedule()
    }

    /// While typing "/p…" (no space yet), the list is commands.
    var commandQuery: String? {
        guard text.hasPrefix("/"), !text.contains(" ") else { return nil }
        return String(text.dropFirst()).lowercased()
    }

    /// While typing "@a…" (no space yet), the list is your other Macs.
    var machineQuery: String? {
        guard text.hasPrefix("@"), !text.contains(" ") else { return nil }
        return String(text.dropFirst()).lowercased()
    }

    /// Your other Macs as "@" names them: herdr-core's (`hc machine add`) and
    /// herdr's saved ones that are on, one named in both being the core's (as
    /// Machines.reachable has it).
    static var otherMacs: [(key: String, label: String)] {
        let core = CoreMachines.known.map { (key: $0.name, label: $0.name) }
        let herdr = MachinesModel.shared.rows.filter { r in r.link != .off && !core.contains { $0.key == r.key } }
            .map { (key: $0.key, label: $0.label) }
        // "@gcp", "@boat", "@instabox": a new machine there each time via the Rust CLI.
        let sandboxes = Sandbox.available.map { (key: $0.key, label: $0.key) }
        return sandboxes + core + herdr
    }

    /// The machine "@word" names: its key, or the start of its name.
    static func machineNamed(_ word: String) -> String? {
        let w = word.lowercased()
        let macs = otherMacs
        return (macs.first { $0.key == w || $0.label.lowercased() == w }
            ?? macs.first { $0.key.hasPrefix(w) || $0.label.lowercased().hasPrefix(w) }).map(\.key)
    }

    enum Mode: Equatable { case search, ask }

    /// Decided by the words alone, with no step in between: a request
    /// (prose, a question, a command) asks; anything else is a lookup, which
    /// only ever opens a session — it is never sent anywhere.
    var mode: Mode {
        if resumeOnly { return .search }
        if newForced || harness != nil || !attachments.isEmpty { return .ask }
        return CommandModel.looksLikeProse(request) ? .ask : .search
    }

    /// A request, not a lookup: a question; four or more words; a phrase
    /// with sentence punctuation; or one that starts like an instruction or
    /// question, or has a sentence's verb in it ("staging is broken").
    nonisolated static func looksLikeProse(_ t: String) -> Bool {
        let words = t.split(whereSeparator: \.isWhitespace).map { $0.lowercased().trimmingCharacters(in: .punctuationCharacters) }
        guard let first = words.first else { return false }
        if t.hasSuffix("?") { return true }
        if words.count >= 4 { return true }
        if words.count >= 2, t.contains(where: { "?!.,:;".contains($0) }) { return true }
        let verbs: Set<String> = [
            "is", "are", "was", "were", "be", "been", "has", "have", "had", "does", "do", "did", "can", "can't", "cannot",
            "won't", "doesn't", "isn't", "aren't", "didn't", "don't", "should", "would", "could", "will", "keeps", "keep",
            "fails", "failing", "failed", "broke", "broken", "breaks", "crashes", "crashing", "hangs", "works", "working",
        ]
        if words.count >= 2, words.dropFirst().contains(where: verbs.contains) { return true }
        let starts: Set<String> = [
            "fix", "add", "make", "why", "what", "how", "when", "where", "who", "which", "can", "could", "should", "would",
            "please", "run", "update", "write", "explain", "refactor", "remove", "delete", "create", "build", "test", "deploy",
            "check", "review", "implement", "rename", "move", "help", "show", "tell", "find", "investigate", "debug",
            "change", "set", "install", "upgrade", "bump", "release", "publish", "merge", "rebase", "commit", "push", "revert",
            "is", "are", "does", "do", "did", "summarize", "summarise", "document", "clean", "optimize", "port", "migrate", "try",
        ]
        return words.count >= 2 && starts.contains(first)
    }

    /// Sessions whose title, agent, folder or path contain every word —
    /// most recently switched to first, like ⌘Tab.
    var sessionMatches: [AgentInfo] {
        let q = request.lowercased().split(whereSeparator: \.isWhitespace).map(String.init)
        return Recents.shared.sorted(agents.filter { a in
            let hay = "\(a.title) \(a.kind) \(a.folder) \(a.place) \(a.name) \(a.machine)".lowercased()
            return q.allSatisfy { hay.contains($0) }
        })
    }

    /// ⌘⌫ on a session: once arms it, twice (within three seconds) closes it.
    func closeSelected() {
        guard let a = selected?.agent else { return }
        if armedClose == a.pane {
            disarm?.cancel()
            armedClose = nil
            Sessions.close(a.pane)
            return
        }
        armedClose = a.pane
        disarm?.cancel()
        disarm = Task { [weak self] in
            try? await Task.sleep(for: .seconds(3))
            guard !Task.isCancelled else { return }
            self?.armedClose = nil
        }
    }

    /// The user's own words for "make a new project folder".
    var keywordHit: Bool {
        let k = Settings.shared.newKeyword.trimmingCharacters(in: .whitespaces).lowercased()
        return !k.isEmpty && request.lowercased().contains(k)
    }

    private func textChanged() {
        // "@": herdr-core's machines as they are now (read again when older
        // than ten seconds), then the list again with them.
        if text == "@" {
            Task { [weak self] in
                _ = await CoreMachines.list()
                if self?.machineQuery != nil { self?.schedule() }
            }
        }
        // A leading "@work " (typed or pasted) becomes the machine token.
        if text.hasPrefix("@"), let space = text.firstIndex(where: \.isWhitespace) {
            let word = String(text[text.index(after: text.startIndex)..<space])
            if !word.isEmpty, let m = CommandModel.machineNamed(word) {
                let rest = String(text[space...]).trimmingCharacters(in: .whitespaces)
                machine = m
                text = rest
                focusTick += 1
                schedule()
                return
            }
        }
        // A completed "/word " becomes a token.
        if text.hasSuffix(" "), text.hasPrefix("/") {
            let raw = String(text.dropFirst().dropLast()).lowercased()
            let word = "/" + raw
            if let c = SlashCommand.all(remoteProfiles: remoteProfiles).first(where: { $0.token == word }) {
                text = ""
                apply(c)
                return
            }
            // Allow explicit /harness[profile] on remote machines (e.g. /agy[mono] on @desk-1).
            let (k, p) = Profiles.split(raw)
            if !p.isEmpty, ProfilesModel.harnesses.contains(k) {
                text = ""
                apply(.harness(raw))
                return
            }
        }
        if naming { naming = false }
        if case .failed = phase { phase = .typing }
        listDebounce?.cancel()
        // Cleared, or a slash command: at once. Typing: after a short pause.
        if text.isEmpty || text.hasPrefix("/") { catchUp(); return }
        listDebounce = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(90))
            guard !Task.isCancelled else { return }
            self?.catchUp()
        }
    }

    func apply(_ c: SlashCommand) {
        switch c {
        case .harness(let h): harness = h
        case .newFolder: newForced = true
        case .folder: chooseFolder()
        case .resume:
            resumeOnly = true
            SessionArchive.shared.refresh()
            if let scope { RemoteIndex.shared.refreshSessions(for: scope) }
        case .machine(let m): machine = m
        }
        if text.hasPrefix("/") || text.hasPrefix("@") { text = "" }
        focusTick += 1
        schedule()
    }

    /// What sits before the text: the slash commands in force and the images.
    enum Token: Hashable { case machine, harness, newFolder, resume, image(UUID) }

    /// The × on a token: take that one off.
    func remove(_ t: Token) {
        switch t {
        case .harness: harness = nil
        case .newFolder: newForced = false
        case .resume: resumeOnly = false
        case .machine: machine = nil
        case .image(let id): attachments.removeAll { $0.id == id }
        }
        schedule()
        focusTick += 1
    }

    /// Backspace on an empty field takes the last token off.
    func dropToken() -> Bool {
        if !attachments.isEmpty { attachments.removeLast() } else if resumeOnly { resumeOnly = false } else if newForced { newForced = false } else if harness != nil { harness = nil } else if machine != nil { machine = nil } else { return false }
        schedule()
        return true
    }

    // MARK: Asking Jev

    /// The index just finished: ask again, the answer may change.
    func indexReady() {
        guard hasDraft, phase == .typing else { return }
        jevText = ""
        answers = [:]
        schedule()
    }

    /// The local list now; Jev's ranking ~600 ms after the last keystroke.
    /// Each Jev call is paid for and runs to the end even when the words move
    /// on, so the bar waits for a real pause, keeps one call in flight at a
    /// time, and reuses an answer it already has.
    private func schedule() {
        debounce?.cancel()
        debounce = nil
        queued = false
        // Typing is not Jev reading: the indicator waits for a call for these words.
        thinking = false
        generation += 1
        // A ranking belongs to its harness and machine as well as its text.
        // Do not show or act on an old scope while its replacement is pending.
        jev = nil
        jevText = ""
        jevStamp += 1
        let gen = generation
        let words = request
        let scope = folderScope
        Task { [weak self] in
            let fs = await Client.local.folders(words, machine: scope)
            guard let self, self.generation == gen else { return }
            self.local = fs
            self.settle()
        }
        guard wantsJev else {
            settle()
            return
        }
        // Words Jev read a moment ago (reopened, or typed back): no call.
        if let r = remembered(words, harness) { return land(r, words) }
        debounce = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(500))
            guard !Task.isCancelled, let self, self.generation == gen else { return }
            self.debounce = nil
            self.askJev()
        }
    }

    /// The words are worth a Jev call.
    private var imageRouting: Bool { !attachments.isEmpty && Settings.shared.routeWithImages }
    private var wantsJev: Bool { commandQuery == nil && machineQuery == nil && mode == .ask && (request.count >= 3 || imageRouting) }

    /// Whose folders the list offers: "@work"'s; for a request, this Mac's
    /// (new work starts here unless you name a Mac); a search finds every Mac's.
    private var folderScope: String? { scope ?? (mode == .search ? nil : ".") }

    /// Jev's answer for the words as they are: remembered, asked now, or
    /// asked when the call in flight comes back.
    private func askJev() {
        let gen = generation, words = request, h = harness, m = scope
        if let r = remembered(words, h) { return land(r, words) }
        if let asking {
            if asking != gen { queued = true }
            thinking = true
            return
        }
        asking = gen
        thinking = true
        let key = answerKey(words, h)
        let urls = imageRouting ? attachments.map(\.url) : []
        Task { [weak self] in
            let images = urls.isEmpty ? [] : await Attachments.previews(urls)
            let current = self?.generation == gen && (images.isEmpty || Settings.shared.routeWithImages)
            let r = current ? try? await Client.local.candidates(words, harness: h, machine: m, images: images) : nil
            guard let self else { return }
            self.asking = nil
            if let r, r.ok {
                self.answers[key] = (Date(), r)
                if self.answers.count > 24, let old = self.answers.min(by: { $0.value.at < $1.value.at })?.key {
                    self.answers[old] = nil
                }
            }
            if self.generation == gen {
                self.land(r ?? CandidatesResponse(ok: false, error: "reflexd did not answer"), words)
            } else if self.queued {
                // The words moved on while Jev read these: ask for where they are now.
                self.queued = false
                self.askJev()
            } else {
                self.thinking = false
            }
        }
    }

    private func land(_ r: CandidatesResponse, _ words: String) {
        thinking = false
        jev = r
        jevStamp += 1
        jevText = words
        let before = selection
        settle()
        quietPick = listScrolled && selection != before ? selection : nil
        if sendWhenReady {
            sendWhenReady = false
            if confident { submit() } else { nudge() }
        }
    }

    private func remembered(_ words: String, _ h: String?) -> CandidatesResponse? {
        guard let a = answers[answerKey(words, h)], Date().timeIntervalSince(a.at) < 60 else { return nil }
        return a.r
    }

    /// Answers are for the words, the harness, the machine and the sessions that were live.
    private func answerKey(_ words: String, _ h: String?) -> String {
        let panes = Store.shared.state.agents.map(\.pane).sorted().joined(separator: ",")
        let images = imageRouting ? attachments.map { $0.id.uuidString }.joined(separator: ",") : ""
        return [Settings.shared.jevProvider, images, h ?? "", machine ?? "", panes, words].joined(separator: "\u{1}")
    }

    /// Jev is sure enough to act on ⏎ without a look at the list.
    var confident: Bool { jevText == request && jev?.decision?.decision == "go" && pick != nil && pick != "new" }

    /// The rows changed underneath (earlier sessions re-read): keep a valid selection.
    func resettle() { settle() }

    /// Keep the selection on Jev's pick until the user takes over.
    private func settle() {
        let ids = rows.map(\.id)
        if userPicked, let s = selection, ids.contains(s) { return }
        userPicked = false
        var next = pick ?? ids.first
        // ⌘Tab-like: with nothing typed, already in the first session's
        // terminal → the session before it. Typed words mean the match itself,
        // even the session you are in; and never an earlier conversation.
        if mode == .search, request.isEmpty, ids.count > 1, let front = frontPane, ids.first == "s:" + front, ids[1].hasPrefix("s:") {
            next = ids[1]
        }
        if next != selection {
            selection = next
            reorderedAt = Date()
        }
    }

    // MARK: Rows

    /// The live sessions the bar offers: all of them, or "@work"'s.
    private var agents: [AgentInfo] { Store.shared.state.agents.filter { (scope == nil || $0.machine == scope) && (harness == nil || Profiles.matches(harness!, kind: $0.kind, profile: $0.profile)) } }

    private func leaf(_ path: String) -> String { (path as NSString).lastPathComponent }

    private func bp(for id: String) -> Int? {
        guard jevText == request, let ranked = jev?.ranked else { return nil }
        for r in ranked {
            if let p = r.action.pane, r.action.type == "prompt", "s:" + p == id { return r.bp }
            if let c = r.action.cwd, r.action.type == "spawn", "f:" + c == id { return r.bp }
            if let x = r.action.session, r.action.type == "resume", "r:" + x == id { return r.bp }
        }
        return nil
    }

    /// The folder a new project would get, from the words after the keyword
    /// (or the request's own words).
    var suggestedName: String {
        let stop: Set<String> = ["a", "an", "the", "called", "named", "for", "to", "of", "and", "with", "in", "on", "new", "project",
                                 "please", "make", "create", "start", "build", "me", "my", "that", "this", "it", "folder", "i", "want"]
        var words = request.lowercased()
        let k = Settings.shared.newKeyword.lowercased()
        if !k.isEmpty, let r = words.range(of: k) { words = String(words[r.upperBound...]) }
        let picked = words.split { !$0.isLetter && !$0.isNumber }.map(String.init).filter { !stop.contains($0) }.prefix(3)
        return picked.isEmpty ? "new-project" : picked.joined(separator: "-")
    }

    /// Jev's pick: what ⏎ sends to unless you choose otherwise.
    var pick: String? {
        guard mode == .ask else { return nil }
        if machine == nil, newForced || (keywordHit && !request.isEmpty) { return "new" }
        guard !request.isEmpty || imageRouting, jevText == request, let r = jev else { return nil }
        // No Jev (not set up, or not answering): the local index's top folder,
        // when your words name it; otherwise you choose.
        guard r.ok else { return localNamed.map { "f:" + $0 } }
        if let a = r.decision?.action, r.decision?.decision == "go" {
            if a.type == "resume", let x = a.session { return "r:" + x }
            if let p = a.pane { return "s:" + p }
            if let c = a.cwd { return "f:" + c }
        }
        // Not sure: the best row, unless nothing is even close — then a new
        // folder. (Not while the projects are still being indexed: then
        // "nothing fits" only means "nothing indexed yet".)
        let indexed = Store.shared.state.folders > 0
        // An earlier conversation is only brought back when Jev is sure (the
        // `go` above); unsure, the guess is a live session or a folder.
        // On another Mac ("@work") there is no new folder to fall back on.
        let newOK = indexed && machine == nil
        guard let top = r.ranked?.first(where: { $0.action.type != "resume" }) else { return newOK ? "new" : nil }
        if top.bp < 2500 && newOK { return "new" }
        if let p = top.action.pane, top.action.type == "prompt" { return "s:" + p }
        if let c = top.action.cwd { return "f:" + c }
        return nil
    }

    /// The local index's best folder, if the request names it ("in reflex",
    /// "acme" for acme-web).
    private var localNamed: String? {
        guard let f = local.first else { return nil }
        let name = f.name.lowercased()
        let words = request.lowercased().split { !($0.isLetter || $0.isNumber || "-._".contains($0)) }.map(String.init)
        return words.contains { $0 == name || name.hasPrefix($0 + "-") || name.hasPrefix($0 + ".") || name.hasPrefix($0 + "_") } ? f.path : nil
    }

    /// Below the threshold, Jev's pick is a suggestion you confirm.
    var unsure: Bool { pick != nil && !confident }

    /// Built once per change of what they depend on, not on every read: the
    /// list, its highlight, the footer and Jev's pick all read the rows, and
    /// rebuilding them (sorting sessions, searching earlier conversations)
    /// several times a keystroke was what made typing feel heavy.
    var rows: [Candidate] {
        let s = Store.shared.state
        var h = Hasher()
        h.combine(text); h.combine(listText); h.combine(harness); h.combine(resumeOnly)
        h.combine(newForced); h.combine(machine); h.combine(remoteProfiles); h.combine(jevText); h.combine(jevStamp)
        h.combine(local.map(\.path)); h.combine(attachments.count); h.combine(s.folders > 0)
        h.combine(s.agents.map { $0.pane + $0.status + $0.title })
        h.combine(SessionArchive.shared.sessions.count); h.combine(SessionArchive.shared.revision); h.combine(Recents.shared.sorted(s.agents).map(\.pane))
        h.combine(heldOrder)
        let key = h.finalize()
        if let c = rowsCache, c.key == key { return c.rows }
        var built = buildRows()
        if let held = heldOrder {
            // Rows that were there keep their places; new ones follow.
            let place = Dictionary(held.enumerated().map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
            built = built.enumerated().sorted {
                (place[$0.element.id] ?? Int.max, $0.offset) < (place[$1.element.id] ?? Int.max, $1.offset)
            }.map(\.element)
        }
        rowsCache = (key, built)
        return built
    }
    private var rowsCache: (key: Int, rows: [Candidate])?

    /// Effective harness spec for spawning in `path`. On a remote machine
    /// (`@desk-1`, `desk-1:/...`, `@gcp`, `@boat`, `@instabox`), omit this Mac's default
    /// profile when no explicit `/harness[profile]` was chosen so the remote
    /// machine resolves its own `~/.reflex/profiles/defaults`.
    func effectiveHarness(for path: String? = nil) -> String {
        let remote = path.map { !Place.machine($0).isEmpty } ?? (machine != nil)
        if let explicit = harness { return explicit }
        let dflt = Settings.shared.harness
        return remote ? Profiles.split(dflt).kind : dflt
    }

    private func buildRows() -> [Candidate] {
        if let q = commandQuery {
            return SlashCommand.all(remoteProfiles: remoteProfiles).filter { q.isEmpty || $0.token.dropFirst().hasPrefix(q) }.map {
                Candidate(id: "c:" + $0.token, kind: .command, title: $0.token, detail: $0.help, command: $0)
            }
        }
        if let q = machineQuery {
            return CommandModel.otherMacs.filter { q.isEmpty || $0.key.hasPrefix(q) || $0.label.lowercased().hasPrefix(q) }.map {
                let c = SlashCommand.machine($0.key)
                return Candidate(id: "c:" + c.token, kind: .command, title: c.token, detail: c.help, command: c)
            }
        }
        if mode == .search { return searchRows }
        let kind = harness ?? Settings.shared.harness
        var out: [Candidate] = []
        // Sessions: Jev's order when it has one, else live order.
        var sessions = Recents.shared.sorted(agents).map { a in
            Candidate(id: "s:" + a.pane, kind: .session,
                      title: a.title.isEmpty ? a.label : a.title,
                      detail: a.label + " · " + StatusWord.of(a.status),
                      bp: bp(for: "s:" + a.pane), agent: a, path: a.cwd)
        }
        // Jev's weight first; equal weights keep the recent order (stable).
        sessions = sessions.enumerated().sorted { l, r in
            let a = l.element.bp ?? -1, b = r.element.bp ?? -1
            return a != b ? a > b : l.offset < r.offset
        }.map(\.element)
        out += sessions
        // Folders: Jev's, then the local index's — once each.
        var seen = Set<String>()
        var folders: [Candidate] = []
        for r in (jevText == request ? jev?.ranked ?? [] : []) where r.action.type == "spawn" {
            guard let c = r.action.cwd, seen.insert(c).inserted else { continue }
            let rowKind = effectiveHarness(for: c)
            folders.append(Candidate(id: "f:" + c, kind: .folder, title: leaf(c), detail: "new \(rowKind) · \(Place.short(c))", bp: r.bp, path: c))
        }
        for f in local where seen.insert(f.path).inserted {
            let rowKind = effectiveHarness(for: f.path)
            folders.append(Candidate(id: "f:" + f.path, kind: .folder, title: f.name,
                                     detail: "new \(rowKind) · \(Place.short(f.path))" + (f.desc.isEmpty ? "" : " · \(f.desc)"), path: f.path))
        }
        // Folders before earlier sessions: new work is the common case,
        // and the folders must not fall below the fold.
        out += folders.prefix(8)
        // Earlier sessions Jev weighed for this request.
        for r in (jevText == request ? jev?.ranked ?? [] : []) where r.action.type == "resume" {
            guard let x = r.action.session else { continue }
            let past = SessionArchive.shared.sessions.first { $0.id == x }
                ?? PastSession(agent: r.action.kind ?? "claude", id: x, cwd: r.action.cwd ?? "", title: r.label,
                               last: "", modified: Date(), state: .past)
            out.append(resumeRow(past, bp: r.bp))
        }
        if !request.isEmpty, machine == nil {
            out.append(Candidate(id: "new", kind: .newFolder, title: "New folder “\(suggestedName)”",
                                 detail: "new \(kind) · \((Settings.shared.newFolderParent as NSString).appendingPathComponent(suggestedName).abbreviatingHome)"))
        }
        if machine == nil {
            out.append(Candidate(id: "choose", kind: .chooseFolder, title: "Choose folder…", detail: "start in any folder; added to your projects if it's new"))
        }
        // Jev's pick first.
        if let p = pick, let i = out.firstIndex(where: { $0.id == p }) {
            out.insert(out.remove(at: i), at: 0)
        }
        return out
    }

    /// Search: the live sessions matching every word (most recent first),
    /// then earlier sessions that could be resumed, then your folders that
    /// match, to start a fresh session in. /resume: only earlier sessions
    /// until you type; then a live session that matches comes first too (it
    /// is open already, so ⏎ shows it rather than resuming a second copy).
    private var searchRows: [Candidate] {
        let resumeLimit = resumeOnly ? 30 : (request.isEmpty ? (scope != nil ? 10 : 4) : (scope != nil ? 12 : 6))
        let pasts = SessionArchive.shared.matching(request, on: scope, harness: harness, limit: resumeLimit).map { resumeRow($0, bp: nil) }
        if resumeOnly && request.isEmpty { return pasts }
        let live = sessionMatches.map { a in
            Candidate(id: "s:" + a.pane, kind: .session,
                      title: a.title.isEmpty ? a.label : a.title,
                      detail: a.label + " · " + StatusWord.of(a.status), agent: a, path: a.cwd)
        }
        let folders: [Candidate] = resumeOnly ? [] : folderMatches.prefix(5).map { f in
            let rowKind = effectiveHarness(for: f.path)
            return Candidate(id: "f:" + f.path, kind: .folder, title: f.name,
                             detail: "new \(rowKind) · \(Place.short(f.path))" + (f.desc.isEmpty ? "" : " · \(f.desc)"), path: f.path)
        }
        return live + pasts + folders
    }

    /// Indexed folders whose name, place or description has every word. The
    /// index pads its answer with recent folders; a lookup shows only matches.
    private var folderMatches: [FolderInfo] {
        let punctuation = CharacterSet(charactersIn: #".,:;!?()[]{}<>"'`“”‘’"#)
        let q = request.lowercased().split(whereSeparator: \.isWhitespace).map { raw in
            let word = String(raw).trimmingCharacters(in: punctuation)
            return word.isEmpty || raw.first == "." ? String(raw) : word
        }
        guard !q.isEmpty else { return [] }
        return local.filter { f in
            let hay = "\(f.name) \(f.short) \(f.desc)".lowercased()
            return q.allSatisfy { hay.contains($0) }
        }
    }

    private func resumeRow(_ p: PastSession, bp: Int?) -> Candidate {
        let state: String
        switch p.state {
        case .running: state = " · running in the background"
        case .background: state = " · background, stopped"
        case .elsewhere: state = " · open elsewhere — forks"
        case .past: state = ""
        }
        let away = !p.machine.isEmpty && BoatLifetime.shared.isDown(p.machine) ? " · \(p.machine) is down — resuming starts it first" : ""
        return Candidate(id: "r:" + p.id, kind: .resume, title: p.title,
                         detail: "\(p.spec) · \(p.folder) · \(p.ago)" + state + away, bp: bp, path: p.cwd, past: p)
    }

    var selected: Candidate? { rows.first { $0.id == selection } ?? rows.first }

    // MARK: Moving

    /// Whether the selection has a row to go to in that direction.
    func canMove(_ delta: Int) -> Bool {
        let r = rows
        return r.indices.contains((r.firstIndex { $0.id == selection } ?? 0) + delta)
    }

    func move(_ delta: Int) {
        let r = rows
        guard !r.isEmpty else { return }
        let i = r.firstIndex { $0.id == selection } ?? 0
        selection = r[max(0, min(r.count - 1, i + delta))].id
        userPicked = true
        armedClose = nil
        naming = false
    }

    /// A deliberate click: ignored if the rows just moved under the pointer.
    func click(_ c: Candidate, count: Int) {
        guard Date().timeIntervalSince(reorderedAt) > 0.35 else { return }
        selection = c.id
        userPicked = true
        armedClose = nil
        if count >= 2 { submit() }
    }

    // MARK: Sending

    /// ⏎: send to the selected row. Before Jev has answered, wait for it —
    /// then go if it is sure, else show its pick to confirm.
    func submit() {
        catchUp()
        guard phase == .typing || isFailed else { return }
        if selected?.kind == .command, let c = selected?.command { apply(c); return }
        if selected?.kind == .chooseFolder { chooseFolder(); return }
        // A lookup — or a slash command (/claude) with nothing typed yet, which
        // asks but has nothing to send: ⏎ opens the row. A folder: a fresh
        // session there, nothing sent, its terminal open.
        if mode == .search || (request.isEmpty && attachments.isEmpty) {
            if selected?.kind == .resume, let c = selected { send(to: c, open: true); return }
            if selected?.kind == .folder, let p = selected?.path {
                return spawn(in: p, kind: effectiveHarness(for: p), text: "", open: true)
            }
            if let a = selected?.agent { openPane(a.pane); close() }
            return
        }
        guard !request.isEmpty || !attachments.isEmpty else { return }
        if !userPicked && (thinking || wantsJev && (jev == nil || jevText != request)) {
            // ⏎ is the pause: no waiting out the rest of it.
            sendWhenReady = true
            if debounce != nil { debounce?.cancel(); debounce = nil; askJev() }
            return
        }
        guard let c = selected else { return }
        send(to: c)
    }

    private var isFailed: Bool { if case .failed = phase { return true } else { return false } }

    private func nudge() {
        withAnimation(.linear(duration: 0.36)) { shake += 1 }
    }

    /// ⌘⏎ on an earlier session in search: a fork, not the session itself.
    func forkSelected() {
        guard let c = selected, c.kind == .resume, let p = c.past else { submit(); return }
        resume(p, mode: "fork", text: "", open: true)
    }

    private func resume(_ p: PastSession, mode: String?, text: String, open: Bool) {
        let how = (mode ?? p.mode) == "fork" ? "Forking" : ((mode ?? p.mode) == "attach" ? "Attaching" : "Resuming")
        let waking = !p.machine.isEmpty && BoatLifetime.shared.needsWake(p.machine)
        let title = p.title.isEmpty ? p.folder : String(p.title.prefix(60))
        let startId = Store.shared.beginStarting(
            kind: p.agent,
            profile: p.profile,
            cwd: p.cwd,
            title: title,
            stage: waking ? "resuming \(p.machine)…" : "\(how.lowercased())…"
        )
        let t = ticket, started = Date()
        if waking {
            done("Resuming \(p.machine) · \(p.spec) in \(p.folder)", ticket: t, delay: 1.1)
        } else {
            phase = .sending("\(how) \(p.spec) · \(p.title.prefix(40))")
        }
        Task {
            do {
                try await Sessions.resume(p, mode: mode, text: text, open: open, startingId: startId)
                Diag.slow("resume", since: started)
                if !waking { done("\(how) \(p.spec) in \(p.folder)", ticket: t) }
            } catch {
                Store.shared.endStarting(startId)
                if !waking && t == ticket {
                    fail("reflexd did not answer — \(error.localizedDescription)", ticket: t)
                } else {
                    await Client.local.note(pane: "", agent: "reflex", title: "failed: \(how.lowercased()) \(p.spec) in \(p.folder)", body: error.localizedDescription)
                }
            }
        }
    }

    /// Where this request went, for follow-ups; and when it was not where
    /// Jev would have sent it, the correction, for similar requests later.
    private func remember(_ words: String, sentTo c: Candidate, kind: String) {
        let target = describe(c, kind: kind)
        Memory.shared.sent(words, to: target)
        guard let p = pick, p != c.id, jevText == words else { return }
        let jev = p == "new" ? "a new project folder" : rows.first { $0.id == p }.map { describe($0, kind: kind) }
        if let jev { Memory.shared.corrected(words, jev: jev, chose: target) }
    }

    private func describe(_ c: Candidate, kind: String) -> String {
        switch c.kind {
        case .session:
            guard let a = c.agent else { return c.title }
            return "the \(a.kind) session in \(Memory.short(a.cwd))" + (a.title.isEmpty ? "" : " (\"\(a.title)\")")
        case .folder:
            return "a new \(kind) session in \(Memory.short(Place.path(c.path ?? c.title)))" + (c.machine.isEmpty ? "" : " on \(c.machine)")
        case .newFolder:
            return "a new project folder"
        case .resume:
            guard let p = c.past else { return c.title }
            return "the earlier \(p.spec) conversation \"\(p.title)\" in \(Memory.short(Place.path(p.cwd)))" + (p.machine.isEmpty ? "" : " on \(p.machine)")
        default:
            return c.title
        }
    }

    /// ⌘⏎ in ask mode: send, then open that agent's terminal to watch.
    func sendAndOpen() {
        catchUp()
        guard mode == .ask, let c = selected else { return }
        send(to: c, open: true)
    }

    func send(to c: Candidate, open: Bool = false, prompt: String? = nil) {
        // Exactly what is in the field, even if the list is a beat behind.
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        // An agent on another Mac reads its images there: copied first, then sent.
        if prompt == nil, !attachments.isEmpty, !c.machine.isEmpty, [.session, .folder, .resume].contains(c.kind) {
            let m = c.machine, images = attachments, t = ticket
            let waking = BoatLifetime.shared.needsWake(m)
            phase = .sending(waking ? "Resuming \(m)…" : "Copying \(images.count == 1 ? "the image" : "\(images.count) images") to \(m)")
            Task {
                do {
                    if Sandbox.of(m) != nil {
                        try await BoatLifetime.shared.wake(m)
                        if t == ticket { phase = .sending("Copying \(images.count == 1 ? "the image" : "\(images.count) images") to \(m)") }
                    }
                    let paths = try await Attachments.copy(images.map(\.url), to: m)
                    guard t == ticket else { return }
                    send(to: c, open: open, prompt: Attachments.prompt(words, paths: paths))
                } catch { fail((error as? Attachments.NotCopied)?.why ?? error.localizedDescription, ticket: t) }
            }
            return
        }
        let full = prompt ?? Attachments.prompt(words, attachments)
        let kind = effectiveHarness(for: c.path)
        if mode == .ask, ![.command, .chooseFolder, .ask].contains(c.kind), c.kind != .newFolder || naming {
            remember(words, sentTo: c, kind: kind)
        }
        switch c.kind {
        case .session:
            guard let a = c.agent else { return }
            let label = a.label
            let waking = a.remote && BoatLifetime.shared.needsWake(a.machine)
            phase = .sending(waking ? "Resuming \(a.machine)…" : label)
            let t = ticket, started = Date()
            Task {
                do {
                    if a.remote, Sandbox.of(a.machine) != nil, BoatLifetime.shared.needsWake(a.machine) {
                        try await BoatLifetime.shared.wake(a.machine)
                        if t == ticket { phase = .sending(label) }
                    }
                    Recents.shared.touch(a.pane)
                    let p = try await Client.local.send(pane: a.pane, text: full, label: label)
                    Diag.slow("send", since: started)
                    await watch(p.id, label: label, ticket: t)
                    if open { openPane(a.pane) }
                } catch { fail("reflexd did not answer — \(error.localizedDescription)", ticket: t) }
            }
        case .folder:
            guard let path = c.path else { return }
            spawn(in: path, kind: kind, text: full, open: open)
        case .newFolder:
            // Rare by design: name it first, then ⏎ again to create.
            if !naming {
                newName = suggestedName
                naming = true
                return
            }
            let name = newName.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "/", with: "-")
            guard !name.isEmpty else { return }
            let path = (Settings.shared.newFolderParent as NSString).appendingPathComponent(name)
            naming = false
            spawn(in: path, kind: kind, text: full, isNew: true, open: open)
        case .chooseFolder:
            chooseFolder()
        case .command:
            if let cmd = c.command { apply(cmd) }
        case .ask:
            break
        case .resume:
            guard let p = c.past else { return }
            // From search: just bring it back. From a request: bring it back and send it.
            resume(p, mode: nil, text: mode == .ask ? full : "", open: open)
        }
    }

    private func spawn(in path: String, kind: String, text: String, isNew: Bool = false, open: Bool = false) {
        if let p = machine.flatMap(Sandbox.init(rawValue:)), Place.machine(path).isEmpty, !isNew { return spawnOnBoat(in: path, kind: kind, text: text, open: open, on: p) }
        let m = Place.machine(path)
        let folder = (Place.path(path) as NSString).lastPathComponent
        let label = "\(kind) in \(folder)" + (m.isEmpty ? "" : " on \(m)")
        let (harnessKind, harnessProfile) = Profiles.split(kind)
        let sandbox = !m.isEmpty && Sandbox.of(m) != nil
        let waking = sandbox && BoatLifetime.shared.needsWake(m)
        let startId = Store.shared.beginStarting(
            kind: harnessKind,
            profile: harnessProfile.isEmpty ? nil : harnessProfile,
            cwd: path,
            title: folder,
            stage: waking ? "resuming \(m)…" : "starting…"
        )
        let t = ticket, started = Date()
        if waking {
            done("Resuming \(m) · starting \(label)", ticket: t, delay: 1.1)
        } else {
            phase = .sending((isNew ? "new folder · " : "") + label)
        }
        Task {
            do {
                if sandbox {
                    if !waking && BoatLifetime.shared.needsWake(m) {
                        Store.shared.updateStarting(startId, stage: "resuming \(m)…")
                        if t == ticket { phase = .sending("Resuming \(m) · \(label)") }
                    }
                    try await BoatLifetime.shared.wake(m)
                    Store.shared.updateStarting(startId, stage: "starting…", refreshExistingPanes: true)
                    if !waking && t == ticket { phase = .sending((isNew ? "new folder · " : "") + label) }
                }
                let p = try await Client.local.spawn(cwd: path, kind: kind, text: text)
                Store.shared.updateStarting(startId, dispatchId: p.id)
                Diag.slow("spawn", since: started)
                Sessions.watchStart(p.id, cwd: path, open: open, startingId: startId)
                if isNew {
                    // The new folder is inside a root: the next index finds it.
                    DispatchQueue.main.asyncAfter(deadline: .now() + 4) { Task { await Client.local.reindex() } }
                }
                // Starting an agent takes a few seconds; a failure lands in the inbox.
                if !waking { done("Starting " + label, ticket: t) }
            } catch {
                Store.shared.endStarting(startId)
                if !waking && t == ticket {
                    fail("reflexd did not answer — \(error.localizedDescription)", ticket: t)
                } else {
                    await Client.local.note(pane: "", agent: "reflex", title: "failed: new \(label)", body: error.localizedDescription)
                }
            }
        }
    }

    /// "@gcp", "@boat", "@instabox": a new machine from your template there, this
    /// project and your logins copied there, then the agent. Half a minute or
    /// so; the bar says how far it got, and can be closed meanwhile.
    private func spawnOnBoat(in path: String, kind: String, text: String, open: Bool, on p: Sandbox) {
        let folder = leaf(path), t = ticket
        let (harnessKind, harnessProfile) = Profiles.split(kind)
        let startId = Store.shared.beginStarting(
            kind: harnessKind,
            profile: harnessProfile.isEmpty ? nil : harnessProfile,
            cwd: path,
            title: folder,
            stage: "starting \(p == .instabox ? "an" : "a") \(p.noun)…"
        )
        phase = .sending("Starting \(p == .instabox ? "an" : "a") \(p.noun) for \(kind) in \(folder)")
        Task {
            do {
                await p.template.refresh(fresh: 0)
                guard p.template.exists else {
                    Store.shared.endStarting(startId)
                    return fail("No \(p.rawValue) template yet: move a session to \(p.rawValue) once (the box button in its window) and its agent builds one.", ticket: t)
                }
                let m = try await Boat.newMachine(template: true, on: p)
                Store.shared.updateStarting(startId, stage: "copying \(folder) to \(m)…", cwd: Place.on(m, path))
                if t == ticket { phase = .sending("Copying \(folder) to \(m)") }
                _ = try await Boat.sync(m, path)
                try await Boat.creds(m)
                let cwd = try await Boat.reflex(["where", m, path])
                _ = await CoreMachines.list(fresh: 0)
                let remotePath = Place.on(m, cwd)
                Store.shared.updateStarting(startId, stage: "starting…", cwd: remotePath, refreshExistingPanes: true)
                let spawned = try await Client.local.spawn(cwd: remotePath, kind: kind, text: text)
                Store.shared.updateStarting(startId, dispatchId: spawned.id)
                Sessions.watchStart(spawned.id, cwd: remotePath, open: open, startingId: startId)
                done("Starting \(kind) in \(folder) on \(m)", ticket: t)
            } catch {
                Store.shared.endStarting(startId)
                if t == ticket {
                    fail("Not started on \(p.rawValue): \(error.localizedDescription)", ticket: t)
                } else {
                    await Client.local.note(pane: "", agent: "reflex", title: "failed: new \(kind) in \(folder) on \(p.rawValue)", body: error.localizedDescription)
                }
            }
        }
    }

    /// A prompt runs at once: show its receipt, or its failure.
    private func watch(_ id: Int, label: String, ticket: Int) async {
        for _ in 0..<20 {
            await Store.shared.refresh()
            if let r = Store.shared.state.receipts.first(where: { $0.id == id }) {
                return r.ok ? done(label, ticket: ticket) : fail(r.detail, ticket: ticket)
            }
            try? await Task.sleep(for: .milliseconds(150))
        }
        done(label, ticket: ticket)
    }

    private func done(_ label: String, ticket: Int? = nil, delay: TimeInterval = 0.7) {
        guard ticket ?? self.ticket == self.ticket else { return }
        phase = .sent(label)
        // Sent: no longer one to bring back after a restart.
        Draft.write(lost)
        arrivals += 1
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            if case .sent = self?.phase { self?.close() }
        }
    }

    private func fail(_ message: String, ticket: Int? = nil) {
        guard ticket ?? self.ticket == self.ticket else { return }
        phase = .failed(message)
        nudge()
    }

    /// Any folder: a chooser, and the session starts there — with your request
    /// when you typed one, otherwise empty, its terminal open for you. One
    /// outside the project roots joins the projects.
    ///
    /// The chooser takes focus and the bar goes away behind it: so the request
    /// (words, images, agent, Jev's pick) is taken first, and used after.
    /// Cancelling brings the bar back as it was.
    func chooseFolder() {
        if text.hasPrefix("/") { text = "" }
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let images = attachments
        let chosenHarness = harness
        let kind = harness ?? Settings.shared.harness
        let asking = !words.isEmpty || !images.isEmpty
        let jevPick = pick.flatMap { p in jevText == words ? (p == "new" ? "a new project folder" : rows.first { $0.id == p }.map { describe($0, kind: kind) }) : nil }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.prompt = "Start Here"
        panel.message = asking ? "Choose the folder to start this request in." : "Choose a folder to start a new \(kind) session in."
        panel.directoryURL = URL(fileURLWithPath: Settings.shared.newFolderParent)
        AppDelegate.activateSelf()
        guard panel.runModal() == .OK, let url = panel.url else {
            reopen()
            text = words
            attachments = images
            harness = chosenHarness
            focusTick += 1
            return
        }
        let path = url.path
        Settings.shared.addFolder(path)
        if !words.isEmpty {
            let target = "a new \(kind) session in \(Memory.short(path))"
            Memory.shared.sent(words, to: target)
            if let jevPick, jevPick != target { Memory.shared.corrected(words, jev: jevPick, chose: target) }
        }
        spawn(in: path, kind: kind, text: Attachments.prompt(words, images), open: !asking)
    }

    /// Esc: leave naming, then clear a failure, then close.
    func escape() {
        if naming { naming = false; focusTick += 1; return }
        if case .failed = phase { phase = .typing; focusTick += 1; return }
        close()
    }
}

/// A request's words, images (their files) and harness, as kept for ⌘Z.
struct Draft: Codable, Equatable {
    var text: String
    var images: [String]
    var harness: String?
    var machine: String?

    /// "fix the login page…" + 2 images
    var summary: String {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "\n", with: " ")
        let short = words.count > 36 ? words.prefix(36) + "…" : words
        let pics = images.isEmpty ? "" : "\(images.count) image\(images.count == 1 ? "" : "s")"
        if short.isEmpty { return pics }
        return pics.isEmpty ? "“\(short)”" : "“\(short)” + \(pics)"
    }

    private static var file: URL { Settings.supportDir.appendingPathComponent("draft.json") }

    static func read() -> Draft? {
        (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(Draft.self, from: $0) }
    }

    static func write(_ d: Draft?) {
        guard let d, let data = try? JSONEncoder().encode(d) else { try? FileManager.default.removeItem(at: file); return }
        try? data.write(to: file, options: .atomic)
    }
}

enum StatusWord {
    static func of(_ status: String) -> String {
        switch status {
        case "working": return "working"
        case "blocked": return "needs you"
        case "done": return "done"
        default: return "idle"
        }
    }
}

// MARK: - View

struct CommandBar: View {
    @ObservedObject private var routingSettings = Settings.shared
    @ObservedObject var model: CommandModel
    @ObservedObject var store = Store.shared
    @ObservedObject var archive = SessionArchive.shared
    @ObservedObject var daemon = Daemon.shared
    @FocusState private var focused: Bool
    @FocusState private var nameFocused: Bool
    @Environment(\.accessibilityReduceMotion) private var reduce
    @State private var rowsHeight: CGFloat = 0
    /// The rows on screen: Jev's pick above them gets a pill.
    @State private var visibleRows: Set<String> = []
    @State private var scrolledDown = false
    /// Where the caret was when an arrow last moved the list.
    @State private var listCaret: Caret?

    var body: some View {
        VStack(spacing: 10) {
            field
                .raySurface(RoundedRectangle(cornerRadius: 24, style: .continuous))
                .modifier(Shake(animatableData: model.shake))
            list
                // The footer's tint must not square off the rounded corners.
                .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                .raySurface(RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
        .frame(width: 680)
        .padding(20)
        .fixedSize(horizontal: false, vertical: true)
        .onGeometryChange(for: CGSize.self) { $0.size } action: { model.size = $0 }
        .frame(maxHeight: .infinity, alignment: .top)
        // Leaves with a short fade, settle and blur; arrives with none.
        .opacity(model.shown ? 1 : 0)
        .scaleEffect(model.shown || reduce ? 1 : 0.98, anchor: .top)
        .offset(y: model.shown || reduce ? 0 : -6)
        .blur(radius: model.shown || reduce ? 0 : 3)
        .animation(model.shown ? nil : Motion.exit, value: model.shown)
        // The list follows typing instantly (as Raycast's does); only Jev's
        // answer reorders it with motion. Animating every keystroke's change
        // — rows blurring in and out on each one — was the lag.
        // Scrolled down, it lands without motion: the scroll view keeps your
        // rows where they were at once, and animated rows would first jump
        // with it and then slide back.
        .animation(model.listScrolled ? nil : Motion.pick(Motion.swap, reduce: reduce), value: model.jevStamp)
        .animation(Motion.pick(Motion.swap, reduce: reduce), value: model.phase)
        .onChange(of: routingSettings.decisionImages) { _, _ in model.indexReady() }
        .onChange(of: routingSettings.jevProvider) { _, _ in model.indexReady() }
        .onChange(of: model.focusTick) { _, _ in focused = true; listCaret = nil }
        .onChange(of: store.state.folders > 0) { _, ready in if ready { model.indexReady() } }
        .onChange(of: archive.sessions.map(\.id)) { _, _ in model.resettle() }
        .onChange(of: model.naming) { _, n in if n { nameFocused = true } else { focused = true } }
        .onAppear { focused = true }
        .sensoryFeedback(.alignment, trigger: model.selection)
        .sensoryFeedback(.levelChange, trigger: model.arrivals)
    }

    // MARK: Field

    private var field: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Image(systemName: model.mode == .search && model.commandQuery == nil ? "magnifyingglass" : "sparkle")
                    .font(.system(size: 16, weight: .medium))
                    .foregroundStyle(.secondary)
                    .contentTransition(.symbolEffect(.replace))
                    .symbolEffect(.pulse, isActive: model.thinking && !reduce)
                    .frame(width: 20)
                    .help(model.mode == .search ? "Searching your sessions" : "A request — \(providerLabel) routes it")
                tokens
                TextField("", text: $model.text, axis: .vertical)
                    .textFieldStyle(.plain)
                    .font(Type.field)
                    .lineLimit(1...6)
                    .focused($focused)
                    .onSubmit { model.submit() }
                    .onKeyPress(phases: .down) { press in key(press) }
                    .background(alignment: .topLeading) {
                        if model.text.isEmpty {
                            Text(placeholder)
                                .font(Type.field)
                                .foregroundStyle(.tertiary)
                                .lineLimit(1)
                                .id(placeholder)
                                // Gone the instant you type; a new placeholder still blurs in.
                                .transition(.asymmetric(insertion: .blurSwap, removal: .identity))
                                .allowsHitTesting(false)
                        }
                    }
                    .disabled(isSending)
                trailing
            }
            .frame(minHeight: CommandBar.lineHeight)
            .padding(.horizontal, 18)
            .padding(.vertical, 16)
        }
        .onDrop(of: [.fileURL, .image], isTargeted: nil) { _ in
            model.attach(Attachments.read(NSPasteboard(name: .drag)))
        }
        // Over the field's bottom edge, taking no room: nothing shifts when Jev starts reading.
        .overlay(alignment: .bottom) {
            if model.thinking {
                ThinkingLine().frame(height: 2).padding(.horizontal, 24).transition(.opacity)
            }
        }
    }

    /// The field's one-line height (Type.field), which tokens fit inside.
    static let lineHeight: CGFloat = 28

    private var isSending: Bool { if case .sending = model.phase { return true } else { return false } }

    private var placeholder: String {
        if model.newForced { return "What's the new project for?" }
        if model.resumeOnly { return "Find an earlier session…" }
        if !model.attachments.isEmpty { return "Say what to do with \(model.attachments.count == 1 ? "it" : "them")…" }
        if let h = model.harness { return "Ask a new \(h) session, or your agents…" }
        if let m = model.machine { return "Search or ask on \(m)…" }
        return "Search sessions, or ask your agents…"
    }

    private var tokens: some View {
        HStack(spacing: 6) {
            if let m = model.machine { token("@" + m, Tone.remote, .machine) }
            if let h = model.harness { token("/" + h, Tone.route, .harness, harness: h) }
            if model.newForced { token("/new", Tone.done, .newFolder) }
            if model.resumeOnly { token("/resume", Tone.working, .resume) }
            ForEach(model.attachments) { a in
                Removable(remove: { model.remove(.image(a.id)) }) {
                    Image(nsImage: a.thumb)
                        .resizable()
                        .aspectRatio(contentMode: .fill)
                        .frame(width: CommandBar.lineHeight + 6, height: CommandBar.lineHeight - 4)
                        .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(Color.primary.opacity(0.15)))
                }
                .help(a.url.lastPathComponent + (routingSettings.routeWithImages
                    ? " — previews may go to the decision model while you type. The agent receives the original."
                    : " — goes to the selected agent. Routing uses text only."))
                .transition(.surface(reduce: reduce))
            }
        }
        .animation(Motion.enter, value: model.attachments)
    }

    private func token(_ label: String, _ tint: Color, _ t: CommandModel.Token, harness: String? = nil) -> some View {
        Removable(remove: { model.remove(t) }) {
            HStack(spacing: 5) {
                if let harness {
                    HarnessLogo(harness: harness, size: 12, tile: false)
                }
                Text(label)
                    .font(.system(size: 13, weight: .semibold, design: .rounded))
            }
            .padding(.horizontal, 9)
            .frame(height: CommandBar.lineHeight - 4)
            .background(tint.opacity(0.18), in: Capsule())
            .overlay(Capsule().strokeBorder(tint.opacity(0.4), lineWidth: 1))
        }
        .help("\(label) — × or ⌫ removes it")
        .transition(.surface(reduce: reduce))
    }

    @ViewBuilder private var trailing: some View {
        switch model.phase {
        case .sending:
            ProgressView().controlSize(.small).transition(.blurSwap)
        case .sent:
            Image(systemName: "checkmark.circle.fill")
                .foregroundStyle(Tone.done)
                .font(.system(size: 17))
                .transition(.symbolEffect(.drawOn))
        default:
            EmptyView()
        }
    }

    private func key(_ press: KeyPress) -> KeyPress.Result {
        switch press.key {
        case .downArrow: return arrow(1, press)
        case .upArrow: return arrow(-1, press)
        case .tab: model.move(press.modifiers.contains(.shift) ? -1 : 1); return .handled
        case .return where press.modifiers.contains(.command):
            // Send, then open the terminal (in search, ⏎ already opens it).
            if model.mode == .search { model.forkSelected() } else { model.sendAndOpen() }
            return .handled
        case .return where press.modifiers.contains(.option):
            // A new line in a long request.
            return .ignored
        case .return where press.modifiers.contains(.shift):
            // ⇧⏎ too, as in Claude Code; the field itself would take it as ⏎.
            guard let editor = NSApp.keyWindow?.firstResponder as? NSTextView else { return .handled }
            editor.insertNewlineIgnoringFieldEditor(nil)
            return .handled
        case .return:
            // A multi-line field takes Return as a new line and never submits;
            // ⏎ is the bar's main key, so it is handled here.
            model.submit()
            return .handled
        case _ where press.isBackspace && press.modifiers.contains(.command) && model.selected?.kind == .session:
            model.closeSelected()
            return .handled
        default: break
        }
        if press.modifiers.contains(.control), press.characters == "n" { model.move(1); return .handled }
        if press.modifiers.contains(.control), press.characters == "p" { model.move(-1); return .handled }
        // ⌘1–9: that row, deliberately.
        if press.modifiers.contains(.command), let n = Int(press.characters), (1...9).contains(n) {
            let r = model.rows
            if r.indices.contains(n - 1) {
                model.selection = r[n - 1].id
                model.userPicked = true
                model.submit()
            }
            return .handled
        }
        return .ignored
    }

    private struct Caret: Equatable { var text: String; var range: NSRange }

    /// ↑↓ choose a row, except inside a request of several lines: there they
    /// move the caret until it is on the first or last line, as in a chat box.
    /// Once an arrow has moved the list it keeps the list (so ↓ ↓ ↑ comes back
    /// one row) until you type, click, or run out of rows that way. Tab and
    /// ⌃N / ⌃P always choose.
    private func arrow(_ delta: Int, _ press: KeyPress) -> KeyPress.Result {
        // ⇧ selects and ⌥ / ⌘ jump: the field's own.
        if !press.modifiers.isDisjoint(with: [.shift, .option, .command]) { return .ignored }
        guard let editor = NSApp.keyWindow?.firstResponder as? NSTextView else { model.move(delta); return .handled }
        // An input method is choosing among its own candidates.
        if editor.hasMarkedText() { return .ignored }
        let here = Caret(text: model.text, range: editor.selectedRange())
        if !editor.onEdgeLine(delta), !(listCaret == here && model.canMove(delta)) {
            listCaret = nil
            return .ignored
        }
        // A list already at its end leaves the arrows where they were.
        if model.canMove(delta) { listCaret = here }
        model.move(delta)
        return .handled
    }

    // MARK: List

    private var list: some View {
        VStack(alignment: .leading, spacing: 0) {
            switch model.phase {
            case .sent(let label):
                status("checkmark.circle.fill", Tone.done, "Sent", label)
            case .sending(let label):
                status("arrow.turn.down.right", Tone.working, "Sending", label)
            default:
                if !model.rows.isEmpty { rowsView }
            }
            footer
        }
    }

    private func status(_ symbol: String, _ tint: Color, _ title: String, _ label: String) -> some View {
        HStack(spacing: 10) {
            Image(systemName: symbol).foregroundStyle(tint)
            Text(title).font(Type.title)
            Text(label.bare).font(Type.body).foregroundStyle(.secondary).lineLimit(1)
            Spacer()
        }
        .padding(.horizontal, 16).padding(.vertical, 14)
        .transition(.blurSwap)
    }

    private var rowsView: some View {
        let rows = model.rows
        return ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 1) {
                    ForEach(Array(rows.enumerated()), id: \.element.id) { i, c in
                        if let header = header(before: i, rows: rows) {
                            Text(header)
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 12).padding(.top, i == 0 ? 6 : 10).padding(.bottom, 3)
                        }
                        CandidateRow(candidate: c, index: i, selected: c.id == model.selection,
                                     isPick: c.id == model.pick && c.kind != .command, unsure: model.unsure,
                                     naming: model.naming && c.kind == .newFolder,
                                     name: $model.newName, nameFocused: $nameFocused,
                                     confirmName: { model.send(to: c) },
                                     click: { model.click(c, count: $0) })
                            .equatable()
                            .id(c.id)
                    }
                }
                .scrollTargetLayout()
                .padding(6)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { rowsHeight = $0 }
            }
            .scrollIndicators(.never)
            .onScrollGeometryChange(for: Bool.self, of: { $0.contentOffset.y > 8 }) { _, down in
                model.listScrolled = down
                scrolledDown = down
            }
            .onScrollTargetVisibilityChange(idType: String.self, threshold: 0.6) { visibleRows = Set($0) }
            .frame(height: min(max(rowsHeight, 44), 340))
            .overlay(alignment: .top) { pickAbove(rows, proxy) }
            .onChange(of: model.selection) { _, s in
                guard let s else { return }
                // Jev's pick, landed while you were scrolled down: ⏎ still
                // sends there, but the list stays where you are.
                if s == model.quietPick { model.quietPick = nil; return }
                withAnimation(Motion.pick(Motion.micro, reduce: reduce)) { proxy.scrollTo(s) }
            }
        }
    }

    /// Jev's pick is above what you are looking at: a pill at the top of the
    /// list says so and takes you there.
    private var providerLabel: String {
        Onboarding.providerShortName(Settings.shared.jevProvider)
    }

    @ViewBuilder private func pickAbove(_ rows: [Candidate], _ proxy: ScrollViewProxy) -> some View {
        let first = rows.firstIndex { visibleRows.contains($0.id) }
        if scrolledDown, let p = model.pick, model.jevText == model.request, !visibleRows.isEmpty, !visibleRows.contains(p),
           let i = rows.firstIndex(where: { $0.id == p }), let first, i < first {
            Button {
                model.selection = p
                model.userPicked = true
                withAnimation(Motion.pick(Motion.micro, reduce: reduce)) { proxy.scrollTo(p, anchor: .top) }
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "arrow.up").font(.system(size: 9.5, weight: .bold))
                    Text(model.unsure ? "\(providerLabel)'s best guess" : "\(providerLabel)'s pick").fontWeight(.semibold)
                    Text(rows[i].title).foregroundStyle(.secondary).lineLimit(1)
                }
                .font(.system(size: 11.5))
                .padding(.horizontal, 10).padding(.vertical, 5)
                .background(.regularMaterial, in: Capsule())
                .background(Tone.route.opacity(0.25), in: Capsule())
                .overlay(Capsule().strokeBorder(Tone.route.opacity(0.5)))
                .contentShape(Capsule())
            }
            .buttonStyle(Pressable())
            .help("Show \(providerLabel)'s pick")
            .padding(.top, 6)
            .transition(.move(edge: .top).combined(with: .opacity))
        }
    }

    /// Section titles: decision model's pick, then each kind of row.
    private func header(before i: Int, rows: [Candidate]) -> String? {
        let c = rows[i]
        if c.kind == .command { return i == 0 ? (model.machineQuery != nil ? "Your other Macs" : "Commands") : nil }
        if i == 0 && c.id == model.pick { return model.unsure ? "\(providerLabel)'s best guess" : "\(providerLabel)'s pick" }
        func group(_ k: Candidate.Kind) -> String {
            switch k {
            case .session: return model.mode == .search ? "Session" : "Sessions"
            case .ask: return "Ask"
            case .folder: return "Start in a folder"
            case .newFolder, .chooseFolder: return "Other"
            case .resume: return "Resume"
            case .command: return "Commands"
            }
        }
        if i == 0 { return group(c.kind) }
        let afterPick = i == 1 && rows[0].id == model.pick
        if afterPick || group(rows[i - 1].kind) != group(c.kind) { return group(c.kind) }
        return nil
    }

    private var footer: some View {
        HStack(spacing: 12) {
            footerStatus
            Spacer()
            if case .typing = model.phase, let c = model.selected, !model.request.isEmpty || c.kind == .command || c.kind == .chooseFolder {
                Text(actionLabel(c)).font(.system(size: 12, weight: .medium)).lineLimit(1)
                KeyCap(key: "⏎", tint: .primary)
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 9)
        .background(Color.primary.opacity(0.04))
        .overlay(alignment: .top) { Rectangle().fill(Color.primary.opacity(0.08)).frame(height: 1) }
    }

    @ViewBuilder private var footerStatus: some View {
        HStack(spacing: 6) {
            switch model.phase {
            case .typing where model.armedClose != nil:
                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Color.red)
                Text("⌘⌫ again to close \(model.selected?.agent.map { $0.label } ?? "this session") — it ends the agent")
                    .foregroundStyle(.primary).lineLimit(1)
            case .typing where model.mode == .search && !model.request.isEmpty && model.rows.isEmpty:
                Image(systemName: "magnifyingglass").foregroundStyle(.tertiary)
                Text("No session matches “\(model.request)” — write it as a sentence to send it").foregroundStyle(.secondary).lineLimit(1)
            case .failed(let message):
                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Tone.blocked)
                Text(message).lineLimit(2)
                if message.lowercased().contains("credential") || message.contains("provider key") {
                    Button("Set up Routing") { model.close(); model.openSetup(.jev) }.controlSize(.small)
                }
            default:
                if !store.connected {
                    Label(daemon.portInUse ? "reflexd offline — port \(Settings.shared.port) in use" : "reflexd offline",
                          systemImage: "bolt.horizontal.circle").foregroundStyle(Tone.blocked)
                } else if model.thinking {
                    Text("\(providerLabel) is reading…").foregroundStyle(.secondary)
                } else if store.state.folders == 0 && !model.request.isEmpty {
                    ProgressView().controlSize(.mini)
                    Text("Indexing your projects…").foregroundStyle(.secondary)
                } else if let j = model.jev, model.jevText == model.request, !model.request.isEmpty {
                    if j.ok {
                        Text(model.unsure ? "\(providerLabel) isn't sure — ↑↓ to choose" : providerLabel).foregroundStyle(.secondary)
                        if let ms = j.ms { Text(verbatim: "\(ms) ms").foregroundStyle(.tertiary).monospacedDigit() }
                        hint("⌘⏎", "send & open")
                    } else {
                        // Without a decision model the bar still works: you choose.
                        Text("\(providerLabel) isn't answering — ↑↓ to choose · Settings → Routing").foregroundStyle(Tone.blocked).lineLimit(1)
                            .help(j.error ?? "")
                    }
                } else if model.text.isEmpty, model.attachments.isEmpty, let d = model.lost {
                    Button { model.restore() } label: { hint("⌘Z", "bring back \(d.summary)") }
                        .buttonStyle(.plain)
                        .help("The last request you didn't send")
                    hint("/", "commands")
                } else if model.mode == .search {
                    hint("⏎", "open")
                    if model.selected?.kind == .session { hint("⌘⌫", "close") }
                    if model.selected?.kind == .resume { hint("⌘⏎", "fork instead") }
                    Text("type a request to send it").foregroundStyle(.tertiary)
                    hint("/", "commands")
                } else {
                    // Over several lines the arrows walk the text first; Tab always chooses.
                    hint(model.text.contains("\n") ? "⇥" : "↑↓", "choose")
                    hint("⌘⏎", "send & open")
                    hint("/", "commands")
                }
            }
        }
        .font(.system(size: 12))
    }

    private func hint(_ key: String, _ what: String) -> some View {
        HStack(spacing: 4) {
            Text(key).font(Type.count).foregroundStyle(.secondary)
            Text(what).foregroundStyle(.tertiary)
        }
    }

    private func actionLabel(_ c: Candidate) -> String {
        let kind = model.effectiveHarness(for: c.path)
        switch c.kind {
        case .session:
            if model.mode == .search { return "Open terminal" }
            return "Send to \(c.agent?.kind ?? "agent")"
        case .folder: return "Start \(kind) in \(c.title)"
        case .newFolder: return model.naming ? "Create folder and start" : "Name the new folder"
        case .chooseFolder: return "Choose…"
        case .command: return "Use \(c.title)"
        case .ask: return "Ask \(providerLabel)"
        case .resume:
            let how = c.past?.mode == "attach" ? "Attach" : (c.past?.mode == "fork" ? "Fork" : "Resume")
            return model.mode == .ask ? "\(how) and send" : how
        }
    }
}

/// One row: icon, title, detail; Jev's weight; selection drawn on the row,
/// hover only faintly — hovering never selects.
/// Equatable: a keystroke redraws the bar, but a row whose candidate, place
/// and highlight are unchanged is skipped (SwiftUI compares, then keeps it).
/// Redrawing every row on every keystroke was most of the typing lag.
private struct CandidateRow: View, Equatable {
    static func == (a: CandidateRow, b: CandidateRow) -> Bool {
        // While naming a new folder the row holds a text field: always live.
        !a.naming && !b.naming && a.candidate == b.candidate && a.index == b.index
            && a.selected == b.selected && a.isPick == b.isPick && a.unsure == b.unsure
    }

    var candidate: Candidate
    var index: Int
    var selected: Bool
    var isPick: Bool
    var unsure: Bool
    var naming: Bool
    @Binding var name: String
    var nameFocused: FocusState<Bool>.Binding
    var confirmName: () -> Void
    var click: (Int) -> Void
    @State private var hover = false

    var body: some View {
        HStack(spacing: 10) {
            icon.frame(width: 22, height: 22)
            VStack(alignment: .leading, spacing: 1) {
                if naming {
                    HStack(spacing: 4) {
                        Text("New folder").font(.system(size: 13, weight: .semibold))
                        TextField("", text: $name, prompt: Text("name"))
                            .textFieldStyle(.plain)
                            .font(.system(size: 13, weight: .semibold, design: .monospaced))
                            .focused(nameFocused)
                            .onSubmit(confirmName)
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(Color.primary.opacity(0.1), in: RoundedRectangle(cornerRadius: 5, style: .continuous))
                    }
                    Text("⏎ to create it and start · esc to keep looking").font(.system(size: 11.5)).foregroundStyle(.secondary)
                } else {
                    HStack(spacing: 5) {
                        if let harness = candidate.agent?.kind ?? candidate.past?.agent, !harness.isEmpty {
                            HarnessLogo(harness: harness, size: 14, tile: false)
                        }
                        Text(candidate.title).font(.system(size: 13, weight: .semibold)).lineLimit(1)
                        // Another Mac's session, folder or earlier session wears its name.
                        if candidate.kind != .command { MachineChip(machine: candidate.machine) }
                    }
                    Text(candidate.detail).font(.system(size: 11.5)).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                }
            }
            Spacer(minLength: 8)
            if isPick {
                Label(unsure ? "best guess" : Onboarding.providerShortName(Settings.shared.jevProvider), systemImage: "sparkle")
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(unsure ? Tone.blocked : Tone.route)
                    .padding(.horizontal, 7).padding(.vertical, 2)
                    .background((unsure ? Tone.blocked : Tone.route).opacity(0.14), in: Capsule())
            }
            if let bp = candidate.bp {
                Text(verbatim: "\(bp / 100)%").font(.system(size: 11, design: .monospaced)).foregroundStyle(.tertiary)
                    .frame(width: 36, alignment: .trailing)
            }
            // Past ⌘9 the slot stays, empty, so the weights line up down the list.
            Text(verbatim: index < 9 ? "⌘\(index + 1)" : "").font(.system(size: 10.5, weight: .medium, design: .rounded)).foregroundStyle(.tertiary)
                .frame(width: 24, alignment: .trailing)
                .opacity(selected || hover ? 1 : 0)
        }
        .padding(.horizontal, 10).padding(.vertical, 6)
        .background {
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .fill(Color.primary.opacity(selected ? 0.12 : (hover ? 0.04 : 0)))
        }
        .contentShape(Rectangle())
        .onHover { h in withAnimation(Motion.micro) { hover = h } }
        .gesture(TapGesture(count: 2).onEnded { click(2) }.exclusively(before: TapGesture().onEnded { click(1) }))
        .animation(Motion.micro, value: selected)
    }

    @ViewBuilder private var icon: some View {
        switch candidate.kind {
        case .session:
            AgentGlyph(status: candidate.agent?.status ?? "idle", size: 11, machine: candidate.agent?.machine ?? "")
        case .folder:
            Image(systemName: "folder.fill").foregroundStyle(Color(red: 0.35, green: 0.62, blue: 0.95))
        case .newFolder:
            Image(systemName: "folder.badge.plus").foregroundStyle(Tone.done)
        case .chooseFolder:
            Image(systemName: "ellipsis.circle").foregroundStyle(.secondary)
        case .command:
            if case .harness(let h) = candidate.command {
                HarnessLogo(harness: h, size: 16, tile: false)
            } else if case .machine = candidate.command {
                Image(systemName: "desktopcomputer").foregroundStyle(Tone.remote)
            } else {
                Image(systemName: "slash.circle").foregroundStyle(Tone.route)
            }
        case .ask:
            Image(systemName: "sparkle").foregroundStyle(Tone.route)
        case .resume:
            Image(systemName: candidate.past?.state == .running ? "moon.zzz.fill" : "clock.arrow.circlepath").foregroundStyle(Tone.working)
        }
    }
}

/// A token with an × that appears on hover, at its top-right corner.
private struct Removable<Content: View>: View {
    var remove: () -> Void
    @ViewBuilder var content: Content
    @State private var hover = false

    var body: some View {
        content
            .overlay(alignment: .topTrailing) {
                if hover {
                    Button(action: remove) {
                        Image(systemName: "xmark")
                            .font(.system(size: 7.5, weight: .bold))
                            .foregroundStyle(.white)
                            .frame(width: 15, height: 15)
                            .background(Color.black.opacity(0.75), in: Circle())
                            .overlay(Circle().strokeBorder(Color.white.opacity(0.35), lineWidth: 0.75))
                            .contentShape(Circle())
                    }
                    .buttonStyle(Pressable())
                    .offset(x: 5, y: -5)
                    .transition(.scale(scale: 0.6).combined(with: .opacity))
                    .help("Remove")
                }
            }
            .onHover { h in withAnimation(Motion.micro) { hover = h } }
    }
}

private extension NSTextView {
    /// Whether the caret is on the first (-1) or last (+1) line as drawn, wrapped lines included.
    func onEdgeLine(_ delta: Int) -> Bool {
        let sel = selectedRange()
        let from = delta < 0 ? sel.location : NSMaxRange(sel)
        return abs(lineY(from) - lineY(delta < 0 ? 0 : (string as NSString).length)) < 1
    }

    private func lineY(_ at: Int) -> CGFloat {
        firstRect(forCharacterRange: NSRange(location: at, length: 0), actualRange: nil).midY
    }
}
