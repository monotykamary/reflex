import com.google.zxing.*
import com.google.zxing.qrcode.QRCodeWriter
import dev.reflex.phone.Pairing
import org.junit.Assert.*
import org.junit.Test

class PairingTest {
    private val key = "0123456789abcdef".repeat(2)
    @Test fun readsMacQR() {
        for (port in listOf("", ":8443", ":10000")) {
            val link = "https://mini.example.ts.net$port/?p=$key"
            val qr = QRCodeWriter().encode(link, BarcodeFormat.QR_CODE, 540, 540)
            val pixels = IntArray(540*540) { if (qr[it%540,it/540]) 0 else -1 }
            val image = RGBLuminanceSource(540,540,pixels)
            assertEquals(Pairing.Invitation(link.substringBefore("/?"), key, null), Pairing.invitation(Pairing.decode(image)!!))
            assertEquals(Pairing.Invitation(link.substringBefore("/?"), key, null), Pairing.invitation(Pairing.decode(image.invert())!!))
        }
    }
    @Test fun singleScanKeepsTheTwoPermissionsSeparate() {
        val base = "https://mini.example.ts.net:8443"
        val viewer = "abcdef0987654321".repeat(2)
        val link = "$base/connect.html#$key.$viewer"
        val qr = QRCodeWriter().encode(link, BarcodeFormat.QR_CODE, 220, 220)
        val image = RGBLuminanceSource(220,220,IntArray(220*220) { if (qr[it%220,it/220]) 0 else -1 })
        val scan = Pairing.decode(image)!!
        val pairOnly = Pairing.Invitation(base, key, null)
        assertEquals(pairOnly, Pairing.invitation(scan))
        assertEquals(pairOnly, Pairing.invitation(scan, shareWith = "https://other.example.ts.net"))
        assertEquals(pairOnly, Pairing.invitation(scan, shareWith = "https://mini.example.ts.net"))
        assertEquals(Pairing.Invitation(base, key, "reflex-mirror:$viewer"), Pairing.invitation(scan, shareWith = base))
        assertEquals(Pairing.Invitation(base,key,null), Pairing.invitation("$base/connect.html#$key"))
        assertNull(Pairing.viewerTicket(link))
        for (invalid in listOf(link.dropLast(1), "$link.$viewer", link.replace("#", "?p=x#"),
                link.replace("https:", "http:"), link.replace("ts.net","ts.net.example.org"),
                link.replace(":8443",":7777"), link.replace("mini.", "user@mini.")))
            assertNull(Pairing.invitation(invalid))
    }
    @Test fun viewerQRIsSeparateFromPairing() {
        val ticket = "reflex-mirror:$key"
        val release = "https://github.com/monotykamary/reflex/releases/latest"
        val link = "$release#$ticket"
        val qr = QRCodeWriter().encode(link, BarcodeFormat.QR_CODE, 300, 300)
        val image = RGBLuminanceSource(300,300,IntArray(90000) { if (qr[it%300,it/300]) 0 else -1 })
        assertEquals(ticket, Pairing.viewerTicket(Pairing.decode(image)!!))
        assertEquals(ticket, Pairing.viewerTicket(ticket))
        assertNull(Pairing.invitation(ticket))
        assertNull(Pairing.invitation(link))
        for (invalid in listOf(release, "$release?$ticket", "$link/extra", "https://example.org/#$ticket",
                link.replace("github.com", "github.com.example.org"), link.replace("https:", "http:")))
            assertNull(Pairing.viewerTicket(invalid))
        for (invalid in listOf("12345678", "https://mini.ts.net/?p=$key", "$ticket/extra", ticket.dropLast(1)))
            assertNull(Pairing.viewerTicket(invalid))
    }
    @Test fun rejectsUntrustedLinks() {
        for (host in listOf("http://mac.ts.net","https://mac.ts.net.evil.org","https://mac.ts.net:123",
            "https://user@mac.ts.net","https://mac.ts.net/other")) assertNull(Pairing.invitation("$host/?p=$key"))
        assertNull(Pairing.invitation("https://mac.ts.net/?p=$key&p=$key"))
        assertNull(Pairing.invitation("https://mac.ts.net/?p=abc"))
    }
}
