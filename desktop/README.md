# usephone Desktop

## Quick Linux Bridge (Zero OBS)

Run `usephone-cam.js` on Ubuntu to automatically set up **`Phone Mic`** (PipeWire/PulseAudio) and stream your phone's camera from `/app.html` directly into a real **`PhoneCam`** (`/dev/video*`) webcam without OBS:

1. **One-time install (`v4l2loopback`)**:
   ```bash
   sudo apt install -y v4l2loopback-dkms
   sudo modprobe v4l2loopback exclusive_caps=1 card_label="PhoneCam"
   ```
2. **Start the bridge**:
   ```bash
   node /home/usr-01/Downloads/PhoneMic/desktop/usephone-cam.js
   ```
3. Open `/app.html` in Chrome/Brave as **Computer (Receiver)** and connect your phone—Zoom, Google Meet, and Discord will see **`Phone Mic`** and **`PhoneCam`** directly.

## Tauri v2 Desktop App (Planned)
- `package.json` and `.github/workflows/release.yml` provide the Tauri v2 + GitHub Actions release scaffold for Linux (`.AppImage`/`.deb`) and Windows (`.exe`) with Extend Display support.
