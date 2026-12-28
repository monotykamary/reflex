import AppKit
import SwiftUI

@MainActor
final class FileAccess: ObservableObject {
    static let shared = FileAccess()
    @Published private(set) var result: FolderCheck?
    @Published private(set) var checking = false
    @Published private(set) var issue: String?
    @Published private(set) var target: URL?
    @Published private(set) var remote: [String: String] = [:]
    @Published private(set) var busy = Set<String>()
    private var guide: KeyPanel?
    private var follow: Task<Void, Never>?

    var name: String {
        guard let target else { return "Herdr Core" }
        return target.pathExtension == "app" ? target.deletingPathExtension().lastPathComponent : target.lastPathComponent
    }

    var detail: String {
        if checking { return "Checking through Herdr Core… Respond to any macOS folder prompts." }
        if let issue { return issue }
        return result?.summary ?? "Optional. Check Desktop, Documents and Downloads if other machines need files here. macOS may ask about each folder."
    }

    func check() {
        guard !checking else { return }
        checking = true
        issue = nil
        Task {
            defer { checking = false }
            let env = HerdrCore.environment()
            let executable = await Blocking.run { HerdrCore.binary(env) }
            guard let executable else {
                result = nil
                issue = "Install Herdr Core in Setup before checking folders."
                return
            }
            let r = await Blocking.run {
                MachineSetup.run(env, executable, ["exec", "--timeout", "30", "--", "/bin/sh", "-c", FolderCheck.probe], timeout: 35)
            }
            result = FolderCheck(code: r.status, output: r.out)
            if result == nil { issue = "Couldn’t check folders. Make sure Herdr Core is running, then retry." }
        }
    }

    func openSettings() {
        issue = nil
        let env = HerdrCore.environment()
        Task {
            let (item, opened): (URL?, Bool) = await Blocking.run {
                let item = HerdrCore.binary(env).map { FolderCheck.target(URL(fileURLWithPath: $0).resolvingSymlinksInPath()) }
                guard let item else { return (nil, false) }
                let opened = MachineSetup.run(env, "/usr/bin/open", [FolderCheck.pane], timeout: 10).status == 0
                return (item, opened)
            }
            target = item
            guard item != nil else {
                issue = "Install Herdr Core in Setup before choosing its folders."
                return
            }
            guard opened else {
                issue = "Open System Settings → Privacy & Security → Files & Folders, then choose \(name)."
                return
            }
            showGuide()
        }
    }

    func showInFinder() {
        guard let target else { return }
        let env = HerdrCore.environment()
        // Finder lookups can stall. Keep them explicit and off the UI thread.
        Task {
            let r = await Blocking.run { MachineSetup.run(env, "/usr/bin/open", ["-R", target.path], timeout: 10) }
            if r.status != 0 { issue = "Couldn’t show \(target.lastPathComponent). Check the Herdr Core installation." }
        }
    }

    func onMac(_ machine: String, open: Bool) {
        guard busy.insert(machine).inserted else { return }
        Task {
            defer { busy.remove(machine) }
            let command = open ? "/usr/bin/open '\(FolderCheck.pane)'" : FolderCheck.probe
            let (code, output) = await Boat.runAt(command, from: machine, dir: "~", timeout: 30)
            if open {
                remote[machine] = code == 0 ? "Open Herdr Core on \(machine), then check again." : "Open Files & Folders manually on \(machine)."
            } else {
                remote[machine] = FolderCheck(code: code, output: output)?.summary ?? "Couldn’t check. Verify the connection."
            }
        }
    }

    func dismiss() {
        follow?.cancel()
        follow = nil
        guide?.orderOut(nil)
        guide = nil
    }

    private func showGuide() {
        dismiss()
        let panel = Panels.floating(FolderGuide(access: self), size: NSSize(width: 372, height: 258), key: false)
        panel.isMovableByWindowBackground = true
        guide = panel
        follow = Task { [weak self] in
            var placed = false
            for _ in 0..<360 {
                guard !Task.isCancelled else { return }
                let front = NSWorkspace.shared.frontmostApplication?.bundleIdentifier
                let window = AccessGuide.settingsWindow()
                if placed && window == nil {
                    self?.dismiss()
                    return
                }
                if front == "com.apple.systempreferences" || (front == "com.apple.finder" && placed) {
                    if !placed, let window,
                       let screen = NSScreen.screens.first(where: { $0.frame.intersects(window) }) {
                        let frame = screen.visibleFrame
                        let size = panel.frame.size
                        let x = window.maxX + 8 + size.width <= frame.maxX ? window.maxX + 8 : window.minX - size.width - 8
                        panel.setFrameOrigin(NSPoint(x: max(frame.minX, x), y: max(frame.minY, min(window.maxY - size.height, frame.maxY - size.height))))
                        placed = true
                    }
                    if placed && !panel.isVisible { panel.orderFrontRegardless() }
                } else if panel.isVisible { panel.orderOut(nil) }
                try? await Task.sleep(for: .milliseconds(500))
            }
            if !Task.isCancelled { self?.dismiss() }
        }
    }
}

struct FileAccessRow: View {
    @ObservedObject private var access = FileAccess.shared

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            Label("Files for your other machines", systemImage: access.result?.complete == true ? "checkmark.circle.fill" : "folder")
                .font(.headline)
            Text(access.detail).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            HStack {
                Button(access.result == nil ? "Check folders" : "Check again") { access.check() }
                    .disabled(access.checking)
                Button("Open Files & Folders…") { access.openSettings() }
                    .disabled(access.checking)
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
        }
    }
}

private struct FolderGuide: View {
    @ObservedObject var access: FileAccess

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack {
                Text("Files & Folders").font(.headline)
                Spacer()
                Button(action: access.dismiss) { Image(systemName: "xmark") }
                    .buttonStyle(.plain).accessibilityLabel("Close guide")
            }
            if #available(macOS 27, *) {
                Text("1. In Privacy & Security → Files & Folders, click the info button beside **\(access.name)**.")
                Text("2. Scroll to the top. Under **Access to Protected Folders**, enable only the folders you need. Click **Done**.")
            } else {
                Text("1. In Privacy & Security → Files & Folders, expand **\(access.name)**.")
                Text("2. Turn on only the folders you want other machines to use.")
            }
            if access.checking || access.result != nil || access.issue != nil {
                Text(access.detail).foregroundStyle(.secondary)
            } else {
                Text("3. Check again to verify Desktop, Documents and Downloads.").foregroundStyle(.secondary)
            }
            Text("Missing from the list? Use + to add the item shown in Finder.").foregroundStyle(.secondary)
            HStack {
                Button("Show in Finder") { access.showInFinder() }.disabled(access.target == nil)
                Spacer()
                Button("Check again") { access.check() }.disabled(access.checking).buttonStyle(.borderedProminent)
            }
        }
        .font(.system(size: 12))
        .padding(16)
        .frame(width: 360, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
        .raySurface(RoundedRectangle(cornerRadius: 20, style: .continuous))
    }
}
