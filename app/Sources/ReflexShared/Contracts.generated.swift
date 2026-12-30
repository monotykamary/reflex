// Generated from daemon/native/src/wire.rs by scripts/contracts.sh. Do not edit.

public struct AgentInfo: Codable, Hashable, Sendable {
    public var pane: String
    public var name: String
    public var kind: String
    public var status: String
    public var cwd: String
    public var title: String
    public var seq: Int
    public var session: String
    public var parent: String?
    public var profile: String?
    public var blockKind: String?
    public var createdAtMs: Int?
    public var deferAt: Int?
    public var deferPaused: Bool?

    public init(
        pane: String,
        name: String,
        kind: String,
        status: String,
        cwd: String,
        title: String,
        seq: Int,
        session: String,
        parent: String? = nil,
        profile: String? = nil,
        blockKind: String? = nil,
        createdAtMs: Int? = nil,
        deferAt: Int? = nil,
        deferPaused: Bool? = nil
    ) {
        self.pane = pane
        self.name = name
        self.kind = kind
        self.status = status
        self.cwd = cwd
        self.title = title
        self.seq = seq
        self.session = session
        self.parent = parent
        self.profile = profile
        self.blockKind = blockKind
        self.createdAtMs = createdAtMs
        self.deferAt = deferAt
        self.deferPaused = deferPaused
    }
}

public struct StoppedInfo: Codable, Hashable, Sendable {
    public var pane: String
    public var name: String
    public var kind: String
    public var cwd: String
    public var title: String
    public var session: String
    public var why: String
    public var at: String
    public var profile: String?

    public init(
        pane: String,
        name: String,
        kind: String,
        cwd: String,
        title: String,
        session: String,
        why: String,
        at: String,
        profile: String? = nil
    ) {
        self.pane = pane
        self.name = name
        self.kind = kind
        self.cwd = cwd
        self.title = title
        self.session = session
        self.why = why
        self.at = at
        self.profile = profile
    }
}

public struct StoppedResponse: Codable, Hashable, Sendable {
    public var ok: Bool
    public var stopped: [StoppedInfo]

    public init(
        ok: Bool,
        stopped: [StoppedInfo]
    ) {
        self.ok = ok
        self.stopped = stopped
    }
}

public struct ActionInfo: Codable, Hashable, Sendable {
    public var type: String
    public var pane: String?
    public var cwd: String?
    public var kind: String?
    public var text: String?
    public var key: String?
    public var session: String?
    public var mode: String?

    public init(
        type: String,
        pane: String? = nil,
        cwd: String? = nil,
        kind: String? = nil,
        text: String? = nil,
        key: String? = nil,
        session: String? = nil,
        mode: String? = nil
    ) {
        self.type = type
        self.pane = pane
        self.cwd = cwd
        self.kind = kind
        self.text = text
        self.key = key
        self.session = session
        self.mode = mode
    }
}

public struct OptionInfo: Codable, Hashable, Sendable {
    public var key: String
    public var label: String
    public var action: ActionInfo

    public init(
        key: String,
        label: String,
        action: ActionInfo
    ) {
        self.key = key
        self.label = label
        self.action = action
    }
}

public struct ItemInfo: Codable, Hashable, Sendable {
    public var id: Int
    public var kind: String
    public var pane: String
    public var agent: String
    public var title: String
    public var body: String
    public var options: [OptionInfo]
    public var at: Int
    public var approvalNonce: String?
    public var approveKey: String?
    public var denyKey: String?
    public var expiresAtMs: Int?

    public init(
        id: Int,
        kind: String,
        pane: String,
        agent: String,
        title: String,
        body: String,
        options: [OptionInfo],
        at: Int,
        approvalNonce: String? = nil,
        approveKey: String? = nil,
        denyKey: String? = nil,
        expiresAtMs: Int? = nil
    ) {
        self.id = id
        self.kind = kind
        self.pane = pane
        self.agent = agent
        self.title = title
        self.body = body
        self.options = options
        self.at = at
        self.approvalNonce = approvalNonce
        self.approveKey = approveKey
        self.denyKey = denyKey
        self.expiresAtMs = expiresAtMs
    }
}

