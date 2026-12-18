package com.usephone.sender

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.graphics.Matrix
import android.graphics.SurfaceTexture
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.view.Surface
import android.view.TextureView
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.SeekBar
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat

class MainActivity : AppCompatActivity(), StreamService.Listener {

    private lateinit var pairingPanel: View
    private lateinit var cameraPanel: View
    private lateinit var statusBanner: TextView
    private lateinit var discoveredContainer: LinearLayout
    private lateinit var ipInput: EditText
    private lateinit var codeInput: EditText
    private lateinit var qualityBtn: Button
    private lateinit var audioModeBtn: Button
    private lateinit var usbBtn: Button
    private lateinit var connectBtn: Button

    private lateinit var previewTexture: TextureView
    private lateinit var gridOverlay: GridOverlayView
    private lateinit var cameraHud: View
    private lateinit var liveBadge: TextView
    private lateinit var hudGridBtn: Button
    private lateinit var hudTorchBtn: Button
    private lateinit var hudMirrorBtn: Button
    private lateinit var hudMuteBtn: Button
    private lateinit var hudPauseBtn: Button
    private lateinit var hudFlipBtn: Button
    private lateinit var hudEndBtn: Button
    private lateinit var zoomSeek: SeekBar
    private lateinit var zoomVal: TextView
    private lateinit var evSeek: SeekBar
    private lateinit var evVal: TextView

    private var streamService: StreamService? = null
    private var serviceBound = false
    private var discoveryClient: DiscoveryClient? = null
    private var previewSurface: Surface? = null

    private var highRes1080p = true
    private var studioRawAudio = true
    private var zoomMin = 1.0f
    private var zoomMax = 4.0f
    private var evMin = -10
    private var evMax = 10

    private val prefs by lazy { getSharedPreferences("usephone", Context.MODE_PRIVATE) }

    private val permLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { grants ->
        if (grants[Manifest.permission.CAMERA] == true && grants[Manifest.permission.RECORD_AUDIO] == true) {
            beginStream()
        } else {
            statusBanner.text = "Camera & Microphone permissions are required."
        }
    }

    private val conn = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
            val b = service as StreamService.LocalBinder
            streamService = b.getService().also { it.listener = this@MainActivity }
            serviceBound = true
            if (previewSurface != null) streamService?.attachPreview(previewSurface)
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            streamService = null
            serviceBound = false
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        setContentView(R.layout.activity_main)

        bindViews()
        loadPrefs()
        setupListeners()

        val svcIntent = Intent(this, StreamService::class.java)
        startService(svcIntent)
        bindService(svcIntent, conn, Context.BIND_AUTO_CREATE)

