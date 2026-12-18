#!/usr/bin/env node
const http = require('http');
const fs = require('fs');
const { execSync, spawn } = require('child_process');

const PORT = 4789;
let ffmpegProc = null;
let videoDev = null;

function ensureVirtualMic() {
  try {
    const sinks = execSync('pactl list short sinks', { encoding: 'utf8' });
    if (!sinks.includes('phonemic_sink')) {
      execSync('pactl load-module module-null-sink sink_name=phonemic_sink sink_properties=device.description=PhoneMic_Output');
      execSync('pactl load-module module-remap-source master=phonemic_sink.monitor source_name=phonemic_mic source_properties=device.description="Phone Mic"');
      console.log('[mic] Created virtual mic: Phone Mic (output -> PhoneMic_Output)');
    } else {
      console.log('[mic] Virtual mic ready: Phone Mic');
    }
  } catch (e) {
    console.log('[mic] Could not configure pactl virtual mic:', e.message);
  }
}

function findVideoDevice() {
  try {
    const devs = fs.readdirSync('/dev')
      .filter((f) => /^video\d+$/.test(f))
      .map((f) => `/dev/${f}`)
      .sort();
    if (devs.length === 0) return null;

    for (const d of devs) {
      try {
        const namePath = `/sys/class/video4linux/${d.replace('/dev/', '')}/name`;
        const name = fs.readFileSync(namePath, 'utf8').trim();
        if (name.toLowerCase().includes('phonecam') || name.toLowerCase().includes('v4l2')) {
          return d;
        }
      } catch (_) {}
    }
    return devs[0];
  } catch (_) {
    return null;
  }
}

function startFfmpeg(dev) {
  if (ffmpegProc) return ffmpegProc;
  console.log(`[cam] Streaming frames to ${dev} via ffmpeg...`);
  ffmpegProc = spawn('ffmpeg', [
    '-hide_banner',
    '-loglevel', 'error',
    '-y',
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    '-i', '-',
    '-vf', 'format=yuv420p',
    '-f', 'v4l2',
    dev
  ], { stdio: ['pipe', 'inherit', 'inherit'] });

  ffmpegProc.on('exit', () => {
    ffmpegProc = null;
  });
  return ffmpegProc;
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

ensureVirtualMic();
videoDev = findVideoDevice();
if (!videoDev) {
  console.log('\n[cam] No /dev/video* virtual camera found.');
  console.log('      Run these two commands once to enable PhoneCam on Ubuntu:');
  console.log('      sudo apt install -y v4l2loopback-dkms');
  console.log('      sudo modprobe v4l2loopback exclusive_caps=1 card_label="PhoneCam"\n');
} else {
  console.log(`[cam] Virtual camera ready: ${videoDev}`);
}

const server = http.createServer((req, res) => {
  setCors(res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.url === '/health' && req.method === 'GET') {
    if (!videoDev) videoDev = findVideoDevice();
    res.writeHead(videoDev ? 200 : 503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: Boolean(videoDev), device: videoDev }));
    return;
  }

  if (req.url === '/frame' && req.method === 'POST') {
    if (!videoDev) videoDev = findVideoDevice();
    if (!videoDev) {
      res.writeHead(503);
      res.end('No v4l2loopback device');
      return;
    }

    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const buf = Buffer.concat(chunks);
      const ff = startFfmpeg(videoDev);
      if (ff && ff.stdin.writable) {
        ff.stdin.write(buf);
      }
      res.writeHead(200);
      res.end('ok');
    });
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[usephone] Linux bridge listening on http://127.0.0.1:${PORT}`);
  console.log('[usephone] Keep this running and open /app.html in your browser.');
});

function shutdown() {
  if (ffmpegProc) {
    try { ffmpegProc.kill('SIGTERM'); } catch (_) {}
  }
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
