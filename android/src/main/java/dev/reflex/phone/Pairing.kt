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

    fun parse(text: String): String? {
        val url = text.trim().toHttpUrlOrNull() ?: return null
        if (!url.isHttps || !url.host.endsWith(".ts.net") || url.port !in ports ||
            url.username.isNotEmpty() || url.password.isNotEmpty() || url.encodedPath != "/" ||
            url.fragment != null || url.querySize != 1) return null
        val token = url.queryParameter("p") ?: return null
        if (!code.matches(token)) return null
        return url.newBuilder().query("p=$token").build().toString()
    }

    fun decode(source: LuminanceSource, thorough: Boolean = false): String? {
        val hints = if (thorough) mapOf(DecodeHintType.TRY_HARDER to true) else emptyMap()
        fun read(image: LuminanceSource) = try {
            QRCodeReader().decode(BinaryBitmap(HybridBinarizer(image)), hints).text
        } catch (_: ReaderException) { null }
        return read(source) ?: read(source.invert())
    }
}
