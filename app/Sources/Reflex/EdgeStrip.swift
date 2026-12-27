import AppKit
import SwiftUI

// The rail, at the right edge of the screen.
//
//   tab       While an agent is active, a small dark tab grows out of the edge:
//             a spinning ring per working agent, amber for waiting, green for
//             done. Hover it to open the rail.
//   rail      A column of round glass buttons — inbox, the agents' dots, Ask /
//             Settings, more — and beside it, in its own window, the question
//             waiting on you (answer with 1, 2 or 3) or, once you click the
//             dots, every agent.
//
// With nothing active there is no tab: rest on the edge for half a second.

@MainActor
final class RailModel: ObservableObject {
    static let shared = RailModel()
    /// The rail (buttons and card) is open.
    @Published var visible = false
    /// 0…1 while the pointer rests on the edge (drawn by the sliver panel).
    @Published var dwell: CGFloat = CGFloat(Double(ProcessInfo.processInfo.environment["REFLEX_DEBUG_DWELL"] ?? "") ?? 0)
    /// Which question card is showing when several wait.
    @Published var cardIndex = 0
    /// Beside the buttons: the question, the agent list, or whichever fits.
    enum Panel { case auto, question, agents }
    @Published var panel: Panel = .auto
    /// Typed while the pointer is on the agent list: filters it.
    @Published var filter = ""
    /// The list shows only this state ("blocked", "working", "done", "idle").
    @Published var stateFilter: String?
    /// The pointer is on the rail.
    @Published var hovering = false
    /// The dot under the pointer, whose status shows beside the column.
    @Published var hoverDot: String?
    /// Measured sizes of the open column and of what sits beside it; each
    /// window is made to fit its own.
    @Published var columnSize: CGSize = .zero
    @Published var sideSize: CGSize = .zero
    /// Where the rail is centred, in points from the top of its windows
    /// (which span the screen's height and never move while shown).
    @Published var anchor: CGFloat = 400
    /// The same for the edge tab, which stays where the rail last was.
    @Published var tabAnchor: CGFloat = 400

    private var sideResetTicket = 0

    /// Put away the agent list / hover pill immediately, deferring filter
    /// cleanup until after the exit fade so a filtered list never flashes
    /// unfiltered rows mid-fade.
    func closeSide(clearFiltersNow: Bool = false) {
        sideResetTicket += 1
        let ticket = sideResetTicket
        var t = Transaction()
        t.disablesAnimations = true
        withTransaction(t) { hoverDot = nil }
        if panel != .auto { panel = .auto }
        if clearFiltersNow || (filter.isEmpty && stateFilter == nil) {
            if !filter.isEmpty { filter = "" }
            if stateFilter != nil { stateFilter = nil }
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in
            guard let self, self.sideResetTicket == ticket, self.panel != .agents else { return }
            self.filter = ""
            self.stateFilter = nil
        }
    }

    /// Open the agent list freshly (no stale search/state filter, no hover pill).
    func openAgents() {
        sideResetTicket += 1
        var t = Transaction()
        t.disablesAnimations = true
        withTransaction(t) { hoverDot = nil }
        if !filter.isEmpty { filter = "" }
        if stateFilter != nil { stateFilter = nil }
        if panel != .agents { panel = .agents }
    }
}

/// Puts each child at the trailing edge with its centre `y` points from the
/// top, kept within the bounds. The rail's windows span the screen and never
/// resize or move while shown: content is placed inside them in the same
/// layout pass that sizes it, so no frame is ever drawn in the wrong place
/// (a window resized under its content showed the old content shifted for a
/// frame — the jump).
struct Anchored: Layout {
    var y: CGFloat

    var animatableData: CGFloat {
        get { y }
        set { y = newValue }
    }

    static func top(_ y: CGFloat, height h: CGFloat, in H: CGFloat) -> CGFloat {
        min(max(y - h / 2, 0), max(0, H - h))
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        proposal.replacingUnspecifiedDimensions()
    }

    func placeSubviews(in b: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for v in subviews {
            let s = v.sizeThatFits(.unspecified)
            let top = Anchored.top(y, height: s.height, in: b.height)
            v.place(at: CGPoint(x: b.maxX - s.width, y: b.minY + top), anchor: .topLeading, proposal: ProposedViewSize(s))
        }
    }
}

// MARK: - Shared pieces

enum Ink {
    static let text = Color.primary.opacity(0.92)
    static let dim = Color.primary.opacity(0.55)
    static let line = Color.primary.opacity(0.1)
    static let hover = Color.primary.opacity(0.08)
}

/// An agent's state, the way the tab and rail draw it.
struct AgentGlyph: View {
    var status: String
    var size: CGFloat = 12
    var pulse: Int = 0
    /// Another Mac's agent: a small badge at its shoulder, and faded while
    /// that Mac's tunnel is down (what it shows is the last seen).
    var machine: String = ""
    @ObservedObject private var machines = MachinesModel.shared
    @Environment(\.accessibilityReduceMotion) private var reduce

    var body: some View {
        mark
            .overlay(alignment: .topTrailing) {
                if !machine.isEmpty {
                    Circle().fill(Tone.remote)
                        .overlay(Circle().strokeBorder(Color(nsColor: .windowBackgroundColor), lineWidth: 0.8))
                        .frame(width: max(4, size * 0.42), height: max(4, size * 0.42))
                        .offset(x: size * 0.16, y: -size * 0.16)
                        .help("On \(machine)")
                }
            }
            .opacity(!machine.isEmpty && machines.away(machine) ? 0.4 : 1)
    }

    private var mark: some View {
        ZStack {
            switch status {
            case "working":
                Circle().stroke(Tone.working.opacity(0.25), lineWidth: 1.6)
                WorkingArc(turning: !reduce)
            case "blocked":
                Circle().fill(Tone.blocked).frame(width: size * 0.62, height: size * 0.62)
            case "done":
                Circle().fill(Tone.done).frame(width: size * 0.62, height: size * 0.62)
            case "stopped":
                // Lost by the core, not running: an empty ring.
                Circle().strokeBorder(Color.primary.opacity(0.32), lineWidth: 1.2).frame(width: size * 0.62, height: size * 0.62)
            default:
                Circle().fill(Color.primary.opacity(0.28)).frame(width: size * 0.5, height: size * 0.5)
            }
        }
        .frame(width: size, height: size)
        .keyframeAnimator(initialValue: CGFloat(1), trigger: pulse) { v, s in v.scaleEffect(s) } keyframes: { _ in
            if reduce {
                LinearKeyframe(1, duration: 0.01)
            } else {
                SpringKeyframe(1.5, duration: 0.14, spring: .snappy)
                SpringKeyframe(1, duration: 0.3, spring: .bouncy)
            }
        }
    }
}

/// A working agent's arc: one turn every 0.9 s, read from the clock, so it
/// never stalls however the agent's state came and went, and every arc on
/// screen turns together. Core Animation turns it in the window server: a
/// SwiftUI timeline here re-rendered the whole rail (and the terminal window
/// under its header) every frame for as long as an agent worked.
private struct WorkingArc: NSViewRepresentable {
    var turning: Bool
    func makeNSView(context: Context) -> WorkingArcView { WorkingArcView() }
    func updateNSView(_ v: WorkingArcView, context: Context) { v.turning = turning }
}

final class WorkingArcView: NSView {
    private static let period = 0.9
    private let arc = CAShapeLayer()
    var turning = true {
        didSet { if turning != oldValue { turn() } }
    }

    init() {
        super.init(frame: .zero)
        wantsLayer = true
        arc.fillColor = nil
        arc.strokeColor = NSColor(Tone.working).cgColor
        arc.lineWidth = 1.6
        arc.lineCap = .round
        arc.strokeEnd = 0.72
        layer?.addSublayer(arc)
    }

    required init?(coder: NSCoder) { fatalError() }

    // Drawn as SwiftUI draws a trimmed circle: from three o'clock, clockwise.
    override var isFlipped: Bool { true }
    // The glyph sits on buttons: clicks go to them.
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func layout() {
        super.layout()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        arc.frame = bounds
        arc.path = CGPath(ellipseIn: bounds, transform: nil)
        CATransaction.commit()
    }

    override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        arc.contentsScale = window?.backingScaleFactor ?? 2
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        turn()
    }

    private func turn() {
        arc.removeAnimation(forKey: "turn")
        guard turning, window != nil else { return }
        let a = CABasicAnimation(keyPath: "transform.rotation.z")
        a.fromValue = 0
        a.toValue = 2 * Double.pi
        a.duration = Self.period
        a.repeatCount = .infinity
        a.isRemovedOnCompletion = false
        // In phase with the clock, as every other arc is.
        a.timeOffset = CACurrentMediaTime().truncatingRemainder(dividingBy: Self.period)
        arc.add(a, forKey: "turn")
    }
}

/// The name of another Mac, beside an agent or item that lives on it.
struct MachineChip: View {
    var machine: String
    @ObservedObject private var machines = MachinesModel.shared

    var body: some View {
        if !machine.isEmpty {
            let away = machines.away(machine)
            HStack(spacing: 3) {
                Image(systemName: away ? "bolt.horizontal.circle" : "desktopcomputer").font(.system(size: 8, weight: .semibold))
                Text(machine).font(.system(size: 9.5, weight: .semibold))
            }
            .foregroundStyle(away ? Color.secondary : Tone.remote)
            .padding(.horizontal, 5).padding(.vertical, 1.5)
            .background(Tone.remote.opacity(away ? 0.06 : 0.13), in: Capsule())
            .fixedSize()
            .help(away ? "On \(machine) — not connected; this is what it showed last" : "On \(machine)")
        }
    }
}

/// Which login of its harness an agent runs in (`reflex profile`): the
/// profile's name in the harness's colour, or a quiet "own" for your own
/// login where that harness has profiles (none where it has none: nothing to tell apart).
struct ProfileChip: View {
    var kind: String
    var profile: String?
    @ObservedObject private var profiles = ProfilesModel.shared

    /// The harnesses this Mac has profiles for (read once a minute at most).
    @MainActor private static var known: (at: Date, kinds: Set<String>) = (.distantPast, [])
    @MainActor private static func hasProfiles(_ kind: String) -> Bool {
        if Date().timeIntervalSince(known.at) > 60 {
            known = (Date(), Set(Profiles.local().map { Profiles.split($0).kind }))
        }
        return known.kinds.contains(kind)
    }

