(function () {
  const cfg = window.USEPHONE_CONFIG;
  const common = window.UsephoneCommon;

  // Sidebar & Panels
  const sideRows = document.querySelectorAll('.side-row[data-panel]');
  const sideNavBtns = document.querySelectorAll('.side-nav-btn[data-panel]');
  const stageTitle = document.getElementById('stageTitle');
  const togMic = document.getElementById('togMic');
  const togCam = document.getElementById('togCam');
  const togBoth = document.getElementById('togBoth');
  const togExtend = document.getElementById('togExtend');

  const statusDot = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');
  const sinkPill = document.getElementById('sinkPill');
  const disconnectBtn = document.getElementById('disconnectBtn');

  // Role & Pairing
  const roleReceiverBtn = document.getElementById('roleReceiverBtn');
  const roleSenderBtn = document.getElementById('roleSenderBtn');
  const rxPairBox = document.getElementById('rxPairBox');
  const txPairBox = document.getElementById('txPairBox');
  const rxCodeDisplay = document.getElementById('rxCodeDisplay');
  const newCodeBtn = document.getElementById('newCodeBtn');
  const txCodeInput = document.getElementById('txCodeInput');
  const txConnectBtn = document.getElementById('txConnectBtn');
  const txErr = document.getElementById('txErr');

  // Mic & Audio
  const audioModeGroup = document.getElementById('audioModeGroup');
  const muteBtn = document.getElementById('muteBtn');

  // Camera & Filters
  const previewVideo = document.getElementById('previewVideo');
  const gridOverlay = document.getElementById('gridOverlay');
  const gridGroup = document.getElementById('gridGroup');
  const eventPresetGroup = document.getElementById('eventPresetGroup');
  const filterPresetGroup = document.getElementById('filterPresetGroup');
  const rngBrightness = document.getElementById('rngBrightness');
  const rngContrast = document.getElementById('rngContrast');
  const rngSaturation = document.getElementById('rngSaturation');
  const rngWarmth = document.getElementById('rngWarmth');
  const valBrightness = document.getElementById('valBrightness');
  const valContrast = document.getElementById('valContrast');
  const valSaturation = document.getElementById('valSaturation');
  const valWarmth = document.getElementById('valWarmth');
  const mirrorBtn = document.getElementById('mirrorBtn');
  const hwControlsCard = document.getElementById('hwControlsCard');
  const hwControlsContainer = document.getElementById('hwControlsContainer');

  // Setup
  const osTabs = document.getElementById('osTabs');
  const osStepsBox = document.getElementById('osStepsBox');
  const sinkSelect = document.getElementById('sinkSelect');
  const testToneBtn = document.getElementById('testToneBtn');
  const setupStatus = document.getElementById('setupStatus');

  // Extend Display Modal
  const extendModal = document.getElementById('extendModal');
  const closeExtendModalBtn = document.getElementById('closeExtendModalBtn');

  // State (persisted for auto-reconnect)
  let role = localStorage.getItem(cfg.STORAGE_KEYS.role) || 'receiver';
  let audioMode = localStorage.getItem(cfg.STORAGE_KEYS.audioMode) || 'low';
  let isMuted = false;
  let micOn = localStorage.getItem(cfg.STORAGE_KEYS.micOn) === '1';
  let camOn = localStorage.getItem(cfg.STORAGE_KEYS.camOn) === '1';
  let currentPreset = localStorage.getItem(cfg.STORAGE_KEYS.preset) || 'meet';
  let gridMode = localStorage.getItem(cfg.STORAGE_KEYS.grid) || 'off';
  let filters = (() => {
    try {
      return JSON.parse(localStorage.getItem(cfg.STORAGE_KEYS.filters) || 'null') || {
        brightness: 100, contrast: 100, saturation: 100, warmth: 0, mirror: false
      };
    } catch (_) {
      return { brightness: 100, contrast: 100, saturation: 100, warmth: 0, mirror: false };
    }
  })();

  let signaling = null;
  let localStream = null;
  let wakeLock = null;
  let pingTimer = null;

  // Receiver AudioContext + AudioWorklet + Virtual Cam Bridge
  let audioCtx = null;
  let workletNode = null;
  let sourceNode = null;
  let hiddenAudio = null;
  let lastJitterDelay = 0;
  let lastJitterCount = 0;
  let camBridgeTimer = null;
  let camBridgeBusy = false;
  let camCanvas = null;

  function stopCamBridge() {
    if (camBridgeTimer) {
      clearInterval(camBridgeTimer);
      camBridgeTimer = null;
    }
    camBridgeBusy = false;
  }

  async function startCamBridge() {
    stopCamBridge();
    try {
      const res = await fetch('http://127.0.0.1:4789/health');
      if (!res.ok) return;
    } catch (_) {
      return;
    }

    if (!camCanvas) camCanvas = document.createElement('canvas');
    const ctx = camCanvas.getContext('2d');

    camBridgeTimer = setInterval(() => {
      if (camBridgeBusy || !previewVideo.srcObject || previewVideo.videoWidth === 0) return;
      if (camCanvas.width !== previewVideo.videoWidth || camCanvas.height !== previewVideo.videoHeight) {
        camCanvas.width = previewVideo.videoWidth;
        camCanvas.height = previewVideo.videoHeight;
      }

      ctx.save();
      ctx.filter = common.buildCssFilter(filters);
      if (filters.mirror) {
        ctx.translate(camCanvas.width, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(previewVideo, 0, 0, camCanvas.width, camCanvas.height);
      ctx.restore();

      camBridgeBusy = true;
      camCanvas.toBlob((blob) => {
        if (!blob) { camBridgeBusy = false; return; }
        fetch('http://127.0.0.1:4789/frame', {
          method: 'POST',
          headers: { 'Content-Type': 'image/jpeg' },
          body: blob
        })
          .catch(() => {})
          .finally(() => { camBridgeBusy = false; });
      }, 'image/jpeg', 0.85);
    }, 33);
  }

  function setStatus(connected, text) {
    statusDot.classList.toggle('live', Boolean(connected));
    statusText.textContent = text;
  }

  function updateSinkPill() {
    sinkPill.textContent = `Out: ${common.getSavedSinkLabel()}`;
  }

  // Sidebar navigation
  function showPanel(panelKey) {
    sideRows.forEach((r) => r.classList.toggle('active', r.dataset.panel === panelKey));
    sideNavBtns.forEach((b) => b.classList.toggle('active', b.dataset.panel === panelKey));

    document.getElementById('panel-mic').classList.toggle('active', panelKey === 'mic' || panelKey === 'miccam');
    document.getElementById('panel-cam').classList.toggle('active', panelKey === 'cam' || panelKey === 'miccam');
    document.getElementById('panel-setup').classList.toggle('active', panelKey === 'setup');

    const titles = { mic: 'Mic', cam: 'Camera', miccam: 'Mic + Cam', setup: 'Virtual Mic Setup' };
    stageTitle.textContent = titles[panelKey] || 'Mic';
  }

  sideRows.forEach((row) => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('.switch')) return;
      const p = row.dataset.panel;
      if (p === 'extend') {
        extendModal.classList.add('open');
        return;
      }
      showPanel(p);
    });
  });

  sideNavBtns.forEach((btn) => {
    btn.addEventListener('click', () => showPanel(btn.dataset.panel));
  });

  // Extend Display modal
  togExtend.addEventListener('change', () => {
    if (togExtend.checked) {
      togExtend.checked = false;
      extendModal.classList.add('open');
    }
  });
  closeExtendModalBtn.addEventListener('click', () => extendModal.classList.remove('open'));
  extendModal.addEventListener('click', (e) => {
    if (e.target === extendModal) extendModal.classList.remove('open');
  });

  // Wake Lock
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

  // AudioWorklet receiver pipeline
  async function setupAudioPipeline(stream) {
    cleanupAudioPipeline();
    if (stream.getAudioTracks().length === 0) return;

    hiddenAudio = document.createElement('audio');
    hiddenAudio.srcObject = stream;
    hiddenAudio.muted = true;
    hiddenAudio.playsInline = true;
    hiddenAudio.play().catch(() => {});

    try {
      audioCtx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
    } catch (_) {
      audioCtx = new AudioContext({ latencyHint: 'interactive' });
    }

    const sinkId = common.getSavedSinkId();
    if (sinkId && typeof audioCtx.setSinkId === 'function') {
      try { await audioCtx.setSinkId(sinkId); } catch (_) {}
    }

    await audioCtx.audioWorklet.addModule('/assets/js/audio-worklet.js');
    sourceNode = audioCtx.createMediaStreamSource(stream);
    workletNode = new AudioWorkletNode(audioCtx, 'passthrough-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2]
    });
    sourceNode.connect(workletNode);
    workletNode.connect(audioCtx.destination);

    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
  }

  function cleanupAudioPipeline() {
    if (sourceNode) { try { sourceNode.disconnect(); } catch (_) {} sourceNode = null; }
    if (workletNode) { try { workletNode.disconnect(); } catch (_) {} workletNode = null; }
    if (audioCtx) { try { audioCtx.close(); } catch (_) {} audioCtx = null; }
    if (hiddenAudio) {
      try { hiddenAudio.pause(); hiddenAudio.srcObject = null; } catch (_) {}
      hiddenAudio = null;
    }
    lastJitterDelay = 0;
    lastJitterCount = 0;
  }

  async function readJitterMs(pc) {
    if (!pc || typeof pc.getStats !== 'function') return 0;
    try {
      const stats = await pc.getStats();
      for (const r of stats.values()) {
        if (r.type === 'inbound-rtp' && r.kind === 'audio') {
          const d = r.jitterBufferDelay || 0;
          const c = r.jitterBufferEmittedCount || 0;
          const dc = c - lastJitterCount;
          const dd = d - lastJitterDelay;
          lastJitterDelay = d;
          lastJitterCount = c;
          if (dc > 0) return Math.round((dd / dc) * 1000);
        }
      }
    } catch (_) {}
    return 0;
  }

  // Camera Hardware Capabilities (Sender)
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
      { key: 'exposureCompensation', label: 'Exposure Comp' },
      { key: 'iso', label: 'ISO' },
      { key: 'exposureTime', label: 'Shutter (ns)' },
      { key: 'colorTemperature', label: 'White Balance (K)' }
    ];

    for (const s of sliders) {
      const c = caps[s.key];
      if (c && typeof c.min === 'number' && typeof c.max === 'number' && c.max > c.min) {
        const val = settings[s.key] != null ? settings[s.key] : c.min;
        fields.push({
          type: 'range',
          key: s.key,
          label: s.label,
          min: c.min,
          max: c.max,
          step: c.step || 1,
          val
        });
      }
    }

    if (Array.isArray(caps.focusMode) && caps.focusMode.length > 0) {
      fields.push({
        type: 'select',
        key: 'focusMode',
        label: 'Focus Mode',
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
      const wrap = document.createElement('div');
      wrap.className = 'field';
      if (f.type === 'range') {
        wrap.innerHTML = `<label>${f.label} <span class="mono">${f.val}</span></label><input type="range" min="${f.min}" max="${f.max}" step="${f.step}" value="${f.val}">`;
        const inp = wrap.querySelector('input');
        const span = wrap.querySelector('span');
        inp.addEventListener('input', async () => {
          const num = Number(inp.value);
          span.textContent = String(num);
          try {
            await videoTrack.applyConstraints({ advanced: [{ [f.key]: num }] });
          } catch (_) {}
        });
      } else {
        const opts = f.options.map((o) => `<option value="${o}" ${o === f.val ? 'selected' : ''}>${o}</option>`).join('');
        wrap.innerHTML = `<label>${f.label}</label><select>${opts}</select>`;
        const sel = wrap.querySelector('select');
        sel.addEventListener('change', async () => {
          try {
            await videoTrack.applyConstraints({ advanced: [{ [f.key]: sel.value }] });
          } catch (_) {}
        });
      }
      hwControlsContainer.appendChild(wrap);
    }
  }

  // Filters & Grid
  function applyFiltersUI() {
    rngBrightness.value = filters.brightness;
    rngContrast.value = filters.contrast;
    rngSaturation.value = filters.saturation;
    rngWarmth.value = filters.warmth;
    valBrightness.textContent = `${filters.brightness}%`;
    valContrast.textContent = `${filters.contrast}%`;
    valSaturation.textContent = `${filters.saturation}%`;
    valWarmth.textContent = `${filters.warmth}%`;
    mirrorBtn.textContent = `Mirror: ${filters.mirror ? 'On' : 'Off'}`;

    previewVideo.style.filter = common.buildCssFilter(filters);
    previewVideo.style.transform = filters.mirror ? 'scaleX(-1)' : 'none';
    localStorage.setItem(cfg.STORAGE_KEYS.filters, JSON.stringify(filters));
    if (signaling) {
      signaling.sendData({ type: 'filters', filters });
    }
  }

  function applyGridUI() {
    gridOverlay.className = 'grid-overlay' + (gridMode === 'off' ? '' : ` ${gridMode}`);
    gridGroup.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.dataset.grid === gridMode);
    });
    localStorage.setItem(cfg.STORAGE_KEYS.grid, gridMode);
  }

  gridGroup.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    gridMode = b.dataset.grid;
    applyGridUI();
  });

  [rngBrightness, rngContrast, rngSaturation, rngWarmth].forEach((el) => {
    el.addEventListener('input', () => {
      filters.brightness = Number(rngBrightness.value);
      filters.contrast = Number(rngContrast.value);
      filters.saturation = Number(rngSaturation.value);
      filters.warmth = Number(rngWarmth.value);
      applyFiltersUI();
    });
  });

  mirrorBtn.addEventListener('click', () => {
    filters.mirror = !filters.mirror;
    applyFiltersUI();
  });

  filterPresetGroup.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const fp = cfg.FILTER_PRESETS[b.dataset.fp];
    if (!fp) return;
    filterPresetGroup.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
    filters = { ...filters, ...fp };
    applyFiltersUI();
  });

  eventPresetGroup.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !cfg.EVENT_PRESETS[b.dataset.preset]) return;
    applyEventPreset(b.dataset.preset, true);
  });

  async function applyEventPreset(name, broadcast) {
    const p = cfg.EVENT_PRESETS[name];
    if (!p) return;
    currentPreset = name;
    localStorage.setItem(cfg.STORAGE_KEYS.preset, name);
    eventPresetGroup.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x.dataset.preset === name));

    audioMode = p.audioMode;
    localStorage.setItem(cfg.STORAGE_KEYS.audioMode, audioMode);
    updateAudioModeUI();

    filters = { ...p.filters };
    applyFiltersUI();

    if (broadcast && signaling) {
      signaling.sendData({ type: 'preset', preset: name });
      signaling.sendData({ type: 'mode', mode: audioMode });
    }

    if (role === 'sender' && camOn && localStream) {
      const vt = localStream.getVideoTracks()[0];
      if (vt) {
        try {
          await vt.applyConstraints({
            width: { ideal: p.width },
            height: { ideal: p.height },
            frameRate: { ideal: p.frameRate }
          });
        } catch (_) {}
      }
    }
  }

  function updateAudioModeUI() {
    audioModeGroup.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.dataset.amode === audioMode);
    });
  }

  audioModeGroup.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    audioMode = b.dataset.amode;
    localStorage.setItem(cfg.STORAGE_KEYS.audioMode, audioMode);
    updateAudioModeUI();
    if (signaling) {
      signaling.audioMode = audioMode;
      signaling.sendData({ type: 'mode', mode: audioMode });
      if (role === 'receiver') signaling.applyJitterTarget(audioMode);
    }
  });

  muteBtn.addEventListener('click', () => {
    isMuted = !isMuted;
    muteBtn.textContent = isMuted ? 'Unmute Mic' : 'Mute Mic';
    muteBtn.classList.toggle('btn-danger', isMuted);
    if (localStream) {
      for (const t of localStream.getAudioTracks()) t.enabled = !isMuted;
    }
    if (signaling) signaling.sendData({ type: 'mute', muted: isMuted });
    if (workletNode) workletNode.port.postMessage({ type: 'mute', muted: isMuted });
  });

  // Stream acquisition (Sender)
  async function acquireSenderStream() {
    stopLocalStream();
    if (!micOn && !camOn) return null;

    const p = cfg.EVENT_PRESETS[currentPreset] || cfg.EVENT_PRESETS.meet;
    const constraints = {
      audio: micOn ? {
        channelCount: 1,
        sampleRate: 48000,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      } : false,
      video: camOn ? {
        facingMode: 'environment',
        width: { ideal: p.width },
        height: { ideal: p.height },
        frameRate: { ideal: p.frameRate }
      } : false
    };

    localStream = await navigator.mediaDevices.getUserMedia(constraints);
    if (isMuted) {
      for (const t of localStream.getAudioTracks()) t.enabled = false;
    }
    if (camOn) {
      previewVideo.srcObject = localStream;
      renderHardwareControls(localStream.getVideoTracks()[0]);
    } else {
      previewVideo.srcObject = null;
      hwControlsCard.style.display = 'none';
    }
    return localStream;
  }

  function stopLocalStream() {
    if (localStream) {
      for (const t of localStream.getTracks()) t.stop();
      localStream = null;
    }
    previewVideo.srcObject = null;
    hwControlsCard.style.display = 'none';
  }

  function syncToggleUI() {
    togMic.checked = micOn;
    togCam.checked = camOn;
    togBoth.checked = micOn && camOn;
    localStorage.setItem(cfg.STORAGE_KEYS.micOn, micOn ? '1' : '0');
    localStorage.setItem(cfg.STORAGE_KEYS.camOn, camOn ? '1' : '0');
  }

  async function onStreamTogglesChanged() {
    syncToggleUI();
    if (role !== 'sender') return;
    if (!micOn && !camOn) {
      stopLocalStream();
      return;
    }
    try {
      const stream = await acquireSenderStream();
      if (signaling && signaling.pc) {
        await signaling.replaceOrAddStream(stream);
      } else {
        connectSender();
      }
    } catch (_) {
      txErr.textContent = 'Camera/Mic permission denied.';
    }
  }

  togMic.addEventListener('change', () => {
    micOn = togMic.checked;
    onStreamTogglesChanged();
  });

  togCam.addEventListener('change', () => {
    camOn = togCam.checked;
    onStreamTogglesChanged();
  });

  togBoth.addEventListener('change', () => {
    micOn = togBoth.checked;
    camOn = togBoth.checked;
    onStreamTogglesChanged();
  });

  // Signaling Session Management
  function stopSignaling(deleteRoom) {
    stopCamBridge();
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
    if (signaling) {
      signaling.close(deleteRoom);
      signaling = null;
    }
    cleanupAudioPipeline();
    releaseWakeLock();
    setStatus(false, role === 'receiver' ? 'Waiting' : 'Disconnected');
  }

  function startReceiver() {
    stopSignaling(false);
    const code = common.getOrCreateCode();
    rxCodeDisplay.textContent = code;
    setStatus(false, 'Waiting');

    signaling = new window.UsephoneSignaling({
      code,
      role: 'receiver',
      audioMode,
      onState: (st) => {
        if (st === 'connected' || st === 'completed') {
          setStatus(true, 'Connected');
        } else if (st === 'disconnected' || st === 'failed' || st === 'closed') {
          setStatus(false, 'Waiting');
        }
      },
      onTrack: (stream) => {
        if (stream.getAudioTracks().length > 0) setupAudioPipeline(stream);
        if (stream.getVideoTracks().length > 0) {
          previewVideo.srcObject = stream;
          startCamBridge();
        }
      },
      onData: async (msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'mute' && workletNode) {
          workletNode.port.postMessage({ type: 'mute', muted: Boolean(msg.muted) });
        } else if (msg.type === 'mode' && cfg.AUDIO_MODES[msg.mode]) {
          audioMode = msg.mode;
          updateAudioModeUI();
          signaling.applyJitterTarget(audioMode);
        } else if (msg.type === 'preset') {
          applyEventPreset(msg.preset, false);
        } else if (msg.type === 'filters') {
          filters = { ...filters, ...msg.filters };
          applyFiltersUI();
        } else if (msg.type === 'ping') {
          const jitterMs = await readJitterMs(signaling ? signaling.pc : null);
          signaling.sendData({ type: 'pong', t: msg.t, jitterMs });
        } else if (msg.type === 'bye') {
          stopSignaling(false);
          startReceiver();
        }
      },
      onError: (err) => setStatus(false, err)
    });

    signaling.startReceiver();
  }

  async function connectSender() {
    const code = txCodeInput.value.replace(/\D/g, '').slice(0, 6);
    txCodeInput.value = code;
    if (code.length !== 6) {
      txErr.textContent = 'Enter 6-digit code.';
      return;
    }
    txErr.textContent = '';
    common.saveCode(code);

    if (!micOn && !camOn) {
      micOn = true;
      syncToggleUI();
    }

    stopSignaling(false);
    setStatus(false, 'Connecting…');

    let stream = null;
    try {
      stream = await acquireSenderStream();
    } catch (_) {
      txErr.textContent = 'Mic/Camera permission denied.';
      setStatus(false, 'Disconnected');
      return;
    }

    await requestWakeLock();

    signaling = new window.UsephoneSignaling({
      code,
      role: 'sender',
      audioMode,
      onState: (st) => {
        if (st === 'connected' || st === 'completed') {
          setStatus(true, 'Connected');
          if (!pingTimer) {
            pingTimer = setInterval(() => {
              if (signaling) signaling.sendData({ type: 'ping', t: performance.now() });
            }, cfg.PING_INTERVAL_MS);
          }
        } else if (st === 'disconnected' || st === 'failed' || st === 'closed') {
          setStatus(false, 'Reconnecting…');
        }
      },
      onData: (msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'pong' && typeof msg.t === 'number') {
          const oneWay = (performance.now() - msg.t) / 2;
          const total = Math.max(1, Math.round(oneWay + (msg.jitterMs || 0)));
          setStatus(true, `Connected • ${total} ms`);
        } else if (msg.type === 'preset') {
          applyEventPreset(msg.preset, false);
        } else if (msg.type === 'mode' && cfg.AUDIO_MODES[msg.mode]) {
          audioMode = msg.mode;
          updateAudioModeUI();
        }
      },
      onError: (err) => {
        txErr.textContent = err;
        setStatus(false, 'Disconnected');
      }
    });

    await signaling.startSender(stream);
  }

  function switchRole(newRole) {
    role = newRole;
    localStorage.setItem(cfg.STORAGE_KEYS.role, role);
    roleReceiverBtn.classList.toggle('active', role === 'receiver');
    roleSenderBtn.classList.toggle('active', role === 'sender');
    rxPairBox.style.display = role === 'receiver' ? 'block' : 'none';
    txPairBox.style.display = role === 'sender' ? 'flex' : 'none';

    stopSignaling(false);
    stopLocalStream();

    if (role === 'receiver') {
      startReceiver();
    } else {
      const saved = common.getSavedCode();
      if (saved) {
        txCodeInput.value = saved;
        if (micOn || camOn) connectSender();
      }
    }
  }

  roleReceiverBtn.addEventListener('click', () => switchRole('receiver'));
  roleSenderBtn.addEventListener('click', () => switchRole('sender'));
  txConnectBtn.addEventListener('click', connectSender);

  newCodeBtn.addEventListener('click', () => {
    const oldCode = common.getSavedCode();
    if (signaling) signaling.close(true);
    else if (oldCode) fetch(`${cfg.SIGNALING_URL}/pair?code=${oldCode}`, { method: 'DELETE' }).catch(() => {});
    common.saveCode(common.generateCode());
    startReceiver();
  });

  disconnectBtn.addEventListener('click', () => {
    if (signaling) signaling.sendData({ type: 'bye' });
    stopSignaling(true);
    stopLocalStream();
    common.saveCode('');
    micOn = false;
    camOn = false;
    syncToggleUI();
    if (role === 'receiver') {
      startReceiver();
    } else {
      txCodeInput.value = '';
    }
  });

  // Auto-reconnect on mobile foreground return
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && role === 'sender') {
      if ((micOn || camOn) && common.getSavedCode()) {
        requestWakeLock();
        if (!signaling || !signaling.pc || signaling.pc.iceConnectionState === 'disconnected' || signaling.pc.iceConnectionState === 'failed' || signaling.pc.iceConnectionState === 'closed') {
          connectSender();
        }
      }
    }
  });

  // Setup OS Instructions & Silent SinkId
  const OS_HTML = {
    windows: `
      <p>1. Install free <a href="https://vb-audio.com/Cable/" target="_blank" rel="noopener" style="color:var(--accent);">VB-Cable</a>, run as admin, and reboot.</p>
      <p style="margin-top:6px;">2. Select <strong>CABLE Input</strong> below. In Zoom/Meet/OBS, pick <strong>CABLE Output</strong> as mic.</p>
    `,
    macos: `
      <p>1. Install <a href="https://existential.audio/blackhole/" target="_blank" rel="noopener" style="color:var(--accent);">BlackHole 2ch</a> or run:</p>
      <div class="cmd-box"><code>brew install blackhole-2ch</code><button class="btn" type="button" data-copy="brew install blackhole-2ch" style="height:28px;padding:0 10px;font-size:11px;">Copy</button></div>
      <p style="margin-top:8px;">2. Select <strong>BlackHole 2ch</strong> below and as mic in your apps.</p>
    `,
    linux: `
      <p>1. Create the virtual mic (PipeWire / PulseAudio):</p>
      <div class="cmd-box"><code>pactl load-module module-null-sink sink_name=phonemic_sink sink_properties=device.description=PhoneMic_Output && pactl load-module module-remap-source master=phonemic_sink.monitor source_name=phonemic_mic source_properties=device.description="Phone Mic"</code><button class="btn" type="button" data-copy='pactl load-module module-null-sink sink_name=phonemic_sink sink_properties=device.description=PhoneMic_Output && pactl load-module module-remap-source master=phonemic_sink.monitor source_name=phonemic_mic source_properties=device.description="Phone Mic"' style="height:28px;padding:0 10px;font-size:11px;">Copy</button></div>
      <p style="margin-top:8px;">2. Select <strong>PhoneMic_Output</strong> below. Pick <strong>Phone Mic</strong> in Zoom/Meet/OBS.</p>
    `
  };

  function renderSetupOS(osKey) {
    osTabs.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.os === osKey));
    osStepsBox.innerHTML = OS_HTML[osKey] || OS_HTML.linux;
    osStepsBox.querySelectorAll('[data-copy]').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(b.dataset.copy);
          b.textContent = 'Copied';
          setTimeout(() => { b.textContent = 'Copy'; }, 1200);
        } catch (_) {}
      });
    });
  }

  osTabs.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) renderSetupOS(b.dataset.os);
  });

  let labelsUnlocked = false;
  async function populateSinks(unlock) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    if (unlock && !labelsUnlocked) {
      labelsUnlocked = true;
      try {
        const tmp = await navigator.mediaDevices.getUserMedia({ audio: true });
        for (const t of tmp.getTracks()) t.stop();
      } catch (_) {}
    }
    const devs = await navigator.mediaDevices.enumerateDevices();
    const outs = devs.filter((d) => d.kind === 'audiooutput');
    const saved = common.getSavedSinkId();
    sinkSelect.innerHTML = '<option value="">Default output</option>';
    for (const d of outs) {
      const opt = document.createElement('option');
      opt.value = d.deviceId;
      opt.textContent = d.label || `Audio Output (${d.deviceId.slice(0, 6)})`;
      if (d.deviceId === saved) opt.selected = true;
      sinkSelect.appendChild(opt);
    }
  }

  sinkSelect.addEventListener('focus', () => populateSinks(true));
  sinkSelect.addEventListener('change', () => {
    const opt = sinkSelect.options[sinkSelect.selectedIndex];
    common.saveSink(sinkSelect.value, opt ? opt.textContent : 'Default output');
    setupStatus.textContent = 'Saved output device.';
  });

  window.addEventListener('usephone:sink-changed', async (e) => {
    updateSinkPill();
    if (audioCtx && typeof audioCtx.setSinkId === 'function') {
      try { await audioCtx.setSinkId(e.detail.id || ''); } catch (_) {}
    }
  });

  testToneBtn.addEventListener('click', async () => {
    setupStatus.textContent = 'Playing test tone…';
    try {
      const ctx = new AudioContext({ latencyHint: 'interactive' });
      const sinkId = common.getSavedSinkId();
      if (sinkId && typeof ctx.setSinkId === 'function') await ctx.setSinkId(sinkId);
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.frequency.value = 660;
      g.gain.setValueAtTime(0.0001, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.58);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.6);
      setTimeout(() => { ctx.close().catch(() => {}); setupStatus.textContent = 'Done.'; }, 650);
    } catch (_) {
      setupStatus.textContent = 'Failed to play to selected device.';
    }
  });

  document.addEventListener('click', () => {
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  });

  // Boot
  syncToggleUI();
  updateAudioModeUI();
  applyFiltersUI();
  applyGridUI();
  updateSinkPill();
  renderSetupOS(common.detectOS());
  populateSinks(false);
  switchRole(role);
})();
