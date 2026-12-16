window.PHONEMIC_CONFIG = {
  PEER_PREFIX: 'phonemic-web-',
  CODE_TTL_MS: 10 * 60 * 1000, // 10 minutes
  PING_INTERVAL_MS: 1000,

  STORAGE_KEYS: {
    sinkId: 'phonemic_sink_id',
    sinkLabel: 'phonemic_sink_label',
    mode: 'phonemic_mode'
  },

  PEER_OPTIONS: {
    host: '0.peerjs.com',
    port: 443,
    secure: true,
    path: '/',
    debug: 0,
    config: {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
        // Optional free TURN server (uncomment and add your credentials if needed
        // for strict symmetric NATs / corporate firewalls):
        // ,{
        //   urls: 'turn:YOUR_TURN_HOST:3478',
        //   username: 'YOUR_TURN_USERNAME',
        //   credential: 'YOUR_TURN_PASSWORD'
        // }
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
  }
};