    var body: some View {
        let name = profile ?? ""
        if !name.isEmpty || Self.hasProfiles(kind) {
            let own = name.isEmpty
            let tint = own ? Color.secondary : HarnessLook.tint(kind)
            let spec = Profiles.spec(kind, profile)
            HStack(spacing: 3) {
                Image(systemName: own ? "house" : "person.crop.circle").font(.system(size: 8, weight: .semibold))
                Text(own ? "own" : name).font(.system(size: 9.5, weight: .semibold))
            }
            .foregroundStyle(tint)
            .padding(.horizontal, 5).padding(.vertical, 1.5)
            .background(tint.opacity(own ? 0.1 : 0.14), in: Capsule())
            .fixedSize()
            .help([(own ? "\(kind): your own login" : spec) + (profiles.usage[spec]?.plan.map { " · \($0)" } ?? ""),
                   profiles.usage[spec]?.summary ?? ""].filter { !$0.isEmpty }.joined(separator: "\n"))
            .task { await profiles.loadUsage() }
        }
    }
}

/// The tab's outline: rounded on the screen side, with concave "ears" where it
/// meets the screen edge, so it reads as growing out of the edge.
struct EdgeTabShape: InsettableShape {
    var ear: CGFloat = 9
    var radius: CGFloat = 12
    var inset: CGFloat = 0
    func inset(by amount: CGFloat) -> EdgeTabShape {
        var s = self
        s.inset += amount
        return s
    }
    func path(in rect: CGRect) -> Path {
        let r = rect.insetBy(dx: inset, dy: inset)
        let w = r.width, h = r.height, f = ear, c = min(radius, (h - 2 * f) / 2)
        var p = Path()
        p.move(to: CGPoint(x: w, y: 0))
        p.addQuadCurve(to: CGPoint(x: w - f, y: f), control: CGPoint(x: w, y: f))
        p.addLine(to: CGPoint(x: c, y: f))
        p.addQuadCurve(to: CGPoint(x: 0, y: f + c), control: CGPoint(x: 0, y: f))
        p.addLine(to: CGPoint(x: 0, y: h - f - c))
        p.addQuadCurve(to: CGPoint(x: c, y: h - f), control: CGPoint(x: 0, y: h - f))
        p.addLine(to: CGPoint(x: w - f, y: h - f))
        p.addQuadCurve(to: CGPoint(x: w, y: h), control: CGPoint(x: w, y: h - f))
        p.closeSubpath()
        return p
    }
}

private struct RoundButton<Label: View>: View {
    var help: String
    var active: Bool = false
    var action: () -> Void
    @ViewBuilder var label: Label
    var body: some View {
        Button(action: action) {
            label
                .frame(width: 40, height: 40)
                .raySurface(Circle())
                .overlay {
                    if active {
                        Circle().fill(Color.primary.opacity(0.14))
                        Circle().strokeBorder(Color.primary.opacity(0.24), lineWidth: 1)
                    }
                }
                .contentShape(Circle())
        }
        .buttonStyle(Pressable())
        .animation(Motion.micro, value: active)
        .help(help)
    }
}


private struct PillButton: View {
    var symbol: String
    var help: String
    var active: Bool = false
    var action: () -> Void
    @State private var hover = false
    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 14, weight: .regular))
                .foregroundStyle(active || hover ? Ink.text : Ink.dim)
                .frame(width: 40, height: 34)
                .background {
                    if active {
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .fill(Color.primary.opacity(0.16))
                            .frame(width: 32, height: 28)
                    }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(Pressable())
        .onHover { h in withAnimation(Motion.micro) { hover = h } }
        .animation(Motion.micro, value: active)
        .help(help)
    }
}

// MARK: - The rail
//
// Two windows: the button column (and the tab) in one that never changes
// size while the rail is open, and what sits beside it — the question card,
// the agent list, a dot's status pill — in a second, sized to its content.
// So nothing in the column can shift when the side content comes and goes,
// and neither window is ever larger than what it shows.

/// What sits beside the column.
enum RailSideMode: Equatable {
    case none, question, agents
    /// A hovered dot's status pill, at that dot's row.
    case pill(index: Int, status: String, harness: String?, label: String, word: String)
}

/// One row of the dot column or the edge tab: an agent, or — once there are
/// too many to show one by one — a state and how many agents are in it.
enum RailDot: Identifiable, Equatable {
    case agent(AgentInfo)
    case starting(StartingSession)
    case state(String, Int)

    var id: String {
        switch self {
        case .agent(let a): return a.pane
        case .starting(let s): return "starting:" + s.id.uuidString
        case .state(let s, _): return "state:" + s
        }
    }

    var status: String {
        switch self {
        case .agent(let a): return Rail.norm(a.status)
        case .starting: return "working"
        case .state(let s, _): return s
        }
    }
}

extension Rail {
    /// The button column alone: 40 pt buttons, the badge's overhang, the edge margin.
    static let columnWidth: CGFloat = 60
    /// Past these, the tab and the dots count agents per state instead.
    static let tabLimit = 5
    static let dotLimit = 8
    static let states = ["blocked", "working", "done", "idle"]

    static func norm(_ status: String) -> String { states.contains(status) ? status : "idle" }

    /// Waiting first, then working, done, idle; most recently switched first within.
    @MainActor static func ordered(_ agents: [AgentInfo]) -> [AgentInfo] {
        let rank = Dictionary(uniqueKeysWithValues: states.enumerated().map { ($1, $0) })
        return Recents.shared.sorted(agents).enumerated().sorted { l, r in
            let a = rank[norm(l.element.status)]!, b = rank[norm(r.element.status)]!
            return a != b ? a < b : l.offset < r.offset
        }.map(\.element)
    }

    /// One dot per agent while they fit; past `limit`, one row per state.
    @MainActor static func dots(_ agents: [AgentInfo], starting: [StartingSession] = [], limit: Int) -> [RailDot] {
        if agents.count + starting.count <= limit {
            return starting.map { .starting($0) } + ordered(agents).map { .agent($0) }
        }
        return states.compactMap { s in
            let n = agents.filter { norm($0.status) == s }.count + (s == "working" ? starting.count : 0)
            return n > 0 ? .state(s, n) : nil
        }
    }

    /// The column's rows: the agents' dots, then one for the agents the core
    /// lost (a restart) — click it for them.
    @MainActor static func dotRows(_ store: Store) -> [RailDot] {
        dots(store.state.railAgents, starting: store.starting, limit: dotLimit) + (store.stopped.isEmpty ? [] : [.state("stopped", store.stopped.count)])
    }

    /// The edge tab's height for these rows (glyphs, or glyph-and-count).
    @MainActor static func tabHeight(_ agents: [AgentInfo], starting: [StartingSession] = []) -> CGFloat {
        let rows = dots(active(agents), starting: starting, limit: tabLimit)
        let body = rows.reduce(CGFloat(0)) { h, r in
            if case .state = r { return h + 23 } else { return h + 11 }
        }
        return 42 + body + 11 * CGFloat(max(0, rows.count - 1))
    }

    static func active(_ agents: [AgentInfo]) -> [AgentInfo] {
        agents.filter { ["working", "blocked", "done"].contains($0.status) }
    }

    static func questions(_ inbox: [ItemInfo]) -> [ItemInfo] {
        inbox.filter(\.isLivePrompt)
    }

    static func card(_ rail: RailModel, _ inbox: [ItemInfo]) -> ItemInfo? {
        let q = questions(inbox)
        return q.indices.contains(rail.cardIndex) ? q[rail.cardIndex] : q.first
    }

    /// Whether any dedicated floating panel beside the rail (Inbox, Desktops,
    /// or Pairing QR) is currently open.
    @MainActor static var otherSideOpen: Bool {
        InboxModel.shared.shown || DesktopsModel.shared.shown || Pairing.shared.shown
    }

    /// The waiting question; every agent only once you click the dots; a
    /// pill while a dot is hovered; nothing while Inbox, Desktops, or Pairing is open.
    @MainActor static func side(_ rail: RailModel, _ store: Store, otherSideOpen: Bool) -> RailSideMode {
        guard rail.visible, !otherSideOpen else { return .none }
        let agents = store.state.railAgents
        if rail.panel == .agents && !(agents.isEmpty && store.stopped.isEmpty && store.starting.isEmpty) { return .agents }
        let rows = dotRows(store)
        if rail.panel != .agents, let id = rail.hoverDot, let i = rows.firstIndex(where: { $0.id == id }) {
            switch rows[i] {
            case .agent(let a): return .pill(index: i, status: norm(a.status), harness: a.kind, label: a.remote ? "\(a.folder) · \(a.machine)" : a.folder, word: StatusPill.word(a.status))
            case .starting(let s): return .pill(index: i, status: "working", harness: s.kind, label: s.machine.isEmpty ? s.folder : "\(s.folder) · \(s.machine)", word: s.stage)
            case .state(let s, let n): return .pill(index: i, status: s, harness: nil, label: "\(n)", word: StatusPill.word(s).lowercased())
            }
        }
        return card(rail, store.state.inbox) != nil ? .question : .none
    }

    /// With the pointer over the rail: 1–9 answer the card, ⇥ shows the next
    /// one, U takes back the last send.
    @MainActor static func key(_ press: KeyPress) -> KeyPress.Result {
        let rail = RailModel.shared
        guard rail.visible else { return .ignored }
        let mode = side(rail, Store.shared, otherSideOpen: otherSideOpen)
        if mode == .agents && press.key == .escape && rail.filter.isEmpty {
            AppDelegate.current?.dismissRailOnEscape()
            return .handled
        }
        return key(press, mode: mode)
    }

    /// The same, for whatever shows the question or the list (the menu bar's panel too).
    @MainActor static func key(_ press: KeyPress, mode: RailSideMode) -> KeyPress.Result {
        let rail = RailModel.shared, store = Store.shared
        if mode == .agents {
            if press.key == .escape { rail.filter = ""; return .handled }
            if press.isBackspace { if !rail.filter.isEmpty { rail.filter.removeLast() }; return .handled }
            let c = press.characters
            if c.count == 1, let ch = c.first, ch.isLetter || ch.isNumber || ch == " " || ch == "-" || ch == "_" || ch == "." {
                rail.filter.append(ch)
                return .handled
            }
            return .ignored
        }
        guard mode == .question else { return .ignored }
        let qs = questions(store.state.inbox)
        if press.key == .tab, qs.count > 1 {
            rail.cardIndex = (rail.cardIndex + 1) % qs.count
            return .handled
        }
        guard let c = card(rail, store.state.inbox), press.characters.count == 1,
              c.options.contains(where: { $0.key == press.characters }) else { return .ignored }
        Store.shared.answer(item: c, key: press.characters)
        return .handled
    }