public struct PendingInfo: Codable, Hashable, Sendable {
    public var id: Int
    public var label: String
    public var action: ActionInfo
    public var due: Int
    public var left: Int
    public var item: Int

    public init(
        id: Int,
        label: String,
        action: ActionInfo,
        due: Int,
        left: Int,
        item: Int
    ) {
        self.id = id
        self.label = label
        self.action = action
        self.due = due
        self.left = left
        self.item = item
    }
}

public struct ReceiptInfo: Codable, Hashable, Sendable {
    public var id: Int
    public var label: String
    public var ok: Bool
    public var detail: String
    public var at: Int

    public init(
        id: Int,
        label: String,
        ok: Bool,
        detail: String,
        at: Int
    ) {
        self.id = id
        self.label = label
        self.ok = ok
        self.detail = detail
        self.at = at
    }
}

public struct FeedSummaryInfo: Codable, Hashable, Sendable {
    public var rev: Int
    public var open: Int
    public var urgent: Int

    public init(
        rev: Int,
        open: Int,
        urgent: Int
    ) {
        self.rev = rev
        self.open = open
        self.urgent = urgent
    }
}

public struct FeedMediaInfo: Codable, Hashable, Sendable {
    public var path: String
    public var displayPath: String
    public var kind: String
    public var machine: String
    public var mime: String

    public init(
        path: String,
        displayPath: String,
        kind: String,
        machine: String,
        mime: String
    ) {
        self.path = path
        self.displayPath = displayPath
        self.kind = kind
        self.machine = machine
        self.mime = mime
    }
}

public struct FeedOptionInfo: Codable, Hashable, Sendable {
    public var key: String
    public var label: String
    public var detail: String?

    public init(
        key: String,
        label: String,
        detail: String? = nil
    ) {
        self.key = key
        self.label = label
        self.detail = detail
    }
}

public struct FeedReplyInfo: Codable, Hashable, Sendable {
    public var id: String
    public var at: Int
    public var author: String
    public var authorLabel: String
    public var body: String
    public var choiceKey: String?
    public var images: [String]?
    public var mediaPath: String?
    public var mediaDisplayPath: String?
    public var mediaIndex: Int?
    public var mediaCount: Int?
    public var mediaTimeMs: Int?
    public var via: String

    public init(
        id: String,
        at: Int,
        author: String,
        authorLabel: String,
        body: String,
        choiceKey: String? = nil,
        images: [String]? = nil,
        mediaPath: String? = nil,
        mediaDisplayPath: String? = nil,
        mediaIndex: Int? = nil,
        mediaCount: Int? = nil,
        mediaTimeMs: Int? = nil,
        via: String
    ) {
        self.id = id
        self.at = at
        self.author = author
        self.authorLabel = authorLabel
        self.body = body
        self.choiceKey = choiceKey
        self.images = images
        self.mediaPath = mediaPath
        self.mediaDisplayPath = mediaDisplayPath
        self.mediaIndex = mediaIndex
        self.mediaCount = mediaCount
        self.mediaTimeMs = mediaTimeMs
        self.via = via
    }
}

public struct FeedPostInfo: Codable, Hashable, Sendable {
    public var id: String
    public var seq: Int
    public var at: Int
    public var updatedAt: Int
    public var source: String
    public var kind: String
    public var status: String
    public var authorPane: String
    public var authorName: String
    public var authorKind: String
    public var authorProfile: String?
    public var authorSession: String?
    public var cwd: String
    public var project: String
    public var machine: String
    public var title: String
    public var body: String
    public var media: [FeedMediaInfo]
    public var options: [FeedOptionInfo]
    public var mentions: [String]
    public var tags: [String]
    public var threadId: String?
    public var supersedes: String?
    public var supersededBy: String?
    public var replies: [FeedReplyInfo]
    public var userScore: Int
    public var userUrgency: String
    public var userReason: String
    public var read: Bool?
    public var priority: Bool?
    public var needsAnswer: Bool?

