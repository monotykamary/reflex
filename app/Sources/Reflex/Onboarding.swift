import AppKit
import AVFoundation
import CoreAudio
import CoreGraphics
import SwiftUI

// First run: six short steps, each one checking itself live — herdr running,
// Jev answering (with its real latency), your projects indexed, ⌥⌥ and the
// edge gesture actually tried. Seen once, so it may move a little more than
// the everyday UI; it still never makes you wait for an animation.

@MainActor
final class Onboarding: ObservableObject {
    static let shared = Onboarding()

    enum Step: Int, CaseIterable { case welcome, herdr, jev, projects, machines, keys, done }
    enum Ping: Equatable {
        case idle, testing, ok(Int), failed(String)
        var isOK: Bool { if case .ok = self { return true } else { return false } }
    }

    @Published var step: Step = .welcome
    @Published var forward = true
    @Published var herdrInstalled = false
    /// herdr-core: installed, its version, the newest release once asked.
    @Published var coreInstalled = false
    @Published var coreVersion: String? { didSet { recount() } }
    @Published var coreLatest: String? { didSet { recount() } }
    private var coreSeen = ""
    /// The agents you have whose herdr integration isn't installed: without
    /// it herdr can't tell what they're doing (pi isn't even seen as an agent).
    @Published var unintegrated: [String] = []
    var integrations: Bool { unintegrated.isEmpty }
    /// Reflex's pi extension: pi-fabric's background shells count as work.
    @Published var piShells = false
    /// Reflex-terminal-only permission gate hooks (agy, claude, pi, opencode).
    @Published var gateHooks = GateHookStatus.empty
    @Published var gateHooksBusy = false
    @Published var jevInstalled = false
    /// jev-fabric as installed ("0.7.0"), and the newest release once asked.
    @Published var jevVersion: String? { didSet { recount() } }
    @Published var jevLatest: String? { didSet { recount() } }
    /// The binary (and its date) the version was read from.
    private var jevSeen = ""
    private var latestAsked = Date.distantPast
    /// herdr as installed, as its running server is (it keeps the version it
    /// started with until it restarts), and the newest release once asked.
    @Published var herdrVersion: String? { didSet { recount() } }
    @Published var herdrServer: String? { didSet { recount() } }
    @Published var herdrLatest: String? { didSet { recount() } }
    private var herdrSeen = ""
    /// gcloud CLI (optional Google Cloud sandbox provider), when installed.
    @Published var gcloudInstalled = false
    @Published var gcloudVersion: String? { didSet { recount() } }
    private var gcloudSeen = ""
    /// boat CLI (optional sandbox provider), when installed.
    @Published var boatInstalled = false
    @Published var boatVersion: String? { didSet { recount() } }
    @Published var boatLatest: String? { didSet { recount() } }
    private var boatSeen = ""
    /// instabox CLI (optional sandbox provider), when installed.
    @Published var instaboxInstalled = false
    @Published var instaboxVersion: String? { didSet { recount() } }
    @Published var instaboxLatest: String? { didSet { recount() } }
    private var instaboxSeen = ""
    /// True while a release check is in flight.
    @Published private(set) var checkingUpdates = false
    /// voxl (optional remote desktop streaming sidecar, `tembo/voxl`).
    @Published var voxlInstalled = false
    @Published var voxlVersion: String? { didSet { recount() } }
    @Published var voxlLatest: String? { didSet { recount() } }
    @Published var screenRecording = false
    /// Virtual audio loopback device (e.g. BlackHole 2ch) used by voxl for
    /// phone/remote microphone passthrough into Zoom/Meet/Slack.
    @Published var loopbackDeviceName: String?
    @Published var microphoneOnDisk = false
    var loopbackReady: Bool { loopbackDeviceName != nil }
    /// Native macOS CoreMediaIO virtual camera ("Reflex Camera") for phone/remote camera passthrough.
    @Published var cameraExtensionReady = false
    /// Native macOS microphone & camera TCC authorization states.
    @Published var micStatus: AVAuthorizationStatus = .notDetermined
    @Published var cameraStatus: AVAuthorizationStatus = .notDetermined
    var micAllowed: Bool { micStatus == .authorized }
    var cameraAllowed: Bool { cameraStatus == .authorized }
    private var voxlSeen = ""
    /// What's out for herdr, jev-fabric, boat, and instabox, for the reminders beside Reflex's own.
    @Published private(set) var updates: [ToolUpdate] = []
    @Published var ping: Ping = .idle
    @Published var installed: Set<String> = []
    @Published var folders: [FolderInfo] = []
    @Published var coreMachines: [CoreMachines.Machine] = CoreMachines.listed ? CoreMachines.known : []
    @Published var controlAccess = MacControlAccess.none
    var trusted: Bool { controlAccess != .none }
    @Published var triedHotkey = false
    @Published var triedEdge = false
    @Published var working: String?
    /// "Try a reflex": a real request, routed dry — nothing is sent.
    enum Trial: Equatable { case idle, routing, routed(label: String, why: String, ms: Int), failed(String) }
    @Published var trial: Trial = .idle
    @Published var trialText = ""
    var close: () -> Void = {}
    private(set) var isOpen = false
    private var poll: Timer?

    nonisolated static let harnesses = HarnessCapabilities.onboarding

    /// Where `herdr integration install <agent>` puts each agent's hook.
    static let integrationFiles = [
        "claude": ".claude/hooks/herdr-agent-state.sh",
        "pi": ".pi/agent/extensions/herdr-agent-state.ts",
        "codex": ".codex/herdr-agent-state.sh",
        "opencode": ".config/opencode/plugins/herdr-agent-state.js",
    ]

    /// Installs the missing integrations (Claude's and pi's when none is known).
    var integrationCommand: String {
        (unintegrated.isEmpty ? ["claude", "pi"] : unintegrated).map { "herdr integration install \($0)" }.joined(separator: "; ")
    }

    /// "pi and Claude Code".
    var unintegratedNames: String {
        ListFormatter.localizedString(byJoining: unintegrated.map { $0 == "claude" ? "Claude Code" : $0 })
    }

    var integrationDetail: String {
        unintegrated.isEmpty ? "exact session ids and live agent status" : "herdr can't follow \(unintegratedNames) without it"
    }

