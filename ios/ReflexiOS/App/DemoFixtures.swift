import Foundation
import ReflexShared

// Rich offline Demo Mode fixtures (--demo) so Simulator screenshots & screen recordings
// showcase live agents, Peek Question Cards, Reels markdown/media, native SwiftTerm output,
// profiles usage, and interactive remote Mac desktop streaming without a live daemon.

public struct ProfileUsageWindow: Identifiable, Hashable, Sendable {
    public var id: String { label }
    public var label: String
    public var percent: Int
    public var resetsAtMs: Int?

    public init(label: String, percent: Int, resetsAtMs: Int? = nil) {
        self.label = label
        self.percent = max(0, min(100, percent))
        self.resetsAtMs = resetsAtMs
    }
}

public struct DemoProfileCard: Identifiable, Hashable, Sendable {
    public var id: String
    public var spec: String
    public var harness: String
    public var plan: String
    public var windowLabel: String
    public var percentUsed: Int
    public var resetsIn: String
    public var syncedMachines: [String]
    public var behindMachines: [String]
    public var refreshOwner: String?
    public var tokenExpiresMs: Int?
    public var statusWarning: Bool
    public var usageUpdatedAtMs: Int?
    public var usageStale: Bool
    public var windows: [ProfileUsageWindow]
    public var isDefault: Bool

    public init(
        id: String,
        spec: String,
        harness: String,
        plan: String,
        windowLabel: String,
        percentUsed: Int,
        resetsIn: String,
        syncedMachines: [String],
        behindMachines: [String] = [],
        refreshOwner: String? = nil,
        tokenExpiresMs: Int? = nil,
        statusWarning: Bool = false,
        usageUpdatedAtMs: Int? = nil,
        usageStale: Bool = false,
        windows: [ProfileUsageWindow]? = nil,
        isDefault: Bool
    ) {
        self.id = id
        self.spec = spec
        self.harness = harness
        self.plan = plan
        self.windowLabel = windowLabel
        self.percentUsed = max(0, min(100, percentUsed))
        self.resetsIn = resetsIn
        self.syncedMachines = syncedMachines
        self.behindMachines = behindMachines
        self.refreshOwner = refreshOwner
        self.tokenExpiresMs = tokenExpiresMs
        self.statusWarning = statusWarning
        self.usageUpdatedAtMs = usageUpdatedAtMs
        self.usageStale = usageStale
        self.windows = windows ?? [ProfileUsageWindow(label: windowLabel, percent: percentUsed, resetsAtMs: nil)]
        self.isDefault = isDefault
    }
}

public enum DemoFixtures {
    public static let nowMs = Int(Date().timeIntervalSince1970 * 1000)

    public static let agents: [AgentInfo] = [
        AgentInfo(
            pane: "core:pane-agy-reflex",
            name: "agy-reflex",
            kind: "agy",
            status: "working",
            cwd: "/Users/tom/VCS/reflex",
            title: "agy[tom] · reflex",
            seq: 51,
            session: "sess-agy-reflex-01",
            parent: nil,
            profile: "tom",
            blockKind: nil
        ),
        AgentInfo(
            pane: "core:pane-mac-build",
            name: "codex-sim",
            kind: "codex",
            status: "blocked",
            cwd: "/Users/tom/VCS/reflex",
            title: "Run Xcode 27 Simulator matrix & record reels",
            seq: 46,
            session: "sess-codex-build-02",
            parent: nil,
            profile: "tom",
            blockKind: "permission"
        ),
        AgentInfo(
            pane: "workbench/pane-agy-gdp",
            name: "agy-gdp",
            kind: "agy",
            status: "working",
            cwd: "/Users/tom/VCS/gdp-wired",
            title: "Verify RustHornBelt prophecy proofs",
            seq: 38,
            session: "sess-agy-gdp-03",
            parent: nil,
            profile: "tom",
            blockKind: nil
        ),
        AgentInfo(
            pane: "core:pane-ios-duo",
            name: "claude-ios",
            kind: "claude",
            status: "working",
            cwd: "/Users/tom/VCS/reflex",
            title: "Build iOS 26 Meniscus KeyDeck & Duo Clamshell",
            seq: 42,
            session: "sess-ios-duo-01",
            parent: nil,
            profile: "tom",
            blockKind: nil
        ),
        AgentInfo(
            pane: "core:pane-ios-keydeck",
            name: "claude-keydeck",
            kind: "claude",
            status: "working",
            cwd: "/Users/tom/VCS/reflex",
            title: "KeyDeck top strip & spacebar audit",
            seq: 34,
            session: "sess-ios-keydeck-05",
            parent: "core:pane-ios-duo",
            profile: "mono",
            blockKind: nil
        ),
        AgentInfo(
            pane: "core:pane-ios-feed",
            name: "claude-feed",
            kind: "claude",
            status: "done",
            cwd: "/Users/tom/VCS/reflex",
            title: "Feed Reels harness badge integration",
            seq: 28,
            session: "sess-ios-feed-06",
            parent: "core:pane-ios-duo",
            profile: "mono",
            blockKind: nil
        ),
        AgentInfo(
            pane: "core:pane-rust-core",
            name: "pi-uniffi",
            kind: "pi",
            status: "done",
            cwd: "/Users/tom/VCS/reflex/core/reflex-client",
            title: "Export UniFFI ReflexClientFFI Swift & Kotlin bindings",
            seq: 15,
            session: "sess-pi-ffi-04",
            parent: nil,
            profile: nil,
            blockKind: nil
        ),
    ]

