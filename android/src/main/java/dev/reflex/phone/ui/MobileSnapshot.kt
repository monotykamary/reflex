package dev.reflex.phone.ui

import org.json.JSONArray
import org.json.JSONObject

// Wire format declared by mobile/src/contract.ts.
private fun option(key: String, label: String) = JSONObject().put("key", key).put("label", label)

internal val terminalThemeNames = listOf(
    "Auto", "Tokyo Night", "Tokyo Night Storm", "Tokyo Night Day", "Catppuccin Mocha",
    "Catppuccin Latte", "Dracula", "Gruvbox Dark", "GitHub Light",
)

internal fun WorkspaceSnapshot.mobileAgents(dark: Boolean, composer: JSONObject? = null): String =
    JSONObject().put("screen", "agents").put("composer", composer).put("dark", dark).put("selectedPane", selectedPaneId)
        .put("connected", connected).put("loading", loading).put("error", errorMessage)
        .put("agents", JSONArray(agents.map { a ->
            JSONObject().put("pane", a.id).put("parent", a.parent).put("seq", a.seq)
                .put("title", a.displayTitle)
                .put("label", listOfNotNull(a.name, a.profile, a.repo).filter(String::isNotBlank).joinToString(" · "))
                .put("harness", profileSpec(a.harness, a.profile)).put("status", a.status)
                .put("machine", a.remoteHost.orEmpty())
        }))
        .put("prompts", JSONArray(livePrompts.map { q ->
            JSONObject().put("id", q.id.toString()).put("pane", q.pane)
                .put("title", q.title.ifBlank { q.agent }).put("detail", q.prompt)
                .put("options", JSONArray(q.options.map { option(it.key, it.label) }))
                .put("dismissible", true)
        }))
        .put("updates", JSONArray(inboxUpdates.map { u ->
            JSONObject().put("id", u.id.toString()).put("pane", u.pane)
                .put("title", u.title.ifBlank { u.agent }).put("detail", u.body)
                .put("dismissible", true)
        }))
        .put("receipts", JSONArray(receipts.map { r ->
            JSONObject().put("id", r.id).put("title", r.label).put("detail", r.detail)
        }))
        .put("stopped", JSONArray(stopped.map { s ->
            JSONObject().put("id", s.pane).put("title", s.title.ifBlank { s.name })
                .put("detail", listOf(profileSpec(s.harness, s.profile), s.folder, s.why)
                    .filter(String::isNotBlank).joinToString(" · "))
        })).toString()

internal fun ReflexCoreBridge.handleAgentAction(
    action: JSONObject,
    open: (String) -> Unit,
    newSession: () -> Unit,
) {
    val state = workspace.value
    val pane = action.optString("pane")
    val id = action.optString("id")
    when (action.optString("type")) {
        "refresh" -> refreshNow()
        "new" -> newSession()
        "clearUpdates" -> dismissAllUpdates()
        "open" -> if (state.agents.any { it.id == pane }) open(pane)
        "close" -> if (state.agents.any { it.id == pane }) closeAgent(pane)
        "resume" -> if (state.stopped.any { it.pane == id }) resumeStopped(id)
        "dismiss" -> id.toIntOrNull()?.let { item ->
            if (state.livePrompts.any { it.id == item } || state.inboxUpdates.any { it.id == item }) {
                dismissPrompt(item)
            }
        }
        "answer" -> {
            val prompt = state.livePrompts.find { it.id.toString() == id } ?: return
            val key = action.optString("key")
            if (prompt.options.any { it.key == key }) answerPrompt(prompt.id, prompt.pane, key)
        }
    }
}

private val appearances = listOf("system", "light", "dark")
private val scales = listOf("compact", "normal", "tall")

