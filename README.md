# PhoneMic Web

Turn any phone into a low-delay wireless microphone for your computer (Windows, macOS, Linux) — free, zero accounts, zero stored audio.

## How It Works

1. **Setup** — Install a free virtual audio device on your computer once (`CABLE Input`/`CABLE Output` on Windows, `BlackHole 2ch` on macOS, or a `Phone Mic` null-sink + remap-source on Linux), then pick it on `/setup.html`.
2. **Pair** — Open **Receiver** (`/receive.html`) on your computer to get a single-use 6-digit code (expires in 10 minutes). Open **Sender** (`/send.html`) on your phone, enter the code, and tap **Start**.
3. **Stream** — PeerJS pairs the two browsers, then WebRTC streams mono Opus audio (48 kHz, 10–20 ms frames, in-band FEC, no DTX) directly from phone to computer. An `AudioWorklet` (`latencyHint: "interactive"`) plays it into your chosen virtual audio device (`setSinkId`), which Zoom, Google Meet, Discord, or OBS selects as the microphone.

## Limits

- **Vercel Hobby plan** is for personal, non-commercial use.
- **Public PeerJS broker** (`0.peerjs.com`) is a free shared signaling server; occasional rate limits or brief outages are possible.
- **Phone screen must stay on** — iOS and Android pause browser microphone capture when the screen locks or the tab is backgrounded. PhoneMic Web uses the Screen Wake Lock API while streaming, so keep the page in the foreground.
- **Strict NATs / firewalls** — Google STUN is configured by default. If you need to cross symmetric NATs (for example, certain mobile carrier or corporate networks), add free TURN credentials in `assets/js/config.js`.
- **Browser support** — Requires a Chromium-based desktop browser (Chrome, Edge, Brave) for `AudioContext.setSinkId` output routing.

## Local Testing

Serve the folder over HTTPS or `http://localhost` (required for `getUserMedia`, `AudioWorklet`, `WakeLock`, and Service Worker):

```bash
npx serve .
```
