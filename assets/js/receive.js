(function () {
  const cfg = window.PHONEMIC_CONFIG;
  const common = window.PhoneMicCommon;

  const codeDisplay = document.getElementById('rcode');
  const statusWrap = document.getElementById('rstatus');
  const statusText = document.getElementById('rtext');

  let peer = null;
  let activeCall = null;
  let activeConn = null;
  let expiryTimer = null;

  let audioCtx = null;
  let workletNode = null;
  let sourceNode = null;
  let hiddenAudio = null;
  let currentMode = 'low';

  let lastJitterDelay = 0;
  let lastJitterCount = 0;

  function setStatus(connected) {
    statusWrap.classList.toggle('live', connected);
    statusText.textContent = connected ? 'Phone connected' : 'Waiting for phone';
  }

  function applyJitterTarget(pc, modeName) {
    if (!pc || typeof pc.getReceivers !== 'function') return;
    const mode = cfg.AUDIO_MODES[modeName] || cfg.AUDIO_MODES.low;
    for (const receiver of pc.getReceivers()) {
      if (receiver.track && receiver.track.kind === 'audio') {
        if ('jitterBufferTarget' in receiver) {
          try {
            receiver.jitterBufferTarget = mode.jitterTargetMs;
          } catch (_) {}
        }
        if ('playoutDelayHint' in receiver) {
          try {
            receiver.playoutDelayHint = mode.playoutDelayHint;
          } catch (_) {}
        }
      }
    }
  }

  async function readJitterMs(pc) {
    if (!pc || typeof pc.getStats !== 'function') return null;
    try {
      const stats = await pc.getStats();
      for (const report of stats.values()) {
        if (report.type === 'inbound-rtp' && report.kind === 'audio') {
          const d = report.jitterBufferDelay || 0;
          const c = report.jitterBufferEmittedCount || 0;
          const deltaC = c - lastJitterCount;
          const deltaD = d - lastJitterDelay;
          lastJitterDelay = d;
          lastJitterCount = c;
          if (deltaC > 0) {
            return Math.round((deltaD / deltaC) * 1000);
          }
        }
      }
    } catch (_) {}
    return null;
  }

  async function setupAudioPipeline(stream) {
    cleanupAudio();

    // Keep Chromium's WebRTC audio pipeline active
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
      try {
        await audioCtx.setSinkId(sinkId);
      } catch (_) {}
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

  function cleanupAudio() {
    if (sourceNode) {
      try { sourceNode.disconnect(); } catch (_) {}
      sourceNode = null;
    }
    if (workletNode) {
      try { workletNode.disconnect(); } catch (_) {}
      workletNode = null;
    }
    if (audioCtx) {
      try { audioCtx.close(); } catch (_) {}
      audioCtx = null;
    }
    if (hiddenAudio) {
      try {
        hiddenAudio.pause();
        hiddenAudio.srcObject = null;
      } catch (_) {}
      hiddenAudio = null;
    }
    lastJitterDelay = 0;
    lastJitterCount = 0;
  }

  function clearExpiryTimer() {
    if (expiryTimer) {
      clearTimeout(expiryTimer);
      expiryTimer = null;
    }
  }

  function teardownSession() {
    clearExpiryTimer();
    cleanupAudio();
    if (activeCall) {
      try { activeCall.close(); } catch (_) {}
      activeCall = null;
    }
    if (activeConn) {
      try { activeConn.close(); } catch (_) {}
      activeConn = null;
    }
    if (peer) {
      try { peer.destroy(); } catch (_) {}
      peer = null;
    }
    setStatus(false);
  }

  function endAndRotate() {
    teardownSession();
    startNewSession();
  }

  function startNewSession() {
    teardownSession();
    const code = common.generateCode();
    codeDisplay.textContent = code;

    peer = new Peer(common.peerIdFromCode(code), cfg.PEER_OPTIONS);

    expiryTimer = setTimeout(() => {
      if (!activeCall && !activeConn) {
        endAndRotate();
      }
    }, cfg.CODE_TTL_MS);

    peer.on('error', (err) => {
      if (err && err.type === 'unavailable-id') {
        endAndRotate();
      }
    });

    peer.on('connection', (conn) => {
      if (activeConn || activeCall) {
        conn.on('open', () => {
          try { conn.send({ type: 'busy' }); } catch (_) {}
          setTimeout(() => {
            try { conn.close(); } catch (_) {}
          }, 50);
        });
        return;
      }

      activeConn = conn;
      clearExpiryTimer();

      conn.on('data', async (msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'mute' && workletNode) {
          workletNode.port.postMessage({ type: 'mute', muted: Boolean(msg.muted) });
        } else if (msg.type === 'mode' && cfg.AUDIO_MODES[msg.mode]) {
          currentMode = msg.mode;
          if (activeCall && activeCall.peerConnection) {
            applyJitterTarget(activeCall.peerConnection, currentMode);
          }
        } else if (msg.type === 'ping') {
          const pc = activeCall ? activeCall.peerConnection : null;
          const jitterMs = await readJitterMs(pc);
          try {
            conn.send({ type: 'pong', t: msg.t, jitterMs });
          } catch (_) {}
        } else if (msg.type === 'bye') {
          endAndRotate();
        }
      });

      conn.on('close', () => {
        if (activeConn === conn) {
          endAndRotate();
        }
      });
    });

    peer.on('call', (call) => {
      if (activeCall) {
        try { call.close(); } catch (_) {}
        return;
      }

      activeCall = call;
      clearExpiryTimer();

      const modeCfg = cfg.AUDIO_MODES[currentMode] || cfg.AUDIO_MODES.low;
      call.answer(null, {
        sdpTransform: (sdp) => common.mungeOpusSdp(sdp, modeCfg)
      });

      if (call.peerConnection) {
        applyJitterTarget(call.peerConnection, currentMode);
      }

      call.on('stream', (remoteStream) => {
        setStatus(true);
        setupAudioPipeline(remoteStream);
        if (call.peerConnection) {
          applyJitterTarget(call.peerConnection, currentMode);
        }
      });

      call.on('close', () => {
        if (activeCall === call) {
          endAndRotate();
        }
      });

      call.on('error', () => {
        if (activeCall === call) {
          endAndRotate();
        }
      });
    });
  }

  document.addEventListener('click', () => {
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
  });

  window.addEventListener('phonemic:sink-changed', async (e) => {
    const newSinkId = e.detail || '';
    if (audioCtx && typeof audioCtx.setSinkId === 'function') {
      try {
        await audioCtx.setSinkId(newSinkId);
      } catch (_) {}
    }
  });

  window.addEventListener('phonemic:route', (e) => {
    if (e.detail === 'receive' && !peer) {
      startNewSession();
    }
  });

  window.addEventListener('beforeunload', teardownSession);

  if (common.currentRoute() === 'receive') {
    startNewSession();
  }
})();
