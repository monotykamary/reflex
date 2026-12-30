import AppKit
import Combine
import SwiftTerm
import SwiftUI

// A raw terminal onto one agent: SwiftTerm runs `herdr agent attach <pane>` in
// a PTY, so this is the agent's own TUI — colors, keys, mouse and resizing go
// straight through. Themed with any Ghostty theme (Tokyo Night by default).
//
// herdr gives a terminal to one attached client at a time. When another has
// it — another window, or the same agent open on the Mac it runs on — this one
// shares it instead: `herdr terminal session observe` draws it live (any
// number of clients can), and what you type goes in through herdr's
// pane.send_text, so both windows see and type at once. The attached one sets
// the size; Take Over makes it this one. Taken from, it goes back to sharing
// rather than going blank.

@MainActor
final class TerminalSession: NSObject, ObservableObject, LocalProcessTerminalViewDelegate {
    let pane: String
    let view: AgentTerminalView
    @Published var attached = false
    @Published var ended = false
    /// Ended because another window (or terminal) has this agent: herdr
    /// gives a terminal to one attached client at a time.
    @Published var elsewhere = false
    /// Sharing: a live mirror while another client has the terminal; keys
    /// go in through herdr's API (see type(_:)).
    @Published var watching = false
    /// Keys typed while sharing, not yet sent, and whether a send is out:
    /// sent in order, a burst as one.
    private var outbox: [UInt8] = []
    private var sending = false
    /// FIFO pacing for standalone Enter (`\r`) right behind fast printable bursts
    /// over remote streams so remote TUIs never mistake fast typing + Enter for a
    /// pasted multi-line string (which inserts a newline instead of submitting).
    private var coreInputQueue: [Data] = []
    private var coreInputTimer: DispatchWorkItem?
    private var lastCorePrintableAt: Double = 0
    private var inCoreBracketedPaste = false
    /// The process ending now was ended on purpose, to start `next`.
    private var next: (() -> Void)?
    /// Where the attach script says why it stopped.
    private let why = FileManager.default.temporaryDirectory.appendingPathComponent("reflex-attach-\(UUID().uuidString)")
    /// The link under the pointer, for the ⌘-click hint, and where the
    /// pointer found it (top-left origin, in the window's content).
    @Published var link: (url: String, at: CGPoint)?
    private var bag = Set<AnyCancellable>()

    init(pane: String) {
        self.pane = pane
        view = AgentTerminalView(frame: NSRect(x: 0, y: 0, width: 680, height: 420),
                                 options: TerminalOptions(scrollback: 2000))
        super.init()
        view.processDelegate = self
        view.optionAsMetaKey = true
        view.machine = Machines.machine(of: pane)
        view.pane = pane
        view.onInput = { [weak self] data in
            guard let self else { return false }
            // herdr-core: keys go down the stream (nowhere while it opens).
            // Taking the size and sending keys use the same persistent stream,
            // in order. A read-only screen refresh must never take it back.
            if self.core {
                BoatLifetime.shared.noteActivity(on: Machines.machine(of: self.pane))
                if self.sizedElsewhere { self.takeSize() }
                self.stream?.prioritize()
                self.paintStream?.prioritize()
                self.sendCoreInput(Data(data))
                return true
            }
            guard self.watching else { return false }
            self.type(data)
            return true
        }
        view.onTerminalResponse = { [weak self] data in
            guard let self, self.core, !self.sizedElsewhere, self.projection == nil, self.screened else { return }
            self.stream?.write(Data(data))
        }
        view.onResize = { [weak self] cols, rows in
            guard let self, let stream = self.stream else { return }
            if self.sizedElsewhere { return self.takeSize() }
            self.cancelPaint()
            stream.facts(self.display())
            self.sizing.ask(cols: cols, rows: rows)
            stream.resize(cols: cols, rows: rows)
        }
        view.onFocus = { [weak self] on in
            guard let self else { return }
            if on, self.sizedElsewhere { return self.takeSize() }
            if on {
                self.stream?.prioritize()
                self.paintStream?.prioritize()
            }
            self.stream?.focus(on)
        }
        view.onLink = { [weak self] url, at in self?.link = url.map { ($0, at) } }
        TerminalScroll.install()
        TerminalScroll.views[ObjectIdentifier(view)] = view
        TerminalSelect.install()
        TerminalKeys.install()
        TerminalLinks.install()
        apply(Themes.shared.current, font: Themes.font(Themes.shared.fontFamily, size: Themes.shared.fontSize))
        Themes.shared.$current.combineLatest(Themes.shared.$fontSize, Themes.shared.$fontFamily)
            .sink { [weak self] t, s, f in self?.apply(t, font: Themes.font(f, size: s)) }
            .store(in: &bag)
        Settings.shared.$optimisticTyping
            .sink { [weak self] on in self?.view.setOptimisticEcho(on) }
            .store(in: &bag)
    }

    func apply(_ t: TermTheme, font: NSFont) {
        view.installColors(t.palette.map { hex in
            let c = NSColor(hex: hex).usingColorSpace(.sRGB) ?? .black
            return SwiftTerm.Color(red: UInt16(c.redComponent * 65535), green: UInt16(c.greenComponent * 65535),
                                   blue: UInt16(c.blueComponent * 65535))
        })
        view.nativeBackgroundColor = NSColor(hex: t.background)
        view.nativeForegroundColor = NSColor(hex: t.foreground)
        view.caretColor = NSColor(hex: t.cursor)
        view.selectedTextBackgroundColor = NSColor(hex: t.selection)
        view.font = font
        view.refreshEchoStyle(palette: t.palette)
        view.needsDisplay = true
        // Tell herdr-core too: it answers the program's color queries (OSC 11) with these
        // and, for one that asked to hear of it (mode 2031, as Claude Code's auto theme
        // does), says the scheme changed, so the program redraws for light or dark.
        stream?.facts(display(t))
    }

    // MARK: herdr-core

    /// An agent in herdr-core: its stream comes straight into this view, no
    /// process in between. Any number of viewers can have it at once, so
    /// there is no taking over and no sharing to fall back to: the one you
    /// last typed in, resized or focused sets its size, and the others show
    /// it at that size until they are used (CoreSize).
    var core: Bool { HerdrCore.isCore(pane) }
    /// The interactive stream stays open across paints. Reattaching it to
    /// refresh a screen would make this machine the last active viewer again.
    private var stream: CoreStream?
    private var projection: NativeObserver?
    private var openingProjection: NativeObserver?
    private var paintStream: CoreStream?
    private var openingPaint: CoreStream?
    private var paintRevision = 0
    private var reattaching = 0
    /// Whether the stream attached last has shown the screen yet.
    private var screened = false
    /// The terminal's facts as they change (`events.subscribe`): its size,
    /// which another window may set (see CoreSize).
    private var facts: CoreStream?
    private var factsLine = Data()
    private var sizing = CoreSize()
    private var stepping: DispatchWorkItem?
    /// Another window sets the size: this one watches at it (see CoreSize)
    /// until it is used again.
    @Published var sizedElsewhere = false
    /// Why a herdr-core stream ended ("killed", "exited", "not_found", "detached", …).
    @Published private(set) var endReason: String?
    /// The terminal itself ended (killed, exited, or already removed) rather than
    /// merely detaching or dropping the connection: reattaching won't bring it back.
    var terminalGone: Bool { ["killed", "exited", "not_found"].contains(endReason ?? "") }

    /// What this view looks like (the core answers programs' display
    /// queries with it): its colors, and its cell size in device pixels.
    /// (`theme`: the one being applied; `$current` publishes before `current` changes.)
    func display(_ theme: TermTheme? = nil) -> [String: Any] {
        let theme = theme ?? Themes.shared.current
        var d: [String: Any] = ["fg": theme.foreground, "bg": theme.background, "cursor": theme.cursor]
        let t = view.getTerminal()
        let scale = view.window?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2
        if t.cols > 0, t.rows > 0, view.bounds.width > 0 {
            d["cell"] = [Int((view.bounds.width / CGFloat(t.cols) * scale).rounded()),
                         Int((view.bounds.height / CGFloat(t.rows) * scale).rounded())]
        }
        return d
    }

    /// A blank view for the core's paint (CorePaint).
    private func freshScreen() {
        view.feedOutput(CorePaint.blank)
        view.resetKeys()
    }

    private func attachCore(reason: String) {
        NSLog("Reflex: attach %@ through herdr-core (%@)", pane, reason)
        endFacts()
        resetCoreInput()
        stream?.close()
        stream = nil
        ended = false
        endReason = nil
        elsewhere = false
        watching = false
        attached = true
        // A fresh screen at this window's size: the core paints it whole
        // (screen, history, modes).
        sizedElsewhere = false
        view.pin(nil)
        freshScreen()
        let own = view.ownGrid
        let cols = max(own.cols, 20), rows = max(own.rows, 5)
        let display = display()
        let pane = pane
        let began = Date()
        Task { @MainActor [weak self] in
            do {
                let s = try await CoreLink.shared.attach(pane, cols: cols, rows: rows, history: 2000, display: display)
                // (Where a blank window's time goes: herdr-core opening the
                // stream, or the screen coming over it.)
                let opened = Date().timeIntervalSince(began)
                if opened > 1 { NSLog("Reflex: %@ took %.1f s to attach", pane, opened) }
                guard let self else { return s.close() }
                guard self.attached, self.stream == nil else { return s.close() }
                self.stream = s
                self.sizing.painted()
                self.screened = false
                s.start(refreshInterval: { [weak self] in self?.outputInterval ?? 0 }, data: { [weak self] d in
                    guard let self, self.paintStream == nil, self.projection == nil else { return }
                    if !self.screened {
                        let first = Date().timeIntervalSince(began)
                        if first > 1 { NSLog("Reflex: %@ showed its screen %.1f s after attaching began", pane, first) }
                    }
                    self.view.feedOutput(ArraySlice([UInt8](d)))
                    self.screened = true
                }, closed: { [weak self] why in self?.coreEnded(why) })
                if self.view.window?.isKeyWindow == true { s.focus(true) }
                // Its size now, if the window changed while this opened.
                let now = self.view.ownGrid
                if now.cols != cols || now.rows != rows {
                    s.facts(self.display())
                    self.sizing.ask(cols: now.cols, rows: now.rows)
                    s.resize(cols: now.cols, rows: now.rows)
                    // The initial paint on `s` was rendered at the earlier size
                    // (including width-specific tab stops), and `followSize()`
                    // subscribes below after this resize is already queued:
                    // schedule a clean read-only paint once it settles.
                    self.soon { $0.swap() }
                }
                self.reattaching = 0
                self.followSize()
                // A stream that opens but never shows the screen (its machine's
                // line is busy): again, rather than a blank window for good.
                DispatchQueue.main.asyncAfter(deadline: .now() + 15) { [weak self, weak s] in
                    guard let self, let s, self.stream === s, self.attached, !self.screened else { return }
                    NSLog("Reflex: %@ showed nothing in 15 s; attaching again", self.pane)
                    self.attachCore(reason: "no screen in 15 s")
                }
            } catch {
                NSLog("Reflex: attach %@ through herdr-core failed: %@", pane, error.localizedDescription)
                self?.coreEnded((error as? HerdrCore.Failure)?.kind ?? "lost")
            }
        }
    }

