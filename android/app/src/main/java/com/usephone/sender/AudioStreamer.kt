package com.usephone.sender

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import java.util.concurrent.atomic.AtomicBoolean

class AudioStreamer(
    private val studioRaw: Boolean,
    private val onPcmFrame: (ByteArray, Boolean) -> Unit
) {
    private val running = AtomicBoolean(false)
    @Volatile var muted = false
    private var thread: Thread? = null

    @SuppressLint("MissingPermission")
    fun start() {
        if (!running.compareAndSet(false, true)) return
        thread = Thread({
            val sampleRate = 48000
            val minBuf = AudioRecord.getMinBufferSize(
                sampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            ).coerceAtLeast(3840)

            val source = if (studioRaw) {
                MediaRecorder.AudioSource.UNPROCESSED
            } else {
                MediaRecorder.AudioSource.VOICE_COMMUNICATION
            }

            var recorder: AudioRecord? = null
            try {
                recorder = AudioRecord(
                    source,
                    sampleRate,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    minBuf * 2
                )
                if (recorder.state != AudioRecord.STATE_INITIALIZED) {
                    recorder.release()
                    recorder = AudioRecord(
                        MediaRecorder.AudioSource.MIC,
                        sampleRate,
                        AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT,
                        minBuf * 2
                    )
                }

                recorder.startRecording()
                val chunk = ByteArray(960) // 10ms @ 48kHz mono s16le
                while (running.get()) {
                    var offset = 0
                    while (offset < chunk.size && running.get()) {
                        val n = recorder.read(chunk, offset, chunk.size - offset)
                        if (n <= 0) break
                        offset += n
                    }
                    if (offset == chunk.size) {
                        onPcmFrame(chunk.copyOf(), muted)
                    }
                }
            } catch (_: Exception) {
            } finally {
                try { recorder?.stop() } catch (_: Exception) {}
                try { recorder?.release() } catch (_: Exception) {}
            }
        }, "usephone-audio").apply {
            priority = Thread.MAX_PRIORITY
            start()
        }
    }

    fun stop() {
        running.set(false)
        thread?.interrupt()
        thread = null
    }
}
