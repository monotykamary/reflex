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
import uniffi.reflex_wire.MeniscusRgba
import uniffi.reflex_wire.MeniscusTokens
import uniffi.reflex_wire.ModifierKind
import uniffi.reflex_wire.ModifierSnapshot
import uniffi.reflex_wire.RemoteControlSnapshot
import uniffi.reflex_wire.TerminalColor
import uniffi.reflex_wire.TerminalColorKind
import uniffi.reflex_wire.TerminalGridSnapshot as RustTerminalGridSnapshot
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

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
// Real Wire Models (1:1 with daemon/native/src/wire.rs & Frontend TSX)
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
data class GroupedProfileLimit(
    val group: String,
    val entries: List<Pair<String, ProfileWindowModel>>,
)

/** Exact port of `groupLimits()` from `frontend/src/Profiles.tsx`. */
fun groupProfileLimits(windows: List<ProfileWindowModel>): List<GroupedProfileLimit> {
    val groups = LinkedHashMap<String, MutableList<Pair<String, ProfileWindowModel>>>()
    val periods = setOf("Week", "5h", "5 hours")
    for (limit in windows) {
        val parts = limit.label.split(" · ").map { it.trim() }.filter { it.isNotEmpty() }
        val period = parts.firstOrNull { it in periods }
        val group = parts.filter { it != period }.joinToString(" · ").ifBlank { "All models" }
        val span = when (period) {
            "5 hours" -> "5h"
            null -> ""
            else -> period
        }
        groups.getOrPut(group) { mutableListOf() }.add(span to limit)
    }
    return groups.entries.map { (g, list) -> GroupedProfileLimit(g, list) }
}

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
    val id: String,
    val name: String,
    val title: String,
    val harness: String,
    val profile: String? = null,
    val cwd: String = "",
    val repo: String = "",
    val status: String = "idle",
    val parent: String? = null,
    val remoteHost: String? = null,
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
    val mediaPath: String? = null,
    val mediaIndex: Int? = null,
    val images: List<String> = emptyList(),
)

@Immutable
data class FeedItemModel(
    val id: String,
    val kind: String, // ask | decision | update | discovery | review | blocker | handoff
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

    val docFiles: List<FeedMediaModel>
        get() = media.filter { it.kind == "file" }

    val videoPath: String?
        get() = media.firstOrNull { it.kind == "video" }?.path

    val firstImage: FeedMediaModel?
        get() = media.firstOrNull { it.kind == "image" }

    val isActionableAsk: Boolean
        get() = (needsAnswer || kind == "ask" || kind == "decision" || kind == "blocker") && status == "open"
}

@Immutable
data class DesktopCuaModel(
    val id: String,
    val state: String, // pending | active | paused
    val controller: String,
    val existingProfile: Boolean = false,
    val observe: Boolean = false,
    val tool: String = "",
    val busy: Boolean = false,
)

@Immutable
data class DesktopQualitySettings(
    val profile: String = "sharp",
    val preset: String = "superfast",
    val crf: Int = 22,
    val paintoverCrf: Int = 14,
    val paintoverBurst: Int = 2,
    val paintoverDelayMs: Int = 200,
    val minKbps: Int = 2000,
    val maxKbps: Int = 12000,
    val framerate: Int = 60,
    val showStats: Boolean = false,
    val audioEnabled: Boolean = true,
    val audioBitrate: Int = 128000,
    val audioBuffer: String = "adaptive",
    val enableResize: Boolean = true,
    val enableClipboard: String = "true",
    val maxCapturePixels: Int = 3686400,
    val captureScale: Double = 0.0,
    val adaptiveThreads: Boolean = true,
    val showCursor: Boolean = true,
    val args: List<String> = emptyList(),
)

@Immutable
data class DesktopMachineModel(
    val id: String,
    val name: String,
    val local: Boolean = false,
    val online: Boolean = true,
    val host: String? = null,
    val os: String? = null,
    val model: String? = null,
    val phase: String = "stopped", // running | starting | stopped | backoff
    val viewers: Int = 0,
    val readOnly: Boolean = false,
    val voxlInstalled: Boolean = true,
    val voxlVersion: String? = null,
    val error: String? = null,
    val errorCode: String? = null,
    val accessibilityWarning: Boolean = false,
    val micDevice: String? = null,
    val micMissingLoopback: Boolean = false,
    val url: String? = null,
    val directUrl: String? = null,
    val cua: DesktopCuaModel? = null,
    val fps: Int? = null,
)

