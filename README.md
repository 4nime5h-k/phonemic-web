# usephone (PhoneMic Web)

Turn any phone into a low-delay wireless **Microphone** and **Camera** for your computer (Windows, macOS, Linux) — free, peer-to-peer via WebRTC + PeerJS, zero accounts, zero stored audio or video.

## Ubuntu Quick Start (One Command, Zero OBS)

```bash
git clone https://github.com/4nime5h-k/phonemic-web.git ~/.phonemic && ~/.phonemic/scripts/setup-linux.sh
```

This sets up:
- **`Phone Mic`** — PipeWire/PulseAudio virtual microphone (`PhoneMic_Output` sink → `Phone Mic` source).
- **`PhoneCam`** — `v4l2loopback` virtual camera (`/dev/video0`, persisted across reboots).
- **`usephone-bridge.service`** — Background `systemd --user` GStreamer (`webrtcbin` → `v4l2sink`) bridge on `127.0.0.1:19837` that feeds HD video directly into `/dev/video0` without OBS and without browser background-tab throttling.

### Connect & Use
1. Open the website (`/#setup`), pick **`PhoneMic_Output`**, and click **Test tone** (once per computer).
2. Open **`Receiver`** (`/#receive`) on your computer to get your persistent 6-digit code and confirm **Virtual Cam Ready (PhoneCam · HD)**.
3. Open **`Sender`** (`/#send`) on your phone, enter the 6-digit code, pick **Mic**, **Cam**, or **Mic + Cam**, and tap to connect.
4. In Google Meet, Zoom, or Discord, select **`Phone Mic`** as your microphone and **`PhoneCam`** as your camera.

To remove the Linux virtual devices and background bridge anytime:
```bash
~/.phonemic/scripts/uninstall-linux.sh
```

## Features

- **Native-Speed Virtual Camera Bridge**: Local `127.0.0.1` loopback WebRTC → GStreamer (`webrtcbin` → `videoflip` → `videobalance` → `v4l2sink` `1280x720 YUY2`), with automatic `ffmpeg` fallback.
- **Sender Camera App UI**: Tap the preview on `#send` for an interactive HUD with **Fullscreen** mode, **Flip Camera** (Front/Back live switching), **Pause/Resume**, **Grid** (`Off` / `Thirds` / `Crosshair`), **Filters** drawer (presets + sliders synced live to the receiver), and **Settings** drawer (Mirror + dynamic `getCapabilities()` hardware controls).
- **Receiver Controls**: **Rotate** (`0°` / `90°` / `180°` / `270°`), **Mirror**, and look filters (`Brightness`, `Contrast`, `Saturation`, `Warmth`, plus presets `none`/`clean`/`warm`/`cinematic`/`mono`) applied directly in GStreamer/preview.
- **Persistent 6-digit Code & Auto-Reconnect**: Stored in `localStorage` (`usephone_code`) and reconnects automatically on mobile `visibilitychange`.
- **Low-Delay Opus Audio**: Mono 48 kHz, 10–20 ms frames, in-band FEC, no DTX, `AudioWorklet` playout, and remembered `setSinkId()` routing.
