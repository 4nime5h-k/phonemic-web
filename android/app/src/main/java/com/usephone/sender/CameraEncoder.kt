package com.usephone.sender

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Rect
import android.hardware.camera2.*
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.util.Range
import android.util.Size
import android.view.OrientationEventListener
import android.view.Surface
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicBoolean

class CameraEncoder(
    private val context: Context,
    private val onH264Frame: (nalBytes: ByteArray, rotationDeg: Int, isKeyFrame: Boolean) -> Unit,
    private val onCameraCapabilities: (zoomMin: Float, zoomMax: Float, evMin: Int, evMax: Int, hasFlash: Boolean, isFront: Boolean) -> Unit,
    private val onError: (String) -> Unit
) {
    private val cameraManager = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
    private var bgThread: HandlerThread? = null
    private var bgHandler: Handler? = null

    private var cameraDevice: CameraDevice? = null
    private var captureSession: CameraCaptureSession? = null
    private var requestBuilder: CaptureRequest.Builder? = null
    private var mediaCodec: MediaCodec? = null
    private var encoderInputSurface: Surface? = null
    private var previewSurface: Surface? = null

    private var orientationListener: OrientationEventListener? = null
    @Volatile private var snappedDeviceOrientation = 0
    private var sensorOrientation = 90
    private var isFront = false

    private var currentWidth = 1920
    private var currentHeight = 1080
    private var currentFps = 30
    private var currentBitrate = 12_000_000

    private var activeArraySize: Rect? = null
    private var zoomRatio = 1.0f
    private var maxZoom = 1.0f
    private var minZoom = 1.0f
    private var evComp = 0
    private var evRange = Range(0, 0)
    private var torchEnabled = false
    private var hasFlash = false
    private var currentCameraId: String? = null

    private val running = AtomicBoolean(false)
    private var csdCache: ByteArray? = null

    private val lensIds = mutableListOf<String>()
    private var lensIndex = 0

    init {
        refreshCameraList()
    }

    private fun refreshCameraList() {
        lensIds.clear()
        try {
            val all = cameraManager.cameraIdList
            // Prefer back primary first or front primary first — put front first, then back lenses
            val front = mutableListOf<String>()
            val back = mutableListOf<String>()
            for (id in all) {
                val chars = cameraManager.getCameraCharacteristics(id)
                val facing = chars.get(CameraCharacteristics.LENS_FACING)
                if (facing == CameraCharacteristics.LENS_FACING_FRONT) front.add(id)
                else if (facing == CameraCharacteristics.LENS_FACING_BACK) back.add(id)
            }
            lensIds.addAll(front)
            lensIds.addAll(back)
            if (lensIds.isEmpty()) lensIds.addAll(all)
        } catch (_: Exception) {}
    }

    fun start(width: Int, height: Int, fps: Int, bitrate: Int, preview: Surface?) {
        currentWidth = width
        currentHeight = height
        currentFps = fps
        currentBitrate = bitrate
        previewSurface = preview

        if (running.getAndSet(true)) return

        bgThread = HandlerThread("usephone-cam").apply { start() }
        bgHandler = Handler(bgThread!!.looper)

        orientationListener = object : OrientationEventListener(context) {
            override fun onOrientationChanged(orientation: Int) {
                if (orientation == ORIENTATION_UNKNOWN) return
                snappedDeviceOrientation = ((orientation + 45) / 90 * 90) % 360
            }
        }
        orientationListener?.enable()

        bgHandler?.post { openSelectedCamera() }
    }

    fun updatePreviewSurface(surface: Surface?) {
        previewSurface = surface
        if (!running.get()) return
        bgHandler?.post { recreateSession() }
    }

    fun flipLens() {
        if (lensIds.size <= 1) return
        lensIndex = (lensIndex + 1) % lensIds.size
        torchEnabled = false
        zoomRatio = 1.0f
        evComp = 0
        if (running.get()) {
            bgHandler?.post {
                closeCameraOnly()
                openSelectedCamera()
            }
        }
    }

    fun setZoom(zoom: Float) {
        zoomRatio = zoom.coerceIn(minZoom, maxZoom)
        bgHandler?.post { applyRequestParams() }
    }

    fun setExposure(ev: Int) {
        evComp = ev.coerceIn(evRange.lower, evRange.upper)
        bgHandler?.post { applyRequestParams() }
    }

    fun toggleTorch(): Boolean {
        if (!hasFlash || isFront) return false
        torchEnabled = !torchEnabled
        bgHandler?.post { applyRequestParams() }
        return torchEnabled
    }

    fun requestKeyFrame() {
        try {
            val b = Bundle().apply { putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0) }
            mediaCodec?.setParameters(b)
        } catch (_: Exception) {}
    }

    private fun computeOutputRotation(): Int {
        val dev = if (isFront) -snappedDeviceOrientation else snappedDeviceOrientation
        return (sensorOrientation + dev + 360) % 360
    }

    @SuppressLint("MissingPermission")
    private fun openSelectedCamera() {
        if (lensIds.isEmpty()) {
            onError("No camera found on device")
            return
        }
        val camId = lensIds[lensIndex.coerceIn(0, lensIds.lastIndex)]
        currentCameraId = camId

        try {
            val chars = cameraManager.getCameraCharacteristics(camId)
            sensorOrientation = chars.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 90
            isFront = chars.get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_FRONT
            activeArraySize = chars.get(CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE)
            hasFlash = chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val zr = chars.get(CameraCharacteristics.CONTROL_ZOOM_RATIO_RANGE)
                minZoom = zr?.lower ?: 1.0f
                maxZoom = zr?.upper ?: 1.0f
            } else {
                minZoom = 1.0f
                maxZoom = (chars.get(CameraCharacteristics.SCALER_AVAILABLE_MAX_DIGITAL_ZOOM) ?: 1.0f).coerceAtLeast(1.0f)
            }
            evRange = chars.get(CameraCharacteristics.CONTROL_AE_COMPENSATION_RANGE) ?: Range(0, 0)

            val map = chars.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
            val sizes = map?.getOutputSizes(MediaCodec::class.java) ?: arrayOf(Size(1280, 720))
            val chosen = chooseBestSize(sizes, currentWidth, currentHeight)
            currentWidth = chosen.width
            currentHeight = chosen.height

            onCameraCapabilities(minZoom, maxZoom, evRange.lower, evRange.upper, hasFlash && !isFront, isFront)

            setupEncoder(currentWidth, currentHeight, currentFps, currentBitrate)

            cameraManager.openCamera(camId, object : CameraDevice.StateCallback() {
                override fun onOpened(camera: CameraDevice) {
                    cameraDevice = camera
                    recreateSession()
                }

                override fun onDisconnected(camera: CameraDevice) {
                    camera.close()
                    cameraDevice = null
                }

                override fun onError(camera: CameraDevice, error: Int) {
                    camera.close()
                    cameraDevice = null
                    onError("Camera error ($error)")
                }
            }, bgHandler)
        } catch (e: Exception) {
            onError("Camera open failed: ${e.message}")
        }
    }

    private fun chooseBestSize(sizes: Array<Size>, targetW: Int, targetH: Int): Size {
        val exact = sizes.firstOrNull { it.width == targetW && it.height == targetH }
        if (exact != null) return exact
        return sizes
            .filter { it.width <= 1920 && it.height <= 1080 }
            .minByOrNull {
                kotlin.math.abs(it.width - targetW) + kotlin.math.abs(it.height - targetH)
            } ?: sizes.first()
    }

    private fun setupEncoder(w: Int, h: Int, fps: Int, bitrate: Int) {
        releaseEncoderOnly()
        csdCache = null

        val fmt = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, w, h).apply {
            setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
            setInteger(MediaFormat.KEY_BIT_RATE, bitrate)
            setInteger(MediaFormat.KEY_FRAME_RATE, fps)
            setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
            setInteger(MediaFormat.KEY_BITRATE_MODE, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_VBR)
            setInteger(MediaFormat.KEY_PRIORITY, 0)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                setInteger(MediaFormat.KEY_LATENCY, 0)
            }
        }

        val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
        codec.setCallback(object : MediaCodec.Callback() {
            override fun onInputBufferAvailable(mc: MediaCodec, index: Int) {}

            override fun onOutputBufferAvailable(mc: MediaCodec, index: Int, info: MediaCodec.BufferInfo) {
                if (!running.get()) {
                    try { mc.releaseOutputBuffer(index, false) } catch (_: Exception) {}
                    return
                }
                try {
                    val buf: ByteBuffer? = mc.getOutputBuffer(index)
                    if (buf != null && info.size > 0) {
                        buf.position(info.offset)
                        buf.limit(info.offset + info.size)
                        val bytes = ByteArray(info.size)
                        buf.get(bytes)

                        val isConfig = (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0
                        val isKey = (info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0

                        if (isConfig) {
                            csdCache = bytes
                        } else {
                            val payload = if (isKey && csdCache != null) {
                                csdCache!! + bytes
                            } else {
                                bytes
                            }
                            onH264Frame(payload, computeOutputRotation(), isKey)
                        }
                    }
                    mc.releaseOutputBuffer(index, false)
                } catch (_: Exception) {}
            }

            override fun onError(mc: MediaCodec, e: MediaCodec.CodecException) {
                onError("Encoder error: ${e.message}")
            }

            override fun onOutputFormatChanged(mc: MediaCodec, format: MediaFormat) {}
        }, bgHandler)

        codec.configure(fmt, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        encoderInputSurface = codec.createInputSurface()
        codec.start()
        mediaCodec = codec
    }

    private fun recreateSession() {
        val cam = cameraDevice ?: return
        val encSurf = encoderInputSurface ?: return

        try {
            captureSession?.close()
            captureSession = null

            val targets = mutableListOf(encSurf)
            val prev = previewSurface
            if (prev != null && prev.isValid) {
                targets.add(prev)
            }

            val builder = cam.createCaptureRequest(CameraDevice.TEMPLATE_RECORD).apply {
                targets.forEach { addTarget(it) }
                set(CaptureRequest.CONTROL_MODE, CameraMetadata.CONTROL_MODE_AUTO)
                set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_VIDEO)
                set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, Range(currentFps, currentFps))
                set(CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE, CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE_ON)
            }
            requestBuilder = builder
            applyZoomAndEvToBuilder(builder)

            @Suppress("DEPRECATION")
            cam.createCaptureSession(targets, object : CameraCaptureSession.StateCallback() {
                override fun onConfigured(session: CameraCaptureSession) {
                    if (cameraDevice == null) return
                    captureSession = session
                    try {
                        session.setRepeatingRequest(builder.build(), null, bgHandler)
                    } catch (_: Exception) {}
                }

                override fun onConfigureFailed(session: CameraCaptureSession) {
                    onError("Camera session config failed")
                }
            }, bgHandler)
        } catch (_: Exception) {}
    }

    private fun applyZoomAndEvToBuilder(builder: CaptureRequest.Builder) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && maxZoom > minZoom) {
            builder.set(CaptureRequest.CONTROL_ZOOM_RATIO, zoomRatio)
        } else if (activeArraySize != null && zoomRatio > 1.0f) {
            val rect = activeArraySize!!
            val cropW = (rect.width() / zoomRatio).toInt()
            val cropH = (rect.height() / zoomRatio).toInt()
            val dx = (rect.width() - cropW) / 2
            val dy = (rect.height() - cropH) / 2
            builder.set(CaptureRequest.SCALER_CROP_REGION, Rect(dx, dy, dx + cropW, dy + cropH))
        }
        builder.set(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, evComp)
        if (hasFlash && !isFront) {
            builder.set(
                CaptureRequest.FLASH_MODE,
                if (torchEnabled) CaptureRequest.FLASH_MODE_TORCH else CaptureRequest.FLASH_MODE_OFF
            )
        }
    }

    private fun applyRequestParams() {
        val session = captureSession ?: return
        val builder = requestBuilder ?: return
        try {
            applyZoomAndEvToBuilder(builder)
            session.setRepeatingRequest(builder.build(), null, bgHandler)
        } catch (_: Exception) {}
    }

    private fun closeCameraOnly() {
        try { captureSession?.close() } catch (_: Exception) {}
        captureSession = null
        try { cameraDevice?.close() } catch (_: Exception) {}
        cameraDevice = null
        releaseEncoderOnly()
    }

    private fun releaseEncoderOnly() {
        try { mediaCodec?.stop() } catch (_: Exception) {}
        try { mediaCodec?.release() } catch (_: Exception) {}
        mediaCodec = null
        try { encoderInputSurface?.release() } catch (_: Exception) {}
        encoderInputSurface = null
    }

    fun stop() {
        if (!running.getAndSet(false)) return
        orientationListener?.disable()
        orientationListener = null
        bgHandler?.post {
            closeCameraOnly()
            bgThread?.quitSafely()
        }
        bgThread = null
        bgHandler = null
    }

    fun getResolutionLabel(): String = "${currentWidth}x${currentHeight}"
    fun getIsFront(): Boolean = isFront
}
