(function () {
  const common = window.UsephoneCommon;

  const osWrap = document.getElementById('os');
  const stepsList = document.getElementById('steps');
  const devSelect = document.getElementById('dev');
  const beepBtn = document.getElementById('beep');
  const setupStatus = document.getElementById('setupStatus');

  const OS_STEPS = {
    windows: [
      {
        title: 'Install OBS Studio (virtual camera provider)',
        desc: 'Windows needs a virtual-camera provider. Install OBS Studio; it supplies “OBS Virtual Camera”, which video-call apps can select.',
        link: { text: 'Download OBS Studio', url: 'https://obsproject.com/download' }
      },
      {
        title: 'Pair your phone in the Receiver',
        desc: 'Open usephone on this Windows PC, go to Receiver, enter its 6-digit code on your Android phone, and wait until the live preview appears.'
      },
      {
        title: 'Open the clean camera view',
        desc: 'Click “OBS Clean View” on the Receiver page. It changes the same connected tab to a full-window camera preview without breaking the phone connection.'
      },
      {
        title: 'Add the preview to OBS',
        desc: 'In OBS, add a Window Capture source and select the browser window showing the usephone clean camera view. Make the source fill the canvas.'
      },
      {
        title: 'Start the Windows virtual camera',
        desc: 'Click “Start Virtual Camera” in OBS. In Google Meet, open Settings → Video → Camera and select “OBS Virtual Camera”. Keep OBS running during the call.'
      },
      {
        title: 'Set up the phone microphone (optional)',
        desc: 'Install VB-CABLE, choose “CABLE Input” as the usephone output below, then select “CABLE Output” as the microphone in Meet.',
        link: { text: 'Download VB-CABLE', url: 'https://vb-audio.com/Cable/' }
      }
    ],
    macos: [
      {
        title: 'Install BlackHole',
        desc: 'Free and open source. Get BlackHole 2ch from existential.audio/blackhole, or run:',
        cmd: 'brew install blackhole-2ch',
        link: { text: 'Download BlackHole 2ch', url: 'https://existential.audio/blackhole/' }
      },
      {
        title: 'Set the output',
        desc: 'Choose “BlackHole 2ch” as the output device below.'
      },
      {
        title: 'Pick the mic',
        desc: 'Choose “BlackHole 2ch” as the microphone in Zoom, Meet, Discord, or OBS.'
      }
    ],
    linux: [
      {
        title: 'Run one-command Linux setup',
        desc: 'Installs Phone Mic, PhoneCam (1080p v4l2loopback), and the always-on daemon:',
        cmd: 'git clone https://github.com/4nime5h-k/phonemic-web.git ~/.usephone && ~/.usephone/scripts/setup-linux.sh'
      },
      {
        title: 'Install Android Sender App (max quality)',
        desc: 'Build & install the native 1080p H.264 + 48kHz PCM Android app via ADB (requires JDK 21):',
        cmd: 'cd ~/.usephone/android && ./gradlew assembleDebug && adb install -r app/build/outputs/apk/debug/app-debug.apk'
      },
      {
        title: 'Connect via Wi-Fi or USB',
        desc: 'Open the usephone Android app (auto-discovers your PC on Wi-Fi), or run for zero-latency USB:',
        cmd: 'adb forward tcp:19838 tcp:19838'
      },
      {
        title: 'Pick in Google Meet / Zoom',
        desc: 'Select “PhoneCam” as your camera and “Phone Mic” as your microphone (always ready).'
      }
    ]
  };

  function esc(str) {
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  function renderOS(osKey) {
    const key = OS_STEPS[osKey] ? osKey : 'linux';
    osWrap.querySelectorAll('button').forEach((btn) => {
      btn.classList.toggle('on', btn.dataset.os === key);
    });

    stepsList.innerHTML = OS_STEPS[key].map((item, idx) => {
      const linkHtml = item.link
        ? ` <a class="link" style="padding:0 4px" href="${item.link.url}" target="_blank" rel="noopener">${esc(item.link.text)}</a>`
        : '';
      const cmdHtml = item.cmd
        ? `<div class="cmd"><code>${esc(item.cmd)}</code><button class="cp" type="button">Copy</button></div>`
        : '';
      return `
        <li>
          <span class="n">${idx + 1}</span>
          <div style="flex:1;min-width:0">
            <h3>${esc(item.title)}</h3>
            <p class="mute" style="font-size:14px">${esc(item.desc)}${linkHtml}</p>
            ${cmdHtml}
          </div>
        </li>
      `;
    }).join('');
  }

  osWrap.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (btn && btn.dataset.os) renderOS(btn.dataset.os);
  });

  stepsList.addEventListener('click', async (e) => {
    const btn = e.target.closest('.cp');
    if (!btn) return;
    const text = btn.previousElementSibling.textContent;
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = 'Copied';
      setTimeout(() => { btn.textContent = 'Copy'; }, 1400);
    } catch (_) {}
  });

  let labelsRequested = false;

  async function populateDevices(requestLabels) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      setupStatus.textContent = 'Device selection is not supported in this browser.';
      return;
    }

    if (requestLabels && !labelsRequested) {
      labelsRequested = true;
      try {
        const tmp = await navigator.mediaDevices.getUserMedia({ audio: true });
        for (const t of tmp.getTracks()) t.stop();
      } catch (_) {}
    }

    const devices = await navigator.mediaDevices.enumerateDevices();
    const outputs = devices.filter((d) => d.kind === 'audiooutput');
    const savedId = common.getSavedSinkId();

    devSelect.innerHTML = '<option value="">Default output</option>';
    for (const dev of outputs) {
      const opt = document.createElement('option');
      opt.value = dev.deviceId;
      opt.textContent = dev.label || `Audio Output (${dev.deviceId.slice(0, 6)})`;
      if (dev.deviceId === savedId) opt.selected = true;
      devSelect.appendChild(opt);
    }
  }

  devSelect.addEventListener('focus', () => populateDevices(true));

  devSelect.addEventListener('change', () => {
    const opt = devSelect.options[devSelect.selectedIndex];
    common.saveSink(devSelect.value, opt ? opt.textContent : '');
    setupStatus.textContent = devSelect.value
      ? `Saved: ${opt ? opt.textContent : 'selected device'}.`
      : 'Using default output.';
  });

  beepBtn.addEventListener('click', async () => {
    setupStatus.textContent = 'Playing test tone…';
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
      const sinkId = common.getSavedSinkId();
      if (sinkId && typeof ctx.setSinkId === 'function') await ctx.setSinkId(sinkId);

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 660;

      const now = ctx.currentTime;
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.15, now + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.58);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.6);

      setTimeout(() => {
        ctx.close().catch(() => {});
        setupStatus.textContent = 'Test tone finished.';
      }, 650);
    } catch (_) {
      setupStatus.textContent = 'Could not play to selected device.';
    }
  });

  renderOS(common.detectOS());
  populateDevices(false);
})();
