(function () {
  const common = window.PhoneMicCommon;

  const osWrap = document.getElementById('os');
  const stepsList = document.getElementById('steps');
  const devSelect = document.getElementById('dev');
  const beepBtn = document.getElementById('beep');
  const setupStatus = document.getElementById('setupStatus');

  const OS_STEPS = {
    windows: [
      {
        title: 'Install VB-Cable',
        desc: 'Free virtual audio cable from vb-audio.com/Cable. Run the installer as administrator, then restart.',
        link: { text: 'Download VB-Cable', url: 'https://vb-audio.com/Cable/' }
      },
      {
        title: 'Set the output',
        desc: 'Choose “CABLE Input (VB-Audio Virtual Cable)” as the output device below.'
      },
      {
        title: 'Pick the mic',
        desc: 'In Zoom, Meet, Discord, or OBS, choose “CABLE Output (VB-Audio Virtual Cable)” as the microphone.'
      },
      {
        title: 'Undo anytime',
        desc: 'Run VBCABLE_Setup_x64.exe as administrator again, click Remove Driver, and reboot.'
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
      },
      {
        title: 'Undo anytime',
        desc: 'Uninstalls BlackHole 2ch:',
        cmd: 'brew uninstall blackhole-2ch'
      }
    ],
    linux: [
      {
        title: 'Create the virtual mic',
        desc: 'Run these two commands in a terminal:',
        cmd: 'pactl load-module module-null-sink sink_name=phonemic_sink sink_properties=device.description=PhoneMic_Output\npactl load-module module-remap-source master=phonemic_sink.monitor source_name=phonemic_mic source_properties=device.description="Phone Mic"'
      },
      {
        title: 'Set the output',
        desc: 'Choose “PhoneMic_Output” as the output device below (click the dropdown to refresh labels if needed).'
      },
      {
        title: 'Pick the mic',
        desc: 'Choose “Phone Mic” as the microphone in Zoom, Meet, Discord, or OBS.'
      },
      {
        title: 'Make permanent (optional)',
        desc: 'Persist across reboots:',
        cmd: 'printf \'%s\\n\' \'load-module module-null-sink sink_name=phonemic_sink sink_properties=device.description=PhoneMic_Output\' \'load-module module-remap-source master=phonemic_sink.monitor source_name=phonemic_mic source_properties=device.description="Phone Mic"\' | sudo tee /etc/pulse/default.pa.d/phonemic.pa'
      },
      {
        title: 'Undo anytime',
        desc: 'Removes the virtual mic:',
        cmd: 'pactl unload-module module-remap-source && pactl unload-module module-null-sink'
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
    if (btn && btn.dataset.os) {
      renderOS(btn.dataset.os);
    }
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
      if (dev.deviceId === savedId) {
        opt.selected = true;
      }
      devSelect.appendChild(opt);
    }
  }

  devSelect.addEventListener('focus', () => {
    populateDevices(true);
  });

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
      if (sinkId && typeof ctx.setSinkId === 'function') {
        await ctx.setSinkId(sinkId);
      }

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