    func begin(at step: Step = .welcome) {
        self.step = step
        isOpen = true
        refresh()
        poll?.invalidate()
        poll = Timer.scheduledTimer(withTimeInterval: 1.2, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.refresh() }
        }
        if step == .jev { test(); askLatest() }
        if step == .projects || step == .jev { Task { await loadFolders() } }
    }

    func end() {
        Settings.shared.onboarded = true
        closed()
        close()
    }

    /// The window went away (finished or closed).
    func closed() {
        isOpen = false
        poll?.invalidate()
    }

    func go(_ s: Step) {
        forward = s.rawValue >= step.rawValue
        withAnimation(Motion.enter) { step = s }
        if s == .jev, ping == .idle { test() }
        if s == .jev { askLatest() }
        if s == .projects || s == .jev { Task { await loadFolders() } }
        if s == .done, !(ping.isOK) { test() }
        if s == .machines {
            Machines.shared.refresh()
            Task { await loadCoreMachines() }
        }
    }

    func loadCoreMachines() async {
        let fresh = await CoreMachines.list(fresh: 2)
        guard CoreMachines.listed else { return }
        if fresh != coreMachines { coreMachines = fresh }
    }

    struct MachineRowItem: Identifiable, Equatable {
        let id: String
        let key: String
        let title: String
        let ok: Bool
        let detail: String
    }

    nonisolated static func herdrMachineDetail(_ row: MachinesModel.Row) -> String {
        switch row.link {
        case .connected: return "connected · ssh \(row.target)"
        case .off: return "disabled in herdr"
        case .connecting: return "connecting to \(row.target)…"
        case .down(let why): return why
        }
    }

    nonisolated static func coreMachineDetail(_ m: CoreMachines.Machine) -> String {
        if m.state == "connected" { return "connected · ssh \(m.target)" }
        if !m.why.isEmpty { return m.why }
        switch m.state {
        case "connecting", "": return "connecting to \(m.target)…"
        case "needs_login": return "needs login on \(m.target)"
        case "needs_update": return "needs herdr-core update on \(m.target)"
        default: return "\(m.state) (\(m.target))"
        }
    }

    nonisolated static func machineItems(usesCore: Bool, core: [CoreMachines.Machine], herdr: [MachinesModel.Row]) -> [MachineRowItem] {
        var items: [MachineRowItem] = []
        var seen = Set<String>()
        if usesCore {
            for m in core {
                seen.insert(m.name)
                items.append(MachineRowItem(
                    id: "core:" + m.name,
                    key: m.name,
                    title: m.name,
                    ok: m.state == "connected",
                    detail: coreMachineDetail(m)
                ))
            }
        }
        for r in herdr where !seen.contains(r.key) {
            items.append(MachineRowItem(
                id: "herdr:" + r.id,
                key: r.key,
                title: r.label,
                ok: r.link == .connected,
                detail: herdrMachineDetail(r)
            ))
        }
        return items
    }

    func next() { if let n = Step(rawValue: step.rawValue + 1) { go(n) } else { end() } }
    func back() { if let p = Step(rawValue: step.rawValue - 1) { go(p) } }

    // MARK: Checks

    static let providers: [String] = ["typesafe", "gemini", "openai", "subq", "openrouter", "vercel"]

    static func providerName(_ id: String) -> String {
        switch id {
        case "gemini": return "Gemini Decision"
        case "openai": return "OpenAI Decisions"
        case "openrouter": return "OpenRouter"
        case "vercel": return "Vercel AI Gateway"
        case "subq": return "SubQ Snap"
        default: return "TypeSafe Jev"
        }
    }

    static func providerShortName(_ id: String) -> String {
        switch id {
        case "gemini": return "Gemini"
        case "openai": return "OpenAI"
        case "openrouter": return "OpenRouter"
        case "vercel": return "Vercel"
        case "subq": return "SubQ"
        default: return "TypeSafe"
        }
    }

    /// Decision-model failures, in words a first-time user can act on.
    static func plain(_ error: String?, provider: String = Settings.shared.jevProvider) -> String {
        let name = providerName(provider)
        let e = (error ?? "").lowercased()
        if e.contains("http 401") || e.contains("http 403") {
            return "\(error ?? "") Check your \(name) key and model access."
        }
        if e.contains("missing provider key") || e.contains("credential") || e.contains("api key") || e.contains("api_key") || e.contains("401") || e.contains("403") || e.contains("unauthorized") {
            return "No \(name) key yet — paste your API key below."
        }
        if e.contains("no response") || e.contains("not found") || e.contains("no such file") {
            return "jev-fabric isn't answering — install it above, then Test."
        }
        if e.contains("timeout") || e.contains("timed out") { return "\(name) took too long — check your connection and try again." }
        return error.map { $0.isEmpty ? "\(name) didn't answer." : $0 } ?? "\(name) didn't answer."
    }

    static let piShellsPath = NSHomeDirectory() + "/.pi/agent/extensions/reflex-shells.ts"

    /// Copy the bundled extension into pi (new pi sessions load it).
    func installPiShells() {
        let src = Daemon.resources.appendingPathComponent("integrations/pi/reflex-shells.ts")
        let dst = URL(fileURLWithPath: Onboarding.piShellsPath)
        try? FileManager.default.createDirectory(at: dst.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? FileManager.default.removeItem(at: dst)
        try? FileManager.default.copyItem(at: src, to: dst)
        refresh()
    }

    private static var gateScript: URL { Daemon.resources.appendingPathComponent("scripts/reflex-gate.sh") }

    nonisolated private static func runGateScript(script: String, _ args: [String], env: [String: String]) -> GateHookStatus? {
        guard FileManager.default.fileExists(atPath: script) else { return nil }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/sh")
        p.arguments = [script] + args
        p.environment = env
        let out = Pipe()
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return nil }
        p.waitUntilExit()
        let data = out.fileHandleForReading.readDataToEndOfFile()
        return try? JSONDecoder().decode(GateHookStatus.self, from: data)
    }

    func refreshGateHooks() {
        let script = Onboarding.gateScript.path
        let env = Daemon.shared.childEnvironment()
        Task {
            if let st = await Blocking.run({ Onboarding.runGateScript(script: script, ["status", "--json"], env: env) }) {
                await MainActor.run { self.gateHooks = st }
            }
        }
    }

    func installGateHooks(_ harnesses: [String] = []) {
        guard !gateHooksBusy else { return }
        gateHooksBusy = true
        let script = Onboarding.gateScript.path
        let env = Daemon.shared.childEnvironment()
        let args = ["install"] + harnesses + ["--json"]
        let remotes = CoreMachines.known.filter { $0.state == "connected" && Boat.made($0.name) }.map(\.name)
        Task {
            let st = await Blocking.run { Onboarding.runGateScript(script: script, args, env: env) }
            await MainActor.run {
                if let st { self.gateHooks = st }
                self.gateHooksBusy = false
            }
            for m in remotes {
                _ = try? await Boat.reflex(["gate", "install", "--on", m] + harnesses, timeout: 60)
            }
        }
    }

    func uninstallGateHooks(_ harnesses: [String] = []) {
        guard !gateHooksBusy else { return }
        gateHooksBusy = true
        let script = Onboarding.gateScript.path
        let env = Daemon.shared.childEnvironment()
        let args = ["uninstall"] + harnesses + ["--json"]
        let remotes = CoreMachines.known.filter { $0.state == "connected" && Boat.made($0.name) }.map(\.name)
        Task {
            let st = await Blocking.run { Onboarding.runGateScript(script: script, args, env: env) }
            await MainActor.run {
                if let st { self.gateHooks = st }
                self.gateHooksBusy = false
            }
            for m in remotes {
                _ = try? await Boat.reflex(["gate", "uninstall", "--on", m] + harnesses, timeout: 60)
            }
        }
    }

    /// Where the login PATH finds it, as the daemon would.
    private static func path(of name: String) -> String? {
        let path = Daemon.shared.childEnvironment()["PATH"] ?? ""
        return path.split(separator: ":").map { "\($0)/\(name)" }.first { FileManager.default.isExecutableFile(atPath: $0) }
    }

    private static func which(_ name: String) -> Bool { path(of: name) != nil }

    /// Where the optional `voxl` sidecar binary lives.
    static func voxlPath() -> String? {
        if let envBin = ProcessInfo.processInfo.environment["REFLEX_VOXL"],
           !envBin.isEmpty, FileManager.default.isExecutableFile(atPath: envBin) {
            return envBin
        }
        if let found = path(of: "voxl") { return found }
        let home = NSHomeDirectory()
        for p in [home + "/.cargo/bin/voxl", home + "/.local/bin/voxl", "/opt/homebrew/bin/voxl", "/usr/local/bin/voxl"] {
            if FileManager.default.isExecutableFile(atPath: p) { return p }
        }
        return nil
    }

    private func readVoxlVersion() {
        guard let path = Onboarding.voxlPath() else { voxlSeen = ""; voxlVersion = nil; return }
        let real = URL(fileURLWithPath: path).resolvingSymlinksInPath().path
        let date = (try? FileManager.default.attributesOfItem(atPath: real))?[.modificationDate] as? Date
        let seen = "\(real) \(date?.timeIntervalSince1970 ?? 0)"
        guard seen != voxlSeen else { return }
        voxlSeen = seen
        Task {
            let v = await Blocking.run { Onboarding.version(of: real, ["--version"]) }
            await MainActor.run { if self.voxlSeen == seen { self.voxlVersion = v } }
        }
    }

    var voxlBehind: Bool {
        guard let v = voxlVersion, let latest = voxlLatest else { return false }
        return CLIUpdates.isOlder(v, than: latest)
    }

    func updateVoxl() {
        guard working == nil, voxlBehind, let target = voxlLatest else { return }
        run(Tool.voxl.rawValue, Tool.voxl.updateCommand + " --version '=\(target)'", timeout: 600) {
            guard let path = Onboarding.voxlPath(), let now = Onboarding.version(of: path, ["--version"]) else {
                return "Could not verify the updated voxl executable."
            }
            self.voxlVersion = now
            return CLIUpdates.isOlder(now, than: target) ? "Reflex still finds \(now) at \(path). Check PATH." : nil
        }
    }

    var voxlDetail: String? {
        guard voxlInstalled else { return nil }
        if working == Tool.voxl.rawValue { return "Building and installing voxl-server…" }
        if let why = failures[Tool.voxl.rawValue] { return "Didn't install: \(why)" }
        if voxlBehind, let v = voxlVersion, let l = voxlLatest { return "Installed \(v) · \(l) available" }
        if let v = voxlVersion { return "Version \(v). Managed on demand behind Reflex auth." }
        return "Installed. Managed on demand behind Reflex auth."
    }

    func openScreenRecordingSettings() {
        _ = CGRequestScreenCaptureAccess()
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") {
            NSWorkspace.shared.open(url)
        }
    }

    /// Native CoreAudio query for a virtual loopback audio device (BlackHole 2ch, etc.).
    nonisolated static func detectLoopbackAudioDevice() -> String? {
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDevices,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size) == noErr,
              size > 0 else { return nil }
        let count = Int(size) / MemoryLayout<AudioDeviceID>.size
        var devices = [AudioDeviceID](repeating: 0, count: count)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &devices) == noErr else {
            return nil
        }
        var names: [String] = []
        for dev in devices {
            var output = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyStreams,
                mScope: kAudioObjectPropertyScopeOutput, mElement: kAudioObjectPropertyElementMain)
            var bytes: UInt32 = 0
            guard AudioObjectGetPropertyDataSize(dev, &output, 0, nil, &bytes) == noErr, bytes > 0 else { continue }
            var nameAddr = AudioObjectPropertyAddress(
                mSelector: kAudioObjectPropertyName,
                mScope: kAudioObjectPropertyScopeGlobal,
                mElement: kAudioObjectPropertyElementMain
            )
            var cfName: Unmanaged<CFString>?
            var nameSize = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
            if AudioObjectGetPropertyData(dev, &nameAddr, 0, nil, &nameSize, &cfName) == noErr,
               let name = cfName?.takeRetainedValue() as String? {
                names.append(name)
            }
        }
        if names.contains(MicrophoneInstaller.name) { return MicrophoneInstaller.name }
        if let exact = names.first(where: { $0.localizedCaseInsensitiveContains("BlackHole 2ch") }) { return exact }
        if let bh = names.first(where: { $0.localizedCaseInsensitiveContains("BlackHole") }) { return bh }
        if let lb = names.first(where: { $0.localizedCaseInsensitiveContains("Loopback") }) { return lb }
        return nil
    }

    nonisolated static func blackHoleDriverExists() -> Bool {
        let fm = FileManager.default
        let hal = "/Library/Audio/Plug-Ins/HAL"
        guard let entries = try? fm.contentsOfDirectory(atPath: hal) else { return false }
        return entries.contains { $0.localizedCaseInsensitiveContains("BlackHole") || $0.localizedCaseInsensitiveContains("Loopback") }
    }

    var microphoneReady: Bool { loopbackDeviceName == MicrophoneInstaller.name }
    var microphoneDetail: String {
        if working == "reflex-mic" { return "Setting up Reflex Microphone…" }
        if working == "blackhole-2ch" { return "Installing BlackHole 2ch…" }
        if microphoneReady { return "Choose Reflex Microphone in your meeting app. Reconnect any open desktop first." }
        if let why = failures["blackhole-2ch"] ?? failures["reflex-mic"] { return why }
        if microphoneOnDisk { return "Driver installed. Reloading Core Audio briefly interrupts sound." }
        if let dev = loopbackDeviceName { return "Using \(dev). Installing Reflex Microphone briefly interrupts sound." }
        return "Use your phone as a Mac microphone. Installation briefly interrupts sound and requires administrator approval."
    }

    func installMicrophone() {
        guard working == nil, let plugins = Bundle.main.builtInPlugInsURL else { return }
        failures["blackhole-2ch"] = nil
        do {
            let cmd = try MicrophoneInstaller.command(from: plugins.appendingPathComponent(MicrophoneInstaller.bundle))
            run("reflex-mic", cmd) { [weak self] in
                self?.microphoneReady == true ? nil : "Reflex Microphone is not active. Try reloading Core Audio."
            }
        } catch {
            failures["reflex-mic"] = "Cannot read the bundled driver. " + error.localizedDescription
        }
    }

    /// Shell command that downloads, verifies, and installs BlackHole 2ch with
    /// admin authorization via `osascript` `on run argv` (avoiding nested quote escaping).
    nonisolated static func blackHoleInstallCommand(pkgURL: String, expectedSHA: String) -> String {
        """
        set -euo pipefail
        TMP="$(mktemp -d)"
        trap 'rm -rf "$TMP"' EXIT
        PKG="$TMP/BlackHole2ch-0.7.1.pkg"
        curl -fsSL "\(pkgURL)" -o "$PKG"
        GOT="$(shasum -a 256 "$PKG" | awk '{print $1}')"
        if [ "$GOT" != "\(expectedSHA)" ]; then
          echo "Checksum mismatch for BlackHole 2ch package" >&2
          exit 1
        fi
        cat > "$TMP/run.sh" <<'EOS'
        #!/bin/sh
        set -eu
        /usr/sbin/installer -pkg "$1" -target /
        for p in $(/usr/bin/pgrep -x coreaudiod || true); do
          kill -9 "$p" || true
        done
        EOS
        chmod 700 "$TMP/run.sh"
        /usr/bin/osascript \\
          -e 'on run argv' \\
          -e 'do shell script ((quoted form of (item 1 of argv)) & " " & (quoted form of (item 2 of argv))) with administrator privileges' \\
          -e 'end run' "$TMP/run.sh" "$PKG"
        sleep 2
        """
    }

    /// Downloads the official SHA-256-verified BlackHole 2ch installer pkg,
    /// prompts once with macOS's native admin authorization dialog, installs it,
    /// and kickstarts `coreaudiod` so no reboot is required.
    func installBlackHole() {
        guard working == nil else { return }
        let pkgURL = "https://existential.audio/downloads/BlackHole2ch-0.7.1.pkg"
        let expectedSHA = "57b540f27a3e29c37e310e01bee0fdfab76733087e47f997ef9dccf851400dcf"
        let cmd = Onboarding.blackHoleInstallCommand(pkgURL: pkgURL, expectedSHA: expectedSHA)
        failures["reflex-mic"] = nil
        run("blackhole-2ch", cmd, timeout: 180) {
            if Onboarding.detectLoopbackAudioDevice() != nil || Onboarding.blackHoleDriverExists() {
                return nil
            }
            return "BlackHole 2ch was not detected after installation."
        }
    }

    func reloadCoreAudio() {
        guard working == nil else { return }
        let cmd = #"/usr/bin/osascript -e 'do shell script "for p in $(/usr/bin/pgrep -x coreaudiod || true); do kill -9 $p || true; done" with administrator privileges' && sleep 2"#
        run("reflex-mic", cmd, timeout: 60) { [weak self] in
            return self?.microphoneReady == true ? nil : "Reflex Microphone did not load. Try reinstalling it."
        }
    }

    func openSoundSettings() {
        if let url = URL(string: "x-apple.systempreferences:com.apple.Sound-Settings.extension") {
            NSWorkspace.shared.open(url)
        }
    }

    func openAudioMIDISetup() {
        let appURL = URL(fileURLWithPath: "/System/Applications/Utilities/Audio MIDI Setup.app")
        NSWorkspace.shared.open(appURL)
    }

    func requestMicrophone() {
        let status = AVCaptureDevice.authorizationStatus(for: .audio)
        if status == .notDetermined {
            AVCaptureDevice.requestAccess(for: .audio) { [weak self] _ in
                Task { @MainActor in self?.refresh() }
            }
        } else if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone") {
            NSWorkspace.shared.open(url)
        }
    }

    func requestCamera() {
        let status = AVCaptureDevice.authorizationStatus(for: .video)
        if status == .notDetermined {
            AVCaptureDevice.requestAccess(for: .video) { [weak self] _ in
                Task { @MainActor in self?.refresh() }
            }
        } else if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera") {
            NSWorkspace.shared.open(url)
        }
    }

    var cameraExtensionDetail: String {
        let mgr = CameraExtensionManager.shared
        if cameraExtensionReady {
            return "Ready: select \"Reflex Camera\" in Zoom, Meet, FaceTime, or Chrome."
        }
        if mgr.needsRelaunch {
            return "Reflex Camera is enabled — relaunch Reflex to connect to the updated webcam."
        }
        if mgr.pendingApproval {
            return "Waiting for approval in System Settings → Login Items & Extensions → Camera Extensions."
        }
        if mgr.activating {
            return "Activating Reflex Camera system extension…"
        }
        if let err = mgr.lastError, !err.isEmpty {
            return err
        }
        return "Native virtual webcam so your phone or remote Mac camera works in meetings."
    }

    func enableCameraExtension() {
        CameraExtensionManager.shared.activate()
    }

    func openCameraExtensionSettings() {
        CameraExtensionManager.shared.openCameraExtensionSettings()
    }

    // MARK: jev-fabric's version

    /// The oldest jev-fabric a provider works with.
    static func jevMinimum(_ provider: String) -> String? {
        switch provider {
        case "typesafe", "gemini", "openai": return "0.10.0"
        case "subq": return "0.7.0"
        default: return nil
        }
    }

    private static func older(_ a: String, than b: String) -> Bool { CLIUpdates.isOlder(a, than: b) }

    /// What `--version` says, down to its number.
    nonisolated static func version(of path: String, _ args: [String] = ["--", "--version"], env: [String: String]? = nil) -> String? {
        CLIUpdates.readVersion(of: path, args: args, env: env)
    }

    /// Read again only when the binary changed (an update swaps a symlink).
    private func readJevVersion() {
        guard let path = Onboarding.path(of: Tool.jev.rawValue) else { jevSeen = ""; jevVersion = nil; return }
        let real = URL(fileURLWithPath: path).resolvingSymlinksInPath().path
        let date = (try? FileManager.default.attributesOfItem(atPath: real))?[.modificationDate] as? Date
        let seen = "\(real) \(date?.timeIntervalSince1970 ?? 0)"
        guard seen != jevSeen else { return }
        jevSeen = seen
        Task {
            let v = await Blocking.run { Onboarding.version(of: real) }
            await MainActor.run { if self.jevSeen == seen { self.jevVersion = v } }
        }
    }

    /// Ask for the newest releases, at most once an hour (or after 60 s when
    /// an installed tool still has no known latest version): GitHub answers
    /// jev-fabric's /releases/latest with a redirect to that tag, herdr and
    /// herdr-core publish latest.json, instabox publishes on npm, and boat
    /// serves /api/boat/cli/version.
    func askLatest(force: Bool = false) {
        let elapsed = Date().timeIntervalSince(latestAsked)
        let missing = (jevInstalled && jevLatest == nil)
            || (herdrInstalled && herdrLatest == nil)
            || (coreInstalled && coreLatest == nil)
            || (instaboxInstalled && instaboxLatest == nil)
            || (boatInstalled && boatLatest == nil)
            || (voxlInstalled && voxlLatest == nil)
        guard force || elapsed > 3600 || (missing && elapsed > 60) else { return }
        latestAsked = Date()
        let checkJev = jevInstalled
        let checkHerdr = herdrInstalled
        let checkCore = coreInstalled
        let checkInstabox = instaboxInstalled
        let checkBoat = boatInstalled
        let checkVoxl = voxlInstalled
        let env = Daemon.shared.childEnvironment()
        checkingUpdates = true
        Task {
            defer { self.checkingUpdates = false }
            async let jv: String? = checkJev ? Onboarding.jevRelease() : nil
            async let hv: String? = checkHerdr ? Onboarding.herdrRelease() : nil
            async let cv: String? = checkCore ? Onboarding.coreRelease() : nil
            async let iv: String? = checkInstabox ? Onboarding.instaboxRelease(env: env) : nil
            async let bv: String? = checkBoat ? Onboarding.boatRelease(env: env) : nil
            async let vv: String? = checkVoxl ? Onboarding.voxlRelease() : nil
            let (j, h, c, i, b, v) = await (jv, hv, cv, iv, bv, vv)
            if let v { voxlLatest = v }
            if let j { jevLatest = j }
            if let h { herdrLatest = h }
            if let c { coreLatest = c }
            if let i { instaboxLatest = i }
            if let b { boatLatest = b }
        }
    }

    /// herdr-core publishes its own latest.json (what `hc update` reads).
    nonisolated static func coreRelease() async -> String? {
        var r = URLRequest(url: URL(string: "https://releases.herdr.dev/core/latest.json")!)
        r.timeoutInterval = 10
        guard let (data, _) = try? await URLSession.shared.data(for: r) else { return nil }
        return CLIUpdates.parseReleaseJSON(data)
    }

    nonisolated static func voxlRelease() async -> String? {
        var request = URLRequest(url: URL(string: "https://index.crates.io/vo/xl/voxl-server")!)
        request.timeoutInterval = 10
        request.cachePolicy = .reloadIgnoringLocalCacheData
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return CLIUpdates.voxlRelease(data)
    }

    nonisolated static func jevRelease() async -> String? {
        var r = URLRequest(url: URL(string: "https://github.com/fabric-runtime/jev-fabric/releases/latest")!)
        r.httpMethod = "HEAD"
        r.timeoutInterval = 10
        guard let (_, answer) = try? await URLSession.shared.data(for: r),
              let v = answer.url?.lastPathComponent.wholeMatch(of: #/v(\d+\.\d+\.\d+)/#) else { return nil }
        return String(v.1)
    }

    nonisolated static func herdrRelease() async -> String? {
        var r = URLRequest(url: URL(string: "https://herdr.dev/latest.json")!)
        r.timeoutInterval = 10
        guard let (data, _) = try? await URLSession.shared.data(for: r) else { return nil }
        return CLIUpdates.parseReleaseJSON(data)
    }

    nonisolated static func instaboxRelease(env: [String: String] = ProcessInfo.processInfo.environment) async -> String? {
        guard let url = CLIUpdates.instaboxReleaseURL(env: env) else { return nil }
        var r = URLRequest(url: url)
        r.timeoutInterval = 10
        guard let (data, _) = try? await URLSession.shared.data(for: r) else { return nil }
        return CLIUpdates.parseReleaseJSON(data)
    }

    nonisolated static func boatRelease(env: [String: String] = ProcessInfo.processInfo.environment) async -> String? {
        guard let url = CLIUpdates.boatReleaseURL(env: env) else { return nil }
        var r = URLRequest(url: url)
        r.timeoutInterval = 10
        guard let (data, _) = try? await URLSession.shared.data(for: r) else { return nil }
        return CLIUpdates.parseReleaseJSON(data)
    }

    private func readGcloudVersion() {
        guard let path = Onboarding.path(of: Tool.gcp.rawValue) else { gcloudSeen = ""; gcloudVersion = nil; return }
        let real = URL(fileURLWithPath: path).resolvingSymlinksInPath().path
        let attrs = try? FileManager.default.attributesOfItem(atPath: real)
        let date = attrs?[.modificationDate] as? Date
        let size = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
        let seen = "\(real) \(date?.timeIntervalSince1970 ?? 0) \(size)"
        guard seen != gcloudSeen else { return }
        gcloudSeen = seen
        let childEnv = Daemon.shared.childEnvironment()
        Task {
            let v = await Blocking.run { Onboarding.version(of: real, ["--version"], env: childEnv) }
            await MainActor.run { if self.gcloudSeen == seen { self.gcloudVersion = v } }
        }
    }

    var gcloudDetail: String? {
        if working == Tool.gcp.rawValue { return gcloudInstalled ? "Updating…" : "Installing…" }
        if let why = failures[Tool.gcp.rawValue] { return gcloudInstalled ? "Didn't update: \(why)" : "Didn't install: \(why)" }
        guard let v = gcloudVersion else { return gcloudInstalled ? "Installed." : nil }
        return "Google Cloud SDK \(v)."
    }

    private func readInstaboxVersion() {
        guard let path = Onboarding.path(of: Tool.instabox.rawValue) else { instaboxSeen = ""; instaboxVersion = nil; return }
        let real = URL(fileURLWithPath: path).resolvingSymlinksInPath().path
        let attrs = try? FileManager.default.attributesOfItem(atPath: real)
        let date = attrs?[.modificationDate] as? Date
        let size = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
        let seen = "\(real) \(date?.timeIntervalSince1970 ?? 0) \(size)"
        guard seen != instaboxSeen else { return }
        instaboxSeen = seen
        var env = Daemon.shared.childEnvironment()
        env["INSTABOX_NO_UPDATE_CHECK"] = "1"
        env["INSTABOX_NO_TELEMETRY"] = "1"
        let childEnv = env
        Task {
            let v = await Blocking.run { Onboarding.version(of: real, ["version"], env: childEnv) }
            await MainActor.run { if self.instaboxSeen == seen { self.instaboxVersion = v } }
        }
    }

    var instaboxBehind: Bool {
        guard let v = instaboxVersion, let l = instaboxLatest else { return false }
        return Onboarding.older(v, than: l)
    }

    /// What the instabox row says once it is installed.
    var instaboxDetail: String? {
        if working == Tool.instabox.rawValue { return instaboxInstalled ? "Updating…" : "Installing…" }
        if let why = failures[Tool.instabox.rawValue] { return instaboxInstalled ? "Didn't update: \(why)" : "Didn't install: \(why)" }
        guard let v = instaboxVersion else { return instaboxInstalled ? "Installed." : nil }
        if instaboxBehind, let l = instaboxLatest { return "This is \(v); \(l) is out." }
        return "Version \(v)."
    }

    func updateInstabox() {
        guard working == nil else { return }
        let before = instaboxVersion
        let bin = Onboarding.path(of: Tool.instabox.rawValue) ?? "instabox"
        let quoted = bin.replacingOccurrences(of: "'", with: "'\\''")
        run(Tool.instabox.rawValue, "'\(quoted)' update") {
            Sandbox.resetCache()
            guard let path = Onboarding.path(of: Tool.instabox.rawValue) else { return "It ran, but instabox isn't on PATH." }
            var env = Daemon.shared.childEnvironment()
            env["INSTABOX_NO_UPDATE_CHECK"] = "1"
            env["INSTABOX_NO_TELEMETRY"] = "1"
            let now = Onboarding.version(of: path, ["version"], env: env)
            if let now { self.instaboxVersion = now }
            if let before, now == before, before != self.instaboxLatest {
                return "It ran, but instabox is still \(before)."
            }
            return nil
        }
    }

    private func readBoatVersion() {
        guard let path = Onboarding.path(of: Tool.boat.rawValue) else { boatSeen = ""; boatVersion = nil; return }
        let real = URL(fileURLWithPath: path).resolvingSymlinksInPath().path
        let attrs = try? FileManager.default.attributesOfItem(atPath: real)
        let date = attrs?[.modificationDate] as? Date
        let size = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
        let seen = "\(real) \(date?.timeIntervalSince1970 ?? 0) \(size)"
        guard seen != boatSeen else { return }
        boatSeen = seen
        var env = Daemon.shared.childEnvironment()
        env["BOAT_NO_UPDATE"] = "1"
        let childEnv = env
        Task {
            let v = await Blocking.run { Onboarding.version(of: real, ["--no-update", "--version"], env: childEnv) }
            await MainActor.run { if self.boatSeen == seen { self.boatVersion = v } }
        }
    }

    var boatBehind: Bool {
        guard let v = boatVersion, let l = boatLatest else { return false }
        return Onboarding.older(v, than: l)
    }

    /// What the boat row says once it is installed.
    var boatDetail: String? {
        if working == Tool.boat.rawValue { return "Updating…" }
        if let why = failures[Tool.boat.rawValue] { return "Didn't update: \(why)" }
        guard let v = boatVersion else { return boatInstalled ? "Installed." : nil }
        if boatBehind, let l = boatLatest { return "This is \(v); \(l) is out." }
        return "Version \(v)."
    }

    func updateBoat() {
        guard working == nil else { return }
        let before = boatVersion
        let bin = Onboarding.path(of: Tool.boat.rawValue) ?? "boat"
        let quoted = bin.replacingOccurrences(of: "'", with: "'\\''")
        run(Tool.boat.rawValue, "unset BOAT_NO_UPDATE; '\(quoted)' self-update") {
            Sandbox.resetCache()
            guard let path = Onboarding.path(of: Tool.boat.rawValue) else { return "It ran, but boat isn't on PATH." }
            var env = Daemon.shared.childEnvironment()
            env["BOAT_NO_UPDATE"] = "1"
            let now = Onboarding.version(of: path, ["--no-update", "--version"], env: env)
            if let now { self.boatVersion = now }
            if let before, now == before, before != self.boatLatest {
                return "It ran, but boat is still \(before)."
            }
            return nil
        }
    }

    // MARK: herdr-core's version

    /// Read again only when the binary changed (`hc update` swaps it).
    private func readCoreVersion() {
        guard let path = HerdrCore.binary(Daemon.shared.childEnvironment()) else { coreSeen = ""; coreVersion = nil; return }
        let real = URL(fileURLWithPath: path).resolvingSymlinksInPath().path
        let date = (try? FileManager.default.attributesOfItem(atPath: real))?[.modificationDate] as? Date
        let seen = "\(real) \(date?.timeIntervalSince1970 ?? 0)"
        guard seen != coreSeen else { return }
        coreSeen = seen
        Task {
            let v = await Blocking.run { Onboarding.version(of: real, ["--version"]) }
            await MainActor.run { if self.coreSeen == seen { self.coreVersion = v } }
        }
    }

    var coreBehind: Bool {
        guard let v = coreVersion, let l = coreLatest else { return false }
        return Onboarding.older(v, than: l)
    }

    /// What the herdr-core row says once it is installed.
    var coreDetail: String? {
        guard let v = coreVersion else { return nil }
        if working == Tool.core.rawValue { return "Updating… your agents keep running." }
        if let why = failures[Tool.core.rawValue] { return "Didn't work: \(why)" }
        if coreBehind, let l = coreLatest { return "This is \(v); \(l) is out." }
        return "Version \(v)."
    }

    /// herdr-core's own updater: it swaps the binary and restarts an older
    /// running core in place — its terminals, and your agents, keep running.
    func updateCore() {
        guard working == nil else { return }
        let before = coreVersion
        let bin = HerdrCore.binary(Daemon.shared.childEnvironment()) ?? "hc"
        let session = HerdrCore.session.replacingOccurrences(of: "'", with: "")
        run(Tool.core.rawValue, Self.coreUpdate(bin: bin, session: session)) {
            guard let path = HerdrCore.binary(Daemon.shared.childEnvironment()) else { return "It ran, but herdr-core isn't in ~/.local/bin." }
            if let before, Onboarding.version(of: path, ["--version"]) == before, before != self.coreLatest { return "It ran, but herdr-core is still \(before)." }
            return nil
        }
    }

    /// `hc update`, and when it's refused, again from inside herdr-core. macOS's
    /// App Management only lets Herdr Core.app's own team (or apps you allow)
    /// replace it once it has run, and a process Reflex starts counts as
    /// Reflex; a terminal herdr-core runs counts as herdr-core, and it keeps
    /// running through the restart the update does. Its answer comes back in
    /// a file.
    nonisolated static func coreUpdate(bin: String, session: String) -> String {
        """
        export HC_SESSION='\(session)'
        out=$('\(bin)' update --json 2>&1); s=$?
        case "$out" in *'"refused"'*)
          f=$(mktemp) || exit 1
          '\(bin)' run --bg --no-parent --rm -- sh -c "export HC_SESSION='\(session)'; '\(bin)' update --json >'$f' 2>&1; echo \\$? >'$f.done'" >/dev/null 2>&1 || { echo "$out" >&2; exit 1; }
          i=0; while [ ! -e "$f.done" ] && [ $i -lt 170 ]; do sleep 1; i=$((i+1)); done
          [ -e "$f.done" ] || { rm -f "$f"; echo "herdr-core's own update didn't finish in time." >&2; exit 1; }
          s=$(cat "$f.done"); out=$(cat "$f"); rm -f "$f" "$f.done";;
        esac
        [ "$s" = 0 ] || { echo "$out" >&2; exit "$s"; }
        """
    }

    /// Start the core now (it detaches by itself).
    func startCore() {
        guard let bin = HerdrCore.binary(Daemon.shared.childEnvironment()) else { return }
        let session = HerdrCore.session.replacingOccurrences(of: "'", with: "")
        run("core-start", "HC_SESSION='\(session)' '\(bin)' server start")
    }

    // MARK: herdr's version

    /// Read again only when the binary changed: `herdr update` replaces it,
    /// and herdr's own client can update it too.
    private func readHerdrVersion() {
        guard let path = Onboarding.path(of: Tool.herdr.rawValue) else { herdrSeen = ""; herdrVersion = nil; return }
        let real = URL(fileURLWithPath: path).resolvingSymlinksInPath().path
        let date = (try? FileManager.default.attributesOfItem(atPath: real))?[.modificationDate] as? Date
        let seen = "\(real) \(date?.timeIntervalSince1970 ?? 0)"
        guard seen != herdrSeen else { return }
        herdrSeen = seen
        Task {
            let v = await Blocking.run { Onboarding.version(of: real, ["--version"]) }
            await MainActor.run {
                guard self.herdrSeen == seen else { return }
                self.herdrVersion = v
                self.readHerdrServer()
            }
        }
    }

    /// The running server's version, from `herdr status server`; nil when none runs.
    func readHerdrServer() {
        guard let path = Onboarding.path(of: Tool.herdr.rawValue) else { herdrServer = nil; return }
        let env = Daemon.shared.childEnvironment()
        Task {
            let v = await Blocking.run { Onboarding.version(of: path, Onboarding.herdrArgs(env) + ["status", "server"], env: env) }
            await MainActor.run { self.herdrServer = v }
        }
    }

    /// The configured session, as herdr's own flag.
    nonisolated private static func herdrArgs(_ env: [String: String]) -> [String] {
        env["HERDR_SESSION"].map { ["--session", $0] } ?? []
    }

    /// Installed but not what the server runs: it keeps its version until it restarts.
    var herdrRestartDue: Bool {
        guard let v = herdrVersion, let r = herdrServer else { return false }
        return Onboarding.older(r, than: v)
    }

    var herdrBehind: Bool {
        guard let v = herdrVersion, let l = herdrLatest else { return false }
        return Onboarding.older(v, than: l)
    }

    /// What the herdr row says once it is installed.
    var herdrDetail: String? {
        guard let v = herdrVersion else { return nil }
        if working == Tool.herdr.rawValue { return "Updating…" }
        if working == "herdr-restart" { return "Restarting herdr…" }
        if let why = failures[Tool.herdr.rawValue] ?? failures["herdr-restart"] { return "Didn't work: \(why)" }
        if herdrBehind, let l = herdrLatest { return "This is \(v); \(l) is out." }
        if herdrRestartDue, let r = herdrServer { return "\(v) is installed, but herdr is still running \(r) until it restarts." }
        return "Version \(v)."
    }

    // MARK: Tool updates

    /// Once at launch and then daily, like Reflex's own check, so the
    /// reminders show without opening Setup.
    func startChecks() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 15) { [weak self] in self?.checkTools() }
        Timer.scheduledTimer(withTimeInterval: 24 * 3600, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.checkTools() }
        }
    }

    func checkTools() {
        refresh()
        readHerdrServer()
        askLatest(force: true)
    }

    private func recount() {
        var next: [ToolUpdate] = []
        if coreBehind, let l = coreLatest { next.append(ToolUpdate(tool: .core, version: l, restart: false)) }
        if herdrBehind, let l = herdrLatest { next.append(ToolUpdate(tool: .herdr, version: l, restart: false)) }
        else if herdrRestartDue, let v = herdrVersion { next.append(ToolUpdate(tool: .herdr, version: v, restart: true)) }
        if jevBehind, let l = jevLatest { next.append(ToolUpdate(tool: .jev, version: l, restart: false)) }
        if boatBehind, let l = boatLatest { next.append(ToolUpdate(tool: .boat, version: l, restart: false)) }
        if instaboxBehind, let l = instaboxLatest { next.append(ToolUpdate(tool: .instabox, version: l, restart: false)) }
        if voxlBehind, let l = voxlLatest { next.append(ToolUpdate(tool: .voxl, version: l, restart: false)) }
        if next != updates { updates = next }
    }

    func perform(_ u: ToolUpdate) {
        if u.restart { confirmHerdrRestart() }
        else if u.tool == .core { updateCore() }
        else if u.tool == .herdr { updateHerdr() }
        else if u.tool == .gcp { install(.gcp) }
        else if u.tool == .boat { updateBoat() }
        else if u.tool == .instabox { updateInstabox() }
        else if u.tool == .voxl { updateVoxl() }
        else { install(.jev) }
    }

    func updateDetail(for u: ToolUpdate) -> String? {
        switch u.tool {
        case .core: return coreDetail
        case .herdr: return herdrDetail
        case .jev: return jevDetail
        case .gcp: return gcloudDetail
        case .boat: return boatDetail
        case .instabox: return instaboxDetail
        case .voxl: return voxlDetail
        }
    }

    func isUpdating(_ u: ToolUpdate) -> Bool {
        working == u.tool.rawValue || (u.restart && working == "herdr-restart")
    }

    func failure(for u: ToolUpdate) -> String? {
        u.restart ? failures["herdr-restart"] : failures[u.tool.rawValue]
    }

    /// herdr's own updater. It replaces the binary; the running server
    /// keeps the old version until it restarts (see restartHerdr).
    func updateHerdr() {
        guard working == nil else { return }
        let before = herdrVersion
        run(Tool.herdr.rawValue, "herdr update") {
            guard let path = Onboarding.path(of: Tool.herdr.rawValue) else { return "It ran, but herdr isn't in ~/.local/bin." }
            if let before, Onboarding.version(of: path, ["--version"]) == before { return "It ran, but herdr is still \(before)." }
            return nil
        }
    }

    /// Restarting herdr's server ends every agent's process; herdr then
    /// reopens your workspaces and resumes the agents it can. So it only
    /// happens when you say so.
    func confirmHerdrRestart() {
        guard working == nil, let v = herdrVersion else { return }
        let busy = Store.shared.state.agents.filter { $0.status == "working" }.count
        AppDelegate.activateSelf()
        let a = NSAlert()
        a.messageText = "Restart herdr to use \(v)?"
        a.informativeText = "herdr is still running \(herdrServer ?? "an older version"). Restarting stops every agent; herdr then reopens your workspaces and resumes the agents it can."
            + (busy == 0 ? "" : busy == 1 ? " One agent is working right now." : " \(busy) agents are working right now.")
        a.addButton(withTitle: "Restart herdr")
        a.addButton(withTitle: "Cancel")
        guard a.runModal() == .alertFirstButtonReturn else { return }
        restartHerdr()
    }

    private func restartHerdr() {
        let session = Settings.shared.herdrSession
        let h = session.isEmpty ? "herdr" : "herdr --session '\(session.replacingOccurrences(of: "'", with: "'\\''"))'"
        // Stop, wait for it to be gone (up to 10 s), start it detached as HerdrServer does.
        let script = "\(h) server stop; for i in $(seq 1 50); do \(h) status server 2>/dev/null | grep -q 'status: running' || break; sleep 0.2; done; nohup \(h) server >/dev/null 2>&1 &"
        run("herdr-restart", script) { [weak self] in
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { self?.readHerdrServer() }
            return nil
        }
    }

    /// Too old for the provider in use: routing fails until it is updated.
    var jevTooOld: Bool {
        guard let v = jevVersion, let need = Onboarding.jevMinimum(Settings.shared.jevProvider) else { return false }
        return Onboarding.older(v, than: need)
    }

    /// A newer release than the one installed.
    var jevBehind: Bool {
        guard let v = jevVersion, let l = jevLatest else { return false }
        return Onboarding.older(v, than: l)
    }

    /// What the jev-fabric row says once it is installed.
    var jevDetail: String? {
        guard let v = jevVersion else { return nil }
        if working == Tool.jev.rawValue { return "Downloading and checking it…" }
        if let why = failures[Tool.jev.rawValue] { return "Didn't update: \(why)" }
        if jevTooOld, let need = Onboarding.jevMinimum(Settings.shared.jevProvider) {
            return "This is \(v). \(Onboarding.providerName(Settings.shared.jevProvider)) needs \(need) or later."
        }
        if jevBehind, let l = jevLatest { return "This is \(v); \(l) is out." }
        return "Version \(v)."
    }

    /// The install button's word: an installed tool is updated.
    func installLabel(_ tool: Tool) -> String {
        let update = (tool == .jev && jevVersion != nil)
            || (tool == .core && coreVersion != nil)
            || (tool == .gcp && gcloudInstalled)
            || (tool == .boat && boatInstalled)
            || (tool == .instabox && instaboxInstalled)
        if working == tool.rawValue { return update ? "Updating…" : "Installing…" }
        if failures[tool.rawValue] != nil { return "Try Again" }
        return update ? "Update" : "Install"
    }

    func refresh() {
        herdrInstalled = Onboarding.which("herdr")
        coreInstalled = HerdrCore.binary(Daemon.shared.childEnvironment()) != nil
        if coreInstalled {
            Task { let up = await Blocking.run { (try? HerdrCore.callSync("server.status", timeout: 2)) != nil }
                await MainActor.run { if self.coreRunning != up { self.coreRunning = up } } }
        } else if coreRunning { coreRunning = false }
        jevInstalled = Onboarding.which("jev-fabric")
        gcloudInstalled = Onboarding.which("gcloud")
        boatInstalled = Onboarding.which("boat")
        instaboxInstalled = Onboarding.which("instabox")
        voxlInstalled = Onboarding.voxlPath() != nil
        screenRecording = CGPreflightScreenCaptureAccess()
        loopbackDeviceName = Onboarding.detectLoopbackAudioDevice()
        microphoneOnDisk = FileManager.default.fileExists(atPath: MicrophoneInstaller.destination)
        cameraExtensionReady = CameraExtensionManager.shared.isDeviceReady()
        micStatus = AVCaptureDevice.authorizationStatus(for: .audio)
        cameraStatus = AVCaptureDevice.authorizationStatus(for: .video)
        readJevVersion()
        readHerdrVersion()
        readCoreVersion()
        readGcloudVersion()
        readBoatVersion()
        readInstaboxVersion()
        readVoxlVersion()
        installed = Set(Onboarding.harnesses.filter { Onboarding.which($0) })
        let home = NSHomeDirectory()
        unintegrated = Onboarding.harnesses.filter { name in
            guard installed.contains(name), let file = Onboarding.integrationFiles[name] else { return false }
            return !FileManager.default.fileExists(atPath: home + "/" + file)
        }
        piShells = FileManager.default.fileExists(atPath: Onboarding.piShellsPath)
        controlAccess = MacControlAccess.current
        if folders.isEmpty && Store.shared.state.folders > 0 { Task { await loadFolders() } }
    }

    /// The backend new sessions start in answers (herdr-core by default).
    /// Which agents say what they're doing to herdr-core (it never guesses).
    var statusDetail: String {
        let quiet = installed.filter { !["claude", "pi", "pi-fabric"].contains($0) }.sorted()
        if quiet.isEmpty { return "Claude Code, pi and pi-fabric report working, done and questions themselves." }
        return "Claude Code, pi and pi-fabric report it themselves; \(quiet.joined(separator: ", ")) \(quiet.count == 1 ? "doesn't" : "don't") yet, so \(quiet.count == 1 ? "it shows" : "they show") without a status."
    }

    /// Your agents can be reached (herdr-core, or herdr meanwhile).
    var herdrRunning: Bool { Store.shared.connected && Store.shared.state.herdr }
    /// herdr-core itself answers, polled while Setup or onboarding shows it.
    @Published var coreRunning = false

    func loadFolders() async {
        folders = Array(await Client.local.folders("").prefix(8))
    }

    // MARK: Actions

    /// A request worth trying, about a folder you actually have.
    var trialSuggestion: String {
        if let f = folders.first(where: { !$0.name.isEmpty }) { return "fix the flaky test in \(f.name)" }
        return "add a dark mode toggle to the settings page"
    }

    func tryRoute(attempt: Int = 0) {
        let text = (trialText.isEmpty ? trialSuggestion : trialText).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, attempt > 0 || trial != .routing else { return }
        if trialText.isEmpty { trialText = text }
        withAnimation(Motion.enter) { trial = .routing }
        let start = Date()
        Task {
            let ms = { Int(Date().timeIntervalSince(start) * 1000) }
            do {
                let r = try await Client.local.route(text, dry: true)
                let error = r.route?.error ?? r.error
                // Right after launch reflexd is still indexing: wait for it.
                if let e = error, e.contains("nothing to route to"), attempt < 8 {
                    trial = .routing
                    try? await Task.sleep(for: .seconds(2))
                    guard trialText == text || trialText.isEmpty else { return }
                    tryRoute(attempt: attempt + 1)
                    return
                }
                let next: Trial
                if let route = r.route, error == nil {
                    let label = route.label ?? route.title ?? (route.decision == "choose" ? "you pick: 1, 2 or 3" : route.decision)
                    next = .routed(label: label.bare, why: route.why ?? (route.decision == "choose" ? "not sure enough — it would ask you" : ""), ms: ms())
                } else {
                    next = .failed(Onboarding.plain(error))
                }
                withAnimation(Motion.arrive) { trial = next }
            } catch {
                withAnimation(Motion.enter) { trial = .failed(Daemon.shared.unreachableReason) }
            }
        }
    }

    /// External CLIs Reflex works with and does not bundle. Each has its own
    /// installer (and self-updater where supported). Reflex runs that for you.
    enum Tool: String {
        case core = "herdr-core", herdr, jev = "jev-fabric", gcp = "gcloud", boat, instabox, voxl
        var command: String {
            switch self {
            case .core: return "curl -fsSL https://releases.herdr.dev/core/install.sh | sh"
            case .herdr: return "curl -fsSL https://herdr.dev/install.sh | sh"
            case .jev: return "curl -fsSL https://raw.githubusercontent.com/fabric-runtime/jev-fabric/main/install.sh | sh"
            case .gcp: return "brew install --cask gcloud-cli"
            case .boat: return "curl -fsSL https://boat.dev/install | sh"
            case .instabox: return "curl -fsSL https://instabox.sh/install.sh | sh"
            case .voxl: return "brew install x264 opus pkgconf esbuild && cargo install voxl-server"
            }
        }
        /// The command that updates an already-installed copy.
        var updateCommand: String {
            switch self {
            case .core: return "hc update"
            case .herdr: return "herdr update"
            case .jev: return command
            case .gcp: return "gcloud components update --quiet"
            case .boat: return "boat self-update"
            case .instabox: return "instabox update"
            case .voxl: return "cargo install voxl-server --locked --force"
            }
        }
        /// Where its installer comes from, in a word.
        var source: String {
            switch self {
            case .jev: return "GitHub"
            case .gcp: return "cloud.google.com/sdk"
            case .boat: return "boat.dev"
            case .instabox: return "instabox.sh"
            case .voxl: return "Homebrew & crates.io"
            case .core, .herdr: return "herdr.dev"
            }
        }
    }

    /// Why the last setup command didn't work, by its label.
    @Published var failures: [String: String] = [:]

    func install(_ tool: Tool) {
        guard working == nil else { return }
        // Without pipefail a failed download is an empty script, which "works".
        // The same installer updates: it fetches the newest release.
        let before = tool == .jev ? jevVersion : nil
        let timeout: TimeInterval = tool == .voxl ? 480 : 180
        run(tool.rawValue, "set -o pipefail; " + tool.command, timeout: timeout) { [weak self] in
            if tool == .gcp || tool == .boat || tool == .instabox { Sandbox.resetCache() }
            let resolved: String? = switch tool {
            case .core: HerdrCore.binary(Daemon.shared.childEnvironment())
            case .voxl: Onboarding.voxlPath()
            default: Onboarding.path(of: tool.rawValue)
            }
            guard let path = resolved else {
                return tool == .voxl
                    ? "It ran, but voxl wasn't found in ~/.cargo/bin or PATH."
                    : "It ran, but \(tool.rawValue) wasn't found on PATH."
            }
            if tool == .boat, self?.boatLatest == nil { self?.askLatest(force: true) }
            if tool == .instabox, self?.instaboxLatest == nil { self?.askLatest(force: true) }
            if tool == .voxl, self?.voxlLatest == nil { self?.askLatest(force: true) }
            guard tool == .jev else { return nil }  // herdr, herdr-core, gcloud, boat, instabox, voxl: picked up on demand.
            guard let before else { self?.test(); return nil }
            // Another copy earlier on the PATH would still be the one in use.
            if Onboarding.version(of: path) == before {
                return "It ran, but \((path as NSString).abbreviatingWithTildeInPath) is still \(before)."
            }
            // The daemon's jev-fabric is the old one until it starts again.
            self?.restartAndTest()
            return nil
        }
    }

    /// What the row says under its title until the tool is there.
    func installDetail(_ tool: Tool) -> String {
        if working == tool.rawValue {
            return tool == .voxl ? "Installing dependencies & compiling voxl-server (a couple minutes)…" : "Downloading and checking it…"
        }
        if let why = failures[tool.rawValue] { return "Didn't install: \(why)" }
        if tool == .voxl {
            return "Optional Parsec replacement: runs voxl-server on demand behind Reflex's Tailscale HTTPS auth. Needs Homebrew and Rust (cargo)."
        }
        if tool == .gcp {
            return "Optional Google Cloud CLI (gcloud). Install via Homebrew or cloud.google.com/sdk, then run gcloud auth login."
        }
        if tool == .boat {
            return "Optional boat.dev sandbox CLI."
        }
        if tool == .instabox {
            return "Optional cloud sandbox CLI. Install runs its installer from instabox.sh, into ~/.local/bin."
        }
        return "Install runs its installer from \(tool.source), into ~/.local/bin."
    }

    /// Run a setup command with the login PATH. `after` (when it exited
    /// cleanly) checks that it did what it was for, and says why if not.
    func run(_ label: String, _ command: String, timeout: TimeInterval = 180, after: @escaping @MainActor () -> String? = { nil }) {
        working = label
        failures[label] = nil
        let env = Daemon.shared.childEnvironment()
        Task {
            let failed = await Blocking.run { CLIUpdates.runCommand(command, env: env, timeout: timeout) }
            await MainActor.run {
                self.working = nil
                self.refresh()
                self.failures[label] = failed ?? after()
            }
        }
    }

    func copy(_ text: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
    }

    @Published private(set) var hasSavedKey = Settings.hasJevKey(for: Settings.shared.jevProvider)
    private var restartTask: Task<Void, Never>?

    func refreshKeyStatus() {
        hasSavedKey = Settings.hasJevKey(for: Settings.shared.jevProvider)
    }

    nonisolated static func keyFieldPrompt(hasKey: Bool, provider: String) -> String {
        hasKey ? "Replace saved \(provider) API key" : "Paste a \(provider) API key"
    }

    func saveKey(_ key: String) {
        let k = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !k.isEmpty else { return }
        Settings.jevKey = k
        Settings.shared.jevCredentialCommand = ""
        refreshKeyStatus()
        restartAndTest()
    }

    func removeKey() {
        Settings.jevKey = nil
        refreshKeyStatus()
        restartAndTest()
    }

    func saveCredentialCommand(_ command: String) {
        Settings.shared.jevCredentialCommand = command.trimmingCharacters(in: .whitespacesAndNewlines)
        restartAndTest()
    }

    func clearCredentialCommand() {
        Settings.shared.jevCredentialCommand = ""
        restartAndTest()
    }

    func selectProvider(_ provider: String) {
        guard Settings.shared.jevProvider != provider else { return }
        Settings.shared.jevProvider = provider
        restartAndTest()
    }

    func providerChanged() { restartAndTest() }

    func restartAndTest() {
        restartTask?.cancel()
        Daemon.shared.restart()
        ping = .testing
        restartTask = Task { [weak self] in
            // Daemon.restart stops reflexd and relaunches after 1.3s; wait for health before pinging.
            try? await Task.sleep(for: .milliseconds(1400))
            for _ in 0..<16 {
                guard !Task.isCancelled else { return }
                if await Client.local.healthy() { break }
                try? await Task.sleep(for: .milliseconds(250))
            }
            guard !Task.isCancelled else { return }
            self?.test()
        }
    }

    func test() {
        ping = .testing
        Task {
            struct R: Decodable { var ok: Bool; var ms: Int?; var error: String? }
            do {
                let r = try await Client.local.post("/api/jev/ping", [:], as: R.self)
                withAnimation(Motion.enter) { ping = r.ok ? .ok(r.ms ?? 0) : .failed(Onboarding.plain(r.error)) }
            } catch {
                withAnimation(Motion.enter) { ping = .failed(Daemon.shared.unreachableReason) }
            }
        }
    }

    func setRoots(_ roots: [String]) {
        Settings.shared.roots = roots.joined(separator: ":")
        Daemon.shared.restart()
        Task {
            try? await Task.sleep(for: .seconds(9))
            await loadFolders()
        }
    }

    func addRoot() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = true
        panel.prompt = "Add"
        panel.directoryURL = URL(fileURLWithPath: NSHomeDirectory())
        guard panel.runModal() == .OK else { return }
        var roots = Settings.shared.roots.split(separator: ":").map(String.init)
        for u in panel.urls where !roots.contains(u.path) { roots.append(u.path) }
        setRoots(roots)
    }

    func pick(_ harness: String) {
        Settings.shared.harness = harness
        Daemon.shared.restart()
    }

    /// While the keyboard step is open, ⌥⌥ is practice: it checks the box
    /// instead of opening the bar.
    func consumeHotkey() -> Bool {
        guard isOpen, step == .keys else { return false }
        withAnimation(Motion.arrive) { triedHotkey = true }
        return true
    }

    func noteEdgeReveal() {
        guard isOpen, step == .keys else { return }
        withAnimation(Motion.arrive) { triedEdge = true }
    }
}