    public init(
        id: String,
        seq: Int,
        at: Int,
        updatedAt: Int,
        source: String,
        kind: String,
        status: String,
        authorPane: String,
        authorName: String,
        authorKind: String,
        authorProfile: String? = nil,
        authorSession: String? = nil,
        cwd: String,
        project: String,
        machine: String,
        title: String,
        body: String,
        media: [FeedMediaInfo],
        options: [FeedOptionInfo],
        mentions: [String],
        tags: [String],
        threadId: String? = nil,
        supersedes: String? = nil,
        supersededBy: String? = nil,
        replies: [FeedReplyInfo],
        userScore: Int,
        userUrgency: String,
        userReason: String,
        read: Bool? = nil,
        priority: Bool? = nil,
        needsAnswer: Bool? = nil
    ) {
        self.id = id
        self.seq = seq
        self.at = at
        self.updatedAt = updatedAt
        self.source = source
        self.kind = kind
        self.status = status
        self.authorPane = authorPane
        self.authorName = authorName
        self.authorKind = authorKind
        self.authorProfile = authorProfile
        self.authorSession = authorSession
        self.cwd = cwd
        self.project = project
        self.machine = machine
        self.title = title
        self.body = body
        self.media = media
        self.options = options
        self.mentions = mentions
        self.tags = tags
        self.threadId = threadId
        self.supersedes = supersedes
        self.supersededBy = supersededBy
        self.replies = replies
        self.userScore = userScore
        self.userUrgency = userUrgency
        self.userReason = userReason
        self.read = read
        self.priority = priority
        self.needsAnswer = needsAnswer
    }
}

public struct FeedPrefsInfo: Codable, Hashable, Sendable {
    public var rules: String
    public var likedExamples: [String]
    public var dismissedExamples: [String]

    public init(
        rules: String,
        likedExamples: [String],
        dismissedExamples: [String]
    ) {
        self.rules = rules
        self.likedExamples = likedExamples
        self.dismissedExamples = dismissedExamples
    }
}

public struct FeedOpenResponse: Codable, Hashable, Sendable {
    public var ok: Bool
    public var pane: String?
    public var resumed: Bool?
    public var error: String?

    public init(
        ok: Bool,
        pane: String? = nil,
        resumed: Bool? = nil,
        error: String? = nil
    ) {
        self.ok = ok
        self.pane = pane
        self.resumed = resumed
        self.error = error
    }
}

public struct FeedReplyResponse: Codable, Hashable, Sendable {
    public var post: FeedPostInfo?
    public var ok: Bool
    public var delivered: Bool?
    public var queued: Bool?
    public var resumed: Bool?
    public var pane: String?
    public var error: String?

    public init(
        post: FeedPostInfo? = nil,
        ok: Bool,
        delivered: Bool? = nil,
        queued: Bool? = nil,
        resumed: Bool? = nil,
        pane: String? = nil,
        error: String? = nil
    ) {
        self.post = post
        self.ok = ok
        self.delivered = delivered
        self.queued = queued
        self.resumed = resumed
        self.pane = pane
        self.error = error
    }
}

public struct FeedSnapshotResponse: Codable, Hashable, Sendable {
    public var ok: Bool
    public var rev: Int
    public var open: Int
    public var urgent: Int
    public var projects: [String]
    public var prefs: FeedPrefsInfo?
    public var posts: [FeedPostInfo]
    public var overflow: [String]?

    public init(
        ok: Bool,
        rev: Int,
        open: Int,
        urgent: Int,
        projects: [String],
        prefs: FeedPrefsInfo? = nil,
        posts: [FeedPostInfo],
        overflow: [String]? = nil
    ) {
        self.ok = ok
        self.rev = rev
        self.open = open
        self.urgent = urgent
        self.projects = projects
        self.prefs = prefs
        self.posts = posts
        self.overflow = overflow
    }
}

public struct StateInfo: Codable, Hashable, Sendable {
    public var now: Int
    public var undo: Int
    public var herdr: Bool
    public var folders: Int
    public var agents: [AgentInfo]
    public var inbox: [ItemInfo]
    public var pending: [PendingInfo]
    public var receipts: [ReceiptInfo]
    public var feed: FeedSummaryInfo?
    public var version: Int?

