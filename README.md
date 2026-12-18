# usephone (PhoneMic Web)

Turn any phone into a low-delay wireless **Microphone** and **Camera** for your computer (Windows, macOS, Linux) — free, peer-to-peer via WebRTC + PeerJS, zero accounts, zero stored audio or video.

## Ubuntu Quick Start

```bash
git clone https://github.com/4nime5h-k/phonemic-web.git && cd phonemic-web
chmod +x scripts/setup-linux.sh && ./scripts/setup-linux.sh
npx serve .
```

1. Open `http://localhost:3000/#setup`, pick **`PhoneMic_Output`**, and test the tone.
2. Open **`Receiver`** (`/#receive`) on your computer to get your persistent 6-digit code.
3. Open **`Sender`** (`/#send`) on your phone, enter the 6-digit code, pick **Mic**, **Cam**, or **Mic + Cam**, and tap the big button to connect.
4. In Zoom, Google Meet, Discord, or OBS, select **`Phone Mic`** as your microphone (and **`/#receive-cam`** in OBS → Virtual Camera for video).

To remove the Linux virtual devices anytime:
```bash
./scripts/uninstall-linux.sh
```

## Features

- **Persistent 6-digit code**: Stored in `localStorage` (`usephone_code`) so refreshes never drop your code; rotates only when you click **New Code** or **Disconnect**.
- **Auto-reconnect**: Mobile `visibilitychange` automatically reconnects to the saved code when returning from background/recents.
- **Low-delay Opus audio**: Mono 48 kHz, 10–20 ms frames, in-band FEC, no DTX (`m=audio`-only SDP munging), `AudioWorklet` playout, and silent `setSinkId()` auto-load.
- **Camera controls**: Local-only grid overlay (`Off` / `Thirds` / `Crosshair`), receiver CSS look controls (`Brightness`, `Contrast`, `Saturation`, `Warmth`, `Mirror`, and presets `none`/`clean`/`warm`/`cinematic`/`mono`), dynamic hardware controls (`getCapabilities()`), and zero-UI `/#receive-cam` view.
