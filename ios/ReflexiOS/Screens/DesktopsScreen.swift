import ReflexShared
import SwiftUI

// Streamable Macs & Instaboxes Screen — 1-tap launch into Nimvo-grade RemoteDesktopStageView.

public struct DesktopsScreen: View {
    @ObservedObject public var store: ReflexMobileStore
    @Environment(\.colorScheme) private var scheme

    public init(store: ReflexMobileStore) {
        self.store = store
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                // Header
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Desktops")
                            .font(.system(size: 26, weight: .bold, design: .rounded))
                        Text("Low-latency voxl streaming · KeyDeck · Mic & Camera")
                            .font(.system(size: 12))
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button {
                        MeniscusHaptics.shared.keyTap()
                        store.showPairingSheet = true
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "qrcode.viewfinder")
                            Text("Pair")
                                .font(.system(size: 13, weight: .semibold))
                        }
                        .padding(.horizontal, 13)
                        .frame(height: 36)
                        .meniscusGlassCapsule(interactive: true)
                    }
                    .buttonStyle(Pressable())
                }

                // Streamable Machines
                VStack(spacing: 12) {
                    ForEach(store.desktops) { desktop in
                        DesktopCardView(desktop: desktop) {
                            store.launchDesktop(desktop)
                        }
                    }
                }

                // Capability Summary Card
                VStack(alignment: .leading, spacing: 10) {
                    Text("Meniscus × Nimvo Remote Controls")
                        .font(.system(size: 13.5, weight: .semibold))

                    featureRow(icon: "laptopcomputer", tint: Tone.working, title: "iPhone Duo 90° Clamshell", detail: "Top display + 14pt hinge crease + 6-row LED Mac KeyDeck")
                    featureRow(icon: "hand.draw", tint: Tone.done, title: "350ms Long-Press Drag Lock", detail: "Lift & multi-swipe across monitors, tap anywhere to drop")
                    featureRow(icon: "waveform.badge.mic", tint: Tone.micLive, title: "On-Device Dictation + Mac Mic", detail: "Live glass transcript pill & orange Reflex Microphone passthrough")
                    featureRow(icon: "faceid", tint: Tone.route, title: "Device-Only Face ID Unlock", detail: "Credentials stay strictly in this iPhone's Secure Enclave Keychain")
                }
                .padding(16)
                .meniscusContentCard(radius: 18)
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 96)
        }
        .background(MeniscusPalette.canvasBg(scheme).ignoresSafeArea())
        .refreshable {
            await store.refreshAll()
        }
    }

    private func featureRow(icon: String, tint: Color, title: String, detail: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: icon)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(tint)
                .frame(width: 28, height: 28)
                .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.system(size: 13, weight: .semibold))
                Text(detail).font(.system(size: 11.5)).foregroundStyle(.secondary)
            }
        }
    }
}

private struct DesktopCardView: View {
    let desktop: DesktopInfo
    let onStream: () -> Void

    private var isLive: Bool { desktop.phase == "live" }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                ZStack {
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill((isLive ? Tone.done : Tone.working).opacity(0.16))
                    Image(systemName: desktop.os == "linux" ? "server.rack" : "desktopcomputer")
                        .font(.system(size: 20, weight: .medium))
                        .foregroundStyle(isLive ? Tone.done : Tone.working)
                }
                .frame(width: 46, height: 46)

                VStack(alignment: .leading, spacing: 3) {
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
                    Text(desktop.model ?? desktop.host ?? "Tailscale Mac")
                        .font(.system(size: 12.5))
                        .foregroundStyle(.secondary)
                    if let host = desktop.host {
                        Text(host)
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundStyle(.secondary.opacity(0.8))
                    }
                }

                Spacer()

                Button(action: onStream) {
                    Text(isLive ? "Connect" : "Stream")
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 16)
                        .frame(height: 36)
                        .background(Tone.keyPressedGlow, in: Capsule())
                }
                .buttonStyle(Pressable())
                .disabled(!desktop.online)
            }

            // Computer Use Active Controller Banner
            if let cua = desktop.cua {
                HStack(spacing: 8) {
                    AgentBead(status: "working", size: 8)
                    Text("\(cua.controller) is using \(cua.tool)")
                        .font(.system(size: 12, weight: .medium))
                    Spacer()
                    Button("Take Over", action: onStream)
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(Tone.blocked)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .background(Tone.blocked.opacity(0.12), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }

            // Capabilities Strip
            HStack(spacing: 12) {
                if let ver = desktop.voxlVersion {
                    Label("voxl \(ver)", systemImage: "bolt.horizontal.fill")
                }
                if let mic = desktop.micDevice {
                    Label(mic, systemImage: "mic.fill")
                }
                if desktop.relayAvailable == true {
                    Label("Tailscale", systemImage: "lock.shield.fill")
                }
            }
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(.secondary)
        }
        .padding(14)
        .meniscusContentCard(radius: 18)
    }
}
