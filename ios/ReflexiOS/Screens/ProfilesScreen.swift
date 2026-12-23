import ReflexShared
import SwiftUI

// Harness Profiles & Usage Limits Screen — 100% parity with `frontend/src/Profiles.tsx`:
// - Refresh button + error banner
// - Grouped quota windows by model (`All models`, `5h`, `Week`, resets timestamp)
// - Token expiry countdown (`token Xh left` / `token expired`)
// - `Refresh owner · <machine>`
// - Stale warning (`Refresh failed · Last known ...`)
// - Horizontal edge-faded machine sync badges (`✓ mini`, `⚠ workbench · Behind`).

public struct ProfileLimitEntry: Equatable, Identifiable, Sendable {
    public var id: String { window.id }
    public var window: ProfileUsageWindow
    public var span: String
}

public struct ProfileLimitGroup: Equatable, Identifiable, Sendable {
    public var id: String { name }
    public var name: String
    public var entries: [ProfileLimitEntry]
}

public enum ProfileLimitGrouper {
    private static let periodTokens: Set<String> = ["Week", "5h", "5 hours"]

    public static func group(_ windows: [ProfileUsageWindow]) -> [ProfileLimitGroup] {
        var order: [String] = []
        var map: [String: [ProfileLimitEntry]] = [:]

        for limit in windows {
            let parts = limit.label.components(separatedBy: " · ")
            let period = parts.first(where: { periodTokens.contains($0) })
            let groupParts = parts.filter { $0 != period }
            let groupName = groupParts.isEmpty ? "All models" : groupParts.joined(separator: " · ")
            let span: String = {
                guard let period else { return "" }
                return period == "5 hours" ? "5h" : period
            }()
            if map[groupName] == nil {
                order.append(groupName)
                map[groupName] = []
            }
            map[groupName]?.append(ProfileLimitEntry(window: limit, span: span))
        }

        return order.map { ProfileLimitGroup(name: $0, entries: map[$0] ?? []) }
    }

    public static func tokenLife(expiresMs: Int, nowMs: Int = Int(Date().timeIntervalSince1970 * 1000)) -> String {
        let mins = Int(floor(Double(expiresMs - nowMs) / 60_000.0))
        if mins < 0 { return "token expired" }
        let duration: String
        if mins < 60 {
            duration = "\(mins)m"
        } else if mins < 2880 {
            duration = "\(mins / 60)h"
        } else {
            duration = "\(mins / 1440)d"
        }
        return "token \(duration) left"
    }

    private static let resetFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "MMM d, h:mm a"
        return f
    }()

    public static func formatDate(epochMs: Int) -> String {
        resetFormatter.string(from: Date(timeIntervalSince1970: Double(epochMs) / 1000.0))
    }
}

public struct ProfilesScreen: View {
    @ObservedObject public var store: ReflexMobileStore
    @Environment(\.colorScheme) private var scheme

    public init(store: ReflexMobileStore) {
        self.store = store
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack(spacing: 10) {
                    ReflexBrandMark(size: 26)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Profiles")
                            .font(.system(size: 24, weight: .bold, design: .rounded))
                        Text("Signed-in harness accounts synced via reflex-keys")
                            .font(.system(size: 12))
                            .foregroundStyle(.secondary)
                    }
                    Spacer()

                    Button {
                        MeniscusHaptics.shared.keyTap()
                        Task { await store.loadLiveProfiles() }
                    } label: {
                        Text(store.profilesLoading ? "Loading…" : "Refresh")
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(.primary)
                            .padding(.horizontal, 12)
                            .frame(height: 32)
                            .meniscusGlassCapsule(interactive: true)
                    }
                    .buttonStyle(Pressable())
                    .disabled(store.profilesLoading)
                }

                if let err = store.profilesError {
                    HStack(spacing: 8) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .foregroundStyle(Tone.blocked)
                        Text(err)
                            .font(.system(size: 12.5))
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Tone.blocked.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }

                if store.profiles.isEmpty {
                    VStack(spacing: 8) {
                        Image(systemName: "person.crop.circle.badge.checkmark")
                            .font(.system(size: 28, weight: .light))
                            .foregroundStyle(.secondary)
                        Text("No profiles synced yet")
                            .font(.system(size: 15, weight: .semibold))
                        Text("No Claude, Codex, or Antigravity profiles on this machine yet.")
                            .font(.system(size: 12.5))
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, 18)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 36)
                    .meniscusContentCard(radius: 16)
                } else {
                    ForEach(store.profiles) { profile in
                        ProfileCardView(profile: profile)
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 96)
        }
        .background(MeniscusPalette.canvasBg(scheme).ignoresSafeArea())
        .refreshable {
            await store.loadLiveProfiles()
        }
        .task {
            await store.loadLiveProfiles()
        }
    }
}

private struct ProfileCardView: View {
    let profile: DemoProfileCard
    @Environment(\.colorScheme) private var scheme

