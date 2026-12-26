package dev.reflex.phone.ui

import androidx.compose.runtime.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

internal data class Attachment(val path: String, val preview: String)
internal data class Draft(
    val text: String = "",
    val machine: String = "",
    val images: List<Attachment> = emptyList(),
    val prompt: String = "",
    val target: String = "",
    val harness: String = "",
    val profile: String = "",
) {
    fun updated(action: JSONObject) = copy(
        text = action.optString("text"),
        prompt = action.optString("prompt").trim(),
        target = action.optString("target"),
        harness = action.optString("harness"),
        profile = action.optString("profile"),
    )

    fun includesAttachments(action: JSONObject): Boolean {
        val body = action.optString("text")
        return images.all { it.path.isNotBlank() && body.contains(it.path) }
    }

    fun payload(useImages: Boolean): JSONObject {
        val body = (listOf(prompt) + images.map { it.path }).joinToString(" ")
        val route = target.ifBlank { machine }
        return JSONObject().put("text", body).apply {
            if (route.isNotBlank()) put("machine", if (route == "local") "." else route)
            if (harness.isNotBlank()) put("harness", harness)
            if (profile.isNotBlank()) put("profile", profile)
            if (useImages && images.isNotEmpty()) put("images", JSONArray(images.take(4).map { it.preview }))
        }
    }
}

internal data class Composer(val snapshot: JSONObject, val handle: (JSONObject) -> Boolean)

// Match the web client's routing decision. A failed lookup or a "choose"
// result must never dispatch to a selected pane or the first ranked item.
internal fun resolveAskAction(response: JSONObject, id: String): JSONObject? {
    if (!response.optBoolean("ok")) return null
    if (id.isEmpty()) {
        val decision = response.optJSONObject("decision") ?: return null
        return if (decision.optString("decision") == "go") decision.optJSONObject("action") else null
    }
    val index = id.toIntOrNull() ?: return null
    return response.optJSONArray("ranked")?.optJSONObject(index)?.optJSONObject("action")
}

@Composable
internal fun rememberComposer(
    origin: String,
    host: NativeHostActions,
    bridge: ReflexCoreBridge,
    ws: WorkspaceSnapshot,
): Composer = key(origin) {
    val scope = rememberCoroutineScope()
    var draft by remember { mutableStateOf(Draft()) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var lookup by remember { mutableStateOf<JSONObject?>(null) }
    val useImages = host.appPrefs.useImagesForRouting && ws.decisionImagesAvailable
    val machines = (listOf("local") + ws.knownMachines + ws.agents.mapNotNull { it.remoteHost }).distinct()

    fun edit(next: Draft) {
        if (next == draft) return
        draft = next
        lookup = null
        error = null
    }
    LaunchedEffect(draft, useImages) {
        lookup = null
        val request = draft
        if (request.prompt.length < 3) return@LaunchedEffect
        delay(220)
        if (!busy) {
            val response = bridge.askCandidates(request.payload(useImages))
            if (request == draft && !busy) lookup = response
        }
    }
    val candidates = JSONArray()
    lookup?.optJSONArray("ranked")?.let { ranked ->
        for (i in 0 until minOf(5, ranked.length())) {
            val item = ranked.optJSONObject(i) ?: continue
            candidates.put(JSONObject().put("id", i.toString()).put("title", item.optString("label").removePrefix("→ "))
                .put("detail", item.optString("detail", item.optString("sub"))))
        }
    }
    val snapshot = JSONObject().put("text", draft.text).put("machine", draft.machine)
        .put("machines", JSONArray(machines)).put("sending", busy).put("error", error)
        .put("images", JSONArray(draft.images.mapIndexed { i, image ->
            JSONObject().put("id", i.toString()).put("thumbnail", "data:image/jpeg;base64,${image.preview}")
        })).put("candidates", candidates)

    Composer(snapshot) handle@{ action ->
        val id = action.optString("id")
        when (action.optString("type")) {
            "draft" -> if (!busy) edit(draft.updated(action))
            "machine" -> if (!busy && (id.isEmpty() || id in machines)) edit(draft.copy(machine = id))
            "removeImage" -> if (!busy) edit(draft.copy(images = draft.images.filterIndexed { i, _ -> i.toString() != id }))
            "attach" -> if (!busy) host.onPickImageForUpload { name, url, preview ->
                scope.launch {
                    busy = true
                    val path = bridge.uploadImage(name, url)
                    if (!path.isNullOrBlank()) edit(draft.copy(images = draft.images + Attachment(path, preview)))
                    else error = "Couldn’t upload image"
                    busy = false
                }
            }
            "submit" -> if (!busy) {
                val text = action.optString("text").trim()
                val machine = action.optString("machine")
                if (draft.prompt.isBlank() || text.isBlank() || text != draft.text.trim() || machine != draft.machine) return@handle true
                val request = draft
                val cached = lookup?.takeIf { it.optBoolean("ok") }
                busy = true
                error = null
                scope.launch {
                    try {
                        val result = cached ?: if (id.isEmpty()) bridge.askCandidates(request.payload(useImages)) else null
                        lookup = result
                        val target = result?.let { resolveAskAction(it, id) }
                        when {
                            result == null -> error = "Couldn’t reach your Mac. Try again."
                            target == null -> error = result.optString("error").ifBlank { "Choose a matching agent or folder." }
                            !request.includesAttachments(target) -> error = "The route omitted an attachment. Try again."
                            bridge.dispatchAsk(target) -> edit(Draft())
                            else -> error = "Couldn’t send to your Mac. Try again."
                        }
                    } finally {
                        busy = false
                    }
                }
            }
            else -> return@handle false
        }
        true
    }
}
