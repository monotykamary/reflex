import dev.reflex.phone.Wire
import org.junit.Test
import org.junit.Assert.*

class WireTest {
    @Test fun fullFrame() {
        val key = Wire.video(258, true, byteArrayOf(7,8), byteArrayOf(5))
        assertArrayEquals(byteArrayOf(1,1,0,0,1,2,0,0,0,0,0,0,1,0,0,0,7,8,5), key)
        assertEquals(17, Wire.video(1, false, byteArrayOf(7,8), byteArrayOf(1)).size)
    }
}