    public init(
        now: Int,
        undo: Int,
        herdr: Bool,
        folders: Int,
        agents: [AgentInfo],
        inbox: [ItemInfo],
        pending: [PendingInfo],
        receipts: [ReceiptInfo],
        feed: FeedSummaryInfo? = nil,
        version: Int? = nil
    ) {
        self.now = now
        self.undo = undo
        self.herdr = herdr
        self.folders = folders
        self.agents = agents
        self.inbox = inbox
        self.pending = pending
        self.receipts = receipts
        self.feed = feed
        self.version = version
    }
}

public struct RouteInfo: Codable, Hashable, Sendable {
    public var decision: String
    public var label: String?
    public var why: String?
    public var title: String?
    public var error: String?
    public var options: [OptionInfo]?
    public var action: ActionInfo?

    public init(
        decision: String,
        label: String? = nil,
        why: String? = nil,
        title: String? = nil,
        error: String? = nil,
        options: [OptionInfo]? = nil,
        action: ActionInfo? = nil
    ) {
        self.decision = decision
        self.label = label
        self.why = why
        self.title = title
        self.error = error
        self.options = options
        self.action = action
    }
}

public struct PostedInfo: Codable, Hashable, Sendable {
    public var ok: Bool?
    public var item: Int?

    public init(
        ok: Bool? = nil,
        item: Int? = nil
    ) {
        self.ok = ok
        self.item = item
    }
}

public struct RankedInfo: Codable, Hashable, Sendable {
    public var bp: Int
    public var label: String
    public var action: ActionInfo

    public init(
        bp: Int,
        label: String,
        action: ActionInfo
    ) {
        self.bp = bp
        self.label = label
        self.action = action
    }
}

public struct CandidatesResponse: Codable, Hashable, Sendable {
    public var ok: Bool
    public var ms: Int?
    public var threshold: Int?
    public var harness: String?
    public var decision: RouteInfo?
    public var ranked: [RankedInfo]?
    public var error: String?

    public init(
        ok: Bool,
        ms: Int? = nil,
        threshold: Int? = nil,
        harness: String? = nil,
        decision: RouteInfo? = nil,
        ranked: [RankedInfo]? = nil,
        error: String? = nil
    ) {
        self.ok = ok
        self.ms = ms
        self.threshold = threshold
        self.harness = harness
        self.decision = decision
        self.ranked = ranked
        self.error = error
    }
}

public struct RouteResponse: Codable, Hashable, Sendable {
    public var ok: Bool
    public var route: RouteInfo?
    public var dispatch: PendingInfo?
    public var posted: PostedInfo?
    public var error: String?

    public init(
        ok: Bool,
        route: RouteInfo? = nil,
        dispatch: PendingInfo? = nil,
        posted: PostedInfo? = nil,
        error: String? = nil
    ) {
        self.ok = ok
        self.route = route
        self.dispatch = dispatch
        self.posted = posted
        self.error = error
    }
}

public struct PaneResponse: Codable, Hashable, Sendable {
    public var ok: Bool
    public var text: String?
    public var error: String?

    public init(
        ok: Bool,
        text: String? = nil,
        error: String? = nil
    ) {
        self.ok = ok
        self.text = text
        self.error = error
    }
}

public struct FolderInfo: Codable, Hashable, Sendable {
    public var path: String
    public var short: String
    public var name: String
    public var desc: String
    public var branch: String
    public var ageHours: Int

    public init(
        path: String,
        short: String,
        name: String,
        desc: String,
        branch: String,
        ageHours: Int
    ) {
        self.path = path
        self.short = short
        self.name = name
        self.desc = desc
        self.branch = branch
        self.ageHours = ageHours
    }
}

public struct FoldersResponse: Codable, Hashable, Sendable {
    public var ok: Bool
    public var folders: [FolderInfo]?

    public init(
        ok: Bool,
        folders: [FolderInfo]? = nil
    ) {
        self.ok = ok
        self.folders = folders
    }
}