// MARK: - View

struct OnboardingView: View {
    @ObservedObject var model = Onboarding.shared
    @ObservedObject var store = Store.shared
    @ObservedObject var settings = Settings.shared
    @ObservedObject var machines = MachinesModel.shared
    @Environment(\.accessibilityReduceMotion) private var reduce
    @State private var key = ""

    var body: some View {
        ZStack {
            Backdrop()
            HStack(spacing: 0) {
                copy
                    .frame(width: 400, alignment: .leading)
                    .padding(.leading, 48)
                    .padding(.trailing, 28)
                stage
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .padding(.trailing, 36)
            }
            .padding(.top, 52)
            .padding(.bottom, 92)
            // Sized to the window whatever a step holds: the footer never moves.
            .frame(width: 920, height: 600)
            VStack { Spacer(); footer }
        }
        .frame(width: 920, height: 600)
        .onKeyPress(.return) {
            // On the Jev step, Return routes the trial request instead.
            guard model.step != .jev else { return .ignored }
            model.next()
            return .handled
        }
    }

    // MARK: Copy column

    private var copy: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(eyebrow)
                .font(.system(size: 11.5, weight: .semibold))
                .tracking(0.8)
                .textCase(.uppercase)
                .foregroundStyle(.primary.opacity(0.55))
            Text(title)
                .font(OnboardType.display)
                .tracking(-1.3)
                .lineSpacing(-4)
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)
            Text(lede)
                .font(.system(size: 15, weight: .regular))
                .tracking(-0.1)
                .foregroundStyle(.primary.opacity(0.72))
                .lineSpacing(4)
                .fixedSize(horizontal: false, vertical: true)
            ScrollView(.vertical) { checks.padding(.top, 8) }
                .scrollBounceBehavior(.basedOnSize)
            Spacer(minLength: 0)
        }
        .id(model.step)
        .transition(.asymmetric(
            insertion: .modifier(active: SurfaceFX(opacity: 0, scale: 1, y: 10, blur: 6), identity: SurfaceFX(opacity: 1, scale: 1, y: 0, blur: 0)),
            removal: .modifier(active: SurfaceFX(opacity: 0, scale: 1, y: -6, blur: 4), identity: SurfaceFX(opacity: 1, scale: 1, y: 0, blur: 0))))
    }

    private var eyebrow: String {
        switch model.step {
        case .welcome: return "Reflex"
        case .herdr: return "1 of 4 · Your agents"
        case .jev: return "2 of 4 · The reflex"
        case .projects: return "3 of 4 · Your work"
        case .machines: return "Optional · Your other Macs"
        case .keys: return "4 of 4 · Your hands"
        case .done: return "Ready"
        }
    }

    private var title: String {
        switch model.step {
        case .welcome: return "Every agent,\none reflex away."
        case .herdr: return Settings.shared.usesCore ? "Agents live\nin herdr-core." : "Agents live\nin herdr."
        case .jev: return "A reflex,\nnot a conversation."
        case .projects: return "Where do\nyou work?"
        case .machines: return "Agents on\nother Macs?"
        case .keys: return "Two taps,\none edge."
        case .done: return "Welcome to\nReflex."
        }
    }

    private var lede: String {
        switch model.step {
        case .welcome:
            return "Reflex sends what you say to the right coding agent — or starts one in the right folder — and brings back everything that needs you. Your agents keep running in their own terminals, on the plans you already have."
        case .herdr:
            if Settings.shared.usesCore {
                return "Reflex starts and talks to your agents through herdr-core, the terminal runtime built for them: they keep running when windows close, and across its updates. Agents you still run in herdr show up too."
            }
            return "Reflex sees and talks to agents through herdr, a terminal built for them. Run your agents in it; Reflex reads their state, answers their questions and opens their terminals."
        case .jev:
            return "No chat model rewrites your words. A System 1 decision model — TypeSafe Jev, Gemini Decision, OpenAI Decisions, or a gateway — answers typed questions in about a second. Unsure, it asks you instead. Try one: nothing is sent."
        case .projects:
            return "Reflex indexes the repositories under these folders — names, descriptions, recent commits — so a request like “fix the flaky test in jev fabric” starts in the right place."
        case .machines:
            return "A work laptop, a Mac mini under the desk: their agents can show up here too, with their questions and terminals. Reflex reaches them over SSH — Tailscale works — through \(Settings.shared.usesCore ? "herdr-core" : "herdr"). Only use this Mac? Skip it."
        case .keys:
            return "Double-tap ⌥ to ask. Rest your pointer on the right edge for half a second to see your agents. Try both now."
        case .done:
            return "Your card, and everything in one breath. All of this lives in Settings too."
        }
    }

    // MARK: Checklists

    @ViewBuilder private var checks: some View {
        switch model.step {
        case .welcome:
            EmptyView()
        case .herdr where settings.usesCore:
            VStack(alignment: .leading, spacing: 10) {
                Check(ok: model.coreInstalled, title: "herdr-core installed", detail: model.coreInstalled ? model.coreDetail : model.installDetail(.core)) {
                    if !model.coreInstalled || model.coreBehind { InstallActions(model: model, tool: .core) }
                }
                Check(ok: model.coreRunning, title: "herdr-core running",
                      detail: model.coreRunning ? (store.state.agents.count == 1 ? "1 agent" : "\(store.state.agents.count) agents")
                        : (model.coreInstalled && settings.startCore ? "starting it…" : "run `hc server start` in your terminal")) {
                    if !model.coreRunning && model.coreInstalled { GlassAction("Start") { model.startCore() } }
                }
                // Status is what an agent reports (OSC 7501): Claude Code and pi do.
                Check(ok: true, title: "Agent status", detail: model.statusDetail) {}
            }
        case .herdr:
            VStack(alignment: .leading, spacing: 10) {
                Check(ok: model.herdrInstalled, title: "herdr installed", detail: model.herdrInstalled ? nil : model.installDetail(.herdr)) {
                    if !model.herdrInstalled { InstallActions(model: model, tool: .herdr) }
                }
                Check(ok: model.herdrRunning, title: "herdr running", detail: model.herdrRunning ? (store.state.agents.count == 1 ? "1 agent" : "\(store.state.agents.count) agents") : (model.herdrInstalled && Settings.shared.startHerdr ? "starting it…" : "run `herdr` in your terminal")) {
                    if !model.herdrRunning { GlassAction("Copy") { model.copy("herdr") } }
                }
                Check(ok: model.integrations, title: "Agent integrations", detail: model.integrationDetail) {
                    if !model.integrations {
                        GlassAction(model.working == "integrations" ? "Installing…" : "Install") {
                            model.run("integrations", model.integrationCommand)
                        }
                    }
                }
            }
        case .jev:
            VStack(alignment: .leading, spacing: 10) {
                Check(ok: model.jevInstalled && !model.jevTooOld, title: "jev-fabric installed", detail: model.jevInstalled ? model.jevDetail : model.installDetail(.jev)) {
                    if !model.jevInstalled || model.jevTooOld || model.jevBehind { InstallActions(model: model, tool: .jev) }
                }
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 3), alignment: .leading, spacing: 6) {
                    ForEach(Onboarding.providers, id: \.self) { p in
                        let on = settings.jevProvider == p
                        let saved = Settings.hasJevKey(for: p)
                        Button { model.selectProvider(p); key = "" } label: {
                            HStack(spacing: 5) {
                                HarnessLogo(harness: p, size: 13, tile: false)
                                Text(Onboarding.providerShortName(p))
                                    .font(.system(size: 12, weight: on ? .semibold : .regular))
                                    .lineLimit(1)
                                Spacer(minLength: 0)
                                if saved {
                                    Circle().fill(Tone.done).frame(width: 5, height: 5)
                                }
                            }
                            .padding(.horizontal, 10).padding(.vertical, 7)
                            .frame(maxWidth: .infinity)
                            .background(on ? Tone.route.opacity(0.22) : Color.primary.opacity(0.05), in: Capsule())
                            .overlay(Capsule().strokeBorder(on ? Tone.route.opacity(0.6) : Color.primary.opacity(0.08), lineWidth: 1))
                        }
                        .buttonStyle(Pressable())
                    }
                }
                Check(ok: pingOK, title: "\(Onboarding.providerName(settings.jevProvider)) answering", detail: pingDetail) {
                    GlassAction(model.ping == .testing ? "Testing…" : "Test") { model.test() }
                }
                if !pingOK {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            SecureField(Onboarding.keyFieldPrompt(hasKey: model.hasSavedKey, provider: Onboarding.providerName(settings.jevProvider)), text: $key)
                                .textFieldStyle(.plain)
                                .padding(.horizontal, 12).padding(.vertical, 8)
                                .rayPill(Capsule())
                                .onSubmit {
                                    guard !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
                                    model.saveKey(key); key = ""
                                }
                            GlassAction("Save") { model.saveKey(key); key = "" }
                                .disabled(key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        }
                        if model.hasSavedKey {
                            Label("\(Onboarding.providerName(settings.jevProvider)) API key saved in Keychain", systemImage: "checkmark.circle.fill")
                                .font(.system(size: 11.5))
                                .foregroundStyle(Tone.done)
                                .padding(.leading, 4)
                        }
                    }
                    .onAppear { model.refreshKeyStatus() }
                    .onChange(of: settings.jevProvider) { _, _ in key = ""; model.refreshKeyStatus() }
                }
            }
        case .projects:
            VStack(alignment: .leading, spacing: 10) {
                ForEach(settings.roots.split(separator: ":").map(String.init), id: \.self) { root in
                    HStack {
                        Image(systemName: "folder.fill").foregroundStyle(Tone.working)
                        Text(root.abbreviatingHome).font(.system(size: 13, weight: .medium))
                        Spacer()
                        Button {
                            model.setRoots(settings.roots.split(separator: ":").map(String.init).filter { $0 != root })
                        } label: { Image(systemName: "xmark") }
                        .buttonStyle(.plain).foregroundStyle(.primary.opacity(0.5))
                    }
                    .padding(.horizontal, 14).padding(.vertical, 10)
                    .pane(RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
                HStack {
                    GlassAction("Add folder…") { model.addRoot() }
                    Spacer()
                    Text(store.state.folders == 0 ? "indexing…" : "\(store.state.folders) repositories")
                        .font(.system(size: 12)).foregroundStyle(.primary.opacity(0.6))
                        .contentTransition(.numericText(value: Double(store.state.folders)))
                }
                Text("New sessions start with").font(.system(size: 12)).foregroundStyle(.primary.opacity(0.5)).padding(.top, 6)
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 4), alignment: .leading, spacing: 6) {
                    ForEach(Profiles.choices(signedIn: ProfilesModel.shared.signedIn), id: \.self) { h in
                        let on = settings.harness == h
                        let have = model.installed.contains(Profiles.split(h).kind)
                        Button { model.pick(h) } label: {
                            HStack(spacing: 5) {
                                HarnessLogo(harness: h, size: 13, tile: false)
                                Text(h).font(.system(size: 12, weight: on ? .semibold : .regular))
                                    .lineLimit(1).fixedSize()
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 7)
                            .opacity(have ? 1 : 0.4)
                        }
                        .buttonStyle(Pressable())
                        .background(on ? Tone.working.opacity(0.35) : Color.primary.opacity(0.1), in: Capsule())
                        .disabled(!have)
                        .help(have ? h : "\(Profiles.split(h).kind) is not installed")
                    }
                }
            }
        case .machines:
            VStack(alignment: .leading, spacing: 10) {
                FileAccessRow()
                ForEach(onboardingMachines) { m in
                    Check(ok: m.ok, title: m.title, detail: m.detail) { EmptyView() }
                }
                AddMachineView()
                    .padding(14)
                    .pane(RoundedRectangle(cornerRadius: 16, style: .continuous))
            }
            .task {
                while !Task.isCancelled {
                    await model.loadCoreMachines()
                    try? await Task.sleep(for: .seconds(3))
                }
            }
        case .keys:
            VStack(alignment: .leading, spacing: 10) {
                Check(ok: model.trusted, title: MacControlAccess.pane, detail: model.controlAccess.detail) {
                    GlassAction(model.controlAccess.action) { AccessGuide.shared.start() }
                }
                Check(ok: model.triedHotkey, title: "Double-tap ⌥", detail: model.triedHotkey ? "that's the one" : "try it now") { EmptyView() }
                Check(ok: model.triedEdge, title: "Rest on the right edge", detail: model.triedEdge ? "there they are" : "move to the edge and hold still for half a second") { EmptyView() }
            }
        case .done:
            VStack(alignment: .leading, spacing: 9) {
                Cheat(keys: "⌥⌥", what: "Ask — System 1 routes it")
                Cheat(keys: "↑↓", what: "Pick another row than its top pick")
                Cheat(keys: "/pi", what: "Start new sessions with another agent")
                Cheat(keys: "edge", what: "Rest on the right edge to see agents")
                Cheat(keys: "J K 1–9", what: "Move and answer in the inbox")
            }
        }
    }

    private var pingOK: Bool { if case .ok = model.ping { return true } else { return false } }

    private var pingDetail: String {
        switch model.ping {
        case .idle: return "not tested yet"
        case .testing: return "asking \(Onboarding.providerName(settings.jevProvider))…"
        case .ok(let ms): return "answered in \(ms) ms"
        case .failed(let e): return e
        }
    }

    private var onboardingMachines: [Onboarding.MachineRowItem] {
        Onboarding.machineItems(usesCore: settings.usesCore, core: model.coreMachines, herdr: machines.rows)
    }

    // MARK: Stage (illustrations)

    private var stage: some View {
        ZStack {
            switch model.step {
            case .welcome: EdgeStory()
            case .herdr: PanesIllustration(agents: store.state.agents)
            case .jev: TryReflex(model: model)
            case .projects: FoldersIllustration(folders: model.folders)
            case .machines:
                VStack(spacing: 18) {
                    MachinesIllustration(items: onboardingMachines, agents: store.state.agents)
                    MachineSteps()
                        .padding(14)
                        .frame(width: 340)
                        .pane(RoundedRectangle(cornerRadius: 16, style: .continuous))
                }
            case .keys: KeysIllustration(hotkey: model.triedHotkey, edge: model.triedEdge)
            case .done: MemberCard(repos: store.state.folders, agents: store.state.agents.count,
                                   harness: settings.harness, ping: model.ping)
            }
        }
        .id(model.step)
        .transition(.asymmetric(
            insertion: .modifier(active: SurfaceFX(opacity: 0, scale: 0.96, y: 0, blur: 8), identity: SurfaceFX(opacity: 1, scale: 1, y: 0, blur: 0)),
            removal: .modifier(active: SurfaceFX(opacity: 0, scale: 1.02, y: 0, blur: 6), identity: SurfaceFX(opacity: 1, scale: 1, y: 0, blur: 0))))
    }

    // MARK: Footer

    private var footer: some View {
        HStack(spacing: 14) {
            HStack(spacing: 6) {
                ForEach(Onboarding.Step.allCases, id: \.self) { s in
                    Capsule()
                        .fill(.primary.opacity(s == model.step ? 0.9 : (s.rawValue < model.step.rawValue ? 0.45 : 0.18)))
                        .frame(width: s == model.step ? 22 : 7, height: 7)
                        .onTapGesture { model.go(s) }
                }
            }
            .animation(Motion.spring, value: model.step)
            Spacer()
            if model.step != .welcome && model.step != .done {
                Button("Back") { model.back() }
                    .buttonStyle(.plain)
                    .foregroundStyle(.primary.opacity(0.6))
                    .keyboardShortcut(.leftArrow, modifiers: [])
            }
            Button {
                model.next()
            } label: {
                Text(primaryLabel).font(.system(size: 14, weight: .semibold)).padding(.horizontal, 10)
            }
            .buttonStyle(.glassProminent)
            .tint(Tone.working)
            .controlSize(.large)
            .keyboardShortcut(model.step == .jev ? nil : .defaultAction)
        }
        .padding(.horizontal, 48)
        .padding(.bottom, 32)
    }

    private var primaryLabel: String {
        switch model.step {
        case .welcome: return "Get started"
        case .done: return "Start using Reflex"
        case .herdr: return (settings.usesCore ? model.coreRunning : model.herdrRunning) ? "Continue" : "Skip for now"
        case .jev: return pingOK ? "Continue" : "Skip for now"
        case .keys: return model.triedHotkey || model.triedEdge ? "Continue" : "Skip for now"
        case .machines: return machines.rows.isEmpty ? "Skip for now" : "Continue"
        default: return "Continue"
        }
    }
}

