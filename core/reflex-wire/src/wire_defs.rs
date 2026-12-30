// Canonical Rust wire declarations shared by reflex-wire, reflexd (daemon/native),
// reflex-client (UniFFI Swift/Kotlin & WASM), and the Swift/TypeScript generator.
// Keep JSON spelling here. A trailing alias maps a Swift-only property name.
wire! {
    AgentInfo {
        pane: String,
        name: String,
        kind: String,
        status: String,
        cwd: String,
        title: String,
        seq: i64,
        session: String,
        parent: Option<String>,
        profile: Option<String>,
        blockKind: Option<String>,
        createdAtMs: Option<i64>,
        deferAt: Option<i64>,
        deferPaused: Option<bool>,
    }
    StoppedInfo {
        pane: String,
        name: String,
        kind: String,
        cwd: String,
        title: String,
        session: String,
        why: String,
        at: String,
        profile: Option<String>,
    }
    StoppedResponse {
        ok: bool,
        stopped: Vec<StoppedInfo>,
    }
    ActionInfo {
        r#type: String,
        pane: Option<String>,
        cwd: Option<String>,
        kind: Option<String>,
        text: Option<String>,
        key: Option<String>,
        session: Option<String>,
        mode: Option<String>,
    }
    OptionInfo {
        key: String,
        label: String,
        action: ActionInfo,
    }
    ItemInfo {
        id: i64,
        kind: String,
        pane: String,
        agent: String,
        title: String,
        body: String,
        options: Vec<OptionInfo>,
        at: i64,
        approvalNonce: Option<String>,
        approveKey: Option<String>,
        denyKey: Option<String>,
        expiresAtMs: Option<i64>,
    }
    PendingInfo {
        id: i64,
        label: String,
        action: ActionInfo,
        due: i64,
        left: i64,
        item: i64,
    }
    ReceiptInfo {
        id: i64,
        label: String,
        ok: bool,
        detail: String,
        at: i64,
    }
    FeedSummaryInfo {
        rev: i64,
        open: i64,
        urgent: i64,
    }
    FeedMediaInfo {
        path: String,
        displayPath: String,
        kind: String,
        machine: String,
        mime: String,
    }
    FeedOptionInfo {
        key: String,
        label: String,
        detail: Option<String>,
    }
    FeedReplyInfo {
        id: String,
        at: i64,
        author: String,
        authorLabel: String,
        body: String,
        choiceKey: Option<String>,
        images: Option<Vec<String>>,
        mediaPath: Option<String>,
        mediaDisplayPath: Option<String>,
        mediaIndex: Option<i64>,
        mediaCount: Option<i64>,
        mediaTimeMs: Option<i64>,
        via: String,
    }
    FeedPostInfo {
        id: String,
        seq: i64,
        at: i64,
        updatedAt: i64,
        source: String,
        kind: String,
        status: String,
        authorPane: String,
        authorName: String,
        authorKind: String,
        authorProfile: Option<String>,
        authorSession: Option<String>,
        cwd: String,
        project: String,
        machine: String,
        title: String,
        body: String,
        media: Vec<FeedMediaInfo>,
        options: Vec<FeedOptionInfo>,
        mentions: Vec<String>,
        tags: Vec<String>,
        threadId: Option<String>,
        supersedes: Option<String>,
        supersededBy: Option<String>,
        replies: Vec<FeedReplyInfo>,
        userScore: i64,
        userUrgency: String,
        userReason: String,
        read: Option<bool>,
        priority: Option<bool>,
        needsAnswer: Option<bool>,
    }
    FeedPrefsInfo {
        rules: String,
        likedExamples: Vec<String>,
        dismissedExamples: Vec<String>,
    }
    FeedOpenResponse {
        ok: bool,
        pane: Option<String>,
        resumed: Option<bool>,
        error: Option<String>,
    }
    FeedReplyResponse {
        post: Option<FeedPostInfo>,
        ok: bool,
        delivered: Option<bool>,
        queued: Option<bool>,
        resumed: Option<bool>,
        pane: Option<String>,
        error: Option<String>,
    }
    FeedSnapshotResponse {
        ok: bool,
        rev: i64,
        open: i64,
        urgent: i64,
        projects: Vec<String>,
        prefs: Option<FeedPrefsInfo>,
        posts: Vec<FeedPostInfo>,
        overflow: Option<Vec<String>>,
    }
    StateInfo {
        now: i64,
        undo: i64,
        herdr: bool,
        folders: i64,
        agents: Vec<AgentInfo>,
        inbox: Vec<ItemInfo>,
        pending: Vec<PendingInfo>,
        receipts: Vec<ReceiptInfo>,
        feed: Option<FeedSummaryInfo>,
        version: Option<i64>,
    }
    RouteInfo {
        decision: String,
        label: Option<String>,
        why: Option<String>,
        title: Option<String>,
        error: Option<String>,
        options: Option<Vec<OptionInfo>>,
        action: Option<ActionInfo>,
    }
    PostedInfo {
        ok: Option<bool>,
        item: Option<i64>,
    }
    RankedInfo {
        bp: i64,
        label: String,
        action: ActionInfo,
    }
    CandidatesResponse {
        ok: bool,
        ms: Option<i64>,
        threshold: Option<i64>,
        harness: Option<String>,
        decision: Option<RouteInfo>,
        ranked: Option<Vec<RankedInfo>>,
        error: Option<String>,
    }
    RouteResponse {
        ok: bool,
        route: Option<RouteInfo>,
        dispatch: Option<PendingInfo>,
        posted: Option<PostedInfo>,
        error: Option<String>,
    }
    PaneResponse {
        ok: bool,
        text: Option<String>,
        error: Option<String>,
    }
    FolderInfo {
        path: String,
        short: String,
        name: String,
        desc: String,
        branch: String,
        ageHours: i64,
    }
    FoldersResponse {
        ok: bool,
        folders: Option<Vec<FolderInfo>>,
    }
    GateEventInfo {
        eventId: Option<String> => "id",
        at: i64,
        pane: String,
        session: Option<String>,
        cwd: Option<String>,
        harness: String,
        profile: Option<String>,
        source: String,
        verdict: String,
        rawVerdict: String,
        command: String,
        reason: String,
        steer: Option<String>,
        shadow: bool,
        away: Option<bool>,
        jevMs: Option<i64>,
    }
    GateLogCounts {
        total: i64,
        activeSession: i64,
        approve: i64,
        deferCount: i64 => "defer",
        rejectHard: i64 => "reject_hard",
        ask: i64,
    }
    GateStatusInfo {
        ok: bool,
        mode: String,
        away: String,
        isAway: bool,
        idleSec: i64,
        awayIdleSec: i64,
        undoMs: i64,
        shadow: bool,
        autoDefer: Option<String>,
        autoDeferSec: Option<i64>,
        autoDeferAwaySec: Option<i64>,
        sock: String,
        logPath: Option<String>,
        providerError: Option<String>,
        counts: Option<GateLogCounts>,
        recent: Vec<GateEventInfo>,
    }
    GateHookStatus {
        agy: bool,
        claude: bool,
        pi: bool,
        opencode: bool,
        amp: Option<bool>,
        codex: String,
    }
    ComputerUse {
        id: String,
        controller: String,
        existingProfile: bool,
        observe: bool,
        state: String,
        tool: String,
        busy: bool,
    }
    DesktopInfo {
        cua: Option<ComputerUse>,
        id: String,
        name: String,
        local: bool,
        online: bool,
        host: Option<String>,
        os: Option<String>,
        model: Option<String>,
        phase: String,
        viewers: i64,
        readOnly: Option<bool>,
        relayAvailable: Option<bool>,
        voxlInstalled: Option<bool>,
        voxlVersion: Option<String>,
        errorCode: Option<String>,
        error: Option<String>,
        accessibilityWarning: Option<bool>,
        micDevice: Option<String>,
        micMissingLoopback: Option<bool>,
        url: Option<String>,
        directUrl: Option<String>,
    }
    DesktopsListResponse {
        ok: bool,
        desktops: Option<Vec<DesktopInfo>>,
    }
    DesktopLaunchResponse {
        ok: bool,
        mode: Option<String>,
        machine: Option<String>,
        baseUrl: Option<String>,
        cleanUrl: Option<String>,
        url: Option<String>,
        error: Option<String>,
    }
    AuthGrantResponse {
        ok: bool,
        grant: Option<String>,
        baseUrl: Option<String>,
        url: Option<String>,
    }
}
