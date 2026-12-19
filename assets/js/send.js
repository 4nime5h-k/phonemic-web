(function () {
  const cfg = window.USEPHONE_CONFIG;
  const common = window.UsephoneCommon;

  const idleBox = document.getElementById('s-idle');
  const liveBox = document.getElementById('s-live');
  const codeInput = document.getElementById('scode');
  const errText = document.getElementById('serr');
  const liveLabel = document.getElementById('slabel');
  const delayText = document.getElementById('sdelay');
  const micWrap = document.getElementById('mw');
  const ringEl = document.getElementById('ring');
  const micBtn = document.getElementById('mic');
  const micLabel = document.getElementById('mlabel');
  const modesWrap = document.getElementById('modes');
  const streamTypesWrap = document.getElementById('streamTypes');
  const disconnectBtn = document.getElementById('disconnectBtn');

  const txCamBox = document.getElementById('txCamBox');
  const txPreviewBox = document.getElementById('txPreviewBox');
  const txVideo = document.getElementById('txVideo');
  const txHud = document.getElementById('txHud');
  const txLivePill = document.getElementById('txLivePill');
  const txHudTimer = document.getElementById('txHudTimer');
  const txGridBtn = document.getElementById('txGridBtn');
  const txFilterBtn = document.getElementById('txFilterBtn');
  const txSettingsBtn = document.getElementById('txSettingsBtn');
  const txFsBtn = document.getElementById('txFsBtn');
  const flipCamBtn = document.getElementById('flipCamBtn');
  const txPauseBtn = document.getElementById('txPauseBtn');
  const txCamStopBtn = document.getElementById('txCamStopBtn');
  const txFilterDrawer = document.getElementById('txFilterDrawer');
  const txSettingsDrawer = document.getElementById('txSettingsDrawer');
  const txFilterPresets = document.getElementById('txFilterPresets');
  const txRngBrightness = document.getElementById('txRngBrightness');
  const txRngContrast = document.getElementById('txRngContrast');
  const txRngSaturation = document.getElementById('txRngSaturation');
  const txRngWarmth = document.getElementById('txRngWarmth');
  const txValBrightness = document.getElementById('txValBrightness');
  const txValContrast = document.getElementById('txValContrast');
  const txValSaturation = document.getElementById('txValSaturation');
  const txValWarmth = document.getElementById('txValWarmth');
  const txSettingsFlipBtn = document.getElementById('txSettingsFlipBtn');
  const txMirrorBtn = document.getElementById('txMirrorBtn');
  const gridOverlay = document.getElementById('gridOverlay');
  const gridGroup = document.getElementById('gridGroup');
  const hwControlsCard = document.getElementById('hwControlsCard');
  const hwControlsContainer = document.getElementById('hwControlsContainer');

  let currentMode = localStorage.getItem(cfg.STORAGE_KEYS.audioMode) || 'low';
  if (!cfg.AUDIO_MODES[currentMode]) currentMode = 'low';

  let streamType = localStorage.getItem(cfg.STORAGE_KEYS.streamType) || 'mic';
  if (!['mic', 'cam', 'both'].includes(streamType)) streamType = 'mic';

  let facingMode = localStorage.getItem(cfg.STORAGE_KEYS.facing) || 'user';
  if (facingMode !== 'user' && facingMode !== 'environment') facingMode = 'user';

  let gridMode = localStorage.getItem(cfg.STORAGE_KEYS.grid) || 'off';

  let isConnected = false;
  let isPaused = false;
  let peer = null;
  let dataConn = null;
  let mediaCall = null;
  let localStream = null;
  let pingTimer = null;
  let ringTimer = null;
  let hudTimer = null;
  let elapsedTimer = null;
  let streamStartMs = 0;
  let wakeLock = null;
  let txMirror = true;
  let txFilters = (() => {
    try {
      return JSON.parse(localStorage.getItem(cfg.STORAGE_KEYS.filters) || 'null') || {
        brightness: 100, contrast: 100, saturation: 100, warmth: 0, mirror: false
      };
    } catch (_) {
      return { brightness: 100, contrast: 100, saturation: 100, warmth: 0, mirror: false };
    }
  })();

  function updateModeUI() {
    modesWrap.querySelectorAll('button').forEach((btn) => {
      btn.classList.toggle('on', btn.dataset.mode === currentMode);
    });
  }

  function updateStreamTypeUI() {
    streamTypesWrap.querySelectorAll('button').forEach((btn) => {
      btn.classList.toggle('on', btn.dataset.stype === streamType);
    });
  }

  function applyGridUI() {
    gridOverlay.className = 'grid-overlay' + (gridMode === 'off' ? '' : ` ${gridMode}`);
    gridGroup.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('on', b.dataset.grid === gridMode);
    });
    if (txGridBtn) txGridBtn.classList.toggle('on', gridMode !== 'off');
    localStorage.setItem(cfg.STORAGE_KEYS.grid, gridMode);
  }

  function applyTxFilters(syncRemote) {
    if (txRngBrightness) {
      txRngBrightness.value = txFilters.brightness;
      txRngContrast.value = txFilters.contrast;
      txRngSaturation.value = txFilters.saturation;
      txRngWarmth.value = txFilters.warmth;
      txValBrightness.textContent = `${txFilters.brightness}%`;
      txValContrast.textContent = `${txFilters.contrast}%`;
      txValSaturation.textContent = `${txFilters.saturation}%`;
      txValWarmth.textContent = `${txFilters.warmth}%`;
    }
    txVideo.style.filter = common.buildCssFilter(txFilters);
    localStorage.setItem(cfg.STORAGE_KEYS.filters, JSON.stringify(txFilters));
    if (syncRemote && dataConn && dataConn.open) {
      try { dataConn.send({ type: 'filters', filters: txFilters }); } catch (_) {}
    }
  }

  function anyDrawerOpen() {
    return (txFilterDrawer && txFilterDrawer.classList.contains('open')) ||
      (txSettingsDrawer && txSettingsDrawer.classList.contains('open'));
  }

  function isFullscreen() {
    return document.fullscreenElement === txPreviewBox || (txPreviewBox && txPreviewBox.classList.contains('cam-fs'));
  }

  function scheduleHudHide() {
    if (hudTimer) clearTimeout(hudTimer);
    if (!txHud) return;
    if (isFullscreen()) return; // Keep camera app UI visible in fullscreen like a real camera app
    hudTimer = setTimeout(() => {
      if (!anyDrawerOpen()) txHud.classList.remove('visible');
    }, 4000);
  }

  function updateFsBtn() {
    if (!txFsBtn) return;
    txFsBtn.textContent = isFullscreen() ? '✕' : '⛶';
    txFsBtn.setAttribute('aria-label', isFullscreen() ? 'Exit fullscreen' : 'Fullscreen');
  }

  function showHud() {
    if (!txHud) return;
    txHud.classList.add('visible');
    scheduleHudHide();
  }

  function closeDrawers() {
    if (txFilterDrawer) txFilterDrawer.classList.remove('open');
    if (txSettingsDrawer) txSettingsDrawer.classList.remove('open');
    if (txFilterBtn) txFilterBtn.classList.remove('on');
    if (txSettingsBtn) txSettingsBtn.classList.remove('on');
    scheduleHudHide();
  }

  function toggleDrawer(drawer, btn) {
    const willOpen = !drawer.classList.contains('open');
    closeDrawers();
    if (willOpen) {
      drawer.classList.add('open');
      if (btn) btn.classList.add('on');
      if (hudTimer) clearTimeout(hudTimer);
      txHud.classList.add('visible');
    }
  }

  function startElapsedTimer() {
    if (elapsedTimer) clearInterval(elapsedTimer);
    streamStartMs = Date.now();
    const tick = () => {
      if (!txHudTimer) return;
      const secs = Math.floor((Date.now() - streamStartMs) / 1000);
      const mm = String(Math.floor(secs / 60)).padStart(2, '0');
      const ss = String(secs % 60).padStart(2, '0');
      txHudTimer.textContent = `${isPaused ? 'PAUSED' : 'LIVE'} · ${mm}:${ss}`;
    };
    tick();
    elapsedTimer = setInterval(tick, 1000);
  }

  function stopElapsedTimer() {
    if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = null; }
  }

  gridGroup.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    gridMode = b.dataset.grid;
    applyGridUI();
  });

  function setError(msg) {
    errText.textContent = msg || '';
  }

  function setLiveState(label, delayMs) {
    liveLabel.textContent = label;
    if (typeof delayMs === 'number' && !Number.isNaN(delayMs)) {
      delayText.textContent = `${Math.max(1, Math.round(delayMs))} ms delay`;
    }
  }

  function updateControls() {
    idleBox.style.display = isConnected ? 'none' : 'block';
    liveBox.style.display = isConnected ? 'block' : 'none';
    micBtn.classList.toggle('live', isConnected && !isPaused);
    micBtn.classList.toggle('muted', isConnected && isPaused);
    micWrap.classList.toggle('live', isConnected && !isPaused);

    if (!isConnected) {
      micBtn.setAttribute('aria-label', 'Connect');
      micLabel.textContent = 'Tap to connect';
    } else if (isPaused) {
      micBtn.setAttribute('aria-label', 'Resume');
      micLabel.textContent = 'Paused · Tap to resume';
    } else {
      micBtn.setAttribute('aria-label', 'Pause');
      micLabel.textContent = streamType === 'cam' ? 'Streaming camera' : 'Tap to pause mic';
    }

    if (txPauseBtn) txPauseBtn.textContent = isPaused ? '▶' : '❚❚';
    if (txLivePill) txLivePill.classList.toggle('paused', isPaused);

    disconnectBtn.style.display = isConnected ? 'inline-flex' : 'none';
  }

  function renderHardwareControls(videoTrack) {
    hwControlsContainer.innerHTML = '';
    if (!videoTrack || typeof videoTrack.getCapabilities !== 'function') {
      hwControlsCard.style.display = 'none';
      return;
    }

    const caps = videoTrack.getCapabilities();
    const settings = videoTrack.getSettings ? videoTrack.getSettings() : {};
    const fields = [];

    const sliders = [
      { key: 'zoom', label: 'Zoom' },
      { key: 'exposureCompensation', label: 'Exposure' },
      { key: 'iso', label: 'ISO' },
      { key: 'exposureTime', label: 'Shutter' },
      { key: 'colorTemperature', label: 'Warmth (K)' }
    ];

    for (const s of sliders) {
      const c = caps[s.key];
      if (c && typeof c.min === 'number' && typeof c.max === 'number' && c.max > c.min) {
        fields.push({
          type: 'range',
          key: s.key,
          label: s.label,
          min: c.min,
          max: c.max,
          step: c.step || 1,
          val: settings[s.key] != null ? settings[s.key] : c.min
        });
      }
    }

    if (Array.isArray(caps.focusMode) && caps.focusMode.length > 0) {
      fields.push({
        type: 'select',
        key: 'focusMode',
        label: 'Focus',
        options: caps.focusMode,
        val: settings.focusMode || caps.focusMode[0]
      });
    }

    if (fields.length === 0) {
      hwControlsCard.style.display = 'none';
      return;
    }

    hwControlsCard.style.display = 'block';
    for (const f of fields) {
      const row = document.createElement('div');
      row.className = 'slider-row';
      if (f.type === 'range') {
        row.innerHTML = `<span>${f.label}</span><input type="range" min="${f.min}" max="${f.max}" step="${f.step}" value="${f.val}"><span>${f.val}</span>`;
        const inp = row.querySelector('input');
        const valEl = row.querySelectorAll('span')[1];
        inp.addEventListener('input', async () => {
          const num = Number(inp.value);
          valEl.textContent = String(num);
          try {
            await videoTrack.applyConstraints({ advanced: [{ [f.key]: num }] });
          } catch (_) {}
        });
      } else {
        const opts = f.options.map((o) => `<option value="${o}" ${o === f.val ? 'selected' : ''}>${o}</option>`).join('');
        row.innerHTML = `<span>${f.label}</span><select>${opts}</select><span></span>`;
        const sel = row.querySelector('select');
        sel.addEventListener('change', async () => {
          try {
            await videoTrack.applyConstraints({ advanced: [{ [f.key]: sel.value }] });
          } catch (_) {}
        });
      }
      hwControlsContainer.appendChild(row);
    }
  }

  function startRingPulse() {
    stopRingPulse();
    ringTimer = setInterval(() => {
      if (!isConnected || isPaused) {
        ringEl.style.transform = 'scale(1)';
        return;
      }
      ringEl.style.transform = `scale(${1 + Math.random() * 0.28})`;
    }, 160);
  }

  function stopRingPulse() {
    if (ringTimer) { clearInterval(ringTimer); ringTimer = null; }
    ringEl.style.transform = 'scale(1)';
  }

  async function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch (_) {}
  }

  async function releaseWakeLock() {
    if (wakeLock) {
      try { await wakeLock.release(); } catch (_) {}
      wakeLock = null;
    }
  }

  function updateFlipUI() {
    const label = facingMode === 'user' ? '↻ Front' : '↻ Back';
    if (flipCamBtn) flipCamBtn.textContent = label;
    if (txSettingsFlipBtn) txSettingsFlipBtn.textContent = facingMode === 'user' ? 'Lens: Front' : 'Lens: Back';
    const shouldMirror = facingMode === 'user' && txMirror;
    txVideo.style.transform = shouldMirror ? 'scaleX(-1)' : 'none';
    if (txMirrorBtn) txMirrorBtn.textContent = `Mirror: ${txMirror ? 'On' : 'Off'}`;
  }

  async function applySenderBitrate(pc, modeName) {
    if (!pc || typeof pc.getSenders !== 'function') return;
    const mode = cfg.AUDIO_MODES[modeName] || cfg.AUDIO_MODES.low;
    for (const sender of pc.getSenders()) {
      if (!sender.track) continue;
      try {
        const params = sender.getParameters();
        if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
        if (sender.track.kind === 'audio') {
          params.encodings[0].maxBitrate = mode.bitrate;
        } else if (sender.track.kind === 'video') {
          params.degradationPreference = 'maintain-resolution';
          params.encodings[0].maxBitrate = cfg.VIDEO_BITRATE || 4000000;
          params.encodings[0].maxFramerate = 30;
        }
        await sender.setParameters(params);
      } catch (_) {}
    }
  }

  function stopLocalStream() {
    stopElapsedTimer();
    closeDrawers();
    if (txPreviewBox) {
      txPreviewBox.classList.remove('cam-fs');
      if (document.fullscreenElement === txPreviewBox) {
        try { document.exitFullscreen(); } catch (_) {}
      }
    }
    if (localStream) {
      for (const track of localStream.getTracks()) track.stop();
      localStream = null;
    }
    txVideo.srcObject = null;
    txCamBox.style.display = 'none';
    hwControlsCard.style.display = 'none';
  }

  function disconnectSession(errorMsg, explicitDisconnect) {
    stopRingPulse();
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
    if (explicitDisconnect && dataConn && dataConn.open) {
      try { dataConn.send({ type: 'bye' }); } catch (_) {}
    }
    if (mediaCall) { try { mediaCall.close(); } catch (_) {} mediaCall = null; }
    if (dataConn) { try { dataConn.close(); } catch (_) {} dataConn = null; }
    if (peer) { try { peer.destroy(); } catch (_) {} peer = null; }
    stopLocalStream();
    releaseWakeLock();

    if (explicitDisconnect) {
      localStorage.setItem(cfg.STORAGE_KEYS.wasConnected, '0');
    }

    isConnected = false;
    isPaused = false;
    delayText.textContent = '-- ms delay';
    updateControls();
    setError(errorMsg || '');
  }

  function togglePause() {
    if (!isConnected || !localStream) return;
    isPaused = !isPaused;
    for (const track of localStream.getTracks()) {
      track.enabled = !isPaused;
    }
    if (dataConn && dataConn.open) {
      try { dataConn.send({ type: 'mute', muted: isPaused }); } catch (_) {}
    }
    updateControls();
    setLiveState(isPaused ? 'Paused' : 'Streaming');
  }

  function buildVideoConstraints(exact) {
    return {
      facingMode: exact ? { exact: facingMode } : { ideal: facingMode },
      width: { ideal: 1920 },
      height: { ideal: 1080 },
      frameRate: { ideal: 30 }
    };
  }

  async function acquireVideoTrack() {
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: buildVideoConstraints(true)
      });
      return s.getVideoTracks()[0];
    } catch (_) {
      const s = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: buildVideoConstraints(false)
      });
      return s.getVideoTracks()[0];
    }
  }

  function mediaAccessError(error, requestedAudio, requestedVideo) {
    const name = error && error.name ? error.name : 'UnknownError';
    const device = requestedAudio && requestedVideo
      ? 'camera and microphone'
      : requestedVideo ? 'camera' : 'microphone';

    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return 'Camera/microphone access is unavailable because this page is not in a secure context. Open the sender using the HTTPS website (or localhost), not an ordinary HTTP address.';
    }

    switch (name) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':
        return `Chrome or Android blocked ${device} access. Allow ${device} for this site in Chrome site settings and in Android Settings, then reload the Sender page.`;
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return `No usable ${device} was found. Check that the phone has the requested hardware and that it is enabled.`;
      case 'NotReadableError':
      case 'TrackStartError':
        return `The ${device} exists but could not be opened. Close other camera/microphone apps and try again.`;
      case 'OverconstrainedError':
        return `The phone cannot satisfy the requested ${device} settings. Try again; the sender now uses more flexible capture settings.`;
      case 'SecurityError':
        return `The browser security policy blocked ${device} access. Use the HTTPS site and allow camera/microphone permissions.`;
      case 'AbortError':
        return `The phone interrupted ${device} startup. Close other apps using them and retry.`;
      default:
        return `Could not access the ${device} (${name}). Check Chrome site permissions and Android app permissions, then retry.`;
    }
  }

  function getAudioConstraints() {
    // Use ideals rather than hard requirements: many mobile devices do not
    // expose an exact 48 kHz / mono capture mode to the browser.
    return {
      channelCount: { ideal: 1 },
      sampleRate: { ideal: 48000 },
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true
    };
  }

  async function acquireMedia() {
    stopLocalStream();
    const wantAudio = streamType === 'mic' || streamType === 'both';
    const wantVideo = streamType === 'cam' || streamType === 'both';

    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const error = new Error('Insecure or unsupported media context');
      error.name = 'SecurityError';
      throw error;
    }

    const audioConstraints = wantAudio ? getAudioConstraints() : false;
    const videoConstraints = wantVideo ? buildVideoConstraints(false) : false;

    try {
      // Ask for the requested devices together first so the browser can show
      // its normal combined permission prompt.
      localStream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: videoConstraints
      });
    } catch (combinedError) {
      // Some Android browser/device combinations fail a combined request even
      // though each device works independently. Retry each requested device
      // separately, then combine the tracks into one WebRTC MediaStream.
      if (!(wantAudio && wantVideo)) throw combinedError;

      let audioStream = null;
      let videoStream = null;
      try {
        audioStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints, video: false });
        videoStream = await navigator.mediaDevices.getUserMedia({ audio: false, video: videoConstraints });
        localStream = new MediaStream([
          ...audioStream.getAudioTracks(),
          ...videoStream.getVideoTracks()
        ]);
      } catch (fallbackError) {
        if (audioStream) audioStream.getTracks().forEach((track) => track.stop());
        if (videoStream) videoStream.getTracks().forEach((track) => track.stop());
        // Identify the device whose individual retry failed so the user gets
        // a useful Chrome/Android permission message instead of a generic one.
        fallbackError.requestedAudio = !audioStream && wantAudio;
        fallbackError.requestedVideo = !!audioStream && !videoStream && wantVideo;
        fallbackError.combinedError = combinedError;
        throw fallbackError;
      }
    }

    if (wantVideo) {
      const vTrack = localStream.getVideoTracks()[0];
      if (vTrack && 'contentHint' in vTrack) {
        vTrack.contentHint = 'motion';
      }
      txVideo.srcObject = localStream;
      txCamBox.style.display = 'block';
      updateFlipUI();
      applyTxFilters(false);
      startElapsedTimer();
      showHud();
      renderHardwareControls(vTrack);
    }
    return localStream;
  }

  async function flipCamera() {
    const prevFacing = facingMode;
    facingMode = facingMode === 'user' ? 'environment' : 'user';
    localStorage.setItem(cfg.STORAGE_KEYS.facing, facingMode);

    if (!isConnected || (streamType !== 'cam' && streamType !== 'both')) {
      updateFlipUI();
      return;
    }

    // Stop the active camera track BEFORE opening the other camera (Android locks hardware otherwise)
    if (localStream) {
      for (const oldTrack of localStream.getVideoTracks()) {
        localStream.removeTrack(oldTrack);
        oldTrack.stop();
      }
    }

    try {
      const newTrack = await acquireVideoTrack();
      if (!newTrack) throw new Error('no track');
      if ('contentHint' in newTrack) newTrack.contentHint = 'motion';

      if (mediaCall && mediaCall.peerConnection) {
        const videoSender = mediaCall.peerConnection.getSenders().find(
          (s) => !s.track || s.track.kind === 'video'
        );
        if (videoSender) {
          await videoSender.replaceTrack(newTrack);
        }
      }

      if (!localStream) localStream = new MediaStream();
      localStream.addTrack(newTrack);
      txVideo.srcObject = localStream;
      updateFlipUI();
      renderHardwareControls(newTrack);
      setError('');
    } catch (_) {
      facingMode = prevFacing;
      localStorage.setItem(cfg.STORAGE_KEYS.facing, facingMode);
      updateFlipUI();
      setError('Could not switch camera.');
    }
  }

  async function connectSession() {
    const code = codeInput.value.replace(/\D/g, '').slice(0, 6);
    codeInput.value = code;
    if (code.length !== 6) {
      setError('Enter the 6-digit code from your computer.');
      codeInput.focus();
      return;
    }

    common.saveCode(code);
    localStorage.setItem(cfg.STORAGE_KEYS.wasConnected, '1');
    setError('');
    isConnected = true;
    isPaused = false;
    updateControls();
    setLiveState('Accessing media…');

    try {
      await acquireMedia();
    } catch (error) {
      const wantAudio = streamType === 'mic' || streamType === 'both';
      const wantVideo = streamType === 'cam' || streamType === 'both';
      const message = mediaAccessError(
        error,
        error && typeof error.requestedAudio === 'boolean' ? error.requestedAudio : wantAudio,
        error && typeof error.requestedVideo === 'boolean' ? error.requestedVideo : wantVideo
      );
      disconnectSession(message, false);
      return;
    }

    await requestWakeLock();
    setLiveState('Connecting…');

    const targetId = common.peerIdFromCode(code);
    peer = new Peer(undefined, cfg.PEER_OPTIONS);

    peer.on('error', (err) => {
      if (!isConnected) return;
      if (err && err.type === 'peer-unavailable') {
        disconnectSession('Code not found. Open Receiver on computer first.', false);
      } else {
        disconnectSession('Connection error. Check network.', false);
      }
    });

    peer.on('open', () => {
      if (!isConnected) return;

      dataConn = peer.connect(targetId, { reliable: true });

      dataConn.on('open', () => {
        if (!isConnected) return;
        try {
          dataConn.send({ type: 'mode', mode: currentMode });
          dataConn.send({ type: 'mute', muted: isPaused });
        } catch (_) {}

        pingTimer = setInterval(() => {
          if (dataConn && dataConn.open) {
            try { dataConn.send({ type: 'ping', t: performance.now() }); } catch (_) {}
          }
        }, cfg.PING_INTERVAL_MS);
      });

      dataConn.on('data', (msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'busy') {
          disconnectSession('Receiver is already in use.', false);
        } else if (msg.type === 'bye') {
          disconnectSession('', true);
        } else if (msg.type === 'pong' && typeof msg.t === 'number') {
          const oneWay = (performance.now() - msg.t) / 2;
          const jitter = typeof msg.jitterMs === 'number' ? msg.jitterMs : 0;
          setLiveState(isPaused ? 'Paused' : 'Streaming', oneWay + jitter);
        }
      });

      dataConn.on('close', () => {
        if (isConnected) {
          disconnectSession('Disconnected from computer.', false);
        }
      });

      const modeCfg = cfg.AUDIO_MODES[currentMode] || cfg.AUDIO_MODES.low;
      mediaCall = peer.call(targetId, localStream, {
        sdpTransform: (sdp) => common.mungeOpusSdp(sdp, modeCfg)
      });

      if (mediaCall && mediaCall.peerConnection) {
        const pc = mediaCall.peerConnection;
        pc.addEventListener('iceconnectionstatechange', () => {
          if (!isConnected) return;
          if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
            setLiveState(isPaused ? 'Paused' : 'Streaming');
            startRingPulse();
            applySenderBitrate(pc, currentMode);
          } else if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed') {
            disconnectSession('Connection lost.', false);
          }
        });
      }

      mediaCall.on('close', () => {
        if (isConnected) {
          disconnectSession('Disconnected from computer.', false);
        }
      });
    });
  }

  codeInput.addEventListener('input', () => {
    codeInput.value = codeInput.value.replace(/\D/g, '').slice(0, 6);
    setError('');
  });

  micBtn.addEventListener('click', () => {
    if (!isConnected) {
      connectSession();
    } else {
      togglePause();
    }
  });

  disconnectBtn.addEventListener('click', () => {
    disconnectSession('', true);
  });

  modesWrap.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn || !btn.dataset.mode) return;
    const modeName = btn.dataset.mode;
    if (!cfg.AUDIO_MODES[modeName]) return;
    currentMode = modeName;
    localStorage.setItem(cfg.STORAGE_KEYS.audioMode, currentMode);
    updateModeUI();
    if (isConnected) {
      if (dataConn && dataConn.open) {
        try { dataConn.send({ type: 'mode', mode: currentMode }); } catch (_) {}
      }
      if (mediaCall && mediaCall.peerConnection) {
        applySenderBitrate(mediaCall.peerConnection, currentMode);
      }
    }
  });

  streamTypesWrap.addEventListener('click', async (e) => {
    const btn = e.target.closest('button');
    if (!btn || !btn.dataset.stype) return;
    const nextType = btn.dataset.stype;
    if (nextType === streamType) return;
    streamType = nextType;
    localStorage.setItem(cfg.STORAGE_KEYS.streamType, streamType);
    updateStreamTypeUI();

    if (isConnected) {
      // Cleanly re-call with updated audio/video tracks
      disconnectSession('', false);
      await connectSession();
    }
  });

  // Auto-reconnect when returning from mobile background/recents
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      const saved = common.getSavedCode();
      const shouldReconnect = localStorage.getItem(cfg.STORAGE_KEYS.wasConnected) === '1';
      if (isConnected && !wakeLock) requestWakeLock();
      if (!isConnected && shouldReconnect && saved && common.currentRoute() === 'send') {
        codeInput.value = saved;
        connectSession();
      }
    }
  });

  window.addEventListener('beforeunload', () => {
    if (isConnected) disconnectSession('', false);
  });

  if (flipCamBtn) {
    flipCamBtn.addEventListener('click', (e) => { e.stopPropagation(); flipCamera(); scheduleHudHide(); });
  }
  if (txSettingsFlipBtn) {
    txSettingsFlipBtn.addEventListener('click', () => flipCamera());
  }
  if (txMirrorBtn) {
    txMirrorBtn.addEventListener('click', () => {
      txMirror = !txMirror;
      updateFlipUI();
    });
  }
  if (txPreviewBox) {
    txPreviewBox.addEventListener('click', (e) => {
      if (e.target.closest('button, input, select, .cam-drawer')) return;
      if (anyDrawerOpen()) {
        closeDrawers();
        return;
      }
      if (txHud.classList.contains('visible')) {
        txHud.classList.remove('visible');
      } else {
        showHud();
      }
    });
  }
  if (txPauseBtn) {
    txPauseBtn.addEventListener('click', (e) => { e.stopPropagation(); togglePause(); scheduleHudHide(); });
  }
  if (txCamStopBtn) {
    txCamStopBtn.addEventListener('click', (e) => { e.stopPropagation(); disconnectSession('', true); });
  }
  if (txGridBtn) {
    txGridBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const order = ['off', 'thirds', 'crosshair'];
      gridMode = order[(order.indexOf(gridMode) + 1) % order.length];
      applyGridUI();
      scheduleHudHide();
    });
  }
  if (txFilterBtn) {
    txFilterBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleDrawer(txFilterDrawer, txFilterBtn); });
  }
  if (txSettingsBtn) {
    txSettingsBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleDrawer(txSettingsDrawer, txSettingsBtn); });
  }
  if (txFsBtn) {
    txFsBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (isFullscreen()) {
        txPreviewBox.classList.remove('cam-fs');
        if (document.fullscreenElement === txPreviewBox) {
          try { await document.exitFullscreen(); } catch (_) {}
        }
      } else {
        try {
          if (txPreviewBox.requestFullscreen) {
            await txPreviewBox.requestFullscreen();
          } else {
            txPreviewBox.classList.add('cam-fs');
          }
        } catch (_) {
          txPreviewBox.classList.add('cam-fs');
        }
        showHud();
      }
      updateFsBtn();
      scheduleHudHide();
    });
    document.addEventListener('fullscreenchange', () => {
      updateFsBtn();
      if (isFullscreen()) showHud();
      else scheduleHudHide();
    });
  }
  document.querySelectorAll('[data-close-drawer]').forEach((btn) => {
    btn.addEventListener('click', (e) => { e.stopPropagation(); closeDrawers(); });
  });
  if (txFilterPresets) {
    txFilterPresets.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const fp = cfg.FILTER_PRESETS[b.dataset.fp];
      if (!fp) return;
      txFilterPresets.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      txFilters = { ...txFilters, ...fp };
      applyTxFilters(true);
    });
  }
  [txRngBrightness, txRngContrast, txRngSaturation, txRngWarmth].forEach((el) => {
    if (!el) return;
    el.addEventListener('input', () => {
      txFilters.brightness = Number(txRngBrightness.value);
      txFilters.contrast = Number(txRngContrast.value);
      txFilters.saturation = Number(txRngSaturation.value);
      txFilters.warmth = Number(txRngWarmth.value);
      applyTxFilters(true);
    });
  });

  const savedCode = common.getSavedCode();
  if (savedCode) codeInput.value = savedCode;
  updateModeUI();
  updateStreamTypeUI();
  updateFlipUI();
  applyGridUI();
  updateControls();
})();
