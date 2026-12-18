window.USEPHONE_CONFIG = {
  // Set to your deployed Cloudflare Worker URL in production,
  // e.g. 'https://usephone-signaling.your-subdomain.workers.dev'
  // On localhost, defaults to `npx wrangler dev` (http://127.0.0.1:8787).
  SIGNALING_URL: (location.hostname === 'localhost' || location.hostname === '127.0.0.1')
    ? 'http://127.0.0.1:8787'
    : 'https://usephone-signaling.usephone.workers.dev',

  POLL_INTERVAL_MS: 800,
  PING_INTERVAL_MS: 1000,

  STORAGE_KEYS: {
    code: 'usephone_code',
    role: 'usephone_role',
    sinkId: 'usephone_sink_id',
    sinkLabel: 'usephone_sink_label',
    audioMode: 'usephone_audio_mode',
    micOn: 'usephone_mic_on',
    camOn: 'usephone_cam_on',
    grid: 'usephone_grid',
    preset: 'usephone_preset',
    filterPreset: 'usephone_filter_preset',
    filters: 'usephone_filters'
  },

  DEFAULT_ICE_SERVERS: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' }
  ],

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

  EVENT_PRESETS: {
    meet: {
      label: 'Meet',
      width: 1280,
      height: 720,
      frameRate: 30,
      audioMode: 'stable',
      filters: { brightness: 102, contrast: 102, saturation: 100, warmth: 0, mirror: false }
    },
    live: {
      label: 'Live',
      width: 1920,
      height: 1080,
      frameRate: 30,
      audioMode: 'low',
      filters: { brightness: 102, contrast: 112, saturation: 115, warmth: 5, mirror: false }
    },
    studio: {
      label: 'Studio',
      width: 1280,
      height: 720,
      frameRate: 30,
      audioMode: 'low',
      filters: { brightness: 100, contrast: 115, saturation: 106, warmth: 16, mirror: false }
    },
    lowlight: {
      label: 'Low Light',
      width: 1280,
      height: 720,
      frameRate: 24,
      audioMode: 'stable',
      filters: { brightness: 124, contrast: 106, saturation: 96, warmth: 8, mirror: false }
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
