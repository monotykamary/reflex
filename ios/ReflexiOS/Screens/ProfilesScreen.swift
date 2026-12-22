import ReflexShared
import SwiftUI

// Harness Profiles & Usage Limits Screen (mirrors macOS ProfilesPane.swift).

public struct ProfilesScreen: View {
    @ObservedObject public var store: ReflexMobileStore
    @Environment(\.colorScheme) private var scheme

    public init(store: ReflexMobileStore) {
        self.store = store
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Profiles")
                        .font(.system(size: 26, weight: .bold, design: .rounded))
                    Text("Signed-in harness accounts synced via reflex-keys")
                        .font(.system(size: 12))
                        .foregroundStyle(.secondary)
                }

                ForEach(store.profiles) { profile in
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            Text(profile.spec)
                                .font(.system(size: 15, weight: .bold, design: .monospaced))
                            if profile.isDefault {
                                Text("Default")
                                    .font(.system(size: 10.5, weight: .semibold))
                                    .foregroundStyle(Tone.working)
                                    .padding(.horizontal, 7)
                                    .padding(.vertical, 2.5)
                                    .background(Tone.working.opacity(0.16), in: Capsule())
                            }
                            Spacer()
                            Text(profile.plan)
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(.secondary)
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
                                        .fill(profile.percentUsed > 80 ? Tone.blocked : Tone.working)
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
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 96)
        }
        .background(MeniscusPalette.canvasBg(scheme).ignoresSafeArea())
    }
}