    /// Direct AppKit `NSEvent` key handler used by `railKeys`'s `KeyPanel` so
    /// searching sessions and answering questions never depend on SwiftUI
    /// `@FocusState` inside a 1×1 transparent window.
    @MainActor static func keyEvent(_ e: NSEvent) -> Bool {
        let mods = e.modifierFlags.intersection([.command, .control, .option])
        guard mods.isEmpty else { return false }
        let rail = RailModel.shared
        guard rail.visible else { return false }
        let mode = side(rail, Store.shared, otherSideOpen: otherSideOpen)
        if mode == .agents {
            if e.keyCode == 53 {
                if !rail.filter.isEmpty {
                    rail.filter = ""
                } else {
                    AppDelegate.current?.dismissRailOnEscape()
                }
                return true
            }
            if e.keyCode == 51 { if !rail.filter.isEmpty { rail.filter.removeLast() }; return true }
            let c = e.characters ?? ""
            if c.count == 1, let ch = c.first, ch.isLetter || ch.isNumber || ch == " " || ch == "-" || ch == "_" || ch == "." {
                rail.filter.append(ch)
                return true
            }
            return false
        }
        guard mode == .question else { return false }
        let qs = questions(Store.shared.state.inbox)
        if e.keyCode == 48, qs.count > 1 {
            rail.cardIndex = (rail.cardIndex + 1) % qs.count
            return true
        }
        let c = e.characters ?? ""
        guard let card = card(rail, Store.shared.state.inbox), c.count == 1,
              card.options.contains(where: { $0.key == c }) else { return false }
        Store.shared.answer(item: card, key: c)
        return true
    }

    /// Above and below the dots. A state row (glyph and count) fills more of
    /// its 28 pt than a lone dot, so it gets more room to sit as far from
    /// the capsule's ends as the icons below sit from theirs.
    @MainActor static func dotsPad(_ agents: [AgentInfo], starting: [StartingSession] = []) -> CGFloat { agents.count + starting.count > dotLimit ? 10 : 6 }

    /// Top of the column to the centre of dot `i` (see `column`).
    @MainActor static func dotCenter(_ i: Int, _ agents: [AgentInfo], starting: [StartingSession] = []) -> CGFloat {
        40 + 10 + dotsPad(agents, starting: starting) + 28 * CGFloat(i) + 14
    }
}

/// The tab, and the open column.
struct Rail: View {
    @ObservedObject var store = Store.shared
    @ObservedObject var rail = RailModel.shared
    @ObservedObject var settings = Settings.shared
    @ObservedObject var inbox = InboxModel.shared
    @ObservedObject var desktops = DesktopsModel.shared
    @ObservedObject var pairing = Pairing.shared
    @ObservedObject var updater = Updater.shared
    @ObservedObject var tools = Onboarding.shared
    @Environment(\.accessibilityReduceMotion) private var reduce
    @Namespace private var glass
    var openInbox: () -> Void
    var openBar: (AgentInfo?) -> Void
    var openSettings: () -> Void
    var restart: () -> Void
    var openLog: () -> Void
    var openDesktops: () -> Void
    var quit: () -> Void

    private var otherSideOpen: Bool { inbox.shown || desktops.shown || pairing.shown }
    private var side: RailSideMode { Rail.side(rail, store, otherSideOpen: otherSideOpen) }

    var body: some View {
        GlassEffectContainer(spacing: 14) {
            Anchored(y: rail.anchor) {
              ZStack(alignment: .trailing) {
                if rail.visible {
                    column
                        .padding(.trailing, 10)
                        .padding(.vertical, 12)
                        .fixedSize()
                        .onGeometryChange(for: CGSize.self) { $0.size } action: { rail.columnSize = $0 }
                        .transition(.asymmetric(
                            insertion: .modifier(active: SurfaceFX(opacity: 0, scale: 0.97, y: 0, blur: 4), identity: SurfaceFX(opacity: 1, scale: 1, y: 0, blur: 0))
                                .combined(with: .offset(x: reduce ? 0 : 18)),
                            removal: .opacity.combined(with: .offset(x: reduce ? 0 : 12))))
                }
              }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .animation(rail.visible ? Motion.enter : Motion.exit, value: rail.visible)
        .animation(Motion.spring, value: Rail.active(store.state.railAgents).map(\.pane))
        // One look whether or not the rail has the keys: it takes them while the
        // pointer is over it, and glass would otherwise change as they come and go.
        .focusable()
        .focusEffectDisabled()
        .onKeyPress(phases: .down) { Rail.key($0) }
        .onChange(of: rail.visible) { _, open in
            guard !open else { return }
            // Only once it has faded out: reset mid-fade, the leaving list
            // redraws unfiltered and flashes everything.
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(250))
                guard !rail.visible else { return }
                rail.closeSide(clearFiltersNow: true)
            }
        }
    }

    // MARK: Column

    /// Every agent, whichever row was clicked: the chips and typing are what
    /// narrow the list. A row again puts it away.
    private func open(_ row: RailDot) {
        toggleAgents()
    }

    private func accessibility(_ row: RailDot) -> String {
        switch row {
        case .agent(let a): return "\(a.kind) in \(a.folder)\(a.remote ? " on \(a.machine)" : ""), \(StatusPill.word(a.status))"
        case .starting(let s): return "\(s.kind) in \(s.folder)\(s.machine.isEmpty ? "" : " on \(s.machine)"), \(s.stage)"
        case .state(let s, let n): return "\(n) agents \(StatusPill.word(s).lowercased())"
        }
    }

    private func toggleAgents() {
        let opening = side != .agents
        if opening {
            AppDelegate.current?.prepareForRailAgents()
            // The pill goes at once, unanimated, so it never sits over the list
            // as the list comes in; then the list animates in on its own.
            var t = Transaction()
            t.disablesAnimations = true
            withTransaction(t) { rail.hoverDot = nil }
            DispatchQueue.main.async {
                guard !Rail.otherSideOpen else { return }
                rail.openAgents()
            }
        } else {
            rail.closeSide()
        }
    }

    private var column: some View {
        VStack(spacing: 10) {
            RoundButton(help: inbox.shown ? "Hide inbox" : "Inbox", active: inbox.shown, action: openInbox) {
                Image(systemName: "tray").font(.system(size: 15)).foregroundStyle(Ink.text)
            }
            .overlay(alignment: .topTrailing) {
                if store.inboxBadgeCount > 0 {
                    Text("\(min(store.inboxBadgeCount, 99))")
                        .font(.system(size: 10, weight: .bold, design: .rounded))
                        .foregroundStyle(.black)
                        .frame(minWidth: 17, minHeight: 17)
                        .background(Tone.blocked, in: Circle())
                        .offset(x: 4, y: -4)
                        .contentTransition(.numericText(value: Double(store.inboxBadgeCount)))
                }
            }

            if !Rail.dotRows(store).isEmpty {
                // The dots: click for every agent's details, click again to put them away.
                // Up to 8, one dot per agent; past that, one row per state with
                // its count — click any for the whole list (its chips filter it).
                VStack(spacing: 0) {
                    ForEach(Rail.dotRows(store)) { row in
                        Button { open(row) } label: {
                            Group {
                                switch row {
                                case .agent(let a):
                                    AgentGlyph(status: a.status, size: 12, pulse: store.pulses[a.pane] ?? 0, machine: a.machine)
                                case .starting(let s):
                                    AgentGlyph(status: "working", size: 12, machine: s.machine)
                                case .state(let s, let n):
                                    VStack(spacing: 0) {
                                        AgentGlyph(status: s, size: 10)
                                        Text(verbatim: "\(n)").font(.system(size: 9, weight: .semibold, design: .rounded))
                                            .foregroundStyle(Ink.dim).contentTransition(.numericText(value: Double(n)))
                                    }
                                }
                            }
                            .frame(width: 40, height: 28)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(Pressable())
                        .onHover { h in
                            if h {
                                if !otherSideOpen { rail.hoverDot = row.id }
                            } else {
                                // A beat before letting go: sliding to the next dot
                                // moves the pill instead of dropping and redrawing it.
                                DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) {
                                    if rail.hoverDot == row.id { rail.hoverDot = nil }
                                }
                            }
                        }
                        .accessibilityLabel(accessibility(row))
                    }
                }
                .padding(.vertical, Rail.dotsPad(store.state.railAgents, starting: store.starting))
                .raySurface(Capsule())
                .overlay {
                    if side == .agents {
                        Capsule().fill(Color.primary.opacity(0.1))
                        Capsule().strokeBorder(Color.primary.opacity(0.24), lineWidth: 1)
                    }
                }
                .animation(Motion.micro, value: side == .agents)
                .help(side == .agents ? "Hide agents" : "Show agents")
            }

            VStack(spacing: 0) {
                PillButton(symbol: "sparkle", help: "Ask (⌥⌥)") { openBar(nil) }
                PillButton(symbol: "display", help: desktops.shown ? "Hide desktops" : "Desktops & Stream a Mac",
                           active: desktops.shown || pairing.shown, action: openDesktops)
                PillButton(symbol: "gearshape", help: "Settings", action: openSettings)
            }
            .padding(.vertical, 4)
            .raySurface(Capsule())

            if updater.pending != nil || !tools.updates.isEmpty {
                // Reflex's own update first; CLI updates (herdr-core, herdr, jev-fabric, instabox, boat) are in Setup.
                RoundButton(help: updater.pending.map { "Update to \($0)" } ?? tools.updates.map(\.title).joined(separator: "\n"),
                            action: { if updater.pending != nil { AppDelegate.current?.checkForUpdates() } else { AppDelegate.current?.showSettings(pane: .setup) } }) {
                    Image(systemName: "arrow.down.circle.fill").font(.system(size: 17)).foregroundStyle(Tone.done)
                }
                .transition(.scale(scale: 0.6).combined(with: .opacity))
            }

            MoreMenuButton(circle: true, actions: MoreMenuActions(
                restart: restart,
                openLog: openLog,
                quit: quit
            ))
        }
    }
}

/// Ground-truth state for the native `⋯` AppKit `NSMenu`. Reset via `defer`
/// when `NSMenu.popUp` returns, so it can never get stuck open.
@MainActor
enum MoreMenuState {
    static var isOpen = false
}

struct MoreMenuActions {
    var restart: () -> Void
    var openLog: () -> Void
    var quit: () -> Void
}

private final class MenuActionBox: NSObject {
    let run: @MainActor () -> Void
    init(_ run: @escaping @MainActor () -> Void) { self.run = run }
}

@MainActor
private final class ClosureMenuTarget: NSObject {
    static var active: ClosureMenuTarget?
    @objc func invoke(_ sender: NSMenuItem) {
        guard let box = sender.representedObject as? MenuActionBox else { return }
        box.run()
    }
}

private final class PassiveAnchorView: NSView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

private struct AnchorViewFinder: NSViewRepresentable {
    @Binding var view: NSView?
    func makeNSView(context: Context) -> PassiveAnchorView {
        let v = PassiveAnchorView(frame: .zero)
        DispatchQueue.main.async { self.view = v }
        return v
    }
    func updateNSView(_ nsView: PassiveAnchorView, context: Context) {
        if view !== nsView {
            DispatchQueue.main.async { self.view = nsView }
        }
    }
}

