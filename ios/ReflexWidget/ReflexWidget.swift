#if canImport(WidgetKit)
import Foundation
import SwiftUI
import WidgetKit

// Real Quick-Connect WidgetKit Extension for ReflexiOS (Meniscus × Nimvo 1.14).
// Reads live persisted machine state from the shared App Group (`group.ai.reflex.mobile`)
// and surfaces a clear diagnostic if the App Group is unavailable (never silently falling
// back to isolated `.standard` defaults). Contains ZERO fake machines in live timelines and
// intentionally exposes NO Sleep/Shutdown buttons on the Home Screen.

public enum ReflexWidgetConstants {
    public static let appGroupSuite = "group.ai.reflex.mobile"
    public static let snapshotKey = "reflex.widget.snapshot.v1"
    public static let widgetKind = "ReflexWidget"
    public static let emptyStateURL = URL(string: "reflex://pair")!
    public static let desktopsListURL = URL(string: "reflex://desktops")!
}

public struct ReflexWidgetMachinePayload: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var online: Bool
    public var live: Bool
    public var locked: Bool
    public var workingAgents: Int
    public var blockedAgents: Int
    public var updatedAt: Date

    public init(
        id: String,
        name: String,
        online: Bool,
        live: Bool,
        locked: Bool,
        workingAgents: Int,
        blockedAgents: Int,
        updatedAt: Date
    ) {
        self.id = id
        self.name = name
        self.online = online
        self.live = live
        self.locked = locked
        self.workingAgents = workingAgents
        self.blockedAgents = blockedAgents
        self.updatedAt = updatedAt
    }

    public var desktopDeepLinkURL: URL {
        let trimmed = id.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let encoded = trimmed.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed),
              !encoded.contains("/"),
              let url = URL(string: "reflex://desktop/\(encoded)") else {
            return ReflexWidgetConstants.desktopsListURL
        }
        return url
    }
}

public struct ReflexWidgetSnapshotPayload: Codable, Equatable, Sendable {
    public var machines: [ReflexWidgetMachinePayload]
    public var updatedAt: Date

    public init(machines: [ReflexWidgetMachinePayload], updatedAt: Date = Date()) {
        self.machines = machines
        self.updatedAt = updatedAt
    }

    public static func loadLive(defaults: UserDefaults? = nil) -> ReflexWidgetSnapshotPayload {
        guard let shared = defaults ?? UserDefaults(suiteName: ReflexWidgetConstants.appGroupSuite),
              let data = shared.data(forKey: ReflexWidgetConstants.snapshotKey),
              let decoded = try? JSONDecoder().decode(ReflexWidgetSnapshotPayload.self, from: data) else {
            return ReflexWidgetSnapshotPayload(machines: [], updatedAt: .distantPast)
        }
        return decoded
    }

    public static var isAppGroupAvailable: Bool {
        UserDefaults(suiteName: ReflexWidgetConstants.appGroupSuite) != nil
    }
}

public struct ReflexWidgetEntry: TimelineEntry {
    public let date: Date
    public let snapshot: ReflexWidgetSnapshotPayload
    public let isPlaceholder: Bool

    public init(date: Date, snapshot: ReflexWidgetSnapshotPayload, isPlaceholder: Bool = false) {
        self.date = date
        self.snapshot = snapshot
        self.isPlaceholder = isPlaceholder
    }
}

public struct ReflexWidgetProvider: TimelineProvider {
    public init() {}

    public func placeholder(in context: Context) -> ReflexWidgetEntry {
        // Structural redacted skeleton only — never used for live timelines.
        ReflexWidgetEntry(
            date: Date(),
            snapshot: ReflexWidgetSnapshotPayload(machines: [], updatedAt: Date()),
            isPlaceholder: true
        )
    }

    public func getSnapshot(in context: Context, completion: @escaping (ReflexWidgetEntry) -> Void) {
        let live = ReflexWidgetSnapshotPayload.loadLive()
        completion(ReflexWidgetEntry(date: Date(), snapshot: live, isPlaceholder: context.isPreview && live.machines.isEmpty))
    }

