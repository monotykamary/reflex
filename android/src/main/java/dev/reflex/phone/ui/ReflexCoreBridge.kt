package dev.reflex.phone.ui

import android.util.Log
import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color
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
import uniffi.reflex_wire.KeyboardLayoutPreset
import uniffi.reflex_wire.KeyboardLayoutSpec
import uniffi.reflex_wire.MeniscusRgba
import uniffi.reflex_wire.MeniscusTokens
import uniffi.reflex_wire.ModifierKind
import uniffi.reflex_wire.ModifierSnapshot
import uniffi.reflex_wire.RemoteControlSnapshot
import uniffi.reflex_wire.TerminalGridSnapshot as RustTerminalGridSnapshot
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
data class ReceiptModel(val id: String, val label: String, val detail: String)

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
    val seq: Int = 0,
    val createdAtMs: Long? = null,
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
    val receipts: List<ReceiptModel> = emptyList(),
    val stopped: List<StoppedSessionModel> = emptyList(),
    val decisionImagesAvailable: Boolean = true,
    val knownMachines: List<String> = emptyList(),
    val profiles: List<ProfileModel> = emptyList(),
    val profilesLoading: Boolean = false,
    val profilesError: String? = null,
    val desktopRunning: Boolean = false,
    val selectedPaneId: String? = null,
    val toastMessage: String? = null,
    val rustCoreActive: Boolean = false,
    val rustCoreVersion: String? = null,
    val rustTokenVersion: String? = null,
)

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
    fun configure(origin: String?, cookie: String?)
    fun refreshNow()
    fun selectAgentPane(paneId: String)
    fun answerPrompt(itemId: Int, pane: String, key: String)
    fun dismissPrompt(itemId: Int)
    fun dismissAllUpdates()
    fun closeAgent(pane: String)
    fun resumeStopped(pane: String)
    fun fetchProfiles()
    fun resumeSession(
        cwd: String,
        kind: String,
        profile: String?,
        sessionId: String,
        mode: String = "",
        prompt: String = "",
        onPaneReady: (String) -> Unit = {},
    )
    suspend fun askCandidates(payload: JSONObject): JSONObject?
    suspend fun dispatchAsk(action: JSONObject): Boolean
    fun clearToast()
    suspend fun uploadImage(name: String, dataUrl: String): String?
    fun close()
}

class DefaultReflexCoreBridge : ReflexCoreBridge {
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
    private var stateWs: WebSocket? = null
    private var stateReconnectJob: Job? = null
    private var pollJob: Job? = null

    private val _workspace = MutableStateFlow(
        WorkspaceSnapshot(
            rustCoreActive = rust != null,
            rustCoreVersion = rust?.version,
            rustTokenVersion = rust?.tokenVersion,
        ),
    )
    override val workspace: StateFlow<WorkspaceSnapshot> = _workspace.asStateFlow()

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
                    receipts = emptyList(),
                    stopped = emptyList(),
                    profiles = emptyList(),
                    desktopRunning = false,
                    selectedPaneId = null,
                    errorMessage = null,
                )
            }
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
        if (origin != activeOrigin || cookie != activeCookie) return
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

        val receipts = buildList {
            val recent = json.optJSONArray("receipts") ?: return@buildList
            for (i in 0 until minOf(4, recent.length())) {
                val item = recent.optJSONObject(i) ?: continue
                add(ReceiptModel(item.optString("id", i.toString()),
                    item.optString("label").removePrefix("→ "), item.optString("detail")))
            }
        }
        val agentsArr = json.optJSONArray("agents") ?: JSONArray()
        val parsedAgents = parseAgents(agentsArr, promptByPane)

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
                receipts = receipts,
                selectedPaneId = keepPane,
            )
        }
    }

    internal fun parseAgents(agentsArr: JSONArray, promptByPane: Map<String, PeekQuestion>): List<AgentModel> {
        return buildList {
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
                        seq = a.optInt("seq", i + 1),
                        createdAtMs = a.optLong("createdAtMs").takeIf { it > 0 },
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
    // WebView owns the terminal socket. Retain only the selected row here.
    override fun selectAgentPane(paneId: String) {
        _workspace.update { it.copy(selectedPaneId = paneId) }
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

    override fun closeAgent(pane: String) {
        _workspace.update { ws -> ws.copy(agents = ws.agents.filterNot { it.id == pane }) }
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

    private fun fetchConfigHttp(origin: String, cookie: String) {
        runCatching {
            http.newCall(authedRequest("$origin/api/config", origin, cookie).build()).execute().use { resp ->
                if (!resp.isSuccessful) return
                val json = JSONObject(resp.body?.string().orEmpty())
                if (!json.optBoolean("ok", true)) return
                val machinesArr = json.optJSONArray("machines") ?: JSONArray()
                val machines = buildList {
                    for (i in 0 until machinesArr.length()) {
                        machinesArr.optString(i).takeIf { it.isNotBlank() }?.let(::add)
                    }
                }
                val decisionImages = json.optBoolean("decisionImages", true)
                _workspace.update {
                    it.copy(
                        decisionImagesAvailable = decisionImages,
                        knownMachines = machines,
                    )
                }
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

    override suspend fun askCandidates(payload: JSONObject): JSONObject? {
        val origin = activeOrigin ?: return null
        val cookie = activeCookie ?: return null
        return withContext(Dispatchers.IO) {
            postJson("$origin/api/candidates", origin, cookie, payload)
        }
    }

    override suspend fun dispatchAsk(action: JSONObject): Boolean {
        val origin = activeOrigin ?: return false
        val cookie = activeCookie ?: return false
        val endpoint = when (action.optString("type")) {
            "prompt", "send" -> "send"
            "spawn" -> "spawn"
            "resume" -> "resume"
            else -> return false
        }
        if (action.optString(if (endpoint == "send") "pane" else "cwd").isBlank()) return false
        val payload = JSONObject()
        for (field in listOf("pane", "text", "kind", "profile", "session", "cwd", "mode", "label")) {
            if (action.has(field)) payload.put(field, action.get(field))
        }
        if (endpoint == "resume" && !payload.has("mode")) payload.put("mode", "attach")
        return withContext(Dispatchers.IO) {
            val ok = postJson("$origin/api/$endpoint", origin, cookie, payload)?.optBoolean("ok") == true
            if (ok) scope.launch { fetchStateHttp(origin, cookie) }
            ok
        }
    }

    // -----------------------------------------------------------------------
    // Navigation only needs the active-stream badge.
    // -----------------------------------------------------------------------

    private fun fetchDesktops(origin: String, cookie: String) {
        runCatching {
            http.newCall(authedRequest("$origin/api/desktops", origin, cookie).build()).execute().use { resp ->
                if (!resp.isSuccessful) return
                val json = JSONObject(resp.body?.string().orEmpty())
                val arr = json.optJSONArray("desktops") ?: json.optJSONArray("machines") ?: JSONArray()
                val running = (0 until arr.length()).any { arr.optJSONObject(it)?.optString("phase") == "running" }
                _workspace.update { it.copy(desktopRunning = running) }
            }
        }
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
                val result = if (raw.isBlank()) JSONObject().put("ok", resp.isSuccessful) else JSONObject(raw)
                if (!resp.isSuccessful) result.put("ok", false)
                result
            }
        }.getOrNull()

    // -----------------------------------------------------------------------
    companion object {
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
    }
}