    /// Its stream ended. Lost — the program (a kept terminal gets a new
    /// shell) or the line to the core (an update restarts it) — comes back:
    /// try again for a while. An exit or a kill is the end.
    private func coreEnded(_ why: String) {
        stream = nil
        endFacts()
        guard attached else { return }
        // Closed intentionally from Reflex: the window is closing, don't retry
        // or flash a Detached overlay.
        if Store.shared.isClosing(pane) {
            attached = false
            return
        }
        let back = ["lost", "unavailable", "timeout", "signaled", "server_stop", "stopped_by_restart", "holder_lost"]
        // (A paused/stopped or resuming sandbox isn't coming back on its own stream: wait for Resume.)
        let machine = Machines.machine(of: pane)
        let stopped = BoatLifetime.shared.isDown(machine) || BoatLifetime.shared.resuming.contains(machine)
        // Another machine's line can be slow for minutes (a busy sandbox):
        // its windows keep trying, every few seconds, for about ten.
        let remote = !Machines.machine(of: pane).isEmpty
        if back.contains(why), reattaching < (remote ? 230 : 30), !stopped {
            reattaching += 1
            DispatchQueue.main.asyncAfter(deadline: .now() + (reattaching > 30 ? 2.5 : 1)) { [weak self] in
                guard let self, self.attached, self.stream == nil else { return }
                self.attachCore(reason: "back after \(why)")
            }
            return
        }
        NSLog("Reflex: %@ ended in herdr-core (%@)", pane, why)
        attached = false
        endReason = why
        if terminalGone, !HerdrMove.shared.moving.contains(pane) {
            Store.shared.terminalEnded(pane)
        }
        withAnimation(Motion.enter) { ended = true }
    }

    /// Follow the terminal's size (once per window): another window sizing
    /// it, or this one's resize settling (CoreSize).
    private func followSize() {
        guard facts == nil else { return }
        let pane = pane
        Task { @MainActor [weak self] in
            guard let s = try? await CoreLink.shared.subscribe(pane) else { return }
            guard let self, self.attached, self.facts == nil else { return s.close() }
            self.facts = s
            s.start(data: { [weak self] d in self?.gotFacts(d) },
                    closed: { [weak self, weak s] _ in
                        // Lost with the line to the core: the next attach follows again.
                        guard let self, self.facts === s else { return }
                        self.facts = nil
                    })
            // A resize sent before `events.subscribe` finished opening won't
            // arrive as a `size` event; settle with a clean paint if stale.
            if self.sizing.stale { self.soon { $0.swap() } }
        }
    }

    private func gotFacts(_ d: Data) {
        factsLine.append(d)
        while let nl = factsLine.firstIndex(of: 0x0a) {
            let line = factsLine[factsLine.startIndex..<nl]
            factsLine.removeSubrange(factsLine.startIndex...nl)
            guard let v = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
                  let p = v["params"] as? [String: Any], p["type"] as? String == "size",
                  let size = p["data"] as? [String: Any],
                  let cols = size["cols"] as? Int, let rows = size["rows"] as? Int else { continue }
            cancelPaint()
            switch sizing.sized(cols: cols, rows: rows, own: view.ownGrid, following: sizedElsewhere) {
            case .stay: break
            case .repaint, .own: soon { $0.swap() }
            case .follow(let c, let r): soon { $0.swap(follow: (c, r)) }
            }
        }
    }