@Immutable
data class UploadedAttachment(
    val path: String,
    val name: String,
    val preview: ImageBitmap? = null,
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

sealed interface AnsiCellColor {
    data object Default : AnsiCellColor
    data class Indexed(val index: Int) : AnsiCellColor
    data class Rgb(val color: Color) : AnsiCellColor
}

@Immutable
data class AnsiSpan(
    val text: String,
    val fg: AnsiCellColor = AnsiCellColor.Default,
    val bg: AnsiCellColor = AnsiCellColor.Default,
    val bold: Boolean = false,
    val dim: Boolean = false,
    val underline: Boolean = false,
    val inverse: Boolean = false,
    val cells: Int = text.length,
)

@Immutable
data class TerminalLine(
    val id: Int,
    val spans: List<AnsiSpan>,
)

@Immutable
data class TerminalEchoOverlay(
    val row: Int,
    val col: Int,
    val text: String,
    val clearCols: Int,
    val showCaret: Boolean,
    val bgHex: String?,
    val suppressed: Boolean,
)

@Immutable
data class TerminalUrlLink(
    val row: Int,
    val startCol: Int,
    val endCol: Int,
    val url: String,
)

@Immutable
data class TerminalGridSnapshot(
    val paneId: String = "",
    val paneTitle: String = "",
    val harness: String = "",
    val connected: Boolean = false,
    val connecting: Boolean = false,
    val owns: Boolean = false,
    val observingOther: Boolean = false,
    val inReplay: Boolean = false,
    val macOpen: Boolean = false,
    val ptyCols: Int = 80,
    val ptyRows: Int = 24,
    val cols: Int = 80,
    val rows: Int = 24,
    val scrollbackLen: Int = 0,
    val scrollOffset: Int = 0,
    val lines: List<TerminalLine> = emptyList(),
    val urls: List<TerminalUrlLink> = emptyList(),
    val cursorRow: Int = 0,
    val cursorCol: Int = 0,
    val cursorVisible: Boolean = true,
    val alternateScreen: Boolean = false,
    val echoOverlay: TerminalEchoOverlay? = null,
    val kittyFlags: Int = 0,
) {
    val ownerLabel: String
        get() = when {
            owns -> "phone"
            observingOther || macOpen -> "other"
            else -> ""
        }
}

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
    val feedOpen: Int? = null,
    val livePrompts: List<PeekQuestion> = emptyList(),
    val inboxUpdates: List<InboxUpdateModel> = emptyList(),
    val stopped: List<StoppedSessionModel> = emptyList(),
    val recentSessions: List<RecentSessionModel> = emptyList(),
    val folders: List<FolderModel> = emptyList(),
    val foldersLoading: Boolean = false,
    val harnessChoices: List<String> = listOf("claude", "codex", "agy", "pi", "opencode", "amp"),
    val defaultHarness: String = "claude",
    val decisionImagesAvailable: Boolean = true,
    val knownMachines: List<String> = emptyList(),
    val profiles: List<ProfileModel> = emptyList(),
    val profilesLoading: Boolean = false,
    val profilesError: String? = null,
    val desktops: List<DesktopMachineModel> = emptyList(),
    val desktopQuality: DesktopQualitySettings? = null,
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
    fun scrollTerminalRows(rows: Int)
    fun setTerminalScrollOffset(offset: Int)
    fun setOptimisticEchoEnabled(enabled: Boolean)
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
    fun fetchAskCandidates(query: String, images: List<String> = emptyList(), machine: String? = null)
    fun sendAskQuery(
        prompt: String,
        candidate: AskCandidateModel? = null,
        images: List<String> = emptyList(),
        machine: String? = null,
    )
    fun clearAskCandidates()
    fun markFeedRead(id: String)
    fun replyFeed(
        id: String,
        text: String,
        choiceKey: String? = null,
        images: List<String> = emptyList(),
        mediaPath: String? = null,
        mediaDisplayPath: String? = null,
        mediaIndex: Int? = null,
        mediaCount: Int? = null,
    )
    fun openFeedAuthor(postId: String, onPaneReady: (String) -> Unit)
    fun startAndConnectDesktop(
        machineId: String,
        machineName: String,
        readOnly: Boolean = false,
        takeoverId: String = "",
    )
    fun stopDesktop(machineId: String)
    fun openDesktopPermissions(machineId: String, pane: String)
    fun controlDesktopCua(machineId: String, cuaId: String, action: String)
    fun updateDesktopSettings(patch: Map<String, Any>)
    fun closeActiveDesktop()
    fun addCustomShortcut(shortcut: ShortcutSpec)
    fun clearToast()
    suspend fun uploadImage(name: String, dataUrl: String): String?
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
            ShortcutSpec("cl-esc", "Esc", "Esc", listOf("\u001b")),
            ShortcutSpec("shift-left", "⇧←", "⇧←", listOf("\u001b[1;2D")),
            ShortcutSpec("cl-shifttab", "⇧Tab", "⇧Tab", listOf("\u001b[Z")),
            ShortcutSpec("cl-ctrlc", "⌃C", "⌃C", listOf("\u0003")),
            ShortcutSpec("cl-ctrld", "⌃D", "⌃D", listOf("\u0004")),
            ShortcutSpec("cl-clear", "/clear", "/clear", listOf("/clear\r")),
            ShortcutSpec("cl-git", "git status", "git status", listOf("git status\r")),
        ),
    )

    val all: List<MacAppContext> = listOf(claude)

    fun byId(bundleId: String): MacAppContext =
        all.firstOrNull { it.bundleId == bundleId } ?: claude
}

// ---------------------------------------------------------------------------
// Production ReflexCoreBridge: 100% Live Server Data + Live Rust UniFFI Core
// ---------------------------------------------------------------------------

