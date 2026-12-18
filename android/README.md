# usephone Android Companion (Kotlin)

Native Android companion app (`.apk`) for **usephone**, enabling background streaming and full **Extend Display** control.

## Planned Architecture
- **CameraX**: Hardware-accelerated 1080p/720p camera capture with manual ISO, shutter, white balance, focus, and zoom controls.
- **AudioRecord**: Low-latency 48 kHz mono PCM capture in a Foreground Service so the mic stays active even when the screen locks or you switch apps.
- **MediaCodec**: Hardware H.264/HEVC encoding and decoding for the 3rd Extended Display stream from the desktop app.
- **AccessibilityService**: Remote touch/gesture, keyboard, and app-control forwarding between the desktop mouse/keyboard and Android.