/// Native AppKit `NSMenu` trigger for the `⋯` button on both the edge rail and
/// the menu bar panel. Detaches menu tracking from SwiftUI view updates so
/// background agent updates never un-highlight items or collapse submenus.
struct MoreMenuButton: View {
    var circle: Bool
    var actions: MoreMenuActions
    @State private var anchorView: NSView?

    var body: some View {
        Button(action: showMenu) {
            if circle {
                Image(systemName: "ellipsis")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Ink.dim)
                    .frame(width: 40, height: 40)
                    .raySurface(Circle())
                    .contentShape(Circle())
            } else {
                Image(systemName: "ellipsis")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Ink.dim)
                    .frame(width: 30, height: 30)
                    .contentShape(Rectangle())
            }
        }
        .buttonStyle(Pressable())
        .background(AnchorViewFinder(view: $anchorView))
        .fixedSize()
        .help("More")
    }

    @MainActor
    private func showMenu() {
        guard let view = anchorView, view.window != nil else { return }
        let menu = NSMenu()
        menu.autoenablesItems = false
        let target = ClosureMenuTarget()
        ClosureMenuTarget.active = target

        func makeItem(_ title: String, symbol: String? = nil, _ run: @escaping @MainActor () -> Void) -> NSMenuItem {
            let item = NSMenuItem(title: title, action: #selector(ClosureMenuTarget.invoke(_:)), keyEquivalent: "")
            item.target = target
            item.representedObject = MenuActionBox(run)
            if let symbol, let img = NSImage(systemSymbolName: symbol, accessibilityDescription: title) {
                img.isTemplate = true
                item.image = img
            }
            return item
        }

        if Settings.shared.gateMode != "off" {
            let on = Settings.shared.gateAway == "on"
            menu.addItem(makeItem(on ? "Overnight Mode: On" : "Overnight Mode: Auto",
                                  symbol: on ? "moon.fill" : "moon") {
                Settings.shared.gateAway = Settings.shared.gateAway == "on" ? "auto" : "on"
                Task { await Store.shared.syncGateConfig() }
            })
            menu.addItem(.separator())
        }

        if Updater.available {
            menu.addItem(makeItem(Updater.shared.menuTitle) { AppDelegate.current?.checkForUpdates() ?? Updater.check() })
        }
        for u in Onboarding.shared.updates {
            let busy = Onboarding.shared.isUpdating(u)
            let title = busy ? (u.restart ? "Restarting herdr…" : "Updating \(u.tool.rawValue)…") : u.menuTitle
            let mi = makeItem(title) { Onboarding.shared.perform(u) }
            mi.isEnabled = Onboarding.shared.working == nil
            menu.addItem(mi)
        }
        menu.addItem(.separator())
        menu.addItem(makeItem("Restart reflexd") { actions.restart() })
        menu.addItem(makeItem("Open log") { actions.openLog() })
        menu.addItem(.separator())
        menu.addItem(makeItem("Quit Reflex") { actions.quit() })

        MoreMenuState.isOpen = true
        defer {
            MoreMenuState.isOpen = false
            AppDelegate.current?.noteRailActivity()
        }
        let pt = NSPoint(x: 0, y: view.isFlipped ? view.bounds.maxY + 4 : -4)
        menu.popUp(positioning: nil, at: pt, in: view)
    }
}


/// The edge tab, in its own window that stays where it is: opening the rail
/// at another height fades the tab out here and the rail in there — nothing
/// slides or jumps across the screen.
struct RailTab: View {
    @ObservedObject var store = Store.shared
    @ObservedObject var rail = RailModel.shared
    @ObservedObject var settings = Settings.shared
    @Environment(\.accessibilityReduceMotion) private var reduce

