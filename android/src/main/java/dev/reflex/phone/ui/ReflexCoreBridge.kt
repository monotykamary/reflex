package dev.reflex.phone.ui

import android.graphics.BitmapFactory
import android.util.Log
import android.util.LruCache
import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONArray
import org.json.JSONObject
import uniffi.reflex_client.FeedInboxHandle
import uniffi.reflex_client.RemoteControlHandle
import uniffi.reflex_client.TerminalSessionHandle
import uniffi.reflex_client.VirtualKeyboardHandle
import uniffi.reflex_client.meniscusDesignTokens
import uniffi.reflex_client.reflexCoreVersion
import uniffi.reflex_wire.ControlSurfaceMode
import uniffi.reflex_wire.DevicePosture
import uniffi.reflex_wire.EncodedKeyEvent
import uniffi.reflex_wire.FeedMediaInfo
import uniffi.reflex_wire.FeedOptionInfo
import uniffi.reflex_wire.FeedPostInfo
import uniffi.reflex_wire.FeedReplyInfo
import uniffi.reflex_wire.FeedSnapshotResponse
import uniffi.reflex_wire.KeyboardLayoutPreset
import uniffi.reflex_wire.KeyboardLayoutSpec
import uniffi.reflex_wire.KeyboardOutputMode
import uniffi.reflex_wire.MeniscusRgba
import uniffi.reflex_wire.MeniscusTokens
import uniffi.reflex_wire.ModifierKind
import uniffi.reflex_wire.ModifierSnapshot
import uniffi.reflex_wire.RemoteControlSnapshot
import uniffi.reflex_wire.SpecialKeyAction
import uniffi.reflex_wire.TerminalColor
import uniffi.reflex_wire.TerminalColorKind
import uniffi.reflex_wire.TerminalGridSnapshot as RustTerminalGridSnapshot
import java.net.URLEncoder
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

private const val RUST_LOG_TAG = "ReflexRustCore"

internal fun safeRustLog(message: String) {
    runCatching { Log.i(RUST_LOG_TAG, message) }
        .onFailure { println("[$RUST_LOG_TAG] $message") }
}

private fun MeniscusRgba.toComposeColor(): Color = Color(
    red = r.coerceIn(0f, 1f),
    green = g.coerceIn(0f, 1f),
    blue = b.coerceIn(0f, 1f),
    alpha = a.coerceIn(0f, 1f),
)

/**
 * Safe process-wide loader for the UniFFI `libreflex_client.so` Rust core.
 * Never throws `UnsatisfiedLinkError` in pure JVM unit tests when native libs are absent.
 */
object ReflexNativeCore {
    data class ProbeResult(
        val available: Boolean,
        val version: String? = null,
        val tokens: MeniscusTokens? = null,
        val unavailableReason: String? = null,
    )

    private val lock = Any()
    @Volatile
    private var cached: ProbeResult? = null

    fun probe(): ProbeResult {
        cached?.let { return it }
        return synchronized(lock) {
            cached?.let { return@synchronized it }
            val result = try {
                val version = reflexCoreVersion()
                val tokens = meniscusDesignTokens()
                ProbeResult(
                    available = true,
                    version = version,
                    tokens = tokens,
                )
            } catch (t: Throwable) {
                ProbeResult(
                    available = false,
                    unavailableReason = "${t.javaClass.simpleName}: ${t.message ?: "native library not loaded"}",
                )
            }
            cached = result
            result
        }
    }

    val isAvailable: Boolean get() = probe().available
    val version: String? get() = probe().version
    val tokens: MeniscusTokens? get() = probe().tokens
}

/**
 * Builds a [MeniscusPalette] hydrated directly from the canonical Rust `meniscusDesignTokens()`
 * table when `libreflex_client.so` is loaded, falling back to static Kotlin constants in pure JVM tests.
 */
fun meniscusPaletteFromRust(isDark: Boolean): MeniscusPalette {
    val fallback = if (isDark) MeniscusDarkPalette else MeniscusLightPalette
    val tokens = ReflexNativeCore.tokens ?: return fallback
    val tones = if (isDark) tokens.tonesDark else tokens.tonesLight
    val mats = if (isDark) tokens.materialsDark else tokens.materialsLight
    return fallback.copy(
        canvasBg = mats.canvasBg.toComposeColor(),
        keyPressedGlow = mats.keyPressedGlow.toComposeColor(),
        keyLatched = mats.keyLatched.toComposeColor(),
        keyLocked = mats.keyLocked.toComposeColor(),
        padDragLockOutline = mats.padDragLockOutline.toComposeColor(),
        toneWorking = tones.working.toComposeColor(),
        toneBlocked = tones.blocked.toComposeColor(),
        toneDone = tones.done.toComposeColor(),
        toneIdle = tones.idle.toComposeColor(),
        toneMicLive = tones.micLive.toComposeColor(),
        toneRemote = tones.remote.toComposeColor(),
        toneRoute = tones.route.toComposeColor(),
        commitPrimaryBg = mats.commitPrimaryBg.toComposeColor(),
        commitPrimaryInk = mats.commitPrimaryInk.toComposeColor(),
    )
}

// ---------------------------------------------------------------------------
// Real Wire Models (1:1 with daemon/native/src/wire.rs & Contracts.generated.swift)
// ---------------------------------------------------------------------------

@Immutable
data class PeekOption(
    val key: String,
    val label: String,
)

@Immutable
data class PeekQuestion(
    val id: Int,
    val pane: String,
    val agent: String,
    val title: String,
    val prompt: String,
    val options: List<PeekOption>,
    val kind: String = "ask",
    val atMs: Long = 0L,
)

@Immutable
data class InboxUpdateModel(
    val id: Int,
    val pane: String,
    val agent: String,
    val title: String,
    val body: String,
    val kind: String = "note",
    val atMs: Long = 0L,
)

@Immutable
data class ProfileWindowModel(
    val label: String,
    val percent: Int,
    val resetsAtMs: Long? = null,
)

@Immutable
data class ProfileModel(
    val name: String,
    val harness: String,
    val profileTag: String,
    val isDefault: Boolean = false,
    val plan: String? = null,
    val usageAtMs: Long? = null,
    val usageStale: Boolean = false,
    val windows: List<ProfileWindowModel> = emptyList(),
    val refreshOwner: String? = null,
    val tokenExpiresMs: Long? = null,
    val warning: Boolean = false,
    val currentMachines: List<String> = emptyList(),
    val behindMachines: List<String> = emptyList(),
)

@Immutable
data class FolderModel(
    val path: String,
    val shortPath: String,
    val name: String,
    val branch: String = "",
)

@Immutable
data class RecentSessionModel(
    val id: String,
    val harness: String,
    val profile: String? = null,
    val cwd: String = "",
    val title: String = "",
    val last: String = "",
    val ageHours: Int = 0,
    val state: String = "",
) {
    val folder: String
        get() = cwd.substringAfter(':').trimEnd('/').substringAfterLast('/', "")
    val machine: String?
        get() = if (!cwd.startsWith("/") && ':' in cwd) cwd.substringBefore(':') else null
}

@Immutable
data class AgentModel(
    val id: String,          // pane id (e.g. "t145" or "workbench/t12")
    val name: String,        // raw pane/session name
    val title: String,       // human session title (e.g. "Linkme chat-first sidebar redesign")
    val harness: String,     // kind: claude | codex | agy | pi | pi-fabric | opencode | amp
    val profile: String? = null,
    val cwd: String = "",
    val repo: String = "",   // leaf folder name
    val status: String = "idle", // working | blocked | done | idle
    val parent: String? = null,  // parent pane id for nested tree view
    val remoteHost: String? = null, // machine prefix if pane is "machine/pane"
    val blockKind: String? = null,
    val session: String = "",
    val peekQuestion: PeekQuestion? = null,
    val pulse: Int = 0,
) {
    val displayTitle: String
        get() = title.ifBlank { name.ifBlank { id } }

    val baseHarness: String
        get() = harness.lowercase().substringBefore('[').trim()
}

@Immutable
data class StoppedSessionModel(
    val pane: String,
    val name: String,
    val harness: String,
    val profile: String? = null,
    val cwd: String = "",
    val folder: String = "",
    val title: String = "",
    val session: String = "",
    val why: String = "",
    val at: String = "",
)

@Immutable
data class FeedMediaModel(
    val path: String,
    val displayPath: String,
    val kind: String, // image | video | audio | file
    val machine: String = "",
    val mime: String = "",
)

@Immutable
data class FeedOptionModel(
    val key: String,
    val label: String,
)

@Immutable
data class FeedReplyModel(
    val id: String,
    val author: String,
    val authorLabel: String,
    val text: String,
    val timeAgo: String,
    val choiceKey: String? = null,
)

@Immutable
data class FeedItemModel(
    val id: String,
    val kind: String, // ask | decision | update | discovery | review | blocker
    val status: String = "open",
    val authorPane: String = "",
    val author: String = "",
    val authorKind: String = "",
    val authorProfile: String? = null,
    val project: String = "",
    val machineName: String? = null,
    val title: String = "",
    val summary: String = "",
    val timestamp: String = "",
    val atMs: Long = 0L,
    val unread: Boolean = false,
    val needsAnswer: Boolean = false,
    val priority: Boolean = false,
    val media: List<FeedMediaModel> = emptyList(),
    val options: List<FeedOptionModel> = emptyList(),
    val replies: List<FeedReplyModel> = emptyList(),
) {
    val visualMedia: List<FeedMediaModel>
        get() = media.filter { it.kind == "image" || it.kind == "video" || it.kind == "audio" }

    val videoPath: String?
        get() = media.firstOrNull { it.kind == "video" }?.path

    val firstImage: FeedMediaModel?
        get() = media.firstOrNull { it.kind == "image" }

    val isActionableAsk: Boolean
        get() = (needsAnswer || kind == "ask" || kind == "decision" || kind == "blocker") && status == "open"
}