public struct GateEventInfo: Codable, Hashable, Sendable {
    public var eventId: String?
    public var at: Int
    public var pane: String
    public var session: String?
    public var cwd: String?
    public var harness: String
    public var profile: String?
    public var source: String
    public var verdict: String
    public var rawVerdict: String
    public var command: String
    public var reason: String
    public var steer: String?
    public var shadow: Bool
    public var away: Bool?
    public var jevMs: Int?

    public init(
        eventId: String? = nil,
        at: Int,
        pane: String,
        session: String? = nil,
        cwd: String? = nil,
        harness: String,
        profile: String? = nil,
        source: String,
        verdict: String,
        rawVerdict: String,
        command: String,
        reason: String,
        steer: String? = nil,
        shadow: Bool,
        away: Bool? = nil,
        jevMs: Int? = nil
    ) {
        self.eventId = eventId
        self.at = at
        self.pane = pane
        self.session = session
        self.cwd = cwd
        self.harness = harness
        self.profile = profile
        self.source = source
        self.verdict = verdict
        self.rawVerdict = rawVerdict
        self.command = command
        self.reason = reason
        self.steer = steer
        self.shadow = shadow
        self.away = away
        self.jevMs = jevMs
    }
    public enum CodingKeys: String, CodingKey {
        case eventId = "id", at, pane, session, cwd, harness, profile, source, verdict, rawVerdict, command, reason, steer, shadow, away, jevMs
    }
}

public struct GateLogCounts: Codable, Hashable, Sendable {
    public var total: Int
    public var activeSession: Int
    public var approve: Int
    public var deferCount: Int
    public var rejectHard: Int
    public var ask: Int

    public init(
        total: Int,
        activeSession: Int,
        approve: Int,
        deferCount: Int,
        rejectHard: Int,
        ask: Int
    ) {
        self.total = total
        self.activeSession = activeSession
        self.approve = approve
        self.deferCount = deferCount
        self.rejectHard = rejectHard
        self.ask = ask
    }
    public enum CodingKeys: String, CodingKey {
        case total, activeSession, approve, deferCount = "defer", rejectHard = "reject_hard", ask
    }
}

public struct GateStatusInfo: Codable, Hashable, Sendable {
    public var ok: Bool
    public var mode: String
    public var away: String
    public var isAway: Bool
    public var idleSec: Int
    public var awayIdleSec: Int
    public var undoMs: Int
    public var shadow: Bool
    public var autoDefer: String?
    public var autoDeferSec: Int?
    public var autoDeferAwaySec: Int?
    public var sock: String
    public var logPath: String?
    public var providerError: String?
    public var counts: GateLogCounts?
    public var recent: [GateEventInfo]

    public init(
        ok: Bool,
        mode: String,
        away: String,
        isAway: Bool,
        idleSec: Int,
        awayIdleSec: Int,
        undoMs: Int,
        shadow: Bool,
        autoDefer: String? = nil,
        autoDeferSec: Int? = nil,
        autoDeferAwaySec: Int? = nil,
        sock: String,
        logPath: String? = nil,
        providerError: String? = nil,
        counts: GateLogCounts? = nil,
        recent: [GateEventInfo]
    ) {
        self.ok = ok
        self.mode = mode
        self.away = away
        self.isAway = isAway
        self.idleSec = idleSec
        self.awayIdleSec = awayIdleSec
        self.undoMs = undoMs
        self.shadow = shadow
        self.autoDefer = autoDefer
        self.autoDeferSec = autoDeferSec
        self.autoDeferAwaySec = autoDeferAwaySec
        self.sock = sock
        self.logPath = logPath
        self.providerError = providerError
        self.counts = counts
        self.recent = recent
    }
}

public struct GateHookStatus: Codable, Hashable, Sendable {
    public var agy: Bool
    public var claude: Bool
    public var pi: Bool
    public var opencode: Bool
    public var amp: Bool?
    public var codex: String