    var body: some View {
        Anchored(y: rail.tabAnchor) {
            ZStack(alignment: .trailing) {
                if !rail.visible && (!Rail.active(store.state.railAgents).isEmpty || !store.starting.isEmpty) && settings.showStrip && !settings.menuBar {
                    tab.transition(.opacity.combined(with: .offset(x: reduce ? 0 : 14)))
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .animation(rail.visible ? Motion.exit : Motion.enter, value: rail.visible)
        .animation(Motion.spring, value: Rail.active(store.state.railAgents).map(\.pane) + store.starting.map { $0.id.uuidString })
    }

    private var tab: some View {
        VStack(spacing: 11) {
            ForEach(Rail.dots(Rail.active(store.state.railAgents), starting: store.starting, limit: Rail.tabLimit)) { row in
                switch row {
                case .agent(let a):
                    AgentGlyph(status: a.status, size: 11, pulse: store.pulses[a.pane] ?? 0, machine: a.machine)
                        .transition(.scale(scale: 0.6).combined(with: .opacity))
                case .starting(let s):
                    AgentGlyph(status: "working", size: 11, machine: s.machine)
                        .transition(.scale(scale: 0.6).combined(with: .opacity))
                case .state(let s, let n):
                    // Many agents: the state, and how many are in it.
                    VStack(spacing: 1) {
                        AgentGlyph(status: s, size: 11)
                        Text(verbatim: "\(n)").font(.system(size: 9, weight: .semibold, design: .rounded))
                            .foregroundStyle(Ink.dim).contentTransition(.numericText(value: Double(n)))
                    }
                    .frame(height: 23)
                    .transition(.opacity)
                }
            }
        }
        .padding(.vertical, 9 + 12)
        .padding(.leading, 8)
        .padding(.trailing, 7)
        .raySurface(EdgeTabShape())
    }

}

/// Beside the column, in its own window: the question card, the agent list,
/// or a hovered dot's pill. Only this animates when it changes.
struct RailSide: View {
    @ObservedObject var store = Store.shared
    @ObservedObject var archive = SessionArchive.shared
    @ObservedObject var rail = RailModel.shared
    @ObservedObject var inbox = InboxModel.shared
    @ObservedObject var desktops = DesktopsModel.shared
    @ObservedObject var pairing = Pairing.shared
    @Environment(\.accessibilityReduceMotion) private var reduce
    var openAgent: (AgentInfo) -> Void
    var openBar: (AgentInfo?) -> Void
    var reveal: (AgentInfo) -> Void

    private var otherSideOpen: Bool { inbox.shown || desktops.shown || pairing.shown }
    private var mode: RailSideMode { Rail.side(rail, store, otherSideOpen: otherSideOpen) }
    private var questions: [ItemInfo] { Rail.questions(store.state.inbox) }

    var body: some View {
        Anchored(y: rail.anchor) {
            ZStack(alignment: .trailing) {
                content
                    // 12 pt to the column; the same vertical margins as the column.
                    .padding(.trailing, 12)
                    .padding(.vertical, 12)
                    .fixedSize()
                    .onGeometryChange(for: CGSize.self) { $0.size } action: { rail.sideSize = $0 }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .animation(mode == .none ? Motion.exit : Motion.enter, value: mode)
        .focusable()
        .focusEffectDisabled()
        .onKeyPress(phases: .down) { Rail.key($0) }
    }

    @ViewBuilder private var content: some View {
        switch mode {
        case .question:
            if let q = Rail.card(rail, store.state.inbox) {
                VStack(spacing: 10) {
                    QuestionCard(item: q, count: questions.count, index: rail.cardIndex,
                                 agent: store.state.agents.first { $0.pane == q.pane },
                                 pending: store.state.pending.first { $0.item == q.id },
                                 openAgent: openAgent,
                                 showAgents: (store.state.agents.isEmpty && store.stopped.isEmpty && store.starting.isEmpty) ? nil : { rail.openAgents() })
                    KeyHint(keys: q.options.map(\.key).filter { $0 != "⇥" })
                }
                .transition(.surface(reduce: reduce))
            }
        case .agents:
            AgentList(agents: store.state.railAgents, pulses: store.pulses, waiting: questions.count,
                      starting: store.starting, background: archive.backgroundSessions, stopped: store.stopped,
                      open: openAgent, ask: { openBar($0) }, reveal: reveal,
                      showQuestion: { rail.panel = .question })
                .transition(.surface(reduce: reduce))
        case .pill(let i, let status, let harness, let label, let word):
            // Level with its dot: the same height as the column, pill at the dot's row.
            VStack(spacing: 0) {
                Color.clear.frame(height: max(0, Rail.dotCenter(i, store.state.railAgents, starting: store.starting) - 13))
                StatusPill(status: status, harness: harness, label: label, word: word).fixedSize().frame(height: 26)
                Spacer(minLength: 0)
            }
            .frame(height: max(26, rail.columnSize.height - 24), alignment: .top)
            .transition(.asymmetric(
                insertion: .modifier(active: SurfaceFX(opacity: 0, scale: 0.96, y: 0, blur: 3), identity: SurfaceFX(opacity: 1, scale: 1, y: 0, blur: 0))
                    .combined(with: .offset(x: reduce ? 0 : 6)),
                removal: .opacity.animation(Motion.exit)))
            .animation(Motion.swap, value: i)
        case .none:
            Color.clear.frame(width: 0, height: 0)
        }
    }
}

/// getone-style: hovering a dot names its state beside it.
private struct StatusPill: View {
    var status: String
    var harness: String? = nil
    var label: String
    var word: String

    static func word(_ status: String) -> String {
        switch status {
        case "working": return "Working"
        case "blocked": return "Needs you"
        case "done": return "Done"
        case "stopped": return "Stopped"
        default: return "Idle"
        }
    }

    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(Tone.of(status)).frame(width: 6, height: 6)
            if let harness, !harness.isEmpty {
                HarnessLogo(harness: harness, size: 12, tile: false)
            }
            Text(label).foregroundStyle(Ink.dim)
            Text(word).foregroundStyle(Ink.text)
        }
        .font(.system(size: 12, weight: .medium))
        .lineLimit(1)
        .padding(.horizontal, 10).padding(.vertical, 6)
        .raySurface(Capsule())
    }
}

// MARK: - Agents at a glance

/// Every agent, grouped by project: what it is doing, and one click to its
/// terminal, a message, or herdr.
/// The open list's rows, kept where they are while it's open: a poll sorting
/// again by state or recency, or briefly missing a session (a machine slow
/// to answer), would move rows under the pointer. A session's row updates in
/// place; a new one goes at the end of its group; one that's gone stays a few
/// seconds, dimmed, then goes. Sorted afresh each time the list opens.
/// An agent another listed agent started (`hc run` in its terminal) is no row
/// of its own in a group: it sits under the agent that started it, after
/// that agent's earlier ones; once that agent is gone it stays where it is.
struct SteadyRows {
    /// One project's agents (a header), or `folder` nil: the one-agent ones.
    struct Group: Equatable {
        var folder: String?
        var panes: [String]
    }
    private(set) var groups: [Group] = []
    private(set) var info: [String: AgentInfo] = [:]
    private(set) var goneAt: [String: Date] = [:]
    static let grace: TimeInterval = 6
    /// Deeper than this, a row is indented no further.
    static let deepest = 3

    var isEmpty: Bool { groups.isEmpty }
    func gone(_ pane: String) -> Bool { goneAt[pane] != nil }

    /// The current parent of `pane`, if listed.
    func parent(of pane: String) -> String? {
        guard let p = info[pane]?.parent, !p.isEmpty, p != pane, info[p] != nil else { return nil }
        return p
    }

    /// How many of `pane`'s starters, one above the other, are among `shown`:
    /// how far in its row goes.
    func depth(_ pane: String, among shown: Set<String>) -> Int {
        var d = 0, p = pane, seen: Set<String> = [pane]
        while d < Self.deepest, let up = parent(of: p), shown.contains(up), seen.insert(up).inserted { d += 1; p = up }
        return d
    }

    /// Whether `pane` is `top` or was started, at some remove, by it.
    private func under(_ pane: String, _ top: String) -> Bool {
        var p = pane, seen: Set<String> = []
        while seen.insert(p).inserted {
            if p == top { return true }
            guard let up = parent(of: p) else { return false }
            p = up
        }
        return false
    }

    // A terminal's creation time survives focus, new messages and reconnects.
    // Machine-qualified panes break ties and keep older servers deterministic.
    private static func newestFirst(_ a: AgentInfo, _ b: AgentInfo) -> Bool {
        let left = a.createdAtMs ?? 0, right = b.createdAtMs ?? 0
        return left != right ? left > right : a.pane < b.pane
    }

    /// Each pane followed by those it started (theirs after each), in `order`.
    private func nest(_ panes: [String], _ order: [String], placed: inout Set<String>) -> [String] {
        var out: [String] = []
        func put(_ p: String) {
            guard placed.insert(p).inserted else { return }
            out.append(p)
            for c in order where parent(of: c) == p { put(c) }
        }
        panes.forEach(put)
        return out
    }

    @MainActor mutating func update(_ agents: [AgentInfo], folder: (AgentInfo) -> String,
                                    closed: Set<String> = [], now: Date = Date()) {
        var fresh: [String: AgentInfo] = [:]
        for a in agents where fresh[a.pane] == nil { fresh[a.pane] = a }
        // Moving an existing row can change both its group and its subtree.
        let moved = fresh.contains { pane, agent in
            if let old = info[pane] { return old.parent != agent.parent }
            return false
        }
        guard !groups.isEmpty && !moved else {
            // Rebuild once on open. Keep rows stationary during live updates.
            info = fresh
            goneAt = [:]
            let order = fresh.values.sorted(by: Self.newestFirst).map(\.pane)
            let tops = order.filter { parent(of: $0) == nil }.compactMap { fresh[$0] }
            var folders: [String] = []
            var by: [String: [String]] = [:]
            for a in tops {
                let f = folder(a)
                if by[f] == nil { folders.append(f) }
                by[f, default: []].append(a.pane)
            }
            var placed: Set<String> = []
            groups = folders.filter { (by[$0]?.count ?? 0) > 1 }.map { Group(folder: $0, panes: nest(by[$0] ?? [], order, placed: &placed)) }
            var singles = nest(tops.filter { by[folder($0)]?.count == 1 }.map(\.pane), order, placed: &placed)
            // Agents that started each other in a ring: none is under another.
            singles += order.filter { !placed.contains($0) }
            if !singles.isEmpty { groups.append(Group(folder: nil, panes: singles)) }
            return
        }
        let known = Set(groups.flatMap(\.panes))
        for (p, a) in fresh { info[p] = a; goneAt[p] = nil }
        // Intentionally closed (or confirmed ended) panes leave immediately;
        // unexpectedly missing ones stay dimmed for `grace` so a poll blip
        // never shifts rows under the pointer.
        let removedNow = known.filter { fresh[$0] == nil && closed.contains($0) }
        for p in known where fresh[p] == nil && !removedNow.contains(p) && goneAt[p] == nil { goneAt[p] = now }
        let expired = Set(goneAt.filter { now.timeIntervalSince($0.value) > Self.grace }.keys).union(removedNow)
        if !expired.isEmpty {
            for i in groups.indices { groups[i].panes.removeAll { expired.contains($0) } }
            groups.removeAll { $0.panes.isEmpty }
            for p in expired { info[p] = nil; goneAt[p] = nil }
        }
        // New ones: into their group, else at the end; one another agent
        // started, under it (after its earlier ones) once that one is placed.
        var placed = known.subtracting(expired)
        func join(_ a: AgentInfo) {
            let f = folder(a)
            if let i = groups.firstIndex(where: { $0.folder == f }) {
                groups[i].panes.append(a.pane)
            } else if let i = groups.firstIndex(where: { $0.folder == nil }) {
                groups[i].panes.append(a.pane)
            } else {
                groups.append(Group(folder: nil, panes: [a.pane]))
            }
            placed.insert(a.pane)
        }
        let new = agents.filter { !known.contains($0.pane) }.sorted(by: Self.newestFirst)
        for a in new where parent(of: a.pane) == nil && !placed.contains(a.pane) { join(a) }
        var waiting = new.filter { parent(of: $0.pane) != nil }
        while !waiting.isEmpty {
            let before = waiting.count
            waiting = waiting.filter { a in
                guard !placed.contains(a.pane) else { return false }
                guard let up = parent(of: a.pane), placed.contains(up),
                      let g = groups.firstIndex(where: { $0.panes.contains(up) }),
                      let i = groups[g].panes.firstIndex(of: up) else { return true }
                var at = i + 1
                while at < groups[g].panes.count, under(groups[g].panes[at], up) { at += 1 }
                groups[g].panes.insert(a.pane, at: at)
                placed.insert(a.pane)
                return false
            }
            if waiting.count == before { break }
        }
        // (Started by each other in a ring: none is under another.)
        for a in waiting where !placed.contains(a.pane) { join(a) }
    }
}

struct AgentList: View {
    var agents: [AgentInfo]
    var pulses: [String: Int]
    var waiting: Int
    /// Sessions currently waking a sandbox or starting up (optimistic rows).
    var starting: [StartingSession] = []
    /// `claude --bg` sessions, running or stopped: one click brings them here.
    var background: [PastSession] = []
    /// Agents the core lost (a restart): one click brings each back.
    var stopped: [StoppedInfo] = []
    var open: (AgentInfo) -> Void
    var ask: (AgentInfo) -> Void
    var reveal: (AgentInfo) -> Void
    var showQuestion: () -> Void
    @State private var rowsHeight: CGFloat = 0
    /// The rows as they were laid out when the list opened (see SteadyRows).
    @State private var steady = SteadyRows()
    @ObservedObject private var rail = RailModel.shared
    private var query: String { rail.filter }

    /// Whether the chips and what you typed keep this agent.
    private func passes(_ a: AgentInfo) -> Bool {
        if let s = rail.stateFilter, Rail.norm(a.status) != s { return false }
        let q = query.trimmingCharacters(in: .whitespaces)
        return q.isEmpty || [a.title, a.folder, a.kind, a.status, a.machine].contains { $0.localizedCaseInsensitiveContains(q) }
    }

    /// The steady rows for these agents (the list's own, or laid out now
    /// for its first frame).
    private func layout(_ agents: [AgentInfo]) -> SteadyRows {
        var s = steady
        if s.isEmpty { s.update(agents, folder: AgentList.folder(in: AgentList.projects(of: agents))) }
        return s
    }

    /// The folder an agent is listed under, given the projects.
    static func folder(in projects: [String: String]) -> (AgentInfo) -> String {
        { a in ((projects[a.cwd] ?? a.cwd) as NSString).lastPathComponent }
    }

    /// The starting ones shown: all, or those the filter keeps.
    private var startingShown: [StartingSession] {
        guard rail.stateFilter == nil || rail.stateFilter == "working" else { return [] }
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return starting }
        return starting.filter { s in [s.title, s.folder, s.kind, s.stage, "starting", s.machine].contains { $0.localizedCaseInsensitiveContains(q) } }
    }

    /// The stopped ones shown: all, or those the filter keeps (a state other
    /// than "stopped" hides them).
    private var stoppedShown: [StoppedInfo] {
        guard rail.stateFilter == nil || rail.stateFilter == "stopped" else { return [] }
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return stopped }
        return stopped.filter { s in [s.title, s.folder, s.kind, "stopped", s.machine].contains { $0.localizedCaseInsensitiveContains(q) } }
    }

    private func header(_ title: String) -> some View {
        Text(title.uppercased())
            .font(.system(size: 9.5, weight: .semibold)).tracking(0.8)
            .foregroundStyle(Ink.dim.opacity(0.75))
            .lineLimit(1)
            .padding(.horizontal, 12).padding(.top, 6).padding(.bottom, 1)
    }

    /// States present, with counts: the chips that narrow the list.
    private var chips: [(String, Int)] {
        Rail.states.compactMap { s in
            let n = agents.filter { Rail.norm($0.status) == s }.count
            return n > 0 ? (s, n) : nil
        }
    }

    private func chip(_ label: String, _ on: Bool, _ tint: Color?, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 4) {
                if let tint { Circle().fill(tint).frame(width: 5, height: 5) }
                Text(label)
            }
            .font(.system(size: 10.5, weight: .medium))
            .foregroundStyle(on ? Ink.text : Ink.dim)
            .padding(.horizontal, 7).padding(.vertical, 3)
            .background(Color.primary.opacity(on ? 0.14 : 0.05), in: Capsule())
            .fixedSize()
        }
        .buttonStyle(Pressable())
    }

    /// Home and your project roots (and what is above them) hold projects;
    /// an agent working there is not the project of everything below it.
    private static func holdsProjects(_ path: String) -> Bool {
        ([NSHomeDirectory()] + Settings.shared.rootList.map { ($0 as NSString).expandingTildeInPath })
            .contains { $0 == path || $0.hasPrefix(path + "/") }
    }

    /// Each agent's folder → the folder it is listed under: its own, or the
    /// outermost folder above it that another agent is working in, so a
    /// project's sub-folders stay with the project.
    private var projects: [String: String] { AgentList.projects(of: agents) }

    static func projects(of agents: [AgentInfo]) -> [String: String] {
        let cwds = Set(agents.map(\.cwd))
        let tops = cwds.filter { !AgentList.holdsProjects($0) }
        return Dictionary(uniqueKeysWithValues: cwds.map { c in
            (c, tops.filter { c.hasPrefix($0 + "/") }.min { $0.count < $1.count } ?? c)
        })
    }

    /// Where in its project an agent is, when not at its top ("coralbricks-web").
    private func inside(_ a: AgentInfo, _ projects: [String: String]) -> String? {
        guard let p = projects[a.cwd], p != a.cwd else { return nil }
        return String(a.cwd.dropFirst(p.count + 1))
    }


    private var summary: String {
        let w = agents.filter { $0.status == "working" }.count
        let b = agents.filter { $0.status == "blocked" }.count
        var parts: [String] = []
        if !agents.isEmpty {
            parts.append(agents.count == 1 ? "1 agent" : "\(agents.count) agents")
        } else if starting.isEmpty {
            parts.append("No agents running")
        }
        if !starting.isEmpty { parts.append("\(starting.count) starting") }
        if w > 0 { parts.append("\(w) working") }
        if b > 0 { parts.append("\(b) waiting") }
        if !stopped.isEmpty { parts.append("\(stopped.count) stopped") }
        return parts.joined(separator: " · ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                Text(summary).font(.system(size: 11, weight: .medium)).foregroundStyle(Ink.dim)
                    .contentTransition(.numericText())
                    .lineLimit(1)
                Spacer(minLength: 4)
                if waiting > 0 {
                    Button(action: showQuestion) {
                        HStack(spacing: 4) {
                            Circle().fill(Tone.blocked).frame(width: 5, height: 5)
                            Text(waiting == 1 ? "1 question" : "\(waiting) questions")
                            Image(systemName: "chevron.right").font(.system(size: 7, weight: .bold))
                        }
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(Ink.text)
                        .padding(.horizontal, 7).padding(.vertical, 3)
                        .background(Tone.blocked.opacity(0.18), in: Capsule())
                    }
                    .buttonStyle(Pressable())
                    .fixedSize()
                }
            }
            .padding(.horizontal, 12).padding(.top, 9).padding(.bottom, 3)

            // Many agents: narrow by state.
            if agents.count > Rail.dotLimit {
                HStack(spacing: 4) {
                    chip("All \(agents.count)", rail.stateFilter == nil, nil) { withAnimation(Motion.swap) { rail.stateFilter = nil } }
                    ForEach(chips, id: \.0) { s, n in
                        chip("\(StatusPill.word(s)) \(n)", rail.stateFilter == s, Tone.of(s)) {
                            withAnimation(Motion.swap) { rail.stateFilter = rail.stateFilter == s ? nil : s }
                        }
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 10).padding(.bottom, 4)
            }
            // Type while the pointer is on the list to filter it (no field to
            // click): the field shows only what you've typed, and goes once
            // ⌫ or esc empties it.
            if !query.isEmpty {
                HStack(spacing: 5) {
                    Image(systemName: "magnifyingglass").font(.system(size: 10, weight: .medium)).foregroundStyle(Ink.dim)
                    Text(query).foregroundStyle(Ink.text)
                    Text("· esc to clear").foregroundStyle(Ink.dim)
                    Spacer(minLength: 0)
                }
                .font(.system(size: 11.5))
                .lineLimit(1)
                .padding(.horizontal, 8).padding(.vertical, 4)
                .background(Color.primary.opacity(0.07), in: Capsule())
                .padding(.horizontal, 8).padding(.bottom, 3)
            }

            let projects = self.projects
            let rows = layout(agents)
            let groups = visible(rows)
            ScrollView {
                // Every agent, in one scroll. Up to `eager` rows they are built
                // when the list opens, so scrolling only moves what's drawn;
                // past it, as they come into view, so a long list costs only
                // what's on screen.
                Group {
                    if startingShown.count + groups.reduce(0, { $0 + $1.1.count }) + stoppedShown.count + background.count <= AgentList.eager {
                        VStack(alignment: .leading, spacing: 0) { self.rows(projects, groups, rows) }
                    } else {
                        LazyVStack(alignment: .leading, spacing: 0) { self.rows(projects, groups, rows) }
                    }
                }
                .padding(.horizontal, 4).padding(.top, (!startingShown.isEmpty || groups.contains { $0.0 != nil }) ? 0 : 3).padding(.bottom, 6)
                // Only up to the tallest the list gets: past it, scrolling (and
                // a lazy stack's estimates as rows come into view) changes
                // nothing here, so the list isn't redrawn while it scrolls.
                .onGeometryChange(for: CGFloat.self) { min($0.size.height, AgentList.tallest) } action: { h in
                    // A chip or the filter changes how many rows there are:
                    // the list grows or shrinks to fit, rather than jumping.
                    if rowsHeight == 0 { rowsHeight = h } else { withAnimation(Motion.swap) { rowsHeight = h } }
                }
            }
            .scrollIndicators(.never)
            .scrollBounceBehavior(.basedOnSize)
            // As tall as the rows, up to a point; then it scrolls.
            .frame(height: min(max(rowsHeight, 30), AgentList.tallest))
        }
        .frame(width: width)
        .raySurface(RoundedRectangle(cornerRadius: 16, style: .continuous))
        // Laid out when it opens; each poll after updates the rows in place.
        .onAppear { keep(agents) }
        .onReceive(Store.shared.$state) { keep($0.railAgents) }
    }

    private func keep(_ agents: [AgentInfo]) {
        var next = steady
        next.update(agents, folder: AgentList.folder(in: AgentList.projects(of: agents)), closed: Store.shared.closingPanes)
        guard next.groups != steady.groups || next.info != steady.info || next.goneAt != steady.goneAt else { return }
        // (Rows coming and going ease; ones already there don't move.)
        if next.groups != steady.groups { withAnimation(Motion.swap) { steady = next } } else { steady = next }
    }

    /// Rows built at once when the list opens; past this, as they scroll in.
    static let eager = 120
    /// The list's height before it scrolls.
    static let tallest: CGFloat = 520

    /// A project gets a header only when it holds two or more agents;
    /// one-agent projects stay a flat list that names each folder — under
    /// "Other" only when real groups are above.
    /// The steady groups, each narrowed to what the chips and typing keep.
    private func visible(_ rows: SteadyRows) -> [(String?, [AgentInfo])] {
        rows.groups.map { g in (g.folder, g.panes.compactMap { rows.info[$0] }.filter(passes)) }.filter { !$0.1.isEmpty }
    }

    /// A row; one whose session has gone fades and can't be clicked. One an
    /// agent shown above started is indented under it.
    private func row(_ a: AgentInfo, _ place: String, _ rows: SteadyRows, among shown: Set<String>) -> some View {
        let gone = rows.gone(a.pane)
        return AgentRow(agent: a, pulse: pulses[a.pane] ?? 0, place: place,
                        depth: rows.depth(a.pane, among: shown),
                        startedBy: rows.parent(of: a.pane).flatMap { rows.info[$0] }.map(AgentRow.title),
                        open: { open(a) }, ask: { ask(a) }, reveal: { reveal(a) })
            .opacity(gone ? 0.4 : 1)
            .allowsHitTesting(!gone)
            .animation(Motion.swap, value: gone)
    }

    @ViewBuilder private func rows(_ projects: [String: String], _ groups: [(String?, [AgentInfo])], _ rows: SteadyRows) -> some View {
        let multi = groups.compactMap { g in g.0.map { ($0, g.1) } }
        let singles = groups.first { $0.0 == nil }?.1 ?? []
        if !startingShown.isEmpty {
            header("Starting")
            ForEach(startingShown) { s in StartingRow(session: s) }
        }
        ForEach(multi, id: \.0) { folder, list in
            header(folder)
            // Its folder always shows: where in the project it is, or the
            // project's own folder (the header is a group, not a place).
            let shown = Set(list.map(\.pane))
            ForEach(list) { a in row(a, inside(a, projects) ?? a.folder, rows, among: shown) }
        }
        if !singles.isEmpty {
            if !multi.isEmpty { header("Other") }
            let shown = Set(singles.map(\.pane))
            ForEach(singles) { a in row(a, a.folder, rows, among: shown) }
        }
        if !stoppedShown.isEmpty {
            header("Stopped")
            ForEach(stoppedShown) { s in StoppedRow(stopped: s) }
        }
        if !background.isEmpty && query.isEmpty {
            header("Background")
            ForEach(background) { p in BackgroundRow(session: p) }
        }
    }

    /// As wide as its longest line needs, from 340 to 480 pt. Measured over
    /// every agent, not the filtered ones, so a chip never changes it.
    private var width: CGFloat {
        func w(_ s: String, _ size: CGFloat, _ weight: NSFont.Weight = .regular) -> CGFloat {
            ceil((s as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: size, weight: weight)]).width)
        }
        let projects = self.projects
        // Glyph, harness logo, padding and the four actions around a row's two lines.
        let rows = (agents.map { a in
            max(w(AgentRow.title(a), 12, .semibold), w(AgentRow.subtitle(a, inside(a, projects) ?? a.folder), 10.5)) + 160
        } + starting.map { s in
            max(w(s.title, 12, .semibold), w(s.subtitle, 10.5)) + 144
        } + stopped.map { s in
            max(w(s.title_, 12, .semibold), w(StoppedRow.subtitle(s, failed: false), 10.5)) + 144
        }).max() ?? 0
        var top = w(summary, 11, .medium) + 28
        if waiting > 0 { top += w(waiting == 1 ? "1 question" : "\(waiting) questions", 10.5, .medium) + 37 }
        var row = 0.0
        if agents.count > Rail.dotLimit {
            row = w("All \(agents.count)", 10.5, .medium) + 14 + 20
                + chips.map { s, n in w("\(StatusPill.word(s)) \(n)", 10.5, .medium) + 27 }.reduce(0, +)
        }
        return min(480, max(340, rows, top, row))
    }
}

