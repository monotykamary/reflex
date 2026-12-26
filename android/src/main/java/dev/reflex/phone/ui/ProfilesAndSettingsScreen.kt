package dev.reflex.phone.ui

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import org.json.JSONArray
import org.json.JSONObject

@Composable
internal fun ProfilesScreen(
    ws: WorkspaceSnapshot,
    bridge: ReflexCoreBridge,
    mobile: MobileHost,
    onLaunchProfile: (String) -> Unit,
) {
    LaunchedEffect(Unit) {
        if (ws.profiles.isEmpty() && !ws.profilesLoading) bridge.fetchProfiles()
    }
    val profiles = JSONArray(ws.profiles.map { profile ->
        val windows = JSONArray(profile.windows.map {
            JSONObject().put("label", it.label).put("percent", it.percent)
                .put("resetsAt", it.resetsAtMs ?: JSONObject.NULL)
        })
        JSONObject().put("name", profile.name).put("isDefault", profile.isDefault)
            .put("usage", JSONObject().put("windows", windows).put("plan", profile.plan ?: JSONObject.NULL)
                .put("stale", profile.usageStale).put("at", profile.usageAtMs ?: 0L))
            .put("status", JSONObject().put("owner", profile.refreshOwner ?: JSONObject.NULL)
                .put("warning", profile.warning).put("expires", profile.tokenExpiresMs ?: JSONObject.NULL)
                .put("current", JSONArray(profile.currentMachines)).put("behind", JSONArray(profile.behindMachines)))
    })
    val snapshot = JSONObject().put("screen", "profiles").put("dark", LocalMeniscus.current.isDark)
        .put("profiles", profiles).put("connected", ws.connected).put("canLaunchProfile", true)
        .put("error", ws.profilesError).put("loading", ws.profilesLoading)
    mobile.Screen("profiles", snapshot.toString(), Modifier.fillMaxSize()) { action ->
        when (action.optString("type")) {
            "refresh" -> if (!ws.profilesLoading) bridge.fetchProfiles()
            "launchProfile" -> ws.profiles.find { it.name == action.optString("id") }?.let { onLaunchProfile(it.name) }
        }
    }
}