    public static let folders: [FolderInfo] = [
        FolderInfo(path: "/Users/tom/VCS/reflex", short: "~/VCS/reflex", name: "reflex", desc: "Meniscus macOS + iOS Duo + Rust daemon", branch: "main", ageHours: 1),
        FolderInfo(path: "/Users/tom/VCS/gdp-wired", short: "~/VCS/gdp-wired", name: "gdp-wired", desc: "Kernel-checked stateful policy prover", branch: "main", ageHours: 3),
        FolderInfo(path: "/Users/tom/VCS/linkme", short: "~/VCS/linkme", name: "linkme", desc: "Chat-first workspace & discovery", branch: "main", ageHours: 5),
        FolderInfo(path: "workbench:/Users/tom/VCS/gdp-wired", short: "~/VCS/gdp-wired", name: "gdp-wired", desc: "Remote workbench checkout", branch: "main", ageHours: 2),
    ]

    public static let inbox: [ItemInfo] = [
        ItemInfo(
            id: 901,
            kind: "ask",
            pane: "core:pane-mac-build",
            agent: "codex[tom] · reflex",
            title: "Allow remote Xcode Simulator test run?",
            body: "codex[tom] on mini wants to execute:\nxcodebuild test -project ios/ReflexiOS.xcodeproj -scheme ReflexiOS -destination 'platform=iOS Simulator,name=iPhone 18 Pro'",
            options: [
                OptionInfo(key: "1", label: "Allow once", action: ActionInfo(type: "press", pane: "core:pane-mac-build", key: "1")),
                OptionInfo(key: "2", label: "Allow for session", action: ActionInfo(type: "press", pane: "core:pane-mac-build", key: "2")),
                OptionInfo(key: "3", label: "Reject & steer", action: ActionInfo(type: "press", pane: "core:pane-mac-build", key: "3")),
            ],
            at: nowMs - 18_000
        ),
    ]

    public static let stopped: [StoppedInfo] = [
        StoppedInfo(
            pane: "core:pane-old-shader",
            name: "claude-metal",
            kind: "claude",
            cwd: "/Users/tom/VCS/reflex/app",
            title: "Glass refraction shader prototype",
            session: "sess-shader-99",
            why: "host_shutdown",
            at: String(nowMs - 42 * 60 * 1000),
            profile: "tom"
        ),
    ]