/// A session waking a sandbox or starting right now, shown optimistically until
/// herdr-core reports its real agent pane.
private struct StartingRow: View {
    var session: StartingSession

    var body: some View {
        HStack(spacing: 8) {
            AgentGlyph(status: "working", size: 9, machine: session.machine).frame(width: 12)
            HarnessLogo(harness: session.kind, size: 16, tile: false)
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 5) {
                    Text(session.title).font(.system(size: 12, weight: .semibold)).foregroundStyle(Ink.text).lineLimit(1)
                    ProfileChip(kind: session.kind, profile: session.profile)
                    MachineChip(machine: session.machine)
                }
                Text(session.subtitle).font(.system(size: 10.5)).foregroundStyle(Tone.working).lineLimit(1)
            }
            Spacer(minLength: 4)
            ProgressView().controlSize(.mini)
        }
        .padding(.horizontal, 8).padding(.vertical, 3)
        .help("\(session.kind) in \(Place.short(session.cwd)) — \(session.stage)")
    }
}

/// A `claude --bg` session: running ones attach, stopped ones resume, into a
/// herdr workspace; its terminal opens once it is up.
private struct BackgroundRow: View {
    var session: PastSession
    @State private var hover = false
    @State private var busy = false

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: session.state == .running ? "moon.zzz.fill" : "moon.zzz")
                .font(.system(size: 9.5)).foregroundStyle(session.state == .running ? Tone.working : Ink.dim).frame(width: 12)
            HarnessLogo(harness: session.agent, size: 16, tile: false)
            VStack(alignment: .leading, spacing: 0) {
                Text(session.title).font(.system(size: 12, weight: .semibold)).foregroundStyle(Ink.text).lineLimit(1)
                Text("\(session.agent) · \(session.folder) · " + (session.state == .running ? "running" : "stopped") + " · \(session.ago)")
                    .font(.system(size: 10.5)).foregroundStyle(Ink.dim).lineLimit(1)
            }
            Spacer(minLength: 4)
            if busy { ProgressView().controlSize(.mini) }
            if hover && session.agent == "claude" {
                CloseSessionButton(pane: "", size: 20, tint: Ink.dim, word: "Remove",
                                   help: session.state == .running ? "Stop and delete this background session…" : "Delete this background session…",
                                   confirm: { Sessions.removeBackground(session) })
                    .transition(.opacity)
            }
            Text(session.state == .running ? "Attach" : "Resume")
                .font(.system(size: 10.5, weight: .medium)).foregroundStyle(Ink.text)
                .padding(.horizontal, 7).padding(.vertical, 2)
                .background(Color.primary.opacity(hover ? 0.14 : 0.08), in: Capsule())
                .opacity(hover ? 1 : 0.6)
        }
        .padding(.horizontal, 8).padding(.vertical, 3)
        .background(hover ? Color.primary.opacity(0.08) : .clear, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .contentShape(Rectangle())
        .onTapGesture {
            guard !busy else { return }
            busy = true
            Task {
                _ = try? await Sessions.resume(session, open: true)
                busy = false
            }
        }
        .onHover { h in withAnimation(Motion.micro) { hover = h } }
        .help(session.state == .running ? "Attach to it in herdr" : "Resume it in herdr")
    }
}

