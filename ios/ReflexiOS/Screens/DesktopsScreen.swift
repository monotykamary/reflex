#if DEBUG
import ReflexShared
import SwiftUI

// Streamable Macs & Desktops Screen — 100% parity with `frontend/src/Desktops.tsx`:
// - HTTPS callout when streaming over plain HTTP non-local origin
// - Stream / Connect, Watch (read-only), Stop buttons
// - Mic device badge (`Mic · <device>`) or `Set up Reflex Microphone` hint
// - Permission Settings buttons (`Open Screen Recording Settings`, `Open Accessibility Settings`) -> `/api/desktops/permissions`
// - CUA Supervised Agent approval/takeover/resume/deny/stop panel -> `/api/desktops/control`
// - Full Stream Quality card (Sharp / Balanced / Low BW / Stock + Live Stats HUD, System Audio,
//   Audio Buffer, Match Viewer Resolution, Clipboard Sync, expandable Advanced Encoder Settings) -> `/api/desktops/settings`.

public struct DesktopsScreen: View {
    @ObservedObject public var store: ReflexMobileStore
    @Environment(\.colorScheme) private var scheme
    @State private var showAdvancedQuality = false

    public init(store: ReflexMobileStore) {
        self.store = store
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                // Header
                HStack(spacing: 10) {
                    ReflexBrandMark(size: 26)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text("Desktops")
                                .font(.system(size: 24, weight: .bold, design: .rounded))
                            if !store.desktops.isEmpty {
                                Text("\(store.desktops.count)")
                                    .font(.system(size: 12, weight: .bold, design: .rounded))
                                    .monospacedDigit()
                                    .foregroundStyle(.secondary)
                                    .padding(.horizontal, 7)
                                    .padding(.vertical, 2)
                                    .background(Color.primary.opacity(0.08), in: Capsule())
                            }
                        }
                        Text("Low-latency voxl streaming · KeyDeck · Mic & Camera")
                            .font(.system(size: 12))
                            .foregroundStyle(.secondary)
                    }
                    Spacer()

                    Button {
                        MeniscusHaptics.shared.keyTap()
                        Task { await store.refreshDesktops(quiet: false) }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle(.primary.opacity(0.84))
                            .frame(width: 34, height: 34)
                            .meniscusGlass(Circle(), interactive: true)
                    }
                    .buttonStyle(Pressable())
                    .accessibilityLabel("Refresh Desktops")

                    Button {
                        MeniscusHaptics.shared.keyTap()
                        store.showPairingSheet = true
                    } label: {
                        Image(systemName: "qrcode.viewfinder")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(.primary.opacity(0.84))
                            .frame(width: 34, height: 34)
                            .meniscusGlass(Circle(), interactive: true)
                    }
                    .buttonStyle(Pressable())
                    .accessibilityLabel("Pair Mac")
                }

                // Non-HTTPS Warning Banner (matches Desktops.tsx)
                if !store.isSecureOrigin && !store.isDemoMode {
                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: "lock.trianglebadge.exclamationmark")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(Tone.blocked)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Enable Tailscale HTTPS for Mac desktop streaming")
                                .font(.system(size: 13, weight: .semibold))
                            Text("Hardware WebCodecs decoding, clipboard sync, and fullscreen keyboard lock require HTTPS or localhost. Turn on HTTPS in Reflex → Settings → Phone.")
                                .font(.system(size: 11.5))
                                .foregroundStyle(.secondary)
                        }
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Tone.blocked.opacity(0.12), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .strokeBorder(Tone.blocked.opacity(0.30), lineWidth: 0.75)
                    )
                }

                // Machine Cards or Empty State
                if store.desktops.isEmpty {
                    VStack(spacing: 8) {
                        Image(systemName: "desktopcomputer")
                            .font(.system(size: 28, weight: .light))
                            .foregroundStyle(.secondary)
                        Text(store.desktopsLoading ? "Discovering your Macs…" : "No Macs found")
                            .font(.system(size: 15, weight: .semibold))
                        Text(store.desktopsLoading
                             ? "Checking this Mac and connected herdr-core machines."
                             : "Add Macs in Reflex → Settings → Machines to stream their screens here.")
                            .font(.system(size: 12.5))
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, 18)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 34)
                    .meniscusContentCard(radius: 16)
                } else {
                    VStack(spacing: 12) {
                        ForEach(store.desktops) { desktop in
                            DesktopCardView(
                                desktop: desktop,
                                starting: store.startingDesktopIDs.contains(desktop.id),
                                onStream: { readOnly in
                                    store.launchDesktop(desktop, readOnly: readOnly)
                                },
                                onStop: {
                                    Task { await store.stopDesktop(desktop.id) }
                                },
                                onControlCUA: { cuaId, action in
                                    Task { await store.desktopControl(machine: desktop.id, id: cuaId, action: action) }
                                },
                                onOpenPermissions: { pane in
                                    Task { await store.openDesktopPermissions(machine: desktop.id, pane: pane) }
                                }
                            )
                        }
                    }

                    // Stream Quality Card (matches Desktops.tsx StreamQuality + Advanced)
                    if let quality = store.desktopSettings {
                        DesktopStreamQualityCard(
                            settings: quality,
                            args: store.desktopSettingsArgs,
                            showAdvanced: $showAdvancedQuality
                        ) { patch in
                            Task { await store.updateDesktopSettings(patch) }
                        }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 100)
        }
        .background(MeniscusPalette.canvasBg(scheme).ignoresSafeArea())
        .refreshable {
            await store.refreshDesktops(quiet: false)
        }
        .task {
            await store.refreshDesktops(quiet: true)
        }
    }
}