    public static let desktops: [DesktopInfo] = [
        DesktopInfo(
            cua: nil,
            id: "this-mac",
            name: "Mac Studio",
            local: true,
            online: true,
            host: "mac-studio.tail7c2a.ts.net",
            os: "macos",
            model: "Mac Studio · M4 Ultra",
            phase: "live",
            viewers: 1,
            readOnly: false,
            relayAvailable: true,
            voxlInstalled: true,
            voxlVersion: "0.14.2",
            errorCode: nil,
            error: nil,
            accessibilityWarning: false,
            micDevice: "Reflex Microphone",
            micMissingLoopback: false,
            url: "https://mac-studio.tail7c2a.ts.net/desktop/this-mac/",
            directUrl: "https://mac-studio.tail7c2a.ts.net/desktop/this-mac/"
        ),
        DesktopInfo(
            cua: ComputerUse(id: "cua-1", controller: "claude[tom]", existingProfile: true, observe: false, state: "active", tool: "Simulator Capture", busy: true),
            id: "mbp-16",
            name: "MacBook Pro 16\"",
            local: false,
            online: true,
            host: "mbp-tom.tail7c2a.ts.net",
            os: "macos",
            model: "MacBook Pro · M4 Max",
            phase: "ready",
            viewers: 0,
            readOnly: false,
            relayAvailable: true,
            voxlInstalled: true,
            voxlVersion: "0.14.2",
            errorCode: nil,
            error: nil,
            accessibilityWarning: false,
            micDevice: "Reflex Microphone",
            micMissingLoopback: false,
            url: nil,
            directUrl: nil
        ),
        DesktopInfo(
            cua: nil,
            id: "reflex-mac-build",
            name: "reflex-mac-build",
            local: false,
            online: true,
            host: "reflex-mac-build.instabox",
            os: "macos",
            model: "Instabox macOS 26 · Xcode 26",
            phase: "ready",
            viewers: 0,
            readOnly: false,
            relayAvailable: true,
            voxlInstalled: true,
            voxlVersion: "0.14.2",
            errorCode: nil,
            error: nil,
            accessibilityWarning: false,
            micDevice: nil,
            micMissingLoopback: nil,
            url: nil,
            directUrl: nil
        ),
    ]