        discoveryClient = DiscoveryClient(this) { targets ->
            runOnUiThread { renderDiscovered(targets) }
        }.also { it.start() }
    }

    private fun bindViews() {
        pairingPanel = findViewById(R.id.pairingPanel)
        cameraPanel = findViewById(R.id.cameraPanel)
        statusBanner = findViewById(R.id.statusBanner)
        discoveredContainer = findViewById(R.id.discoveredContainer)
        ipInput = findViewById(R.id.ipInput)
        codeInput = findViewById(R.id.codeInput)
        qualityBtn = findViewById(R.id.qualityBtn)
        audioModeBtn = findViewById(R.id.audioModeBtn)
        usbBtn = findViewById(R.id.usbBtn)
        connectBtn = findViewById(R.id.connectBtn)

        previewTexture = findViewById(R.id.previewTexture)
        gridOverlay = findViewById(R.id.gridOverlay)
        cameraHud = findViewById(R.id.cameraHud)
        liveBadge = findViewById(R.id.liveBadge)
        hudGridBtn = findViewById(R.id.hudGridBtn)
        hudTorchBtn = findViewById(R.id.hudTorchBtn)
        hudMirrorBtn = findViewById(R.id.hudMirrorBtn)
        hudMuteBtn = findViewById(R.id.hudMuteBtn)
        hudPauseBtn = findViewById(R.id.hudPauseBtn)
        hudFlipBtn = findViewById(R.id.hudFlipBtn)
        hudEndBtn = findViewById(R.id.hudEndBtn)
        zoomSeek = findViewById(R.id.zoomSeek)
        zoomVal = findViewById(R.id.zoomVal)
        evSeek = findViewById(R.id.evSeek)
        evVal = findViewById(R.id.evVal)
    }

    private fun loadPrefs() {
        ipInput.setText(prefs.getString("ip", ""))
        codeInput.setText(prefs.getString("code", ""))
        highRes1080p = prefs.getBoolean("1080p", true)
        studioRawAudio = prefs.getBoolean("raw_audio", true)
        updateToggleLabels()
    }

    private fun updateToggleLabels() {
        qualityBtn.text = if (highRes1080p) "1080p · 12 Mbps" else "720p · 6 Mbps"
        audioModeBtn.text = if (studioRawAudio) "Mic: Studio Raw" else "Mic: Voice AEC"
    }

    private fun setupListeners() {
        qualityBtn.setOnClickListener {
            highRes1080p = !highRes1080p
            prefs.edit().putBoolean("1080p", highRes1080p).apply()
            updateToggleLabels()
        }

        audioModeBtn.setOnClickListener {
            studioRawAudio = !studioRawAudio
            prefs.edit().putBoolean("raw_audio", studioRawAudio).apply()
            updateToggleLabels()
        }

        usbBtn.setOnClickListener {
            ipInput.setText("127.0.0.1")
            checkAndStart()
        }

        connectBtn.setOnClickListener { checkAndStart() }

        previewTexture.surfaceTextureListener = object : TextureView.SurfaceTextureListener {
            override fun onSurfaceTextureAvailable(st: SurfaceTexture, w: Int, h: Int) {
                previewSurface = Surface(st)
                streamService?.attachPreview(previewSurface)
                configurePreviewTransform(w, h)
            }

            override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, w: Int, h: Int) {
                configurePreviewTransform(w, h)
            }

            override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean {
                streamService?.attachPreview(null)
                previewSurface?.release()
                previewSurface = null
                return true
            }

            override fun onSurfaceTextureUpdated(st: SurfaceTexture) {}
        }

        cameraPanel.setOnClickListener {
            cameraHud.visibility = if (cameraHud.visibility == View.VISIBLE) View.GONE else View.VISIBLE
        }

        hudGridBtn.setOnClickListener {
            val modes = GridOverlayView.Mode.entries
            gridOverlay.mode = modes[(gridOverlay.mode.ordinal + 1) % modes.size]
            hudGridBtn.text = "Grid: ${gridOverlay.mode.name.lowercase()}"
        }

        hudTorchBtn.setOnClickListener {
            val on = streamService?.toggleTorch() == true
            hudTorchBtn.text = if (on) "Flash: On" else "Flash"
        }

        hudMirrorBtn.setOnClickListener {
            val svc = streamService ?: return@setOnClickListener
            svc.mirrorOutput = !svc.mirrorOutput
            hudMirrorBtn.text = if (svc.mirrorOutput) "Mirror: On" else "Mirror"
        }

        hudMuteBtn.setOnClickListener {
            val muted = streamService?.toggleMute() == true
            hudMuteBtn.text = if (muted) "Muted" else "Mic On"
        }

        hudPauseBtn.setOnClickListener {
            val paused = streamService?.togglePause() == true
            hudPauseBtn.text = if (paused) "▶" else "❚❚"
        }

        hudFlipBtn.setOnClickListener {
            streamService?.flipCamera()
        }

        hudEndBtn.setOnClickListener {
            streamService?.stopStreaming()
            showPairingUI()
        }

        zoomSeek.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(sb: SeekBar?, p: Int, fromUser: Boolean) {
                if (!fromUser) return
                val z = zoomMin + (p / 100f) * (zoomMax - zoomMin)
                zoomVal.text = String.format("%.1fx", z)
                streamService?.setZoom(z)
            }
            override fun onStartTrackingTouch(sb: SeekBar?) {}
            override fun onStopTrackingTouch(sb: SeekBar?) {}
        })

        evSeek.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(sb: SeekBar?, p: Int, fromUser: Boolean) {
                if (!fromUser) return
                val ev = evMin + p
                evVal.text = ev.toString()
                streamService?.setExposure(ev)
            }
            override fun onStartTrackingTouch(sb: SeekBar?) {}
            override fun onStopTrackingTouch(sb: SeekBar?) {}
        })
    }

    private fun configurePreviewTransform(viewW: Int, viewH: Int) {
        if (viewW == 0 || viewH == 0) return
        val rot = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) display?.rotation ?: Surface.ROTATION_0 else @Suppress("DEPRECATION") windowManager.defaultDisplay.rotation
        val m = Matrix()
        val cx = viewW / 2f
        val cy = viewH / 2f
        if (rot == Surface.ROTATION_90 || rot == Surface.ROTATION_270) {
            val scaleX = viewH.toFloat() / viewW
            val scaleY = viewW.toFloat() / viewH
            m.postScale(scaleX, scaleY, cx, cy)
            m.postRotate((90 * (rot - 2)).toFloat(), cx, cy)
        } else if (rot == Surface.ROTATION_180) {
            m.postRotate(180f, cx, cy)
        }
        previewTexture.setTransform(m)
    }

    private fun renderDiscovered(targets: List<PcTarget>) {
        discoveredContainer.removeAllViews()
        if (targets.isEmpty()) return
        statusBanner.text = "Found ${targets.size} computer(s) on Wi-Fi — tap to connect:"
        for (t in targets) {
            val btn = Button(this).apply {
                text = "Connect to ${t.host} (${t.ip}) · Code ${t.code}"
                setAllCaps(false)
                setOnClickListener {
                    ipInput.setText(t.ip)
                    codeInput.setText(t.code)
                    checkAndStart()
                }
            }
            discoveredContainer.addView(btn)
        }
    }

    private fun checkAndStart() {
        val needed = mutableListOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        val missing = needed.filter {
            ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isEmpty()) {
            beginStream()
        } else {
            permLauncher.launch(missing.toTypedArray())
        }
    }

    private fun beginStream() {
        val ip = ipInput.text.toString().trim()
        val code = codeInput.text.toString().trim()
        if (ip.isEmpty() || code.length != 6) {
            statusBanner.text = "Enter your computer's IP (or tap a discovered PC) and the 6-digit code."
            return
        }
        prefs.edit().putString("ip", ip).putString("code", code).apply()

        val w = if (highRes1080p) 1920 else 1280
        val h = if (highRes1080p) 1080 else 720
        val bitrate = if (highRes1080p) 12_000_000 else 6_000_000

        showCameraUI()
        streamService?.startStreaming(
            host = ip,
            port = Protocol.DEFAULT_TCP_PORT,
            code = code,
            width = w,
            height = h,
            fps = 30,
            bitrate = bitrate,
            studioRawAudio = studioRawAudio,
            preview = previewSurface
        )
    }

    private fun showCameraUI() {
        pairingPanel.visibility = View.GONE
        cameraPanel.visibility = View.VISIBLE
        cameraHud.visibility = View.VISIBLE
    }

    private fun showPairingUI() {
        cameraPanel.visibility = View.GONE
        pairingPanel.visibility = View.VISIBLE
    }

    override fun onStateChanged(connected: Boolean, status: String, delayMs: Long) {
        runOnUiThread {
            if (connected) {
                val res = if (highRes1080p) "1080p" else "720p"
                val delayStr = if (delayMs > 0) " · ${delayMs}ms" else ""
                liveBadge.text = "● LIVE · $res$delayStr"
            } else {
                statusBanner.text = status
                if (cameraPanel.visibility == View.VISIBLE) {
                    showPairingUI()
                }
            }
        }
    }

    override fun onCameraCaps(zoomMin: Float, zoomMax: Float, evMin: Int, evMax: Int, hasFlash: Boolean, isFront: Boolean) {
        runOnUiThread {
            this.zoomMin = zoomMin
            this.zoomMax = zoomMax.coerceAtLeast(zoomMin + 0.1f)
            this.evMin = evMin
            this.evMax = evMax
            zoomSeek.progress = 0
            zoomVal.text = String.format("%.1fx", zoomMin)
            evSeek.max = (evMax - evMin).coerceAtLeast(1)
            evSeek.progress = -evMin.coerceAtMost(0)
            evVal.text = "0"
            hudTorchBtn.visibility = if (hasFlash) View.VISIBLE else View.GONE
        }
    }

    override fun onDestroy() {
        discoveryClient?.stop()
        if (serviceBound) {
            unbindService(conn)
            serviceBound = false
        }
        super.onDestroy()
    }
}
