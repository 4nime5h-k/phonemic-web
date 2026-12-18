# PhoneMic Web — Architecture & Site Map

Exact technical specification of **PhoneMic Web** as currently implemented.

---

## 1. Complete Site Map & Routing

The app is a **single-page hash-routed PWA** hosted statically. All application logic lives in `index.html` so switching views never unloads the page or drops active WebRTC, `AudioContext`, or `WakeLock` state.

| URL / Route | File | Behavior |
|---|---|---|
| `/` or `/#home` | `index.html` | Shows `#v-home` (hero, `Get my code` -> `#receive`, `I am on my phone` -> `#send`, 3-step summary, 4-step connect guide). |
| `/#receive` | `index.html` | Shows `#v-receive` (`#rcode` 6-digit code + `#rstatus` dot/`#rtext`). Lazily initializes Receiver PeerJS session on first visit. |
| `/#send` | `index.html` | Shows `#v-send` (`#scode` 6-digit input, `#mic` button, `#modes` toggle, `#disconnectBtn` when connected). |
| `/#setup` | `index.html` | Shows `#v-setup` (`#os` selector, `#steps` instructions, `#dev` `audiooutput` dropdown, `#beep` 660 Hz test tone). |
| `/receive.html` | `receive.html` | Redirect shim (`meta refresh` + `location.replace('/#receive')`). |
| `/send.html` | `send.html` | Redirect shim (`meta refresh` + `location.replace('/#send')`). |
| `/setup.html` | `setup.html` | Redirect shim (`meta refresh` + `location.replace('/#setup')`). |
| `/manifest.webmanifest` | `manifest.webmanifest` | PWA manifest (`start_url: "/"`, `display: "standalone"`). |
| `/sw.js` | `sw.js` | Service Worker (`phonemic-web-v3`, network-first with cache fallback for same-origin `GET`). |

---

## 2. End-to-End Working Flowchart

```mermaid
flowchart TD
    Boot["Page Load: index.html"] --> SW["common.js registers sw.js (network-first cache)"]
    Boot --> Router["common.js applyRoute() reads location.hash"]

    Router -->|"#setup"| SetupInit["setup.js: detectOS() renders Windows/macOS/Linux steps"]
    SetupInit --> EnumDev["enumerateDevices() filters kind=='audiooutput'"]
    EnumDev -->|"focus on #dev"| Perm["getUserMedia({audio:true}) then stop tracks to reveal labels"]
    Perm --> SaveSink["Select virtual sink -> localStorage['phonemic_sink_id'] + dispatch 'phonemic:sink-changed'"]
    SaveSink --> TestTone["#beep: AudioContext({latencyHint:'interactive'}) -> setSinkId -> 660Hz osc (0.6s)"]

    Router -->|"#receive"| RxStart["receive.js: startNewSession()"]
    RxStart --> GenCode["crypto.getRandomValues -> 6-digit code; Peer ID = 'phonemic-web-' + code"]
    GenCode --> TTL["Start 10-min timer (CODE_TTL_MS = 600000 ms)"]
    TTL -->|"10 min elapsed & idle"| Rotate["teardownSession() -> startNewSession() (new code)"]

    Router -->|"#send"| TxIdle["send.js: user enters 6-digit #scode & picks #modes (low | stable)"]
    TxIdle -->|"Click #mic"| GetMic["getUserMedia: mono, 48kHz, EC/NS/AGC on, video:false"]
    GetMic --> WakeLock["navigator.wakeLock.request('screen') (re-acquired on visibilitychange)"]
    WakeLock --> TxPeer["new Peer() -> peer.connect('phonemic-web-' + code, {reliable:true})"]

    TxPeer -->|"Receiver already has activeConn/activeCall"| RejectBusy["Receiver sends {type:'busy'} & closes -> Sender disconnects"]
    TxPeer -->|"Code missing/expired"| PeerUnavail["PeerJS 'peer-unavailable' -> Sender shows error & disconnects"]

    TxPeer -->|"First phone accepted"| ClearTTL["Receiver clears 10-min TTL (code is now single-use)"]
    ClearTTL --> MediaCall["Sender: peer.call(targetId, localStream, {sdpTransform: mungeOpusSdp})"]
    MediaCall --> RxAnswer["Receiver: call.answer(null, {sdpTransform: mungeOpusSdp})"]
    RxAnswer --> Jitter["Receiver: applyJitterTarget() sets jitterBufferTarget & playoutDelayHint"]
    RxAnswer --> Stream["call.on('stream') -> setupAudioPipeline(remoteStream)"]

    Stream --> HiddenEl["Muted <audio> element plays stream (keeps Chromium WebRTC audio active)"]
    Stream --> AudioCtx["AudioContext({latencyHint:'interactive', sampleRate:48000})"]
    AudioCtx --> SetSink["audioCtx.setSinkId(localStorage['phonemic_sink_id'])"]
    SetSink --> Worklet["AudioWorkletNode('passthrough-processor') copies input[0] to output channels"]
    Worklet --> VirtualDevice["OS Virtual Audio Device (CABLE Input / BlackHole 2ch / PhoneMic_Output)"]
    VirtualDevice --> TargetApp["Zoom / Meet / Discord / OBS reads virtual mic"]

    TxPeer --> DataLoop["DataChannel active alongside audio"]
    DataLoop -->|"#mic clicked while connected"| PauseToggle["track.enabled = !isPaused + send {type:'mute', muted:isPaused}"]
    PauseToggle --> WorkletMute["audio-worklet.js fills output with 0s (connection stays alive)"]
    DataLoop -->|"#modes clicked"| ModeSync["send {type:'mode', mode} + sender.setParameters(maxBitrate)"]
    ModeSync --> Jitter
    DataLoop -->|"Every 1000 ms"| Ping["Sender sends {type:'ping', t} -> Receiver reads getStats() jitterBufferDelay -> {type:'pong', t, jitterMs}"]
    Ping --> DelayUI["Sender updates #sdelay: (RTT/2) + jitterMs"]
    DataLoop -->|"#disconnectBtn clicked or tab closed"| Bye["Sender sends {type:'bye'}, closes Peer/tracks, releases WakeLock"]
    Bye --> Rotate
    SaveSink -->|"Live route change while connected"| LiveSink["receive.js listens 'phonemic:sink-changed' -> audioCtx.setSinkId(newId)"]
```