// MARK: - Machine Card

private struct DesktopCardView: View {
    let desktop: DesktopInfo
    let starting: Bool
    let onStream: (Bool) -> Void
    let onStop: () -> Void
    let onControlCUA: (String, String) -> Void
    let onOpenPermissions: (String) -> Void

    private var isLive: Bool {
        desktop.phase == "live" || desktop.phase == "running"
    }

    private var isMini: Bool {
        "\(desktop.name) \(desktop.host ?? "") \(desktop.model ?? "")".lowercased().contains("mini")
    }

    private var hostSubtitle: String {
        let base = desktop.local ? "This Mac" : (desktop.host ?? desktop.id)
        if let model = desktop.model, !model.isEmpty, model != "This Mac" {
            return "\(base) · \(model)"
        }
        return base
    }

    private var statusLine: String {
        if starting { return "Starting…" }
        if !desktop.online { return "Offline" }
        if isLive {
            let v = desktop.viewers > 0 ? " · \(desktop.viewers) viewer\(desktop.viewers == 1 ? "" : "s")" : ""
            let ro = desktop.readOnly == true ? " · Watch" : ""
            return "Live\(v)\(ro)"
        }
        return "Ready"
    }

    private var installCommand: String {
        if desktop.os == "linux" {
            return "sudo apt-get install -y libx264-dev libopus-dev libyuv-dev libx11-dev libxfixes-dev libxdamage-dev libxrandr-dev libxtst-dev libxi-dev libxext-dev libpulse-dev libclang-dev clang esbuild pkg-config && cargo install --locked voxl-server"
        }
        return "brew install x264 opus pkgconf esbuild && cargo install voxl-server"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            // Header
            HStack(spacing: 12) {
                ZStack(alignment: .bottomTrailing) {
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill((isLive ? Tone.done : Tone.working).opacity(0.15))
                        .frame(width: 44, height: 44)
                    Image(systemName: desktop.os == "linux" ? "server.rack" : (isMini ? "macmini" : "desktopcomputer"))
                        .font(.system(size: 19, weight: .medium))
                        .foregroundStyle(isLive ? Tone.done : Tone.working)
                        .frame(width: 44, height: 44)
                    Circle()
                        .fill(desktop.online ? (isLive ? Tone.done : Tone.working) : Color.secondary)
                        .frame(width: 10, height: 10)
                        .overlay(Circle().strokeBorder(Color.black.opacity(0.25), lineWidth: 1.5))
                        .offset(x: 2, y: 2)
                }

                VStack(alignment: .leading, spacing: 2.5) {
                    HStack(spacing: 6) {
                        Text(desktop.name)
                            .font(.system(size: 16, weight: .semibold))
                        if isLive {
                            Text("LIVE")
                                .font(.system(size: 9.5, weight: .bold, design: .rounded))
                                .foregroundStyle(Tone.done)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Tone.done.opacity(0.16), in: Capsule())
                        }
                    }
                    Text(hostSubtitle)
                        .font(.system(size: 12.5))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }

                Spacer()
            }

