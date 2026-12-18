(function () {
  const cfg = window.USEPHONE_CONFIG;
  const common = window.UsephoneCommon;

  class UsephoneSignaling {
    constructor(opts) {
      this.code = opts.code;
      this.role = opts.role; // 'receiver' | 'sender'
      this.audioMode = opts.audioMode || 'low';
      this.onState = opts.onState || (() => {});
      this.onTrack = opts.onTrack || (() => {});
      this.onData = opts.onData || (() => {});
      this.onError = opts.onError || (() => {});

      this.pc = null;
      this.dc = null;
      this.pollTimer = null;
      this.iceIndex = 0;
      this.appliedOfferSdp = null;
      this.appliedAnswerSdp = null;
      this.closed = false;
    }

    async api(path, method, body) {
      const url = `${cfg.SIGNALING_URL}${path}`;
      const res = await fetch(url, {
        method: method || 'GET',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined
      });
      if (!res.ok) {
        const err = new Error(`Signaling HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      return res.json();
    }

    createPeerConnection() {
      if (this.pc) {
        try { this.pc.close(); } catch (_) {}
      }
      this.pc = new RTCPeerConnection({ iceServers: cfg.DEFAULT_ICE_SERVERS });
      this.iceIndex = 0;

      this.pc.onicecandidate = (e) => {
        if (e.candidate && !this.closed) {
          this.api('/ice', 'POST', {
            code: this.code,
            role: this.role,
            candidate: e.candidate.toJSON()
          }).catch(() => {});
        }
      };

      this.pc.oniceconnectionstatechange = () => {
        if (!this.pc || this.closed) return;
        const st = this.pc.iceConnectionState;
        this.onState(st);
      };

      this.pc.ontrack = (e) => {
        const stream = (e.streams && e.streams[0]) || new MediaStream([e.track]);
        this.onTrack(stream, e.track);
      };

      this.pc.ondatachannel = (e) => {
        this.attachDataChannel(e.channel);
      };
    }

    attachDataChannel(channel) {
      this.dc = channel;
      this.dc.onopen = () => this.onState('connected');
      this.dc.onmessage = (e) => {
        try {
          const msg = JSON.parse(e.data);
          this.onData(msg);
        } catch (_) {}
      };
      this.dc.onclose = () => {
        if (!this.closed) this.onState('disconnected');
      };
    }

    sendData(obj) {
      if (this.dc && this.dc.readyState === 'open') {
        try {
          this.dc.send(JSON.stringify(obj));
          return true;
        } catch (_) {}
      }
      return false;
    }

    applyJitterTarget(modeName) {
      if (!this.pc) return;
      const mode = cfg.AUDIO_MODES[modeName] || cfg.AUDIO_MODES.low;
      for (const receiver of this.pc.getReceivers()) {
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

    async addNewIce(iceList) {
      if (!this.pc || !Array.isArray(iceList)) return;
      while (this.iceIndex < iceList.length) {
        const cand = iceList[this.iceIndex++];
        try {
          await this.pc.addIceCandidate(new RTCIceCandidate(cand));
        } catch (_) {}
      }
    }

    async startReceiver() {
      this.closed = false;
      this.onState('waiting');

      try {
        await this.api('/pair', 'POST', { code: this.code });
      } catch (err) {
        this.onError('Signaling server unreachable.');
        return;
      }

      await this.createPeerConnection();

      this.pollTimer = setInterval(async () => {
        if (this.closed) return;
        try {
          const data = await this.api(`/offer?code=${this.code}`, 'GET');
          if (data.offer && data.offer !== this.appliedOfferSdp) {
            // Re-init PeerConnection cleanly if a new offer arrives on reconnect
            if (this.appliedOfferSdp) {
              await this.createPeerConnection();
            }
            this.appliedOfferSdp = data.offer;
            await this.pc.setRemoteDescription({ type: 'offer', sdp: data.offer });

            const answer = await this.pc.createAnswer();
            const modeCfg = cfg.AUDIO_MODES[this.audioMode] || cfg.AUDIO_MODES.low;
            const mungedSdp = common.mungeAudioSdp(answer.sdp, modeCfg);
            await this.pc.setLocalDescription({ type: 'answer', sdp: mungedSdp });
            this.applyJitterTarget(this.audioMode);

            await this.api('/answer', 'POST', { code: this.code, sdp: mungedSdp });
          }
          if (data.ice) {
            await this.addNewIce(data.ice);
          }
        } catch (_) {}
      }, cfg.POLL_INTERVAL_MS);
    }

    async startSender(localStream) {
      this.closed = false;
      this.onState('connecting');
      await this.createPeerConnection();

      const dc = this.pc.createDataChannel('usephone-ctrl', { ordered: true });
      this.attachDataChannel(dc);

      if (localStream) {
        for (const track of localStream.getTracks()) {
          this.pc.addTrack(track, localStream);
        }
      }

      const offer = await this.pc.createOffer();
      const modeCfg = cfg.AUDIO_MODES[this.audioMode] || cfg.AUDIO_MODES.low;
      const mungedSdp = common.mungeAudioSdp(offer.sdp, modeCfg);
      await this.pc.setLocalDescription({ type: 'offer', sdp: mungedSdp });

      try {
        await this.api('/offer', 'POST', { code: this.code, sdp: mungedSdp });
      } catch (err) {
        if (err.status === 404) {
          this.onError('Code not found. Open Computer (Receiver) first.');
        } else {
          this.onError('Could not reach signaling server.');
        }
        return;
      }

      this.pollTimer = setInterval(async () => {
        if (this.closed) return;
        try {
          const data = await this.api(`/answer?code=${this.code}`, 'GET');
          if (data.answer && data.answer !== this.appliedAnswerSdp) {
            this.appliedAnswerSdp = data.answer;
            await this.pc.setRemoteDescription({ type: 'answer', sdp: data.answer });
          }
          if (data.ice) {
            await this.addNewIce(data.ice);
          }
        } catch (_) {}
      }, cfg.POLL_INTERVAL_MS);
    }

    async replaceOrAddStream(localStream) {
      if (!this.pc || !localStream) return;
      const senders = this.pc.getSenders();
      let addedNew = false;

      for (const track of localStream.getTracks()) {
        const existing = senders.find((s) => s.track && s.track.kind === track.kind);
        if (existing) {
          await existing.replaceTrack(track);
        } else {
          this.pc.addTrack(track, localStream);
          addedNew = true;
        }
      }

      if (addedNew) {
        const offer = await this.pc.createOffer();
        const modeCfg = cfg.AUDIO_MODES[this.audioMode] || cfg.AUDIO_MODES.low;
        const mungedSdp = common.mungeAudioSdp(offer.sdp, modeCfg);
        await this.pc.setLocalDescription({ type: 'offer', sdp: mungedSdp });
        this.appliedAnswerSdp = null;
        this.iceIndex = 0;
        await this.api('/offer', 'POST', { code: this.code, sdp: mungedSdp });
      }
    }

    close(deleteRoom) {
      this.closed = true;
      if (this.pollTimer) {
        clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
      if (this.dc) {
        try { this.dc.close(); } catch (_) {}
        this.dc = null;
      }
      if (this.pc) {
        try { this.pc.close(); } catch (_) {}
        this.pc = null;
      }
      if (deleteRoom && this.code) {
        this.api(`/pair?code=${this.code}`, 'DELETE').catch(() => {});
      }
    }
  }

  window.UsephoneSignaling = UsephoneSignaling;
})();