---

## 3. File-by-File Responsibilities

- **`index.html`**: Single-page shell containing `<nav>` (`#links`), `<main>` with the 4 `.view` sections (`#v-home`, `#v-receive`, `#v-send`, `#v-setup`), and `<footer>`. Loads `peerjs@1.5.4` from `unpkg.com`, then `config.js`, `common.js`, `receive.js`, `send.js`, `setup.js`.
- **`receive.html`, `send.html`, `setup.html`**: Static redirect shims to `/#receive`, `/#send`, `/#setup` for direct URL compatibility.
- **`assets/css/style.css`**: All styling, CSS variables for light (`#fafaf8`) and `prefers-color-scheme: dark` (`#121211`), safe-area padding, `.view` visibility toggle, `.code`, `.pin`, `.micwrap`/`.ring`/`.mic`, `.seg`, `.btn.danger` (`#dc2626`), `.list`, `.cmd`, `.guide`.
- **`assets/js/config.js`**: Defines `window.PHONEMIC_CONFIG`:
  - `PEER_PREFIX = 'phonemic-web-'`, `CODE_TTL_MS = 600000` (10 min), `PING_INTERVAL_MS = 1000`.
  - `STORAGE_KEYS`: `phonemic_sink_id`, `phonemic_sink_label`, `phonemic_mode`.
  - `PEER_OPTIONS`: `0.peerjs.com:443` (TLS), Google STUN (`stun.l.google.com:19302`, `stun1.l.google.com:19302`), commented TURN placeholder.
  - `AUDIO_MODES`:
    - `low`: `ptime: 10`, `bitrate: 64000`, `jitterTargetMs: 0`, `playoutDelayHint: 0`.
    - `stable`: `ptime: 20`, `bitrate: 32000`, `jitterTargetMs: 40`, `playoutDelayHint: 0.04`.
- **`assets/js/common.js`**:
  - Registers `/sw.js` on `load`.
  - Hash router (`applyRoute` on `hashchange` and `DOMContentLoaded`), dispatches `phonemic:route`.
  - Exposes `window.PhoneMicCommon`: `currentRoute`, `generateCode` (`crypto.getRandomValues`), `peerIdFromCode`, `getSavedSinkId`, `saveSink` (dispatches `phonemic:sink-changed`), `detectOS`, and `mungeOpusSdp` (strips existing `a=ptime:`/`a=maxptime:` in `m=audio`, forces `minptime=10;useinbandfec=1;usedtx=0;stereo=0;sprop-stereo=0;maxaveragebitrate=...` and `a=ptime:<10|20>`).
