package com.usephone.sender

data class PcTarget(
    val host: String,
    val ip: String,
    val port: Int,
    val code: String
)

object Protocol {
    const val PKT_VIDEO_H264: Byte = 0x01
    const val PKT_AUDIO_PCM: Byte = 0x02
    const val PKT_HELLO: Byte = 0x03
    const val PKT_CONTROL: Byte = 0x04
    const val PKT_ACK: Byte = 0x05

    const val DEFAULT_TCP_PORT = 19838
    const val DEFAULT_UDP_PORT = 19839

    fun pack(type: Byte, flags: Int, payload: ByteArray): ByteArray {
        val len = payload.size
        val out = ByteArray(6 + len)
        out[0] = type
        out[1] = (flags and 0xFF).toByte()
        out[2] = ((len ushr 24) and 0xFF).toByte()
        out[3] = ((len ushr 16) and 0xFF).toByte()
        out[4] = ((len ushr 8) and 0xFF).toByte()
        out[5] = (len and 0xFF).toByte()
        System.arraycopy(payload, 0, out, 6, len)
        return out
    }
}