// MARK: - Pieces

private struct Check<Accessory: View>: View {
    var ok: Bool
    var title: String
    var detail: String?
    @ViewBuilder var accessory: Accessory

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            ZStack {
                Circle().strokeBorder(.primary.opacity(ok ? 0 : 0.25), lineWidth: 1.5)
                if ok {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 20))
                        .foregroundStyle(Tone.done)
                        .transition(.symbolEffect(.drawOn))
                }
            }
            .frame(width: 20, height: 20)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(.primary)
                if let detail {
                    Text(detail).font(.system(size: 11.5)).foregroundStyle(.primary.opacity(0.55))
                        .lineLimit(3).textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                        .contentTransition(.interpolate)
                }
            }
            Spacer(minLength: 8)
            accessory
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .pane(RoundedRectangle(cornerRadius: 16, style: .continuous), tint: ok ? Tone.done : nil)
        .animation(Motion.enter, value: ok)
    }
}

private struct GlassAction: View {
    var title: String
    var action: () -> Void
    init(_ title: String, action: @escaping () -> Void) {
        self.title = title
        self.action = action
    }
    var body: some View {
        Button(title, action: action).buttonStyle(.glass).controlSize(.small)
    }
}

/// Install, and once that has failed, the command to run by hand.
private struct InstallActions: View {
    @ObservedObject var model: Onboarding
    var tool: Onboarding.Tool