@Immutable
data class DesktopMachineModel(
    val id: String,
    val name: String,
    val local: Boolean = false,
    val online: Boolean = true,
    val host: String? = null,
    val os: String? = null,
    val model: String? = null,
    val phase: String = "stopped", // running | starting | stopped
    val viewers: Int = 0,
    val voxlInstalled: Boolean = true,
    val voxlVersion: String? = null,
    val error: String? = null,
    val url: String? = null,
    val directUrl: String? = null,
    val fps: Int? = null,
)

@Immutable
data class AskCandidateModel(
    val id: String,
    val label: String,
    val detail: String,
    val scorePct: Int,
    val actionType: String, // send | spawn | resume
    val pane: String? = null,
    val cwd: String? = null,
    val kind: String? = null,
    val profile: String? = null,
    val session: String? = null,
)

@Immutable
data class AnsiSpan(
    val text: String,
    val fg: Color? = null,
    val bg: Color? = null,
    val bold: Boolean = false,
    val dim: Boolean = false,
    val underline: Boolean = false,
)

@Immutable
data class TerminalLine(
    val id: Int,
    val spans: List<AnsiSpan>,
)

@Immutable
data class TerminalGridSnapshot(
    val paneId: String = "",
    val paneTitle: String = "",
    val harness: String = "",
    val connected: Boolean = false,
    val connecting: Boolean = false,
    val ownerLabel: String = "",
    val macOpen: Boolean = false,
    val cols: Int = 80,
    val rows: Int = 24,
    val lines: List<TerminalLine> = emptyList(),
    val cursorRow: Int = 0,
    val cursorCol: Int = 0,
    val alternateScreen: Boolean = false,
    val optimisticEcho: String = "",
    val kittyFlags: Int = 0,
)

@Immutable
data class ShortcutSpec(
    val id: String,
    val label: String,
    val chordDisplay: String,
    val steps: List<String>,
)

@Immutable
data class MacAppContext(
    val bundleId: String,
    val name: String,
    val badgeGlyph: String,
    val badgeColor: Color,
    val shortcuts: List<ShortcutSpec>,
)

@Immutable
data class WorkspaceSnapshot(
    val connected: Boolean = false,
    val loading: Boolean = false,
    val errorMessage: String? = null,
    val origin: String? = null,
    val hostLabel: String = "",
    val agents: List<AgentModel> = emptyList(),
    val livePrompts: List<PeekQuestion> = emptyList(),
    val inboxUpdates: List<InboxUpdateModel> = emptyList(),
    val stopped: List<StoppedSessionModel> = emptyList(),
    val recentSessions: List<RecentSessionModel> = emptyList(),
    val folders: List<FolderModel> = emptyList(),
    val foldersLoading: Boolean = false,
    val harnessChoices: List<String> = listOf("claude", "codex", "agy", "pi", "opencode", "amp"),
    val defaultHarness: String = "claude",
    val knownMachines: List<String> = emptyList(),
    val profiles: List<ProfileModel> = emptyList(),
    val profilesLoading: Boolean = false,
    val profilesError: String? = null,
    val desktops: List<DesktopMachineModel> = emptyList(),
    val startingDesktopIds: Set<String> = emptySet(),
    val activeDesktopUrl: String? = null,
    val activeDesktopName: String? = null,
    val activeDesktopMachineId: String? = null,
    val selectedPaneId: String? = null,
    val askRouting: Boolean = false,
    val askCandidates: List<AskCandidateModel> = emptyList(),
    val lastRouteNote: String? = null,
    val toastMessage: String? = null,
    val customShortcuts: List<ShortcutSpec> = emptyList(),
    val rustCoreActive: Boolean = false,
    val rustCoreVersion: String? = null,
    val rustTokenVersion: String? = null,
)

enum class PointerMode(val label: String) {
    TRACKPAD("Dedicated Trackpad"),
    SCREEN_AS_TRACKPAD("Screen as Trackpad"),
    DIRECT_TOUCH("Direct Touch"),
}

sealed interface RemotePointerEvent {
    data class MoveDelta(val dx: Float, val dy: Float) : RemotePointerEvent
    data class DirectMove(val normX: Float, val normY: Float, val dragging: Boolean) : RemotePointerEvent
    data class Click(val secondary: Boolean = false) : RemotePointerEvent
    data class Scroll(val dx: Float, val dy: Float) : RemotePointerEvent
    data class DragLockChanged(val locked: Boolean) : RemotePointerEvent
    data class ThreeFingerSwipe(val direction: String) : RemotePointerEvent
}

interface ReflexCoreBridge {
    val workspace: StateFlow<WorkspaceSnapshot>
    val terminal: StateFlow<TerminalGridSnapshot>
    val feed: StateFlow<List<FeedItemModel>>

    fun configure(origin: String?, cookie: String?)
    fun refreshNow()
    fun selectAgentPane(paneId: String)
    fun detachTerminal()
    fun resizeTerminal(cols: Int, rows: Int)
    fun takeTerminalOwnership()
    fun releaseTerminalOwnership()
    fun sendTerminalInput(bytes: String, displayEcho: String = "")
    fun commitDictationToTerminal(text: String, sendReturn: Boolean)
    fun answerPrompt(itemId: Int, pane: String, key: String)
    fun dismissPrompt(itemId: Int)
    fun dismissAllUpdates()
    fun focusAgentOnMac(pane: String)
    fun closeAgent(pane: String)
    fun resumeStopped(pane: String)
    fun fetchProfiles()
    fun fetchConfig()
    fun fetchFolders(query: String = "", machine: String = "")
    fun fetchRecentSessions(query: String = "")
    fun spawnSession(cwd: String, kind: String, profile: String?, prompt: String, onPaneReady: (String) -> Unit = {})
    fun resumeSession(
        cwd: String,
        kind: String,
        profile: String?,
        sessionId: String,
        mode: String = "",
        prompt: String = "",
        onPaneReady: (String) -> Unit = {},
    )
    fun fetchAskCandidates(query: String)
    fun sendAskQuery(prompt: String, candidate: AskCandidateModel? = null)
    fun clearAskCandidates()
    fun markFeedRead(id: String)
    fun replyFeed(id: String, text: String, choiceKey: String? = null)
    fun openFeedAuthor(postId: String, onPaneReady: (String) -> Unit)
    fun startAndConnectDesktop(machineId: String, machineName: String)
    fun stopDesktop(machineId: String)
    fun closeActiveDesktop()
    fun addCustomShortcut(shortcut: ShortcutSpec)
    fun clearToast()
    suspend fun loadMediaBitmap(path: String, machine: String?): ImageBitmap?
    fun close()
}

object DefaultMacApps {
    val claude = MacAppContext(
        bundleId = "ai.reflex.terminal",
        name = "Terminal",
        badgeGlyph = ">_",
        badgeColor = Color(0xFF5C8CFF),
        shortcuts = listOf(
            ShortcutSpec("cl-git", "git status", "git status", listOf("git status\r")),
            ShortcutSpec("cl-clear", "/clear", "/clear", listOf("/clear\r")),
            ShortcutSpec("cl-esc", "Esc", "Esc", listOf("\u001b")),
            ShortcutSpec("cl-ctrlc", "⌃C", "⌃C", listOf("\u0003")),
            ShortcutSpec("cl-shifttab", "⇧⇥", "⇧⇥", listOf("\u001b[Z")),
        ),
    )

    val all: List<MacAppContext> = listOf(claude)

    fun byId(bundleId: String): MacAppContext =
        all.firstOrNull { it.bundleId == bundleId } ?: claude
}

// ---------------------------------------------------------------------------
// Production ReflexCoreBridge: 100% Live Server Data + Live Rust UniFFI Core
// ZERO fake/demo data in production!
// ---------------------------------------------------------------------------