    /// Once the size has stayed put a moment (a window dragged sends many):
    /// the last step wins.
    private func soon(_ step: @escaping (TerminalSession) -> Void) {
        stepping?.cancel()
        let revision = paintRevision
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.paintRevision == revision else { return }
            step(self)
        }
        stepping = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15, execute: work)
    }

    /// Only real activity takes the size. Keep the interactive stream so a
    /// resize followed by keys reaches the core in that order, without an
    /// asynchronous attach racing another machine's activity.
    func takeSize() {
        guard core, attached, let stream else { return }
        cancelPaint()
        let own = view.ownGrid
        sizedElsewhere = false
        projection?.close()
        projection = nil
        stream.facts(display())
        sizing.ask(cols: own.cols, rows: own.rows)
        stream.resize(cols: own.cols, rows: own.rows)
        if view.window?.isKeyWindow == true { stream.focus(true) }
        swap()
    }

    /// A newer size or user action supersedes any delayed/in-flight paint.
    private func cancelPaint() {
        stepping?.cancel()
        stepping = nil
        paintRevision += 1
        openingProjection?.close()
        openingProjection = nil
        openingPaint?.close()
        openingPaint = nil
    }

    private var outputInterval: TimeInterval {
        guard let window = view.window, window.occlusionState.contains(.visible) else { return 0.2 }
        return window.isKeyWindow ? 1.0 / 60 : 1.0 / 20
    }

    /// Refresh from a read-only stream, whether following another window or
    /// repainting our own resize. Never close/reopen the interactive stream:
    /// even an attach at our current size can steal ownership from a newer
    /// viewer on another machine. Only replace the displayed stream when its
    /// first paint arrives; late paints cannot undo a newer size decision.
    private func swap(follow size: (cols: Int, rows: Int)? = nil, direct: Bool = false) {
        guard core, attached, let control = stream else { return }
        let own = view.ownGrid
        let cols = size?.cols ?? own.cols, rows = size?.rows ?? own.rows
        let display = display(), pane = pane, revision = paintRevision
        // Only followers may use synthesized rows. The current owner
        // must see all terminal queries and the original byte stream.
        if size != nil, !direct, let observer = NativeObserver(pane: pane, cols: cols, rows: rows) {
            openingProjection?.close()
            openingProjection = observer
            observer.start(interval: { [weak self] in self?.outputInterval ?? 0 }, paint: { [weak self, weak observer] bytes, reset in
                guard let self, let observer, self.attached, self.stream === control else { return }
                if self.openingProjection === observer && self.paintRevision == revision {
                    self.openingProjection = nil
                    self.projection?.close()
                    self.projection = observer
                    self.paintStream?.close()
                    self.paintStream = nil
                    self.sizing.painted()
                    withAnimation(Motion.enter) { self.sizedElsewhere = size != nil }
                    self.view.pin(size)
                }
                guard self.projection === observer else { return }
                if reset { self.freshScreen() }
                self.view.feedObserver(ArraySlice([UInt8](bytes)))
                self.screened = true
            }, failed: { [weak self, weak observer] in
                guard let self, let observer, self.attached, self.stream === control else { return }
                if self.openingProjection === observer {
                    self.openingProjection = nil
                    guard self.paintRevision == revision else { return }
                } else if self.projection === observer {
                    self.projection = nil
                    guard self.openingProjection == nil, self.openingPaint == nil,
                          self.sizedElsewhere, self.paintRevision == revision else { return }
                } else { return }
                self.swap(follow: size, direct: true)
            })
            return
        }
        Task { @MainActor [weak self] in
            guard let self, self.attached, self.stream === control, self.paintRevision == revision else { return }
            guard let s = try? await CoreLink.shared.attach(pane, cols: cols, rows: rows, history: 2000,
                                                            observe: true, display: display) else { return }
            guard self.attached, self.stream === control, self.paintRevision == revision else { return s.close() }
            self.openingPaint?.close()
            self.openingPaint = s
            var first = true
            s.start(refreshInterval: { [weak self] in self?.outputInterval ?? 0 }, data: { [weak self, weak s] d in
                guard let self, let s else { return }
                if first {
                    guard self.openingPaint === s, self.paintRevision == revision else { return }
                    first = false
                    self.paintStream?.close()
                    self.projection?.close()
                    self.projection = nil
                    self.paintStream = s
                    self.openingPaint = nil
                    self.sizing.painted()
                    withAnimation(Motion.enter) { self.sizedElsewhere = size != nil }
                    self.view.pin(size)
                    self.freshScreen()
                }
                guard self.paintStream === s else { return }
                self.view.feedObserver(ArraySlice([UInt8](d)))
                self.screened = true
            }, closed: { [weak self, weak s] _ in
                guard let self, let s else { return }
                if self.openingPaint === s { self.openingPaint = nil }
                if self.paintStream === s { self.paintStream = nil }
            })
        }
    }

    private func endFacts() {
        cancelPaint()
        projection?.close()
        projection = nil
        paintStream?.close()
        paintStream = nil
        sizedElsewhere = false
        facts?.close()
        facts = nil
        factsLine = Data()
    }

    /// Attach, retrying quietly: Herdr refuses an attach while a read is in
    /// flight. A terminal takes one attached client. One left behind by a
    /// Reflex that was killed or crashed is ended first (see endOrphans); one
    /// that is live — another window — keeps it, and this window says so and
    /// offers to take it (`takeover`), rather than the two taking it in turns.
    func attach(takeover: Bool = false, reason: String) {
        if core { return attachCore(reason: reason) }
        if switchFromRunning({ [weak self] in self?.attach(takeover: takeover, reason: reason) }) { return }
        NSLog("Reflex: attach %@ (%@%@)", pane, reason, takeover ? ", taking over" : "")
        ended = false
        endReason = nil
        elsewhere = false
        watching = false
        view.resetKeys()
        TerminalSession.endOrphans(pane: pane)
        try? FileManager.default.removeItem(at: why)
        let script = """
        \(Self.waitForTunnel)
        err=$(mktemp -t reflex-attach)
        for i in 1 2 3 4 5 6 7 8 9 10; do
          herdr agent attach "$4" $3 2>"$err"; status=$?
          # Taken by another window, or held by one (a client just ended may
          # still hold it for a moment: ask again a few times first).
          if grep -q "taken over" "$err"; then echo elsewhere > "$2"; rm -f "$err"; exit 1; fi
          [ $status = 0 ] && { rm -f "$err"; exit 0; }
          if grep -q "already has an attached client" "$err"; then
            [ $i -lt 2 ] && { sleep 0.2; continue; }
            echo elsewhere > "$2"; rm -f "$err"; exit 1
          fi
          # A window not laid out yet (opened at launch) is a 0×0 terminal, and
          # another Mac's tunnel may be reconnecting: both pass in a moment.
          grep -q -e retry -e "zero-sized" -e server_not_running "$err" || { cat "$err"; { printf 'error '; cat "$err"; } > "$2"; rm -f "$err"; exit 1; }
          printf '\\033[2J\\033[H'; sleep 0.3
        done
        rm -f "$err"; exit 1
        """
        view.startProcess(executable: "/bin/sh", args: ["-c", script, "reflex-attach", pane, why.path, takeover ? "--takeover" : "", herdrPane],
                          environment: herdrEnv())
        attached = true
        watchExit()
    }

    /// Watch without taking the terminal: herdr streams the screen as ANSI
    /// frames (JSON lines, base64), drawn here as they come; the size follows
    /// this window's (the stream restarts on a resize). Keys go nowhere.
    func watch(reason: String) {
        if core { return attachCore(reason: reason) }
        if switchFromRunning({ [weak self] in self?.watch(reason: reason) }) { return }
        NSLog("Reflex: watch %@ (%@)", pane, reason)
        ended = false
        endReason = nil
        elsewhere = false
        view.resetKeys()
        let script = """
        stty -echo -icanon 2>/dev/null
        printf '\\033[?25l'
        while :; do
          resized=
          trap 'resized=1; kill $obs 2>/dev/null' WINCH
          herdr terminal session observe "$1" --cols "$(tput cols)" --rows "$(tput lines)" 2>/dev/null |
            /usr/bin/perl -MJSON::PP -MMIME::Base64 -ne '$|=1; my $d = eval { decode_json($_) } or next;
              exit 0 if $d->{type} eq "terminal.closed";
              print decode_base64($d->{bytes}) if $d->{type} eq "terminal.frame"' &
          obs=$!
          wait $obs
          [ -n "$resized" ] || exit 0
          pkill -P $$ -f "terminal session observe" 2>/dev/null
        done
        """
        view.startProcess(executable: "/bin/sh", args: ["-c", script, "reflex-watch", herdrPane, pane],
                          environment: herdrEnv())
        attached = true
        watching = true
        watchExit()
    }

    private func resetCoreInput() {
        coreInputTimer?.cancel()
        coreInputTimer = nil
        coreInputQueue.removeAll()
        lastCorePrintableAt = 0
        inCoreBracketedPaste = false
    }

    private func sendCoreInput(_ data: Data) {
        guard !data.isEmpty else { return }
        let isRemote = !Machines.machine(of: pane).isEmpty
        if !isRemote && coreInputQueue.isEmpty {
            stream?.write(data)
            return
        }
        coreInputQueue.append(data)
        drainCoreInput()
    }

    private func drainCoreInput() {
        guard coreInputTimer == nil else { return }
        let enterGap: Double = 0.070
        while !coreInputQueue.isEmpty {
            let chunk = coreInputQueue[0]
            let str = String(decoding: chunk, as: UTF8.self)
            let startsPaste = str.contains("\u{1b}[200~")
            let endsPaste = str.contains("\u{1b}[201~")
            let isStandaloneEnter = !inCoreBracketedPaste && !startsPaste && chunk.count == 1 && chunk[chunk.startIndex] == 0x0d
            if isStandaloneEnter {
                let elapsed = ProcessInfo.processInfo.systemUptime - lastCorePrintableAt
                if lastCorePrintableAt > 0 && elapsed < enterGap {
                    let delay = enterGap - elapsed
                    let item = DispatchWorkItem { [weak self] in
                        MainActor.assumeIsolated {
                            guard let self else { return }
                            self.coreInputTimer = nil
                            self.lastCorePrintableAt = 0
                            self.drainCoreInput()
                        }
                    }
                    coreInputTimer = item
                    DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: item)
                    return
                }
                lastCorePrintableAt = 0
            } else {
                if startsPaste { inCoreBracketedPaste = true }
                if chunk.contains(where: { ($0 >= 0x20 && $0 <= 0x7e) || $0 >= 0x80 }) {
                    lastCorePrintableAt = ProcessInfo.processInfo.systemUptime
                } else {
                    lastCorePrintableAt = 0
                }
                if endsPaste { inCoreBracketedPaste = false }
            }
            coreInputQueue.removeFirst()
            stream?.write(chunk)
        }
    }

    private func type(_ data: ArraySlice<UInt8>) {
        outbox.append(contentsOf: data)
        guard !sending else { return }
        sending = true
        Task { @MainActor in
            var sentPrintable = false
            while !outbox.isEmpty {
                let chunk = outbox
                outbox = []
                let str = String(decoding: chunk, as: UTF8.self)
                // Never coalesce a trailing standalone Enter with preceding text so
                // TUI paste detectors don't turn fast typing + Enter into a newline.
                if !str.contains("\u{1b}[200~"), str.count > 1, str.hasSuffix("\r"),
                   !str.dropLast().contains("\r"), !str.dropLast().contains("\n") {
                    let prefix = String(str.dropLast())
                    await Client.local.type(pane, prefix)
                    try? await Task.sleep(nanoseconds: 70_000_000)
                    await Client.local.type(pane, "\r")
                    sentPrintable = false
                } else if str == "\r" && sentPrintable {
                    try? await Task.sleep(nanoseconds: 70_000_000)
                    await Client.local.type(pane, "\r")
                    sentPrintable = false
                } else {
                    await Client.local.type(pane, str)
                    sentPrintable = chunk.contains(where: { ($0 >= 0x20 && $0 <= 0x7e) || $0 >= 0x80 })
                }
            }
            sending = false
        }
    }

    /// The process started last, until its end is handled.
    private var live: pid_t = 0

    /// SwiftTerm misses a process that ends at once: it watches for the exit
    /// only after the fork, and its end-of-output path doesn't report it. A
    /// quick failure (a tunnel not up yet) left the window blank. So look too:
    /// gone without a word, it is reaped here and handled as an end.
    private func watchExit() {
        guard let pid = view.process?.shellPid, pid > 0 else { return }
        live = pid
        check(pid)
    }

    private func check(_ pid: pid_t) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in
            guard let self, self.live == pid else { return }
            var status: Int32 = 0
            if waitpid(pid, &status, WNOHANG) == pid || self.view.process?.running == false {
                NSLog("Reflex: %@ ended unreported; handling it", self.pane)
                self.handleEnd()
            } else {
                self.check(pid)
            }
        }
    }

    /// SwiftTerm says a process ended before it lets go of it, and ignores a
    /// start until it has: wait for that (briefly) before starting the next.
    private func whenStopped(_ then: @escaping () -> Void, tries: Int = 40) {
        guard view.process?.running == true, tries > 0 else { return then() }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in
            self?.whenStopped(then, tries: tries - 1)
        }
    }

    /// Ends what runs now and starts `then` once it has: true if it had to.
    private func switchFromRunning(_ then: @escaping () -> Void) -> Bool {
        guard attached, let pid = view.process?.shellPid, pid > 0 else { return false }
        next = then
        kill(-pid, SIGKILL)
        return true
    }

    /// Another Mac's terminal opened while its tunnel is (re)connecting, at
    /// launch say: wait until its herdr answers through it (a socket file can
    /// be left from before; `status server` succeeds either way, so read it),
    /// a little, before trying.
    private static let waitForTunnel = """
    if [ -n "$HERDR_SOCKET_PATH" ]; then
      i=0; until herdr status server --json 2>/dev/null | grep -q '"running":true'; do
        [ $i = 0 ] && printf 'Connecting…\\r'; i=$((i+1)); [ $i -ge 40 ] && break; sleep 0.5
      done
    fi
    """

    /// The pane's id in its own herdr (another Mac's, through the tunnel).
    private var herdrPane: String { Machines.route(pane)?.pane ?? pane }

    private func herdrEnv() -> [String] {
        var env = Daemon.shared.childEnvironment()
        env["TERM"] = "xterm-256color"
        env["COLORTERM"] = "truecolor"
        // On another machine: its herdr, through the tunnel (see Machines).
        if let remote = Machines.route(pane) {
            env["HERDR_SOCKET_PATH"] = remote.sock
            env["HERDR_SESSION"] = nil
        }
        return env.map { "\($0.key)=\($0.value)" }
    }

    func detach() {
        if core {
            attached = false
            resetCoreInput()
            stream?.close()
            stream = nil
            endFacts()
        }
        // The attach runs in its own session (setsid): end the whole group.
        // herdr's client ignores SIGTERM and could outlive the window,
        // keeping the pane from the next one.
        if attached, let pid = view.process?.shellPid, pid > 0 { kill(-pid, SIGKILL) }
        if attached { view.terminate() }
        attached = false
        watching = false
        next = nil
        // What was killed here ends unheard: nothing comes next.
        live = 0
        try? FileManager.default.removeItem(at: why)
        view.clearOptimisticEcho()
        TerminalScroll.views[ObjectIdentifier(view)] = nil
        TerminalSelect.toAgent[ObjectIdentifier(view)] = nil
    }

    /// Attach scripts for this pane whose Reflex is gone (killed, crashed):
    /// their parent is launchd. Their clients would hold the terminal.
    static func endOrphans(pane: String) {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/ps")
        p.arguments = ["-axo", "pid=,ppid=,command="]
        let out = Pipe()
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return }
        let text = String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        p.waitUntilExit()
        for line in text.split(separator: "\n") {
            let f = line.split(separator: " ", maxSplits: 2, omittingEmptySubsequences: true)
            guard f.count == 3, f[1] == "1", let pid = Int32(f[0]),
                  f[2].hasPrefix("/bin/sh -c "),
                  f[2].contains(" reflex-attach \(pane) ") || f[2].hasSuffix(" reflex-attach \(pane)") || f[2].hasSuffix(" \(pane)") && f[2].contains(" reflex-watch ")
            else { continue }
            NSLog("Reflex: ending an orphaned attach to %@ (%d)", pane, pid)
            kill(-pid, SIGKILL)
        }
    }

    // MARK: LocalProcessTerminalViewDelegate

    nonisolated func sizeChanged(source: LocalProcessTerminalView, newCols: Int, newRows: Int) {}
    nonisolated func setTerminalTitle(source: LocalProcessTerminalView, title: String) {}
    nonisolated func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?) {}
    nonisolated func processTerminated(source: TerminalView, exitCode: Int32?) {
        Task { @MainActor in self.handleEnd() }
    }

    /// The process ended (SwiftTerm said so, or watchExit saw it): start what
    /// comes next — the one asked for, sharing when another has the terminal,
    /// or the ended state.
    private func handleEnd() {
        guard live != 0 else { return }
        live = 0
        attached = false
        if let next {
            self.next = nil
            whenStopped(next)
            return
        }
        if watching {
            NSLog("Reflex: watching %@ ended", pane)
            watching = false
            withAnimation(Motion.enter) { ended = true }
            return
        }
        let said = (try? String(contentsOf: why, encoding: .utf8)) ?? ""
        let elsewhere = said.hasPrefix("elsewhere")
        NSLog("Reflex: attach to %@ ended%@", pane, elsewhere ? " (open elsewhere)" : said.isEmpty ? "" : ": " + said.trimmingCharacters(in: .whitespacesAndNewlines))
        // Another window or Mac has it: share it.
        if elsewhere {
            whenStopped { [weak self] in self?.watch(reason: "open elsewhere") }
            return
        }
        withAnimation(Motion.enter) { ended = true }
    }
}