    public static let feedSnapshot: FeedSnapshotResponse = {
        let posts: [FeedPostInfo] = [
            FeedPostInfo(
                id: "reel-keydeck-01",
                seq: 105,
                at: nowMs - 90_000,
                updatedAt: nowMs - 30_000,
                source: "agent",
                kind: "update",
                status: "open",
                authorPane: "core:pane-ios-duo",
                authorName: "claude[tom]",
                authorKind: "claude",
                authorProfile: "tom",
                authorSession: "sess-ios-duo-01",
                cwd: "/Users/tom/VCS/reflex",
                project: "reflex",
                machine: "Mac Studio",
                title: "Meniscus × Nimvo KeyDeck & iPhone Duo 5-Posture Engine Ready",
                body: """
                Implemented the full native SwiftUI KeyDeck, 3-capsule Liquid Glass bottom hotbar, and 5-posture Duo geometry engine.

                | Surface | Portrait | 90° Clamshell | Unfolded 7.6" |
                | --- | --- | --- | --- |
                | KeyDeck | 5-row compact + flicks | 6-row LED backlit | Overlay / split |
                | Crease | — | 14pt dead zone | Full-bleed |
                | Hotbar | Compact pill | App switcher strip | 3 Liquid Capsules |

                ```swift
                // 350ms Long-Press Drag Lock -> infinite clutch swipe
                remote.engageDragLock()
                ```
                """,
                media: [
                    FeedMediaInfo(path: "demo://keydeck-clamshell", displayPath: "clamshell-demo.mp4", kind: "video", machine: "Mac Studio", mime: "video/mp4"),
                    FeedMediaInfo(path: "demo://duo-unfolded-shot", displayPath: "duo-unfolded-hud.png", kind: "image", machine: "Mac Studio", mime: "image/png"),
                    FeedMediaInfo(path: "demo://meniscus-tokens-shot", displayPath: "meniscus-tokens.png", kind: "image", machine: "Mac Studio", mime: "image/png"),
                    FeedMediaInfo(path: "ios/ReflexiOS/KeyDeck/KeyDeckView.swift", displayPath: "KeyDeckView.swift", kind: "file", machine: "Mac Studio", mime: "text/x-swift"),
                ],
                options: [
                    FeedOptionInfo(key: "1", label: "Approve & Build", detail: "Push to reflex-mac-build and capture Simulator video"),
                    FeedOptionInfo(key: "2", label: "Tweak Keycap Glow", detail: "Adjust electric-blue LED bloom radius"),
                ],
                mentions: ["@tom"],
                tags: ["ios-duo", "keydeck", "meniscus"],
                threadId: nil,
                supersedes: nil,
                supersededBy: nil,
                replies: [
                    FeedReplyInfo(
                        id: "rep-1",
                        at: nowMs - 45_000,
                        author: "agent",
                        authorLabel: "agy[mono]",
                        body: "Verified `UIHingeInteraction` runtime bridge compiles cleanly on Xcode 27 SDK and activates automatically on iPhone Duo.",
                        choiceKey: nil,
                        images: nil,
                        mediaPath: "demo://keydeck-clamshell",
                        mediaDisplayPath: "clamshell-demo.mp4",
                        mediaIndex: 1,
                        mediaCount: 3,
                        mediaTimeMs: 4200,
                        via: "daemon"
                    ),
                    FeedReplyInfo(
                        id: "rep-2",
                        at: nowMs - 22_000,
                        author: "core:pane-ios-duo",
                        authorLabel: "claude[tom]",
                        body: "Matched the 3-capsule Liquid Glass spacing (`8pt`) and verified `14pt` hinge crease dead-zone in Unfolded 7.6\" mode.",
                        choiceKey: nil,
                        images: nil,
                        mediaPath: "demo://duo-unfolded-shot",
                        mediaDisplayPath: "duo-unfolded-hud.png",
                        mediaIndex: 2,
                        mediaCount: 3,
                        mediaTimeMs: nil,
                        via: "daemon"
                    ),
                ],
                userScore: 98,
                userUrgency: "urgent",
                userReason: "Ready for remote build verification",
                read: false,
                priority: true,
                needsAnswer: true
            ),
            FeedPostInfo(
                id: "reel-build-02",
                seq: 104,
                at: nowMs - 240_000,
                updatedAt: nowMs - 180_000,
                source: "agent",
                kind: "question",
                status: "open",
                authorPane: "core:pane-mac-build",
                authorName: "codex[work]",
                authorKind: "codex",
                authorProfile: "work",
                authorSession: "sess-codex-build-02",
                cwd: "/Users/ci/reflex",
                project: "reflex",
                machine: "reflex-mac-build",
                title: "Choose default Virtual Display preset for 90° Clamshell",
                body: """
                When folding iPhone Duo into 90° Clamshell mode with `Match device shape` enabled, which HiDPI preset should be default?

                - **Large text (`1120 × 700` @2×)** — crisp Xcode & Ghostty legibility on the top half
                - **Balanced (`1280 × 800` @2×)** — fits side-by-side editor + Simulator
                - **More space (`1440 × 900` @2×)** — maximum screen real estate
                """,
                media: [],
                options: [
                    FeedOptionInfo(key: "1", label: "Large text (1120×700)", detail: "Best readability on top half"),
                    FeedOptionInfo(key: "2", label: "Balanced (1280×800)", detail: "Matches unfolded 7.6\" default"),
                    FeedOptionInfo(key: "3", label: "More space (1440×900)", detail: "Dense desktop layout"),
                ],
                mentions: [],
                tags: ["virtual-display", "duo"],
                threadId: nil,
                supersedes: nil,
                supersededBy: nil,
                replies: [],
                userScore: 91,
                userUrgency: "normal",
                userReason: "Awaiting design preference",
                read: false,
                priority: true,
                needsAnswer: true
            ),
            FeedPostInfo(
                id: "reel-voxl-03",
                seq: 103,
                at: nowMs - 410_000,
                updatedAt: nowMs - 360_000,
                source: "agent",
                kind: "review",
                status: "open",
                authorPane: "core:pane-voxl-hdr",
                authorName: "agy[mono]",
                authorKind: "agy",
                authorProfile: "mono",
                authorSession: "sess-agy-voxl-03",
                cwd: "/Users/tom/VCS/reflex/streaming",
                project: "reflex/streaming",
                machine: "Mac Studio",
                title: "Voxl P3 HDR 60fps Pipeline & 250ms Fold Debounce Curve",
                body: """
                Captured an end-to-end 60fps HDR stream over Tailscale while folding between Cover, 90° Clamshell, and Unfolded 7.6".

                - Frame p95 latency stayed at **11.4 ms** across 120 hinge transitions
                - Zero duplicate virtual display renegotiations thanks to the `250ms` settle timer
                """,
                media: [
                    FeedMediaInfo(path: "demo://voxl-hdr-stream", displayPath: "voxl-hdr-60fps.mp4", kind: "video", machine: "Mac Studio", mime: "video/mp4"),
                    FeedMediaInfo(path: "demo://hinge-telemetry", displayPath: "hinge-250ms-curve.png", kind: "image", machine: "Mac Studio", mime: "image/png"),
                ],
                options: [],
                mentions: [],
                tags: ["voxl", "hdr", "streaming"],
                threadId: nil,
                supersedes: nil,
                supersededBy: nil,
                replies: [
                    FeedReplyInfo(
                        id: "rep-3",
                        at: nowMs - 320_000,
                        author: "user",
                        authorLabel: "You",
                        body: "That hinge transition curve looks buttery smooth — ship the 250ms debounce as default.",
                        choiceKey: nil,
                        images: nil,
                        mediaPath: "demo://voxl-hdr-stream",
                        mediaDisplayPath: "voxl-hdr-60fps.mp4",
                        mediaIndex: 1,
                        mediaCount: 2,
                        mediaTimeMs: 7800,
                        via: "ios"
                    ),
                ],
                userScore: 88,
                userUrgency: "normal",
                userReason: "Visual review ready",
                read: false,
                priority: false,
                needsAnswer: false
            ),
            FeedPostInfo(
                id: "reel-ffi-03",
                seq: 102,
                at: nowMs - 600_000,
                updatedAt: nowMs - 540_000,
                source: "agent",
                kind: "discovery",
                status: "resolved",
                authorPane: "core:pane-rust-core",
                authorName: "pi",
                authorKind: "pi",
                authorProfile: nil,
                authorSession: "sess-pi-ffi-04",
                cwd: "/Users/tom/VCS/reflex/core/reflex-client",
                project: "reflex-client",
                machine: "Mac Studio",
                title: "ReflexShared SwiftPM extraction & UniFFI voice brief",
                body: """
                Extracted cross-platform `ReflexShared` library supporting `.macOS(.v26)` and `.iOS(.v26)`:
                1. `Contracts.generated.swift` & `HarnessCapabilities.generated.swift` regenerated with `public init` + `Sendable`
                2. `Design.swift` unified Meniscus + Nimvo mobile palette tokens
                3. `FeedMarkdownView`, `ReelPager`, `ReelNavigation`, `CommentTime`, and `ReflexAPIClient` shared seamlessly
                """,
                media: [
                    FeedMediaInfo(path: "demo://agent-voice-brief", displayPath: "uniffi-release-note.m4a", kind: "audio", machine: "Mac Studio", mime: "audio/mp4")
                ],
                options: [],
                mentions: [],
                tags: ["swiftpm", "shared"],
                threadId: nil,
                supersedes: nil,
                supersededBy: nil,
                replies: [],
                userScore: 84,
                userUrgency: "low",
                userReason: "Milestone complete",
                read: true,
                priority: false,
                needsAnswer: false
            ),
        ]
        return FeedSnapshotResponse(
            ok: true,
            rev: 15,
            open: 3,
            urgent: 1,
            projects: ["reflex", "reflex/streaming", "reflex-client"],
            prefs: nil,
            posts: posts,
            overflow: nil
        )
    }()

