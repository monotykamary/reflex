package dev.reflex.phone

import java.nio.ByteBuffer

object Wire {
    fun video(frame: Int, key: Boolean, config: ByteArray, bytes: ByteArray): ByteArray {
        val header = ByteBuffer.allocate(16 + bytes.size + if (key) config.size else 0)
        header.put(1).put(if (key) 1.toByte() else 0.toByte()).putInt(frame)
        header.put(12, 1) // one full-screen stripe
        header.position(16)
        if (key) header.put(config)
        return header.put(bytes).array()
    }
}