/// Hosts the terminal at exactly the size it shows. SwiftTerm reserves a
/// scroller's width — even an overlay scroller's, which draws nothing — until
/// it is hidden, and hiding it hands that width back: the grid is then never
/// wider than the window, so a line's last column can't fall off the edge.
final class TerminalContainer: NSView {
    let term: LocalProcessTerminalView

    init(term: LocalProcessTerminalView) {
        self.term = term
        super.init(frame: .zero)
        wantsLayer = true
        layer?.masksToBounds = true
        addSubview(term)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func layout() {
        super.layout()
        // Hidden first, then sized: the columns follow the width left over.
        var hid = false
        for case let scroller as NSScroller in term.subviews where !scroller.isHidden {
            scroller.isHidden = true
            hid = true
        }
        // setFrameSize recomputes them even when the size is unchanged, as it
        // is when the first layout finds a size set with the scroller shown.
        // It also repaints the whole terminal, and the window lays out again
        // whenever its header changes: so only then, or when the size moved.
        term.frame.origin = .zero
        if hid || term.frame.size != bounds.size { term.setFrameSize(bounds.size) }
    }
}

private struct TerminalHost: NSViewRepresentable {
    let session: TerminalSession
    func makeNSView(context: Context) -> TerminalContainer { TerminalContainer(term: session.view) }
    func updateNSView(_ v: TerminalContainer, context: Context) {}
}

/// Scrolling in an agent terminal. herdr's attach client (like most TUIs) runs
/// in the alternate screen with mouse reporting on, where there is no local
/// scrollback: the wheel must reach the program as mouse wheel events (SGR),
/// or as arrow keys in an alternate screen without mouse reporting. Only a
/// plain shell falls back to SwiftTerm's own scrollback.
@MainActor
enum TerminalScroll {
    private static var monitor: Any?
    private static var carry: CGFloat = 0
    static var views: [ObjectIdentifier: LocalProcessTerminalView] = [:]

    static func install() {
        guard monitor == nil else { return }
        monitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { e in
            guard let view = views.values.first(where: { $0.window === e.window && $0.window != nil }) else { return e }
            let p = view.convert(e.locationInWindow, from: nil)
            guard view.bounds.contains(p) else { return e }
            // The text moves out from under a link's hint; the next move finds what's there.
            if let agentView = view as? AgentTerminalView {
                agentView.hover(at: nil, command: false)
                agentView.clearOptimisticEcho()
            }
            return handle(e, view: view, at: p) ? nil : e
        }
    }

    private static func handle(_ e: NSEvent, view: LocalProcessTerminalView, at p: NSPoint) -> Bool {
        let t = view.getTerminal()
        let mouse = t.mouseMode != .off
        guard mouse || t.isCurrentBufferAlternate else { return false }
        // Trackpads report many small precise deltas; turn them into whole lines.
        let unit: CGFloat = e.hasPreciseScrollingDeltas ? 18 : 1
        carry += e.scrollingDeltaY / unit
        let lines = Int(carry.rounded(.towardZero))
        guard lines != 0 else { return true }
        carry -= CGFloat(lines)
        let up = lines > 0
        let cols = max(t.cols, 1), rows = max(t.rows, 1)
        let width = view.bounds.width
        let col = min(cols - 1, max(0, Int(p.x / max(width, 1) * CGFloat(cols))))
        let row = min(rows - 1, max(0, Int((view.bounds.height - p.y) / max(view.bounds.height, 1) * CGFloat(rows))))
        for _ in 0..<min(abs(lines), 12) {
            if mouse {
                let flags = t.encodeButton(button: up ? 4 : 5, release: false,
                                           shift: e.modifierFlags.contains(.shift),
                                           meta: e.modifierFlags.contains(.option),
                                           control: e.modifierFlags.contains(.control))
                t.sendEvent(buttonFlags: flags, x: col, y: row)
            } else {
                view.send(txt: t.applicationCursor ? (up ? "\u{1b}OA" : "\u{1b}OB") : (up ? "\u{1b}[A" : "\u{1b}[B"))
            }
        }
        return true
    }
}

/// Selecting text in an agent terminal. herdr's attach turns mouse reporting
/// on, so a drag goes to the program: right inside an agent that selects for
/// itself, useless in the plain shell left after it exits. So with no agent in
/// the pane the mouse stays here (drag selects, ⌘C copies), and Shift-drag
/// selects anywhere, as in Ghostty.
@MainActor
enum TerminalSelect {
    private static var monitor: Any?
    /// Per terminal: whether its pane has an agent to give the mouse to.
    static var toAgent: [ObjectIdentifier: Bool] = [:]
    /// The terminal a Shift-drag is selecting in, until the button comes up.
    private static var holding: LocalProcessTerminalView?

    static func set(_ view: LocalProcessTerminalView, agent: Bool) {
        toAgent[ObjectIdentifier(view)] = agent
        if holding !== view { view.allowMouseReporting = agent }
    }

    static func install() {
        guard monitor == nil else { return }
        monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .leftMouseUp]) { e in
            if e.type == .leftMouseUp {
                // Back to the agent once the terminal has seen the release.
                if holding != nil { DispatchQueue.main.async { release() } }
                return e
            }
            guard e.modifierFlags.contains(.shift),
                  let view = TerminalScroll.views.values.first(where: { $0.window === e.window && $0.window != nil }),
                  view.bounds.contains(view.convert(e.locationInWindow, from: nil)) else { return e }
            holding = view
            view.allowMouseReporting = false
            return e
        }
    }

    private static func release() {
        guard let v = holding else { return }
        holding = nil
        v.allowMouseReporting = toAgent[ObjectIdentifier(v)] ?? true
    }
}

/// An agent's terminal: links under the pointer, and keys that can go through
/// herdr instead of the process. SwiftTerm speaks the kitty keyboard protocol
/// an agent asks for through herdr (Claude Code's Shift-Return newline,
/// pi's Option-Up), and with it off sends modified keys as Ghostty does.
final class AgentTerminalView: LocalProcessTerminalView {
    /// A new process starts with legacy keys: whatever a killed client pushed
    /// (`CSI > flags u`) was never popped, so pop it all.
    func resetKeys() {
        hasScreenOutput = false
        echoEngine?.reset()
        // Sync SwiftTerm's internal cursorHidden to false alongside the view so
        // the next CSI ?25l always triggers hideCursor(source:).
        feed(text: "\u{1b}[?25h\u{1b}[<99u")
        cursorHidden = false
    }

    // MARK: Optimistic typing

    private var cursorHidden = false
    private var hasScreenOutput = false
    private var echoPalette: [UInt32] = []
    private var echoEngine: OptimisticEchoEngine?
    private var echoOverlay: OptimisticEchoOverlay?

    private func ensureEchoEngine() -> OptimisticEchoEngine {
        if let e = echoEngine { return e }
        let e = OptimisticEchoEngine(
            enabled: Settings.shared.optimisticTyping,
            isRemote: !machine.isEmpty,
            readScreen: { [weak self] in
                guard let self else { return nil }
                return SwiftTermEchoScreen(view: self, cursorHidden: self.cursorHidden, palette: self.echoPalette)
            },
            onRender: { [weak self] state in
                self?.renderEchoOverlay(state)
            }
        )
        echoEngine = e
        return e
    }

    func setOptimisticEcho(_ enabled: Bool) {
        ensureEchoEngine().enabled = enabled
    }

    func clearOptimisticEcho() {
        echoEngine?.reset()
    }

    func refreshEchoStyle(palette: [String]? = nil) {
        if let palette {
            echoPalette = palette.compactMap { SwiftTermEchoScreen.hexToRGB($0) }
        }
        echoEngine?.reset()
        echoOverlay?.needsDisplay = true
    }

