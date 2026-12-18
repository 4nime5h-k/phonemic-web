(function () {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }

  const cfg = window.USEPHONE_CONFIG;
  const VIEWS = ['home', 'receive', 'send', 'setup', 'receive-cam'];

  function currentRoute() {
    const h = (location.hash || '#home').slice(1);
    return VIEWS.indexOf(h) >= 0 ? h : 'home';
  }

  function applyRoute() {
    const view = currentRoute();
    VIEWS.forEach((v) => {
      const el = document.getElementById('v-' + v);
      if (el) el.classList.toggle('on', v === view);
    });
    document.querySelectorAll('#links a').forEach((a) => {
      a.classList.toggle('on', a.dataset.v === view);
    });
    document.body.classList.toggle('obs-mode', view === 'receive-cam');
    window.scrollTo(0, 0);
    window.dispatchEvent(new CustomEvent('usephone:route', { detail: view }));
  }

  window.addEventListener('hashchange', applyRoute);
  window.addEventListener('DOMContentLoaded', applyRoute);

  function generateCode() {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    return String(arr[0] % 1000000).padStart(6, '0');
  }

  function getSavedCode() {
    const c = localStorage.getItem(cfg.STORAGE_KEYS.code) || '';
    return /^\d{6}$/.test(c) ? c : '';
  }

  function saveCode(code) {
    if (code) {
      localStorage.setItem(cfg.STORAGE_KEYS.code, code);
    } else {
      localStorage.removeItem(cfg.STORAGE_KEYS.code);
    }
  }

  function getOrCreateCode() {
    let code = getSavedCode();
    if (!code) {
      code = generateCode();
      saveCode(code);
    }
    return code;
  }

  function peerIdFromCode(code) {
    return cfg.PEER_PREFIX + code;
  }

  function getSavedSinkId() {
    return localStorage.getItem(cfg.STORAGE_KEYS.sinkId) || '';
  }

  function saveSink(id, label) {
    localStorage.setItem(cfg.STORAGE_KEYS.sinkId, id || '');
    localStorage.setItem(cfg.STORAGE_KEYS.sinkLabel, label || '');
    window.dispatchEvent(new CustomEvent('usephone:sink-changed', { detail: id || '' }));
  }

  function detectOS() {
    const uaDataPlatform = navigator.userAgentData && navigator.userAgentData.platform
      ? navigator.userAgentData.platform.toLowerCase()
      : '';
    const ua = (uaDataPlatform || navigator.platform || navigator.userAgent || '').toLowerCase();

    if (ua.includes('win')) return 'windows';
    if (ua.includes('mac')) return 'macos';
    return 'linux';
  }

  // Strictly modifies ONLY m=audio and leaves m=video untouched
  function mungeOpusSdp(sdp, opts) {
    const ptime = (opts && opts.ptime) || 10;
    const bitrate = (opts && opts.bitrate) || 64000;
    const lines = sdp.split('\r\n');
    let opusPt = null;
    let inAudio = false;

    for (const line of lines) {
      if (line.startsWith('m=')) {
        inAudio = line.startsWith('m=audio ');
      }
      if (inAudio) {
        const m = line.match(/^a=rtpmap:(\d+)\s+opus\/48000/i);
        if (m) {
          opusPt = m[1];
          break;
        }
      }
    }

    if (!opusPt) return sdp;

    const fmtpParams = [
      'minptime=10',
      'useinbandfec=1',
      'usedtx=0',
      'stereo=0',
      'sprop-stereo=0',
      `maxaveragebitrate=${bitrate}`
    ].join(';');

    const out = [];
    inAudio = false;
    let inVideo = false;
    let sawFmtp = false;
    let addedVideoBw = false;

    for (const line of lines) {
      if (line.startsWith('m=')) {
        inAudio = line.startsWith('m=audio ');
        inVideo = line.startsWith('m=video ');
        addedVideoBw = false;
      }

      if (inAudio && (line.startsWith('a=ptime:') || line.startsWith('a=maxptime:'))) {
        continue;
      }

      if (inAudio && line.startsWith(`a=fmtp:${opusPt} `)) {
        out.push(`a=fmtp:${opusPt} ${fmtpParams}`);
        out.push(`a=ptime:${ptime}`);
        sawFmtp = true;
        continue;
      }

      if (inVideo && line.startsWith('b=AS:')) {
        out.push('b=AS:4000');
        addedVideoBw = true;
        continue;
      }

      out.push(line);

      if (inVideo && !addedVideoBw && line.startsWith('c=IN ')) {
        out.push('b=AS:4000');
        addedVideoBw = true;
      }

      if (inAudio && !sawFmtp && line.startsWith(`a=rtpmap:${opusPt} `)) {
        out.push(`a=fmtp:${opusPt} ${fmtpParams}`);
        out.push(`a=ptime:${ptime}`);
        sawFmtp = true;
      }
    }

    return out.join('\r\n');
  }

  function buildCssFilter(f) {
    if (!f) return 'none';
    const b = f.brightness != null ? f.brightness : 100;
    const c = f.contrast != null ? f.contrast : 100;
    const s = f.saturation != null ? f.saturation : 100;
    const w = f.warmth != null ? f.warmth : 0;
    return `brightness(${b}%) contrast(${c}%) saturate(${s}%) sepia(${w}%)`;
  }

  window.UsephoneCommon = {
    currentRoute,
    generateCode,
    getSavedCode,
    saveCode,
    getOrCreateCode,
    peerIdFromCode,
    getSavedSinkId,
    saveSink,
    detectOS,
    mungeOpusSdp,
    buildCssFilter
  };
})();