    public static let state = StateInfo(
        now: nowMs,
        undo: 2400,
        herdr: true,
        folders: 18,
        agents: agents,
        inbox: inbox,
        pending: [],
        receipts: [
            ReceiptInfo(id: 501, label: "claude[tom] · reflex", ok: true, detail: "KeyDeck specs aligned", at: nowMs - 45_000),
        ],
        feed: FeedSummaryInfo(rev: 14, open: 2, urgent: 1),
        version: 1
    )

    public static let profiles: [DemoProfileCard] = [
        DemoProfileCard(
            id: "claude[tom]",
            spec: "claude[tom]",
            harness: "claude",
            plan: "Max 20×",
            windowLabel: "5h",
            percentUsed: 34,
            resetsIn: "resets in 2h 41m",
            syncedMachines: ["mini", "Mac Studio"],
            behindMachines: ["workbench"],
            refreshOwner: "mini",
            tokenExpiresMs: nowMs + 14 * 3600 * 1000,
            statusWarning: false,
            usageUpdatedAtMs: nowMs - 45_000,
            usageStale: false,
            windows: [
                ProfileUsageWindow(label: "All models · 5h", percent: 34, resetsAtMs: nowMs + 161 * 60 * 1000),
                ProfileUsageWindow(label: "All models · Week", percent: 18, resetsAtMs: nowMs + 4 * 86400 * 1000),
                ProfileUsageWindow(label: "Opus · Week", percent: 42, resetsAtMs: nowMs + 4 * 86400 * 1000),
            ],
            isDefault: true
        ),
        DemoProfileCard(
            id: "codex[work]",
            spec: "codex[work]",
            harness: "codex",
            plan: "Pro Team",
            windowLabel: "Week",
            percentUsed: 22,
            resetsIn: "resets in 4d",
            syncedMachines: ["mini", "Mac Studio"],
            behindMachines: [],
            refreshOwner: "Mac Studio",
            tokenExpiresMs: nowMs + 6 * 86400 * 1000,
            statusWarning: false,
            usageUpdatedAtMs: nowMs - 120_000,
            usageStale: false,
            windows: [
                ProfileUsageWindow(label: "All models · 5h", percent: 12, resetsAtMs: nowMs + 210 * 60 * 1000),
                ProfileUsageWindow(label: "All models · Week", percent: 22, resetsAtMs: nowMs + 4 * 86400 * 1000),
            ],
            isDefault: true
        ),
        DemoProfileCard(
            id: "agy[mono]",
            spec: "agy[mono]",
            harness: "agy",
            plan: "Team Premium",
            windowLabel: "5h",
            percentUsed: 18,
            resetsIn: "resets in 3h 15m",
            syncedMachines: ["mini"],
            behindMachines: [],
            refreshOwner: "mini",
            tokenExpiresMs: nowMs + 5 * 3600 * 1000,
            statusWarning: false,
            usageUpdatedAtMs: nowMs - 600_000,
            usageStale: true,
            windows: [
                ProfileUsageWindow(label: "All models · 5h", percent: 18, resetsAtMs: nowMs + 195 * 60 * 1000),
            ],
            isDefault: true
        ),
        DemoProfileCard(
            id: "pi",
            spec: "pi",
            harness: "pi",
            plan: "Bare Local",
            windowLabel: "5h",
            percentUsed: 11,
            resetsIn: "pay-as-you-go",
            syncedMachines: ["mini"],
            behindMachines: [],
            refreshOwner: nil,
            tokenExpiresMs: nil,
            statusWarning: false,
            usageUpdatedAtMs: nowMs - 90_000,
            usageStale: false,
            windows: [
                ProfileUsageWindow(label: "All models · 5h", percent: 11, resetsAtMs: nil),
            ],
            isDefault: false
        ),
    ]

