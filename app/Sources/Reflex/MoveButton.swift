import SwiftUI

/// The terminal window's move button: this session to a new boat machine or
/// instabox box, or to another machine herdr-core reaches. Pressing it is the OK; a session
/// mid-turn moves once the turn ends.
struct MoveButton: View {
    var agent: AgentInfo?
    var tint: Color
    @ObservedObject private var move = HerdrMove.shared
    @ObservedObject private var template = BoatTemplate.shared
    @ObservedObject private var instabox = BoatTemplate.instabox
    @State private var machines: [CoreMachines.Machine] = CoreMachines.listed ? CoreMachines.known : (ViewCache.load("machines") ?? [])

    var body: some View {
        Menu {
            if let a = agent { items(a) }
        } label: {
            Image(systemName: "shippingbox")
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .tint(tint)
        .foregroundStyle(tint)
        .disabled(agent == nil || move.moving.contains(agent?.pane ?? ""))
        .help("Move this session to another machine")
        .task {
            for p in Sandbox.available { await p.template.refresh() }
            machines = await CoreMachines.list()
        }
    }

    /// What changed, short enough for a menu line (a menu is as wide as its
    /// longest): each file's name once, the first few, then how many more.
    static func brief(_ changed: [String], shown: Int = 3) -> String {
        var seen = Set<String>()
        let names = changed.map { ($0 as NSString).lastPathComponent }.filter { seen.insert($0).inserted }
        let head = names.prefix(shown).joined(separator: ", ")
        let rest = changed.count - names.prefix(shown).reduce(0) { n, name in n + changed.filter { ($0 as NSString).lastPathComponent == name }.count }
        return rest > 0 ? "\(head) and \(rest) more" : head
    }

    @ViewBuilder private func items(_ a: AgentInfo) -> some View {
        switch move.readiness(a, to: Boat.key) {
        case .kind:
            Text("Moving across machines supports claude, pi and codex, not \(a.kind)")
        case .noSession:
            Text("Reflex doesn't know this session's id yet")
        default:
            ForEach(Sandbox.available) { p in
                let t = p == .boat ? template : instabox
                let new = p == .boat ? "New Boat Machine" : "New instabox Box"
                Section(p.title) {
                    Button(t.exists ? new : "\(new) (builds your template first)") { move.toBoat(a, on: p) }
                    if case .stale(_, let changed) = t.state {
                        Button("Rebuild Template, Then Move") { move.toBoat(a, rebuild: true, on: p) }
                        Text("Changed since the template: " + MoveButton.brief(changed))
                    } else if t.exists {
                        Button("Rebuild Template, Then Move") { move.toBoat(a, rebuild: true, on: p) }
                    }
                }
            }
            let others = machines.filter { $0.state == "connected" && $0.name != a.machine }
            if a.remote || !others.isEmpty {
                Section("Machines") {
                    // From another machine: here, through herdr-core's line.
                    if a.remote { Button("Move to This Mac") { move.prepare(a, to: Boat.here) } }
                    ForEach(others, id: \.name) { m in
                        Button("Move to \(m.name)") { move.prepare(a, to: m.name) }
                    }
                }
            }
            if !Boat.hasSandbox && others.isEmpty && !a.remote {
                Text("No other machine: install the boat or instabox CLI, or add one in Settings → Machines")
            }
            if move.readiness(a, to: Boat.key) == .busy {
                Text("It moves once this turn ends")
            }
            Text("\(a.kind) copies what its work needs, then moves")
        }
    }
}

/// Across the top of the terminal window: an agent asking to move (yours to
/// approve), or what a move is doing.
struct MoveBanner: View {
    var pane: String
    var tint: Color
    @ObservedObject private var requests = MoveRequests.shared
    @ObservedObject private var files = HomeRequests.shared
    @ObservedObject private var move = HerdrMove.shared

    var body: some View {
        if let r = files.request(for: pane), r.op == "run" {
            HStack(spacing: 8) {
                Image(systemName: "terminal").font(.system(size: 11, weight: .semibold))
                Text("Run on \(r.origin == Boat.here ? "this Mac" : r.origin)?").font(.system(size: 12, weight: .semibold)).fixedSize()
                Text(r.command).font(.system(size: 11.5, design: .monospaced)).lineLimit(1).truncationMode(.middle)
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 5, style: .continuous))
                Button("Not Now") { files.decline(r) }.controlSize(.small)
                Button("Run") { files.approve(r) }.buttonStyle(.glassProminent).controlSize(.small)
            }
            .padding(.leading, 12).padding(.trailing, 6).padding(.vertical, 5)
            .raySurface(Capsule())
            .frame(maxWidth: 640)
            .help("\(r.command)\n\nin \(r.dir), at most \(r.timeout) s. The session asked with reflex home run; its output and exit code go back to it.")
        } else if let r = files.request(for: pane) {
            HStack(spacing: 8) {
                Image(systemName: "tray.and.arrow.down").font(.system(size: 11, weight: .semibold))
                Text(r.op == "ls" ? "Show it \(r.what) on \(r.origin == Boat.here ? "this Mac" : r.origin)?" : "Send \(r.what) from \(r.origin == Boat.here ? "this Mac" : r.origin)?")
                    .font(.system(size: 12, weight: .semibold)).lineLimit(1)
                Button("Not Now") { files.decline(r) }.controlSize(.small)
                Button(r.op == "ls" ? "Show" : "Send") { files.approve(r) }.buttonStyle(.glassProminent).controlSize(.small)
            }
            .padding(.leading, 12).padding(.trailing, 6).padding(.vertical, 5)
            .raySurface(Capsule())
            .frame(maxWidth: 560)
            .help(r.paths.joined(separator: "\n") + "\n\nThe session asked with reflex home. It goes to the same ~ path on its machine. Settings → Machines can allow these for you.")
        } else if let r = requests.request(for: pane) {
            HStack(spacing: 8) {
                Image(systemName: "shippingbox").font(.system(size: 11, weight: .semibold))
                Text("Move to \(r.to == Boat.here ? "this Mac" : r.to)\(r.paths.isEmpty ? "" : " with \(r.paths.count) more")?").font(.system(size: 12, weight: .semibold))
                Button("Not Now") { requests.decline(r) }.controlSize(.small)
                Button("Move") { requests.approve(r) }.buttonStyle(.glassProminent).controlSize(.small)
            }
            .padding(.leading, 12).padding(.trailing, 6).padding(.vertical, 5)
            .raySurface(Capsule())
            .help("The agent asked to move this session to \(r.to). It moves once its turn ends. Settings → Machines can approve these for you.")
        } else if let note = move.notes[pane] ?? files.notes[pane] {
            HStack(spacing: 8) {
                if move.moving.contains(pane) || note.hasSuffix("…") { ProgressView().controlSize(.mini) }
                Text(note).font(.system(size: 12, weight: .medium)).lineLimit(2)
                Button { move.dismissNote(pane); files.dismissNote(pane) } label: { Image(systemName: "xmark").font(.system(size: 9, weight: .bold)) }
                    .buttonStyle(.borderless)
            }
            .padding(.horizontal, 12).padding(.vertical, 6)
            .raySurface(Capsule())
            .frame(maxWidth: 520)
        }
    }
}
