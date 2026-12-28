import ReflexShared
import SwiftUI

public struct ProfilesScreen: View {
    @ObservedObject public var store: ReflexMobileStore
    @Environment(\.colorScheme) private var scheme

    let onLaunch: (String) -> Void

    public init(store: ReflexMobileStore, onLaunch: @escaping (String) -> Void) {
        self.onLaunch = onLaunch
        self.store = store
    }

    public var body: some View {
        MobileSurface(snapshot: snapshot) { action in
            if action["type"] == "launchProfile", let spec = action["id"],
               store.profiles.contains(where: { $0.spec == spec }) { onLaunch(spec) }
            if action["type"] == "refresh", !store.profilesLoading {
                Task { await store.loadLiveProfiles() }
            }
        }
        .task { await store.loadLiveProfiles() }
        .onChange(of: store.selectedTab) { _, tab in
            if tab == .profiles, !store.profilesLoading { Task { await store.loadLiveProfiles() } }
        }
    }

    private var snapshot: [String: Any] {
        let profiles: [[String: Any]] = store.profiles.map { profile in
            let windows: [[String: Any]] = profile.windows.map {
                ["label": $0.label, "percent": $0.percent, "resetsAt": $0.resetsAtMs as Any]
            }
            let usage: [String: Any] = [
                "plan": profile.plan, "at": profile.usageUpdatedAtMs ?? 0,
                "stale": profile.usageStale, "windows": windows,
            ]
            let status: [String: Any] = [
                "owner": profile.refreshOwner as Any, "warning": profile.statusWarning,
                "expires": profile.tokenExpiresMs as Any, "current": profile.syncedMachines,
                "behind": profile.behindMachines,
            ]
            return ["name": profile.spec, "isDefault": profile.isDefault, "usage": usage, "status": status]
        }
        return ["screen": "profiles", "dark": scheme == .dark, "connected": store.connected,
                "profiles": profiles, "canLaunchProfile": !store.isDemoMode, "loading": store.profilesLoading, "error": store.profilesError ?? ""]
    }
}