    var body: some View {
        HStack(spacing: 6) {
            if model.failures[tool.rawValue] != nil { GlassAction("Copy") { model.copy(tool.command) } }
            GlassAction(model.installLabel(tool)) {
                // An installed herdr-core updates itself in place, agents running.
                if tool == .core && model.coreVersion != nil { model.updateCore() } else { model.install(tool) }
            }
            .disabled(model.working != nil)
            .help(tool.command)
        }
    }
}

private struct Cheat: View {
    var keys: String
    var what: String
    var body: some View {
        HStack(spacing: 12) {
            Text(keys)
                .font(.system(size: 12, weight: .bold, design: .rounded))
                .padding(.horizontal, 9).padding(.vertical, 4)
                .pane(RoundedRectangle(cornerRadius: 7, style: .continuous))
                .frame(minWidth: 70, alignment: .leading)
            Text(what).font(.system(size: 13.5)).foregroundStyle(.primary.opacity(0.8))
        }
    }
}

/// Liquid Glass, untinted: the desktop frosted behind the whole window, the
/// same glass as the rail.
private struct Backdrop: View {
    var body: some View {
        Rectangle()
            .fill(.clear)
            .raySurface(Rectangle(), border: false)
            .ignoresSafeArea()
    }
}

// MARK: - Illustrations