class DefaultReflexCoreBridge : ReflexCoreBridge {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val http = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(25, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private val rustLock = Any()
    private val inputSeq = AtomicInteger(0)

    private class LiveRustHandles(
        val version: String,
        val tokenVersion: String,
        val keyboard: VirtualKeyboardHandle,
        val remoteControl: RemoteControlHandle,
        var terminalSession: TerminalSessionHandle,
        val feedInbox: FeedInboxHandle,
    )

    private val rust: LiveRustHandles? = initRustHandles()

    val rustCoreActive: Boolean get() = rust != null
    val rustCoreVersion: String? get() = rust?.version
    val rustTokenVersion: String? get() = rust?.tokenVersion

    @Volatile private var activeOrigin: String? = null
    @Volatile private var activeCookie: String? = null
    @Volatile private var lastFeedRev: Long = -1L

    private var stateWs: WebSocket? = null
    private var stateReconnectJob: Job? = null
    private var pollJob: Job? = null

    private var termWs: WebSocket? = null
    private var activeTermPane: String? = null
    private var termCols: Int = 64
    private var termRows: Int = 28

    private val mediaCache = object : LruCache<String, ImageBitmap>(24) {}

    private val _workspace = MutableStateFlow(
        WorkspaceSnapshot(
            rustCoreActive = rust != null,
            rustCoreVersion = rust?.version,
            rustTokenVersion = rust?.tokenVersion,
        ),
    )
    override val workspace: StateFlow<WorkspaceSnapshot> = _workspace.asStateFlow()

    private val _terminal = MutableStateFlow(TerminalGridSnapshot())
    override val terminal: StateFlow<TerminalGridSnapshot> = _terminal.asStateFlow()

    private val _feed = MutableStateFlow<List<FeedItemModel>>(emptyList())
    override val feed: StateFlow<List<FeedItemModel>> = _feed.asStateFlow()

    private fun initRustHandles(): LiveRustHandles? {
        val probe = ReflexNativeCore.probe()
        if (!probe.available) {
            safeRustLog("FALLBACK (${probe.unavailableReason})")
            return null
        }
        return try {
            val handles = LiveRustHandles(
                version = probe.version ?: "unknown",
                tokenVersion = probe.tokens?.version ?: "unknown",
                keyboard = VirtualKeyboardHandle(),
                remoteControl = RemoteControlHandle(),
                terminalSession = TerminalSessionHandle.newOffline(
                    pane = "",
                    cols = 64u,
                    rows = 28u,
                    isRemote = true,
                ),
                feedInbox = FeedInboxHandle(),
            )
            safeRustLog("ACTIVE version=${handles.version} tokens=${handles.tokenVersion}")
            handles
        } catch (t: Throwable) {
            safeRustLog("FALLBACK (${t.javaClass.simpleName}: ${t.message})")
            null
        }
    }

    // UniFFI Rust helpers (for unit tests + KeyDeck)
    fun rustKeyboardLayout(preset: KeyboardLayoutPreset): KeyboardLayoutSpec? =
        rust?.let { synchronized(rustLock) { it.keyboard.layout(preset) } }

    fun rustTapModifier(kind: ModifierKind): ModifierSnapshot? =
        rust?.let { synchronized(rustLock) { it.keyboard.tapModifier(kind) } }

    fun rustEncodeChar(ch: String, kittyFlags: UInt = 0u): EncodedKeyEvent? =
        rust?.let { synchronized(rustLock) { it.keyboard.encodeChar(ch, kittyFlags) } }

    fun rustKeyboardModifiers(): ModifierSnapshot? =
        rust?.let { synchronized(rustLock) { it.keyboard.modifiers() } }

    fun rustRemoteControlSnapshot(): RemoteControlSnapshot? =
        rust?.let { synchronized(rustLock) { it.remoteControl.snapshot() } }

    fun rustPinchZoom(zoomPct: UInt): RemoteControlSnapshot? =
        rust?.let { synchronized(rustLock) { it.remoteControl.pinchOrScrubZoom(zoomPct) } }

    fun rustFitZoom(): RemoteControlSnapshot? =
        rust?.let { synchronized(rustLock) { it.remoteControl.fit() } }

    fun rustSetPosture(posture: DevicePosture): RemoteControlSnapshot? =
        rust?.let { synchronized(rustLock) { it.remoteControl.setPosture(posture) } }

    fun rustSetPointerMode(mode: ControlSurfaceMode): RemoteControlSnapshot? =
        rust?.let { synchronized(rustLock) { it.remoteControl.setPointerMode(mode) } }

    fun rustTerminalSnapshot(): RustTerminalGridSnapshot? =
        rust?.let { synchronized(rustLock) { it.terminalSession.snapshot() } }

    fun rustFeedUnreadCount(nowMs: Long = System.currentTimeMillis()): Int? =
        rust?.let { synchronized(rustLock) { it.feedInbox.unreadCount(nowMs.toULong()).toInt() } }

    fun sendRemotePointer(event: RemotePointerEvent) {
        rust?.let { handles ->
            synchronized(rustLock) {
                runCatching {
                    when (event) {
                        is RemotePointerEvent.MoveDelta -> handles.remoteControl.panBy(event.dx, event.dy)
                        is RemotePointerEvent.DragLockChanged -> {
                            if (event.locked) handles.remoteControl.longPressDragLock(350u)
                            else handles.remoteControl.releaseDragLock()
                        }
                        else -> Unit
                    }
                }
            }
        }
    }

    // -----------------------------------------------------------------------
    // Live Server Connection Lifecycle
    // -----------------------------------------------------------------------

    override fun configure(origin: String?, cookie: String?) {
        val cleanOrigin = origin?.trimEnd('/')
        if (cleanOrigin == activeOrigin && cookie == activeCookie && stateWs != null) {
            return
        }
        stopConnections()
        activeOrigin = cleanOrigin
        activeCookie = cookie
        lastFeedRev = -1L

        if (cleanOrigin.isNullOrBlank() || cookie.isNullOrBlank()) {
            _workspace.update {
                it.copy(
                    connected = false,
                    loading = false,
                    origin = cleanOrigin,
                    hostLabel = cleanOrigin?.removePrefix("https://").orEmpty(),
                    agents = emptyList(),
                    livePrompts = emptyList(),
                    inboxUpdates = emptyList(),
                    stopped = emptyList(),
                    recentSessions = emptyList(),
                    folders = emptyList(),
                    profiles = emptyList(),
                    desktops = emptyList(),
                    activeDesktopUrl = null,
                    activeDesktopName = null,
                    activeDesktopMachineId = null,
                    errorMessage = null,
                )
            }
            _feed.value = emptyList()
            _terminal.value = TerminalGridSnapshot()
            return
        }

        _workspace.update {
            it.copy(
                origin = cleanOrigin,
                hostLabel = cleanOrigin.removePrefix("https://"),
                loading = true,
                errorMessage = null,
            )
        }
        startStateSocket(cleanOrigin, cookie)
        refreshNow()
        pollJob = scope.launch {
            while (isActive) {
                delay(6_000)
                if (activeOrigin == cleanOrigin && activeCookie == cookie) {
                    fetchDesktops(cleanOrigin, cookie)
                    if (!_workspace.value.connected) {
                        fetchStateHttp(cleanOrigin, cookie)
                    }
                }
            }
        }
    }

    override fun refreshNow() {
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        scope.launch {
            fetchStateHttp(origin, cookie)
            fetchFeedHttp(origin, cookie)
            fetchDesktops(origin, cookie)
            fetchStoppedHttp(origin, cookie)
            fetchConfigHttp(origin, cookie)
        }
    }

    private fun stopConnections() {
        stateReconnectJob?.cancel()
        stateReconnectJob = null
        pollJob?.cancel()
        pollJob = null
        stateWs?.close(1000, "reconfigure")
        stateWs = null
        detachTerminal()
    }

    override fun close() {
        stopConnections()
    }

    private fun authedRequest(url: String, origin: String, cookie: String): Request.Builder =
        Request.Builder()
            .url(url)
            .header("Cookie", cookie)
            .header("Origin", origin)

    private fun wsUrl(origin: String, pathAndQuery: String): String {
        val wsBase = when {
            origin.startsWith("https://") -> "wss://" + origin.removePrefix("https://")
            origin.startsWith("http://") -> "ws://" + origin.removePrefix("http://")
            else -> "wss://$origin"
        }
        return "$wsBase$pathAndQuery"
    }

    // -----------------------------------------------------------------------
    // /ws/state & /api/state (Real Agents, Inbox Prompts, Feed Revision)
    // -----------------------------------------------------------------------

    private fun startStateSocket(origin: String, cookie: String) {
        stateWs?.close(1000, "reconnect")
        val req = authedRequest(wsUrl(origin, "/ws/state"), origin, cookie).build()
        stateWs = http.newWebSocket(
            req,
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    _workspace.update { it.copy(connected = true, loading = false, errorMessage = null) }
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    runCatching { applyStateJson(JSONObject(text), origin, cookie) }
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    if (stateWs !== webSocket) return
                    stateWs = null
                    _workspace.update {
                        it.copy(
                            connected = false,
                            loading = false,
                            errorMessage = t.message ?: "Connection lost",
                        )
                    }
                    scheduleStateReconnect(origin, cookie)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    if (stateWs !== webSocket) return
                    stateWs = null
                    if (code != 1000) scheduleStateReconnect(origin, cookie)
                }
            },
        )
    }

    private fun scheduleStateReconnect(origin: String, cookie: String) {
        stateReconnectJob?.cancel()
        stateReconnectJob = scope.launch {
            delay(2_500)
            if (activeOrigin == origin && activeCookie == cookie) {
                startStateSocket(origin, cookie)
            }
        }
    }

    private fun fetchStateHttp(origin: String, cookie: String) {
        runCatching {
            http.newCall(authedRequest("$origin/api/state", origin, cookie).build()).execute().use { resp ->
                if (!resp.isSuccessful) {
                    if (resp.code == 401 || resp.code == 403) {
                        _workspace.update { it.copy(connected = false, loading = false, errorMessage = "Session expired — re-pair your Mac in Settings.") }
                    }
                    return
                }
                val body = resp.body?.string().orEmpty()
                if (body.isNotBlank()) {
                    applyStateJson(JSONObject(body), origin, cookie)
                }
            }
        }.onFailure { err ->
            _workspace.update { it.copy(connected = false, loading = false, errorMessage = err.message ?: "Can't reach Mac") }
        }
    }

    private fun applyStateJson(json: JSONObject, origin: String, cookie: String) {
        val inboxArr = json.optJSONArray("inbox") ?: JSONArray()
        val prompts = mutableListOf<PeekQuestion>()
        val updates = mutableListOf<InboxUpdateModel>()
        for (i in 0 until inboxArr.length()) {
            val item = inboxArr.optJSONObject(i) ?: continue
            val kind = item.optString("kind")
            val optsArr = item.optJSONArray("options") ?: JSONArray()
            val opts = buildList {
                for (j in 0 until optsArr.length()) {
                    val o = optsArr.optJSONObject(j) ?: continue
                    val key = o.optString("key")
                    val label = o.optString("label")
                    if (key.isNotBlank() || label.isNotBlank()) {
                        add(PeekOption(key = key.ifBlank { "${j + 1}" }, label = label.ifBlank { key }))
                    }
                }
            }
            val isAsk = kind == "ask" || kind == "route" || opts.isNotEmpty()
            if (isAsk) {
                prompts.add(
                    PeekQuestion(
                        id = item.optInt("id", i),
                        pane = item.optString("pane"),
                        agent = item.optString("agent"),
                        title = item.optString("title"),
                        prompt = item.optString("body").ifBlank { item.optString("title") },
                        options = opts,
                        kind = kind.ifBlank { "ask" },
                        atMs = item.optLong("at", 0L),
                    ),
                )
            } else {
                updates.add(
                    InboxUpdateModel(
                        id = item.optInt("id", i),
                        pane = item.optString("pane"),
                        agent = item.optString("agent"),
                        title = item.optString("title"),
                        body = item.optString("body"),
                        kind = kind.ifBlank { "note" },
                        atMs = item.optLong("at", 0L),
                    ),
                )
            }
        }
        val sortedPrompts = prompts.sortedByDescending { it.atMs }
        val sortedUpdates = updates.sortedByDescending { it.atMs }
        val promptByPane = sortedPrompts.filter { it.pane.isNotBlank() }.associateBy { it.pane }

        val agentsArr = json.optJSONArray("agents") ?: JSONArray()
        val parsedAgents = buildList {
            for (i in 0 until agentsArr.length()) {
                val a = agentsArr.optJSONObject(i) ?: continue
                val pane = a.optString("pane").ifBlank { a.optString("id") }
                if (pane.isBlank()) continue
                val cwd = a.optString("cwd")
                val folder = cwd.substringAfter(':').trimEnd('/').substringAfterLast('/', "").ifBlank { a.optString("repo") }
                val machine = if ('/' in pane) pane.substringBefore('/') else null
                val peek = promptByPane[pane]
                val rawKind = a.optString("kind", a.optString("harness", ""))
                val explicitProfile = a.optString("profile").takeIf { it.isNotBlank() && it != "null" }
                val inlineProfile = Regex("""\[([^\]]+)]""").find(rawKind)?.groupValues?.getOrNull(1)
                val resolvedProfile = explicitProfile ?: inlineProfile
                val rawStatus = a.optString("status", "idle")
                val effectiveStatus = if (peek != null) "blocked" else rawStatus
                add(
                    AgentModel(
                        id = pane,
                        name = a.optString("name", pane),
                        title = a.optString("title"),
                        harness = rawKind,
                        profile = resolvedProfile,
                        cwd = cwd,
                        repo = folder,
                        status = effectiveStatus,
                        parent = a.optString("parent").takeIf { it.isNotBlank() && it != "null" },
                        remoteHost = machine,
                        blockKind = a.optString("blockKind").takeIf { it.isNotBlank() && it != "null" },
                        session = a.optString("session"),
                        peekQuestion = peek,
                    ),
                )
            }
        }

        _workspace.update { current ->
            val keepPane = current.selectedPaneId?.takeIf { id -> parsedAgents.any { it.id == id } }
                ?: parsedAgents.firstOrNull()?.id
            current.copy(
                connected = true,
                loading = false,
                errorMessage = null,
                agents = parsedAgents,
                livePrompts = sortedPrompts,
                inboxUpdates = sortedUpdates,
                selectedPaneId = keepPane,
            )
        }

        // Sync feed whenever feed.rev bumps
        val feedMeta = json.optJSONObject("feed")
        val nextRev = feedMeta?.optLong("rev", -1L) ?: -1L
        if (nextRev >= 0L && nextRev != lastFeedRev) {
            lastFeedRev = nextRev
            scope.launch { fetchFeedHttp(origin, cookie) }
        }
    }

    private fun fetchStoppedHttp(origin: String, cookie: String) {
        runCatching {
            http.newCall(authedRequest("$origin/api/stopped", origin, cookie).build()).execute().use { resp ->
                if (!resp.isSuccessful) return
                val json = JSONObject(resp.body?.string().orEmpty())
                val arr = json.optJSONArray("stopped") ?: return
                val list = buildList {
                    for (i in 0 until arr.length()) {
                        val s = arr.optJSONObject(i) ?: continue
                        val cwd = s.optString("cwd")
                        val rawKind = s.optString("kind")
                        val explicitProfile = s.optString("profile").takeIf { it.isNotBlank() && it != "null" }
                        val inlineProfile = Regex("""\[([^\]]+)]""").find(rawKind)?.groupValues?.getOrNull(1)
                        add(
                            StoppedSessionModel(
                                pane = s.optString("pane"),
                                name = s.optString("name"),
                                harness = rawKind,
                                profile = explicitProfile ?: inlineProfile,
                                cwd = cwd,
                                folder = cwd.substringAfter(':').trimEnd('/').substringAfterLast('/', ""),
                                title = s.optString("title"),
                                session = s.optString("session"),
                                why = s.optString("why"),
                                at = s.optString("at"),
                            ),
                        )
                    }
                }
                _workspace.update { it.copy(stopped = list) }
            }
        }
    }

    // -----------------------------------------------------------------------
    // /ws/term Live PTY Streaming + Rust vt100 Grid Engine
    // -----------------------------------------------------------------------

    override fun selectAgentPane(paneId: String) {
        val agent = _workspace.value.agents.firstOrNull { it.id == paneId }
        _workspace.update { it.copy(selectedPaneId = paneId) }
        if (activeTermPane == paneId && termWs != null) return
        attachTerminal(
            paneId = paneId,
            paneTitle = agent?.displayTitle ?: paneId,
            harness = agent?.harness.orEmpty(),
        )
    }

    private fun attachTerminal(paneId: String, paneTitle: String, harness: String) {
        detachTerminal()
        activeTermPane = paneId
        val origin = activeOrigin
        val cookie = activeCookie

        synchronized(rustLock) {
            rust?.let { handles ->
                runCatching {
                    handles.terminalSession = TerminalSessionHandle.newOffline(
                        pane = paneId,
                        cols = termCols.coerceIn(24, 240).toUShort(),
                        rows = termRows.coerceIn(10, 120).toUShort(),
                        isRemote = true,
                    )
                }
            }
        }

        _terminal.value = TerminalGridSnapshot(
            paneId = paneId,
            paneTitle = paneTitle,
            harness = harness,
            connected = false,
            connecting = origin != null && cookie != null,
            cols = termCols,
            rows = termRows,
            lines = emptyList(),
        )

        if (origin.isNullOrBlank() || cookie.isNullOrBlank()) return

        val encodedPane = URLEncoder.encode(paneId, "UTF-8")
        val path = "/ws/term?pane=$encodedPane&cols=$termCols&rows=$termRows"
        val req = authedRequest(wsUrl(origin, path), origin, cookie).build()
        termWs = http.newWebSocket(
            req,
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    if (termWs !== webSocket) return
                    _terminal.update { it.copy(connected = true, connecting = false) }
                }

                override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                    if (termWs !== webSocket) return
                    val raw = bytes.toByteArray()
                    if (raw.isEmpty()) return
                    feedPtyBytes(raw)
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    if (termWs !== webSocket) return
                    runCatching {
                        val msg = JSONObject(text)
                        when (msg.optString("type")) {
                            "state" -> {
                                val owner = msg.optString("owner", msg.optString("mode"))
                                val macOpen = msg.optBoolean("macOpen", false)
                                val ptyCols = msg.optInt("ptyCols", 0)
                                val ptyRows = msg.optInt("ptyRows", 0)
                                if (ptyCols > 0 && ptyRows > 0 && (ptyCols != termCols || ptyRows != termRows)) {
                                    reallocateRustTerminal(paneId, ptyCols, ptyRows)
                                }
                                _terminal.update {
                                    it.copy(
                                        ownerLabel = owner,
                                        macOpen = macOpen,
                                        cols = if (ptyCols > 0) ptyCols else it.cols,
                                        rows = if (ptyRows > 0) ptyRows else it.rows,
                                    )
                                }
                            }
                            "replay-start" -> {
                                val rCols = msg.optInt("cols", termCols).coerceIn(20, 240)
                                val rRows = msg.optInt("rows", termRows).coerceIn(8, 120)
                                synchronized(rustLock) {
                                    rust?.let { handles ->
                                        runCatching {
                                            handles.terminalSession = TerminalSessionHandle.newOffline(
                                                pane = paneId,
                                                cols = rCols.toUShort(),
                                                rows = rRows.toUShort(),
                                                isRemote = true,
                                            )
                                        }
                                    }
                                }
                                _terminal.update { it.copy(cols = rCols, rows = rRows, lines = emptyList()) }
                            }
                            "data" -> {
                                val d = msg.optString("data")
                                if (d.isNotEmpty()) feedPtyBytes(d.toByteArray(Charsets.UTF_8))
                            }
                        }
                    }
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    if (termWs !== webSocket) return
                    termWs = null
                    _terminal.update { it.copy(connected = false, connecting = false) }
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    if (termWs !== webSocket) return
                    termWs = null
                    _terminal.update { it.copy(connected = false, connecting = false) }
                }
            },
        )
    }

    private fun reallocateRustTerminal(paneId: String, cols: Int, rows: Int) {
        synchronized(rustLock) {
            rust?.let { handles ->
                runCatching {
                    handles.terminalSession.resize(cols.coerceIn(20, 240).toUShort(), rows.coerceIn(8, 120).toUShort())
                }
            }
        }
    }

    private fun feedPtyBytes(raw: ByteArray) {
        val nowU = System.currentTimeMillis().toULong()
        val rustSnap = synchronized(rustLock) {
            rust?.let { handles ->
                runCatching { handles.terminalSession.feedBytesOffline(raw, nowU) }.getOrNull()
            }
        }
        if (rustSnap != null) {
            val mappedLines = convertRustGridToLines(rustSnap)
            _terminal.update { cur ->
                cur.copy(
                    connected = true,
                    connecting = false,
                    cols = rustSnap.cols.toInt(),
                    rows = rustSnap.rows.toInt(),
                    lines = mappedLines,
                    cursorRow = rustSnap.cursor.row.toInt(),
                    cursorCol = rustSnap.cursor.col.toInt(),
                    alternateScreen = rustSnap.alternateScreen,
                    optimisticEcho = "",
                )
            }
        } else {
            // Pure JVM fallback (unit tests without .so)
            val text = raw.toString(Charsets.UTF_8).replace(ANSI_ESCAPE_REGEX, "")
            val rawLines = text.split("\r\n", "\n")
            _terminal.update { cur ->
                val appended = rawLines.mapIndexed { idx, line ->
                    TerminalLine(cur.lines.size + idx + 1, listOf(AnsiSpan(line)))
                }
                cur.copy(lines = (cur.lines + appended).takeLast(200), optimisticEcho = "")
            }
        }
    }

    override fun detachTerminal() {
        termWs?.close(1000, "detach")
        termWs = null
        activeTermPane = null
        _terminal.update { it.copy(connected = false, connecting = false) }
    }

    override fun resizeTerminal(cols: Int, rows: Int) {
        val c = cols.coerceIn(24, 240)
        val r = rows.coerceIn(10, 120)
        if (c == termCols && r == termRows) return
        termCols = c
        termRows = r
        reallocateRustTerminal(activeTermPane.orEmpty(), c, r)
        val ws = termWs ?: return
        val payload = JSONObject().put("type", "resize").put("cols", c).put("rows", r).toString()
        ws.send(payload)
    }

    override fun takeTerminalOwnership() {
        val ws = termWs ?: return
        val payload = JSONObject().put("type", "take").put("cols", termCols).put("rows", termRows).toString()
        ws.send(payload)
    }

    override fun releaseTerminalOwnership() {
        val ws = termWs ?: return
        val payload = JSONObject().put("type", "release").toString()
        ws.send(payload)
    }

    override fun sendTerminalInput(bytes: String, displayEcho: String) {
        if (bytes.isEmpty()) return
        val nowU = System.currentTimeMillis().toULong()
        synchronized(rustLock) {
            rust?.let { handles ->
                runCatching { handles.terminalSession.sendInput(bytes, nowU) }
            }
        }
        val ws = termWs
        if (ws != null) {
            val payload = JSONObject()
                .put("type", "input")
                .put("seq", inputSeq.incrementAndGet())
                .put("data", bytes)
                .toString()
            ws.send(payload)
            if (!bytes.startsWith("\u001b")) {
                _terminal.update { cur ->
                    val nextEcho = when {
                        bytes == "\r" || bytes == "\n" -> ""
                        bytes == "\u007f" || bytes == "\b" -> cur.optimisticEcho.dropLast(1)
                        bytes.all { it.code >= 32 } -> (cur.optimisticEcho + bytes).takeLast(64)
                        else -> cur.optimisticEcho
                    }
                    cur.copy(optimisticEcho = nextEcho)
                }
            }
        } else {
            // Reconnect if disconnected when user taps a key
            activeTermPane?.let { pane ->
                val agent = _workspace.value.agents.firstOrNull { it.id == pane }
                attachTerminal(pane, agent?.displayTitle ?: pane, agent?.harness.orEmpty())
            }
        }
    }

    override fun commitDictationToTerminal(text: String, sendReturn: Boolean) {
        val clean = text.trim()
        if (clean.isNotEmpty()) {
            sendTerminalInput(if (sendReturn) "$clean\r" else clean)
        } else if (sendReturn) {
            sendTerminalInput("\r")
        }
    }

    // -----------------------------------------------------------------------
    // /api/feed, /api/feed/reply, /api/feed/read, /api/feed/open, /api/media
    // -----------------------------------------------------------------------

    private fun fetchFeedHttp(origin: String, cookie: String) {
        runCatching {
            http.newCall(authedRequest("$origin/api/feed?scope=timeline&limit=160", origin, cookie).build()).execute().use { resp ->
                if (!resp.isSuccessful) return
                val body = resp.body?.string().orEmpty()
                if (body.isBlank()) return
                val json = JSONObject(body)
                if (!json.optBoolean("ok", true)) return
                val rev = json.optLong("rev", -1L)
                if (rev >= 0L) lastFeedRev = rev
                val postsArr = json.optJSONArray("posts") ?: JSONArray()
                val nowMs = System.currentTimeMillis()
                val parsed = buildList {
                    for (i in 0 until postsArr.length()) {
                        val p = postsArr.optJSONObject(i) ?: continue
                        add(parseFeedPost(p, nowMs))
                    }
                }
                _feed.value = parsed
                syncRustFeedInbox(parsed, rev.coerceAtLeast(1L), nowMs)
            }
        }
    }

    private fun parseFeedPost(p: JSONObject, nowMs: Long): FeedItemModel {
        val atMs = p.optLong("at", nowMs)
        val mediaArr = p.optJSONArray("media") ?: JSONArray()
        val mediaList = buildList {
            for (i in 0 until mediaArr.length()) {
                val m = mediaArr.optJSONObject(i) ?: continue
                val path = m.optString("path")
                if (path.isBlank()) continue
                add(
                    FeedMediaModel(
                        path = path,
                        displayPath = m.optString("displayPath").ifBlank { path.substringAfterLast('/') },
                        kind = m.optString("kind", "file"),
                        machine = m.optString("machine"),
                        mime = m.optString("mime"),
                    ),
                )
            }
        }
        val optsArr = p.optJSONArray("options") ?: JSONArray()
        val optsList = buildList {
            for (i in 0 until optsArr.length()) {
                val o = optsArr.optJSONObject(i) ?: continue
                val key = o.optString("key")
                val label = o.optString("label")
                if (key.isNotBlank() || label.isNotBlank()) {
                    add(FeedOptionModel(key = key.ifBlank { "${i + 1}" }, label = label.ifBlank { key }))
                }
            }
        }
        val repliesArr = p.optJSONArray("replies") ?: JSONArray()
        val repliesList = buildList {
            for (i in 0 until repliesArr.length()) {
                val r = repliesArr.optJSONObject(i) ?: continue
                val rAt = r.optLong("at", nowMs)
                add(
                    FeedReplyModel(
                        id = r.optString("id", "r-$i"),
                        author = r.optString("author"),
                        authorLabel = r.optString("authorLabel").ifBlank { r.optString("author", "Agent") },
                        text = r.optString("body"),
                        timeAgo = formatRelativeTime(nowMs - rAt),
                        choiceKey = r.optString("choiceKey").takeIf { it.isNotBlank() && it != "null" },
                    ),
                )
            }
        }
        val readFlag = if (p.has("read") && !p.isNull("read")) p.optBoolean("read", false) else false
        return FeedItemModel(
            id = p.optString("id"),
            kind = p.optString("kind", "update"),
            status = p.optString("status", "open"),
            authorPane = p.optString("authorPane"),
            author = p.optString("authorName").ifBlank { p.optString("authorKind", "agent") },
            authorKind = p.optString("authorKind"),
            authorProfile = p.optString("authorProfile").takeIf { it.isNotBlank() && it != "null" },
            project = p.optString("project"),
            machineName = p.optString("machine").takeIf { it.isNotBlank() && it != "null" },
            title = p.optString("title"),
            summary = p.optString("body"),
            timestamp = formatRelativeTime(nowMs - atMs),
            atMs = atMs,
            unread = !readFlag,
            needsAnswer = p.optBoolean("needsAnswer", false),
            priority = p.optBoolean("priority", false),
            media = mediaList,
            options = optsList,
            replies = repliesList,
        )
    }

    private fun syncRustFeedInbox(items: List<FeedItemModel>, rev: Long, nowMs: Long) {
        synchronized(rustLock) {
            val handles = rust ?: return
            runCatching {
                val posts = items.mapIndexed { idx, item ->
                    FeedPostInfo(
                        id = item.id,
                        seq = (idx + 1).toLong(),
                        at = item.atMs,
                        updatedAt = item.atMs,
                        source = "live",
                        kind = item.kind,
                        status = item.status,
                        authorPane = item.authorPane,
                        authorName = item.author,
                        authorKind = item.authorKind,
                        authorProfile = item.authorProfile,
                        authorSession = null,
                        cwd = "",
                        project = item.project,
                        machine = item.machineName.orEmpty(),
                        title = item.title,
                        body = item.summary,
                        media = item.media.map { FeedMediaInfo(it.path, it.displayPath, it.kind, it.machine, it.mime) },
                        options = item.options.map { FeedOptionInfo(it.key, it.label, null) },
                        mentions = emptyList(),
                        tags = emptyList(),
                        threadId = null,
                        supersedes = null,
                        supersededBy = null,
                        replies = item.replies.map { r ->
                            FeedReplyInfo(
                                id = r.id,
                                at = nowMs,
                                author = r.author,
                                authorLabel = r.authorLabel,
                                body = r.text,
                                choiceKey = r.choiceKey,
                                images = null,
                                mediaPath = null,
                                mediaDisplayPath = null,
                                mediaIndex = null,
                                mediaCount = null,
                                mediaTimeMs = null,
                                via = "android",
                            )
                        },
                        userScore = if (item.unread) 100L else 10L,
                        userUrgency = if (item.needsAnswer) "high" else "normal",
                        userReason = "",
                        read = !item.unread,
                        priority = item.priority,
                        needsAnswer = item.needsAnswer,
                    )
                }
                handles.feedInbox.applySnapshot(
                    FeedSnapshotResponse(
                        ok = true,
                        rev = rev,
                        open = posts.count { it.status == "open" }.toLong(),
                        urgent = posts.count { it.priority == true }.toLong(),
                        projects = items.mapNotNull { it.project.takeIf(String::isNotBlank) }.distinct(),
                        prefs = null,
                        posts = posts,
                        overflow = null,
                    ),
                    nowMs.toULong(),
                )
            }
        }
    }

    override fun markFeedRead(id: String) {
        synchronized(rustLock) {
            rust?.let { handles ->
                runCatching { handles.feedInbox.markRead(id, System.currentTimeMillis().toULong()) }
            }
        }
        _feed.update { list -> list.map { if (it.id == id) it.copy(unread = false) else it } }
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        scope.launch {
            postJson("$origin/api/feed/read", origin, cookie, JSONObject().put("id", id))
        }
    }

    override fun replyFeed(id: String, text: String, choiceKey: String?) {
        val clean = text.trim()
        if (clean.isEmpty() && choiceKey.isNullOrBlank()) return
        val nowMs = System.currentTimeMillis()
        val optimisticReply = FeedReplyModel(
            id = "local-$nowMs",
            author = "user",
            authorLabel = "You",
            text = clean.ifBlank { choiceKey.orEmpty() },
            timeAgo = "now",
            choiceKey = choiceKey,
        )
        _feed.update { list ->
            list.map { item ->
                if (item.id == id) item.copy(
                    unread = false,
                    status = if (choiceKey != null) "resolved" else item.status,
                    replies = item.replies + optimisticReply,
                ) else item
            }
        }
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        scope.launch {
            val payload = JSONObject().put("id", id).put("body", clean)
            if (!choiceKey.isNullOrBlank()) payload.put("choiceKey", choiceKey)
            val resp = postJson("$origin/api/feed/reply", origin, cookie, payload)
            if (resp?.optBoolean("ok") == true) {
                fetchFeedHttp(origin, cookie)
                showToast("Sent to agent")
            } else {
                showToast(resp?.optString("error")?.takeIf { it.isNotBlank() } ?: "Could not send reply")
            }
        }
    }

    override fun openFeedAuthor(postId: String, onPaneReady: (String) -> Unit) {
        val post = _feed.value.firstOrNull { it.id == postId } ?: return
        val live = _workspace.value.agents.firstOrNull { it.id == post.authorPane }
        if (live != null) {
            selectAgentPane(live.id)
            onPaneReady(live.id)
            return
        }
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        scope.launch {
            showToast("Resuming ${post.author}…")
            val res = postJson("$origin/api/feed/open", origin, cookie, JSONObject().put("id", postId))
            val pane = res?.optString("pane")?.takeIf { it.isNotBlank() }
            if (res?.optBoolean("ok") == true && pane != null) {
                fetchStateHttp(origin, cookie)
                selectAgentPane(pane)
                withContext(Dispatchers.Main) { onPaneReady(pane) }
            } else {
                showToast(res?.optString("error")?.takeIf { it.isNotBlank() } ?: "Could not open session")
            }
        }
    }

    override suspend fun loadMediaBitmap(path: String, machine: String?): ImageBitmap? {
        val key = "${machine.orEmpty()}:$path"
        mediaCache.get(key)?.let { return it }
        val origin = activeOrigin ?: return null
        val cookie = activeCookie ?: return null
        return withContext(Dispatchers.IO) {
            runCatching {
                val encPath = URLEncoder.encode(path, "UTF-8")
                val mParam = if (!machine.isNullOrBlank()) "&machine=${URLEncoder.encode(machine, "UTF-8")}" else ""
                val req = authedRequest("$origin/api/media?path=$encPath$mParam", origin, cookie).build()
                http.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) return@use null
                    val bytes = resp.body?.bytes() ?: return@use null
                    val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
                    var sample = 1
                    while (opts.outWidth / sample > 1440 || opts.outHeight / sample > 1440) {
                        sample *= 2
                    }
                    val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sample }
                    val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOpts) ?: return@use null
                    bmp.asImageBitmap().also { mediaCache.put(key, it) }
                }
            }.getOrNull()
        }
    }

    // -----------------------------------------------------------------------
    // /api/answer, /api/dismiss, /api/close, /api/resume, /api/candidates, /api/send
    // -----------------------------------------------------------------------

    override fun answerPrompt(itemId: Int, pane: String, key: String) {
        _workspace.update { ws ->
            ws.copy(
                livePrompts = ws.livePrompts.filterNot { it.id == itemId },
                agents = ws.agents.map { a ->
                    if (a.id == pane) a.copy(status = "working", peekQuestion = null, pulse = a.pulse + 1) else a
                },
            )
        }
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        scope.launch {
            val payload = JSONObject().put("item", itemId).put("pane", pane).put("key", key)
            postJson("$origin/api/answer", origin, cookie, payload)
            fetchStateHttp(origin, cookie)
        }
    }

    override fun dismissPrompt(itemId: Int) {
        _workspace.update { ws ->
            ws.copy(
                livePrompts = ws.livePrompts.filterNot { it.id == itemId },
                inboxUpdates = ws.inboxUpdates.filterNot { it.id == itemId },
            )
        }
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        scope.launch {
            postJson("$origin/api/dismiss", origin, cookie, JSONObject().put("item", itemId))
            fetchStateHttp(origin, cookie)
        }
    }

    override fun dismissAllUpdates() {
        val ids = _workspace.value.inboxUpdates.map { it.id }
        if (ids.isEmpty()) return
        _workspace.update { it.copy(inboxUpdates = emptyList()) }
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        scope.launch {
            ids.forEach { id ->
                postJson("$origin/api/dismiss", origin, cookie, JSONObject().put("item", id))
            }
            fetchStateHttp(origin, cookie)
        }
    }

    override fun focusAgentOnMac(pane: String) {
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        scope.launch {
            val res = postJson("$origin/api/focus", origin, cookie, JSONObject().put("pane", pane))
            if (res?.optBoolean("ok") == true) showToast("Shown on Mac")
        }
    }

    override fun closeAgent(pane: String) {
        _workspace.update { ws -> ws.copy(agents = ws.agents.filterNot { it.id == pane }) }
        if (activeTermPane == pane) detachTerminal()
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        scope.launch {
            val res = postJson("$origin/api/close", origin, cookie, JSONObject().put("pane", pane))
            if (res?.optBoolean("ok") == true) showToast("Session closed")
            fetchStateHttp(origin, cookie)
        }
    }

    override fun resumeStopped(pane: String) {
        val stopped = _workspace.value.stopped.firstOrNull { it.pane == pane }
        if (stopped == null) {
            showToast("Session metadata unavailable")
            return
        }
        val mode = if (stopped.session.isBlank()) "continue" else ""
        resumeSession(
            cwd = stopped.cwd,
            kind = stopped.harness,
            profile = stopped.profile,
            sessionId = stopped.session,
            mode = mode,
        )
    }

    override fun fetchProfiles() {
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        _workspace.update { it.copy(profilesLoading = true, profilesError = null) }
        scope.launch {
            runCatching {
                http.newCall(authedRequest("$origin/api/profiles", origin, cookie).build()).execute().use { resp ->
                    if (!resp.isSuccessful) throw IllegalStateException("HTTP ${resp.code}")
                    val json = JSONObject(resp.body?.string().orEmpty())
                    if (!json.optBoolean("ok", false)) throw IllegalStateException("Profiles unavailable")
                    val arr = json.optJSONArray("profiles") ?: JSONArray()
                    val parsed = buildList {
                        for (i in 0 until arr.length()) {
                            val obj = arr.optJSONObject(i) ?: continue
                            val name = obj.optString("name")
                            if (name.isBlank()) continue
                            val harness = name.substringBefore('[').lowercase()
                            val profileTag = Regex("""\[([^\]]+)]""").find(name)?.groupValues?.getOrNull(1).orEmpty()
                            val usage = obj.optJSONObject("usage")
                            val status = obj.optJSONObject("status")
                            val winArr = usage?.optJSONArray("windows") ?: JSONArray()
                            val windows = buildList {
                                for (j in 0 until winArr.length()) {
                                    val w = winArr.optJSONObject(j) ?: continue
                                    add(
                                        ProfileWindowModel(
                                            label = w.optString("label"),
                                            percent = w.optDouble("percent", 0.0).toInt().coerceIn(0, 100),
                                            resetsAtMs = if (w.has("resetsAt") && !w.isNull("resetsAt")) w.optLong("resetsAt") else null,
                                        ),
                                    )
                                }
                            }
                            fun strList(o: JSONObject?, k: String): List<String> {
                                val a = o?.optJSONArray(k) ?: return emptyList()
                                return buildList {
                                    for (idx in 0 until a.length()) {
                                        a.optString(idx).takeIf { it.isNotBlank() }?.let(::add)
                                    }
                                }
                            }
                            add(
                                ProfileModel(
                                    name = name,
                                    harness = harness,
                                    profileTag = profileTag,
                                    isDefault = obj.optBoolean("isDefault", false),
                                    plan = usage?.optString("plan")?.takeIf { it.isNotBlank() && it != "null" },
                                    usageAtMs = usage?.takeIf { it.has("at") && !it.isNull("at") }?.optLong("at"),
                                    usageStale = usage?.optBoolean("stale", false) ?: false,
                                    windows = windows,
                                    refreshOwner = status?.optString("owner")?.takeIf { it.isNotBlank() && it != "null" },
                                    tokenExpiresMs = status?.takeIf { it.has("expires") && !it.isNull("expires") }?.optLong("expires"),
                                    warning = status?.optBoolean("warning", false) ?: false,
                                    currentMachines = strList(status, "current"),
                                    behindMachines = strList(status, "behind"),
                                ),
                            )
                        }
                    }
                    _workspace.update { it.copy(profiles = parsed, profilesLoading = false, profilesError = null) }
                }
            }.onFailure { err ->
                _workspace.update {
                    it.copy(
                        profilesLoading = false,
                        profilesError = err.message ?: "Couldn't refresh profiles",
                    )
                }
            }
        }
    }

    override fun fetchConfig() {
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        scope.launch { fetchConfigHttp(origin, cookie) }
    }

    private fun fetchConfigHttp(origin: String, cookie: String) {
        runCatching {
            http.newCall(authedRequest("$origin/api/config", origin, cookie).build()).execute().use { resp ->
                if (!resp.isSuccessful) return
                val json = JSONObject(resp.body?.string().orEmpty())
                if (!json.optBoolean("ok", true)) return
                val choicesArr = json.optJSONArray("choices") ?: JSONArray()
                val choices = buildList {
                    for (i in 0 until choicesArr.length()) {
                        choicesArr.optString(i).takeIf { it.isNotBlank() }?.let(::add)
                    }
                }
                val machinesArr = json.optJSONArray("machines") ?: JSONArray()
                val machines = buildList {
                    for (i in 0 until machinesArr.length()) {
                        machinesArr.optString(i).takeIf { it.isNotBlank() }?.let(::add)
                    }
                }
                val dflt = json.optString("harness").ifBlank { "claude" }
                _workspace.update {
                    it.copy(
                        harnessChoices = if (choices.isNotEmpty()) choices else it.harnessChoices,
                        defaultHarness = dflt,
                        knownMachines = machines,
                    )
                }
            }
        }
    }

    override fun fetchFolders(query: String, machine: String) {
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        _workspace.update { it.copy(foldersLoading = true) }
        scope.launch {
            runCatching {
                val encQ = URLEncoder.encode(query, "UTF-8")
                val mParam = if (machine.isNotBlank()) "&machine=${URLEncoder.encode(machine, "UTF-8")}" else ""
                http.newCall(authedRequest("$origin/api/folders?q=$encQ$mParam", origin, cookie).build()).execute().use { resp ->
                    if (!resp.isSuccessful) return@use
                    val json = JSONObject(resp.body?.string().orEmpty())
                    val arr = json.optJSONArray("folders") ?: JSONArray()
                    val list = buildList {
                        for (i in 0 until arr.length()) {
                            val f = arr.optJSONObject(i) ?: continue
                            val path = f.optString("path")
                            if (path.isBlank()) continue
                            add(
                                FolderModel(
                                    path = path,
                                    shortPath = f.optString("short").ifBlank { path },
                                    name = f.optString("name").ifBlank { path.substringAfter(':').trimEnd('/').substringAfterLast('/', path) },
                                    branch = f.optString("branch"),
                                ),
                            )
                        }
                    }
                    _workspace.update { it.copy(folders = list, foldersLoading = false) }
                }
            }.onFailure {
                _workspace.update { it.copy(foldersLoading = false) }
            }
        }
    }

    override fun fetchRecentSessions(query: String) {
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        scope.launch {
            fetchStoppedHttp(origin, cookie)
            runCatching {
                val encQ = URLEncoder.encode(query, "UTF-8")
                http.newCall(authedRequest("$origin/api/sessions?q=$encQ", origin, cookie).build()).execute().use { resp ->
                    if (!resp.isSuccessful) return@use
                    val json = JSONObject(resp.body?.string().orEmpty())
                    val arr = json.optJSONArray("sessions") ?: JSONArray()
                    val list = buildList {
                        for (i in 0 until arr.length()) {
                            val s = arr.optJSONObject(i) ?: continue
                            val id = s.optString("id")
                            if (id.isBlank()) continue
                            add(
                                RecentSessionModel(
                                    id = id,
                                    harness = s.optString("agent", s.optString("kind")),
                                    profile = s.optString("profile").takeIf { it.isNotBlank() && it != "null" },
                                    cwd = s.optString("cwd"),
                                    title = s.optString("title"),
                                    last = s.optString("last"),
                                    ageHours = s.optInt("ageHours", 0),
                                    state = s.optString("state"),
                                ),
                            )
                        }
                    }
                    _workspace.update { it.copy(recentSessions = list) }
                }
            }
        }
    }

    override fun spawnSession(
        cwd: String,
        kind: String,
        profile: String?,
        prompt: String,
        onPaneReady: (String) -> Unit,
    ) {
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        scope.launch {
            showToast("Starting $kind…")
            val body = JSONObject()
                .put("cwd", cwd)
                .put("kind", kind)
                .put("text", prompt.trim())
            if (!profile.isNullOrBlank()) body.put("profile", profile)
            val res = postJson("$origin/api/spawn", origin, cookie, body)
            val pane = res?.optString("pane")?.takeIf { it.isNotBlank() }
            if (res?.optBoolean("ok") == true) {
                fetchStateHttp(origin, cookie)
                if (pane != null) {
                    selectAgentPane(pane)
                    withContext(Dispatchers.Main) { onPaneReady(pane) }
                }
            } else {
                showToast(res?.optString("error")?.takeIf { it.isNotBlank() } ?: "Could not start session")
            }
        }
    }

    override fun resumeSession(
        cwd: String,
        kind: String,
        profile: String?,
        sessionId: String,
        mode: String,
        prompt: String,
        onPaneReady: (String) -> Unit,
    ) {
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        scope.launch {
            showToast("Resuming session…")
            val body = JSONObject()
                .put("cwd", cwd)
                .put("kind", kind)
            if (sessionId.isNotBlank()) body.put("session", sessionId)
            if (mode.isNotBlank()) body.put("mode", mode)
            if (!profile.isNullOrBlank()) body.put("profile", profile)
            if (prompt.isNotBlank()) body.put("text", prompt.trim())
            val res = postJson("$origin/api/resume", origin, cookie, body)
            val pane = res?.optString("pane")?.takeIf { it.isNotBlank() }
            if (res?.optBoolean("ok") == true) {
                fetchStateHttp(origin, cookie)
                fetchStoppedHttp(origin, cookie)
                if (pane != null) {
                    selectAgentPane(pane)
                    withContext(Dispatchers.Main) { onPaneReady(pane) }
                }
            } else {
                showToast(res?.optString("error")?.takeIf { it.isNotBlank() } ?: "Could not resume session")
            }
        }
    }

    override fun fetchAskCandidates(query: String) {
        val trimmed = query.trim()
        if (trimmed.isEmpty()) {
            clearAskCandidates()
            return
        }
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        _workspace.update { it.copy(askRouting = true) }
        scope.launch {
            val res = postJson("$origin/api/candidates", origin, cookie, JSONObject().put("text", trimmed))
            val ranked = res?.optJSONArray("ranked") ?: JSONArray()
            val cands = buildList {
                for (i in 0 until ranked.length()) {
                    val c = ranked.optJSONObject(i) ?: continue
                    val act = c.optJSONObject("action") ?: JSONObject()
                    val prob = c.optDouble("p", c.optDouble("score", 0.0))
                    val pct = if (prob <= 1.0) (prob * 100).toInt() else prob.toInt()
                    add(
                        AskCandidateModel(
                            id = c.optString("id", "cand-$i"),
                            label = c.optString("label").ifBlank { act.optString("pane").ifBlank { act.optString("cwd") } },
                            detail = c.optString("detail", c.optString("sub")),
                            scorePct = pct.coerceIn(0, 100),
                            actionType = act.optString("type", "send"),
                            pane = act.optString("pane").takeIf { it.isNotBlank() },
                            cwd = act.optString("cwd").takeIf { it.isNotBlank() },
                            kind = act.optString("kind").takeIf { it.isNotBlank() },
                            profile = act.optString("profile").takeIf { it.isNotBlank() },
                            session = act.optString("session").takeIf { it.isNotBlank() },
                        ),
                    )
                }
            }
            _workspace.update { it.copy(askRouting = false, askCandidates = cands) }
        }
    }

    override fun sendAskQuery(prompt: String, candidate: AskCandidateModel?) {
        val trimmed = prompt.trim()
        if (trimmed.isEmpty()) return
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        _workspace.update { it.copy(askRouting = true, lastRouteNote = "Routing…") }
        scope.launch {
            val chosen = candidate ?: run {
                val res = postJson("$origin/api/candidates", origin, cookie, JSONObject().put("text", trimmed))
                val first = res?.optJSONArray("ranked")?.optJSONObject(0)
                val act = first?.optJSONObject("action")
                if (first != null && act != null) {
                    AskCandidateModel(
                        id = first.optString("id", "top"),
                        label = first.optString("label"),
                        detail = first.optString("detail"),
                        scorePct = 100,
                        actionType = act.optString("type", "send"),
                        pane = act.optString("pane").takeIf { it.isNotBlank() },
                        cwd = act.optString("cwd").takeIf { it.isNotBlank() },
                        kind = act.optString("kind").takeIf { it.isNotBlank() },
                        profile = act.optString("profile").takeIf { it.isNotBlank() },
                        session = act.optString("session").takeIf { it.isNotBlank() },
                    )
                } else null
            }

            val ok = when {
                chosen?.actionType == "spawn" && !chosen.cwd.isNullOrBlank() -> {
                    val body = JSONObject().put("cwd", chosen.cwd).put("text", trimmed)
                    if (!chosen.kind.isNullOrBlank()) body.put("kind", chosen.kind)
                    if (!chosen.profile.isNullOrBlank()) body.put("profile", chosen.profile)
                    postJson("$origin/api/spawn", origin, cookie, body)?.optBoolean("ok") == true
                }
                chosen?.actionType == "resume" && !chosen.session.isNullOrBlank() -> {
                    val body = JSONObject().put("session", chosen.session).put("text", trimmed)
                    if (!chosen.cwd.isNullOrBlank()) body.put("cwd", chosen.cwd)
                    if (!chosen.kind.isNullOrBlank()) body.put("kind", chosen.kind)
                    postJson("$origin/api/resume", origin, cookie, body)?.optBoolean("ok") == true
                }
                !chosen?.pane.isNullOrBlank() -> {
                    postJson("$origin/api/send", origin, cookie, JSONObject().put("pane", chosen!!.pane).put("text", trimmed))
                        ?.optBoolean("ok") == true
                }
                else -> {
                    val fallbackPane = _workspace.value.selectedPaneId ?: _workspace.value.agents.firstOrNull()?.id
                    if (fallbackPane != null) {
                        postJson("$origin/api/send", origin, cookie, JSONObject().put("pane", fallbackPane).put("text", trimmed))
                            ?.optBoolean("ok") == true
                    } else false
                }
            }
            _workspace.update {
                it.copy(
                    askRouting = false,
                    askCandidates = emptyList(),
                    lastRouteNote = if (ok) "Sent to ${chosen?.label ?: "agent"}" else "Could not route prompt",
                )
            }
            fetchStateHttp(origin, cookie)
        }
    }

    override fun clearAskCandidates() {
        _workspace.update { it.copy(askCandidates = emptyList()) }
    }

    // -----------------------------------------------------------------------
    // /api/desktops, /api/desktops/launch, /api/desktops/start, /api/desktops/stop
    // -----------------------------------------------------------------------

    private fun fetchDesktops(origin: String, cookie: String) {
        runCatching {
            http.newCall(authedRequest("$origin/api/desktops", origin, cookie).build()).execute().use { resp ->
                if (!resp.isSuccessful) return
                val json = JSONObject(resp.body?.string().orEmpty())
                val arr = json.optJSONArray("desktops") ?: json.optJSONArray("machines") ?: JSONArray()
                val list = buildList {
                    for (i in 0 until arr.length()) {
                        val d = arr.optJSONObject(i) ?: continue
                        val id = d.optString("id")
                        if (id.isBlank()) continue
                        add(
                            DesktopMachineModel(
                                id = id,
                                name = d.optString("name", id),
                                local = d.optBoolean("local", false),
                                online = d.optBoolean("online", true),
                                host = d.optString("host").takeIf { it.isNotBlank() && it != "null" },
                                os = d.optString("os").takeIf { it.isNotBlank() && it != "null" },
                                model = d.optString("model").takeIf { it.isNotBlank() && it != "null" },
                                phase = d.optString("phase", "stopped"),
                                viewers = d.optInt("viewers", 0),
                                voxlInstalled = d.optBoolean("voxlInstalled", true),
                                voxlVersion = d.optString("voxlVersion").takeIf { it.isNotBlank() && it != "null" },
                                error = d.optString("error").takeIf { it.isNotBlank() && it != "null" },
                                url = d.optString("url").takeIf { it.isNotBlank() && it != "null" },
                                directUrl = d.optString("directUrl").takeIf { it.isNotBlank() && it != "null" },
                            ),
                        )
                    }
                }
                _workspace.update { it.copy(desktops = list) }
            }
        }
    }

    override fun startAndConnectDesktop(machineId: String, machineName: String) {
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        _workspace.update { it.copy(startingDesktopIds = it.startingDesktopIds + machineId) }
        scope.launch {
            try {
                // Direct-first for remote Macs (same as web/app.js)
                if (machineId != "this-mac") {
                    val launch = postJson("$origin/api/desktops/launch", origin, cookie, JSONObject().put("machine", machineId))
                    val directUrl = launch?.optString("url")?.takeIf { it.isNotBlank() }
                    if (launch?.optBoolean("ok") == true && launch.optString("mode") == "direct" && directUrl != null) {
                        _workspace.update {
                            it.copy(
                                startingDesktopIds = it.startingDesktopIds - machineId,
                                activeDesktopUrl = directUrl,
                                activeDesktopName = machineName,
                                activeDesktopMachineId = machineId,
                            )
                        }
                        fetchDesktops(origin, cookie)
                        return@launch
                    }
                }
                val res = postJson("$origin/api/desktops/start", origin, cookie, JSONObject().put("machine", machineId))
                fetchDesktops(origin, cookie)
                if (res?.optBoolean("ok") == true) {
                    val id = res.optString("machine").ifBlank { machineId }
                    val encId = URLEncoder.encode(id, "UTF-8")
                    _workspace.update {
                        it.copy(
                            startingDesktopIds = it.startingDesktopIds - machineId,
                            activeDesktopUrl = "$origin/desktop/$encId/",
                            activeDesktopName = machineName,
                            activeDesktopMachineId = id,
                        )
                    }
                } else {
                    _workspace.update {
                        it.copy(
                            startingDesktopIds = it.startingDesktopIds - machineId,
                            toastMessage = res?.optString("error")?.takeIf { e -> e.isNotBlank() } ?: "Could not start desktop stream",
                        )
                    }
                }
            } catch (t: Throwable) {
                _workspace.update {
                    it.copy(
                        startingDesktopIds = it.startingDesktopIds - machineId,
                        toastMessage = "Could not start stream: ${t.message}",
                    )
                }
            }
        }
    }

    override fun stopDesktop(machineId: String) {
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        scope.launch {
            postJson("$origin/api/desktops/stop", origin, cookie, JSONObject().put("machine", machineId))
            _workspace.update {
                if (it.activeDesktopMachineId == machineId) {
                    it.copy(activeDesktopUrl = null, activeDesktopName = null, activeDesktopMachineId = null)
                } else it
            }
            fetchDesktops(origin, cookie)
            showToast("Desktop stream stopped")
        }
    }

    override fun closeActiveDesktop() {
        _workspace.update { it.copy(activeDesktopUrl = null, activeDesktopName = null, activeDesktopMachineId = null) }
    }

    override fun addCustomShortcut(shortcut: ShortcutSpec) {
        _workspace.update { ws -> ws.copy(customShortcuts = ws.customShortcuts + shortcut) }
    }

    override fun clearToast() {
        _workspace.update { it.copy(toastMessage = null) }
    }

    private fun showToast(msg: String) {
        _workspace.update { it.copy(toastMessage = msg) }
    }

    private fun postJson(url: String, origin: String, cookie: String, body: JSONObject): JSONObject? =
        runCatching {
            val req = authedRequest(url, origin, cookie)
                .post(body.toString().toRequestBody(JSON_MEDIA_TYPE))
                .build()
            http.newCall(req).execute().use { resp ->
                val raw = resp.body?.string().orEmpty()
                if (raw.isBlank()) JSONObject().put("ok", resp.isSuccessful)
                else JSONObject(raw)
            }
        }.getOrNull()

    // -----------------------------------------------------------------------
    // Rust vt100 TerminalGridSnapshot -> Compose TerminalLine / AnsiSpan
    // -----------------------------------------------------------------------

    private fun convertRustGridToLines(snap: RustTerminalGridSnapshot): List<TerminalLine> {
        return snap.lines.map { row ->
            val spans = mutableListOf<AnsiSpan>()
            val buf = StringBuilder()
            var curFg: Color? = null
            var curBg: Color? = null
            var curBold = false
            var curDim = false
            var curUnderline = false

            fun flush() {
                if (buf.isNotEmpty()) {
                    spans.add(AnsiSpan(buf.toString(), curFg, curBg, curBold, curDim, curUnderline))
                    buf.setLength(0)
                }
            }

            for (cell in row.cells) {
                if (cell.wideContinuation) continue
                val fg = if (cell.inverse) resolveTerminalColor(cell.bg, isBg = true) ?: Color(0xFF0E1017)
                else resolveTerminalColor(cell.fg, isBg = false)
                val bg = if (cell.inverse) resolveTerminalColor(cell.fg, isBg = false) ?: Color(0xFFE5E8F0)
                else resolveTerminalColor(cell.bg, isBg = true)

                if (fg != curFg || bg != curBg || cell.bold != curBold || cell.dim != curDim || cell.underline != curUnderline) {
                    flush()
                    curFg = fg
                    curBg = bg
                    curBold = cell.bold
                    curDim = cell.dim
                    curUnderline = cell.underline
                }
                buf.append(cell.text.ifEmpty { " " })
            }
            flush()
            // Trim trailing unstyled spaces for crisp performance
            while (spans.isNotEmpty()) {
                val last = spans.last()
                if (last.bg == null && !last.underline && last.text.isBlank()) {
                    spans.removeAt(spans.lastIndex)
                } else {
                    if (last.bg == null && !last.underline) {
                        spans[spans.lastIndex] = last.copy(text = last.text.trimEnd())
                    }
                    break
                }
            }
            TerminalLine(id = row.row.toInt(), spans = spans)
        }
    }

    private fun resolveTerminalColor(c: TerminalColor, isBg: Boolean): Color? = when (c.kind) {
        TerminalColorKind.DEFAULT -> null
        TerminalColorKind.RGB -> Color(c.r.toInt() and 0xFF, c.g.toInt() and 0xFF, c.b.toInt() and 0xFF)
        TerminalColorKind.INDEXED -> ansi256Color(c.index.toInt() and 0xFF)
    }

    companion object {
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
        private val ANSI_ESCAPE_REGEX = Regex("""\u001B\[[0-9;?]*[ -/]*[@-~]|\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)""")

        private val ANSI_16 = intArrayOf(
            0xFF15161E.toInt(), 0xFFF7768E.toInt(), 0xFF9ECE6A.toInt(), 0xFFE0AF68.toInt(),
            0xFF7AA2F7.toInt(), 0xFFBB9AF7.toInt(), 0xFF7DCFFF.toInt(), 0xFFA9B1D6.toInt(),
            0xFF414868.toInt(), 0xFFF7768E.toInt(), 0xFF9ECE6A.toInt(), 0xFFE0AF68.toInt(),
            0xFF7AA2F7.toInt(), 0xFFBB9AF7.toInt(), 0xFF7DCFFF.toInt(), 0xFFC0CAF5.toInt(),
        )

        private fun ansi256Color(idx: Int): Color = when {
            idx < 16 -> Color(ANSI_16[idx])
            idx < 232 -> {
                val n = idx - 16
                val r = (n / 36) * 51
                val g = ((n / 6) % 6) * 51
                val b = (n % 6) * 51
                Color(r, g, b)
            }
            else -> {
                val gray = 8 + (idx - 232) * 10
                Color(gray, gray, gray)
            }
        }

        internal fun formatRelativeTime(diffMs: Long): String {
            val sec = (diffMs / 1000L).coerceAtLeast(0L)
            return when {
                sec < 60 -> "just now"
                sec < 3600 -> "${sec / 60}m ago"
                sec < 86400 -> "${sec / 3600}h ago"
                else -> "${sec / 86400}d ago"
            }
        }
    }
}
