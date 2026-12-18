package com.usephone.sender

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.util.AttributeSet
import android.view.View

class GridOverlayView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null
) : View(context, attrs) {

    enum class Mode { OFF, THIRDS, CROSSHAIR }

    var mode: Mode = Mode.OFF
        set(value) {
            field = value
            invalidate()
        }

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.argb(95, 255, 255, 255)
        strokeWidth = 2f
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val w = width.toFloat()
        val h = height.toFloat()
        when (mode) {
            Mode.OFF -> return
            Mode.THIRDS -> {
                canvas.drawLine(w / 3f, 0f, w / 3f, h, paint)
                canvas.drawLine(2f * w / 3f, 0f, 2f * w / 3f, h, paint)
                canvas.drawLine(0f, h / 3f, w, h / 3f, paint)
                canvas.drawLine(0f, 2f * h / 3f, w, 2f * h / 3f, paint)
            }
            Mode.CROSSHAIR -> {
                canvas.drawLine(w / 2f, 0f, w / 2f, h, paint)
                canvas.drawLine(0f, h / 2f, w, h / 2f, paint)
            }
        }
    }
}
