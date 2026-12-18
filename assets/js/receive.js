(function () {
  const cfg = window.USEPHONE_CONFIG;
  const common = window.UsephoneCommon;

  const codeDisplay = document.getElementById('rcode');
  const statusWrap = document.getElementById('rstatus');
  const statusText = document.getElementById('rtext');
  const newCodeBtn = document.getElementById('newCodeBtn');
  const rxDisconnectBtn = document.getElementById('rxDisconnectBtn');
  const obsLink = document.getElementById('obsLink');
  const rxCamBox = document.getElementById('rxCamBox');
  const rxVideo = document.getElementById('rxVideo');
  const rxPreviewImg = document.getElementById('rxPreviewImg');
  const nativeNetInfo = document.getElementById('nativeNetInfo');
  const obsVideo = document.getElementById('obsVideo');

  const filterPresets = document.getElementById('filterPresets');
  const rngBrightness = document.getElementById('rngBrightness');
  const rngContrast = document.getElementById('rngContrast');
  const rngSaturation = document.getElementById('rngSaturation');
  const rngWarmth = document.getElementById('rngWarmth');
  const valBrightness = document.getElementById('valBrightness');
  const valContrast = document.getElementById('valContrast');
  const valSaturation = document.getElementById('valSaturation');
  const valWarmth = document.getElementById('valWarmth');
  const mirrorBtn = document.getElementById('mirrorBtn');
  const rotateBtn = document.getElementById('rotateBtn');
  const vcamStatus = document.getElementById('vcamStatus');
  const vcamText = document.getElementById('vcamText');

  let peer = null;
  let activeCall = null;
  let activeConn = null;
  let retryTimer = null;
  let nativeMode = false;
  let nativePollTimer = null;
  let previewPolling = false;

  let bridgeWs = null;
  let bridgePc = null;
  let bridgeMode = 'webrtc';
  let bridgeTimer = null;
  let bridgeReader = null;
  let bridgeReconnectTimer = null;
  let bridgeCanvas = null;
  let bridgeCtx = null;
  let encodingFrame = false;
  let videoRotation = Number(localStorage.getItem(cfg.STORAGE_KEYS.rotation) || 0) % 360;
  if (![0, 90, 180, 270].includes(videoRotation)) videoRotation = 0;

  let audioCtx = null;
  let workletNode = null;
  let sourceNode = null;
  let hiddenAudio = null;
  let currentMode = localStorage.getItem(cfg.STORAGE_KEYS.audioMode) || 'low';
  let lastJitterDelay = 0;
  let lastJitterCount = 0;

  let filters = (() => {
    try {
      return JSON.parse(localStorage.getItem(cfg.STORAGE_KEYS.filters) || 'null') || {
        brightness: 100, contrast: 100, saturation: 100, warmth: 0, mirror: false
      };
    } catch (_) {
      return { brightness: 100, contrast: 100, saturation: 100, warmth: 0, mirror: false };
    }
  })();

  function applyFilters() {
    rngBrightness.value = filters.brightness;
    rngContrast.value = filters.contrast;
    rngSaturation.value = filters.saturation;
    rngWarmth.value = filters.warmth;
    valBrightness.textContent = `${filters.brightness}%`;
    valContrast.textContent = `${filters.contrast}%`;
    valSaturation.textContent = `${filters.saturation}%`;
    valWarmth.textContent = `${filters.warmth}%`;
    mirrorBtn.textContent = `Mirror: ${filters.mirror ? 'On' : 'Off'}`;

    const cssFilter = common.buildCssFilter(filters);
    const transforms = [];
    if (videoRotation) transforms.push(`rotate(${videoRotation}deg)`);
    if (filters.mirror) transforms.push('scaleX(-1)');
    const cssTransform = transforms.length ? transforms.join(' ') : 'none';
    rxVideo.style.filter = cssFilter;
    rxVideo.style.transform = cssTransform;
    obsVideo.style.filter = cssFilter;
    obsVideo.style.transform = cssTransform;
    if (rotateBtn) rotateBtn.textContent = `Rotate: ${videoRotation}°`;
    localStorage.setItem(cfg.STORAGE_KEYS.filters, JSON.stringify(filters));
    if (nativeMode && cfg.BRIDGE_URL) {
      fetch(`${cfg.BRIDGE_URL}/control`, {
        method: 'POST',
        mode: 'cors',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rotation: videoRotation, mirror: filters.mirror, filters })
      }).catch(() => {});
    }
    if (bridgeWs && bridgeWs.readyState === WebSocket.OPEN && bridgeMode === 'webrtc') {
      try {
        bridgeWs.send(JSON.stringify({ type: 'transform', rotation: videoRotation, mirror: filters.mirror }));
        bridgeWs.send(JSON.stringify({ type: 'filters', filters }));
      } catch (_) {}
    }
  }

  function setVcamBadge(state, text) {
    if (!vcamStatus || !vcamText) return;
    vcamStatus.classList.toggle('live', state === 'live');
    vcamText.textContent = text;
  }

  async function checkBridgeStatus() {
    if (!cfg.BRIDGE_URL) return null;
    try {
      const res = await fetch(`${cfg.BRIDGE_URL}/status`, { mode: 'cors' });
      if (!res.ok) throw new Error('status');
      const data = await res.json();
      if (data.mode) bridgeMode = data.mode;
      if (data.ok) {
        const resLabel = data.width && data.height ? `${data.width}×${data.height}` : 'HD';
        const fpsLabel = data.fps ? ` · ${data.fps} fps` : '';
        const isNative = Boolean(data.lanIp);
        setVcamBadge(
          data.streaming ? 'live' : 'ready',
          data.streaming
            ? `PhoneCam Live (${resLabel}${fpsLabel})`
            : (isNative ? `PhoneCam Ready (${resLabel})` : `Virtual Cam Ready (${data.label || 'PhoneCam'})`)
        );
      } else {
        setVcamBadge('off', 'Virtual Cam: No /dev/video* found');
      }
      return data;
    } catch (_) {
      const isHttps = location.protocol === 'https:';
      setVcamBadge(
        'off',
        isHttps
          ? 'Virtual Cam blocked (disable Brave Shields or open http://localhost:19837/#receive)'
          : 'Virtual Cam: Run setup script once'
      );
      return null;
    }
  }

  function stopBridgeStream() {
    if (bridgeTimer) { clearInterval(bridgeTimer); bridgeTimer = null; }
    if (bridgeReader) {
      try { bridgeReader.cancel(); } catch (_) {}
      bridgeReader = null;
    }
    if (bridgeReconnectTimer) { clearTimeout(bridgeReconnectTimer); bridgeReconnectTimer = null; }
    if (bridgePc) {
      try { bridgePc.close(); } catch (_) {}
      bridgePc = null;
    }
    if (bridgeWs) {
      try { bridgeWs.close(); } catch (_) {}
      bridgeWs = null;
    }
    encodingFrame = false;
    checkBridgeStatus();
  }

  async function startWebRtcBridge(videoTrack) {
    try {
      bridgeWs = new WebSocket(cfg.BRIDGE_WEBRTC_WS);
    } catch (_) {
      return;
    }

    bridgeWs.onopen = async () => {
      try {
        bridgePc = new RTCPeerConnection({ iceServers: [] });
        const sender = bridgePc.addTrack(videoTrack, rxVideo.srcObject);
        try {
          const params = sender.getParameters();
          if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
          params.degradationPreference = 'maintain-resolution';
          params.encodings[0].maxBitrate = cfg.VIDEO_BITRATE || 4000000;
          params.encodings[0].maxFramerate = 30;
          await sender.setParameters(params);
        } catch (_) {}

        bridgePc.onicecandidate = (ev) => {
          if (ev.candidate && bridgeWs && bridgeWs.readyState === WebSocket.OPEN) {
            bridgeWs.send(JSON.stringify({ type: 'candidate', candidate: ev.candidate }));
          }
        };

        bridgePc.oniceconnectionstatechange = () => {
          if (bridgePc && (bridgePc.iceConnectionState === 'connected' || bridgePc.iceConnectionState === 'completed')) {
            setVcamBadge('live', 'Virtual Cam Live (PhoneCam · HD)');
          }
        };

        const offer = await bridgePc.createOffer();
        await bridgePc.setLocalDescription(offer);
        bridgeWs.send(JSON.stringify({ type: 'offer', sdp: offer.sdp }));
        bridgeWs.send(JSON.stringify({ type: 'transform', rotation: videoRotation, mirror: filters.mirror }));
        bridgeWs.send(JSON.stringify({ type: 'filters', filters }));
      } catch (_) {}
    };

    bridgeWs.onmessage = async (ev) => {
      if (!bridgePc || typeof ev.data !== 'string') return;
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'answer' && msg.sdp) {
          await bridgePc.setRemoteDescription({ type: 'answer', sdp: msg.sdp });
        } else if (msg.type === 'candidate' && msg.candidate) {
          await bridgePc.addIceCandidate(msg.candidate);
        }
      } catch (_) {}
    };

    bridgeWs.onclose = () => {
      if (bridgePc) { try { bridgePc.close(); } catch (_) {} bridgePc = null; }
      bridgeWs = null;
      if (rxVideo.srcObject) {
        setVcamBadge('off', 'Virtual Cam: Bridge offline');
        bridgeReconnectTimer = setTimeout(startBridgeStream, 2500);
      } else {
        checkBridgeStatus();
      }
    };

    bridgeWs.onerror = () => {};
  }

  async function startBridgeStream() {
    stopBridgeStream();
    if (!rxVideo.srcObject) return;

    const videoTrack = rxVideo.srcObject.getVideoTracks()[0];
    if (!videoTrack) return;

    await checkBridgeStatus();

    if (bridgeMode === 'webrtc' && cfg.BRIDGE_WEBRTC_WS) {
      startWebRtcBridge(videoTrack);
      return;
    }

    if (!cfg.BRIDGE_WS) return;

    const useOffscreen = typeof OffscreenCanvas === 'function';
    if (!bridgeCanvas) {
      bridgeCanvas = useOffscreen ? new OffscreenCanvas(1280, 720) : document.createElement('canvas');
      bridgeCanvas.width = 1280;
      bridgeCanvas.height = 720;
      bridgeCtx = bridgeCanvas.getContext('2d', { alpha: false });
    }

    try {
      bridgeWs = new WebSocket(cfg.BRIDGE_WS);
      bridgeWs.binaryType = 'arraybuffer';
    } catch (_) {
      return;
    }

    const drawAndEncode = (src, vw, vh) => {
      if (!bridgeWs || bridgeWs.readyState !== WebSocket.OPEN) return;
      if (encodingFrame || bridgeWs.bufferedAmount > 262144) return;
      if (!vw || !vh) return;

      const cw = 1280;
      const ch = 720;
      const swap = videoRotation === 90 || videoRotation === 270;
      const srcW = swap ? vh : vw;
      const srcH = swap ? vw : vh;
      const scale = Math.min(cw / srcW, ch / srcH);
      const drawW = vw * scale;
      const drawH = vh * scale;

      bridgeCtx.save();
      bridgeCtx.fillStyle = '#000';
      bridgeCtx.fillRect(0, 0, cw, ch);
      const cssF = common.buildCssFilter(filters);
      if (cssF !== 'none') bridgeCtx.filter = cssF;
      bridgeCtx.translate(cw / 2, ch / 2);
      if (videoRotation) bridgeCtx.rotate((videoRotation * Math.PI) / 180);
      if (filters.mirror) bridgeCtx.scale(-1, 1);
      bridgeCtx.drawImage(src, -drawW / 2, -drawH / 2, drawW, drawH);
      bridgeCtx.restore();

      encodingFrame = true;
      const toBlobPromise = useOffscreen
        ? bridgeCanvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 })
        : new Promise((resolve) => bridgeCanvas.toBlob(resolve, 'image/jpeg', 0.85));

      toBlobPromise.then((blob) => {
        encodingFrame = false;
        if (!blob || !bridgeWs || bridgeWs.readyState !== WebSocket.OPEN) return;
        return blob.arrayBuffer().then((buf) => {
          if (bridgeWs && bridgeWs.readyState === WebSocket.OPEN) {
            bridgeWs.send(buf);
          }
        });
      }).catch(() => { encodingFrame = false; });
    };

    bridgeWs.onopen = async () => {
      setVcamBadge('live', 'Virtual Cam Live (PhoneCam)');

      // MediaStreamTrackProcessor keeps running at full 30fps even when tab is behind Google Meet
      if (typeof MediaStreamTrackProcessor === 'function') {
        try {
          const processor = new MediaStreamTrackProcessor({ track: videoTrack });
          bridgeReader = processor.readable.getReader();
          while (bridgeWs && bridgeWs.readyState === WebSocket.OPEN && bridgeReader) {
            const { value: frame, done } = await bridgeReader.read();
            if (done || !frame) break;
            try {
              const vw = frame.displayWidth || frame.codedWidth;
              const vh = frame.displayHeight || frame.codedHeight;
              drawAndEncode(frame, vw, vh);
            } finally {
              frame.close();
            }
          }
        } catch (_) {}
        return;
      }

      if (typeof rxVideo.requestVideoFrameCallback === 'function') {
        const onFrame = () => {
          if (!bridgeWs || bridgeWs.readyState !== WebSocket.OPEN) return;
          drawAndEncode(rxVideo, rxVideo.videoWidth, rxVideo.videoHeight);
          rxVideo.requestVideoFrameCallback(onFrame);
        };
        rxVideo.requestVideoFrameCallback(onFrame);
      } else {
        bridgeTimer = setInterval(() => {
          drawAndEncode(rxVideo, rxVideo.videoWidth, rxVideo.videoHeight);
        }, 33);
      }
    };

    bridgeWs.onclose = () => {
      if (bridgeTimer) { clearInterval(bridgeTimer); bridgeTimer = null; }
      if (bridgeReader) { try { bridgeReader.cancel(); } catch (_) {} bridgeReader = null; }
      bridgeWs = null;
      if (rxVideo.srcObject) {
        setVcamBadge('off', 'Virtual Cam: Bridge offline');
        bridgeReconnectTimer = setTimeout(startBridgeStream, 2500);
      } else {
        checkBridgeStatus();
      }
    };

    bridgeWs.onerror = () => {};
  }

  [rngBrightness, rngContrast, rngSaturation, rngWarmth].forEach((el) => {
    el.addEventListener('input', () => {
      filters.brightness = Number(rngBrightness.value);
      filters.contrast = Number(rngContrast.value);
      filters.saturation = Number(rngSaturation.value);
      filters.warmth = Number(rngWarmth.value);
      applyFilters();
    });
  });

  mirrorBtn.addEventListener('click', () => {
    filters.mirror = !filters.mirror;
    applyFilters();
  });

  if (rotateBtn) {
    rotateBtn.addEventListener('click', () => {
      videoRotation = (videoRotation + 90) % 360;
      localStorage.setItem(cfg.STORAGE_KEYS.rotation, String(videoRotation));
      applyFilters();
    });
  }

  filterPresets.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const fp = cfg.FILTER_PRESETS[b.dataset.fp];
    if (!fp) return;
    filterPresets.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    filters = { ...filters, ...fp };
    applyFilters();
  });

  function setStatus(connected) {
    statusWrap.classList.toggle('live', connected);
    statusText.textContent = connected ? 'Phone connected' : 'Waiting for phone';
    rxDisconnectBtn.style.display = connected ? 'inline-flex' : 'none';
  }

  function applyJitterTarget(pc, modeName) {
    if (!pc || typeof pc.getReceivers !== 'function') return;
    const mode = cfg.AUDIO_MODES[modeName] || cfg.AUDIO_MODES.low;
    for (const receiver of pc.getReceivers()) {
      if (receiver.track && receiver.track.kind === 'audio') {
        if ('jitterBufferTarget' in receiver) {
          try { receiver.jitterBufferTarget = mode.jitterTargetMs; } catch (_) {}
        }
        if ('playoutDelayHint' in receiver) {
          try { receiver.playoutDelayHint = mode.playoutDelayHint; } catch (_) {}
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
          if (deltaC > 0) return Math.round((deltaD / deltaC) * 1000);
        }
      }
    } catch (_) {}
    return null;
  }

  async function setupAudioPipeline(stream) {
    cleanupAudio();
    if (stream.getAudioTracks().length === 0) return;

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

  function cleanupAudio() {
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

  function cleanupVideo() {
    stopBridgeStream();
    rxVideo.srcObject = null;
    obsVideo.srcObject = null;
    rxCamBox.style.display = 'none';
    obsLink.style.display = 'none';
  }

  function clearActiveConnection() {
    cleanupAudio();
    cleanupVideo();
    if (activeCall) { try { activeCall.close(); } catch (_) {} activeCall = null; }
    if (activeConn) { try { activeConn.close(); } catch (_) {} activeConn = null; }
    setStatus(false);
  }

  function stopPreviewLoop() {
    previewPolling = false;
    if (rxPreviewImg) {
      rxPreviewImg.style.display = 'none';
      rxPreviewImg.onload = null;
      rxPreviewImg.onerror = null;
    }
  }

  function startPreviewLoop() {
    if (previewPolling || !rxPreviewImg || !cfg.BRIDGE_URL) return;
    previewPolling = true;
    rxPreviewImg.style.display = 'block';
    const nextFrame = () => {
      if (!previewPolling || common.currentRoute() !== 'receive') {
        stopPreviewLoop();
        return;
      }
      rxPreviewImg.src = `${cfg.BRIDGE_URL}/preview.jpg?t=${Date.now()}`;
    };
    rxPreviewImg.onload = () => setTimeout(nextFrame, 120);
    rxPreviewImg.onerror = () => setTimeout(nextFrame, 400);
    nextFrame();
  }

  function teardownPeer() {
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    if (nativePollTimer) { clearInterval(nativePollTimer); nativePollTimer = null; }
    stopPreviewLoop();
    clearActiveConnection();
    if (peer) { try { peer.destroy(); } catch (_) {} peer = null; }
  }

  function applyNativeStatus(data) {
    if (!data || !data.code || !data.lanIp) return false;
    nativeMode = true;
    codeDisplay.textContent = data.code;
    setStatus(Boolean(data.streaming));
    if (nativeNetInfo) {
      nativeNetInfo.style.display = 'block';
      const client = data.streaming && data.clientName ? ` · Connected: ${data.clientName}` : '';
      nativeNetInfo.textContent = `App LAN: ${data.lanIp}:${data.tcpPort || 19838}${client}`;
    }
    rxVideo.style.display = 'none';
    if (data.streaming) {
      rxCamBox.style.display = 'block';
      startPreviewLoop();
    } else {
      stopPreviewLoop();
      rxCamBox.style.display = 'none';
    }
    return true;
  }

  async function startSession(allowRetry) {
    teardownPeer();
    const bridgeData = await checkBridgeStatus();
    if (applyNativeStatus(bridgeData)) {
      applyFilters();
      nativePollTimer = setInterval(async () => {
        if (common.currentRoute() !== 'receive') {
          stopPreviewLoop();
          return;
        }
        const d = await checkBridgeStatus();
        applyNativeStatus(d);
      }, 1500);
      return;
    }

    nativeMode = false;
    if (nativeNetInfo) nativeNetInfo.style.display = 'none';
    rxVideo.style.display = 'block';
    stopPreviewLoop();
    const code = common.getOrCreateCode();
    codeDisplay.textContent = code;

    peer = new Peer(common.peerIdFromCode(code), cfg.PEER_OPTIONS);

    peer.on('error', (err) => {
      if (err && err.type === 'unavailable-id') {
        if (allowRetry) {
          retryTimer = setTimeout(() => startSession(false), 1200);
        } else {
          common.saveCode(common.generateCode());
          startSession(false);
        }
      }
    });

    peer.on('connection', (conn) => {
      if (activeConn && activeConn.open) {
        conn.on('open', () => {
          try { conn.send({ type: 'busy' }); } catch (_) {}
          setTimeout(() => { try { conn.close(); } catch (_) {} }, 50);
        });
        return;
      }

      activeConn = conn;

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
          try { conn.send({ type: 'pong', t: msg.t, jitterMs }); } catch (_) {}
        } else if (msg.type === 'filters' && msg.filters && typeof msg.filters === 'object') {
          filters = { ...filters, ...msg.filters };
          applyFilters();
        } else if (msg.type === 'bye') {
          clearActiveConnection();
        }
      });

      conn.on('close', () => {
        if (activeConn === conn) {
          clearActiveConnection();
        }
      });
    });

    peer.on('call', (call) => {
      if (activeCall) {
        try { activeCall.close(); } catch (_) {}
      }

      activeCall = call;
      const modeCfg = cfg.AUDIO_MODES[currentMode] || cfg.AUDIO_MODES.low;
      call.answer(null, {
        sdpTransform: (sdp) => common.mungeOpusSdp(sdp, modeCfg)
      });

      if (call.peerConnection) {
        applyJitterTarget(call.peerConnection, currentMode);
      }

      call.on('stream', (remoteStream) => {
        setStatus(true);
        if (remoteStream.getAudioTracks().length > 0) {
          setupAudioPipeline(remoteStream);
        } else {
          cleanupAudio();
        }

        if (remoteStream.getVideoTracks().length > 0) {
          rxVideo.srcObject = remoteStream;
          obsVideo.srcObject = remoteStream;
          rxCamBox.style.display = 'block';
          obsLink.style.display = 'inline-flex';
          applyFilters();
          startBridgeStream();
        } else {
          cleanupVideo();
        }

        if (call.peerConnection) {
          applyJitterTarget(call.peerConnection, currentMode);
        }
      });

      call.on('close', () => {
        if (activeCall === call) {
          clearActiveConnection();
        }
      });

      call.on('error', () => {
        if (activeCall === call) {
          clearActiveConnection();
        }
      });
    });
  }

  newCodeBtn.addEventListener('click', async () => {
    if (nativeMode && cfg.BRIDGE_URL) {
      try {
        const res = await fetch(`${cfg.BRIDGE_URL}/new-code`, { method: 'POST', mode: 'cors' });
        const d = await res.json();
        if (d.code) codeDisplay.textContent = d.code;
        setStatus(false);
        rxCamBox.style.display = 'none';
      } catch (_) {}
      return;
    }
    common.saveCode(common.generateCode());
    startSession(false);
  });

  rxDisconnectBtn.addEventListener('click', async () => {
    if (nativeMode && cfg.BRIDGE_URL) {
      try {
        const res = await fetch(`${cfg.BRIDGE_URL}/disconnect`, { method: 'POST', mode: 'cors' });
        const d = await res.json();
        if (d.code) codeDisplay.textContent = d.code;
        setStatus(false);
        rxCamBox.style.display = 'none';
      } catch (_) {}
      return;
    }
    if (activeConn && activeConn.open) {
      try { activeConn.send({ type: 'bye' }); } catch (_) {}
    }
    common.saveCode(common.generateCode());
    startSession(false);
  });

  window.addEventListener('usephone:sink-changed', async (e) => {
    if (audioCtx && typeof audioCtx.setSinkId === 'function') {
      try { await audioCtx.setSinkId(e.detail || ''); } catch (_) {}
    }
  });

  window.addEventListener('usephone:route', (e) => {
    if ((e.detail === 'receive' || e.detail === 'receive-cam') && !peer) {
      startSession(true);
    }
  });

  document.addEventListener('click', () => {
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
  });

  window.addEventListener('beforeunload', teardownPeer);

  applyFilters();
  checkBridgeStatus();
  if (common.currentRoute() === 'receive' || common.currentRoute() === 'receive-cam') {
    startSession(true);
  }
})();