    private func echoCellMetrics() -> (width: CGFloat, height: CGFloat, yOffset: CGFloat) {
        let scale = window?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2
        let ascent = CTFontGetAscent(font)
        let descent = CTFontGetDescent(font)
        let leading = CTFontGetLeading(font)
        let rawHeight = ceil(ascent + descent + leading)
        let glyph = font.glyph(withName: "W")
        let rawWidth = font.advancement(forGlyph: glyph).width
        let w = max(1, (rawWidth * scale).rounded() / scale)
        let h = max(min(ceil(rawHeight * scale) / scale, 8192), 1)
        return (w, h, ceil(descent + leading))
    }

    private func renderEchoOverlay(_ state: EchoOverlayState?) {
        guard let state, (!state.text.isEmpty || state.clearCols > 0) else {
            if echoOverlay?.isHidden == false { prepareOverlayHandoff() }
            echoOverlay?.isHidden = true
            setCaretCoveredByOverlay(false)
            return
        }
        let overlay: OptimisticEchoOverlay
        if let existing = echoOverlay {
            overlay = existing
        } else {
            let v = OptimisticEchoOverlay()
            addSubview(v, positioned: .above, relativeTo: nil)
            echoOverlay = v
            overlay = v
        }
        let m = echoCellMetrics()
        let x = CGFloat(state.col) * m.width
        let y = bounds.height - CGFloat(state.row + 1) * m.height
        let width = CGFloat(state.clearCols) * m.width
        overlay.frame = NSRect(x: x, y: y, width: width, height: m.height)
        let bgColor: NSColor
        if let rgb = state.bgRGB {
            bgColor = NSColor(
                srgbRed: CGFloat((rgb >> 16) & 0xff) / 255.0,
                green: CGFloat((rgb >> 8) & 0xff) / 255.0,
                blue: CGFloat(rgb & 0xff) / 255.0,
                alpha: 1.0
            )
        } else {
            bgColor = nativeBackgroundColor
        }
        overlay.update(
            text: state.text,
            showCaret: state.showCaret,
            cellWidth: m.width,
            yOffset: m.yOffset,
            font: font,
            foreground: nativeForegroundColor,
            background: bgColor,
            caret: caretColor
        )
        // SwiftTerm may reattach the native caret above us on partial echoes.
        // Only the prediction owns the visible cursor until the echo settles.
        setCaretCoveredByOverlay(state.showCaret)
        overlay.isHidden = false
    }

    override func showCursor(source: Terminal) {
        cursorHidden = false
        super.showCursor(source: source)
    }

    override func hideCursor(source: Terminal) {
        cursorHidden = true
        super.hideCursor(source: source)
    }

    override func dataReceived(slice: ArraySlice<UInt8>) {
        if !slice.isEmpty { hasScreenOutput = true }
        super.dataReceived(slice: slice)
        if let e = echoEngine, e.needsReconcile, !getTerminal().synchronizedOutputActive {
            e.onOutputApplied()
        }
    }

    // MARK: Links

    /// ⌘-click opens a link, as in Ghostty: an OSC 8 hyperlink, or a URL just
    /// written out (pi and Claude Code print them plain, which SwiftTerm
    /// ignores). Over one, ⌘ turns the pointer into a hand, and `onLink`
    /// reports it, with where the pointer met it, for the hint under the
    /// pointer. The clicks are TerminalLinks'.
    var onLink: ((String?, CGPoint) -> Void)?
    /// Keys and pastes on their way to the process: true takes them (a shared
    /// terminal types through herdr instead).
    var onInput: ((ArraySlice<UInt8>) -> Bool)?
    /// Escape-sequence query replies emitted by SwiftTerm during `feed(...)`
    /// (DA/DSR/OSC/DECRQM). Never user input and never allowed to steal size.
    var onTerminalResponse: ((ArraySlice<UInt8>) -> Void)?
    private var feeding = false

    func feedObserver(_ bytes: ArraySlice<UInt8>) {
        ObserverPaint.apply(bytes, to: getTerminal()) { feedOutput(bytes) }
    }

    func feedOutput(_ bytes: ArraySlice<UInt8>) {
        if !bytes.isEmpty { hasScreenOutput = true }
        feeding = true
        defer { feeding = false }
        feed(byteArray: bytes)
        if let e = echoEngine, e.needsReconcile, !getTerminal().synchronizedOutputActive {
            e.onOutputApplied()
        }
    }

    func feedOutput(_ text: String) {
        if !text.isEmpty { hasScreenOutput = true }
        feeding = true
        defer { feeding = false }
        feed(text: text)
        if let e = echoEngine, e.needsReconcile, !getTerminal().synchronizedOutputActive {
            e.onOutputApplied()
        }
    }

    override func send(source: Terminal, data: ArraySlice<UInt8>) {
        if feeding {
            onTerminalResponse?(data)
            return
        }
        super.send(source: source, data: data)
    }

    override func send(source: TerminalView, data: ArraySlice<UInt8>) {
        if hasScreenOutput && pinned == nil {
            ensureEchoEngine().handleInput(data)
        } else {
            echoEngine?.reset()
        }
        if let onInput, onInput(data) { return }
        super.send(source: source, data: data)
    }

    // MARK: Size and focus

    /// The grid's size whenever it changes, and whether this view has the
    /// keyboard: a herdr-core stream has no process to tell (SwiftTerm only
    /// reports a size to one), so the view says it.
    var onResize: ((Int, Int) -> Void)?
    var onFocus: ((Bool) -> Void)?
    private var grid = (cols: 0, rows: 0)
    /// A grid not this frame's: the terminal's own size while another window
    /// sets it (TerminalSession.swap). A layout pass whose natural cell grid
    /// didn't change keeps it; a real resize of the window ends it (the window
    /// is being used).
    private var pinned: (cols: Int, rows: Int)?

    /// The grid this window holds, pinned or not.
    var ownGrid: (cols: Int, rows: Int) {
        let t = getTerminal()
        return pinned == nil || grid.cols == 0 ? (t.cols, t.rows) : grid
    }

    override func setFrameSize(_ newSize: NSSize) {
        let same = newSize == frame.size
        super.setFrameSize(newSize)
        let t = getTerminal()
        if let pinned {
            // Sub-cell layout jitter, scroller toggles, or SwiftUI overlay pill
            // passes must never unpin or steal size unless the window's natural
            // cell grid actually changed.
            if same || (grid.cols > 0 && t.cols == grid.cols && t.rows == grid.rows) {
                if t.cols != pinned.cols || t.rows != pinned.rows { pin(pinned) }
                return
            }
            self.pinned = nil
            grid = (t.cols, t.rows)
            onResize?(t.cols, t.rows)
            return
        }
        guard t.cols != grid.cols || t.rows != grid.rows else { return }
        grid = (t.cols, t.rows)
        echoEngine?.reset()
        onResize?(t.cols, t.rows)
    }

    /// Pin the grid to a size (nil: back to the frame's). The terminal's
    /// own resize, not the view's: that one soft-resets, and wraparound back
    /// on would draw a program that turned it off in the wrong places.
    func pin(_ size: (cols: Int, rows: Int)?) {
        echoEngine?.reset()
        let t = getTerminal()
        if let size {
            if pinned == nil, grid.cols == 0 { grid = (t.cols, t.rows) }
            pinned = size
            if t.cols != size.cols || t.rows != size.rows { t.resize(cols: size.cols, rows: size.rows) }
        } else {
            guard pinned != nil else { return }
            pinned = nil
            if t.cols != grid.cols || t.rows != grid.rows { t.resize(cols: grid.cols, rows: grid.rows) }
        }
        needsDisplay = true
    }