    public func getTimeline(in context: Context, completion: @escaping (Timeline<ReflexWidgetEntry>) -> Void) {
        let now = Date()
        let live = ReflexWidgetSnapshotPayload.loadLive()
        let entry = ReflexWidgetEntry(date: now, snapshot: live, isPlaceholder: false)
        let nextRefresh = Calendar.current.date(byAdding: .minute, value: 5, to: now) ?? now.addingTimeInterval(300)
        completion(Timeline(entries: [entry], policy: .after(nextRefresh)))
    }
}

// MARK: - Meniscus Glass Styling & Views

private enum WidgetTone {
    static let working = Color(red: 92 / 255, green: 140 / 255, blue: 255 / 255)
    static let blocked = Color(red: 255 / 255, green: 176 / 255, blue: 33 / 255)
    static let done = Color(red: 64 / 255, green: 209 / 255, blue: 135 / 255)
    static let offline = Color.secondary.opacity(0.6)
}

public struct ReflexWidgetEntryView: View {
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme
    public let entry: ReflexWidgetEntry

    public init(entry: ReflexWidgetEntry) {
        self.entry = entry
    }

    public var body: some View {
        Group {
            if entry.isPlaceholder {
                placeholderView
            } else if entry.snapshot.machines.isEmpty {
                emptyStateView
            } else {
                switch family {
                case .systemMedium:
                    mediumView(machines: Array(entry.snapshot.machines.prefix(3)))
                default:
                    smallView(machine: entry.snapshot.machines[0])
                }
            }
        }
        .containerBackground(for: .widget) {
            ZStack {
                LinearGradient(
                    colors: scheme == .dark
                        ? [Color(red: 14 / 255, green: 16 / 255, blue: 24 / 255), Color(red: 20 / 255, green: 24 / 255, blue: 36 / 255)]
                        : [Color(red: 245 / 255, green: 247 / 255, blue: 252 / 255), Color(red: 235 / 255, green: 239 / 255, blue: 248 / 255)],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .strokeBorder(
                        scheme == .dark ? Color.white.opacity(0.14) : Color.black.opacity(0.08),
                        lineWidth: 0.75
                    )
                    .padding(1)
            }
        }
    }

    private func smallView(machine: ReflexWidgetMachinePayload) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                statusDot(for: machine)
                Text(machine.live ? "Live" : (machine.online ? "Ready" : "Offline"))
                    .font(.system(size: 11, weight: .semibold, design: .rounded))
                    .foregroundStyle(statusColor(for: machine))
                Spacer()
                if machine.locked {
                    Image(systemName: "lock.fill")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(WidgetTone.blocked)
                }
            }

            Spacer(minLength: 2)

            Image(systemName: "desktopcomputer")
                .font(.system(size: 20, weight: .medium))
                .foregroundStyle(.primary.opacity(0.9))

            Text(machine.name)
                .font(.system(size: 15, weight: .semibold))
                .lineLimit(1)
                .foregroundStyle(.primary)