    public init(
        agy: Bool,
        claude: Bool,
        pi: Bool,
        opencode: Bool,
        amp: Bool? = nil,
        codex: String
    ) {
        self.agy = agy
        self.claude = claude
        self.pi = pi
        self.opencode = opencode
        self.amp = amp
        self.codex = codex
    }
}

public struct ComputerUse: Codable, Hashable, Sendable {
    public var id: String
    public var controller: String
    public var existingProfile: Bool
    public var observe: Bool
    public var state: String
    public var tool: String
    public var busy: Bool

    public init(
        id: String,
        controller: String,
        existingProfile: Bool,
        observe: Bool,
        state: String,
        tool: String,
        busy: Bool
    ) {
        self.id = id
        self.controller = controller
        self.existingProfile = existingProfile
        self.observe = observe
        self.state = state
        self.tool = tool
        self.busy = busy
    }
}

public struct DesktopInfo: Codable, Hashable, Sendable {
    public var cua: ComputerUse?
    public var id: String
    public var name: String
    public var local: Bool
    public var online: Bool
    public var host: String?
    public var os: String?
    public var model: String?
    public var phase: String
    public var viewers: Int
    public var readOnly: Bool?
    public var relayAvailable: Bool?
    public var voxlInstalled: Bool?
    public var voxlVersion: String?
    public var errorCode: String?
    public var error: String?
    public var accessibilityWarning: Bool?
    public var micDevice: String?
    public var micMissingLoopback: Bool?
    public var url: String?
    public var directUrl: String?

    public init(
        cua: ComputerUse? = nil,
        id: String,
        name: String,
        local: Bool,
        online: Bool,
        host: String? = nil,
        os: String? = nil,
        model: String? = nil,
        phase: String,
        viewers: Int,
        readOnly: Bool? = nil,
        relayAvailable: Bool? = nil,
        voxlInstalled: Bool? = nil,
        voxlVersion: String? = nil,
        errorCode: String? = nil,
        error: String? = nil,
        accessibilityWarning: Bool? = nil,
        micDevice: String? = nil,
        micMissingLoopback: Bool? = nil,
        url: String? = nil,
        directUrl: String? = nil
    ) {
        self.cua = cua
        self.id = id
        self.name = name
        self.local = local
        self.online = online
        self.host = host
        self.os = os
        self.model = model
        self.phase = phase
        self.viewers = viewers
        self.readOnly = readOnly
        self.relayAvailable = relayAvailable
        self.voxlInstalled = voxlInstalled
        self.voxlVersion = voxlVersion
        self.errorCode = errorCode
        self.error = error
        self.accessibilityWarning = accessibilityWarning
        self.micDevice = micDevice
        self.micMissingLoopback = micMissingLoopback
        self.url = url
        self.directUrl = directUrl
    }
}

public struct DesktopsListResponse: Codable, Hashable, Sendable {
    public var ok: Bool
    public var desktops: [DesktopInfo]?

    public init(
        ok: Bool,
        desktops: [DesktopInfo]? = nil
    ) {
        self.ok = ok
        self.desktops = desktops
    }
}

public struct DesktopLaunchResponse: Codable, Hashable, Sendable {
    public var ok: Bool
    public var mode: String?
    public var machine: String?
    public var baseUrl: String?
    public var cleanUrl: String?
    public var url: String?
    public var error: String?

    public init(
        ok: Bool,
        mode: String? = nil,
        machine: String? = nil,
        baseUrl: String? = nil,
        cleanUrl: String? = nil,
        url: String? = nil,
        error: String? = nil
    ) {
        self.ok = ok
        self.mode = mode
        self.machine = machine
        self.baseUrl = baseUrl
        self.cleanUrl = cleanUrl
        self.url = url
        self.error = error
    }
}

public struct AuthGrantResponse: Codable, Hashable, Sendable {
    public var ok: Bool
    public var grant: String?
    public var baseUrl: String?
    public var url: String?

    public init(
        ok: Bool,
        grant: String? = nil,
        baseUrl: String? = nil,
        url: String? = nil
    ) {
        self.ok = ok
        self.grant = grant
        self.baseUrl = baseUrl
        self.url = url
    }
}