/// An agent herdr-core lost (a restart, a crash): Resume brings its session
/// back in a new terminal, which opens once it is up, and forgets this one;
/// × (twice) only forgets it.
private struct StoppedRow: View {
    var stopped: StoppedInfo
    @State private var hover = false
    @State private var busy = false
    @State private var failed = false

    static func subtitle(_ s: StoppedInfo, failed: Bool) -> String {
        [s.kind, s.folder, failed ? "couldn't resume it" : s.line].joined(separator: " · ")
    }

    var body: some View {
        HStack(spacing: 8) {
            AgentGlyph(status: "stopped", size: 9, machine: stopped.machine).frame(width: 12)
            HarnessLogo(harness: stopped.kind, size: 16, tile: false, templateColor: Ink.dim).opacity(0.65)
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 5) {
                    Text(stopped.title_).font(.system(size: 12, weight: .semibold)).foregroundStyle(Ink.dim).lineLimit(1)
                    ProfileChip(kind: stopped.kind, profile: stopped.profile)
                    MachineChip(machine: stopped.machine)
                }
                Text(StoppedRow.subtitle(stopped, failed: failed)).font(.system(size: 10.5)).foregroundStyle(Ink.dim).lineLimit(1)
            }
            Spacer(minLength: 4)
            if busy { ProgressView().controlSize(.mini) }
            if hover && !busy {
                CloseSessionButton(pane: stopped.pane, size: 20, tint: Ink.dim, word: "Dismiss",
                                   help: "Forget this stopped agent (its conversation stays)…",
                                   confirm: { Sessions.dismiss(stopped) })
                    .transition(.opacity)
            }
            Text("Resume")
                .font(.system(size: 10.5, weight: .medium)).foregroundStyle(Ink.text)
                .padding(.horizontal, 7).padding(.vertical, 2)
                .background(Color.primary.opacity(hover ? 0.14 : 0.08), in: Capsule())
                .opacity(hover ? 1 : 0.6)
        }
        .padding(.horizontal, 8).padding(.vertical, 3)
        .background(hover ? Color.primary.opacity(0.08) : .clear, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .contentShape(Rectangle())
        .onTapGesture {
            guard !busy else { return }
            busy = true
            failed = false
            Task {
                do { try await Sessions.resume(stopped) } catch { failed = true }
                busy = false
            }
        }
        .onHover { h in withAnimation(Motion.micro) { hover = h } }
        .help(stopped.session.isEmpty
              ? "Resume \(stopped.kind)'s latest session in \(Place.short(stopped.place))"
              : "Resume this session in a new terminal")
    }
}

/// One line of title, one of state — about 30 pt, so dozens fit.
private struct AgentRow: View {
    var agent: AgentInfo
    var pulse: Int
    /// Named under the title: the folder, or where in its project it is.
    var place: String?
    /// How many agents above started this one, one under the other.
    var depth: Int = 0
    /// The title of the agent that started it, if listed.
    var startedBy: String? = nil
    var open: () -> Void
    var ask: () -> Void
    var reveal: () -> Void
    @State private var hover = false

    private var title: String { AgentRow.title(agent) }
    private var subtitle: String { AgentRow.subtitle(agent, place) }

    static func title(_ agent: AgentInfo) -> String { agent.title.isEmpty ? agent.label : agent.title }

    static func subtitle(_ agent: AgentInfo, _ place: String?) -> String {
        let state: String
        switch agent.status {
        case "working": state = "working"
        case "blocked": state = "needs you"
        case "done": state = "done, unread"
        default: state = "idle"
        }
        return ([agent.kind] + (place.map { [$0] } ?? []) + [state]).joined(separator: " · ")
    }

    var body: some View {
        HStack(spacing: 8) {
            if depth > 0 {
                // Under the agent that started it: a corner from its line.
                Image(systemName: "arrow.turn.down.right")
                    .font(.system(size: 8.5, weight: .medium)).foregroundStyle(Ink.dim.opacity(0.7))
                    .frame(width: 10)
                    .padding(.leading, CGFloat(depth - 1) * 16 + 2)
            }
            AgentGlyph(status: agent.status, size: 9, pulse: pulse, machine: agent.machine).frame(width: 12)
            HarnessLogo(harness: agent.kind, size: 16, tile: false)
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 5) {
                    Text(title).font(.system(size: 12, weight: .semibold)).foregroundStyle(Ink.text).lineLimit(1)
                    ProfileChip(kind: agent.kind, profile: agent.profile)
                    MachineChip(machine: agent.machine)
                }
                Text(subtitle).font(.system(size: 10.5)).foregroundStyle(Ink.dim).lineLimit(1)
            }
            Spacer(minLength: 4)
            HStack(spacing: 0) {
                action("terminal", "Open terminal", open)
                action("sparkle", "Message this agent", ask)
                OpenInAction(agent: agent)
                CloseSessionButton(pane: agent.pane)
            }
            .opacity(hover ? 1 : 0.45)
        }
        .padding(.horizontal, 8).padding(.vertical, 3)
        .background(hover ? Color.primary.opacity(0.08) : .clear, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .contentShape(Rectangle())
        .onTapGesture(perform: open)
        .onHover { h in withAnimation(Motion.micro) { hover = h } }
        .contextMenu { OpenInItems(agent: agent, pane: agent.pane) }
        .help("\(agent.kind) in \(agent.place)" + (startedBy.map { ", parent \($0)" } ?? ""))
    }

    private func action(_ symbol: String, _ help: String, _ run: @escaping () -> Void) -> some View {
        Button(action: run) {
            Image(systemName: symbol).font(.system(size: 10.5, weight: .medium)).foregroundStyle(Ink.text)
                .frame(width: 22, height: 22)
                .contentShape(Rectangle())
        }
        .buttonStyle(Pressable())
        .help(help)
    }
}


/// The row's "Open in": a click opens where you last chose; holding it (or
/// the row's context menu) lists herdr, Finder, terminals and editors.
private struct OpenInAction: View {
    var agent: AgentInfo
    @ObservedObject private var settings = Settings.shared