internal fun NativeHostActions.mobileSettings(ws: WorkspaceSnapshot, dark: Boolean): String {
    val prefs = appPrefs
    fun row(id: String, title: String, kind: String, value: Any? = null, detail: String? = null) =
        JSONObject().put("id", id).put("title", title).put("kind", kind)
            .put("value", value?.toString()).put("detail", detail)
    fun select(id: String, title: String, value: String, choices: List<String>) =
        row(id, title, "select", value).put("options", JSONArray(choices.map {
            option(it, it.replaceFirstChar(Char::uppercase))
        }))
    fun section(title: String, vararg rows: JSONObject) =
        JSONObject().put("title", title).put("rows", JSONArray(rows.toList()))

    return JSONObject().put("screen", "settings").put("dark", dark).put("connected", ws.connected)
        .put("sections", JSONArray()
            .put(section("Ask",
                row("images", "Use images for routing", "toggle", prefs.useImagesForRouting && ws.decisionImagesAvailable,
                    if (ws.decisionImagesAvailable) "Send up to four previews to the decision model while typing."
                    else "Text only. Check routing settings on your Mac.").put("disabled", !ws.decisionImagesAvailable)))
            .put(section("Appearance",
                select("appearance", "Appearance", prefs.appearance, appearances),
                select("theme", "Terminal theme", prefs.terminalTheme, terminalThemeNames)))
            .put(section("Terminal and keyboard",
                row("font", "Terminal font size", "stepper", prefs.terminalFontSize.toString().removeSuffix(".0")),
                row("observer", "Scale Mac-sized terminal", "toggle", prefs.scaleObserver, "Fit a wider Mac window without taking its size."),
                select("scale", "Keyboard size", prefs.keyboardScale, scales),
                row("callout", "Key callout popup", "toggle", prefs.keyCalloutPopup),
                row("haptics", "Haptic feedback", "toggle", prefs.haptics),
                row("repeat", "Key repeat", "toggle", prefs.keyRepeat),
                row("flicks", "Corner flick hints", "toggle", prefs.cornerFlicks),
                row("uppercase", "Clamshell uppercase keycaps", "toggle", prefs.hardwareUppercase),
                row("echo", "Optimistic typing", "toggle", prefs.optimisticEcho, "Show typed characters immediately on remote connections.")))
            .put(section("Connection and phone",
                row("mac", "Paired Mac", "info", detail = pairedOrigin?.removePrefix("https://")),
                row("scan", "Scan QR code", "button"),
                row("image", "Open QR image", "button"),
                row("paste", "Paste pairing link", "button"),
                row("alerts", "Background alerts", "toggle", alertsEnabled),
                row("accessibility", "Phone control", "button", detail = if (accessibilityReady) "Active" else "Open Android accessibility settings"),
                row("classic", "Open Classic Web App", "button"),
                row("core", "Rust core", "info", detail = if (ws.rustCoreActive) "v${ws.rustCoreVersion} · ${ws.rustTokenVersion}" else "JVM fallback mode"),
                row("signOut", "Sign out this device", "button", detail = "Clear this session and pair again."))))
        .toString()
}

internal fun NativeHostActions.handleSetting(action: JSONObject) {
    if (action.optString("type") != "setting") return
    val value = action.optString("value")
    val enabled = value.toBooleanStrictOrNull()
    val prefs = appPrefs
    val next = when (action.optString("id")) {
        "scan" -> return onScanPairQr()
        "image" -> return onOpenQrImage()
        "paste" -> return onPastePairLink()
        "alerts" -> {
            if (enabled != null && enabled != alertsEnabled) onToggleAlerts()
            return
        }
        "accessibility" -> return onOpenAccessibilitySettings()
        "classic" -> return onSwitchToLegacyWebView()
        "signOut" -> return onSignOut()
        "appearance" -> prefs.copy(appearance = value.takeIf { it in appearances } ?: return)
        "theme" -> prefs.copy(terminalTheme = value.takeIf { it in terminalThemeNames } ?: return)
        "scale" -> prefs.copy(keyboardScale = value.takeIf { it in scales } ?: return)
        "font" -> {
            val delta = value.toIntOrNull()?.takeIf { it == 1 || it == -1 } ?: return
            prefs.copy(terminalFontSize = (prefs.terminalFontSize + delta).coerceIn(8.5f, 22f))
        }
        "images" -> prefs.copy(useImagesForRouting = enabled ?: return)
        "observer" -> prefs.copy(scaleObserver = enabled ?: return)
        "callout" -> prefs.copy(keyCalloutPopup = enabled ?: return)
        "haptics" -> prefs.copy(haptics = enabled ?: return)
        "repeat" -> prefs.copy(keyRepeat = enabled ?: return)
        "flicks" -> prefs.copy(cornerFlicks = enabled ?: return)
        "uppercase" -> prefs.copy(hardwareUppercase = enabled ?: return)
        "echo" -> prefs.copy(optimisticEcho = enabled ?: return)
        else -> return
    }
    onUpdatePrefs(next)
}
