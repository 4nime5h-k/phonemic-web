# usephone (PhoneMic Web)

Turn any phone into a low-delay wireless **Microphone** and **Camera** for your computer (Windows, macOS, Linux) — free, peer-to-peer via WebRTC + PeerJS, zero accounts, zero stored audio or video.

## Ubuntu Quick Start (One Command, Zero OBS)

```bash
git clone https://github.com/4nime5h-k/phonemic-web.git ~/.phonemic && ~/.phonemic/scripts/setup-linux.sh
```

This sets up **`Phone Mic`** (PipeWire/PulseAudio), **`PhoneCam`** (`v4l2loopback` at `/dev/video0`), and a background systemd user service (`usephone-bridge.service`) that feeds frames directly from the browser to `/dev/video0` — no OBS needed.

1. Open the website (`/#setup`), pick **`PhoneMic_Output`**, and test the tone (once per computer).
2. Open **`Receiver`** (`/#receive`) on your computer to get your persistent 6-digit code.
3. Open **`Sender`** (`/#send`) on your phone, enter the 6-digit code, pick **Mic**, **Cam**, or **Mic + Cam**, and tap to connect.
4. In Google Meet, Zoom, or Discord, select **`Phone Mic`** as your microphone and **`PhoneCam`** as your camera.

To remove the Linux virtual devices and background bridge anytime:
```bash
~/.phonemic/scripts/uninstall-linux.sh
```

## Features

- **Persistent 6-digit code**: Stored in `localStorage` (`usephone_code`) so refreshes never drop your code; rotates only when you click **New Code** or **Disconnect**.
- **Auto-reconnect**: Mobile `visibilitychange` automatically reconnects to the saved code when returning from background/recents.
- **Low-delay Opus audio**: Mono 48 kHz, 10–20 ms frames, in-band FEC, no DTX (`m=audio`-only SDP munging), `AudioWorklet` playout, and silent `setSinkId()` auto-load.
- **Camera controls**: Local-only grid overlay (`Off` / `Thirds` / `Crosshair`), receiver CSS look controls (`Brightness`, `Contrast`, `Saturation`, `Warmth`, `Mirror`, and presets `none`/`clean`/`warm`/`cinematic`/`mono`), dynamic hardware controls (`getCapabilities()`), and zero-UI `/#receive-cam` view.