    var body: some View {
        let pref = OpenIn.preferred
        let t: OpenTarget = {
            if pref.kind == .herdrApp { return HerdrCore.isCore(agent.pane) ? pref : OpenIn.herdr }
            return agent.remote ? OpenIn.herdr : pref
        }()
        Menu {
            OpenInItems(agent: agent, pane: agent.pane)
        } label: {
            if t.kind == .herdr {
                Image(systemName: "arrow.up.forward.app").font(.system(size: 10.5, weight: .medium)).foregroundStyle(Ink.text)
            } else if t.kind == .herdrApp && t.app == nil {
                Image(systemName: "macwindow").font(.system(size: 10.5, weight: .medium)).foregroundStyle(Ink.text)
            } else {
                Image(nsImage: OpenIn.icon(t))
            }
        } primaryAction: {
            OpenIn.open(t, agent: agent, pane: agent.pane)
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .frame(width: 22, height: 22)
        .help(t.kind == .herdr
            ? (HerdrCore.isCore(agent.pane) ? "Open its terminal (hold for more)" : "Show in herdr (hold for more)")
            : (t.kind == .herdrApp ? "Open in herdr-app (hold for more)" : "Open \(agent.folder) in \(t.name) (hold for more)"))
        .id(settings.openIn)
    }
}

// MARK: - Question card

/// The line just above the active question's options: usually the question itself.
func questionLine(_ body: String) -> String? {
    let lines = body.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    let marked = lines.lastIndex(where: { $0.range(of: #"^[❯>›▶●]\s*1[.)]\s"#, options: .regularExpression) != nil })
    let numbered = marked ?? lines.lastIndex(where: { $0.range(of: #"^1[.)]\s"#, options: .regularExpression) != nil })
    let anchor = numbered ?? lines.lastIndex(where: { $0.range(of: #"^[❯>›▶]\s+\S"#, options: .regularExpression) != nil })
    guard let first = anchor else { return lines.last }
    return first > 0 ? lines[first - 1] : nil
}

struct QuestionCard: View {
    var item: ItemInfo
    var count: Int
    var index: Int
    var agent: AgentInfo?
    var pending: PendingInfo?
    var openAgent: (AgentInfo) -> Void
    var showAgents: (() -> Void)?
    @State private var hoverKey: String?
    @ObservedObject private var asks = Asks.shared
    @State private var screenPrompt: ScreenPrompt?
    @ObservedObject private var lifetime = BoatLifetime.shared
    /// The command or plan, all of it.
    @State private var expanded = false
    @State private var codeHeight: CGFloat = 0

    /// What the agent's session file or active prompt screen says it is asking (see Asks).
    private var ask: AskDetail? {
        guard item.kind != "route", !item.options.isEmpty else { return nil }
        return asks.ask(for: item) ?? screenPrompt?.detail(for: item)
    }

    private var title: String {
        if item.kind == "route" { return "Where should this go?" }
        if let t = agent?.title, !t.isEmpty { return t }
        return "Needs you"
    }

    private var question: String {
        item.kind == "route" ? item.body : (ask?.question ?? questionLine(item.body) ?? "Waiting for your answer")
    }

    /// Wider when there is more to read than a short question and its choices.
    private var width: CGFloat {
        guard let a = ask else { return 340 }
        return a.code != nil || a.question.count > 90 || a.choices.values.contains { $0.detail != nil } ? 420 : 340
    }

    private func choice(_ o: OptionInfo) -> AskChoice { ask?.choices[o.key] ?? AskChoice(label: o.label.bare) }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Text(title).font(.system(size: 15, weight: .semibold)).foregroundStyle(Ink.text).lineLimit(1)
                Spacer()
                if count > 1 {
                    HStack(spacing: 4) {
                        ForEach(0..<min(count, 5), id: \.self) { i in
                            Capsule().fill(i == index ? Tone.working : Color.primary.opacity(0.25))
                                .frame(width: i == index ? 14 : 5, height: 5)
                        }
                    }
                    .onTapGesture { RailModel.shared.cardIndex = (index + 1) % count }
                    .help("⇥ next question")
                }
                if let showAgents {
                    Button(action: showAgents) {
                        Image(systemName: "list.bullet").font(.system(size: 11, weight: .semibold)).foregroundStyle(Ink.dim)
                    }
                    .buttonStyle(.plain)
                    .help("All agents")
                }
                Button {
                    Store.shared.dismiss([item.id])
                } label: {
                    Image(systemName: "xmark").font(.system(size: 11, weight: .semibold)).foregroundStyle(Ink.dim)
                }
                .buttonStyle(.plain)
                .help("Clear")
            }
            HStack(spacing: 10) {
                if let harness = HarnessLogo.harness(for: item, agent: agent) {
                    HarnessLogo(harness: harness, size: 26)
                        .overlay(alignment: .bottomTrailing) {
                            Circle()
                                .fill(Tone.blocked)
                                .frame(width: 8, height: 8)
                                .overlay(Circle().strokeBorder(.background, lineWidth: 1.5))
                                .offset(x: 2, y: 2)
                        }
                } else {
                    AgentGlyph(status: item.kind == "route" ? "working" : "blocked", size: 14)
                        .frame(width: 26, height: 26)
                        .background(Color.primary.opacity(0.07), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                }
                VStack(alignment: .leading, spacing: 1) {
                    Text(item.agent).font(.system(size: 13, weight: .semibold)).foregroundStyle(Ink.text)
                    let m = Machines.machine(of: item.pane)
                    let sub: String = {
                        if item.kind == "route" { return "Pick where your request goes" }
                        if !m.isEmpty, lifetime.resuming.contains(m) { return "Resuming \(m)…" }
                        if !m.isEmpty, lifetime.isDown(m) { return "\(m) paused · answering or opening resumes it" }
                        if item.body.hasSuffix("Draft focused · answering will stash it") { return "Draft focused · answering will stash it" }
                        return "Waiting for your answer · \(agent.map { $0.remote ? "\($0.folder) on \($0.machine)" : $0.folder } ?? "")"
                    }()
                    Text(sub)
                        .font(.system(size: 11.5)).foregroundStyle(Ink.dim)
                }
            }
            if ask?.header != nil || ask?.step != nil {
                HStack(spacing: 6) {
                    if let h = ask?.header {
                        Text(h).font(.system(size: 10.5, weight: .semibold)).foregroundStyle(Ink.text)
                            .padding(.horizontal, 7).padding(.vertical, 2)
                            .background(Color.primary.opacity(0.1), in: Capsule())
                    }
                    if let s = ask?.step {
                        Text("Question \(s.n) of \(s.of)").font(.system(size: 10.5)).foregroundStyle(Ink.dim)
                    }
                }
                .padding(.bottom, -6)
            }
            Text(question).font(.system(size: 14, weight: .semibold)).foregroundStyle(Ink.text)
                .lineLimit(10).fixedSize(horizontal: false, vertical: true)
            if let code = ask?.code { codeBlock(code, note: ask?.note) }
            VStack(spacing: 6) {
                ForEach(item.options) { o in
                    Button {
                        Store.shared.answer(item: item, key: o.key)
                    } label: {
                        HStack(spacing: 10) {
                            Text(o.key).font(.system(size: 10.5, weight: .semibold, design: .rounded))
                                .foregroundStyle(Ink.dim)
                                .frame(width: 18, height: 18)
                                .background(Ink.hover, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                            let c = choice(o)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(c.label).font(.system(size: 13)).foregroundStyle(Ink.text)
                                    .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                                if let d = c.detail {
                                    Text(d).font(.system(size: 11.5)).foregroundStyle(Ink.dim)
                                        .lineLimit(3).fixedSize(horizontal: false, vertical: true)
                                }
                                if c.preview {
                                    Label("Preview in terminal", systemImage: "rectangle.on.rectangle")
                                        .font(.system(size: 10.5, weight: .medium)).foregroundStyle(Ink.dim)
                                        .padding(.top, 2)
                                }
                            }
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .padding(.horizontal, 10).padding(.vertical, 9)
                        .background(Color.primary.opacity(hoverKey == o.key ? 0.12 : 0.06), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(Ink.line))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(Pressable())
                    .onHover { h in hoverKey = h ? o.key : (hoverKey == o.key ? nil : hoverKey) }
                    .help(choice(o).label == o.label.bare ? "" : o.label.bare)
                    .disabled(pending != nil)
                    .opacity(pending != nil ? 0.5 : 1)
                }
            }
            if let p = pending {
                Label(p.label.bare, systemImage: "arrow.turn.down.right")
                    .font(.system(size: 11.5)).foregroundStyle(Ink.dim).lineLimit(1)
                    .transition(.blurSwap)
            }
            if let a = agent {
                Button { openAgent(a) } label: {
                    Label(item.options.isEmpty ? "Answer in terminal" : "Open terminal", systemImage: "terminal").font(.system(size: 11.5)).foregroundStyle(Ink.dim)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(16)
        .frame(width: width)
        .raySurface(RoundedRectangle(cornerRadius: 20, style: .continuous))
        .animation(Motion.enter, value: pending?.id)
        .animation(Motion.swap, value: ask)
        .task(id: item) {
            guard asks.ask(for: item) == nil else { return }
            let parsed = await Blocking.run { [item] in ScreenPrompt(item) }
            guard !Task.isCancelled else { return }
            screenPrompt = parsed
        }
        .task(id: item) { await asks.load(item, agent: agent) }
        .onChange(of: item.pane) { expanded = false }
    }

    /// The command, plan or file, a few lines of it until you ask for all.
    private func codeBlock(_ code: String, note: String?) -> some View {
        let long = code.count > 160 || code.filter { $0 == "\n" }.count > 2
        let text = Text(code).font(.system(size: 11, design: .monospaced)).foregroundStyle(Ink.text)
            .frame(maxWidth: .infinity, alignment: .leading)
        return VStack(alignment: .leading, spacing: 6) {
            if expanded {
                ScrollView {
                    text.textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { codeHeight = $0 }
                }
                .scrollIndicators(.automatic)
                .frame(height: min(max(codeHeight, 14), 220))
            } else {
                text.lineLimit(3).truncationMode(.tail)
            }
            if long || note != nil {
                HStack(spacing: 6) {
                    if let note { Text(note).foregroundStyle(Ink.dim) }
                    Spacer(minLength: 0)
                    if long {
                        Button(expanded ? "Less" : "Show all") { withAnimation(Motion.swap) { expanded.toggle() } }
                            .buttonStyle(.plain).foregroundStyle(Ink.dim)
                    }
                }
                .font(.system(size: 10.5, weight: .medium))
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 8)
        .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
    }
}

struct KeyHint: View {
    var keys: [String]
    var body: some View {
        if !keys.isEmpty {
            HStack(spacing: 6) {
                Text("Press").foregroundStyle(Ink.dim)
                if keys.count > 5, let first = keys.first, let last = keys.last {
                    HStack(spacing: 3) {
                        cap(first)
                        Text("–").foregroundStyle(Ink.dim)
                        cap(last)
                    }
                } else {
                    ForEach(Array(keys.enumerated()), id: \.offset) { i, k in
                        // The comma hugs its key ("1, 2 or 3"); "or" keeps normal spacing.
                        HStack(spacing: 1) {
                            cap(k)
                            if i < keys.count - 2 { Text(",").foregroundStyle(Ink.dim) }
                        }
                        if i == keys.count - 2 { Text("or").foregroundStyle(Ink.dim) }
                    }
                }
                Text("to answer").foregroundStyle(Ink.dim)
            }
            .font(.system(size: 12.5))
            .lineLimit(1)
            .fixedSize()
            .padding(.horizontal, 14).padding(.vertical, 8)
            .raySurface(Capsule())
        }
    }

    private func cap(_ k: String) -> some View {
        Text(k).font(.system(size: 10.5, weight: .semibold, design: .rounded)).foregroundStyle(Ink.text)
            .frame(width: 17, height: 17)
            .background(Ink.hover, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
    }
}

// MARK: - Sliver

/// While the pointer rests on an empty edge, a thin line grows there for the
/// half second before the rail opens. It lives in its own fixed panel, so
/// nothing about the rail's layout can move it.
struct Sliver: View {
    @ObservedObject var rail = RailModel.shared
    var body: some View {
        ZStack(alignment: .trailing) {
            Capsule()
                .fill(Tone.working)
                .frame(width: 4, height: 16 + 64 * rail.dwell)
                .shadow(color: Tone.working.opacity(0.6 * rail.dwell), radius: 5)
                .opacity(rail.dwell > 0.12 && !rail.visible ? Double(0.4 + 0.6 * rail.dwell) : 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .trailing)
        .padding(.trailing, 2)
        .animation(.linear(duration: 0.05), value: rail.dwell)
    }
}

// MARK: - Keys

extension KeyPress {
    /// ⌫. A Mac's Delete key sends DEL (U+007F), and KeyEquivalent.delete is
    /// BS (U+0008): comparing `key` with `.delete` alone never matches it.
    var isBackspace: Bool { key == .delete || key.character == "\u{7F}" }
}

/// An invisible window that holds the keyboard while the pointer is on the
/// rail, so the rail's own windows never become key — becoming key would
/// switch their glass to its darker active look instantly. Keystrokes are
/// handled directly in `KeyPanel.onKeyDown` so filtering works regardless of
/// SwiftUI `@FocusState` or whether any Reflex terminal window is open.
struct RailKeys: View {
    static let window = NSUserInterfaceItemIdentifier("reflex.rail-keys")
    var body: some View {
        Color.clear.frame(width: 1, height: 1)
    }
}
