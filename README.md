# usephone

Turn your phone into a wireless **Mic** and **Camera** for your computer — peer-to-peer over WebRTC, no accounts, no stored media.

## How It Works

```mermaid
flowchart LR
    Phone["📱 Phone (#send)"] -->|WebRTC| Browser["💻 Computer (#receive)"]
    Browser -->|Audio| Mic["🎙️ Phone Mic"]
    Browser -->|127.0.0.1 WebRTC| Bridge["⚡ GStreamer Bridge"]
    Bridge -->|/dev/video0| Cam["📷 PhoneCam"]
    Mic --> Apps["Google Meet / Zoom / Discord"]
    Cam --> Apps
```

## Ubuntu Quick Start

Run once in your terminal:

```bash
git clone https://github.com/4nime5h-k/phonemic-web.git ~/.usephone && ~/.usephone/scripts/setup-linux.sh
```

Then connect:

1. Open **`/#setup`**, select **`PhoneMic_Output`**, and test the tone *(first time only)*.
2. Open **`/#receive`** on your computer to get your 6-digit code.
3. Open **`/#send`** on your phone, enter the code, and tap to connect.
4. Pick **`Phone Mic`** and **`PhoneCam`** in Google Meet, Zoom, or Discord.

<details>
<summary>Uninstall virtual devices anytime</summary>

```bash
~/.usephone/scripts/uninstall-linux.sh
```

</details>

## Features

| Side | Highlights |
| :--- | :--- |
| **Phone (`#send`)** | Fullscreen Camera UI, live **Front / Back** lens switch, **Pause**, **Grid**, **Filters**, and hardware controls (`Zoom`, `Exposure`, `ISO`, `Focus`) |
| **Computer (`#receive`)** | Persistent 6-digit code, **Rotate** (`0° / 90° / 180° / 270°`), **Mirror**, look sliders, and `1280×720` `YUY2` virtual camera output |
| **Audio** | 48 kHz Opus (`10–20 ms` frames, in-band FEC), `AudioWorklet` playout, remembered output device |