- **`assets/js/receive.js`**:
  - Starts PeerJS session lazily when `#receive` is opened; persists across route changes until `beforeunload`.
  - Enforces 10-min idle expiry (`expiryTimer`), single-use codes (rotates via `endAndRotate()` on `bye`/`close`/`error`), and one-phone-at-a-time (`busy` rejection on second connection/call).
  - Applies `jitterBufferTarget` and `playoutDelayHint` on `RTCRtpReceiver`s.
  - Builds `AudioContext({ latencyHint: 'interactive', sampleRate: 48000 })` -> `setSinkId(savedSinkId)` -> `MediaStreamAudioSourceNode` -> `AudioWorkletNode('passthrough-processor')` -> `destination`, plus a muted `<audio>` element to prevent Chromium from suspending WebRTC audio.
  - Listens to `phonemic:sink-changed` to update `audioCtx.setSinkId` live.
- **`assets/js/audio-worklet.js`**: Registers `passthrough-processor` (`AudioWorkletProcessor`). Copies `inputs[0][0]` (mono) to all `outputs[0]` channels, or fills with `0` when `this.muted` is `true` (controlled via `port.onmessage` `{ type: 'mute', muted }`).
- **`assets/js/send.js`**:
  - Captures mic (`channelCount: 1`, `sampleRate: 48000`, `echoCancellation: true`, `noiseSuppression: true`, `autoGainControl: true`, `video: false`).
  - Manages Screen Wake Lock (`navigator.wakeLock.request('screen')`) while connected and re-acquires on `visibilitychange`.
  - Opens reliable `DataConnection` + `MediaConnection` (`sdpTransform` with `mungeOpusSdp`).
  - `#mic` connects when idle, and toggles pause/resume (`track.enabled` + `{ type: 'mute' }`) when connected.
  - `#disconnectBtn` sends `{ type: 'bye' }` and tears down the session.
  - `#modes` switches `low`/`stable`, updates `localStorage`, sends `{ type: 'mode' }`, and updates `RTCRtpSender.setParameters` `maxBitrate`.
  - Measures live delay every 1000 ms via `ping`/`pong` (`(RTT / 2) + jitterMs`).
- **`assets/js/setup.js`**:
  - Auto-detects OS (`windows`, `macos`, `linux`) and renders OS-specific virtual mic install/undo steps with clipboard copy buttons.
  - Enumerates `audiooutput` devices; requests temporary `getUserMedia({ audio: true })` once on `#dev` focus to unlock device labels, saves selection via `common.saveSink()`, and plays a 660 Hz 0.6s test tone via `AudioContext.setSinkId`.
- **`manifest.webmanifest` & `icons/`**: PWA metadata and icons (`icon.svg`, `icon-192.png`, `icon-512.png`).
- **`sw.js`**: Pre-caches app shell on install; serves network-first with cache fallback for same-origin `GET` requests.
- **`vercel.json`**: Sets `Cache-Control: no-cache` on `/sw.js`, plus `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
- **`README.md`**: Overview, limits, and `npx serve .` local test instructions.

---

## 4. Current Limitations & Constraints

1. **Desktop browser requirement**: `AudioContext.setSinkId()` is required on the Receiver to route audio into a virtual audio device, which limits the Receiver to Chromium-based desktop browsers (Chrome, Edge, Brave).
2. **External virtual audio driver required**: Browsers cannot create OS-level virtual microphones; users must install VB-Cable (Windows), BlackHole 2ch (macOS), or PipeWire/PulseAudio `module-null-sink` + `module-remap-source` (Linux).
3. **Mobile foreground / screen-on constraint**: Mobile browsers pause `getUserMedia` audio capture if the phone screen locks or the browser is backgrounded. Screen Wake Lock mitigates screen sleep only while the tab remains visible in the foreground.
4. **Shared public PeerJS broker**: Signaling depends on `0.peerjs.com` (free shared server), which has no SLA and can experience rate limits or downtime.
5. **No active TURN server**: Only Google STUN servers are configured by default (`config.js` has a commented TURN placeholder). Symmetric NATs or strict corporate/mobile firewalls that block P2P UDP/TCP will fail to connect unless TURN credentials are added.
6. **External PeerJS CDN dependency**: `index.html` loads `peerjs@1.5.4` from `unpkg.com` (not precached by `sw.js` since `sw.js` only handles same-origin requests), so initial pairing always requires internet access.
7. **Simulated ring pulse on Sender**: The `#ring` animation in `send.js` uses `Math.random()` at 160 ms intervals while unmuted rather than an `AnalyserNode` (chosen intentionally to avoid extra Web Audio overhead on mobile).
8. **Autoplay / AudioContext resume**: If the Receiver page is opened without a user gesture, `AudioContext` may start `suspended`; `receive.js` attaches a document `click` listener to call `audioCtx.resume()`.
9. **Vercel Hobby plan**: Hosting terms are non-commercial only.
