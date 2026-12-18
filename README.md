# usephone

High-precision **1080p H.264 Camera** and **48 kHz Studio Mic** from your phone to Linux, with an always-ready virtual webcam (`PhoneCam`) and virtual microphone (`Phone Mic`) for Google Meet, Zoom, and Discord.

## Architecture

```mermaid
flowchart LR
    Phone["📱 Android App (Camera2 + MediaCodec)"] -->|"H.264 12Mbps + 48kHz PCM (Wi-Fi / USB)"| Daemon["⚡ usephone Linux Daemon"]
    Daemon -->|"1920×1080 YUV420 (Always-Ready)"| Cam["📷 PhoneCam (/dev/video0)"]
    Daemon -->|"48kHz s16le (10ms)"| Mic["🎙️ Phone Mic (PipeWire)"]
    Cam --> Apps["Google Meet / Zoom / Discord"]
    Mic --> Apps
```

## Ubuntu Setup

Run once in your terminal:

```bash
git clone https://github.com/4nime5h-k/phonemic-web.git ~/.usephone && ~/.usephone/scripts/setup-linux.sh
```

Build and install the Android app onto your phone via USB (`openjdk-21-jdk-headless` required):

```bash
cd ~/.usephone/android && ./gradlew assembleDebug && adb install -r app/build/outputs/apk/debug/app-debug.apk
```

1. Open **usephone** on your phone — it auto-discovers your PC on Wi-Fi (or tap **USB** after `adb forward tcp:19838 tcp:19838`).
2. Open **`http://localhost:19837/#receive`** on your computer for live preview, rotation, mirror, and color controls.
3. Pick **`PhoneCam`** and **`Phone Mic`** in Google Meet, Zoom, or Discord.

<details>
<summary>Uninstall Linux virtual devices anytime</summary>

```bash
~/.usephone/scripts/uninstall-linux.sh
```

</details>

## Features

| Component | Highlights |
| :--- | :--- |
| **Android App (`android/`)** | Hardware `Camera2` + `MediaCodec` (`1080p @ 12 Mbps` / `720p @ 6 Mbps`), `48 kHz` studio PCM audio, exact sensor orientation (`0/90/180/270`), front/back lens flip, zoom, exposure, flash, grid, foreground service |
| **Linux Daemon (`scripts/bridge.py`)** | Keeps `/dev/video0` continuously fed at `1920×1080` so Meet always detects `PhoneCam`, `lanczos` scaling, live rotate/mirror/EQ, `pacat` 10ms virtual mic, UDP LAN auto-discovery |
| **Web Hub (`#receive` / `#setup`)** | Live preview, 6-digit pairing code, LAN IP display, color/rotation controls, plus WebRTC browser fallback for iOS/desktop |