class DefaultReflexCoreBridge(private val prefs: android.content.SharedPreferences? = null) : ReflexCoreBridge {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val http = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(25, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private val rustLock = Any()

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
    @Volatile private var optimisticEchoPref: Boolean = true

    private var stateWs: WebSocket? = null
    private var stateReconnectJob: Job? = null
    private var pollJob: Job? = null

    private var termWs: WebSocket? = null
    private var echoTickJob: Job? = null
    private var activeTermPane: String? = null
    private var termCols: Int = 64
    private var termRows: Int = 28

    private val mediaCache = object : LruCache<String, ImageBitmap>(32) {}

    private val _workspace = MutableStateFlow(
        WorkspaceSnapshot(
            customShortcuts = loadShortcuts(),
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

    // UniFFI Rust helpers (for unit tests + KeyDeck + Terminal)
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
                    feedOpen = null,
                    livePrompts = emptyList(),
                    inboxUpdates = emptyList(),
                    stopped = emptyList(),
                    recentSessions = emptyList(),
                    folders = emptyList(),
                    profiles = emptyList(),
                    desktops = emptyList(),
                    desktopQuality = null,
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
            fetchDesktopSettingsHttp(origin, cookie)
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
                feedOpen = json.optJSONObject("feed")?.optInt("open", -1)?.takeIf { it >= 0 },
                livePrompts = sortedPrompts,
                inboxUpdates = sortedUpdates,
                selectedPaneId = keepPane,
            )
        }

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
    // /ws/term Live PTY Streaming — 100% Wired Through Rust TerminalSessionHandle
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
                    val fresh = TerminalSessionHandle.newOffline(
                        pane = paneId,
                        cols = termCols.coerceIn(24, 240).toUShort(),
                        rows = termRows.coerceIn(10, 120).toUShort(),
                        isRemote = true,
                    )
                    fresh.setOptimisticEchoEnabled(optimisticEchoPref)
                    handles.terminalSession = fresh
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
            ptyCols = termCols,
            ptyRows = termRows,
            lines = emptyList(),
        )

        if (origin.isNullOrBlank() || cookie.isNullOrBlank()) return

        // Periodic 250ms echo watchdog ticker so stale unconfirmed predictions expire cleanly
        echoTickJob = scope.launch {
            while (isActive) {
                delay(250)
                if (_terminal.value.echoOverlay != null) {
                    val snap = synchronized(rustLock) {
                        rust?.let { handles ->
                            runCatching {
                                handles.terminalSession.tickEcho(System.currentTimeMillis().toULong())
                            }.getOrNull()
                        }
                    }
                    if (snap != null) publishRustTerminalSnapshot(snap, connected = termWs != null)
                }
            }
        }

