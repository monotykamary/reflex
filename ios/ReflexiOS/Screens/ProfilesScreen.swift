import ReflexShared
import SwiftUI

// Harness Profiles & Usage Limits Screen (mirrors macOS ProfilesPane.swift & Web /api/profiles).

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
                }

                if store.profiles.isEmpty {
                    VStack(spacing: 8) {
                        Image(systemName: "person.crop.circle.badge.checkmark")
                            .font(.system(size: 28, weight: .light))
                            .foregroundStyle(.secondary)
                        Text("No profiles synced yet")
                            .font(.system(size: 15, weight: .semibold))
                        Text("Add named Claude, Codex, Agy, or Pi logins on your Mac in Reflex → Profiles to monitor quotas here.")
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
                        let parsed = ProfileSpec.split(profile.spec)
                        VStack(alignment: .leading, spacing: 11) {
                            HStack(spacing: 10) {
                                HarnessLogoBadge(kind: profile.harness, size: 34)

                                VStack(alignment: .leading, spacing: 2) {
                                    HStack(spacing: 6) {
                                        Text(profile.spec)
                                            .font(.system(size: 15, weight: .bold, design: .monospaced))
                                        if !parsed.profile.isEmpty {
                                            ProfileBadgePill(kind: profile.harness, profile: parsed.profile)
                                        }
                                        if profile.isDefault {
                                            Text("Default")
                                                .font(.system(size: 10, weight: .semibold))
                                                .foregroundStyle(Tone.working)
                                                .padding(.horizontal, 6.5)
                                                .padding(.vertical, 2)
                                                .background(Tone.working.opacity(0.16), in: Capsule())
                                        }
                                    }
                                    Text(profile.plan)
                                        .font(.system(size: 12, weight: .medium))
                                        .foregroundStyle(.secondary)
                                }

                                Spacer()
                            }

                            // Quota Progress Bar
                            VStack(alignment: .leading, spacing: 5) {
                                HStack {
                                    Text("\(profile.windowLabel) · \(profile.percentUsed)% used")
                                        .font(.system(size: 12, weight: .medium))
                                    Spacer()
                                    Text(profile.resetsIn)
                                        .font(.system(size: 11.5))
                                        .foregroundStyle(.secondary)
                                }
                                GeometryReader { geo in
                                    ZStack(alignment: .leading) {
                                        Capsule().fill(Color.primary.opacity(0.08))
                                        Capsule()
                                            .fill(profile.percentUsed > 80 ? Tone.blocked : HarnessIdentity.tint(for: profile.harness))
                                            .frame(width: geo.size.width * CGFloat(profile.percentUsed) / 100.0)
                                    }
                                }
                                .frame(height: 6)
                            }

                            // Synced Machines Chips
                            ScrollView(.horizontal, showsIndicators: false) {
                                HStack(spacing: 6) {
                                    ForEach(profile.syncedMachines, id: \.self) { m in
                                        HStack(spacing: 4) {
                                            Circle().fill(Tone.done).frame(width: 6, height: 6)
                                            Text(m).font(.system(size: 11, weight: .medium))
                                        }
                                        .padding(.horizontal, 8)
                                        .padding(.vertical, 4)
                                        .background(Color.primary.opacity(0.06), in: Capsule())
                                    }
                                }
                            }
                        }
                        .padding(14)
                        .meniscusContentCard(radius: 16)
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
    }
}
