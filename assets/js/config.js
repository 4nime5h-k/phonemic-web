window.USEPHONE_CONFIG = {
  PEER_PREFIX: 'usephone-',
  PING_INTERVAL_MS: 1000,

  STORAGE_KEYS: {
    code: 'usephone_code',
    sinkId: 'usephone_sink_id',
    sinkLabel: 'usephone_sink_label',
    audioMode: 'usephone_audio_mode',
    streamType: 'usephone_stream_type',
    wasConnected: 'usephone_was_connected',
    grid: 'usephone_grid',
    filters: 'usephone_filters',
    filterPreset: 'usephone_filter_preset',
    facing: 'usephone_facing',
    rotation: 'usephone_rotation'
  },

  BRIDGE_URL: 'http://127.0.0.1:19837',
  BRIDGE_WS: 'ws://127.0.0.1:19837/video',
  BRIDGE_WEBRTC_WS: 'ws://127.0.0.1:19837/webrtc',
  VIDEO_BITRATE: 4000000,

  PEER_OPTIONS: {
    host: '0.peerjs.com',
    port: 443,
    secure: true,
    path: '/',
    debug: 0,
    config: {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun.cloudflare.com:3478' }
      ]
    }
  },

  AUDIO_MODES: {
    low: {
      label: 'Lowest delay',
      ptime: 10,
      bitrate: 64000,
      jitterTargetMs: 0,
      playoutDelayHint: 0
    },
    stable: {
      label: 'Most stable',
      ptime: 20,
      bitrate: 32000,
      jitterTargetMs: 40,
      playoutDelayHint: 0.04
    }
  },

  FILTER_PRESETS: {
    none: { brightness: 100, contrast: 100, saturation: 100, warmth: 0 },
    clean: { brightness: 104, contrast: 106, saturation: 104, warmth: 0 },
    warm: { brightness: 102, contrast: 105, saturation: 108, warmth: 24 },
    cinematic: { brightness: 96, contrast: 120, saturation: 90, warmth: 12 },
    mono: { brightness: 102, contrast: 116, saturation: 0, warmth: 0 }
  }
};
