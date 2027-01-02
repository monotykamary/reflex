import AppKit
import Combine
import SwiftUI

// Reflex: one place to see, answer and talk to every coding agent in herdr.
// A regular app (Dock, ⌘Tab, menu bar) by default, with an edge rail, a ⌥⌥
// command bar, an inbox and per-agent terminals. Decisions happen in reflexd.

@main
struct ReflexMain {
    static func main() {
        // Launched from inside a herdr pane (`open -a Reflex`, a dev build),
        // Reflex inherits that pane's HERDR_* variables, and every herdr it
        // starts — the client opened in Ghostty, the terminal attaches —
        // would think it is nested and refuse. Reflex is never inside a pane.
        // (HERDR_SESSION stays: it names which herdr to talk to.)
        for key in ProcessInfo.processInfo.environment.keys where key.hasPrefix("HERDR_") && key != "HERDR_SESSION" {
            unsetenv(key)
        }
        // Likewise a herdr-core terminal's: agents Reflex starts through the
        // core would become that terminal's children and end with it.
        unsetenv("HC_TERMINAL_ID")
        // And a Claude Code session's (`open` from its shell passes them on):
        // every agent Reflex starts would be its child, with no transcript
        // saved ("inherited CLAUDE_CODE_CHILD_SESSION marker") and that
        // session's messaging socket. Settings such as CLAUDE_CODE_USE_BEDROCK
        // aren't a session's, and stay.
        for key in ["CLAUDECODE", "CLAUDE_PID", "CLAUDE_EFFORT", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_ENTRYPOINT",
                    "CLAUDE_CODE_EXECPATH", "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_MESSAGING_TOKEN",
                    "CLAUDE_CODE_SESSION_ATTENDED", "CLAUDE_CODE_SESSION_ID"] {
            unsetenv(key)
        }
        // If launched via `open -a Reflex` from inside a harness profile
        // (e.g. agy[tom], whose HOME is ~/.reflex/profiles/agy/tom/home),
        // restore the real user HOME before AppKit/Security.framework touch
        // Keychain or UserDefaults.
        let currentHome = ProcessInfo.processInfo.environment["HOME"] ?? ""
        if currentHome.isEmpty || currentHome.contains("/.reflex/profiles/") {
            if let pw = getpwuid(getuid()), let dir = pw.pointee.pw_dir {
                let real = String(cString: dir)
                if !real.isEmpty { setenv("HOME", real, 1) }
            } else if let r = currentHome.range(of: "/.reflex/profiles/") {
                setenv("HOME", String(currentHome[..<r.lowerBound]), 1)
            }
            unsetenv("REFLEX_HARNESS_PROFILE")
        }
        // A pipe whose reader went away (herdr-core's `hc connect` during an
        // update) is an error to handle, never a reason for Reflex to die.
        signal(SIGPIPE, SIG_IGN)
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.delegate = delegate
        app.setActivationPolicy(Settings.shared.regularApp ? .regular : .accessory)
        app.run()
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    static weak var current: AppDelegate?
    private var status: NSStatusItem?
    private var strip: KeyPanel?
    private var sliver: KeyPanel?
    private var bar: KeyPanel?
    private var inbox: KeyPanel?
    private var pairing: KeyPanel?
    private var desktops: KeyPanel?
    private var settings: NSWindow?
    private var popouts: [String: NSWindow] = [:]
    /// The sessions with a terminal window open here (a boat machine with
    /// one never stops: BoatLifetime).
    var openPanes: [String] { Array(popouts.keys) }
    private var terminals: [String: TerminalSession] = [:]
    private let command = CommandModel()
    private var hotkey: DoubleOption?
    private var bag = Set<AnyCancellable>()

    func applicationDidFinishLaunching(_ note: Notification) {
        AppDelegate.current = self
        Daemon.shared.start()
        Machines.shared.start()
        // reflexd asks the app for herdr-core screens the phone shows, and to
        // wake paused sandboxes when an answer or terminal open arrives remotely.
        PhoneScreens.shared.onWake = { machine in
            try await BoatLifetime.shared.wake(machine)
        }
        PhoneScreens.shared.onActivity = { machine in
            BoatLifetime.shared.noteActivity(on: machine)
        }
        AppLink.shared.start()
        RemoteIndex.shared.start()
        Store.shared.start()
        CameraExtensionManager.shared.start()
        CameraSinkBridge.shared.start()
        TailnetState.shared.refresh(autoEnsureHTTPS: Settings.shared.remote)
        setupMainMenu()
        setupStatusItem()
        setupRail()
        command.close = { [weak self] in self?.hideBar() }
        command.reopen = { [weak self] in
            guard let self else { return }
            if let b = self.bar, b.isVisible { b.makeKey() } else { self.toggleBar() }
        }
        command.openPane = { [weak self] pane in self?.showPane(pane) }
        command.openSetup = { [weak self] step in self?.showSettings(pane: step == .jev ? .routing : .setup) }
        SetupState.shared.start()
        SessionArchive.shared.start()
        // Agents asking to move (`reflex move self`), and the skill they
        // follow kept at this version once you've used it.
        Bus.shared.start()
        MeshSync.start()
        EventLog.start()
        StallWatch.shared.start()
        DaemonWatch.shared.start()
        TCCObserver.shared.start()
        BoatLifetime.shared.start()
        Boat.updateInstalled()
        hotkey = DoubleOption { [weak self] in
            if Onboarding.shared.consumeHotkey() { return }
            self?.toggleBar()
        }
        hotkey?.start()
        VoiceOverlayController.shared.start()
        AccessGuide.shared.onGranted = { [weak self] in
            self?.hotkey?.restart()
            VoiceOverlayController.shared.restartHotkey()
            Onboarding.shared.refresh()
            SetupState.shared.update()
            // Back to where the user asked for it.
            if let w = self?.onboarding, w.isVisible { AppDelegate.activateSelf(); w.makeKeyAndOrderFront(nil) }
            else if let w = self?.settings, w.isVisible { AppDelegate.activateSelf(); w.makeKeyAndOrderFront(nil) }
        }
        if !Settings.shared.onboarded && ProcessInfo.processInfo.environment["REFLEX_SHOW"] == nil {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in self?.showOnboarding() }
        }
        Settings.shared.applyAppearance()
        // Terminals follow the appearance: TokyoNight by night, TokyoNight Day by day.
        NSApp.publisher(for: \.effectiveAppearance).removeDuplicates { $0.name == $1.name }.sink { _ in
            DispatchQueue.main.async { Themes.shared.refresh() }
        }.store(in: &bag)
        Settings.shared.$appearance.dropFirst().removeDuplicates().sink { _ in
            DispatchQueue.main.async { Settings.shared.applyAppearance() }
        }.store(in: &bag)
        Settings.shared.$showInDock.combineLatest(Settings.shared.$menuBar).dropFirst().sink { _, _ in
            DispatchQueue.main.async { AppDelegate.applyPolicy() }
        }.store(in: &bag)
        // A user can review, expand or revoke access without the setup card.
        NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)
            .sink { [weak self] _ in
                Daemon.shared.retryDecisionKeyIfNeeded()
                let access = MacControlAccess.current
                guard Onboarding.shared.controlAccess != access else { return }
                Onboarding.shared.controlAccess = access
                self?.hotkey?.restart()
                VoiceOverlayController.shared.restartHotkey()
                SetupState.shared.update()
            }.store(in: &bag)
        // Opening Reflex through Launch Services (see activateSelf) makes it a
        // Dock app again, and nothing would undo it: whenever it activates or
        // a window closes, it goes back to what Settings say.
        for name in [NSApplication.didBecomeActiveNotification, NSWindow.willCloseNotification] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in
                DispatchQueue.main.async { AppDelegate.applyPolicy() }
            }
        }
        Settings.shared.$menuBar.dropFirst().removeDuplicates().sink { [weak self] _ in
            DispatchQueue.main.async {
                guard let self else { return }
                if !self.usesMenuPanel { self.closeMenuPanel() }
                self.configureStatusItem()
                self.placeStrip()
            }
        }.store(in: &bag)
        Store.shared.$state.sink { [weak self] _ in
            DispatchQueue.main.async { self?.updateStatusTitle() }
        }.store(in: &bag)
        Store.shared.$feed.sink { [weak self] _ in
            DispatchQueue.main.async { self?.updateStatusTitle() }
        }.store(in: &bag)
        Store.shared.$starting.sink { [weak self] _ in
            DispatchQueue.main.async { self?.updateStatusTitle() }
        }.store(in: &bag)
        Updater.shared.$pending.removeDuplicates().sink { [weak self] _ in
            DispatchQueue.main.async { self?.updateStatusTitle() }
        }.store(in: &bag)
        Onboarding.shared.$updates.removeDuplicates().sink { [weak self] _ in
            DispatchQueue.main.async { self?.updateStatusTitle() }
        }.store(in: &bag)
        Onboarding.shared.$working.removeDuplicates().sink { [weak self] _ in
            DispatchQueue.main.async { self?.updateStatusTitle() }
        }.store(in: &bag)
        MenuBarModel.shared.$size.removeDuplicates().sink { [weak self] _ in
            DispatchQueue.main.async { self?.placeMenuPanel() }
        }.store(in: &bag)
        debugShow()
    }

    func applicationWillTerminate(_ note: Notification) {
        // Let go of every terminal, so no attach outlives Reflex (an update
        // quits and relaunches it) and holds its pane from the next one.
        for t in terminals.values { t.detach() }
        command.saveForRestart()
        TCCObserver.shared.stop()
        Machines.shared.stop()
        AppLink.shared.stop()
        Daemon.shared.stop()
    }

    /// ⌘Tab or a Dock click with nothing open: bring back the terminals, or the inbox.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if Date().timeIntervalSince(AppDelegate.selfActivatedAt) < 2 { return true }
        if !hasVisibleWindows {
            if let w = popouts.values.first {
                bringForward(w)
            } else {
                showInbox()
            }
        }
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    private func debugShow() {
        guard let show = ProcessInfo.processInfo.environment["REFLEX_SHOW"] else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
            guard let self else { return }
            switch show {
            case "bar":
                self.toggleBar()
                // Dev: fill or pin without sending, to check the bar's layout.
                let env = ProcessInfo.processInfo.environment
                // Dev: type a sequence ("sd|s||sd"), one step every 0.7 s.
                if let seq = env["REFLEX_DEMO_SEQ"] {
                    Task {
                        for step in seq.components(separatedBy: "|") {
                            self.command.text = step
                            try? await Task.sleep(for: .milliseconds(700))
                        }
                    }
                }
                if let t = env["REFLEX_DEMO_TYPED"] {
                    Task {
                        for _ in 0..<40 where Store.shared.state.folders == 0 && !t.hasPrefix("/") {
                            try? await Task.sleep(for: .milliseconds(500))
                        }
                        self.command.text = t
                    }
                }
                if env["REFLEX_DEMO_PIN"] != nil { self.command.target = Store.shared.state.agents.first?.pane }
                if let t = ProcessInfo.processInfo.environment["REFLEX_DEMO_TEXT"] {
                    self.command.text = t
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { self.command.submit() }
                }
            case "inbox": self.showInbox()
            case "pairing": self.showPairing()
            case "spawn":
                // Dev: what the bar's ⏎ does for a folder (no ⌘ → no "open").
                let env = ProcessInfo.processInfo.environment
                let cwd = env["REFLEX_DEMO_CWD"] ?? NSTemporaryDirectory()
                Task {
                    if let p = try? await Client.local.spawn(cwd: cwd, kind: "claude", text: env["REFLEX_DEMO_TEXT"] ?? "Reply with just: ok") {
                        Sessions.watchStart(p.id, cwd: cwd, open: env["REFLEX_DEMO_OPEN"] != nil)
                    }
                }
            case "access": AccessGuide.shared.start(preview: true)
            case "settings": self.showSettings()
            case let s where s.hasPrefix("pane:"): self.showPane(String(s.dropFirst(5)))
            // Dev: a stopped boat machine's terminal, then Resume a moment later.
            case let s where s.hasPrefix("boatresume:"):
                let pane = String(s.dropFirst(11))
                self.showPane(pane)
                DispatchQueue.main.asyncAfter(deadline: .now() + 20) { BoatLifetime.shared.resume(Machines.machine(of: pane)) }
            // Dev: open a terminal, close it, open it again (a reopen's attach).
            case let s where s.hasPrefix("reopen:"):
                let pane = String(s.dropFirst(7))
                self.showPane(pane)
                DispatchQueue.main.asyncAfter(deadline: .now() + 12) { self.popouts[pane]?.close() }
                DispatchQueue.main.asyncAfter(deadline: .now() + 15) { self.showPane(pane) }
            case let s where s.hasPrefix("settings:"): self.showSettings(pane: SettingsPane(rawValue: String(s.dropFirst(9))) ?? .general)
            case "railclick":
                // Dev: the rail as its column, then the dots "clicked" a moment later.
                if let s = NSScreen.main { self.edge.show(on: s, y: s.visibleFrame.midY, hold: 3600) }
                DispatchQueue.main.asyncAfter(deadline: .now() + 2) { RailModel.shared.panel = .agents }
            case "agents":
                if let s = NSScreen.main { self.edge.show(on: s, y: s.visibleFrame.midY, hold: 3600) }
                RailModel.shared.panel = .agents
            case "rail":
                // Dev: REFLEX_DEMO_TOP opens it near the top, away from the tab.
                let top = ProcessInfo.processInfo.environment["REFLEX_DEMO_TOP"] != nil
                if let s = NSScreen.main { self.edge.show(on: s, y: top ? s.visibleFrame.maxY - 140 : s.visibleFrame.midY, hold: 3600) }
                // Dev: close it again, to watch the exit.
                if ProcessInfo.processInfo.environment["REFLEX_DEMO_HIDE"] != nil {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { self.edge.hide(force: true) }
                }
            case "none": break
            case "onboarding":
                let step = Int(ProcessInfo.processInfo.environment["REFLEX_STEP"] ?? "0") ?? 0
                self.showOnboarding(at: Onboarding.Step(rawValue: step) ?? .welcome)
                if let t = ProcessInfo.processInfo.environment["REFLEX_DEMO_TEXT"] {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                        Onboarding.shared.trialText = t
                        Onboarding.shared.tryRoute()
                    }
                }
            default:
                let want = ProcessInfo.processInfo.environment["REFLEX_DEMO_PANE"]
                // Dev: several panes ("a,b"), one window each, to test switching between them.
                if let want, want.contains(",") {
                    for (i, pane) in want.split(separator: ",").enumerated() {
                        DispatchQueue.main.asyncAfter(deadline: .now() + Double(i) * 0.8) { self.showPane(String(pane)) }
                    }
                    return
                }
                if let a = Store.shared.state.agents.first(where: { $0.pane == want }) ?? Store.shared.state.agents.first {
                    self.showPane(a.pane)
                    // Dev: with another app in front, switch to it from the bar.
                    if ProcessInfo.processInfo.environment["REFLEX_DEMO_SWITCH"] != nil {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 4) {
                            self.toggleBar()
                            self.command.text = ProcessInfo.processInfo.environment["REFLEX_DEMO_SWITCH_TEXT"] ?? "reflex"
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { self.command.submit() }
                        }
                    }
                    // Dev: minimize it, then switch to it again as the bar would.
                    if ProcessInfo.processInfo.environment["REFLEX_DEMO_REOPEN"] != nil {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { self.popouts[a.pane]?.miniaturize(nil) }
                        DispatchQueue.main.asyncAfter(deadline: .now() + 3.5) { self.showPane(a.pane) }
                    }
                }
            }
        }
    }

    // MARK: Menus

    private func item(_ title: String, _ sel: Selector, key: String = "", mods: NSEvent.ModifierFlags = .command, target: AnyObject? = nil) -> NSMenuItem {
        let i = NSMenuItem(title: title, action: sel, keyEquivalent: key)
        i.keyEquivalentModifierMask = mods
        i.target = target ?? self
        return i
    }

    /// A real menu bar, so ⌘, ⌘Q ⌘W ⌘C ⌘V ⌘M work wherever Reflex has focus.
    private func setupMainMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem()
        let app = NSMenu(title: "Reflex")
        // Settings → About, not the standard panel: it has the version and
        // Check for Updates.
        app.addItem(item("About Reflex", #selector(showAbout), key: ""))
        app.addItem(.separator())
        app.addItem(item("Settings…", #selector(showSettings as () -> Void), key: ","))
        app.addItem(item("Welcome Tour…", #selector(openGuide)))
        app.addItem(.separator())
        app.addItem(item("Ask…", #selector(toggleBar), key: " ", mods: [.option]))
        app.addItem(item("Inbox", #selector(showInbox), key: "i", mods: [.command, .shift]))
        if Updater.available { app.addItem(item("Check for Updates…", #selector(checkForUpdates), key: "")) }
        app.addItem(item("Restart reflexd", #selector(restartDaemon)))
        app.addItem(.separator())
        app.addItem(item("Hide Reflex", #selector(NSApplication.hide(_:)), key: "h", target: NSApp))
        app.addItem(item("Quit Reflex", #selector(quit), key: "q"))
        appItem.submenu = app
        main.addItem(appItem)

        let editItem = NSMenuItem()
        let edit = NSMenu(title: "Edit")
        edit.addItem(NSMenuItem(title: "Undo", action: Selector(("undo:")), keyEquivalent: "z"))
        edit.addItem(NSMenuItem(title: "Redo", action: Selector(("redo:")), keyEquivalent: "Z"))
        edit.addItem(.separator())
        edit.addItem(NSMenuItem(title: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x"))
        edit.addItem(NSMenuItem(title: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c"))
        edit.addItem(NSMenuItem(title: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v"))
        edit.addItem(NSMenuItem(title: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a"))
        editItem.submenu = edit
        main.addItem(editItem)

        let windowItem = NSMenuItem()
        let window = NSMenu(title: "Window")
        window.addItem(NSMenuItem(title: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m"))
        window.addItem(NSMenuItem(title: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: ""))
        window.addItem(NSMenuItem(title: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w"))
        window.addItem(.separator())
        window.addItem(NSMenuItem(title: "Bring All to Front", action: #selector(NSApplication.arrangeInFront(_:)), keyEquivalent: ""))
        windowItem.submenu = window
        main.addItem(windowItem)

        NSApp.mainMenu = main
        NSApp.windowsMenu = window
    }

    private var statusMenu: NSMenu?
    private var updateItem: NSMenuItem?
    private var settingsItem: NSMenuItem?
    private var toolUpdateItems: [NSMenuItem] = []

    private func setupStatusItem() {
        let s = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        s.button?.image = NSImage(systemSymbolName: "bolt.horizontal.circle", accessibilityDescription: "Reflex")
        s.button?.imagePosition = .imageLeading
        s.button?.target = self
        s.button?.action = #selector(statusClicked)
        s.button?.sendAction(on: [.leftMouseUp, .rightMouseUp])
        let m = NSMenu()
        m.addItem(item("Ask… (⌥⌥)", #selector(toggleBar), key: ""))
        m.addItem(item("Inbox", #selector(showInbox), key: ""))
        m.addItem(.separator())
        let settings = item("Settings…", #selector(showSettings as () -> Void), key: "")
        m.addItem(settings)
        settingsItem = settings
        if Updater.available {
            let u = item("Check for Updates…", #selector(checkForUpdates), key: "")
            m.addItem(u)
            updateItem = u
        }
        m.addItem(item("Restart reflexd", #selector(restartDaemon), key: ""))
        m.addItem(item("Open log", #selector(openLog), key: ""))
        m.addItem(.separator())
        m.addItem(item("Quit Reflex", #selector(quit), key: ""))
        statusMenu = m
        status = s
        configureStatusItem()
    }

    private var fullscreenMenu = false
    private var usesMenuPanel: Bool { Settings.shared.menuBar || fullscreenMenu }

    /// At the edge, the icon is a menu. In menu bar mode a click opens the
    /// panel and a right-click (or ⌃-click) the menu.
    private func configureStatusItem() {
        status?.menu = usesMenuPanel ? nil : statusMenu
        updateStatusTitle()
    }

    @objc private func statusClicked() {
        let e = NSApp.currentEvent
        if e?.type == .rightMouseUp || e?.modifierFlags.contains(.control) == true {
            closeMenuPanel()
            status?.menu = statusMenu
            status?.button?.performClick(nil)
            configureStatusItem()
            return
        }
        toggleMenuPanel()
    }

    /// The inbox count at the edge; in menu bar mode, what the edge tab
    /// would show: questions waiting (amber) and agents working (blue).
    private func updateStatusTitle() {
        guard let button = status?.button else { return }
        let waiting = Updater.shared.pending != nil || !Onboarding.shared.updates.isEmpty
        if waitingShown != waiting {
            waitingShown = waiting
            button.image = AppDelegate.statusIcon(update: waiting)
        }
        updateItem?.title = Updater.shared.menuTitle
        syncStatusToolUpdates()
        let state = Store.shared.state
        let badgeCount = Store.shared.inboxBadgeCount
        NSApp.dockTile.badgeLabel = badgeCount > 0 ? "\(badgeCount)" : nil
        guard usesMenuPanel else {
            button.title = badgeCount > 0 ? " \(badgeCount)" : ""
            return
        }
        let title = NSMutableAttributedString()
        func count(_ n: Int, _ color: NSColor) {
            guard n > 0 else { return }
            title.append(NSAttributedString(string: " ●", attributes: [.foregroundColor: color, .font: NSFont.systemFont(ofSize: 8), .baselineOffset: 1.5]))
            title.append(NSAttributedString(string: "\u{2009}\(n)", attributes: [.font: NSFont.menuBarFont(ofSize: 0)]))
        }
        count(badgeCount, NSColor(Tone.blocked))
        count(state.railAgents.filter { $0.status == "working" }.count + Store.shared.starting.count, NSColor(Tone.working))
        if button.attributedTitle != title { button.attributedTitle = title }
    }

    private var waitingShown = false

    private func syncStatusToolUpdates() {
        guard let menu = statusMenu else { return }
        for mi in toolUpdateItems { menu.removeItem(mi) }
        toolUpdateItems.removeAll()
        guard let anchor = updateItem ?? settingsItem else { return }
        let baseIndex = menu.index(of: anchor)
        guard baseIndex >= 0 else { return }
        let o = Onboarding.shared
        for (offset, u) in o.updates.enumerated() {
            let busy = o.isUpdating(u)
            let title = busy ? (u.restart ? "Restarting herdr…" : "Updating \(u.tool.rawValue)…") : u.menuTitle
            let mi = NSMenuItem(
                title: title,
                action: o.working == nil ? #selector(performToolUpdate(_:)) : nil,
                keyEquivalent: ""
            )
            mi.target = self
            mi.representedObject = u.id
            menu.insertItem(mi, at: baseIndex + 1 + offset)
            toolUpdateItems.append(mi)
        }
    }

    @objc private func performToolUpdate(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String,
              let u = Onboarding.shared.updates.first(where: { $0.id == id }) else { return }
        Onboarding.shared.perform(u)
    }

    /// Reflex's bolt, with a green dot at its corner while an update waits.
    /// (Drawn, not a template, so the dot keeps its colour; the bolt takes
    /// the menu bar's text colour as it draws.)
    static func statusIcon(update: Bool) -> NSImage? {
        guard let bolt = NSImage(systemSymbolName: "bolt.horizontal.circle", accessibilityDescription: "Reflex") else { return nil }
        guard update else { return bolt }
        let image = NSImage(size: bolt.size, flipped: false) { r in
            bolt.draw(in: r)
            NSColor.labelColor.set()
            r.fill(using: .sourceAtop)
            let d: CGFloat = 6
            NSColor.systemGreen.setFill()
            NSBezierPath(ovalIn: NSRect(x: r.maxX - d, y: r.maxY - d, width: d, height: d)).fill()
            return true
        }
        image.accessibilityDescription = "Reflex — an update is available"
        return image
    }

    // MARK: Menu bar panel

    private var menuPanel: KeyPanel?
    private var menuClosedAt = Date.distantPast

    private func toggleMenuPanel() {
        if MenuBarModel.shared.open { closeMenuPanel(); return }
        // The click that closed it (landing on the icon) must not reopen it.
        guard Date().timeIntervalSince(menuClosedAt) > 0.3 else { return }
        openMenuPanel()
    }

    private func openMenuPanel() {
        if menuPanel == nil {
            let view = MenuBarPanel(openAgent: { [weak self] a in self?.showPane(a.pane) },
                                    openBar: { [weak self] a in self?.openBar(pinned: a) },
                                    reveal: { [weak self] a in self?.closeMenuPanel(); HerdrWindow.reveal(pane: a.pane) },
                                    openInbox: { [weak self] in self?.showInbox() },
                                    openSettings: { [weak self] in self?.showSettings() },
                                    openDesktops: { [weak self] in self?.showDesktops() },
                                    restart: { Daemon.shared.restart() },
                                    openLog: { NSWorkspace.shared.open(Daemon.logURL) },
                                    quit: { NSApp.terminate(nil) },
                                    close: { [weak self] in self?.closeMenuPanel() })
            let p = Panels.floating(view, size: MenuBarPanel.windowSize, key: true)
            p.identifier = MenuBarPanel.window
            p.level = .statusBar
            p.onEscape = { [weak self] in self?.closeMenuPanel() }
            menuPanel = p
        }
        guard let p = menuPanel else { return }
        hideSidePanels()
        if let b = bar, b.isVisible { hideBar(keep: true) }
        RailModel.shared.closeSide(clearFiltersNow: true)
        placeMenuPanel()
        MenuBarModel.shared.open = true
        p.orderFrontRegardless()
        p.makeKey()
    }

    func closeMenuPanel() {
        let model = MenuBarModel.shared
        guard model.open else { return }
        model.open = false
        menuClosedAt = Date()
        if let p = menuPanel, p.isKeyWindow { p.resignKey() }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            guard !model.open else { return }
            self?.menuPanel?.orderOut(nil)
            RailModel.shared.closeSide(clearFiltersNow: true)
        }
    }

    /// Under the icon, as a menu sits: lined up with its left edge, or
    /// against the screen's right edge when there's no room. The window
    /// stays put while open; the content moves inside it.
    private func placeMenuPanel() {
        guard let p = menuPanel, let bw = status?.button?.window,
              let s = (bw.screen ?? NSScreen.main)?.frame else { return }
        let icon = bw.frame
        let size = MenuBarPanel.windowSize
        // The content has 10 pt of padding (for its shadow) on every side.
        let left = icon.minX - 18
        let x = min(max(left, s.minX), s.maxX - size.width).rounded()
        let frame = NSRect(x: x, y: (icon.minY + 6 - size.height).rounded(), width: size.width, height: size.height)
        if !p.isVisible || !MenuBarModel.shared.open, p.frame != frame { p.setFrame(frame, display: false) }
        let width = MenuBarModel.shared.size.width
        let inset = max(0, min(left, s.maxX - width) - p.frame.minX).rounded()
        if MenuBarModel.shared.inset != inset { MenuBarModel.shared.inset = inset }
    }

    /// Where the panel's content is on screen.
    private func menuRect() -> NSRect? {
        let m = MenuBarModel.shared
        guard let p = menuPanel, p.isVisible, m.open, m.size.width > 0 else { return nil }
        return NSRect(x: p.frame.minX + m.inset, y: p.frame.maxY - m.size.height, width: m.size.width, height: m.size.height)
    }

    @objc private func restartDaemon() { Daemon.shared.restart() }
    @objc private func openLog() { NSWorkspace.shared.open(Daemon.logURL) }
    @objc private func quit() { NSApp.terminate(nil) }

    // MARK: Rail

    private let edge = EdgeReveal()
    private var railPosition = RailAnchor()

    private var tabShown: Bool {
        Settings.shared.showStrip && !Settings.shared.menuBar && (!Rail.active(Store.shared.state.railAgents).isEmpty || !Store.shared.starting.isEmpty)
    }

    private func setupRail() {
        let view = Rail(openInbox: { [weak self] in self?.showInbox() },
                        openBar: { [weak self] a in self?.openBar(pinned: a) },
                        openSettings: { [weak self] in self?.showSettings() },
                        restart: { Daemon.shared.restart() },
                        openLog: { NSWorkspace.shared.open(Daemon.logURL) },
                        openDesktops: { [weak self] in self?.showDesktops() },
                        quit: { NSApp.terminate(nil) })
        // Neither rail window ever becomes key (see RailKeys); clicks still land.
        let p = Panels.floating(view, size: NSSize(width: 30, height: 100), key: false)
        p.level = .statusBar
        p.ignoresMouseEvents = true
        strip = p

        let kc = Panels.floating(RailKeys(), size: NSSize(width: 1, height: 1), key: true)
        kc.identifier = RailKeys.window
        kc.level = .statusBar
        kc.ignoresMouseEvents = true
        kc.alphaValue = 0.001
        kc.onKeyDown = { Rail.keyEvent($0) }
        railKeys = kc

        let sideView = RailSide(openAgent: { [weak self] a in self?.showPane(a.pane) },
                                openBar: { [weak self] a in self?.openBar(pinned: a) },
                                openInbox: { [weak self] in self?.presentInbox() },
                                reveal: { a in HerdrWindow.reveal(pane: a.pane) })
        let sp = Panels.floating(sideView, size: NSSize(width: 1, height: 1), key: false)
        sp.level = .statusBar
        sp.ignoresMouseEvents = true
        side = sp

        let tw = Panels.floating(RailTab(), size: NSSize(width: 30, height: 100), key: false)
        tw.level = .statusBar
        tw.ignoresMouseEvents = true
        tabWindow = tw

        let sl = Panels.floating(Sliver(), size: NSSize(width: 14, height: 120), key: false)
        sl.level = .statusBar
        sl.ignoresMouseEvents = true
        sliver = sl

        railPosition = RailAnchor(display: NSScreen.main?.cgDirectDisplayID)
        tabPosition = railPosition
        placeStrip()
        p.orderFrontRegardless()
        sp.orderFrontRegardless()
        sl.orderFrontRegardless()
        kc.orderFrontRegardless()
        tw.orderFrontRegardless()

        edge.panel = { [weak self] in self?.strip }
        edge.keys = { [weak self] in self?.railKeys }
        edge.side = { [weak self] in self?.side }
        edge.rects = { [weak self] in
            guard let self else { return [] }
            let r = self.railRects()
            return [r.column, r.side].compactMap { $0 }
        }
        edge.tabRect = { [weak self] in self?.tabRect() }
        edge.sliver = { [weak self] in self?.sliver }
        edge.tabShown = { [weak self] in self?.tabShown ?? false }
        edge.anchor = { [weak self] in self?.railPosition.screen }
        edge.place = { [weak self] screen, y in
            self?.railPosition = RailAnchor(display: screen.cgDirectDisplayID, visibleFrame: screen.visibleFrame, y: y)
            self?.placeStrip()
        }
        edge.keepOpen = { false }
        edge.showingPermission = { false }
        edge.menuOpen = { [weak self] in self?.hasOpenPopupMenu ?? false }
        // Quiet while the bar, inbox, desktops, or pairing panel actually has
        // the keys: one left behind another window must not deaden the edge.
        edge.othersKey = { [weak self] in
            guard let self else { return false }
            let bar = self.bar.map { $0.isVisible && $0.isKeyWindow && self.command.shown } ?? false
            let inbox = self.inbox.map { $0.isVisible && $0.isKeyWindow } ?? false
            let desktops = self.desktops.map { $0.isVisible && $0.isKeyWindow } ?? false
            let pairing = self.pairing.map { $0.isVisible && $0.isKeyWindow } ?? false
            return bar || inbox || desktops || pairing
        }
        // Only claim keyboard focus when the rail side shows an interactive
        // surface (agent list), never for the bare column.
        edge.wantsKeys = {
            switch Rail.side(RailModel.shared, Store.shared, otherSideOpen: Rail.otherSideOpen) {
            case .agents: return true
            case .none, .pill: return false
            }
        }
        edge.onReveal = { Onboarding.shared.noteEdgeReveal() }
        edge.enabled = { !Settings.shared.menuBar }
        edge.windows = { [weak self] in [self?.tabWindow, self?.sliver, self?.strip, self?.side].compactMap { $0 } }
        edge.onCoverageChange = { [weak self] covered in
            guard let self else { return }
            self.fullscreenMenu = covered
            guard !Settings.shared.menuBar else { return }
            if !covered { self.closeMenuPanel() }
            self.configureStatusItem()
        }
        edge.ownFullScreen = { DesktopStreamWindowController.fullScreenScreens() + MirrorWindowController.fullScreenScreens() }
        NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.activeSpaceDidChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in self?.refreshFullScreenRail() }
        }
        edge.start()
        // A pairing code never outlives the app that made it.
        Pairing.shared.stop()
        KeepAwake.shared.start()
        Updater.start()
        Onboarding.shared.startChecks()
        BackgroundWatch.shared.start()
        Store.shared.watching = { [weak self] in
            self?.popouts.first { $0.value.isKeyWindow }?.key
        }

        // Closed: the tab comes back where the rail was.
        RailModel.shared.$visible.removeDuplicates().sink { [weak self] open in
            guard let self else { return }
            if !open {
                self.tabPosition = self.railPosition
            }
            DispatchQueue.main.async { self.placeStrip(); self.updateMouse() }
        }.store(in: &bag)
        RailModel.shared.$panel.dropFirst().removeDuplicates().sink { [weak self] panel in
            if panel == .agents { self?.edge.noteActivity() }
            DispatchQueue.main.async {
                self?.updateMouse()
                if panel == .agents { self?.edge.syncKeysNow() }
            }
        }.store(in: &bag)
        RailModel.shared.$filter.dropFirst().removeDuplicates().sink { [weak self] q in
            if !q.isEmpty { self?.edge.noteActivity() }
            DispatchQueue.main.async { self?.updateMouse() }
        }.store(in: &bag)
        RailModel.shared.$columnSize.dropFirst().removeDuplicates().sink { [weak self] _ in
            DispatchQueue.main.async { self?.updateMouse() }
        }.store(in: &bag)
        RailModel.shared.$sideSize.dropFirst().removeDuplicates().sink { [weak self] _ in
            DispatchQueue.main.async { self?.updateMouse() }
        }.store(in: &bag)
        DesktopsModel.shared.$shown.dropFirst().removeDuplicates().sink { [weak self] _ in
            DispatchQueue.main.async { self?.updateMouse() }
        }.store(in: &bag)
        DesktopsModel.shared.$cardSize.dropFirst().removeDuplicates().sink { [weak self] _ in
            DispatchQueue.main.async { self?.updateMouse() }
        }.store(in: &bag)
        InboxModel.shared.$shown.dropFirst().removeDuplicates().sink { [weak self] _ in
            DispatchQueue.main.async { self?.updateMouse() }
        }.store(in: &bag)
        InboxModel.shared.$size.dropFirst().removeDuplicates().sink { [weak self] _ in
            DispatchQueue.main.async { self?.updateMouse() }
        }.store(in: &bag)
        InboxModel.shared.$videoFullScreen.dropFirst().removeDuplicates().sink { [weak self] fs in
            DispatchQueue.main.async { self?.setInboxVideoFullScreen(fs) }
        }.store(in: &bag)
        Pairing.shared.$shown.dropFirst().removeDuplicates().sink { [weak self] _ in
            DispatchQueue.main.async { self?.updateMouse() }
        }.store(in: &bag)
        Pairing.shared.$cardSize.dropFirst().removeDuplicates().sink { [weak self] _ in
            DispatchQueue.main.async { self?.updateMouse() }
        }.store(in: &bag)
        command.$size.dropFirst().removeDuplicates().sink { [weak self] _ in
            DispatchQueue.main.async { self?.updateBarMouse() }
        }.store(in: &bag)
        NotificationCenter.default.addObserver(forName: NSMenu.didBeginTrackingNotification, object: nil, queue: .main) { [weak self] note in
            MainActor.assumeIsolated {
                guard let menu = note.object as? NSMenu, self?.trackingMenu.begin(menu) == true else { return }
                self?.edge.noteActivity()
            }
        }
        NotificationCenter.default.addObserver(forName: NSMenu.didEndTrackingNotification, object: nil, queue: .main) { [weak self] note in
            MainActor.assumeIsolated {
                // AppKit can reparent a menu while it tracks. Match the
                // original object even if it now has a supermenu.
                guard let menu = note.object as? NSMenu, self?.trackingMenu.end(menu) == true else { return }
                self?.updateMouse()
                self?.edge.noteActivity()
            }
        }
        Store.shared.$state.map { Rail.active($0.railAgents).map(\.status) + [$0.agents.count.description] }
            .removeDuplicates().sink { [weak self] _ in
                DispatchQueue.main.async {
                    guard let self else { return }
                    self.placeStrip()
                }
            }.store(in: &bag)
        Store.shared.$starting.map { $0.map(\.id) }
            .removeDuplicates().sink { [weak self] _ in
                DispatchQueue.main.async { self?.placeStrip() }
            }.store(in: &bag)
        Settings.shared.$showStrip.dropFirst().sink { [weak self] _ in
            DispatchQueue.main.async { self?.placeStrip() }
        }.store(in: &bag)
        Store.shared.$peek.map { $0?.id }.removeDuplicates().sink { [weak self] id in
            guard let id, Settings.shared.surfaceQuestions else { return }
            DispatchQueue.main.async {
                self?.presentInbox(focusPromptId: id)
            }
        }.store(in: &bag)
        setupClickAway()
        NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.screensChanged() }
        }
        // Except on display changes, windows stay fixed while shown (macOS draws
        // the old content shifted for a frame when it does — the jumps).
        // Each is as large as it can need and clear; the window takes the
        // mouse only over what it shows, and clicks elsewhere go through.
        let timer = Timer(timeInterval: 1.0 / 30, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.updateMouse() }
        }
        RunLoop.main.add(timer, forMode: .common)
        mouseGate = timer
    }

    private var clickMonitors: [Any] = []
    private let trackingMenu = RailMenuTracking()

    private var hasOpenPopupMenu: Bool {
        MoreMenuState.isOpen || trackingMenu.active
    }

    /// A click anywhere else closes the inbox, and the rail when it lands
    /// beyond the rail's dead zone — each with its usual exit. (Watching
    /// mouse clicks in other apps needs no permission.)
    private func setupClickAway() {
        let mask: NSEvent.EventTypeMask = [.leftMouseDown, .rightMouseDown, .otherMouseDown]
        clickMonitors.append(NSEvent.addGlobalMonitorForEvents(matching: mask) { [weak self] _ in
            let p = NSEvent.mouseLocation
            Task { @MainActor in self?.clickAway(at: p, in: nil) }
        } as Any)
        clickMonitors.append(NSEvent.addLocalMonitorForEvents(matching: mask) { [weak self] e in
            let p = NSEvent.mouseLocation
            let w = e.window
            Task { @MainActor in self?.clickAway(at: p, in: w) }
            return e
        } as Any)
        // Update ignoresMouseEvents immediately on mouse movement (no 33 ms
        // timer race where a fast move + click pierces through CommandBar/Rail
        // into the app underneath and unfocuses it).
        clickMonitors.append(NSEvent.addGlobalMonitorForEvents(matching: [.mouseMoved]) { [weak self] _ in
            Task { @MainActor in self?.updateMouse() }
        } as Any)
        clickMonitors.append(NSEvent.addLocalMonitorForEvents(matching: [.mouseMoved]) { [weak self] e in
            MainActor.assumeIsolated { self?.updateMouse() }
            return e
        } as Any)
        // Fallback when Reflex is active with all terminal windows closed and
        // no window is key yet: route typing straight into the open rail.
        clickMonitors.append(NSEvent.addLocalMonitorForEvents(matching: [.keyDown]) { [weak self] e in
            let handled = MainActor.assumeIsolated { () -> Bool in
                guard let self, RailModel.shared.visible, !self.hasOpenPopupMenu, !self.edge.othersKey(),
                      NSApp.keyWindow == nil else { return false }
                return Rail.keyEvent(e)
            }
            return handled ? nil : e
        } as Any)
    }

    private func clickAway(at p: NSPoint, in window: NSWindow?) {
        // Never hide the rail, inbox, or menu bar panel while a menu is tracking
        // or while an inline feed video is playing in fullscreen.
        if hasOpenPopupMenu || InboxModel.shared.videoFullScreen { return }

        // The menu bar panel: a click off it closes it (its icon toggles it itself).
        if MenuBarModel.shared.open, !(menuRect()?.contains(p) ?? false),
           window == nil || (window !== menuPanel && window !== status?.button?.window) {
            closeMenuPanel()
        }

        // Clicks on the rail column itself are handled by the rail buttons
        // (toggle off, switch panels, or open the ⋯ menu). Don't dismiss side
        // panels on mouseDown here or clicking a panel's own rail icon would
        // close it on mouseDown and immediately reopen it on mouseUp.
        if let window, window === strip || window === railKeys { return }

        // Clicks inside a visible side surface keep that surface open, while
        // clicks landing in its transparent padding still dismiss it.
        if let window, window === desktops {
            if DesktopsModel.shared.shown, !(desktopsRect()?.contains(p) ?? false) { hideDesktops() }
            return
        }
        if let window, window === inbox {
            if InboxModel.shared.shown, !(inboxRect()?.contains(p) ?? false) { hideInbox() }
            return
        }
        if let window, window === pairing { return }
        if let window, window === side, railRects().side?.contains(p) ?? false { return }

        // Clicking anywhere else (another app, a terminal, Settings, etc.)
        // closes Desktops, Inbox, and the rail / open agent list.
        // (Pairing QR intentionally stays up while you pick up your phone.)
        if DesktopsModel.shared.shown, !(desktopsRect()?.contains(p) ?? false) {
            hideDesktops()
        }
        if InboxModel.shared.shown, !(inboxRect()?.contains(p) ?? false) {
            if ProcessInfo.processInfo.systemUptime >= inboxSurfacedGraceUntil {
                hideInbox()
            }
        }
        // (Dev launches that pin the rail open for a screenshot keep it open.)
        let pinned = ProcessInfo.processInfo.environment["REFLEX_SHOW"].map { ["rail", "agents", "railclick"].contains($0) } ?? false
        // Click-away uses exact visible bounds (not the generous hover deadzone)
        // so clicking just outside an open agent list immediately closes it.
        if RailModel.shared.visible && !pinned && !edge.containsExact(p) {
            if edge.showingPermission() {
                // Let the user work in another window without losing a pending choice.
                edge.releaseKeys(returnFocus: false)
            } else if Settings.shared.railAlways {
                // Keep the column pinned, but dismiss the open agents list.
                if RailModel.shared.panel == .agents {
                    RailModel.shared.closeSide()
                    edge.releaseKeys(returnFocus: false)
                }
            } else {
                // The click is activating whatever it landed on; leave focus to it.
                RailModel.shared.closeSide()
                edge.hide(returnFocus: false)
                closeMenuPanel()
            }
        }
    }

    private var side: KeyPanel?
    /// The edge tab's own window, and where it sits (it stays put while the
    /// rail opens elsewhere; it settles where the rail last was once closed).
    private var tabWindow: KeyPanel?
    private var tabPosition = RailAnchor()
    private var railKeys: KeyPanel?
    private var screenSettle: Task<Void, Never>?

    private func screensChanged() {
        screenSettle?.cancel()
        edge.screensChanged()
        placeScreenWindows()
        // AppKit can reposition panels again while the Dock and mirrored
        // display settle. Re-read the final geometry after the burst.
        screenSettle = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
            self?.placeScreenWindows()
        }
    }

    private func placeScreenWindows() {
        placeStrip()
        if pairing?.isVisible == true { placePairing() }
        if desktops?.isVisible == true { placeDesktops() }
        if inbox?.isVisible == true, let frame = railPosition.screen?.visibleFrame, !frame.isEmpty {
            InboxModel.shared.maxList = inboxMaxHeight(in: frame) - 28
            placeInbox(in: frame)
        }
        updateMouse()
    }

    /// The rail's windows: each spans its screen's height at the right edge
    /// and stays put while shown — the column's, the side's just left of it,
    /// the tab's. What they show is placed inside them (see `Anchored`).
    static let columnWindowWidth: CGFloat = 80
    static let sideWindowWidth: CGFloat = 560

    private func placeStrip() {
        guard let p = strip, let s = railPosition.screen?.visibleFrame, !s.isEmpty else { return }
        let rail = RailModel.shared
        let anchor = railPosition.offset(in: s)
        if rail.anchor != anchor { rail.anchor = anchor }
        let column = RailAnchor.edgeWindow(in: s, width: AppDelegate.columnWindowWidth)
        if p.frame != column { p.setFrame(column, display: true) }
        if let sp = side {
            let f = RailAnchor.edgeWindow(in: s, width: AppDelegate.sideWindowWidth, inset: Rail.columnWidth)
            if sp.frame != f { sp.setFrame(f, display: true) }
        }
        if let tw = tabWindow, let ts = tabPosition.screen?.visibleFrame, !ts.isEmpty {
            let ta = tabPosition.offset(in: ts)
            if rail.tabAnchor != ta { rail.tabAnchor = ta }
            let f = RailAnchor.edgeWindow(in: ts, width: 30)
            if tw.frame != f { tw.setFrame(f, display: true) }
        }
    }

    /// Where `size` sits, anchored at `y` from the top, at the right of `f`.
    private func anchored(_ size: CGSize, at y: CGFloat, in f: NSRect) -> NSRect? {
        guard size.width > 0, size.height > 0 else { return nil }
        let top = Anchored.top(y, height: size.height, in: f.height)
        return NSRect(x: f.maxX - size.width, y: f.maxY - top - size.height, width: size.width, height: size.height)
    }

    /// Where the open rail's content is on screen: the column, and what is
    /// beside it when that takes clicks (a dot's pill never does).
    private func railRects() -> (column: NSRect?, side: NSRect?) {
        let rail = RailModel.shared
        guard rail.visible, let p = strip else { return (nil, nil) }
        let column = anchored(rail.columnSize, at: rail.anchor, in: p.frame)
        var beside: NSRect?
        if let sp = side {
            switch Rail.side(rail, Store.shared, otherSideOpen: Rail.otherSideOpen) {
            case .none, .pill: break
            default: beside = anchored(rail.sideSize, at: rail.anchor, in: sp.frame)
            }
        }
        return (column, beside)
    }

    private func tabRect() -> NSRect? {
        guard let tw = tabWindow, tabShown, !RailModel.shared.visible else { return nil }
        return anchored(CGSize(width: 30, height: Rail.tabHeight(Store.shared.state.railAgents, starting: Store.shared.starting)),
                        at: RailModel.shared.tabAnchor, in: tw.frame)
    }

    /// Distance from the screen's right edge to the trailing edge of every
    /// rail-side card (Agents, Question, Inbox, Desktops, Pairing) so they all
    /// sit along the same vertical gutter.
    private var sideGutter: CGFloat { usesMenuPanel ? 16 : Rail.columnWidth + 12 }

    /// The inbox's cards, at the top of its window.
    private func inboxRect() -> NSRect? {
        guard let w = inbox, w.isVisible, InboxModel.shared.shown, !InboxModel.shared.videoFullScreen else { return nil }
        let m = InboxModel.shared.size
        guard m.height > 0 else { return nil }
        let h = min(m.height, w.frame.height)
        return NSRect(x: w.frame.maxX - m.width, y: w.frame.maxY - h, width: m.width, height: h)
    }

    /// The visible Desktops card inside its padded transparent panel.
    private func desktopsRect() -> NSRect? {
        guard let w = desktops, w.isVisible, DesktopsModel.shared.shown else { return nil }
        let s = DesktopsModel.shared.cardSize
        guard s.width > 0, s.height > 0 else { return w.frame }
        let h = min(s.height, max(0, w.frame.height - 32))
        return NSRect(x: w.frame.maxX - 16 - s.width, y: w.frame.maxY - 16 - h, width: s.width, height: h)
    }

    /// The visible Pairing QR card inside its padded transparent panel.
    private func pairingRect() -> NSRect? {
        guard let w = pairing, w.isVisible, Pairing.shared.shown else { return nil }
        let s = Pairing.shared.cardSize
        guard s.width > 0, s.height > 0 else { return w.frame }
        let h = min(s.height, max(0, w.frame.height - 32))
        return NSRect(x: w.frame.maxX - 16 - s.width, y: w.frame.midY - h / 2, width: s.width, height: h)
    }

    enum SidePanel { case inbox, desktops, pairing }
    private var desktopsTicket = 0
    private var inboxTicket = 0
    private var inboxSurfacedGraceUntil: TimeInterval = 0
    private var pairingTicket = 0

    /// Hide all dedicated floating panels that share the rail's side slot
    /// (Inbox, Desktops, Pairing QR), leaving the rail column itself untouched.
    func hideSidePanels(except keep: SidePanel? = nil) {
        if keep != .inbox, InboxModel.shared.shown || inbox?.isVisible == true { hideInbox() }
        if keep != .desktops, DesktopsModel.shared.shown || desktops?.isVisible == true { hideDesktops() }
        if keep != .pairing, Pairing.shared.shown || pairing?.isVisible == true { hidePairing() }
    }

    /// Switching to the rail's Agents list: dismiss any competing side panel
    /// and stash the Ask bar if open.
    func prepareForRailAgents() {
        hideSidePanels()
        if let b = bar, b.isVisible { hideBar(keep: true) }
    }

    /// Pressing Esc in the Agents list (with an empty search filter): close
    /// the list and return keyboard focus to the previous app.
    func dismissRailOnEscape() {
        RailModel.shared.closeSide()
        edge.hide(returnFocus: true)
    }

    func dismissOverlays() {
        RailModel.shared.closeSide()
        edge.hide(returnFocus: false)
        closeMenuPanel()
        hideSidePanels()
    }

    func noteRailActivity() {
        edge.noteActivity()
    }

    func refreshFullScreenRail() {
        edge.refreshCoveredNow()
    }

    private func updateMouse() {
        // Menu tracking protects focus and dismissal, never pointer routing.
        // A panel left in click-through mode still animates but cannot receive
        // even its first click after the menu closes.
        if InboxModel.shared.videoFullScreen { return }
        let m = NSEvent.mouseLocation
        updateBarMouse()
        func gate(_ w: NSWindow?, _ r: NSRect?) {
            guard let w else { return }
            let take = r?.contains(m) ?? false
            if w.ignoresMouseEvents == take { w.ignoresMouseEvents = !take }
        }
        let r = railRects()
        gate(strip, r.column)
        gate(side, r.side)
        if let ib = inbox, ib.isVisible { gate(ib, inboxRect()) }
        if let dk = desktops, dk.isVisible { gate(dk, desktopsRect()) }
        if let pr = pairing, pr.isVisible { gate(pr, pairingRect()) }
        if let mp = menuPanel, mp.isVisible { gate(mp, menuRect()) }
    }

    // MARK: Command bar — shown instantly (used all day; no entrance animation)

    @objc func toggleBar() {
        if let b = bar, b.isVisible { hideBar(keep: true); return }
        dismissOverlays()
        if bar == nil {
            let p = Panels.floating(CommandBar(model: command), size: NSSize(width: 720, height: 560), key: true)
            p.onEscape = { [weak self] in self?.command.escape() }
            p.onPaste = { [weak self] in self?.command.attach(Attachments.read(.general)) ?? false }
            p.onUndo = { [weak self] in self?.command.restore() ?? false }
            p.onBackspace = { [weak self] in
                guard let m = self?.command, m.text.isEmpty, !m.naming else { return false }
                return m.dropToken()
            }
            p.onResign = { [weak self] in
                guard let self, let b = self.bar, b.isVisible else { return }
                switch self.command.phase {
                case .typing, .failed: self.hideBar(keep: true)
                default: break
                }
            }
            bar = p
        }
        command.open()
        // ⌘Tab-like: if you're in a session's terminal, ⏎ goes to the one before it.
        command.frontPane = popouts.first { $0.value.isKeyWindow || ($0.value.isMainWindow && NSApp.isActive) }?.key
        var t = Transaction()
        t.disablesAnimations = true
        withTransaction(t) { command.shown = true }
        placeBar()
        bar!.alphaValue = 1
        bar!.makeKeyAndOrderFront(nil)
    }

    private var barTop: (top: CGFloat, midX: CGFloat) {
        let s = Panels.screen
        return (s.minY + s.height * 0.78, s.midX)
    }

    /// Tall enough for the longest list; the bar sits at its top.
    static let barHeight: CGFloat = 600

    private var mouseGate: Timer?

    private func placeBar() {
        guard let b = bar else { return }
        let top = barTop.top.rounded()
        b.setFrame(NSRect(x: (barTop.midX - 360).rounded(), y: top - AppDelegate.barHeight,
                          width: 720, height: AppDelegate.barHeight), display: true)
    }

    /// Over the visible bar the window takes the mouse; elsewhere clicks go
    /// through to whatever is underneath.
    private func updateBarMouse() {
        guard let b = bar, b.isVisible else { return }
        let f = b.frame
        let h = command.size == .zero ? f.height : min(f.height, command.size.height)
        let visible = NSRect(x: f.minX, y: f.maxY - h, width: f.width, height: h).insetBy(dx: -4, dy: -4)
        let over = visible.contains(NSEvent.mouseLocation)
        if b.ignoresMouseEvents == over { b.ignoresMouseEvents = !over }
    }

    /// From the rail: close it without handing the keys back, then open the
    /// bar (pinned to an agent, when one was picked).
    func openBar(pinned: AgentInfo?) {
        dismissOverlays()
        if let b = bar, b.isVisible { b.makeKey() } else { toggleBar() }
        if let a = pinned { command.target = a.pane }
    }

    /// `keep`: the bar goes, what is in it stays for when it comes back (you
    /// clicked into another app, or ⌥⌥). Sending and Esc clear it.
    private func hideBar(keep: Bool = false) {
        if keep { command.left() }
        guard let b = bar, b.isVisible, command.shown else {
            // Already gone, or on its way out: only the clearing is left to do.
            bar?.orderOut(nil)
            if !keep { command.reset() }
            return
        }
        command.shown = false
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.17) { [weak self] in
            guard let self, !self.command.shown else { return }
            b.orderOut(nil)
            if !keep { self.command.reset() }
        }
    }

    // MARK: Take Reflex with you — a one-time QR beside the rail

    @objc func checkForUpdates() {
        dismissOverlays()
        Updater.check()
    }

    @objc func showPairing() {
        if Pairing.shared.shown { hidePairing(); return }
        RailModel.shared.closeSide()
        edge.hide(returnFocus: false)
        closeMenuPanel()
        if let b = bar, b.isVisible { hideBar(keep: true) }
        hideSidePanels(except: .pairing)
        if pairing == nil {
            let view = PairingHost(done: { [weak self] in self?.hidePairing() })
            let p = Panels.floating(view, size: NSSize(width: 332, height: 600), key: true)
            p.onEscape = { [weak self] in self?.hidePairing() }
            pairing = p
        }
        guard let w = pairing else { return }
        pairingTicket += 1
        let ticket = pairingTicket
        placePairing()
        TailnetState.shared.refresh()
        Pairing.shared.start()
        w.contentView?.layoutSubtreeIfNeeded()
        w.displayIfNeeded()
        w.ignoresMouseEvents = false
        w.orderFrontRegardless()
        w.makeKey()
        DispatchQueue.main.async { [weak self] in
            guard let self, self.pairingTicket == ticket else { return }
            Pairing.shared.shown = true
            self.updateMouse()
        }
    }

    private func placePairing() {
        guard let w = pairing, let frame = railPosition.screen?.visibleFrame, !frame.isEmpty else { return }
        let target = railPosition.card(in: frame, size: CGSize(width: 332, height: 600), gutter: sideGutter)
        if w.frame != target { w.setFrame(target, display: true) }
    }

    private func hidePairing() {
        pairingTicket += 1
        let ticket = pairingTicket
        Pairing.shared.shown = false
        Pairing.shared.stop()
        if RailModel.shared.hoverDot != nil { RailModel.shared.hoverDot = nil }
        if let w = pairing {
            w.ignoresMouseEvents = true
            if w.isKeyWindow { w.resignKey() }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.17) { [weak self] in
            guard let self, self.pairingTicket == ticket, !Pairing.shared.shown else { return }
            self.pairing?.orderOut(nil)
            Pairing.shared.reset()
        }
    }

    @objc func showDesktops() {
        if DesktopsModel.shared.shown { hideDesktops(); return }
        RailModel.shared.closeSide()
        edge.hide(returnFocus: false)
        closeMenuPanel()
        if let b = bar, b.isVisible { hideBar(keep: true) }
        hideSidePanels(except: .desktops)
        if desktops == nil {
            let view = DesktopsHost(
                openQR: { [weak self] in self?.showPairing() },
                openSetup: { [weak self] in
                    self?.hideDesktops()
                    self?.showSettings(pane: .setup)
                },
                done: { [weak self] in self?.hideDesktops() }
            )
            let p = Panels.floating(view, size: NSSize(width: 412, height: 580), key: true)
            p.onEscape = { [weak self] in self?.hideDesktops() }
            desktops = p
        }
        guard let w = desktops else { return }
        desktopsTicket += 1
        let ticket = desktopsTicket
        placeDesktops()
        DesktopsModel.shared.startPolling()
        w.ignoresMouseEvents = false
        w.orderFrontRegardless()
        w.makeKey()
        DispatchQueue.main.async { [weak self] in
            guard let self, self.desktopsTicket == ticket else { return }
            DesktopsModel.shared.shown = true
            self.updateMouse()
        }
    }

    private func placeDesktops() {
        guard let w = desktops, let frame = railPosition.screen?.visibleFrame, !frame.isEmpty else { return }
        let target = railPosition.card(in: frame, size: CGSize(width: 412, height: 580), gutter: sideGutter)
        if w.frame != target { w.setFrame(target, display: true) }
    }

    private func hideDesktops() {
        desktopsTicket += 1
        let ticket = desktopsTicket
        DesktopsModel.shared.shown = false
        DesktopsModel.shared.stopPolling()
        if RailModel.shared.hoverDot != nil { RailModel.shared.hoverDot = nil }
        if let w = desktops {
            w.ignoresMouseEvents = true
            if w.isKeyWindow { w.resignKey() }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.17) { [weak self] in
            guard let self, self.desktopsTicket == ticket, !DesktopsModel.shared.shown else { return }
            self.desktops?.orderOut(nil)
        }
    }

    // MARK: Inbox — grows out of the rail

    @objc func showInbox() {
        if InboxModel.shared.shown { hideInbox(); return }
        presentInbox()
    }

    /// Open the Feed (without toggling it closed if already open), optionally
    /// focusing a newly surfaced prompt card.
    func presentInbox(focusPromptId: Int? = nil) {
        if let focusPromptId {
            InboxModel.shared.requestedPromptId = focusPromptId
            inboxSurfacedGraceUntil = ProcessInfo.processInfo.systemUptime + 0.8
        }
        if inbox == nil {
            let view = InboxView(openPane: { [weak self] p in self?.showPane(p) },
                                 close: { [weak self] in self?.hideInbox() })
            let p = Panels.floating(view, size: NSSize(width: InboxView.width, height: 320), key: true)
            p.onEscape = { [weak self] in
                if InboxModel.shared.commentsOpenPostId != nil {
                    InboxModel.shared.commentsOpenPostId = nil
                } else if InboxModel.shared.hudHidden {
                    InboxModel.shared.hudHidden = false
                } else {
                    self?.hideInbox()
                }
            }
            p.onPaste = {
                let imgs = Attachments.read(.general, stageFiles: true)
                guard !imgs.isEmpty else { return false }
                InboxModel.shared.pendingPasteImages = imgs
                InboxModel.shared.pasteImagesTick += 1
                return true
            }
            inbox = p
        }
        if InboxModel.shared.shown {
            if focusPromptId != nil, let w = inbox, !InboxModel.shared.videoFullScreen, !w.isKeyWindow {
                w.orderFrontRegardless()
            }
            return
        }
        RailModel.shared.closeSide()
        edge.hide(returnFocus: false)
        closeMenuPanel()
        if let b = bar, b.isVisible { hideBar(keep: true) }
        hideSidePanels(except: .inbox)
        guard let w = inbox else { return }
        inboxTicket += 1
        let ticket = inboxTicket
        let s = railPosition.screen?.visibleFrame ?? Panels.screen
        InboxModel.shared.maxList = inboxMaxHeight(in: s) - 28
        placeInbox(in: s)
        w.level = .floating
        w.collectionBehavior.insert(.fullScreenAuxiliary)
        w.alphaValue = 1
        w.ignoresMouseEvents = false
        w.orderFrontRegardless()
        w.makeKey()
        DispatchQueue.main.async { [weak self] in
            guard let self, self.inboxTicket == ticket else { return }
            InboxModel.shared.shown = true
            self.updateMouse()
        }
    }

    private func inboxMaxHeight(in s: NSRect) -> CGFloat { min(840, s.height * 0.88) }

    /// Beside the rail: a window as tall as the inbox may grow, placed once
    /// as it opens; the cards sit at its top and it never resizes under them.
    private func placeInbox(in s: NSRect) {
        guard let w = inbox else { return }
        let h = inboxMaxHeight(in: s)
        let f = NSRect(x: (s.maxX - sideGutter - InboxView.width).rounded(), y: (s.midY - h / 2).rounded(),
                       width: InboxView.width, height: h.rounded())
        if w.frame != f { w.setFrame(f, display: true) }
    }

    private func setInboxVideoFullScreen(_ fullScreen: Bool) {
        if fullScreen {
            if let w = inbox {
                w.alphaValue = 0
                w.ignoresMouseEvents = true
                w.level = .normal
                w.collectionBehavior.remove(.fullScreenAuxiliary)
            }
            for panel in [strip, side, tabWindow] {
                panel?.alphaValue = 0
                panel?.ignoresMouseEvents = true
            }
            AppDelegate.activateSelf()
        } else {
            for panel in [strip, side, tabWindow] {
                panel?.alphaValue = 1
            }
            if let w = inbox {
                w.level = .floating
                w.collectionBehavior.insert(.fullScreenAuxiliary)
                w.alphaValue = 1
                if InboxModel.shared.shown {
                    w.ignoresMouseEvents = false
                    w.orderFrontRegardless()
                    w.makeKey()
                }
            }
            updateMouse()
        }
    }

    private func hideInbox() {
        inboxTicket += 1
        let ticket = inboxTicket
        InboxModel.shared.shown = false
        if InboxModel.shared.videoFullScreen {
            FullscreenVideoPresenter.shared.dismiss()
        }
        if RailModel.shared.hoverDot != nil { RailModel.shared.hoverDot = nil }
        if let w = inbox {
            w.ignoresMouseEvents = true
            if w.isKeyWindow { w.resignKey() }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.17) { [weak self] in
            guard let self, self.inboxTicket == ticket, !InboxModel.shared.shown else { return }
            self.inbox?.orderOut(nil)
        }
    }

    // MARK: Agent terminals

    /// An agent's terminal that is already open, brought to you wherever it
    /// is: on another Space or behind a full-screen app (it moves here),
    /// minimized, a background tab, or with Reflex not yet active.
    private func bringForward(_ w: NSWindow) {
        w.collectionBehavior.insert(.moveToActiveSpace)
        if w.isMiniaturized { w.deminiaturize(nil) }
        if let group = w.tabGroup, group.selectedWindow !== w { group.selectedWindow = w }
        NSApp.unhide(nil)
        AppDelegate.activateSelf()
        w.makeKeyAndOrderFront(nil)
        // Activation is cooperative and may land a moment later — or not at
        // all while another app holds it: show the window regardless, then
        // make it key once Reflex is active.
        w.orderFrontRegardless()
        // A new window (a terminal starting up) can take a little longer.
        for delay in [0.08, 0.35] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
                guard !w.isKeyWindow else { return }
                NSRunningApplication.current.activate(options: [.activateAllWindows])
                w.makeKeyAndOrderFront(nil)
            }
        }
    }

    /// Make Reflex the active app. From the Ask bar or the rail — panels that
    /// never activate Reflex — the app you were in is still active, and
    /// cooperative activation may turn a plain request down; the window would
    /// show, then lose to that app a moment later. So, when not active, also
    /// ask Launch Services to open Reflex, as a Dock click does.
    /// When activateSelf last went through Launch Services (its reopen
    /// event is ours, not the user's).
    static var selfActivatedAt = Date.distantPast

    /// In the Dock and ⌘Tab, or menu bar only, as Settings say. Without a
    /// Dock icon, Reflex still takes one while an agent's terminal window is
    /// open, so ⌘Tab and the Dock can bring it back; it goes when the last does.
    static func applyPolicy() {
        let terminals = !(current?.popouts.isEmpty ?? true)
        let want: NSApplication.ActivationPolicy = Settings.shared.regularApp || terminals ? .regular : .accessory
        if NSApp.activationPolicy() != want { NSApp.setActivationPolicy(want) }
    }

    static func activateSelf() {
        NSApp.activate()
        guard !NSApp.isActive else { return }
        selfActivatedAt = Date()
        let config = NSWorkspace.OpenConfiguration()
        config.activates = true
        config.addsToRecentItems = false
        NSWorkspace.shared.openApplication(at: Bundle.main.bundleURL, configuration: config) { _, _ in
            DispatchQueue.main.async { applyPolicy() }
        }
    }

    /// A session ended from Reflex: its terminal window goes too.
    func closedSession(_ pane: String) {
        popouts[pane]?.close()
        if command.target == pane { command.target = nil }
    }

    /// Surface the Feed when a machine event or prompt needs attention.
    func surfaceRail() {
        presentInbox()
    }

    func showPane(_ pane: String, forceLocal: Bool = false) {
        // A background session's note: attach it in herdr (then it is a pane).
        if pane.hasPrefix("bg:") {
            dismissOverlays()
            BackgroundWatch.open(pane)
            return
        }
        Recents.shared.touch(pane)
        // Opening a terminal on a paused/stopped sandbox automatically resumes it.
        let paneMachine = Machines.machine(of: pane)
        if !paneMachine.isEmpty, Sandbox.of(paneMachine) != nil, BoatLifetime.shared.needsWake(paneMachine) {
            BoatLifetime.shared.resume(paneMachine)
        }
        Store.shared.seen(pane)
        dismissOverlays()
        // The bar goes first, at once: left to fade while still key, it would
        // hand focus back to the app it came from as it left.
        // A request still being written waits for you; one just sent is done with.
        if let b = bar, b.isVisible {
            b.orderOut(nil)
            if case .sent = command.phase { command.reset() } else { command.left() }
        }
        if !forceLocal, HerdrCore.isCore(pane), Settings.shared.openCoreInHerdrApp {
            let folder = Store.shared.state.agents.first { $0.pane == pane }?.cwd
            Task { @MainActor [weak self] in
                if await HerdrApp.openAsync(terminal: pane, folder: folder, launch: false) { return }
                self?.showPane(pane, forceLocal: true)
            }
            return
        }
        // Bookkeeping aside, a terminal already open for it is the one to show.
        if let w = popouts[pane] ?? NSApp.windows.first(where: { $0.identifier?.rawValue == "terminal:" + pane && ($0.isVisible || $0.isMiniaturized) }) {
            popouts[pane] = w
            bringForward(w)
            return
        }
        NSLog("Reflex: new terminal window for %@", pane)
        let session = TerminalSession(pane: pane)
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 820, height: 540),
                         styleMask: [.titled, .closable, .resizable, .miniaturizable, .fullSizeContentView],
                         backing: .buffered, defer: false)
        let a = Store.shared.state.agents.first { $0.pane == pane }
        w.title = a.map { $0.label } ?? pane
        w.titleVisibility = .hidden
        w.titlebarAppearsTransparent = true
        w.backgroundColor = NSColor(hex: Themes.shared.current.background)
        w.appearance = NSAppearance(named: Themes.shared.current.isDark ? .darkAqua : .aqua)
        let titlebar = w.frame.height - w.contentLayoutRect.height
        w.contentView = NSHostingView(rootView: AgentPopout(session: session, titlebar: max(titlebar, 28)))
        w.isReleasedWhenClosed = false
        w.identifier = NSUserInterfaceItemIdentifier("terminal:" + pane)
        // One window per session — never merged into tabs, whatever the
        // system's "prefer tabs" setting says.
        w.tabbingMode = .disallowed
        w.center()
        Themes.shared.$current.sink { [weak w] t in
            w?.backgroundColor = NSColor(hex: t.background)
            w?.appearance = NSAppearance(named: t.isDark ? .darkAqua : .aqua)
        }.store(in: &bag)
        let closing = ObjectIdentifier(w)
        NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: w, queue: .main) { [weak self] _ in
            Task { @MainActor in
                session.detach()
                // Reopened meanwhile: that window is the pane's now, keep it.
                if let open = self?.popouts[pane], ObjectIdentifier(open) == closing { self?.popouts[pane] = nil }
                if self?.terminals[pane] === session { self?.terminals[pane] = nil }
                AppDelegate.applyPolicy()
            }
        }
        // Clicking between terminals counts as switching, for the bar's order.
        NotificationCenter.default.addObserver(forName: NSWindow.didBecomeKeyNotification, object: w, queue: .main) { _ in
            Task { @MainActor in Recents.shared.touch(pane); Store.shared.seen(pane) }
        }
        popouts[pane] = w
        terminals[pane] = session
        AppDelegate.applyPolicy()
        w.makeFirstResponder(session.view)
        // Shown the way an open one is brought back: activation is cooperative,
        // and a new window asked for once would open behind the app you're in.
        bringForward(w)
    }

    // MARK: Onboarding

    private var onboarding: NSWindow?

    @objc private func openGuide() { showOnboarding() }

    func showOnboarding(at step: Onboarding.Step = .welcome) {
        dismissOverlays()
        if onboarding == nil {
            let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 920, height: 600),
                             styleMask: [.titled, .closable, .fullSizeContentView], backing: .buffered, defer: false)
            w.titleVisibility = .hidden
            w.titlebarAppearsTransparent = true
            w.isMovableByWindowBackground = true
            w.isOpaque = false
            w.backgroundColor = .clear
            w.contentView = NSHostingView(rootView: OnboardingView())
            w.isReleasedWhenClosed = false
            NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: w, queue: .main) { _ in
                Task { @MainActor in Onboarding.shared.closed() }
            }
            Onboarding.shared.close = { [weak w] in w?.close() }
            onboarding = w
        }
        Onboarding.shared.begin(at: step)
        onboarding!.center()
        AppDelegate.activateSelf()
        onboarding!.makeKeyAndOrderFront(nil)
        // Seen even if macOS declines to activate Reflex (e.g. at login).
        onboarding!.orderFrontRegardless()
    }

    // MARK: Settings

    @objc func showSettings() { showSettings(pane: nil) }
    @objc func showAbout() { showSettings(pane: .about) }

    func showSettings(pane: SettingsPane?) {
        dismissOverlays()
        if let pane { SettingsNav.shared.pane = pane }
        if settings == nil {
            let host = NSHostingController(rootView: SettingsView())
            host.sceneBridgingOptions = [.toolbars, .title]
            let w = NSWindow(contentViewController: host)
            w.styleMask = [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView]
            w.toolbarStyle = .unified
            w.titlebarSeparatorStyle = .automatic
            w.setContentSize(NSSize(width: 820, height: 620))
            w.isReleasedWhenClosed = false
            w.setFrameAutosaveName("ReflexSettings")
            w.center()
            settings = w
        }
        AppDelegate.activateSelf()
        settings!.makeKeyAndOrderFront(nil)
    }
}