private struct PanesIllustration: View {
    var agents: [AgentInfo]
    private var rows: [(String, String)] {
        let live = agents.prefix(4).map { ($0.label, $0.status) }
        return live.isEmpty ? [("claude · api", "working"), ("pi · web", "blocked"), ("codex · infra", "done")] : Array(live)
    }
    var body: some View {
        VStack(spacing: 10) {
            ForEach(Array(rows.enumerated()), id: \.offset) { i, r in
                HStack(spacing: 10) {
                    Bead(status: r.1, size: 8)
                    Text(r.0).font(.system(size: 13, weight: .semibold, design: .monospaced))
                    Spacer()
                    Text(r.1).font(.system(size: 11, design: .monospaced)).foregroundStyle(.secondary)
                }
                .padding(.horizontal, 16).padding(.vertical, 14)
                .background(Color(hex: "#1a1b26").opacity(0.85), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(.primary.opacity(0.08)))
                .transition(.surface().animation(Motion.enter.delay(Double(i) * 0.06)))
            }
        }
        .frame(width: 330)
        .padding(18)
        .pane(RoundedRectangle(cornerRadius: 24, style: .continuous))
    }
}

private struct FoldersIllustration: View {
    var folders: [FolderInfo]
    private var names: [(String, String)] {
        folders.isEmpty ? [("api", "Payments API"), ("web", "Marketing site"), ("infra", "Terraform"), ("jev-fabric", "Native process orchestration")]
            : folders.prefix(6).map { ($0.name, $0.desc) }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(names.enumerated()), id: \.offset) { i, f in
                HStack(spacing: 10) {
                    Image(systemName: "folder.fill").foregroundStyle(Tone.working.opacity(0.9))
                    VStack(alignment: .leading, spacing: 1) {
                        Text(f.0).font(.system(size: 13, weight: .semibold))
                        if !f.1.isEmpty { Text(f.1).font(.system(size: 11)).foregroundStyle(.primary.opacity(0.5)).lineLimit(1) }
                    }
                    Spacer()
                }
                .padding(.horizontal, 12).padding(.vertical, 8)
                .pane(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .transition(.surface().animation(Motion.enter.delay(Double(i) * 0.05)))
            }
        }
        .frame(width: 320)
    }
}