    private var parsed: (kind: String, profile: String) {
        ProfileSpec.split(profile.spec)
    }

    private var hasWarning: Bool {
        profile.statusWarning
            || !profile.behindMachines.isEmpty
            || profile.usageStale
            || profile.windows.isEmpty
            || (profile.tokenExpiresMs.map { $0 < Int(Date().timeIntervalSince1970 * 1000) } ?? false)
    }

    private var subtitleText: String {
        var bits: [String] = []
        if !profile.plan.isEmpty { bits.append(profile.plan) }
        if let exp = profile.tokenExpiresMs {
            bits.append(ProfileLimitGrouper.tokenLife(expiresMs: exp))
        }
        if !bits.isEmpty { return bits.joined(separator: " · ") }
        return hasWarning ? "Check usage" : "Signed in"
    }

    private var groupedLimits: [ProfileLimitGroup] {
        ProfileLimitGrouper.group(profile.windows)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            // Heading
            HStack(spacing: 10) {
                HarnessLogoBadge(kind: profile.harness, size: 34)

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(profile.spec)
                            .font(.system(size: 15, weight: .bold, design: .monospaced))
                        if !parsed.profile.isEmpty {
                            ProfileBadgePill(kind: profile.harness, profile: parsed.profile)
                        }
                        Spacer(minLength: 4)
                        if profile.isDefault {
                            Text("Default")
                                .font(.system(size: 10.5, weight: .semibold))
                                .foregroundStyle(Tone.working)
                                .padding(.horizontal, 7.5)
                                .padding(.vertical, 2.5)
                                .background(Tone.working.opacity(0.16), in: Capsule())
                        }
                    }

                    Text(subtitleText)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(hasWarning ? Tone.blocked : .secondary)
                }
            }

            // Refresh Owner
            if let owner = profile.refreshOwner, !owner.isEmpty {
                HStack(spacing: 6) {
                    Image(systemName: "desktopcomputer")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(.secondary)
                    Text("Refresh owner · \(owner)")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(.secondary)
                }
            }

            // Grouped Quota Windows
            if groupedLimits.isEmpty {
                Text("Usage unavailable")
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
            } else {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(groupedLimits) { group in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(group.name)
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(.primary.opacity(0.85))

                            ForEach(group.entries) { entry in
                                let used = entry.window.percent
                                VStack(alignment: .leading, spacing: 4) {
                                    HStack(spacing: 8) {
                                        if !entry.span.isEmpty {
                                            Text(entry.span)
                                                .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                                                .foregroundStyle(.secondary)
                                                .frame(minWidth: 34, alignment: .leading)
                                        }

                                        GeometryReader { geo in
                                            ZStack(alignment: .leading) {
                                                Capsule().fill(Color.primary.opacity(0.08))
                                                Capsule()
                                                    .fill(used > 85 ? Tone.blocked : HarnessIdentity.tint(for: profile.harness))
                                                    .frame(width: geo.size.width * CGFloat(used) / 100.0)
                                            }
                                        }
                                        .frame(height: 6)

                                        Text("\(used)% used")
                                            .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                                            .monospacedDigit()
                                            .frame(minWidth: 60, alignment: .trailing)
                                    }

                                    if let resetsAt = entry.window.resetsAtMs, used > 0 {
                                        Text("Resets \(ProfileLimitGrouper.formatDate(epochMs: resetsAt))")
                                            .font(.system(size: 10.5))
                                            .foregroundStyle(.secondary)
                                    }
                                }
                            }
                        }
                    }

                    if profile.usageStale, let updatedAt = profile.usageUpdatedAtMs {
                        HStack(spacing: 5) {
                            Image(systemName: "exclamationmark.circle.fill")
                                .font(.system(size: 11))
                                .foregroundStyle(Tone.blocked)
                            Text("Refresh failed · Last known \(ProfileLimitGrouper.formatDate(epochMs: updatedAt))")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(Tone.blocked)
                        }
                    }
                }
            }

            // Machine Sync Badges (`✓ mini`, `⚠ workbench · Behind`) with dynamic edge fade
            if !profile.syncedMachines.isEmpty || !profile.behindMachines.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(profile.syncedMachines, id: \.self) { m in
                            Text("✓ \(m)")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(Tone.done)
                                .padding(.horizontal, 8.5)
                                .padding(.vertical, 4)
                                .background(Tone.done.opacity(scheme == .dark ? 0.16 : 0.12), in: Capsule())
                        }
                        ForEach(profile.behindMachines, id: \.self) { m in
                            Text("⚠ \(m) · Behind")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(Tone.blocked)
                                .padding(.horizontal, 8.5)
                                .padding(.vertical, 4)
                                .background(Tone.blocked.opacity(scheme == .dark ? 0.18 : 0.14), in: Capsule())
                        }
                    }
                }
                .horizontalEdgeFade(width: 24)
            }
        }
        .padding(14)
        .meniscusContentCard(radius: 16)
    }
}