    /// Focus follows its window: one terminal per window, which has the
    /// keyboard while the window is key.
    private var keyWatch: [NSObjectProtocol] = []

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        keyWatch.forEach(NotificationCenter.default.removeObserver)
        keyWatch = []
        guard let w = window else { return }
        for (name, on) in [(NSWindow.didBecomeKeyNotification, true), (NSWindow.didResignKeyNotification, false)] {
            keyWatch.append(NotificationCenter.default.addObserver(forName: name, object: w, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    if !on { self?.echoEngine?.reset() }
                    self?.onFocus?(on)
                }
            })
        }
    }

    // MARK: Images

    /// The Mac its agent runs on ("" for this one; see Machines), and its pane.
    var machine = "" {
        didSet { echoEngine?.isRemote = !machine.isEmpty }
    }
    var pane = ""

    /// ⌘V with an image (a screenshot, a file copied in Finder) pastes its
    /// path, as a drop into Ghostty does, and the agent reads it: Claude Code
    /// makes it an [Image]. One on another Mac gets a copy there first.
    /// Text pastes as always.
    override func paste(_ sender: Any) {
        let images = Attachments.read(.general)
        guard !images.isEmpty else { return super.paste(sender) }
        let machine = machine
        Task { @MainActor in
            var paths = images.map(\.url.path)
            if !machine.isEmpty {
                do {
                    // herdr-core puts a file beside the terminal, on its machine.
                    paths = HerdrCore.isCore(pane) ? try await Attachments.put(images.map(\.url), beside: pane)
                        : try await Attachments.copy(images.map(\.url), to: machine)
                } catch {
                    NSLog("Reflex: pasting an image to %@: %@", machine, (error as? Attachments.NotCopied)?.why ?? "\(error)")
                    NSSound.beep()
                    return
                }
            }
            let text = paths.map(Self.escaped).joined(separator: " ")
            if terminal.bracketedPasteMode { send(txt: "\u{1b}[200~") }
            send(txt: text)
            if terminal.bracketedPasteMode { send(txt: "\u{1b}[201~") }
        }
    }

    /// A path as a shell (and a terminal drop) writes it: backslashes before
    /// anything but plain characters.
    private static func escaped(_ path: String) -> String {
        let plain = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "/._-+,@"))
        return path.unicodeScalars.map { plain.contains($0) ? String($0) : "\\" + String($0) }.joined()
    }
    private(set) var hovered: String?
    private var hoverArea: NSTrackingArea?
    /// Owns the tracking area: SwiftTerm's own mouseMoved would also send
    /// each move to a program that asked for motion, so it can't be the owner.
    private lazy var hoverOwner = HoverOwner(self)

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let hoverArea { removeTrackingArea(hoverArea) }
        let area = NSTrackingArea(rect: .zero, options: [.activeInKeyWindow, .inVisibleRect, .mouseMoved, .mouseEnteredAndExited],
                                  owner: hoverOwner, userInfo: nil)
        addTrackingArea(area)
        hoverArea = area
    }

    func hover(at p: NSPoint?, command: Bool) {
        let url = p.flatMap { link(at: $0) }
        if url != hovered {
            hovered = url
            // Window content coordinates, top-left origin, as SwiftUI lays out.
            let w = p.map { convert($0, to: nil) } ?? .zero
            onLink?(url, CGPoint(x: w.x, y: (window?.contentView?.bounds.height ?? 0) - w.y))
        }
        if p != nil { (url != nil && command ? NSCursor.pointingHand : NSCursor.iBeam).set() }
    }

    private final class HoverOwner: NSResponder {
        weak var view: AgentTerminalView?
        init(_ view: AgentTerminalView) { self.view = view; super.init() }
        required init?(coder: NSCoder) { fatalError() }
        override func mouseMoved(with e: NSEvent) {
            guard let v = view else { return }
            v.hover(at: v.convert(e.locationInWindow, from: nil), command: e.modifierFlags.contains(.command))
        }
        override func mouseExited(with e: NSEvent) { view?.hover(at: nil, command: false) }
    }

    /// The link under a point in the view, if any.
    func link(at p: NSPoint) -> String? {
        let t = getTerminal()
        let glyph = font.glyph(withName: "W")
        let cell = CGSize(width: font.advancement(forGlyph: glyph).width,
                          height: ceil(CTFontGetAscent(font) + CTFontGetDescent(font) + CTFontGetLeading(font)))
        guard cell.width > 0, cell.height > 0, p.x >= 0, p.y >= 0 else { return nil }
        let col = Int(p.x / cell.width), row = Int((bounds.height - p.y) / cell.height)
        guard col < t.cols, row < t.rows, let line = t.getLine(row: row) else { return nil }
        if let payload = line[col].getPayload() as? String, let semi = payload.firstIndex(of: ";") {
            let url = String(payload[payload.index(after: semi)...])
            if AgentTerminalView.opens(url) { return url }
        }
        // One character per column, so a match's offset is its column.
        let text = String((0..<t.cols).map { c -> Character in
            let ch = line[c].getCharacter()
            return ch == "\u{0}" || ch.unicodeScalars.count != 1 ? " " : ch
        })
        let ns = text as NSString
        for m in AgentTerminalView.urls.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            var url = ns.substring(with: m.range)
            // Sentence punctuation after a link isn't part of it; a closing
            // bracket is only when the link opened one.
            while let last = url.last, ".,;:!?'\"".contains(last)
                    || (last == ")" && url.filter { $0 == "(" }.count < url.filter { $0 == ")" }.count)
                    || (last == "]" && !url.contains("[")) {
                url.removeLast()
            }
            if col >= m.range.location && col < m.range.location + url.utf16.count && AgentTerminalView.opens(url) { return url }
        }
        return nil
    }

    private static let urls = try! NSRegularExpression(pattern: #"(?:https?|file)://[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+"#)

    /// Web and file links only: an OSC 8 link can name any scheme.
    static func opens(_ url: String) -> Bool {
        guard let scheme = URL(string: url)?.scheme?.lowercased() else { return false }
        return ["http", "https", "file", "mailto"].contains(scheme)
    }
}

/// Read-only adapter exposing SwiftTerm's visible viewport grid to `OptimisticEchoEngine`.
private struct SwiftTermEchoScreen: EchoScreen {
    let view: AgentTerminalView
    let cursorHidden: Bool
    let themeBgRGB: UInt32
    private let themeFgRGB: UInt32
    private let baseContrast: Double
    private let palette: [UInt32]

    init(view: AgentTerminalView, cursorHidden: Bool, palette: [UInt32]) {
        self.view = view
        self.cursorHidden = cursorHidden
        let bg = Self.nsColorToRGB(view.nativeBackgroundColor) ?? 0x1a1b26
        let fg = Self.nsColorToRGB(view.nativeForegroundColor) ?? 0xc0caf5
        self.themeBgRGB = bg
        self.themeFgRGB = fg
        self.baseContrast = abs(Self.lum(fg) - Self.lum(bg))
        self.palette = palette
    }

    private var terminal: Terminal { view.getTerminal() }
    var cols: Int { terminal.cols }
    var rows: Int { terminal.rows }
    var isAlternate: Bool { terminal.isCurrentBufferAlternate }
    var isScrolledUp: Bool { view.canScroll && view.scrollPosition < 0.999 }
    var isSyncing: Bool { terminal.synchronizedOutputActive }
    var cursorX: Int { terminal.getCursorLocation().x }
    var cursorY: Int { terminal.viewportCursorRow }

    private static func nsColorToRGB(_ c: NSColor) -> UInt32? {
        guard let s = c.usingColorSpace(.sRGB) else { return nil }
        let r = UInt32(max(0, min(255, Int((s.redComponent * 255.0).rounded()))))
        let g = UInt32(max(0, min(255, Int((s.greenComponent * 255.0).rounded()))))
        let b = UInt32(max(0, min(255, Int((s.blueComponent * 255.0).rounded()))))
        return (r << 16) | (g << 8) | b
    }

    static func hexToRGB(_ hex: String) -> UInt32? {
        let s = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        guard s.count == 6, let v = UInt32(s, radix: 16) else { return nil }
        return v
    }

    private static func lum(_ rgb: UInt32) -> Double {
        let r = Double((rgb >> 16) & 0xff)
        let g = Double((rgb >> 8) & 0xff)
        let b = Double(rgb & 0xff)
        return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0
    }

    private func ansi256ToRGB(_ code: UInt8) -> UInt32 {
        let idx = Int(code)
        if idx < 16 {
            return idx < palette.count ? palette[idx] : 0x808080
        }
        if idx <= 231 {
            let n = idx - 16
            let r = n / 36
            let g = (n % 36) / 6
            let b = n % 6
            let map: (Int) -> UInt32 = { $0 == 0 ? 0 : UInt32(55 + $0 * 40) }
            return (map(r) << 16) | (map(g) << 8) | map(b)
        }
        let v = UInt32(8 + (idx - 232) * 10)
        return (v << 16) | (v << 8) | v
    }

    private func resolveColor(_ color: Attribute.Color) -> UInt32? {
        switch color {
        case .defaultColor, .defaultInvertedColor:
            return nil
        case .ansi256(let code):
            return ansi256ToRGB(code)
        case .trueColor(let r, let g, let b):
            return (UInt32(r) << 16) | (UInt32(g) << 8) | UInt32(b)
        }
    }

    func cell(row: Int, col: Int) -> EchoCell {
        guard row >= 0, row < rows, col >= 0, col < cols, let line = terminal.getLine(row: row) else {
            return .blank
        }
        let cd = line[col]
        let raw = cd.getCharacter()
        let ch: Character = raw == "\u{0}" ? " " : raw
        let style = cd.attribute.style
        let isDim = style.contains(.dim)
        let bgRGB = resolveColor(cd.attribute.bg)

        var isMuted = isDim
        if !isMuted {
            switch cd.attribute.fg {
            case .defaultColor, .defaultInvertedColor:
                break
            case .ansi256(8):
                isMuted = true
            case .ansi256(let code):
                let fgRGB = ansi256ToRGB(code)
                isMuted = Self.isMutedRGB(fgRGB, bgRGB: bgRGB ?? themeBgRGB, baseContrast: baseContrast)
            case .trueColor(let r, let g, let b):
                let fgRGB = (UInt32(r) << 16) | (UInt32(g) << 8) | UInt32(b)
                isMuted = Self.isMutedRGB(fgRGB, bgRGB: bgRGB ?? themeBgRGB, baseContrast: baseContrast)
            }
        }

        return EchoCell(ch: ch, isInverse: style.contains(.inverse), isDim: isDim, isMuted: isMuted, bgRGB: bgRGB)
    }

    private static func isMutedRGB(_ fgRGB: UInt32, bgRGB: UInt32, baseContrast: Double) -> Bool {
        guard baseContrast > 0.15 else { return false }
        let r = Int((fgRGB >> 16) & 0xff)
        let g = Int((fgRGB >> 8) & 0xff)
        let b = Int(fgRGB & 0xff)
        let chroma = max(r, max(g, b)) - min(r, min(g, b))
        let contrast = abs(lum(fgRGB) - lum(bgRGB))
        return chroma <= 72 && contrast < baseContrast * 0.58
    }

    func rowText(_ row: Int) -> String {
        guard row >= 0, row < rows, let line = terminal.getLine(row: row) else { return "" }
        return String((0..<cols).map { c -> Character in
            let ch = line[c].getCharacter()
            return ch == "\u{0}" || ch.unicodeScalars.count != 1 ? " " : ch
        })
    }
}