            // Status Line + Mic Device Badge
            HStack(spacing: 8) {
                Text(statusLine)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(isLive ? Tone.done : .secondary)

                Spacer()

                if let mic = desktop.micDevice, !mic.isEmpty {
                    HStack(spacing: 4) {
                        Image(systemName: "mic.fill")
                            .font(.system(size: 9.5))
                        Text("Mic · \(mic)")
                            .font(.system(size: 11, weight: .semibold))
                    }
                    .foregroundStyle(Tone.done)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3.5)
                    .background(Tone.done.opacity(0.14), in: Capsule())
                } else if desktop.micMissingLoopback == true {
                    Text("Set up Reflex Microphone")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3.5)
                        .background(Color.primary.opacity(0.07), in: Capsule())
                }
            }

            // Errors & macOS Permissions Callouts (matches Desktops.tsx Issue())
            issueCallout

            // CUA Supervised Agent Control Panel
            if let cua = desktop.cua {
                cuaPanel(cua)
            }

            // Primary Actions: Stream / Connect + Stop (when live) OR Watch (read-only)
            HStack(spacing: 8) {
                Button {
                    onStream(isLive && desktop.readOnly == true)
                } label: {
                    Text(starting ? "Starting…" : (isLive ? "Connect" : "Stream"))
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .frame(height: 38)
                        .background(
                            (starting || !desktop.online) ? Color.secondary.opacity(0.35) : Tone.keyPressedGlow,
                            in: RoundedRectangle(cornerRadius: 11, style: .continuous)
                        )
                }
                .buttonStyle(Pressable())
                .disabled(starting || !desktop.online)

                if isLive {
                    Button(action: onStop) {
                        Text("Stop")
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle(.red)
                            .padding(.horizontal, 18)
                            .frame(height: 38)
                            .background(Color.red.opacity(0.14), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                    }
                    .buttonStyle(Pressable())
                } else {
                    Button {
                        onStream(true)
                    } label: {
                        Text("Watch")
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle(.primary)
                            .padding(.horizontal, 18)
                            .frame(height: 38)
                            .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                    }
                    .buttonStyle(Pressable())
                    .disabled(starting || !desktop.online)
                }
            }
        }
        .padding(14)
        .meniscusContentCard(radius: 18)
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(isLive ? Tone.done.opacity(0.35) : Color.clear, lineWidth: 1.0)
        )
    }

    @ViewBuilder
    private var issueCallout: some View {
        if let err = desktop.error, !err.isEmpty, !isLive {
            VStack(alignment: .leading, spacing: 8) {
                Text(err)
                    .font(.system(size: 12))
                    .foregroundStyle(.primary)
                if desktop.errorCode == "not_installed" {
                    Text(installCommand)
                        .font(.system(size: 10.5, design: .monospaced))
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                }
                if desktop.errorCode == "screen_recording_denied" {
                    permissionButton(label: "Open Screen Recording Settings", pane: "screen")
                }
                if desktop.errorCode == "accessibility_denied" || desktop.accessibilityWarning == true {
                    permissionButton(label: "Open Accessibility Settings", pane: "accessibility")
                }
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Tone.blocked.opacity(0.12), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
        } else if desktop.accessibilityWarning == true && isLive {
            VStack(alignment: .leading, spacing: 8) {
                Text("Accessibility permission is missing on \(desktop.name) — video works, input is blocked.")
                    .font(.system(size: 12))
                permissionButton(label: "Open Accessibility Settings", pane: "accessibility")
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Tone.blocked.opacity(0.12), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
        } else if desktop.voxlInstalled == false && !isLive {
            VStack(alignment: .leading, spacing: 6) {
                Text("Install voxl on \(desktop.local ? "this Mac" : desktop.name)")
                    .font(.system(size: 12, weight: .semibold))
                Text(installCommand)
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
        }
    }

    private func permissionButton(label: String, pane: String) -> some View {
        Button {
            onOpenPermissions(pane)
        } label: {
            Label(label, systemImage: "gearshape")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(Tone.working)
                .padding(.horizontal, 11)
                .frame(height: 30)
                .background(Tone.working.opacity(0.14), in: Capsule())
        }
        .buttonStyle(Pressable())
    }

    private func cuaPanel(_ cua: ComputerUse) -> some View {
        let primaryAction: String = {
            switch cua.state {
            case "pending": return "approve"
            case "active": return "pause"
            default: return "resume"
            }
        }()
        let primaryLabel: String = {
            switch cua.state {
            case "pending":
                if cua.observe { return "Allow viewing" }
                return cua.existingProfile ? "Allow control + profile" : "Allow control"
            case "active": return "Take over"
            default: return "Resume"
            }
        }()

        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 7) {
                AgentBead(status: cua.state == "pending" ? "blocked" : "working", size: 8)
                Text("\(cua.controller) · \(cua.busy ? "running" : cua.state) · \(cua.tool)")
                    .font(.system(size: 12.5, weight: .semibold))
                    .lineLimit(1)
            }

            if cua.existingProfile {
                Text("Includes signed-in Chromium profile")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(Tone.blocked)
            }

            Text("\(cua.observe ? "Screen reads only" : "Full desktop access") · expires after 5 min idle")
                .font(.system(size: 11.5))
                .foregroundStyle(.secondary)

            HStack(spacing: 8) {
                Button {
                    onControlCUA(cua.id, primaryAction)
                } label: {
                    Text(primaryLabel)
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 12)
                        .frame(height: 32)
                        .background(Tone.keyPressedGlow, in: Capsule())
                }
                .buttonStyle(Pressable())

                Button {
                    onControlCUA(cua.id, "stop")
                } label: {
                    Text(cua.state == "pending" ? "Deny" : "Stop")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(.primary)
                        .padding(.horizontal, 12)
                        .frame(height: 32)
                        .background(Color.primary.opacity(0.09), in: Capsule())
                }
                .buttonStyle(Pressable())
            }
        }
        .padding(11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Tone.blocked.opacity(0.11), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(Tone.blocked.opacity(0.32), lineWidth: 0.75)
        )
    }
}

