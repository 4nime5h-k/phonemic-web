package com.usephone.sender

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.Binder
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.view.Surface
import org.json.JSONObject
import java.io.DataInputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.atomic.AtomicBoolean

class StreamService : Service() {

    inner class LocalBinder : Binder() {
        fun getService(): StreamService = this@StreamService
    }

    interface Listener {
        fun onStateChanged(connected: Boolean, status: String, delayMs: Long)
        fun onCameraCaps(zoomMin: Float, zoomMax: Float, evMin: Int, evMax: Int, hasFlash: Boolean, isFront: Boolean)
    }

    private val binder = LocalBinder()
    var listener: Listener? = null

    private var wakeLock: PowerManager.WakeLock? = null
    private var cameraEncoder: CameraEncoder? = null
    private var audioStreamer: AudioStreamer? = null

    private val running = AtomicBoolean(false)
    private val sendQueue = ArrayBlockingQueue<ByteArray>(90)
    private var netThread: Thread? = null
    private var pingThread: Thread? = null
    private var socket: Socket? = null

    @Volatile var isConnected = false
    @Volatile var isMuted = false
    @Volatile var isPaused = false
    @Volatile var mirrorOutput = false

    private var previewSurface: Surface? = null
    private var lastPingSentMs = 0L

    override fun onBind(intent: Intent?): IBinder = binder

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        return START_NOT_STICKY
    }

    fun startStreaming(
        host: String,
        port: Int,
        code: String,
        width: Int,
        height: Int,
        fps: Int,
        bitrate: Int,
        studioRawAudio: Boolean,
        preview: Surface?
    ) {
        stopStreaming()
        previewSurface = preview
        running.set(true)
        isPaused = false
        isMuted = false

        val pm = getSystemService(POWER_SERVICE) as PowerManager
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "usephone::stream").apply {
            acquire(6 * 60 * 60 * 1000L)
        }

        startForeground(101, buildNotification("Connecting to $host…"))
        listener?.onStateChanged(false, "Connecting to $host…", 0)

        netThread = Thread({
            try {
                val s = Socket()
                s.tcpNoDelay = true
                s.sendBufferSize = 256 * 1024
                s.connect(InetSocketAddress(host, port), 5000)
                socket = s

                val out = s.getOutputStream()
                val inp = DataInputStream(s.getInputStream())

                val hello = JSONObject().apply {
                    put("code", code)
                    put("device", "${Build.MANUFACTURER} ${Build.MODEL}")
                    put("width", width)
                    put("height", height)
                    put("fps", fps)
                }.toString().toByteArray(Charsets.UTF_8)

                out.write(Protocol.pack(Protocol.PKT_HELLO, 0, hello))
                out.flush()

                val ackType = inp.readByte()
                inp.readByte()
                val ackLen = inp.readInt()
                val ackBuf = ByteArray(ackLen)
                inp.readFully(ackBuf)
                val ackObj = JSONObject(String(ackBuf, Charsets.UTF_8))
                if (ackType != Protocol.PKT_ACK || !ackObj.optBoolean("ok", false)) {
                    val err = ackObj.optString("error", "Rejected by computer")
                    listener?.onStateChanged(false, err, 0)
                    stopStreaming()
                    return@Thread
                }

                isConnected = true
                val pcHost = ackObj.optString("host", host)
                updateNotification("Live on $pcHost ($width×$height)")
                listener?.onStateChanged(true, "Live on $pcHost", 0)

                startMedia(width, height, fps, bitrate, studioRawAudio)
                startReaderAndPing(inp)
                writerLoop(out)
            } catch (e: Exception) {
                if (running.get()) {
                    listener?.onStateChanged(false, "Connection failed: ${e.message}", 0)
                }
            } finally {
                if (running.get()) {
                    stopStreaming()
                }
            }
        }, "usephone-net").apply { start() }
    }

    private fun startMedia(width: Int, height: Int, fps: Int, bitrate: Int, studioRawAudio: Boolean) {
        cameraEncoder = CameraEncoder(
            context = this,
            onH264Frame = { nal, rotDeg, isKey ->
                if (!isConnected || isPaused) return@CameraEncoder
                val rotCode = (rotDeg / 90) and 0x03
                val flags = rotCode or (if (mirrorOutput) 0x04 else 0)
                val pkt = Protocol.pack(Protocol.PKT_VIDEO_H264, flags, nal)
                if (!sendQueue.offer(pkt)) {
                    // Drop oldest queued packet if Wi-Fi congested, keeping keyframe or newest frame
                    if (isKey) {
                        sendQueue.clear()
                        sendQueue.offer(pkt)
                    }
                }
            },
            onCameraCapabilities = { zMin, zMax, evMin, evMax, flash, front ->
                listener?.onCameraCaps(zMin, zMax, evMin, evMax, flash, front)
            },
            onError = { err ->
                listener?.onStateChanged(isConnected, err, 0)
            }
        ).also {
            it.start(width, height, fps, bitrate, previewSurface)
        }

        audioStreamer = AudioStreamer(studioRawAudio) { pcm, muted ->
            if (!isConnected) return@AudioStreamer
            val flags = if (muted || isPaused) 0x01 else 0x00
            val pkt = Protocol.pack(Protocol.PKT_AUDIO_PCM, flags, pcm)
            sendQueue.offer(pkt)
        }.also {
            it.start()
        }
    }

    private fun writerLoop(out: OutputStream) {
        while (running.get()) {
            val pkt = sendQueue.take()
            out.write(pkt)
            if (sendQueue.isEmpty()) out.flush()
        }
    }

    private fun startReaderAndPing(inp: DataInputStream) {
        pingThread = Thread({
            try {
                while (running.get() && isConnected) {
                    lastPingSentMs = System.currentTimeMillis()
                    val ping = JSONObject().apply {
                        put("type", "ping")
                        put("t", lastPingSentMs)
                    }.toString().toByteArray(Charsets.UTF_8)
                    sendQueue.offer(Protocol.pack(Protocol.PKT_CONTROL, 0, ping))
                    Thread.sleep(1500)
                }
            } catch (_: Exception) {}
        }, "usephone-ping").apply { start() }

        Thread({
            try {
                while (running.get()) {
                    val t = inp.readByte()
                    inp.readByte()
                    val len = inp.readInt()
                    val buf = ByteArray(len)
                    inp.readFully(buf)
                    if (t == Protocol.PKT_ACK) {
                        val obj = JSONObject(String(buf, Charsets.UTF_8))
                        if (obj.optString("type") == "pong") {
                            val rtt = (System.currentTimeMillis() - obj.optLong("t", lastPingSentMs)).coerceAtLeast(1)
                            listener?.onStateChanged(true, "Streaming", rtt / 2)
                        }
                    }
                }
            } catch (_: Exception) {}
        }, "usephone-rx").start()
    }

    fun attachPreview(surface: Surface?) {
        previewSurface = surface
        cameraEncoder?.updatePreviewSurface(surface)
    }

    fun flipCamera() = cameraEncoder?.flipLens()
    fun setZoom(z: Float) = cameraEncoder?.setZoom(z)
    fun setExposure(ev: Int) = cameraEncoder?.setExposure(ev)
    fun toggleTorch(): Boolean = cameraEncoder?.toggleTorch() ?: false
    fun getIsFront(): Boolean = cameraEncoder?.getIsFront() ?: false

    fun toggleMute(): Boolean {
        isMuted = !isMuted
        audioStreamer?.muted = isMuted
        return isMuted
    }

    fun togglePause(): Boolean {
        isPaused = !isPaused
        if (!isPaused) cameraEncoder?.requestKeyFrame()
        return isPaused
    }

    fun stopStreaming() {
        running.set(false)
        isConnected = false
        sendQueue.clear()
        cameraEncoder?.stop()
        cameraEncoder = null
        audioStreamer?.stop()
        audioStreamer = null
        try { socket?.close() } catch (_: Exception) {}
        socket = null
        netThread?.interrupt()
        pingThread?.interrupt()
        try { wakeLock?.release() } catch (_: Exception) {}
        wakeLock = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        listener?.onStateChanged(false, "Disconnected", 0)
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val ch = NotificationChannel("usephone_stream", "usephone Stream", NotificationManager.IMPORTANCE_LOW)
            getSystemService(NotificationManager::class.java).createNotificationChannel(ch)
        }
    }

    private fun updateNotification(text: String) {
        getSystemService(NotificationManager::class.java).notify(101, buildNotification(text))
    }

    private fun buildNotification(text: String): Notification {
        val openIntent = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return Notification.Builder(this, "usephone_stream")
            .setContentTitle("usephone")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.presence_video_online)
            .setContentIntent(openIntent)
            .setOngoing(true)
            .build()
    }

    override fun onDestroy() {
        stopStreaming()
        super.onDestroy()
    }
}