/// Cell-aligned non-destructive overlay rendering optimistic keystrokes above SwiftTerm.
private final class OptimisticEchoOverlay: NSView {
    private var text = ""
    private var showCaret = true
    private var cellWidth: CGFloat = 8
    private var yOffset: CGFloat = 3
    private var font: NSFont = .monospacedSystemFont(ofSize: 13, weight: .regular)
    private var foreground: NSColor = .textColor
    private var background: NSColor = .textBackgroundColor
    private var caret: NSColor = .textColor

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
    }

    required init?(coder: NSCoder) { fatalError() }

    override var isOpaque: Bool { false }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    func update(
        text: String,
        showCaret: Bool,
        cellWidth: CGFloat,
        yOffset: CGFloat,
        font: NSFont,
        foreground: NSColor,
        background: NSColor,
        caret: NSColor
    ) {
        self.text = text
        self.showCaret = showCaret
        self.cellWidth = cellWidth
        self.yOffset = yOffset
        self.font = font
        self.foreground = foreground
        self.background = background
        self.caret = caret
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let ctx = NSGraphicsContext.current?.cgContext, (!text.isEmpty || showCaret || bounds.width > 0) else { return }
        ctx.saveGState()
        background.setFill()
        ctx.fill(bounds)

        let muted = foreground.withAlphaComponent(0.72)
        let attrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: muted,
        ]
        var idx = 0
        for ch in text {
            let x = CGFloat(idx) * cellWidth
            if ch != " " {
                let line = CTLineCreateWithAttributedString(NSAttributedString(string: String(ch), attributes: attrs))
                ctx.textMatrix = .identity
                ctx.textPosition = CGPoint(x: x, y: yOffset)
                CTLineDraw(line, ctx)
            }
            idx += 1
        }

        // Subtle dotted underline under predicted span (Mosh-style visual cue).
        let spanWidth = CGFloat(idx) * cellWidth
        if spanWidth > 0 {
            ctx.setStrokeColor(foreground.withAlphaComponent(0.45).cgColor)
            ctx.setLineWidth(1)
            ctx.setLineDash(phase: 0, lengths: [1.5, 2.0])
            let uy = max(1, yOffset - 2.0)
            ctx.move(to: CGPoint(x: 0, y: uy))
            ctx.addLine(to: CGPoint(x: spanWidth, y: uy))
            ctx.strokePath()
        }

        if showCaret {
            let cx = spanWidth
            if cx + cellWidth <= bounds.width + 0.5 {
                caret.withAlphaComponent(0.42).setFill()
                ctx.fill(CGRect(x: cx, y: 0, width: cellWidth, height: bounds.height))
            }
        }
        ctx.restoreGState()
    }
}

/// The Mac's line keys, as Ghostty sends them: ⌘⌫ clears the line (^U),
/// ⌘← and ⌘→ go to its start and end (^A, ^E). SwiftTerm drops ⌘⌫ and moves
/// by a word for the other two.
@MainActor
enum TerminalKeys {
    private static var monitor: Any?

    static func install() {
        guard monitor == nil else { return }
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { e in
            guard e.modifierFlags.intersection([.command, .option, .control, .shift]) == .command,
                  let view = TerminalScroll.views.values.first(where: { $0.window === e.window && $0.window != nil }),
                  let first = e.window?.firstResponder as? NSView, first.isDescendant(of: view) else { return e }
            switch e.keyCode {
            case 51: view.send(txt: "\u{15}")
            case 123: view.send(txt: "\u{01}")
            case 124: view.send(txt: "\u{05}")
            default: return e
            }
            return nil
        }
    }
}

/// ⌘-click on a link in an agent terminal opens it, and the click goes no
/// further: not to SwiftTerm's selection, nor to the agent. ⌘ pressed or let
/// go over a link swaps the pointer.
@MainActor
enum TerminalLinks {
    private static var monitor: Any?
    /// The link a ⌘-click went down on: opened if it comes up on it too.
    private static var pressed: (view: AgentTerminalView, url: String)?

    static func install() {
        guard monitor == nil else { return }
        monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .leftMouseDragged, .leftMouseUp, .flagsChanged]) { e in
            guard let view = TerminalScroll.views.values.first(where: { $0.window === e.window && $0.window != nil }) as? AgentTerminalView
            else { return e }
            let p = view.convert(e.locationInWindow, from: nil)
            switch e.type {
            case .flagsChanged:
                // A key event: where the pointer is has to be asked.
                guard let w = view.window, w.isKeyWindow else { return e }
                let at = view.convert(w.mouseLocationOutsideOfEventStream, from: nil)
                view.hover(at: view.bounds.contains(at) ? at : nil, command: e.modifierFlags.contains(.command))
                return e
            case .leftMouseDown:
                guard e.modifierFlags.contains(.command), view.bounds.contains(p), let url = view.link(at: p) else { return e }
                pressed = (view, url)
                return nil
            case .leftMouseDragged:
                return pressed == nil ? e : nil
            default:
                guard let (v, url) = pressed else { return e }
                pressed = nil
                if v === view, view.link(at: p) == url, let u = URL(string: url) { NSWorkspace.shared.open(u) }
                return nil
            }
        }
    }
}

struct AgentPopout: View {
    @ObservedObject var session: TerminalSession
    /// The window's title-bar height: the header shares that row with the traffic lights.
    var titlebar: CGFloat = 28
    @ObservedObject var store = Store.shared
    @ObservedObject var themes = Themes.shared
    @ObservedObject private var move = HerdrMove.shared
    @ObservedObject private var lifetime = BoatLifetime.shared
    @Environment(\.accessibilityReduceMotion) private var reduce
    @State private var hintSize = CGSize.zero

    private var agent: AgentInfo? { store.state.agents.first { $0.pane == session.pane } }
    private var theme: TermTheme { themes.current }

    var body: some View {
        VStack(spacing: 0) {
            header
            ZStack {
                TerminalHost(session: session)
                    .padding(.top, 4)
                    .padding(.leading, 10)
                    .padding(.trailing, 4)
                    .padding(.bottom, 6)
                if session.watching {
                    // Top right, small: the input box is at the bottom, and you type here too.
                    VStack {
                        HStack(spacing: 8) {
                            Spacer()
                            HStack(spacing: 8) {
                                Image(systemName: "rectangle.on.rectangle").font(.system(size: 11, weight: .semibold))
                                Text("Shared").font(.system(size: 12, weight: .semibold))
                                Button("Take Over") { session.attach(takeover: true, reason: "take over") }
                                    .buttonStyle(.glassProminent).controlSize(.small)
                            }
                            .padding(.leading, 12).padding(.trailing, 6).padding(.vertical, 5)
                            .raySurface(Capsule())
                            .help("Another window or Mac has \(agent?.kind ?? "the agent") open too: both see it and type here. That one sets the size; Take Over makes it this one, with the mouse.")
                        }
                        .padding(10)
                        Spacer()
                    }
                    .transition(.surface(reduce: reduce))
                }
                if session.sizedElsewhere && !session.ended {
                    // herdr-core: another window has the size; this one shows
                    // the terminal at it. Clicking or typing here takes it back.
                    VStack {
                        HStack(spacing: 8) {
                            Spacer()
                            HStack(spacing: 8) {
                                Image(systemName: "rectangle.on.rectangle").font(.system(size: 11, weight: .semibold))
                                Text("Sized elsewhere").font(.system(size: 12, weight: .semibold))
                                Button("Take Back") { session.takeSize() }
                                    .buttonStyle(.glassProminent).controlSize(.small)
                            }
                            .padding(.leading, 12).padding(.trailing, 6).padding(.vertical, 5)
                            .raySurface(Capsule())
                            .help("Another window or Mac has \(agent?.kind ?? "the agent") open and set its size, so it shows here at that size. Click or type here to make it this window's again.")
                        }
                        .padding(10)
                        Spacer()
                    }
                    .transition(.surface(reduce: reduce))
                }
                // An agent asking to move, or a move under way: top centre.
                VStack {
                    MoveBanner(pane: session.pane, tint: Color(hex: theme.foreground))
                        .padding(10)
                    Spacer()
                }
                .animation(Motion.micro, value: MoveRequests.shared.pending)
                // (Closed to move: the banner says where it's going. Its boat
                // machine stopped: said at once, even while its stream hangs on.)
                let host = Machines.machine(of: session.pane)
                if (session.ended || lifetime.isDown(host) || lifetime.resuming.contains(host))
                    && !move.moving.contains(session.pane) && move.notes[session.pane] == nil {
                    VStack(spacing: 10) {
                        let machine = Machines.machine(of: session.pane)
                        if lifetime.isDown(machine) || lifetime.resuming.contains(machine) {
                            // boat stopped its machine (an hour idle) or lost it
                            // (unreachable): its disk is kept, and its agents
                            // start again where they were.
                            // (An instabox box Reflex paused keeps its programs: Resume
                            // carries on, nothing starts again.)
                            let lost = lifetime.downWhy[machine] == "error"
                            let svc = Sandbox.of(machine) ?? .gcp
                            let paused = svc == .instabox && !lost
                            let isResuming = lifetime.resuming.contains(machine)
                            Text(isResuming ? "Resuming \(machine)…" : lost ? "\(machine) stopped answering" : paused ? "\(machine) paused" : "\(machine) stopped").font(Type.title)
                            Text(lost ? "\(svc.title) lost the machine it runs on. Its disk is kept; Resume starts it again with \(agent?.kind ?? "this session") where it was."
                                      : paused ? "Reflex pauses an instabox box after \(BoatLifetime.idleLabel(for: machine)) idle. Its programs are kept as they were; Resume carries on with \(agent?.kind ?? "this session") where it left off."
                                      : svc == .gcp ? "Reflex stops a Google Cloud VM after \(BoatLifetime.idleLabel(for: machine)) idle. Its disk is kept; Resume starts it again with \(agent?.kind ?? "this session") where it was."
                                      : "boat stops a machine after an hour idle. Its disk is kept for 14 days; Resume starts it again with \(agent?.kind ?? "this session") where it was.")
                                .font(.system(size: 12)).foregroundStyle(Ink.dim).multilineTextAlignment(.center).frame(maxWidth: 360)
                            if let why = lifetime.problem[machine] {
                                Text(why).font(.system(size: 12)).foregroundStyle(Tone.blocked).multilineTextAlignment(.center).frame(maxWidth: 360)
                            }
                            Button(lifetime.resuming.contains(machine) ? "Resuming…" : "Resume") {
                                lifetime.resume(machine)
                            }
                            .buttonStyle(.glassProminent)
                            .disabled(lifetime.resuming.contains(machine))
                        } else if session.elsewhere {
                            Text("Open in another window").font(Type.title)
                            Text("herdr shows \(agent?.kind ?? "an agent") in one window at a time.")
                                .font(.system(size: 12)).foregroundStyle(Ink.dim)
                            Button("Take It Back") { session.attach(takeover: true, reason: "take back") }.buttonStyle(.glassProminent)
                        } else if session.terminalGone {
                            Text("Session ended").font(Type.title)
                            Text(session.endReason == "exited" ? "The terminal exited." : "This terminal was closed.")
                                .font(.system(size: 12)).foregroundStyle(Ink.dim)
                            Button("Close Window") { AppDelegate.current?.closedSession(session.pane) }
                                .buttonStyle(.glassProminent)
                        } else {
                            Text("Detached from \(agent?.kind ?? "the agent")").font(Type.title)
                            Button("Reattach") { session.attach(reason: "reattach") }.buttonStyle(.glassProminent)
                        }
                    }
                    .padding(18)
                    .raySurface(RoundedRectangle(cornerRadius: 18, style: .continuous))
                    .transition(.surface(reduce: reduce))
                }
            }
        }
        .background(Color(hex: theme.background))
        .environment(\.colorScheme, theme.isDark ? .dark : .light)
        .ignoresSafeArea(edges: .top)
        .frame(minWidth: 520, minHeight: 320)
        .onAppear { session.attach(reason: "window opened") }
        // An agent takes the mouse; the shell it leaves behind gives it back.
        .onChange(of: agent == nil, initial: true) { _, gone in TerminalSelect.set(session.view, agent: !gone) }
        .onDisappear { session.detach() }
        // Its boat machine back (here, or Resume in Settings): the agent is in
        // the same terminal again.
        .onChange(of: lifetime.back[Machines.machine(of: session.pane)]) { _, _ in
            // (A stream left hanging by the stop goes too.)
            session.detach()
            session.attach(reason: "machine resumed")
        }
        .overlay(alignment: .topLeading) {
            if let link = session.link, !session.ended {
                GeometryReader { g in
                    linkHint
                        .fixedSize()
                        .onGeometryChange(for: CGSize.self) { $0.size } action: { hintSize = $0 }
                        .offset(hintOffset(at: link.at, in: g.frame(in: .global)))
                }
                .allowsHitTesting(false)
                .transition(.opacity)
                .id(link.url)
            }
        }
        .animation(Motion.micro, value: session.link?.url)
    }

