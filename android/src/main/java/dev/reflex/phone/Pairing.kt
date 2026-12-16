package dev.reflex.phone

import com.google.zxing.*
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

object Pairing {
    // Keep these aligned with Tailnet.preferredHTTPSPorts on macOS.
    private val ports = setOf(443, 8443, 10000)
    private val code = Regex("[0-9a-fA-F]{32}")

    // A viewer ticket never supplies an address, cookie, or capture options.
    private val viewer = Regex("reflex-mirror:[0-9a-f]{32}")
    // Accept only our exact release link and legacy raw viewer codes.
    private const val releaseLink = "https://github.com/monotykamary/reflex/releases/latest#"
    fun viewerTicket(text: String): String? =
        text.removePrefix(releaseLink).takeIf { viewer.matches(it) }

    data class Invitation(val base: String, val code: String, val ticket: String?)

    // The Mac puts both single-use codes in the fragment. Only the validated
    // Mac origin can receive either code, never a host supplied by the ticket.
    private val combined = Regex("([0-9a-f]{32})(?:[.]([0-9a-f]{32}))?")
    fun invitation(text: String, shareWith: String? = null): Invitation? {
        val url = text.trim().toHttpUrlOrNull() ?: return null
        if (!url.isHttps || !url.host.endsWith(".ts.net") || url.port !in ports ||
            url.username.isNotEmpty() || url.password.isNotEmpty()) return null
        val base = url.newBuilder().encodedPath("/").query(null).fragment(null).build().toString().removeSuffix("/")
        if (url.encodedPath == "/connect.html" && url.query == null) {
            val parts = combined.matchEntire(url.encodedFragment ?: return null) ?: return null
            // Only Scan to share can use the viewer half, and only for the current Mac.
            val viewer = if (shareWith == base) parts.groups[2]?.let { "reflex-mirror:${it.value}" } else null
            return Invitation(base, parts.groupValues[1], viewer)
        }
        if (url.encodedPath != "/" || url.fragment != null || url.querySize != 1) return null
        val token = url.queryParameter("p") ?: return null
        return if (code.matches(token)) Invitation(base, token, null) else null
    }

    fun decode(source: LuminanceSource, thorough: Boolean = false): String? {
        val hints = if (thorough) mapOf(DecodeHintType.TRY_HARDER to true) else emptyMap()
        fun read(image: LuminanceSource) = try {
            QRCodeReader().decode(BinaryBitmap(HybridBinarizer(image)), hints).text
        } catch (_: ReaderException) { null }
        return read(source) ?: read(source.invert())
    }
}
