(function () {
  const cfg = window.PHONEMIC_CONFIG;
  const common = window.PhoneMicCommon;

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
  const muteBtn = document.getElementById('mute');

  let currentMode = localStorage.getItem(cfg.STORAGE_KEYS.mode) || 'low';
  if (!cfg.AUDIO_MODES[currentMode]) currentMode = 'low';

  let isRunning = false;
  let isMuted = false;
  let peer = null;
  let dataConn = null;
  let mediaCall = null;
  let localStream = null;
  let pingTimer = null;
  let ringTimer = null;
  let wakeLock = null;

  function updateModeUI() {
    modesWrap.querySelectorAll('button').forEach((btn) => {
      btn.classList.toggle('on', btn.dataset.mode === currentMode);
    });
  }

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
    idleBox.style.display = isRunning ? 'none' : 'block';
    liveBox.style.display = isRunning ? 'block' : 'none';
    micBtn.classList.toggle('live', isRunning);
    micBtn.classList.toggle('muted', isRunning && isMuted);
    micWrap.classList.toggle('live', isRunning && !isMuted);
    micBtn.setAttribute('aria-label', isRunning ? 'Stop streaming' : 'Start streaming');
    micLabel.textContent = isRunning ? 'Tap to stop' : 'Tap to start';
    muteBtn.style.display = isRunning ? 'inline-block' : 'none';
    muteBtn.textContent = isMuted ? 'Unmute' : 'Mute';
  }

  function startRingPulse() {
    stopRingPulse();
    ringTimer = setInterval(() => {
      if (!isRunning || isMuted) {
        ringEl.style.transform = 'scale(1)';
        return;
      }
      ringEl.style.transform = `scale(${1 + Math.random() * 0.3})`;
    }, 160);
  }

  function stopRingPulse() {
    if (ringTimer) {
      clearInterval(ringTimer);
      ringTimer = null;
    }
    ringEl.style.transform = 'scale(1)';
  }

  async function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => {
        wakeLock = null;
      });
    } catch (_) {}
  }

  async function releaseWakeLock() {
    if (wakeLock) {
      try { await wakeLock.release(); } catch (_) {}
      wakeLock = null;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && isRunning && !wakeLock) {
      requestWakeLock();
    }
  });

  async function applySenderBitrate(pc, modeName) {
    if (!pc || typeof pc.getSenders !== 'function') return;
    const mode = cfg.AUDIO_MODES[modeName] || cfg.AUDIO_MODES.low;
    for (const sender of pc.getSenders()) {
      if (sender.track && sender.track.kind === 'audio') {
        try {
          const params = sender.getParameters();
          if (!params.encodings || params.encodings.length === 0) {
            params.encodings = [{}];
          }
          params.encodings[0].maxBitrate = mode.bitrate;
          await sender.setParameters(params);
        } catch (_) {}
      }
    }
  }

  function stopStreaming(errorMsg) {
    stopRingPulse();
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (dataConn && dataConn.open) {
      try { dataConn.send({ type: 'bye' }); } catch (_) {}
    }
    if (mediaCall) {
      try { mediaCall.close(); } catch (_) {}
      mediaCall = null;
    }
    if (dataConn) {
      try { dataConn.close(); } catch (_) {}
      dataConn = null;
    }
    if (peer) {
      try { peer.destroy(); } catch (_) {}
      peer = null;
    }
    if (localStream) {
      for (const track of localStream.getTracks()) {
        track.stop();
      }
      localStream = null;
    }

    releaseWakeLock();
    isRunning = false;
    isMuted = false;
    delayText.textContent = '-- ms delay';
    updateControls();
    setError(errorMsg || '');
  }

  async function startStreaming() {
    const code = codeInput.value.replace(/\D/g, '').slice(0, 6);
    codeInput.value = code;
    if (code.length !== 6) {
      setError('Enter the 6-digit code from your computer.');
      codeInput.focus();
      return;
    }

    setError('');
    isRunning = true;
    isMuted = false;
    updateControls();
    setLiveState('Accessing mic…');

    try {
      localStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: 48000,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        },
        video: false
      });
    } catch (_) {
      stopStreaming('Microphone permission denied.');
      return;
    }

    await requestWakeLock();
    setLiveState('Connecting…');

    const targetId = common.peerIdFromCode(code);
    peer = new Peer(undefined, cfg.PEER_OPTIONS);

    peer.on('error', (err) => {
      if (!isRunning) return;
      if (err && err.type === 'peer-unavailable') {
        stopStreaming('Code not found or expired.');
      } else {
        stopStreaming('Connection error. Check network and try again.');
      }
    });

    peer.on('open', () => {
      if (!isRunning) return;

      dataConn = peer.connect(targetId, { reliable: true });

      dataConn.on('open', () => {
        if (!isRunning) return;
        try {
          dataConn.send({ type: 'mode', mode: currentMode });
          dataConn.send({ type: 'mute', muted: isMuted });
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
          stopStreaming('Receiver is already in use by another phone.');
        } else if (msg.type === 'pong' && typeof msg.t === 'number') {
          const oneWay = (performance.now() - msg.t) / 2;
          const jitter = typeof msg.jitterMs === 'number' ? msg.jitterMs : 0;
          setLiveState(isMuted ? 'Muted' : 'Streaming', oneWay + jitter);
        }
      });

      dataConn.on('close', () => {
        if (isRunning) {
          stopStreaming('Disconnected from computer.');
        }
      });

      const modeCfg = cfg.AUDIO_MODES[currentMode] || cfg.AUDIO_MODES.low;
      mediaCall = peer.call(targetId, localStream, {
        sdpTransform: (sdp) => common.mungeOpusSdp(sdp, modeCfg)
      });

      if (mediaCall && mediaCall.peerConnection) {
        const pc = mediaCall.peerConnection;
        pc.addEventListener('iceconnectionstatechange', () => {
          if (!isRunning) return;
          if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
            setLiveState(isMuted ? 'Muted' : 'Streaming');
            startRingPulse();
            applySenderBitrate(pc, currentMode);
          } else if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed') {
            stopStreaming('Connection lost.');
          }
        });
      }

      mediaCall.on('close', () => {
        if (isRunning) {
          stopStreaming('Disconnected from computer.');
        }
      });
    });
  }

  codeInput.addEventListener('input', () => {
    codeInput.value = codeInput.value.replace(/\D/g, '').slice(0, 6);
    setError('');
  });

  micBtn.addEventListener('click', () => {
    if (isRunning) {
      stopStreaming('');
    } else {
      startStreaming();
    }
  });

  muteBtn.addEventListener('click', () => {
    if (!isRunning || !localStream) return;
    isMuted = !isMuted;
    for (const track of localStream.getAudioTracks()) {
      track.enabled = !isMuted;
    }
    if (dataConn && dataConn.open) {
      try { dataConn.send({ type: 'mute', muted: isMuted }); } catch (_) {}
    }
    updateControls();
    setLiveState(isMuted ? 'Muted' : 'Streaming');
  });

  modesWrap.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn || !btn.dataset.mode) return;
    const modeName = btn.dataset.mode;
    if (!cfg.AUDIO_MODES[modeName]) return;
    currentMode = modeName;
    localStorage.setItem(cfg.STORAGE_KEYS.mode, currentMode);
    updateModeUI();
    if (isRunning) {
      if (dataConn && dataConn.open) {
        try { dataConn.send({ type: 'mode', mode: currentMode }); } catch (_) {}
      }
      if (mediaCall && mediaCall.peerConnection) {
        applySenderBitrate(mediaCall.peerConnection, currentMode);
      }
    }
  });

  window.addEventListener('beforeunload', () => {
    if (isRunning) stopStreaming('');
  });

  updateModeUI();
  updateControls();
})();
