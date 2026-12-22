package dev.reflex.phone.ui

import android.util.Log
import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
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
import uniffi.reflex_wire.TerminalGridSnapshot as RustTerminalGridSnapshot
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt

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

@Immutable
data class PeekQuestion(
    val id: String,
    val prompt: String,
    val options: List<String>,
)

@Immutable
data class AgentModel(
    val id: String,
    val name: String,
    val harness: String,
    val repo: String,
    val branch: String,
    val status: String, // working | blocked | done | idle
    val lastLine: String,
    val updatedAgo: String,
    val remoteHost: String? = null,
    val peekQuestion: PeekQuestion? = null,
    val pulse: Int = 0,
)

@Immutable
data class FeedReplyModel(
    val id: String,
    val author: String,
    val text: String,
    val timeAgo: String,
)

@Immutable
data class FeedItemModel(
    val id: String,
    val kind: String, // ask | reel | ready | reply
    val author: String,
    val title: String,
    val summary: String,
    val timestamp: String,
    val unread: Boolean = false,
    val snoozed: Boolean = false,
    val videoPath: String? = null,
    val machineName: String? = null,
    val durationLabel: String? = null,
    val isHdr: Boolean = false,
    val accentHex: Long = 0xFF5C8CFF,
    val replies: List<FeedReplyModel> = emptyList(),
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
    val paneId: String,
    val paneTitle: String,
    val harness: String,
    val cols: Int = 64,
    val rows: Int = 24,
    val lines: List<TerminalLine> = emptyList(),
    val promptPrefix: String = "~/reflex (option-a) $ ",
    val inputLine: String = "",
    val optimisticEcho: String = "",
    val cursorCol: Int = 0,
    val kittyFlags: Int = 1,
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
data class VoxlStats(
    val fps: Int = 60,
    val mbps: Float = 9.4f,
    val decodeMs: Float = 3.8f,
    val rttMs: Int = 8,
    val routeLabel: String = "Same Wi-Fi",
    val encryptedLan: Boolean = true,
    val linkQualityDots: Int = 5,
    val batteryPct: Int = 86,
    val charging: Boolean = true,
)

@Immutable
data class RemoteDesktopState(
    val hostName: String = "Mac Studio · M3 Ultra",
    val macOsVersion: String = "macOS Sequoia",
    val locked: Boolean = false,
    val sleeping: Boolean = false,
    val cursorX: Float = 0.54f,
    val cursorY: Float = 0.44f,
    val focusedAppId: String = "com.mitchellh.ghostty",
    val lastKeyPulse: String = "",
    val typedBuffer: String = "Update KeyDeck clamshell LED glow & foldable hinge layout",
    val virtualDisplaySolo: Boolean = false,
    val activeDisplayPreset: VirtualDisplayPreset = VirtualDisplayPreset.BALANCED,
    val audioEnabled: Boolean = true,
    val cameraPassthrough: Boolean = false,
    val micPassthroughLive: Boolean = false,
    val macIsListeningPrompt: Boolean = false,
    val lastToast: String? = null,
    val stats: VoxlStats = VoxlStats(),
)

@Immutable
data class WorkspaceSnapshot(
    val connected: Boolean = true,
    val demoMode: Boolean = true,
    val origin: String? = null,
    val hostLabel: String = "mac-studio.tailnet.ts.net",
    val agents: List<AgentModel> = emptyList(),
    val selectedPaneId: String = "claude-android",
    val askRouting: Boolean = false,
    val lastRouteNote: String? = null,
    val desktop: RemoteDesktopState = RemoteDesktopState(),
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

/**
 * Clean interface ready to swap directly to UniFFI `reflex-client` (`ReflexClientHandle`,
 * `TerminalSessionHandle`, `FeedInboxHandle`, `RemoteControlHandle`).
 */
interface ReflexCoreBridge {
    val workspace: StateFlow<WorkspaceSnapshot>
    val terminal: StateFlow<TerminalGridSnapshot>
    val feed: StateFlow<List<FeedItemModel>>

    fun configure(origin: String?, cookie: String?, demoMode: Boolean)
    fun selectAgentPane(agentId: String)
    fun replyToAgent(agentId: String, reply: String)
    fun sendAskQuery(prompt: String)
    fun sendTerminalInput(bytes: String, displayEcho: String = "")
    fun commitDictationToTerminal(text: String, sendReturn: Boolean)
    fun sendRemoteKey(label: String, ansiOrCode: String, isDesktopAction: Boolean = false)
    fun commitDictationToDesktop(text: String, sendReturn: Boolean)
    fun sendRemotePointer(event: RemotePointerEvent)
    fun selectFocusedMacApp(bundleId: String)
    fun addCustomShortcut(shortcut: ShortcutSpec)
    fun setVirtualDisplayPreset(preset: VirtualDisplayPreset, announce: Boolean = false)
    fun toggleVirtualDisplaySolo()
    fun toggleDesktopAudio()
    fun toggleDesktopSleep()
    fun toggleCameraPassthrough()
    fun setMicPassthrough(live: Boolean)
    fun setMacListeningPrompt(visible: Boolean)
    fun unlockDesktopWithBiometrics()
    fun setDesktopLocked(locked: Boolean)
    fun markFeedRead(id: String)
    fun snoozeFeed(id: String)
    fun replyFeed(id: String, text: String)
    fun clearDesktopToast()
}

object DefaultMacApps {
    val ghostty = MacAppContext(
        bundleId = "com.mitchellh.ghostty",
        name = "Ghostty",
        badgeGlyph = ">_",
        badgeColor = Color(0xFF1F2430),
        shortcuts = listOf(
            ShortcutSpec("term-t", "⌘T", "⌘T", listOf("⌘T")),
            ShortcutSpec("term-w", "⌘W", "⌘W", listOf("⌘W")),
            ShortcutSpec("term-k", "⌘K", "⌘K", listOf("⌘K")),
            ShortcutSpec("term-d", "⌘D", "⌘D", listOf("⌘D")),
            ShortcutSpec("term-c", "⌃C", "⌃C", listOf("⌃C")),
        ),
    )
    val claude = MacAppContext(
        bundleId = "com.anthropic.claudefordesktop",
        name = "Claude",
        badgeGlyph = "✳",
        badgeColor = Color(0xFFD97757),
        shortcuts = listOf(
            ShortcutSpec("cl-clear", "/clear", "/clear", listOf("/clear")),
            ShortcutSpec("cl-plan", "⇧⇥", "⇧⇥", listOf("⇧⇥")),
            ShortcutSpec("cl-esc", "Esc", "⎋", listOf("Esc")),
            ShortcutSpec("cl-new", "⌘N", "⌘N", listOf("⌘N")),
        ),
    )
    val xcode = MacAppContext(
        bundleId = "com.apple.dt.Xcode",
        name = "Xcode",
        badgeGlyph = "⚒",
        badgeColor = Color(0xFF2563EB),
        shortcuts = listOf(
            ShortcutSpec("xc-run", "⌘R", "⌘R", listOf("⌘R")),
            ShortcutSpec("xc-build", "⌘B", "⌘B", listOf("⌘B")),
            ShortcutSpec("xc-open", "⇧⌘O", "⇧⌘O", listOf("⇧⌘O")),
            ShortcutSpec("xc-test", "⌘U", "⌘U", listOf("⌘U")),
        ),
    )
    val chrome = MacAppContext(
        bundleId = "com.google.Chrome",
        name = "Chrome",
        badgeGlyph = "◎",
        badgeColor = Color(0xFF1D9A5A),
        shortcuts = listOf(
            ShortcutSpec("ch-url", "⌘L", "⌘L", listOf("⌘L")),
            ShortcutSpec("ch-rel", "⌘R", "⌘R", listOf("⌘R")),
            ShortcutSpec("ch-back", "⌘[", "⌘[", listOf("⌘[")),
            ShortcutSpec("ch-tab", "⌘T", "⌘T", listOf("⌘T")),
        ),
    )

    val all = listOf(claude, ghostty, xcode, chrome)
    fun byId(id: String): MacAppContext = all.firstOrNull { it.bundleId == id } ?: ghostty
}

private class LiveRustHandles(
    val version: String,
    val tokenVersion: String,
    val keyboard: VirtualKeyboardHandle,
    val remoteControl: RemoteControlHandle,
    val terminalSession: TerminalSessionHandle,
    val feedInbox: FeedInboxHandle,
)

class DefaultReflexCoreBridge : ReflexCoreBridge {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val http = OkHttpClient.Builder()
        .callTimeout(10, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

    private val rustLock = Any()
    private val rust: LiveRustHandles? = initLiveRustHandles()

    val rustCoreActive: Boolean get() = rust != null
    val rustCoreVersion: String? get() = rust?.version
    val rustTokenVersion: String? get() = rust?.tokenVersion

    private var activeOrigin: String? = null
    private var activeCookie: String? = null
    private var nextLineId = 100

    private val _workspace = MutableStateFlow(seedDemoWorkspace())
    override val workspace: StateFlow<WorkspaceSnapshot> = _workspace.asStateFlow()

    private val _terminal = MutableStateFlow(seedDemoTerminal())
    override val terminal: StateFlow<TerminalGridSnapshot> = _terminal.asStateFlow()

    private val _feed = MutableStateFlow(seedDemoFeed())
    override val feed: StateFlow<List<FeedItemModel>> = _feed.asStateFlow()

    init {
        val handles = rust
        if (handles != null) {
            seedRustHandles(handles)
        }
    }

    private fun initLiveRustHandles(): LiveRustHandles? {
        val probe = ReflexNativeCore.probe()
        if (!probe.available) {
            safeRustLog("FALLBACK (${probe.unavailableReason})")
            return null
        }
        return try {
            val keyboard = VirtualKeyboardHandle()
            val remoteControl = RemoteControlHandle()
            val terminalSession = TerminalSessionHandle.newOffline(
                pane = "claude-android",
                cols = 64.toUShort(),
                rows = 24.toUShort(),
                isRemote = true,
            )
            val feedInbox = FeedInboxHandle()
            LiveRustHandles(
                version = probe.version ?: "unknown",
                tokenVersion = probe.tokens?.version ?: "unknown",
                keyboard = keyboard,
                remoteControl = remoteControl,
                terminalSession = terminalSession,
                feedInbox = feedInbox,
            )
        } catch (t: Throwable) {
            safeRustLog("FALLBACK (handle init failed: ${t.javaClass.simpleName}: ${t.message})")
            null
        }
    }

    private fun seedRustHandles(handles: LiveRustHandles) {
        synchronized(rustLock) {
            runCatching {
                val nowMs = System.currentTimeMillis()
                val nowU = nowMs.toULong()
                // Seed TerminalSessionHandle with initial VT100 prompt banner
                handles.terminalSession.feedBytesOffline(
                    "Reflex Native Terminal · Meniscus x Nimvo\r\n~/reflex (option-a) $ ".toByteArray(),
                    nowU,
                )
                // Seed FeedInboxHandle with initial demo feed posts
                val posts = _feed.value.mapIndexed { idx, item ->
                    FeedPostInfo(
                        id = item.id,
                        seq = (idx + 1).toLong(),
                        at = nowMs - (idx + 1) * 60_000L,
                        updatedAt = nowMs - idx * 30_000L,
                        source = "android-demo",
                        kind = item.kind,
                        status = if (item.kind == "ask") "open" else "ready",
                        authorPane = item.author,
                        authorName = item.author,
                        authorKind = "agent",
                        authorProfile = null,
                        authorSession = null,
                        cwd = "/Users/reflex",
                        project = "reflex",
                        machine = item.machineName ?: "Mac Studio",
                        title = item.title,
                        body = item.summary,
                        media = emptyList(),
                        options = emptyList(),
                        mentions = emptyList(),
                        tags = emptyList(),
                        threadId = null,
                        supersedes = null,
                        supersededBy = null,
                        replies = item.replies.map { r ->
                            FeedReplyInfo(
                                id = r.id,
                                at = nowMs - 30_000L,
                                author = r.author,
                                authorLabel = r.author,
                                body = r.text,
                                choiceKey = null,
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
                        userUrgency = if (item.kind == "ask") "high" else "normal",
                        userReason = "",
                        read = !item.unread,
                        priority = item.kind == "ask",
                        needsAnswer = item.kind == "ask",
                    )
                }
                handles.feedInbox.applySnapshot(
                    FeedSnapshotResponse(
                        ok = true,
                        rev = 1L,
                        open = posts.count { it.status == "open" }.toLong(),
                        urgent = posts.count { it.priority == true }.toLong(),
                        projects = listOf("reflex"),
                        prefs = null,
                        posts = posts,
                        overflow = null,
                    ),
                    nowU,
                )
                val kbdRows = handles.keyboard.layout(KeyboardLayoutPreset.FULL_SIX_ROW_CLAMSHELL).rows.size
                val rcSnap = handles.remoteControl.snapshot()
                val termSnap = handles.terminalSession.snapshot()
                val unread = handles.feedInbox.unreadCount(nowU)
                safeRustLog(
                    "ACTIVE version=${handles.version} tokens=${handles.tokenVersion} " +
                        "handles=[VirtualKeyboard,RemoteControl,TerminalSession,FeedInbox] " +
                        "kbdRows=$kbdRows zoomPct=${rcSnap.zoomPct} termCols=${termSnap.cols} feedUnread=$unread selfTest=PASS",
                )
            }.onFailure { t ->
                safeRustLog("WARN seed failed: ${t.javaClass.simpleName}: ${t.message}")
            }
        }
    }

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

    override fun configure(origin: String?, cookie: String?, demoMode: Boolean) {
        activeOrigin = origin
        activeCookie = cookie
        _workspace.update { current ->
            current.copy(
                origin = origin,
                demoMode = demoMode || origin == null,
                hostLabel = origin?.removePrefix("https://") ?: "mac-studio.tailnet.ts.net",
                connected = true,
            )
        }
        if (!demoMode && origin != null && !cookie.isNullOrBlank()) {
            pollLiveState(origin, cookie)
        }
    }

    private fun pollLiveState(origin: String, cookie: String) {
        scope.launch {
            runCatching {
                val req = Request.Builder()
                    .url("$origin/api/state")
                    .header("Cookie", cookie)
                    .header("Origin", origin)
                    .build()
                http.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) return@use
                    val body = resp.body?.string().orEmpty()
                    val json = JSONObject(body)
                    val arr = json.optJSONArray("agents") ?: JSONArray()
                    val parsed = buildList {
                        for (i in 0 until arr.length()) {
                            val a = arr.optJSONObject(i) ?: continue
                            val promptObj = a.optJSONObject("prompt")
                            val peek = if (promptObj != null) {
                                val opts = promptObj.optJSONArray("options")
                                val optList = buildList {
                                    if (opts != null) {
                                        for (j in 0 until opts.length()) add(opts.optString(j))
                                    }
                                }
                                PeekQuestion(
                                    id = promptObj.optString("id", "p-$i"),
                                    prompt = promptObj.optString("text", "Waiting for input"),
                                    options = optList.ifEmpty { listOf("Approve", "Deny") },
                                )
                            } else null
                            add(
                                AgentModel(
                                    id = a.optString("id", "agent-$i"),
                                    name = a.optString("name", a.optString("pane", "Agent")),
                                    harness = a.optString("harness", "claude"),
                                    repo = a.optString("repo", "reflex"),
                                    branch = a.optString("branch", "main"),
                                    status = a.optString("status", "idle"),
                                    lastLine = a.optString("summary", a.optString("lastLine", "")),
                                    updatedAgo = "live",
                                    remoteHost = a.optString("host").takeIf { it.isNotBlank() },
                                    peekQuestion = peek,
                                ),
                            )
                        }
                    }
                    if (parsed.isNotEmpty()) {
                        _workspace.update { it.copy(agents = parsed, connected = true) }
                    }
                }
            }
        }
    }

    override fun selectAgentPane(agentId: String) {
        val agent = _workspace.value.agents.firstOrNull { it.id == agentId } ?: return
        _workspace.update { it.copy(selectedPaneId = agentId) }
        _terminal.update { current ->
            current.copy(
                paneId = agent.id,
                paneTitle = "${agent.name} · ${agent.repo}",
                harness = agent.harness,
                promptPrefix = "~/${agent.repo} (${agent.branch}) $ ",
            )
        }
    }

    override fun replyToAgent(agentId: String, reply: String) {
        _workspace.update { ws ->
            ws.copy(
                agents = ws.agents.map { a ->
                    if (a.id == agentId) {
                        a.copy(
                            status = "working",
                            lastLine = "▶ Received: $reply",
                            updatedAgo = "now",
                            peekQuestion = null,
                            pulse = a.pulse + 1,
                        )
                    } else a
                },
                lastRouteNote = "Replied to $agentId: $reply",
            )
        }
        val origin = activeOrigin
        val cookie = activeCookie
        if (!_workspace.value.demoMode && origin != null && cookie != null) {
            scope.launch {
                runCatching {
                    val payload = JSONObject().put("id", agentId).put("text", reply).toString()
                    val req = Request.Builder()
                        .url("$origin/api/reply")
                        .header("Cookie", cookie)
                        .header("Origin", origin)
                        .post(payload.toRequestBody("application/json".toMediaType()))
                        .build()
                    http.newCall(req).execute().close()
                }
            }
        }
    }

    override fun sendAskQuery(prompt: String) {
        val trimmed = prompt.trim()
        if (trimmed.isEmpty()) return
        _workspace.update { it.copy(askRouting = true, lastRouteNote = "Jev routing \"$trimmed\"…") }
        scope.launch {
            delay(650)
            _workspace.update { ws ->
                val target = ws.agents.firstOrNull { it.status == "working" } ?: ws.agents.firstOrNull()
                ws.copy(
                    askRouting = false,
                    lastRouteNote = "Routed to ${target?.name ?: "claude-android"} · \"$trimmed\"",
                    agents = ws.agents.map { a ->
                        if (a.id == target?.id) a.copy(
                            lastLine = "Jev routed: $trimmed",
                            updatedAgo = "now",
                            pulse = a.pulse + 1,
                        ) else a
                    },
                )
            }
        }
    }

    override fun sendTerminalInput(bytes: String, displayEcho: String) {
        rust?.let { handles ->
            synchronized(rustLock) {
                runCatching {
                    val nowU = System.currentTimeMillis().toULong()
                    handles.terminalSession.sendInput(bytes, nowU)
                    if (bytes == "\r" || bytes == "\n") {
                        handles.terminalSession.feedBytesOffline("\r\n".toByteArray(), nowU)
                    } else if (bytes.length == 1 && bytes[0].code >= 32) {
                        handles.terminalSession.feedBytesOffline(bytes.toByteArray(), nowU)
                    }
                }
            }
        }
        when {
            bytes == "\r" || bytes == "\n" || bytes.endsWith("\r") -> {
                val snap = _terminal.value
                val cmd = (snap.inputLine + snap.optimisticEcho).trim()
                val echoLine = TerminalLine(
                    id = ++nextLineId,
                    spans = listOf(
                        AnsiSpan(snap.promptPrefix, fg = Color(0xFF40D187), bold = true),
                        AnsiSpan(cmd, fg = Color(0xFFF4F5F8)),
                    ),
                )
                val outputLines = evaluateDemoShellCommand(cmd)
                _terminal.update { t ->
                    val next = if (cmd == "clear") emptyList() else (t.lines + echoLine + outputLines).takeLast(220)
                    t.copy(lines = next, inputLine = "", optimisticEcho = "", cursorCol = 0)
                }
            }
            bytes == "\u007f" || bytes == "\b" -> {
                _terminal.update { t ->
                    val combined = t.inputLine + t.optimisticEcho
                    val shortened = if (combined.isNotEmpty()) combined.dropLast(1) else ""
                    t.copy(inputLine = shortened, optimisticEcho = "", cursorCol = shortened.length)
                }
            }
            bytes == "\u0003" -> { // Ctrl-C
                _terminal.update { t ->
                    val line = TerminalLine(
                        id = ++nextLineId,
                        spans = listOf(
                            AnsiSpan(t.promptPrefix, fg = Color(0xFF40D187), bold = true),
                            AnsiSpan(t.inputLine + t.optimisticEcho, fg = Color(0xFFF4F5F8)),
                            AnsiSpan("^C", fg = Color(0xFFFF6B7A), bold = true),
                        ),
                    )
                    t.copy(lines = (t.lines + line).takeLast(220), inputLine = "", optimisticEcho = "", cursorCol = 0)
                }
            }
            bytes == "\u001b" -> { // Esc
                _terminal.update { t -> t.copy(optimisticEcho = "") }
            }
            bytes.startsWith("\u001b[") -> {
                // Arrow / editing sequence feedback
                _terminal.update { t ->
                    val nextCol = when (bytes) {
                        "\u001b[D" -> (t.cursorCol - 1).coerceAtLeast(0)
                        "\u001b[C" -> (t.cursorCol + 1).coerceAtMost(t.inputLine.length)
                        else -> t.cursorCol
                    }
                    t.copy(cursorCol = nextCol)
                }
            }
            else -> {
                val printable = displayEcho.ifEmpty { bytes.filter { it.code >= 32 } }
                if (printable.isEmpty()) return
                // Optimistic echo renders immediately, then commits into confirmed line in 85ms
                _terminal.update { t ->
                    t.copy(
                        optimisticEcho = t.optimisticEcho + printable,
                        cursorCol = t.inputLine.length + t.optimisticEcho.length + printable.length,
                    )
                }
                scope.launch {
                    delay(85)
                    _terminal.update { t ->
                        if (t.optimisticEcho.isEmpty()) t
                        else {
                            val merged = t.inputLine + t.optimisticEcho
                            t.copy(inputLine = merged, optimisticEcho = "", cursorCol = merged.length)
                        }
                    }
                }
            }
        }
    }

    override fun commitDictationToTerminal(text: String, sendReturn: Boolean) {
        val clean = text.trim()
        if (clean.isNotEmpty()) {
            _terminal.update { t ->
                val spacer = if (t.inputLine.isNotEmpty() && !t.inputLine.endsWith(" ")) " " else ""
                val merged = t.inputLine + t.optimisticEcho + spacer + clean
                t.copy(inputLine = merged, optimisticEcho = "", cursorCol = merged.length)
            }
        }
        if (sendReturn) sendTerminalInput("\r")
    }

    override fun sendRemoteKey(label: String, ansiOrCode: String, isDesktopAction: Boolean) {
        rust?.let { handles ->
            synchronized(rustLock) {
                runCatching {
                    handles.keyboard.setOutputMode(KeyboardOutputMode.REMOTE_DESKTOP_HID)
                    when {
                        ansiOrCode == "\u007f" -> handles.keyboard.encodeSpecial(SpecialKeyAction.BACKSPACE, 0u)
                        ansiOrCode == "\r" -> handles.keyboard.encodeSpecial(SpecialKeyAction.ENTER, 0u)
                        ansiOrCode == "\t" -> handles.keyboard.encodeSpecial(SpecialKeyAction.TAB, 0u)
                        ansiOrCode == "\u001b" -> handles.keyboard.encodeSpecial(SpecialKeyAction.ESCAPE, 0u)
                        ansiOrCode.length == 1 && ansiOrCode[0].code >= 32 -> handles.keyboard.encodeChar(ansiOrCode, 0u)
                        else -> Unit
                    }
                    handles.keyboard.setOutputMode(KeyboardOutputMode.TERMINAL_ANSI)
                }
            }
        }
        _workspace.update { ws ->
            val current = ws.desktop.typedBuffer
            val nextBuf = when {
                isDesktopAction -> current
                ansiOrCode == "\u007f" -> current.dropLast(1)
                ansiOrCode == "\r" -> "$current ↵"
                ansiOrCode == "\t" -> "$current    "
                ansiOrCode.length == 1 && ansiOrCode[0].code >= 32 -> (current + ansiOrCode).takeLast(140)
                else -> current
            }
            ws.copy(
                desktop = ws.desktop.copy(
                    typedBuffer = nextBuf,
                    lastKeyPulse = label,
                    lastToast = if (isDesktopAction) label else ws.desktop.lastToast,
                ),
            )
        }
    }

    override fun commitDictationToDesktop(text: String, sendReturn: Boolean) {
        val clean = text.trim()
        if (clean.isEmpty()) return
        val committed = rust?.let { handles ->
            synchronized(rustLock) {
                runCatching {
                    handles.remoteControl.startDictation()
                    handles.remoteControl.setDictationTranscript(clean)
                    if (sendReturn) handles.remoteControl.commitDictationAndReturn()
                    else handles.remoteControl.commitDictationOnly()
                }.getOrNull()
            }
        } ?: clean
        val displayText = committed.trimEnd('\r', '\n').ifEmpty { clean }
        _workspace.update { ws ->
            val suffix = if (sendReturn) " ↵" else ""
            ws.copy(
                desktop = ws.desktop.copy(
                    typedBuffer = displayText + suffix,
                    lastKeyPulse = if (sendReturn) "Dictated + ↵" else "Dictated ✓",
                    lastToast = if (sendReturn) "Sent to Mac + Return" else "Inserted at Mac cursor",
                ),
            )
        }
    }

    override fun sendRemotePointer(event: RemotePointerEvent) {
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
        _workspace.update { ws ->
            val d = ws.desktop
            val next = when (event) {
                is RemotePointerEvent.MoveDelta -> d.copy(
                    cursorX = (d.cursorX + event.dx).coerceIn(0.02f, 0.98f),
                    cursorY = (d.cursorY + event.dy).coerceIn(0.04f, 0.96f),
                )
                is RemotePointerEvent.DirectMove -> d.copy(
                    cursorX = event.normX.coerceIn(0.02f, 0.98f),
                    cursorY = event.normY.coerceIn(0.04f, 0.96f),
                )
                is RemotePointerEvent.Click -> d.copy(
                    lastKeyPulse = if (event.secondary) "Right Click" else "Click",
                )
                is RemotePointerEvent.Scroll -> d.copy(
                    lastKeyPulse = "Scroll ${(event.dy * 100).roundToInt()}",
                )
                is RemotePointerEvent.DragLockChanged -> d.copy(
                    lastKeyPulse = if (event.locked) "Drag Locked" else "Dropped",
                )
                is RemotePointerEvent.ThreeFingerSwipe -> d.copy(
                    lastToast = when (event.direction) {
                        "up" -> "Mission Control"
                        "down" -> "App Exposé"
                        "left" -> "Next Space →"
                        else -> "← Previous Space"
                    },
                )
            }
            ws.copy(desktop = next)
        }
    }

    override fun selectFocusedMacApp(bundleId: String) {
        val app = DefaultMacApps.byId(bundleId)
        _workspace.update { ws ->
            ws.copy(
                desktop = ws.desktop.copy(
                    focusedAppId = app.bundleId,
                    lastToast = "Switched to ${app.name}",
                ),
            )
        }
    }

    override fun addCustomShortcut(shortcut: ShortcutSpec) {
        _workspace.update { ws ->
            ws.copy(
                customShortcuts = ws.customShortcuts + shortcut,
                desktop = ws.desktop.copy(lastToast = "Added shortcut ${shortcut.label}"),
            )
        }
    }

    override fun setVirtualDisplayPreset(preset: VirtualDisplayPreset, announce: Boolean) {
        _workspace.update { ws ->
            ws.copy(
                desktop = ws.desktop.copy(
                    activeDisplayPreset = preset,
                    lastToast = if (announce) "Virtual Display · ${preset.label} (${preset.widthPx}×${preset.heightPx})" else ws.desktop.lastToast,
                ),
            )
        }
    }

    override fun toggleVirtualDisplaySolo() {
        _workspace.update { ws ->
            val solo = !ws.desktop.virtualDisplaySolo
            ws.copy(
                desktop = ws.desktop.copy(
                    virtualDisplaySolo = solo,
                    lastToast = if (solo) "Solo Virtual Display · Mac screens darkened" else "Restored physical Mac displays",
                ),
            )
        }
    }

    override fun toggleDesktopAudio() {
        _workspace.update { ws ->
            val on = !ws.desktop.audioEnabled
            ws.copy(
                desktop = ws.desktop.copy(
                    audioEnabled = on,
                    lastToast = if (on) "Mac Audio On" else "Mac Audio Muted",
                ),
            )
        }
    }

    override fun toggleDesktopSleep() {
        _workspace.update { ws ->
            val sleeping = !ws.desktop.sleeping
            ws.copy(
                desktop = ws.desktop.copy(
                    sleeping = sleeping,
                    lastToast = if (sleeping) "Mac Studio sleeping" else "Waking Mac Studio…",
                ),
            )
        }
    }

    override fun toggleCameraPassthrough() {
        _workspace.update { ws ->
            val on = !ws.desktop.cameraPassthrough
            ws.copy(
                desktop = ws.desktop.copy(
                    cameraPassthrough = on,
                    lastToast = if (on) "Reflex Camera live on Mac" else "Reflex Camera stopped",
                ),
            )
        }
    }

    override fun setMicPassthrough(live: Boolean) {
        rust?.let { handles ->
            synchronized(rustLock) {
                runCatching {
                    if (handles.remoteControl.snapshot().macMicLive != live) {
                        handles.remoteControl.toggleMacMic()
                    }
                }
            }
        }
        _workspace.update { ws ->
            ws.copy(
                desktop = ws.desktop.copy(
                    micPassthroughLive = live,
                    macIsListeningPrompt = false,
                    lastToast = if (live) "Streaming to Reflex Microphone" else "Mac Mic stopped",
                ),
            )
        }
    }

    override fun setMacListeningPrompt(visible: Boolean) {
        _workspace.update { ws ->
            ws.copy(desktop = ws.desktop.copy(macIsListeningPrompt = visible))
        }
    }

    override fun unlockDesktopWithBiometrics() {
        _workspace.update { ws ->
            ws.copy(
                desktop = ws.desktop.copy(
                    locked = false,
                    lastToast = "Unlocked Mac Studio with Biometrics",
                ),
            )
        }
    }

    override fun setDesktopLocked(locked: Boolean) {
        _workspace.update { ws ->
            ws.copy(desktop = ws.desktop.copy(locked = locked))
        }
    }

    override fun markFeedRead(id: String) {
        rust?.let { handles ->
            synchronized(rustLock) {
                runCatching { handles.feedInbox.markRead(id, System.currentTimeMillis().toULong()) }
            }
        }
        _feed.update { list -> list.map { if (it.id == id) it.copy(unread = false) else it } }
    }

    override fun snoozeFeed(id: String) {
        rust?.let { handles ->
            synchronized(rustLock) {
                runCatching {
                    val now = System.currentTimeMillis().toULong()
                    handles.feedInbox.snooze(id, now + 3_600_000UL, now)
                }
            }
        }
        _feed.update { list -> list.map { if (it.id == id) it.copy(snoozed = true, unread = false) else it } }
    }

    override fun replyFeed(id: String, text: String) {
        val clean = text.trim()
        if (clean.isEmpty()) return
        val nowMs = System.currentTimeMillis()
        val replyId = "r-$nowMs"
        rust?.let { handles ->
            synchronized(rustLock) {
                runCatching {
                    handles.feedInbox.appendReply(
                        id,
                        FeedReplyInfo(
                            id = replyId,
                            at = nowMs,
                            author = "you",
                            authorLabel = "You",
                            body = clean,
                            choiceKey = null,
                            images = null,
                            mediaPath = null,
                            mediaDisplayPath = null,
                            mediaIndex = null,
                            mediaCount = null,
                            mediaTimeMs = null,
                            via = "android",
                        ),
                        nowMs.toULong(),
                    )
                }
            }
        }
        _feed.update { list ->
            list.map { item ->
                if (item.id == id) {
                    item.copy(
                        unread = false,
                        replies = item.replies + FeedReplyModel(replyId, "You", clean, "now"),
                    )
                } else item
            }
        }
    }

    override fun clearDesktopToast() {
        _workspace.update { ws -> ws.copy(desktop = ws.desktop.copy(lastToast = null)) }
    }

    private fun evaluateDemoShellCommand(cmd: String): List<TerminalLine> = when {
        cmd.isEmpty() -> emptyList()
        cmd == "clear" -> emptyList()
        cmd == "help" -> listOf(
            TerminalLine(++nextLineId, listOf(AnsiSpan("Commands: ", fg = Color(0xFF5C8CFF), bold = true), AnsiSpan("git status · gradle test · ls · uname -a · clear", fg = Color(0xFFF4F5F8)))),
        )
        cmd.startsWith("git status") -> listOf(
            TerminalLine(++nextLineId, listOf(AnsiSpan("On branch ", fg = Color(0xFFA7ABB8)), AnsiSpan("option-a-android", fg = Color(0xFF40D187), bold = true))),
            TerminalLine(++nextLineId, listOf(AnsiSpan("  modified:   ", fg = Color(0xFF40D187)), AnsiSpan("android/src/main/java/dev/reflex/phone/ui/KeyDeck.kt", fg = Color(0xFFF4F5F8)))),
            TerminalLine(++nextLineId, listOf(AnsiSpan("  modified:   ", fg = Color(0xFF40D187)), AnsiSpan("android/src/main/java/dev/reflex/phone/ui/Hotbar.kt", fg = Color(0xFFF4F5F8)))),
            TerminalLine(++nextLineId, listOf(AnsiSpan("  new file:   ", fg = Color(0xFF5C8CFF)), AnsiSpan("android/src/main/java/dev/reflex/phone/ui/FoldPosture.kt", fg = Color(0xFFF4F5F8)))),
        )
        cmd.startsWith("ls") -> listOf(
            TerminalLine(
                ++nextLineId,
                listOf(
                    AnsiSpan("KeyDeck.kt  ", fg = Color(0xFF5C8CFF), bold = true),
                    AnsiSpan("Hotbar.kt  ", fg = Color(0xFF5C8CFF), bold = true),
                    AnsiSpan("FoldPosture.kt  ", fg = Color(0xFF29B3C7)),
                    AnsiSpan("TerminalCanvas.kt  ", fg = Color(0xFF40D187)),
                    AnsiSpan("MeniscusTheme.kt", fg = Color(0xFF9E7AFF)),
                ),
            ),
        )
        cmd.contains("test") || cmd.contains("gradle") -> listOf(
            TerminalLine(++nextLineId, listOf(AnsiSpan("> Task :testDebugUnitTest ", fg = Color(0xFF5C8CFF)), AnsiSpan("PASSED", fg = Color(0xFF40D187), bold = true))),
            TerminalLine(++nextLineId, listOf(AnsiSpan("✓ WireTest · PairingTest · KeyDeckTest · FoldPostureTest (100%)", fg = Color(0xFF40D187)))),
        )
        else -> listOf(
            TerminalLine(
                ++nextLineId,
                listOf(
                    AnsiSpan("↳ ", fg = Color(0xFF9E7AFF), bold = true),
                    AnsiSpan("executed ", fg = Color(0xFFA7ABB8)),
                    AnsiSpan(cmd, fg = Color(0xFFF4F5F8), bold = true),
                    AnsiSpan(" · 12ms", fg = Color(0xFF40D187)),
                ),
            ),
        )
    }

    private fun seedDemoWorkspace() = WorkspaceSnapshot(
        connected = true,
        demoMode = true,
        hostLabel = "mac-studio.tailnet.ts.net",
        agents = listOf(
            AgentModel(
                id = "codex-review",
                name = "codex-ux-audit",
                harness = "codex",
                repo = "reflex",
                branch = "option-a-android",
                status = "blocked",
                lastLine = "Ready to switch MainActivity default shell to Jetpack Compose?",
                updatedAgo = "18s",
                peekQuestion = PeekQuestion(
                    id = "pq-1",
                    prompt = "Switch default mobile shell to Native Compose while keeping legacy WebView toggle in Settings?",
                    options = listOf(
                        "Ship Native Compose + Settings fallback",
                        "Keep WebView primary for now",
                        "Run Foldable Clamshell preview first",
                    ),
                ),
            ),
            AgentModel(
                id = "claude-android",
                name = "claude-keydeck",
                harness = "claude",
                repo = "reflex",
                branch = "option-a-android",
                status = "working",
                lastLine = "Rendering 6-row Clamshell LED bloom + 14dp hinge dead-zone…",
                updatedAgo = "2s",
            ),
            AgentModel(
                id = "rust-uniffi",
                name = "rust-core-uniffi",
                harness = "claude",
                repo = "reflex/core",
                branch = "option-a-rust-core",
                status = "done",
                lastLine = "cargo test --workspace · 62 passed, 0 failed · UniFFI 0.28 ready",
                updatedAgo = "3m",
            ),
            AgentModel(
                id = "voxl-studio",
                name = "mac-studio-voxl",
                harness = "voxl",
                repo = "Mac Studio",
                branch = "LAN · 8ms",
                status = "working",
                lastLine = "Virtual Display 1280×800 @2x · 60fps H.265 HDR",
                updatedAgo = "live",
                remoteHost = "Mac Studio",
            ),
        ),
        selectedPaneId = "claude-android",
        customShortcuts = listOf(
            ShortcutSpec("usr-homerow", "Homerow", "⌘⇧Space", listOf("⌘⇧Space")),
            ShortcutSpec("usr-right", "Right ½", "⌃⌥→", listOf("⌃⌥→")),
        ),
        rustCoreActive = rust != null,
        rustCoreVersion = rust?.version,
        rustTokenVersion = rust?.tokenVersion,
    )

    private fun seedDemoTerminal() = TerminalGridSnapshot(
        paneId = "claude-android",
        paneTitle = "claude-keydeck · reflex",
        harness = "claude",
        lines = listOf(
            TerminalLine(1, listOf(AnsiSpan("╭─ Reflex Native Terminal · ", fg = Color(0xFF5C8CFF), bold = true), AnsiSpan("Meniscus × Nimvo", fg = Color(0xFF9E7AFF), bold = true), AnsiSpan(" ─╮", fg = Color(0xFF5C8CFF)))),
            TerminalLine(2, listOf(AnsiSpan("│ ", fg = Color(0xFF5C8CFF)), AnsiSpan("CSI-u Kitty keyboard protocol active · Optimistic Echo ON", fg = Color(0xFFA7ABB8)))),
            TerminalLine(3, listOf(AnsiSpan("~/reflex (option-a) $ ", fg = Color(0xFF40D187), bold = true), AnsiSpan("git diff --stat android/", fg = Color(0xFFF4F5F8)))),
            TerminalLine(4, listOf(AnsiSpan(" android/ui/MeniscusTheme.kt  ", fg = Color(0xFFF4F5F8)), AnsiSpan("| 268 ", fg = Color(0xFFA7ABB8)), AnsiSpan("++++++++++++++", fg = Color(0xFF40D187)))),
            TerminalLine(5, listOf(AnsiSpan(" android/ui/KeyDeck.kt        ", fg = Color(0xFFF4F5F8)), AnsiSpan("| 542 ", fg = Color(0xFFA7ABB8)), AnsiSpan("++++++++++++++++++++++", fg = Color(0xFF40D187)))),
            TerminalLine(6, listOf(AnsiSpan(" android/ui/Hotbar.kt         ", fg = Color(0xFFF4F5F8)), AnsiSpan("| 418 ", fg = Color(0xFFA7ABB8)), AnsiSpan("+++++++++++++++++", fg = Color(0xFF40D187)))),
            TerminalLine(7, listOf(AnsiSpan(" android/ui/FoldPosture.kt    ", fg = Color(0xFFF4F5F8)), AnsiSpan("| 146 ", fg = Color(0xFFA7ABB8)), AnsiSpan("++++++++", fg = Color(0xFF40D187)))),
            TerminalLine(8, listOf(AnsiSpan(" 4 files changed, 1374 insertions(+)", fg = Color(0xFF29B3C7), bold = true))),
            TerminalLine(9, listOf(AnsiSpan("✓ ", fg = Color(0xFF40D187), bold = true), AnsiSpan("MirrorService · Control · AlertService · FeedPlayer preserved", fg = Color(0xFFF4F5F8)))),
            TerminalLine(10, listOf(AnsiSpan("● ", fg = Color(0xFFFFB021)), AnsiSpan("codex-ux-audit waiting on Peek card [1–3]", fg = Color(0xFFFFB021)))),
        ),
        promptPrefix = "~/reflex (option-a) $ ",
        inputLine = "gradle testDebugUnitTest",
        cursorCol = 24,
    )

    private fun seedDemoFeed() = listOf(
        FeedItemModel(
            id = "feed-1",
            kind = "ask",
            author = "codex-ux-audit",
            title = "Approve Compose Workspace Default",
            summary = "All unit tests pass (WireTest, PairingTest, KeyDeckTest, FoldPostureTest). Ready to ship Native Compose as default with WebView fallback in Settings.",
            timestamp = "18s ago",
            unread = true,
            accentHex = 0xFFFFB021,
        ),
        FeedItemModel(
            id = "feed-2",
            kind = "reel",
            author = "claude-keydeck",
            title = "Clamshell 90° KeyDeck LED Typing Demo",
            summary = "6-row backlit Mac keyboard with Row 0 media/Fn strip, half-height inverted-T arrows, and 14dp hinge crease dead-zone.",
            timestamp = "4m ago",
            unread = true,
            videoPath = "reels/clamshell-keydeck-demo.mp4",
            machineName = "Mac Studio",
            durationLabel = "0:18",
            isHdr = true,
            accentHex = 0xFF5C8CFF,
            replies = listOf(
                FeedReplyModel("r1", "mac-studio", "Encoded 10-bit HEVC HDR via Media3 FeedPlayer.", "3m ago"),
            ),
        ),
        FeedItemModel(
            id = "feed-3",
            kind = "ready",
            author = "rust-core-uniffi",
            title = "reflex-client UniFFI 0.28 bindings green",
            summary = "TerminalSessionHandle, VirtualKeyboardHandle, and RemoteControlHandle pass all 62 Rust property tests.",
            timestamp = "11m ago",
            unread = false,
            accentHex = 0xFF40D187,
        ),
        FeedItemModel(
            id = "feed-4",
            kind = "reel",
            author = "mac-studio-voxl",
            title = "Unfolded 3-Capsule Hotbar + Drag-Lock",
            summary = "350ms long-press drag lock across dual displays with live 2.5× camera-style Zoom Scrubber.",
            timestamp = "26m ago",
            unread = false,
            videoPath = "reels/unfolded-hotbar.mp4",
            machineName = "Mac Studio",
            durationLabel = "0:24",
            isHdr = true,
            accentHex = 0xFF29B3C7,
        ),
    )
}
