# Project Handoff — usephone (PhoneMic Web)

Open `/home/usr-01/Downloads/PhoneMic` in the new chat and share this file.

## 1. Current Product Scope (Focused v1)
- **Mic + Camera** wireless phone-to-computer PWA (no Extend Display, no Cloudflare Workers/KV/TURN, no native desktop/android app scaffolds).
- **Zero cost, zero accounts, peer-to-peer WebRTC** via public PeerJS (`0.peerjs.com`) + free STUN (`stun:stun.l.google.com:19302`, `stun:stun.cloudflare.com:3478`).
- Hosted as a static PWA on **Vercel Hobby** from GitHub repo `https://github.com/4nime5h-k/phonemic-web`.

## 2. Current File Tree
- `index.html` — Single-page hash-routed app (`#home`, `#receive`, `#send`, `#setup`, `#receive-cam`).
- `assets/css/style.css` — Light/dark adaptive styles, `.view` routing, `.obs-video` full-bleed mode, camera sliders, grid overlay.
- `assets/js/config.js` — `USEPHONE_CONFIG` (PeerJS options, STUN servers, `low`/`stable` audio presets, `FILTER_PRESETS`, `localStorage` keys).
- `assets/js/common.js` — SW registration, hash router (`usephone:route`), persistent `usephone_code`, `setSinkId` storage (`usephone:sink-changed`), OS detection, `m=audio`-only `mungeOpusSdp()`.
- `assets/js/receive.js` — Persistent 6-digit code (`usephone_code`, rotates only on **New Code** or **Disconnect**), `AudioContext({ latencyHint: 'interactive' })` + `AudioWorkletNode('passthrough-processor')` + muted `<audio>` element + `setSinkId()`, Receiver video preview (`#rxVideo`) + `#obsVideo`, CSS look controls (`Brightness`, `Contrast`, `Saturation`, `Warmth`, `Mirror`, presets).
- `assets/js/send.js` — `Mic`, `Cam`, `Mic + Cam` modes, `Lowest delay` / `Most stable`, Screen Wake Lock, auto-reconnect on mobile `visibilitychange`, local-only grid overlay (`Off` / `Thirds` / `Crosshair`), dynamic hardware camera controls (`videoTrack.getCapabilities()`).
- `assets/js/setup.js` — Per-OS virtual mic instructions, `audiooutput` selector, 660 Hz test tone.
- `assets/js/audio-worklet.js` — `passthrough-processor` (`AudioWorkletProcessor`) with clean mute-to-silence.
- `manifest.webmanifest`, `sw.js`, `vercel.json`, `icons/` — Installable PWA + network-first cache + static headers.
- `scripts/setup-linux.sh`, `scripts/uninstall-linux.sh` — Idempotent Ubuntu setup/uninstall for PipeWire/PulseAudio virtual mic + `v4l2loopback` virtual camera.
- `README.md` — Ubuntu Quick Start & feature overview.

## 3. Current Repo & Hosting State
- **Git**: Clean working tree on `main` at commit `4c719e2` (`Reset to focused Mic + Camera v1 with PeerJS and Linux setup script`).
- **Vercel**: Ensure **Settings → Build and Deployment → Root Directory** is set to `/` (empty) since files were restored from `web/` back to the repo root.

## 4. Current Ubuntu Host State
- **Virtual Mic**: PipeWire (`pipewire-pulse`) is used. `PhoneMic_Output` (null sink) and `Phone Mic` (remap source) are created via `pactl`.
- **Virtual Camera**: `v4l2loopback` kernel module (v0.15.3) is loaded as `/dev/video0` (`PhoneCam`) with `exclusive_caps=1`.
  - **Important**: Because `exclusive_caps=1` is set, browsers/Zoom/Meet hide `/dev/video0` ("no camera found") until a producer (such as OBS **Start Virtual Camera** capturing `/#receive-cam`) is actively writing frames to `/dev/video0`.

## 5. Immediate Next Steps in New Chat
1. Confirm `4c719e2` is pushed to `4nime5h-k/phonemic-web` and Vercel Root Directory is `/` (empty).
2. Test Mic + Cam pairing end-to-end between phone (`/#send`) and Ubuntu Brave/Chrome (`/#receive` + `/#setup` → `PhoneMic_Output`).
3. If the user wants zero-OBS virtual camera on Ubuntu later, add a minimal local `ffmpeg` → `/dev/video0` pipe or keep using OBS `Screen Capture (PipeWire)` → Window tab (`/#receive-cam`) → **Start Virtual Camera**.