    public static let demoTerminalTranscript: String = """
    \u{1B}[38;2;125;207;255mreflex@mini\u{1B}[0m \u{1B}[38;2;158;206;106m~/VCS/reflex\u{1B}[0m \u{1B}[38;2;187;154;247m(main)\u{1B}[0m $ claude --profile tom\r\n
    \u{1B}[38;2;122;162;247m╭─────────────────────────────────────────────╮\u{1B}[0m\r\n
    \u{1B}[38;2;122;162;247m│\u{1B}[0m \u{1B}[38;2;224;175;104m✻\u{1B}[0m \u{1B}[1mClaude Code\u{1B}[0m · GeistMono + JuliaMono + Nerd \u{1B}[38;2;122;162;247m│\u{1B}[0m\r\n
    \u{1B}[38;2;122;162;247m╰─────────────────────────────────────────────╯\u{1B}[0m\r\n
    \u{1B}[38;2;122;162;247m⏺\u{1B}[0m Read(\u{1B}[38;2;192;202;245mios/ReflexiOS/Screens/NativeTerminalScreen.swift\u{1B}[0m)\r\n
    \u{1B}[90m  ⎿  Rust TerminalSessionHandle + OptimisticEchoEngine wired\u{1B}[0m\r\n
    \u{1B}[38;2;158;206;106m✓\u{1B}[0m Bundled GeistMono → JuliaMono → Nerd cascade\r\n
    \u{1B}[38;2;187;154;247m⏵⏵\u{1B}[0m bypass permissions on · https://reflex.build/docs\r\n
    \u{1B}[90m  ↳ Zero tofu glyphs · live cell-grid echo active\u{1B}[0m\r\n
    \r\n
    \u{1B}[38;2;122;162;247m❯\u{1B}[0m 
    """
}