/// This Mac, and the others its agents come from: one curve from it to each,
/// so the picture reads the same with one other Mac or three.
private struct MachinesIllustration: View {
    var items: [Onboarding.MachineRowItem]
    var agents: [AgentInfo]

    private var others: [(String, Int, Bool)] {
        items.isEmpty ? [("work-laptop", 3, true), ("mac-mini", 1, true)]
            : items.prefix(3).map { r in (r.key, agents.filter { $0.machine == r.key }.count, r.ok) }
    }

    var body: some View {
        HStack(spacing: 56) {
            computer("laptopcomputer", "this Mac", agents.filter { !$0.remote }.count, tint: Tone.working)
                .anchorPreference(key: MachineAnchors.self, value: .bounds) { [-1: $0] }
            VStack(alignment: .leading, spacing: 10) {
                ForEach(Array(others.enumerated()), id: \.offset) { i, o in
                    computer("desktopcomputer", o.0, o.1, tint: Tone.remote)
                        .anchorPreference(key: MachineAnchors.self, value: .bounds) { [i: $0] }
                        .transition(.surface().animation(Motion.enter.delay(Double(i) * 0.06)))
                }
            }
        }
        .backgroundPreferenceValue(MachineAnchors.self) { anchors in
            GeometryReader { g in
                if let laptop = anchors[-1] {
                    let from = g[laptop]
                    ForEach(Array(others.enumerated()), id: \.offset) { i, o in
                        if let a = anchors[i] {
                            let to = g[a]
                            MachineLink(from: CGPoint(x: from.maxX, y: from.midY), to: CGPoint(x: to.minX, y: to.midY))
                                .stroke(Tone.remote.opacity(o.2 ? 0.7 : 0.25), style: StrokeStyle(lineWidth: 2, lineCap: .round))
                        }
                    }
                }
            }
        }
        .animation(Motion.enter, value: others.map(\.0))
    }