            HStack(spacing: 8) {
                agentPill(count: machine.workingAgents, color: WidgetTone.working, label: "run")
                if machine.blockedAgents > 0 {
                    agentPill(count: machine.blockedAgents, color: WidgetTone.blocked, label: "ask")
                }
                Spacer()
                Image(systemName: "arrow.up.right")
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(.secondary)
            }
        }
        .padding(2)
        .widgetURL(machine.desktopDeepLinkURL)
    }

    private func mediumView(machines: [ReflexWidgetMachinePayload]) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack {
                Text("Reflex Desktops")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(.secondary)
                Spacer()
                if entry.snapshot.updatedAt != .distantPast {
                    Text(entry.snapshot.updatedAt, style: .time)
                        .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                        .foregroundStyle(.secondary)
                }
            }

            VStack(spacing: 6) {
                ForEach(machines) { machine in
                    Link(destination: machine.desktopDeepLinkURL) {
                        HStack(spacing: 10) {
                            statusDot(for: machine)
                            VStack(alignment: .leading, spacing: 1) {
                                HStack(spacing: 5) {
                                    Text(machine.name)
                                        .font(.system(size: 13.5, weight: .semibold))
                                        .lineLimit(1)
                                        .foregroundStyle(.primary)
                                    if machine.locked {
                                        Image(systemName: "lock.fill")
                                            .font(.system(size: 9.5, weight: .semibold))
                                            .foregroundStyle(WidgetTone.blocked)
                                    }
                                }
                                Text(machineSubtitle(machine))
                                    .font(.system(size: 10.5, weight: .medium))
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            Spacer()
                            HStack(spacing: 6) {
                                if machine.workingAgents > 0 {
                                    agentPill(count: machine.workingAgents, color: WidgetTone.working, label: "run")
                                }
                                if machine.blockedAgents > 0 {
                                    agentPill(count: machine.blockedAgents, color: WidgetTone.blocked, label: "ask")
                                }
                                Image(systemName: "chevron.right")
                                    .font(.system(size: 10, weight: .semibold))
                                    .foregroundStyle(.secondary.opacity(0.75))
                            }
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(
                            (scheme == .dark ? Color.white.opacity(0.07) : Color.black.opacity(0.045)),
                            in: RoundedRectangle(cornerRadius: 11, style: .continuous)
                        )
                    }
                }
            }
            Spacer(minLength: 0)
        }
        .padding(2)
    }

    private var emptyStateView: some View {
        let groupAvailable = ReflexWidgetSnapshotPayload.isAppGroupAvailable
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Image(systemName: groupAvailable ? "desktopcomputer" : "exclamationmark.triangle.fill")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(groupAvailable ? WidgetTone.working : WidgetTone.blocked)
                Spacer()
            }
            Spacer(minLength: 2)
            Text(groupAvailable ? "No Paired Macs" : "Widget Sync Unavailable")
                .font(.system(size: 14, weight: .semibold))
            Text(groupAvailable
                 ? "Open Reflex to pair your Mac for quick stream launch."
                 : "App Group \(ReflexWidgetConstants.appGroupSuite) is not provisioned in this build.")
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
                .lineLimit(2)
        }
        .padding(2)
        .widgetURL(ReflexWidgetConstants.emptyStateURL)
    }

    private var placeholderView: some View {
        VStack(alignment: .leading, spacing: 8) {
            RoundedRectangle(cornerRadius: 4).fill(.secondary.opacity(0.25)).frame(width: 64, height: 10)
            Spacer()
            RoundedRectangle(cornerRadius: 5).fill(.secondary.opacity(0.30)).frame(width: 110, height: 14)
            RoundedRectangle(cornerRadius: 4).fill(.secondary.opacity(0.20)).frame(width: 84, height: 10)
        }
        .redacted(reason: .placeholder)
        .padding(2)
    }

    private func statusColor(for machine: ReflexWidgetMachinePayload) -> Color {
        if machine.live { return WidgetTone.done }
        if machine.online { return WidgetTone.working }
        return WidgetTone.offline
    }

    private func statusDot(for machine: ReflexWidgetMachinePayload) -> some View {
        Circle()
            .fill(statusColor(for: machine))
            .frame(width: 8, height: 8)
    }

    private func agentPill(count: Int, color: Color, label: String) -> some View {
        HStack(spacing: 3) {
            Circle().fill(color).frame(width: 5.5, height: 5.5)
            Text("\(count) \(label)")
                .font(.system(size: 10, weight: .semibold, design: .rounded))
                .foregroundStyle(color)
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(color.opacity(0.14), in: Capsule())
    }

    private func machineSubtitle(_ machine: ReflexWidgetMachinePayload) -> String {
        if machine.locked { return "Locked · Tap to open" }
        if machine.live { return "Stream live · Tap to join" }
        if machine.online { return "Online · Quick connect" }
        return "Offline"
    }
}

public struct ReflexWidget: Widget {
    public let kind: String = ReflexWidgetConstants.widgetKind

    public init() {}

    public var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: ReflexWidgetProvider()) { entry in
            ReflexWidgetEntryView(entry: entry)
        }
        .configurationDisplayName("Reflex Desktops")
        .description("Quick-connect to your live Macs and check active agent status.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

@main
public struct ReflexWidgetBundle: WidgetBundle {
    public init() {}

    public var body: some Widget {
        ReflexWidget()
    }
}
#endif
