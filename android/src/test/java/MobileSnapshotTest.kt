package dev.reflex.phone

import dev.reflex.phone.ui.AgentModel
import dev.reflex.phone.ui.Attachment
import dev.reflex.phone.ui.Draft
import dev.reflex.phone.ui.DefaultReflexCoreBridge
import dev.reflex.phone.ui.PeekOption
import dev.reflex.phone.ui.PeekQuestion
import dev.reflex.phone.ui.ReceiptModel
import dev.reflex.phone.ui.WorkspaceSnapshot
import dev.reflex.phone.ui.mobileAgents
import dev.reflex.phone.ui.resolveAskAction
import org.junit.Assert.assertNull
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MobileSnapshotTest {
    @Test
    fun preservesDraftAndUsesStrippedPromptWithMachineOverride() {
        val draft = Draft(machine = "remote", images = listOf(Attachment("/tmp/example.jpg", "preview")))
            .updated(JSONObject("""{"text":"/codex[work] @local test","prompt":"test","target":".","harness":"codex","profile":"work"}"""))
        val request = draft.payload(false)
        assertEquals("/codex[work] @local test", draft.text)
        assertEquals("test /tmp/example.jpg", request.getString("text"))
        assertEquals(".", request.getString("machine"))
        assertEquals("codex", request.getString("harness"))
        assertEquals("work", request.getString("profile"))
        assertFalse(request.has("images"))
        assertEquals("preview", draft.payload(true).getJSONArray("images").getString(0))
        assertTrue(draft.includesAttachments(request))
        assertFalse(draft.includesAttachments(JSONObject().put("text", "test")))
    }

    @Test
    fun mobileSnapshotPreservesIdentifiersButOmitsNativeSessionDetails() {
        val pane = "mini/agent-1"
        val state = WorkspaceSnapshot(
            connected = true,
            selectedPaneId = pane,
            receipts = listOf(ReceiptModel("1", "Done", "Checked layout")),
            origin = "https://example.test/?ticket=secret",
            agents = listOf(AgentModel(pane, "name", "title", "codex", "work",
                remoteHost = "mini", parent = "mini/parent", session = "secret", seq = 7)),
            livePrompts = listOf(PeekQuestion(42, pane, "name", "Question", "Proceed?",
                listOf(PeekOption("y", "Yes")))),
        )
        val result = JSONObject(state.mobileAgents(dark = true))
        assertTrue(result.getBoolean("dark"))
        assertFalse(result.toString().contains("secret"))
        assertFalse(result.has("selectedPane"))
        assertEquals("Checked layout", result.getJSONArray("receipts").getJSONObject(0).getString("detail"))
        val agent = result.getJSONArray("agents").getJSONObject(0)
        assertEquals("codex", agent.getString("harness"))
        assertEquals("work", agent.getString("profile"))
        assertEquals("name", agent.getString("label"))
        assertEquals("mini/parent", agent.getString("parent"))
        assertEquals(7, agent.getInt("seq"))
        val prompt = result.getJSONArray("prompts").getJSONObject(0)
        assertEquals("42", prompt.getString("id"))
        assertEquals("y", prompt.getJSONArray("options").getJSONObject(0).getString("key"))
    }

    @Test
    fun passesCreationTimeToSharedOrderingIndependentlyOfActivityAndLegacySequence() {
        val bridge = DefaultReflexCoreBridge()
        try {
            val agents = bridge.parseAgents(JSONArray("""[
                {"pane":"mini/old","seq":99,"status":"working","createdAtMs":1797868000000},
                {"pane":"mini/new","seq":1,"status":"idle","createdAtMs":1797868000001},
                {"pane":"legacy","seq":999},
                {"pane":"unknown","createdAtMs":null}
            ]"""), emptyMap())
            val rows = JSONObject(WorkspaceSnapshot(agents = agents).mobileAgents(true)).getJSONArray("agents")
            val byPane = (0 until rows.length()).map(rows::getJSONObject).associateBy { it.getString("pane") }
            assertEquals(1797868000000L, byPane.getValue("mini/old").getLong("createdAtMs"))
            assertEquals(1797868000001L, byPane.getValue("mini/new").getLong("createdAtMs"))
            assertFalse(byPane.getValue("legacy").has("createdAtMs"))
            assertFalse(byPane.getValue("unknown").has("createdAtMs"))
        } finally {
            bridge.close()
        }
    }

    @Test
    fun selectingWebPaneUpdatesWorkspaceSelection() {
        val bridge = DefaultReflexCoreBridge()
        try {
            bridge.selectAgentPane("mini/agent-1")
            assertEquals("mini/agent-1", bridge.workspace.value.selectedPaneId)
            assertFalse(JSONObject(bridge.workspace.value.mobileAgents(true)).has("selectedPane"))
        } finally {
            bridge.close()
        }
    }

    @Test
    fun routingRequiresAnExplicitSelectionOrGoDecision() {
        val response = JSONObject("""{"ok":true,"decision":{"decision":"choose"},"ranked":[{"action":{"pane":"p1"}}]}""")
        assertNull(resolveAskAction(response, ""))
        assertNull(resolveAskAction(response, "2"))
        assertEquals("p1", resolveAskAction(response, "0")?.getString("pane"))
        response.put("decision", JSONObject("""{"decision":"go","action":{"pane":"p2"}}"""))
        assertEquals("p2", resolveAskAction(response, "")?.getString("pane"))
        response.put("ok", false)
        assertNull(resolveAskAction(response, ""))
    }
}