    private func computer(_ symbol: String, _ name: String, _ n: Int, tint: Color) -> some View {
        VStack(spacing: 6) {
            Image(systemName: symbol).font(.system(size: 30, weight: .light)).foregroundStyle(tint)
            Text(name).font(.system(size: 12, weight: .semibold)).lineLimit(1).truncationMode(.middle)
            HStack(spacing: 3) {
                ForEach(0..<min(n, 5), id: \.self) { _ in Circle().fill(tint.opacity(0.8)).frame(width: 6, height: 6) }
                if n == 0 { Text("no agents").font(.system(size: 10)).foregroundStyle(.primary.opacity(0.45)) }
            }
            .frame(height: 8)
        }
        .frame(width: 84)
        .padding(.horizontal, 14).padding(.vertical, 10)
        .pane(RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

/// Where each Mac's pane is, for the links: -1 is this Mac.
private struct MachineAnchors: PreferenceKey {
    static let defaultValue: [Int: Anchor<CGRect>] = [:]
    static func reduce(value: inout [Int: Anchor<CGRect>], nextValue: () -> [Int: Anchor<CGRect>]) {
        value.merge(nextValue()) { $1 }
    }
}

/// An S-curve between two Macs, leaving and arriving level.
private struct MachineLink: Shape {
    var from: CGPoint
    var to: CGPoint
    func path(in rect: CGRect) -> Path {
        var p = Path()
        let dx = (to.x - from.x) / 2
        p.move(to: from)
        p.addCurve(to: to, control1: CGPoint(x: from.x + dx, y: from.y), control2: CGPoint(x: to.x - dx, y: to.y))
        return p
    }
}

private struct KeysIllustration: View {
    var hotkey: Bool
    var edge: Bool
    @Environment(\.accessibilityReduceMotion) private var reduce

    var body: some View {
        VStack(spacing: 28) {
            HStack(spacing: 12) {
                cap(delay: 0)
                cap(delay: 0.22)
                if hotkey {
                    Image(systemName: "checkmark.circle.fill").font(.system(size: 22)).foregroundStyle(Tone.done)
                        .transition(.symbolEffect(.drawOn))
                }
            }
            ZStack(alignment: .trailing) {
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(.primary.opacity(0.04))
                    .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(.primary.opacity(0.1)))
                    .frame(width: 300, height: 170)
                EdgeDemo(done: edge)
            }
            .frame(width: 300, height: 170)
        }
    }

    private func cap(delay: Double) -> some View {
        PhaseAnimator([false, true, false], trigger: reduce) { down in
            Text("⌥")
                .font(.system(size: 28, weight: .medium))
                .frame(width: 64, height: 58)
                .rayPill(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .scaleEffect(down && !reduce ? 0.93 : 1)
                .offset(y: down && !reduce ? 2 : 0)
        } animation: { down in
            down ? .timingCurve(0.23, 1, 0.32, 1, duration: 0.12).delay(delay) : .timingCurve(0.23, 1, 0.32, 1, duration: 0.5).delay(0.9)
        }
    }
}

/// The edge gesture, demonstrated: a sliver grows, then the rail appears.
private struct EdgeDemo: View {
    var done: Bool
    @State private var grow = false
    var body: some View {
        HStack(spacing: 8) {
            if done {
                VStack(spacing: 10) {
                    Bead(status: "working", size: 8)
                    Bead(status: "blocked", size: 8)
                    Bead(status: "done", size: 8)
                }
                .padding(.vertical, 12).padding(.horizontal, 8)
                .raySurface(Capsule())
                .transition(.surface())
            } else {
                Capsule()
                    .fill(Color.accentColor.opacity(grow ? 0.85 : 0.25))
                    .frame(width: 4, height: grow ? 80 : 18)
                    .shadow(color: Color.accentColor.opacity(grow ? 0.6 : 0), radius: 6)
            }
        }
        .padding(.trailing, 4)
        .animation(Motion.spring, value: done)
        .task(id: done) {
            while !done && !Task.isCancelled {
                withAnimation(.linear(duration: 1.0)) { grow = true }
                try? await Task.sleep(for: .milliseconds(1400))
                withAnimation(Motion.exit) { grow = false }
                try? await Task.sleep(for: .milliseconds(600))
            }
        }
    }
}

// MARK: - Welcome: the edge, told in five seconds

/// A tiny screen: a tab grows out of its right edge, agents light up one by
/// one, a question buds out, gets answered with "1", and drains away.
private struct EdgeStory: View {
    @Environment(\.accessibilityReduceMotion) private var reduce
    @State private var beat = 0

    private var glyphs: [String] {
        switch beat {
        case 0: return []
        case 1: return ["working"]
        case 2: return ["working", "blocked"]
        case 3, 4: return ["working", "blocked", "done"]
        default: return ["working", "working", "done"]
        }
    }

    var body: some View {
        ZStack(alignment: .trailing) {
            // The "screen": a few quiet windows.
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .fill(.primary.opacity(0.035))
                .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(.primary.opacity(0.09)))
            VStack(alignment: .leading, spacing: 10) {
                ForEach(0..<6, id: \.self) { i in
                    Capsule().fill(.primary.opacity(0.06)).frame(width: [180, 230, 140, 210, 120, 190][i], height: 7)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .padding(26)

            HStack(spacing: 10) {
                if beat == 4 { question.transition(.surface(reduce: reduce)) }
                if beat >= 1 {
                    VStack(spacing: 10) {
                        ForEach(Array(glyphs.enumerated()), id: \.offset) { _, g in
                            AgentGlyph(status: g, size: 11)
                                .transition(.scale(scale: 0.6).combined(with: .opacity))
                        }
                    }
                    .padding(.vertical, 9 + 12).padding(.leading, 8).padding(.trailing, 7)
                    .raySurface(EdgeTabShape())
                    .transition(.opacity.combined(with: .offset(x: reduce ? 0 : 14)))
                }
            }
        }
        .frame(width: 380, height: 300)
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        .animation(Motion.spring, value: beat)
        .task {
            if reduce { beat = 4; return }
            while !Task.isCancelled {
                for (b, wait) in [(0, 500), (1, 600), (2, 600), (3, 700), (4, 1900), (5, 1800)] {
                    beat = b
                    try? await Task.sleep(for: .milliseconds(wait))
                }
            }
        }
    }

    private var question: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                AgentGlyph(status: "blocked", size: 9)
                Text("claude · api").font(.system(size: 12, weight: .semibold))
            }
            Text("Run the migration now?").font(.system(size: 12.5))
            HStack(spacing: 6) {
                KeyCap(key: "1", tint: Tone.blocked); Text("Yes").font(.system(size: 11.5))
                KeyCap(key: "2", tint: Tone.blocked); Text("Not yet").font(.system(size: 11.5))
            }
        }
        .foregroundStyle(.primary)
        .padding(12)
        .raySurface(RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

// MARK: - Jev: try a reflex

/// A real request, routed for real but dry: you see where it would go and
/// how long Jev took. Nothing is sent.
private struct TryReflex: View {
    @ObservedObject var model: Onboarding
    @ObservedObject private var settings = Settings.shared
    @FocusState private var focused: Bool

    private var examples: [String] {
        var out = [model.trialSuggestion]
        if let f = model.folders.dropFirst().first { out.append("what changed in \(f.name) this week?") }
        out.append("why is the build slow?")
        return out
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Try a reflex").font(.system(size: 11, weight: .semibold)).tracking(1.4).textCase(.uppercase)
                .foregroundStyle(.primary.opacity(0.5))
            HStack(spacing: 10) {
                Image(systemName: "sparkle").foregroundStyle(Tone.route)
                TextField("", text: $model.trialText, prompt: Text(model.trialSuggestion).foregroundStyle(.primary.opacity(0.4)))
                    .textFieldStyle(.plain)
                    .font(.system(size: 15))
                    .focused($focused)
                    .onSubmit { model.tryRoute() }
                    .onChange(of: model.trialText) { _, _ in if model.trial != .routing { model.trial = .idle } }
                KeyCap(key: "⏎", tint: .primary)
            }
            .padding(.horizontal, 16).padding(.vertical, 13)
            .rayPill(Capsule())
            .overlay(Capsule().strokeBorder(Color.primary.opacity(0.1), lineWidth: 1))
            .overlay(alignment: .bottom) {
                if model.trial == .routing { ThinkingLine().frame(height: 2).padding(.horizontal, 24).clipShape(Capsule()) }
            }

            result.frame(minHeight: 96, alignment: .top)

            HStack(spacing: 6) {
                ForEach(examples, id: \.self) { e in
                    Button { model.trialText = e; model.tryRoute() } label: {
                        Text(e).font(.system(size: 11.5)).lineLimit(1).padding(.horizontal, 10).padding(.vertical, 6)
                    }
                    .buttonStyle(Pressable())
                    .rayPill(Capsule())
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .frame(width: 400)
        .onAppear { focused = true }
    }

    @ViewBuilder private var result: some View {
        switch model.trial {
        case .idle:
            Text("Press Return. \(Onboarding.providerName(settings.jevProvider)) decides where it would go — a live session, a new one in a folder, or an earlier conversation. Nothing is sent.")
                .font(.system(size: 12.5)).foregroundStyle(.primary.opacity(0.55)).fixedSize(horizontal: false, vertical: true)
        case .routing:
            Text(Store.shared.state.folders == 0 ? "Reading your projects, then asking \(Onboarding.providerShortName(settings.jevProvider))…" : "Asking \(Onboarding.providerShortName(settings.jevProvider))…")
                .font(.system(size: 12.5)).foregroundStyle(.primary.opacity(0.55))
        case .routed(let label, let why, let ms):
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: "arrow.turn.down.right").font(.system(size: 15, weight: .semibold)).foregroundStyle(Tone.done)
                    .frame(width: 30, height: 30)
                    .background(Tone.done.opacity(0.25), in: Circle())
                VStack(alignment: .leading, spacing: 4) {
                    Text(label).font(.system(size: 16, weight: .semibold)).foregroundStyle(.primary)
                    if !why.isEmpty { Text(why).font(.system(size: 12.5)).foregroundStyle(.primary.opacity(0.6)) }
                    Text(verbatim: "\(settings.jevProvider) · \(ms) ms · dry run, nothing sent").font(.system(size: 11, design: .monospaced)).foregroundStyle(.primary.opacity(0.45))
                        .padding(.top, 2)
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .pane(RoundedRectangle(cornerRadius: 16, style: .continuous), tint: Tone.done)
            .transition(.surface())
        case .failed(let e):
            Label(e, systemImage: "exclamationmark.triangle.fill").font(.system(size: 12.5)).foregroundStyle(Tone.blocked)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

// MARK: - Done: your Reflex card

/// Arc gave you a membership card; Reflex gives you one too, made from your
/// setup. It leans toward the pointer.
private struct MemberCard: View {
    var repos: Int
    var agents: Int
    var harness: String
    var ping: Onboarding.Ping
    @ObservedObject private var settings = Settings.shared
    @Environment(\.accessibilityReduceMotion) private var reduce
    @State private var tilt = CGSize.zero
    @State private var shown = false

    private var name: String {
        let n = NSFullUserName()
        return n.isEmpty ? NSUserName() : n
    }

    private var since: String {
        let f = DateFormatter()
        f.dateFormat = "MMMM yyyy"
        return f.string(from: Date())
    }

    private var jev: String {
        if case .ok(let ms) = ping { return "\(ms) ms" }
        return "—"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("REFLEX").font(.system(size: 13, weight: .bold)).tracking(4)
                Spacer()
                HStack(spacing: 6) {
                    AgentGlyph(status: "working", size: 10)
                    AgentGlyph(status: "blocked", size: 10)
                    AgentGlyph(status: "done", size: 10)
                }
                .padding(.horizontal, 9).padding(.vertical, 6)
                .rayPill(Capsule())
            }
            Spacer()
            Text(name).font(.system(size: 26, weight: .semibold)).tracking(-0.7).lineLimit(1).minimumScaleFactor(0.6)
            Text("Member since \(since)").font(.system(size: 11.5)).foregroundStyle(.primary.opacity(0.55)).padding(.top, 2)
            Spacer().frame(height: 18)
            HStack(spacing: 0) {
                stat("\(repos)", "repos")
                stat("\(agents)", agents == 1 ? "agent" : "agents")
                stat(harness, "starts new")
                stat(jev, Onboarding.providerShortName(settings.jevProvider).lowercased())
            }
        }
        .foregroundStyle(.primary)
        .padding(22)
        .frame(width: 380, height: 240)
        .rayPill(RoundedRectangle(cornerRadius: 24, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous).strokeBorder(Color.primary.opacity(0.12), lineWidth: 1))
        .rotation3DEffect(.degrees(Double(tilt.height) * 9), axis: (x: 1, y: 0, z: 0), perspective: 0.6)
        .rotation3DEffect(.degrees(Double(-tilt.width) * 11), axis: (x: 0, y: 1, z: 0), perspective: 0.6)
        .scaleEffect(shown || reduce ? 1 : 0.92)
        .opacity(shown || reduce ? 1 : 0)
        .rotation3DEffect(.degrees(shown || reduce ? 0 : 14), axis: (x: 1, y: 0, z: 0))
        .onContinuousHover { phase in
            guard !reduce else { return }
            switch phase {
            case .active(let p):
                withAnimation(.spring(duration: 0.4, bounce: 0)) {
                    tilt = CGSize(width: (p.x - 190) / 190, height: (p.y - 120) / 120)
                }
            case .ended:
                withAnimation(.spring(duration: 0.6, bounce: 0.2)) { tilt = .zero }
            }
        }
        .task {
            try? await Task.sleep(for: .milliseconds(120))
            withAnimation(Motion.arrive) { shown = true }
        }
    }

    private func stat(_ value: String, _ label: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(value).font(.system(size: 14, weight: .semibold, design: .rounded)).lineLimit(1).minimumScaleFactor(0.7)
                .contentTransition(.numericText())
            Text(label).font(.system(size: 10.5)).foregroundStyle(.primary.opacity(0.5))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - Styling

enum OnboardType {
    /// Headlines: SF Pro Display, heavy and tightly tracked.
    static let display = Font.system(size: 42, weight: .bold)
}

private extension View {
    /// A content surface on the glass window: a faint fill and a hairline,
    /// so cards read as layers of the glass rather than glass on glass.
    func pane<S: InsettableShape>(_ shape: S, tint: Color? = nil) -> some View {
        background((tint ?? .primary).opacity(tint == nil ? 0.07 : 0.12), in: shape)
            .overlay(shape.strokeBorder(.primary.opacity(0.1), lineWidth: 0.5))
    }
}

/// A newer herdr-core, herdr, jev-fabric, instabox or boat, or a herdr
/// installed but not yet running.
struct ToolUpdate: Equatable, Identifiable {
    var tool: Onboarding.Tool
    var version: String
    /// Installed already; herdr's server runs the old one until it restarts.
    var restart: Bool
    var id: String { "\(tool.rawValue) \(version)\(restart ? " restart" : "")" }
    var title: String { restart ? "herdr \(version) needs a restart" : "\(tool.rawValue) \(version) is available" }
    var action: String { restart ? "Restart…" : "Update" }
    var menuTitle: String { restart ? "Restart herdr to Use \(version)…" : "Update \(tool.rawValue) to \(version)" }
}