    /// Just under the pointer, as a tooltip sits; above it at the window's
    /// foot, and never past either side. The pointer is in window content
    /// coordinates; the frame (below the title bar) is too.
    private func hintOffset(at p: CGPoint, in frame: CGRect) -> CGSize {
        let x = min(max(8, p.x - frame.minX - 6), frame.width - hintSize.width - 8)
        let y = p.y - frame.minY
        let below = y + 14
        return CGSize(width: x, height: below + hintSize.height > frame.height - 8 ? y - hintSize.height - 10 : below)
    }

    /// What a link under the pointer does; the link itself is right there.
    private var linkHint: some View {
        Text("⌘-click to open")
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(Color(hex: theme.foreground))
            .padding(.horizontal, 9)
            .padding(.vertical, 4)
            .background(Color(hex: theme.background).opacity(0.94), in: Capsule())
            .overlay(Capsule().strokeBorder(Color(hex: theme.foreground).opacity(0.15)))
            .shadow(color: .black.opacity(0.18), radius: 6, y: 2)
    }

    /// One line, exactly as tall as the title bar, so it sits level with the
    /// traffic lights.
    private var header: some View {
        HStack(spacing: 8) {
            // The title bar's own part: a double-click does what System
            // Settings says (the header covers the real title bar, which
            // never sees it), and a drag moves the window.
            HStack(spacing: 8) {
                AgentGlyph(status: agent?.status ?? "unknown", size: 10, pulse: store.pulses[session.pane] ?? 0, machine: Machines.machine(of: session.pane))
                HStack(spacing: 5) {
                    if let kind = agent?.kind, !kind.isEmpty {
                        HarnessLogo(harness: kind, size: 14, tile: false, templateColor: Color(hex: theme.foreground))
                    }
                    Text(agent.map { "\($0.kind) · \($0.folder)" } ?? session.pane)
                        .font(.system(size: 13, weight: .semibold))
                        .lineLimit(1)
                }
                // Its profile and another Mac's name, as in the rail.
                ProfileChip(kind: agent?.kind ?? "", profile: agent?.profile)
                MachineChip(machine: Machines.machine(of: session.pane))
                Text(agent.map { [$0.status, $0.title].filter { !$0.isEmpty }.joined(separator: " · ") } ?? "no agent")
                    .font(.system(size: 12))
                    .opacity(0.55)
                    .lineLimit(1)
                    .contentTransition(.interpolate)
                Spacer(minLength: 8)
            }
            .frame(maxHeight: .infinity)
            .contentShape(Rectangle())
            .onTapGesture(count: 2) {
                if let w = NSApp.windows.first(where: { $0.identifier?.rawValue == "terminal:" + session.pane }) { TitleBarClick.perform(w) }
            }
            .gesture(WindowDragGesture())
            .allowsWindowActivationEvents(true)
            if session.attached && !session.watching && !session.core {
                Button { session.watch(reason: "let go") } label: {
                    Image(systemName: "rectangle.on.rectangle").font(.system(size: 11, weight: .medium))
                }
                .buttonStyle(.borderless)
                .foregroundStyle(Color(hex: theme.foreground).opacity(0.6))
                .help("Share: let another window or Mac have the size and mouse; this one still sees and types")
            }
            SandboxPauseButton(machine: Machines.machine(of: session.pane), tint: Color(hex: theme.foreground).opacity(0.6))
            MoveButton(agent: agent, tint: Color(hex: theme.foreground).opacity(0.6))
            OpenInButton(agent: agent, pane: session.pane, tint: Color(hex: theme.foreground).opacity(0.6))
            CloseSessionButton(pane: session.pane, tint: Color(hex: theme.foreground).opacity(0.6))
        }
        .foregroundStyle(Color(hex: theme.foreground))
        .padding(.leading, 78)
        .padding(.trailing, 10)
        .frame(height: titlebar)
    }
}

/// Pauses the sandbox a session runs in (an instabox box keeps its programs
/// and costs only its disk), or stops it (boat has no pause; its disk is
/// kept), as Settings → Machines does: one click arms it, the next acts.
/// Only for a sandbox Reflex made or was given, and only while it's up: the
/// window's own overlay offers Resume once it's down.
struct SandboxPauseButton: View {
    let machine: String
    var size: CGFloat = 22
    var tint: SwiftUI.Color = Ink.text
    @ObservedObject private var lifetime = BoatLifetime.shared
    @ObservedObject private var store = Store.shared
    @State private var armed = false
    @State private var disarm: Task<Void, Never>?

    /// Google Cloud and boat stop (disk kept); instabox pauses (memory kept).
    private var stops: Bool { Sandbox.of(machine) != .instabox }
    private var word: String { stops ? "Stop" : "Pause" }
    private var shown: Bool {
        guard let svc = Sandbox.of(machine) else { return false }
        return (svc == .gcp || svc == .instabox || Boat.made(machine) || CoreMachines.sharedByReflex(machine))
            && !lifetime.isDown(machine) && !lifetime.resuming.contains(machine)
    }
    private var help: String {
        if armed { return "Click again to \(word.lowercased()) \(machine)" }
        let svc = Sandbox.of(machine)
        let what = svc == .gcp ? "Its programs end and its boot disk is kept; Resume starts its sessions again."
            : stops ? "Its programs end and its disk is kept for 14 days; Resume starts its sessions again."
            : "Its programs and memory are kept and only its disk costs; Resume carries on in seconds."
        let n = store.state.agents.filter { $0.machine == machine }.count
        let sessions = n <= 1 ? "" : " Its \(n) sessions \(stops ? "stop" : "pause") with it."
        let failed = lifetime.problem[machine].map { "Couldn't: \($0)\n" } ?? ""
        return failed + "\(word) \(machine). " + what + sessions
    }

    var body: some View {
        if shown {
            if lifetime.sleeping.contains(machine) {
                ProgressView().controlSize(.mini).frame(width: size, height: size)
                    .help("\(stops ? "Stopping" : "Pausing") \(machine)…")
            } else {
                Button(action: tap) { label.contentShape(Rectangle()) }
                    .buttonStyle(Pressable())
                    .help(help)
                    .accessibilityLabel("\(word) \(machine)")
            }
        }
    }

    @ViewBuilder private var label: some View {
        if armed {
            Label("\(word) \(machine)", systemImage: stops ? "stop.fill" : "pause.fill")
                .labelStyle(.titleAndIcon)
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundStyle(.white)
                .padding(.horizontal, 8)
                .frame(height: size - 4)
                .background(SwiftUI.Color.orange.opacity(0.9), in: Capsule())
                .transition(.opacity.combined(with: .scale(scale: 0.9)))
        } else {
            Image(systemName: stops ? "stop.circle" : "pause.circle")
                .font(.system(size: size * 0.55, weight: .medium))
                .foregroundStyle(tint)
                .frame(width: size, height: size)
                .transition(.opacity)
        }
    }

    private func tap() {
        if armed {
            disarm?.cancel()
            armed = false
            lifetime.sleep(machine, off: stops)
            return
        }
        withAnimation(Motion.micro) { armed = true }
        disarm?.cancel()
        disarm = Task {
            try? await Task.sleep(for: .seconds(3))
            guard !Task.isCancelled else { return }
            withAnimation(Motion.exit) { armed = false }
        }
    }
}

/// A double-click on a window's title bar, as System Settings › Desktop &
/// Dock sets it: zoom (the default), fill the screen, minimize, or nothing.
enum TitleBarClick {
    /// Frames windows had before Fill, to go back to on the next one.
    @MainActor private static var unfilled: [ObjectIdentifier: NSRect] = [:]

    static func action(_ d: UserDefaults = .standard) -> String {
        if let a = d.string(forKey: "AppleActionOnDoubleClick") { return a }
        return d.bool(forKey: "AppleMiniaturizeOnDoubleClick") ? "Minimize" : "Maximize"
    }

    @MainActor static func perform(_ w: NSWindow) {
        switch action() {
        case "None": return
        case "Minimize": w.performMiniaturize(nil)
        case "Fill":
            guard let screen = w.screen?.visibleFrame else { return w.performZoom(nil) }
            let id = ObjectIdentifier(w)
            if let back = unfilled[id], w.frame.equalTo(screen) {
                unfilled[id] = nil
                w.setFrame(back, display: true, animate: true)
            } else {
                unfilled[id] = w.frame
                w.setFrame(screen, display: true, animate: true)
            }
        default: w.performZoom(nil)
        }
    }
}