        val encodedPane = URLEncoder.encode(paneId, "UTF-8")
        val path = "/ws/term?pane=$encodedPane&cols=$termCols&rows=$termRows&stream=v1&codec=gzip"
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
                    val nowU = System.currentTimeMillis().toULong()
                    val step = synchronized(rustLock) {
                        rust?.let { handles ->
                            runCatching { handles.terminalSession.handleBinaryFrame(raw, nowU) }.getOrNull()
                        }
                    }
                    if (step != null) {
                        step.outboundJson.forEach { out -> webSocket.send(out) }
                        publishRustTerminalSnapshot(step.snapshot, connected = true)
                    } else {
                        // Pure JVM fallback when native .so is absent
                        val text = raw.toString(Charsets.UTF_8).replace(ANSI_ESCAPE_REGEX, "")
                        val rawLines = text.split("\r\n", "\n")
                        _terminal.update { cur ->
                            val appended = rawLines.mapIndexed { idx, line ->
                                TerminalLine(cur.lines.size + idx + 1, listOf(AnsiSpan(line)))
                            }
                            cur.copy(connected = true, connecting = false, lines = (cur.lines + appended).takeLast(200))
                        }
                    }
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    if (termWs !== webSocket) return
                    val nowU = System.currentTimeMillis().toULong()
                    val step = synchronized(rustLock) {
                        rust?.let { handles ->
                            runCatching { handles.terminalSession.handleTextFrame(text, nowU) }.getOrNull()
                        }
                    }
                    if (step != null) {
                        step.outboundJson.forEach { out -> webSocket.send(out) }
                        publishRustTerminalSnapshot(step.snapshot, connected = true)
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

    private fun publishRustTerminalSnapshot(rustSnap: RustTerminalGridSnapshot, connected: Boolean) {
        val mappedLines = convertRustGridToLines(rustSnap)
        val mappedUrls = rustSnap.urls.map { u ->
            TerminalUrlLink(
                row = u.row.toInt(),
                startCol = u.startCol.toInt(),
                endCol = u.endCol.toInt(),
                url = u.url,
            )
        }
        val mappedEcho = rustSnap.echoOverlay?.let { e ->
            TerminalEchoOverlay(
                row = e.row.toInt(),
                col = e.col.toInt(),
                text = e.text,
                clearCols = e.clearCols.toInt(),
                showCaret = e.showCaret,
                bgHex = e.bgHex,
                suppressed = e.suppressed,
            )
        }
        val prevEcho = _terminal.value.echoOverlay
        if (prevEcho?.text != mappedEcho?.text || (prevEcho == null) != (mappedEcho == null)) {
            Log.i(
                "ReflexEcho",
                if (mappedEcho != null) {
                    "overlay ACTIVE row=${mappedEcho.row} col=${mappedEcho.col} text='${mappedEcho.text}' clear=${mappedEcho.clearCols}"
                } else {
                    "overlay CLEARED (reconciled) cursor=(${rustSnap.cursor.row},${rustSnap.cursor.col})"
                },
            )
        }
        val own = rustSnap.ownership
        _terminal.update { cur ->
            cur.copy(
                connected = connected,
                connecting = false,
                owns = own.owns,
                observingOther = own.observingOther,
                inReplay = own.inReplay,
                macOpen = own.macOpen,
                ptyCols = own.ptyCols.toInt(),
                ptyRows = own.ptyRows.toInt(),
                cols = rustSnap.cols.toInt(),
                rows = rustSnap.rows.toInt(),
                scrollbackLen = rustSnap.scrollbackLen.toInt(),
                scrollOffset = rustSnap.scrollOffset.toInt(),
                lines = mappedLines,
                urls = mappedUrls,
                cursorRow = rustSnap.cursor.row.toInt(),
                cursorCol = rustSnap.cursor.col.toInt(),
                cursorVisible = rustSnap.cursor.visible,
                alternateScreen = rustSnap.alternateScreen,
                echoOverlay = mappedEcho,
            )
        }
    }

    override fun detachTerminal() {
        echoTickJob?.cancel()
        echoTickJob = null
        termWs?.close(1000, "detach")
        termWs = null
        activeTermPane = null
        _terminal.update { it.copy(connected = false, connecting = false, echoOverlay = null) }
    }

    override fun resizeTerminal(cols: Int, rows: Int) {
        val c = cols.coerceIn(24, 240)
        val r = rows.coerceIn(8, 120)
        termCols = c
        termRows = r
        val ws = termWs ?: return
        val (json, snap) = synchronized(rustLock) {
            rust?.let { handles ->
                val out = runCatching {
                    handles.terminalSession.requestResizeJson(c.toUShort(), r.toUShort())
                }.getOrNull()
                out to runCatching { handles.terminalSession.snapshot() }.getOrNull()
            } ?: (null to null)
        }
        if (json != null) {
            ws.send(json)
            if (snap != null) publishRustTerminalSnapshot(snap, connected = true)
        }
    }

    override fun takeTerminalOwnership() {
        val ws = termWs ?: return
        val (json, snap) = synchronized(rustLock) {
            rust?.let { handles ->
                val out = runCatching {
                    handles.terminalSession.requestTakeoverJson(
                        termCols.coerceIn(24, 240).toUShort(),
                        termRows.coerceIn(8, 120).toUShort(),
                    )
                }.getOrNull()
                out to runCatching { handles.terminalSession.snapshot() }.getOrNull()
            } ?: (null to null)
        }
        if (json != null) {
            ws.send(json)
            if (snap != null) publishRustTerminalSnapshot(snap, connected = true)
        }
    }

    override fun releaseTerminalOwnership() {
        val ws = termWs ?: return
        val (json, snap) = synchronized(rustLock) {
            rust?.let { handles ->
                val out = runCatching { handles.terminalSession.requestReleaseJson() }.getOrNull()
                out to runCatching { handles.terminalSession.snapshot() }.getOrNull()
            } ?: (null to null)
        }
        if (json != null) {
            ws.send(json)
            if (snap != null) publishRustTerminalSnapshot(snap, connected = true)
        }
    }

    override fun scrollTerminalRows(rows: Int) {
        val grid = _terminal.value
        if (!grid.connected || grid.inReplay || rows == 0) return
        if (grid.alternateScreen || grid.scrollbackLen == 0) {
            termWs?.send(JSONObject().put("type", "scroll")
                .put("direction", if (rows > 0) "up" else "down")
                .put("lines", kotlin.math.abs(rows).coerceAtMost(8)).toString())
        } else {
            val next = (grid.scrollOffset + rows).coerceIn(0, grid.scrollbackLen)
            if (next != grid.scrollOffset) setTerminalScrollOffset(next)
        }
    }

    override fun setTerminalScrollOffset(offset: Int) {
        val clamped = offset.coerceAtLeast(0)
        val snap = synchronized(rustLock) {
            rust?.let { handles ->
                runCatching {
                    handles.terminalSession.setScrollOffset(clamped.toUInt())
                    handles.terminalSession.snapshot()
                }.getOrNull()
            }
        }
        if (snap != null) {
            publishRustTerminalSnapshot(snap, connected = termWs != null)
        } else {
            _terminal.update { it.copy(scrollOffset = clamped) }
        }
    }

    override fun setOptimisticEchoEnabled(enabled: Boolean) {
        optimisticEchoPref = enabled
        val snap = synchronized(rustLock) {
            rust?.let { handles ->
                runCatching {
                    handles.terminalSession.setOptimisticEchoEnabled(enabled)
                    handles.terminalSession.snapshot()
                }.getOrNull()
            }
        }
        if (snap != null) {
            publishRustTerminalSnapshot(snap, connected = termWs != null)
        }
    }

    override fun sendTerminalInput(bytes: String, displayEcho: String) {
        if (bytes.isEmpty()) return
        val ws = termWs
        if (ws == null) {
            activeTermPane?.let { pane ->
                val agent = _workspace.value.agents.firstOrNull { it.id == pane }
                attachTerminal(pane, agent?.displayTitle ?: pane, agent?.harness.orEmpty())
            }
            return
        }
        val nowU = System.currentTimeMillis().toULong()
        val step = synchronized(rustLock) {
            rust?.let { handles ->
                runCatching { handles.terminalSession.prepareInput(bytes, nowU) }.getOrNull()
            }
        }
        if (step != null) {
            step.outboundJson.forEach { out -> ws.send(out) }
            publishRustTerminalSnapshot(step.snapshot, connected = true)
        } else {
            ws.send(JSONObject().put("type", "input").put("data", bytes).toString())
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
    // /api/feed, /api/feed/reply, /api/feed/read, /api/feed/open, /api/media, /api/upload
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
                val overflow = json.optJSONArray("overflow")
                val retained = _feed.value.associateBy { it.id }
                _feed.value = parsed + (0 until (overflow?.length() ?: 0)).mapNotNull {
                    retained[overflow?.optString(it)]
                }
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
                val imgArr = r.optJSONArray("images") ?: JSONArray()
                val imgs = buildList {
                    for (k in 0 until imgArr.length()) {
                        imgArr.optString(k).takeIf { it.isNotBlank() }?.let(::add)
                    }
                }
                add(
                    FeedReplyModel(
                        id = r.optString("id", "r-$i"),
                        author = r.optString("author"),
                        authorLabel = r.optString("authorLabel").ifBlank { r.optString("author", "Agent") },
                        text = r.optString("body"),
                        timeAgo = formatRelativeTime(nowMs - rAt),
                        choiceKey = r.optString("choiceKey").takeIf { it.isNotBlank() && it != "null" },
                        mediaPath = r.optString("mediaPath").takeIf { it.isNotBlank() && it != "null" },
                        mediaIndex = r.takeIf { it.has("mediaIndex") && !it.isNull("mediaIndex") }?.optInt("mediaIndex"),
                        images = imgs,
                    ),
                )
            }
        }
        val readFlag = if (p.has("read") && !p.isNull("read")) p.optBoolean("read", false) else false
        val title = p.optString("title").trim()
        val body = p.optString("body")
        val opening = body.substringBefore('\n').trim().trimStart('#', '>', ' ').trim('*')
        val duplicate = p.optString("source") == "passive" &&
            (opening == title || (title.endsWith("…") && opening.startsWith(title.dropLast(1))))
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
            title = if (duplicate) "" else if (body.isEmpty()) title.substringBefore('\n') else title,
            summary = body.ifEmpty { title.substringAfter('\n', "").trim() },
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
                                images = r.images.takeIf { it.isNotEmpty() },
                                mediaPath = r.mediaPath,
                                mediaDisplayPath = null,
                                mediaIndex = r.mediaIndex?.toLong(),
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

    override fun replyFeed(
        id: String,
        text: String,
        choiceKey: String?,
        images: List<String>,
        mediaPath: String?,
        mediaDisplayPath: String?,
        mediaIndex: Int?,
        mediaCount: Int?,
    ) {
        val clean = text.trim()
        if (clean.isEmpty() && choiceKey.isNullOrBlank() && images.isEmpty()) return
        val nowMs = System.currentTimeMillis()
        val optimisticReply = FeedReplyModel(
            id = "local-$nowMs",
            author = "user",
            authorLabel = "You",
            text = clean.ifBlank { choiceKey.orEmpty() },
            timeAgo = "now",
            choiceKey = choiceKey,
            mediaPath = mediaPath,
            mediaIndex = mediaIndex,
            images = images,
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
            val payload = JSONObject()
                .put("id", id)
                .put("body", clean)
                .put("author", "user")
            if (!choiceKey.isNullOrBlank()) {
                payload.put("choiceKey", choiceKey)
                payload.put("resolve", true)
            }
            if (images.isNotEmpty()) {
                payload.put("images", JSONArray(images))
            }
            if (!mediaPath.isNullOrBlank()) payload.put("mediaPath", mediaPath)
            if (!mediaDisplayPath.isNullOrBlank()) payload.put("mediaDisplayPath", mediaDisplayPath)
            if (mediaIndex != null) payload.put("mediaIndex", mediaIndex)
            if (mediaCount != null) payload.put("mediaCount", mediaCount)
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

    override suspend fun uploadImage(name: String, dataUrl: String): String? {
        val origin = activeOrigin ?: return null
        val cookie = activeCookie ?: return null
        return withContext(Dispatchers.IO) {
            val payload = JSONObject()
                .put("name", name.ifBlank { "image.png" })
                .put("dataUrl", dataUrl)
            val res = postJson("$origin/api/upload", origin, cookie, payload)
            if (res?.optBoolean("ok") == true) {
                res.optString("path").takeIf { it.isNotBlank() }
            } else {
                showToast(res?.optString("error")?.takeIf { it.isNotBlank() } ?: "Image upload failed")
                null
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
                val decisionImages = json.optBoolean("decisionImages", true)
                _workspace.update {
                    it.copy(
                        harnessChoices = if (choices.isNotEmpty()) choices else it.harnessChoices,
                        defaultHarness = dflt,
                        decisionImagesAvailable = decisionImages,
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

    override fun fetchAskCandidates(query: String, images: List<String>, machine: String?) {
        val trimmed = query.trim()
        if (trimmed.isEmpty() && images.isEmpty()) {
            clearAskCandidates()
            return
        }
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        _workspace.update { it.copy(askRouting = true) }
        scope.launch {
            val payload = JSONObject().put("text", trimmed)
            if (images.isNotEmpty()) payload.put("images", JSONArray(images))
            if (!machine.isNullOrBlank()) payload.put("machine", machine)
            val res = postJson("$origin/api/candidates", origin, cookie, payload)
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

    override fun sendAskQuery(
        prompt: String,
        candidate: AskCandidateModel?,
        images: List<String>,
        machine: String?,
    ) {
        val trimmed = prompt.trim()
        if (trimmed.isEmpty() && images.isEmpty()) return
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        _workspace.update { it.copy(askRouting = true, lastRouteNote = "Routing…") }
        scope.launch {
            val chosen = candidate ?: run {
                val candBody = JSONObject().put("text", trimmed)
                if (images.isNotEmpty()) candBody.put("images", JSONArray(images))
                if (!machine.isNullOrBlank()) candBody.put("machine", machine)
                val res = postJson("$origin/api/candidates", origin, cookie, candBody)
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

            fun attachExtras(body: JSONObject): JSONObject {
                if (images.isNotEmpty()) body.put("images", JSONArray(images))
                if (!machine.isNullOrBlank()) body.put("machine", machine)
                return body
            }

            val ok = when {
                chosen?.actionType == "spawn" && !chosen.cwd.isNullOrBlank() -> {
                    val body = attachExtras(JSONObject().put("cwd", chosen.cwd).put("text", trimmed))
                    if (!chosen.kind.isNullOrBlank()) body.put("kind", chosen.kind)
                    if (!chosen.profile.isNullOrBlank()) body.put("profile", chosen.profile)
                    postJson("$origin/api/spawn", origin, cookie, body)?.optBoolean("ok") == true
                }
                chosen?.actionType == "resume" && !chosen.session.isNullOrBlank() -> {
                    val body = attachExtras(JSONObject().put("session", chosen.session).put("text", trimmed))
                    if (!chosen.cwd.isNullOrBlank()) body.put("cwd", chosen.cwd)
                    if (!chosen.kind.isNullOrBlank()) body.put("kind", chosen.kind)
                    postJson("$origin/api/resume", origin, cookie, body)?.optBoolean("ok") == true
                }
                !chosen?.pane.isNullOrBlank() -> {
                    val body = attachExtras(JSONObject().put("pane", chosen!!.pane).put("text", trimmed))
                    postJson("$origin/api/send", origin, cookie, body)?.optBoolean("ok") == true
                }
                else -> {
                    val fallbackPane = _workspace.value.selectedPaneId ?: _workspace.value.agents.firstOrNull()?.id
                    if (fallbackPane != null) {
                        val body = attachExtras(JSONObject().put("pane", fallbackPane).put("text", trimmed))
                        postJson("$origin/api/send", origin, cookie, body)?.optBoolean("ok") == true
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
    // /api/desktops, /launch, /start, /stop, /permissions, /control, /settings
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
                        val cuaObj = d.optJSONObject("cua")
                        val cua = cuaObj?.let { c ->
                            val cId = c.optString("id")
                            if (cId.isBlank()) null
                            else DesktopCuaModel(
                                id = cId,
                                state = c.optString("state", "pending"),
                                controller = c.optString("controller", "Agent"),
                                existingProfile = c.optBoolean("existingProfile", false),
                                observe = c.optBoolean("observe", false),
                                tool = c.optString("tool"),
                                busy = c.optBoolean("busy", false),
                            )
                        }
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
                                readOnly = d.optBoolean("readOnly", false),
                                voxlInstalled = if (d.has("voxlInstalled") && !d.isNull("voxlInstalled")) d.optBoolean("voxlInstalled", true) else true,
                                voxlVersion = d.optString("voxlVersion").takeIf { it.isNotBlank() && it != "null" },
                                error = d.optString("error").takeIf { it.isNotBlank() && it != "null" },
                                errorCode = d.optString("errorCode").takeIf { it.isNotBlank() && it != "null" },
                                accessibilityWarning = d.optBoolean("accessibilityWarning", false),
                                micDevice = d.optString("micDevice").takeIf { it.isNotBlank() && it != "null" },
                                micMissingLoopback = d.optBoolean("micMissingLoopback", false),
                                url = d.optString("url").takeIf { it.isNotBlank() && it != "null" },
                                directUrl = d.optString("directUrl").takeIf { it.isNotBlank() && it != "null" },
                                cua = cua,
                            ),
                        )
                    }
                }
                _workspace.update { it.copy(desktops = list) }
            }
        }
    }

    private fun fetchDesktopSettingsHttp(origin: String, cookie: String) {
        runCatching {
            http.newCall(authedRequest("$origin/api/desktops/settings", origin, cookie).build()).execute().use { resp ->
                if (!resp.isSuccessful) return
                val json = JSONObject(resp.body?.string().orEmpty())
                if (!json.optBoolean("ok", true)) return
                val s = json.optJSONObject("settings") ?: return
                val argsArr = json.optJSONArray("args") ?: JSONArray()
                val args = buildList {
                    for (i in 0 until argsArr.length()) {
                        argsArr.optString(i).takeIf { it.isNotBlank() }?.let(::add)
                    }
                }
                _workspace.update { it.copy(desktopQuality = parseDesktopQuality(s, args)) }
            }
        }
    }

    override fun startAndConnectDesktop(
        machineId: String,
        machineName: String,
        readOnly: Boolean,
        takeoverId: String,
    ) {
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        _workspace.update { it.copy(startingDesktopIds = it.startingDesktopIds + machineId) }
        scope.launch {
            try {
                if (takeoverId.isNotBlank()) {
                    val pause = postJson(
                        "$origin/api/desktops/control",
                        origin,
                        cookie,
                        JSONObject().put("machine", machineId).put("id", takeoverId).put("action", "pause"),
                    )
                    if (pause?.optBoolean("ok") != true) {
                        _workspace.update {
                            it.copy(
                                startingDesktopIds = it.startingDesktopIds - machineId,
                                toastMessage = pause?.optString("error")?.takeIf { e -> e.isNotBlank() } ?: "Could not pause automation",
                            )
                        }
                        return@launch
                    }
                }
                if (!readOnly && machineId != "this-mac") {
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
                val startBody = JSONObject().put("machine", machineId).put("readOnly", readOnly)
                val res = postJson("$origin/api/desktops/start", origin, cookie, startBody)
                fetchDesktops(origin, cookie)
                if (res?.optBoolean("ok") == true) {
                    val id = res.optString("machine").ifBlank { machineId }
                    val encId = URLEncoder.encode(id, "UTF-8")
                    _workspace.update {
                        it.copy(
                            startingDesktopIds = it.startingDesktopIds - machineId,
                            activeDesktopUrl = "$origin/desktop/$encId/",
                            activeDesktopName = if (readOnly) "$machineName (Watch)" else machineName,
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

    override fun openDesktopPermissions(machineId: String, pane: String) {
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        scope.launch {
            val res = postJson(
                "$origin/api/desktops/permissions",
                origin,
                cookie,
                JSONObject().put("machine", machineId).put("pane", pane),
            )
            showToast(res?.optString("message")?.takeIf { it.isNotBlank() } ?: "Opened System Settings")
        }
    }

    override fun controlDesktopCua(machineId: String, cuaId: String, action: String) {
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        scope.launch {
            val res = postJson(
                "$origin/api/desktops/control",
                origin,
                cookie,
                JSONObject().put("machine", machineId).put("id", cuaId).put("action", action),
            )
            fetchDesktops(origin, cookie)
            if (res?.optBoolean("ok") == true) {
                showToast("Desktop control updated")
            } else {
                showToast(res?.optString("error")?.takeIf { it.isNotBlank() } ?: "Control update failed")
            }
        }
    }

    override fun updateDesktopSettings(patch: Map<String, Any>) {
        val origin = activeOrigin ?: return
        val cookie = activeCookie ?: return
        scope.launch {
            val body = JSONObject()
            patch.forEach { (k, v) -> body.put(k, v) }
            val res = postJson("$origin/api/desktops/settings", origin, cookie, body)
            val s = res?.optJSONObject("settings")
            if (res?.optBoolean("ok") == true && s != null) {
                val argsArr = res.optJSONArray("args") ?: JSONArray()
                val args = buildList {
                    for (i in 0 until argsArr.length()) {
                        argsArr.optString(i).takeIf { it.isNotBlank() }?.let(::add)
                    }
                }
                _workspace.update { it.copy(desktopQuality = parseDesktopQuality(s, args)) }
                showToast(
                    if (res.optBoolean("restarted", false)) "Stream quality updated (restarting…)"
                    else "Stream settings saved",
                )
            } else {
                showToast("Could not save stream settings")
            }
        }
    }

    override fun closeActiveDesktop() {
        _workspace.update { it.copy(activeDesktopUrl = null, activeDesktopName = null, activeDesktopMachineId = null) }
    }

    private fun loadShortcuts(): List<ShortcutSpec> = runCatching {
        val stored = JSONArray(prefs?.getString("terminal_shortcuts", null) ?: return@runCatching emptyList<ShortcutSpec>())
        List(stored.length()) { i ->
            val item = stored.getJSONObject(i)
            val steps = item.getJSONArray("steps")
            ShortcutSpec(item.getString("id"), item.getString("label"), item.getString("display"),
                List(steps.length()) { steps.getString(it) })
        }
    }.getOrDefault(emptyList())

    override fun addCustomShortcut(shortcut: ShortcutSpec) {
        _workspace.update { ws -> ws.copy(customShortcuts = ws.customShortcuts + shortcut) }
        val storage = prefs ?: return
        val stored = JSONArray()
        for (item in _workspace.value.customShortcuts) {
            stored.put(JSONObject().put("id", item.id).put("label", item.label)
                .put("display", item.chordDisplay).put("steps", JSONArray(item.steps)))
        }
        storage.edit().putString("terminal_shortcuts", stored.toString()).apply()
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
    // Rust vt100 TerminalGridSnapshot -> Theme-Dynamic Compose TerminalLine
    // -----------------------------------------------------------------------

    private fun convertRustGridToLines(snap: RustTerminalGridSnapshot): List<TerminalLine> {
        return snap.lines.map { row ->
            val spans = mutableListOf<AnsiSpan>()
            val buf = StringBuilder()
            var spanCells = 0
            var curFg: AnsiCellColor = AnsiCellColor.Default
            var curBg: AnsiCellColor = AnsiCellColor.Default
            var curBold = false
            var curDim = false
            var curUnderline = false
            var curInverse = false

            fun flush() {
                if (buf.isNotEmpty()) {
                    spans.add(
                        AnsiSpan(
                            text = buf.toString(),
                            fg = curFg,
                            bg = curBg,
                            bold = curBold,
                            dim = curDim,
                            underline = curUnderline,
                            inverse = curInverse,
                            cells = spanCells,
                        ),
                    )
                    buf.setLength(0)
                    spanCells = 0
                }
            }

            for (cell in row.cells) {
                if (cell.wideContinuation) continue
                val fg = mapCellColor(cell.fg)
                val bg = mapCellColor(cell.bg)
                if (
                    fg != curFg ||
                    bg != curBg ||
                    cell.bold != curBold ||
                    cell.dim != curDim ||
                    cell.underline != curUnderline ||
                    cell.inverse != curInverse
                ) {
                    flush()
                    curFg = fg
                    curBg = bg
                    curBold = cell.bold
                    curDim = cell.dim
                    curUnderline = cell.underline
                    curInverse = cell.inverse
                }
                // Keep fallback glyph advances from shifting the following ASCII run.
                val separate = cell.wide || cell.text.any { it.code > 127 }
                if (separate) flush()
                buf.append(cell.text.ifEmpty { " " })
                spanCells += if (cell.wide) 2 else 1
                if (separate) flush()
            }
            flush()

            // Trim trailing unstyled whitespace for crisp drawing performance
            while (spans.isNotEmpty()) {
                val last = spans.last()
                if (last.bg == AnsiCellColor.Default && !last.underline && !last.inverse && last.text.isBlank()) {
                    spans.removeAt(spans.lastIndex)
                } else {
                    if (last.bg == AnsiCellColor.Default && !last.underline && !last.inverse) {
                        val trimmed = last.text.trimEnd()
                        val removed = last.text.length - trimmed.length
                        spans[spans.lastIndex] = last.copy(text = trimmed, cells = (last.cells - removed).coerceAtLeast(0))
                    }
                    break
                }
            }
            TerminalLine(id = row.row.toInt(), spans = spans)
        }
    }

    private fun mapCellColor(c: TerminalColor): AnsiCellColor = when (c.kind) {
        TerminalColorKind.DEFAULT -> AnsiCellColor.Default
        TerminalColorKind.RGB -> AnsiCellColor.Rgb(
            Color(c.r.toInt() and 0xFF, c.g.toInt() and 0xFF, c.b.toInt() and 0xFF),
        )
        TerminalColorKind.INDEXED -> AnsiCellColor.Indexed(c.index.toInt() and 0xFF)
    }

    companion object {
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
        private val ANSI_ESCAPE_REGEX = Regex("""\u001B\[[0-9;?]*[ -/]*[@-~]|\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)""")

        internal fun parseDesktopQuality(s: JSONObject, args: List<String> = emptyList()): DesktopQualitySettings =
            DesktopQualitySettings(
                profile = s.optString("profile", "sharp"),
                preset = s.optString("preset", "superfast"),
                crf = s.optInt("crf", 22),
                paintoverCrf = s.optInt("paintoverCrf", 14),
                paintoverBurst = s.optInt("paintoverBurst", 2),
                paintoverDelayMs = s.optInt("paintoverDelayMs", 200),
                minKbps = s.optInt("minKbps", 2000),
                maxKbps = s.optInt("maxKbps", 12000),
                framerate = s.optInt("framerate", 60),
                showStats = s.optBoolean("showStats", false),
                audioEnabled = s.optBoolean("audioEnabled", true),
                audioBitrate = s.optInt("audioBitrate", 128000),
                audioBuffer = s.optString("audioBuffer", "adaptive"),
                enableResize = s.optBoolean("enableResize", true),
                enableClipboard = s.optString("enableClipboard", "true"),
                maxCapturePixels = s.optInt("maxCapturePixels", 3686400),
                captureScale = s.optDouble("captureScale", 0.0),
                adaptiveThreads = s.optBoolean("adaptiveThreads", true),
                showCursor = s.optBoolean("showCursor", true),
                args = args,
            )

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
