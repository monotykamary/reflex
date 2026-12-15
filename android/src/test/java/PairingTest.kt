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
            assertEquals(link, Pairing.parse(Pairing.decode(image)!!))
            assertEquals(link, Pairing.parse(Pairing.decode(image.invert())!!))
        }
    }
    @Test fun rejectsUntrustedLinks() {
        for (host in listOf("http://mac.ts.net","https://mac.ts.net.evil.org","https://mac.ts.net:123",
            "https://user@mac.ts.net","https://mac.ts.net/other")) assertNull(Pairing.parse("$host/?p=$key"))
        assertNull(Pairing.parse("https://mac.ts.net/?p=$key&p=$key"))
        assertNull(Pairing.parse("https://mac.ts.net/?p=abc"))
    }
}