// MARK: - Stream Quality Settings Card (1:1 Desktops.tsx parity)

private struct DesktopStreamQualityCard: View {
    let settings: VoxlStreamSettings
    let args: [String]
    @Binding var showAdvanced: Bool
    let onPatch: ([String: Any]) -> Void

    private let profiles: [(id: String, label: String)] = [
        ("sharp", "Sharp"),
        ("balanced", "Balanced"),
        ("low-bandwidth", "Low BW"),
        ("stock", "Stock"),
    ]

    private func fmtMbps(_ kbps: Int) -> String {
        kbps % 1000 == 0 ? "\(kbps / 1000)" : String(format: "%.1f", Double(kbps) / 1000.0)
    }

    private var summaryLine: String {
        "\(settings.preset) · CRF \(settings.crf) (still \(settings.paintoverCrf)) · \(fmtMbps(settings.minKbps))–\(fmtMbps(settings.maxKbps)) Mbps · \(settings.framerate) fps"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Stream Quality")
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(.secondary)
                Text(settings.profile == "custom" ? "Custom" : settings.profile.capitalized)
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(Tone.working)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 2)
                    .background(Tone.working.opacity(0.14), in: Capsule())
                Spacer()
            }

            VStack(alignment: .leading, spacing: 0) {
                // Profile Segmented Selector + Summary
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 4) {
                        ForEach(profiles, id: \.id) { prof in
                            let active = settings.profile == prof.id
                            Button {
                                MeniscusHaptics.shared.keyTap()
                                onPatch(["profile": prof.id])
                            } label: {
                                Text(prof.label)
                                    .font(.system(size: 12.5, weight: .semibold))
                                    .foregroundStyle(active ? .white : .primary)
                                    .frame(maxWidth: .infinity)
                                    .frame(height: 32)
                                    .background(
                                        active ? Tone.keyPressedGlow : Color.primary.opacity(0.06),
                                        in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    )
                            }
                            .buttonStyle(Pressable())
                        }
                    }

                    Text(summaryLine)
                        .font(.system(size: 11.5, design: .monospaced))
                        .foregroundStyle(.secondary)
                }
                .padding(14)

                Divider().opacity(0.35)

                qualityToggleRow(
                    title: "Live Stats HUD",
                    subtitle: "Show fps, Mbps, decode/server ms, codec & queue on streams.",
                    isOn: settings.showStats
                ) { onPatch(["showStats": !settings.showStats]) }

                Divider().opacity(0.35).padding(.leading, 14)

                qualityToggleRow(
                    title: "System Audio",
                    subtitle: "Stream desktop audio (Opus \(max(64, settings.audioBitrate / 1000)) kbps).",
                    isOn: settings.audioEnabled
                ) { onPatch(["audioEnabled": !settings.audioEnabled]) }

                if settings.audioEnabled {
                    Divider().opacity(0.35).padding(.leading, 14)
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Audio Buffer").font(.system(size: 13.5, weight: .semibold))
                            Text("Smooths video bursts & Tailscale jitter.")
                                .font(.system(size: 11.5))
                                .foregroundStyle(.secondary)
                        }
                        Spacer()
                        Picker("Audio Buffer", selection: Binding(
                            get: { settings.audioBuffer },
                            set: { onPatch(["audioBuffer": $0]) }
                        )) {
                            Text("Adaptive").tag("adaptive")
                            Text("Low (50 ms)").tag("low")
                            Text("Smooth (140 ms+)").tag("smooth")
                        }
                        .pickerStyle(.menu)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                }

                Divider().opacity(0.35).padding(.leading, 14)

                qualityToggleRow(
                    title: "Match Viewer Resolution",
                    subtitle: ReflexMobileStore.resizeHint,
                    isOn: settings.enableResize
                ) { onPatch(["enableResize": !settings.enableResize]) }

                Divider().opacity(0.35).padding(.leading, 14)

                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Clipboard Sync").font(.system(size: 13.5, weight: .semibold))
                        Text("Direction for copy/paste sync between viewer and Mac.")
                            .font(.system(size: 11.5))
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Picker("Clipboard Sync", selection: Binding(
                        get: { settings.enableClipboard },
                        set: { onPatch(["enableClipboard": $0]) }
                    )) {
                        Text("Two-way").tag("true")
                        Text("To Mac only").tag("in")
                        Text("From Mac only").tag("out")
                        Text("Off").tag("false")
                    }
                    .pickerStyle(.menu)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)

                Divider().opacity(0.35)

                // Expandable Advanced Encoder & Capture Settings
                Button {
                    MeniscusHaptics.shared.keyTap()
                    withAnimation(Motion.swap) { showAdvanced.toggle() }
                } label: {
                    HStack {
                        Text("Advanced Encoder & Capture Settings")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(.primary)
                        Spacer()
                        Image(systemName: showAdvanced ? "chevron.up" : "chevron.down")
                            .font(.system(size: 11, weight: .bold))
                            .foregroundStyle(.secondary)
                    }
                    .padding(14)
                }
                .buttonStyle(.plain)

                if showAdvanced {
                    VStack(alignment: .leading, spacing: 10) {
                        advancedMenuRow("x264 Preset", value: settings.preset, options: [
                            ("ultrafast", "ultrafast (Baseline)"),
                            ("superfast", "superfast (Recommended)"),
                            ("veryfast", "veryfast (High)"),
                            ("faster", "faster (High)"),
                            ("fast", "fast (Heavy CPU)"),
                        ]) { onPatch(["preset": $0]) }

                        advancedStepperRow("Base CRF", value: settings.crf, range: 10...35, step: 1) {
                            onPatch(["crf": $0])
                        }
                        advancedStepperRow("Still Paint-Over CRF", value: settings.paintoverCrf, range: 8...30, step: 1) {
                            onPatch(["paintoverCrf": $0])
                        }
                        advancedMenuRow("Framerate Cap", value: "\(settings.framerate)", options: [
                            ("15", "15 fps"), ("24", "24 fps"), ("30", "30 fps"),
                            ("45", "45 fps"), ("60", "60 fps"), ("90", "90 fps"), ("120", "120 fps"),
                        ]) { if let n = Int($0) { onPatch(["framerate": n]) } }

                        advancedMenuRow("Max Capture Pixels", value: "\(settings.maxCapturePixels)", options: [
                            ("921600", "720p (0.9M px)"),
                            ("2073600", "1080p (2.1M px)"),
                            ("3686400", "1440p (3.7M px)"),
                            ("4096000", "2560×1600 (4.1M px)"),
                            ("8294400", "4K (8.3M px)"),
                        ]) { if let n = Int($0) { onPatch(["maxCapturePixels": n]) } }

                        HStack {
                            Text("Adaptive Threads").font(.system(size: 12.5, weight: .medium))
                            Spacer()
                            Button(settings.adaptiveThreads ? "On" : "Off") {
                                onPatch(["adaptiveThreads": !settings.adaptiveThreads])
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                        }

                        HStack {
                            Text("Host Cursor in Video").font(.system(size: 12.5, weight: .medium))
                            Spacer()
                            Button(settings.showCursor ? "On" : "Off") {
                                onPatch(["showCursor": !settings.showCursor])
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                        }

                        if !args.isEmpty {
                            Text(args.joined(separator: " "))
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundStyle(.secondary)
                                .padding(8)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 8))
                        }

                        HStack {
                            Spacer()
                            Button("Reset to Sharp") {
                                onPatch(["profile": "sharp"])
                            }
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(Tone.working)
                        }
                    }
                    .padding(.horizontal, 14)
                    .padding(.bottom, 14)
                }
            }
            .meniscusContentCard(radius: 18)
        }
    }

    private func qualityToggleRow(title: String, subtitle: String, isOn: Bool, action: @escaping () -> Void) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 13.5, weight: .semibold))
                Text(subtitle).font(.system(size: 11.5)).foregroundStyle(.secondary)
            }
            Spacer()
            Button(action: action) {
                Text(isOn ? "On" : "Off")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(isOn ? .white : .primary)
                    .padding(.horizontal, 12)
                    .frame(height: 30)
                    .background(isOn ? Tone.keyPressedGlow : Color.primary.opacity(0.08), in: Capsule())
            }
            .accessibilityLabel(title)
            .accessibilityValue(isOn ? "On" : "Off")
            .buttonStyle(Pressable())
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }

    private func advancedMenuRow(
        _ title: String,
        value: String,
        options: [(String, String)],
        onSelect: @escaping (String) -> Void
    ) -> some View {
        HStack {
            Text(title).font(.system(size: 12.5, weight: .medium))
            Spacer()
            Picker(title, selection: Binding(get: { value }, set: onSelect)) {
                ForEach(options, id: \.0) { id, label in
                    Text(label).tag(id)
                }
            }
            .pickerStyle(.menu)
        }
    }

    private func advancedStepperRow(
        _ title: String,
        value: Int,
        range: ClosedRange<Int>,
        step: Int,
        onChange: @escaping (Int) -> Void
    ) -> some View {
        HStack {
            Text(title).font(.system(size: 12.5, weight: .medium))
            Spacer()
            Stepper("\(value)", value: Binding(get: { value }, set: onChange), in: range, step: step)
                .font(.system(size: 12.5, weight: .semibold, design: .monospaced))
                .fixedSize()
        }
    }
}
#endif
