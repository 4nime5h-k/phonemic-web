#!/usr/bin/env python3
"""
usephone Native Linux Daemon (High-Precision Video + Studio Audio)

- Keeps /dev/video* (v4l2loopback) continuously open at 1920x1080 yuv420p @ 30fps
  with a standby frame when idle, so Google Meet / Zoom / Chrome ALWAYS detect
  PhoneCam immediately and never drop on reconnect or rotation.
- Native TCP server (port 19838, also works over USB via `adb forward`):
    Packet format: [type:1B][flags:1B][length:4B BE][payload]
      0x01 = H.264 Annex-B video frame (flags bits 0-1: rotation 0/90/180/270, bit 2: mirror)
      0x02 = 48 kHz mono s16le PCM audio -> pacat --device=phonemic_sink
      0x03 = Hello JSON (client metadata)
      0x04 = Ping/Control JSON
- UDP discovery responder (port 19839) so the Android app auto-discovers the PC on Wi-Fi.
- HTTP + WebSocket server (port 19837) serving the local web hub, /status, /preview.jpg,
  /control, and /video fallback for browser senders.
"""

import asyncio
import base64
import glob
import hashlib
import json
import mimetypes
import os
import random
import signal
import socket
import struct
import subprocess
import sys
import threading
import time

HTTP_HOST = os.environ.get("USEPHONE_BRIDGE_HOST", "127.0.0.1")
HTTP_PORT = int(os.environ.get("USEPHONE_BRIDGE_PORT", "19837"))
TCP_PORT = int(os.environ.get("USEPHONE_TCP_PORT", "19838"))
UDP_PORT = int(os.environ.get("USEPHONE_UDP_PORT", "19839"))
OUT_W = int(os.environ.get("USEPHONE_WIDTH", "1920"))
OUT_H = int(os.environ.get("USEPHONE_HEIGHT", "1080"))
OUT_FPS = int(os.environ.get("USEPHONE_FPS", "30"))
FRAME_BYTES = OUT_W * OUT_H * 3 // 2

WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
WEB_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
STATE_DIR = os.path.join(os.path.expanduser("~"), ".config", "usephone")
CODE_FILE = os.path.join(STATE_DIR, "code")

PKT_VIDEO_H264 = 0x01
PKT_AUDIO_PCM = 0x02
PKT_HELLO = 0x03
PKT_CONTROL = 0x04
PKT_ACK = 0x05


def load_or_create_code():
    os.makedirs(STATE_DIR, exist_ok=True)
    if os.path.isfile(CODE_FILE):
        try:
            c = open(CODE_FILE, "r", encoding="utf-8").read().strip()
            if len(c) == 6 and c.isdigit():
                return c
        except OSError:
            pass
    return rotate_code()


def rotate_code():
    os.makedirs(STATE_DIR, exist_ok=True)
    c = f"{random.randint(0, 999999):06d}"
    with open(CODE_FILE, "w", encoding="utf-8") as f:
        f.write(c)
    return c


def get_lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("8.8.8.8", 80))
        return s.getsockname()[0]
    except Exception:
        return "127.0.0.1"
    finally:
        s.close()


def find_virtual_camera():
    preferred = ("PhoneCam", "usephone Camera", "Dummy")
    for name_path in sorted(glob.glob("/sys/class/video4linux/video*/name")):
        try:
            with open(name_path, "r", encoding="utf-8", errors="ignore") as f:
                label = f.read().strip()
        except OSError:
            continue
        if any(p.lower() in label.lower() for p in preferred):
            dev = "/dev/" + os.path.basename(os.path.dirname(name_path))
            if os.path.exists(dev):
                return dev, label
    if os.path.exists("/dev/video0"):
        return "/dev/video0", "video0"
    return None, None


def make_standby_frame(w, h):
    """Generates a clean dark-slate 1920x1080 YUV420p standby frame in pure Python."""
    y_plane = bytearray([22]) * (w * h)
    # Subtle center accent bar (6px tall, 140px wide)
    cy = h // 2
    cx0 = (w // 2) - 70
    cx1 = (w // 2) + 70
    for row in range(cy - 3, cy + 3):
        off = row * w
        y_plane[off + cx0:off + cx1] = b"\xb0" * (cx1 - cx0)
    uv_size = (w // 2) * (h // 2)
    u_plane = b"\x80" * uv_size
    v_plane = b"\x80" * uv_size
    return bytes(y_plane) + u_plane + v_plane


class VideoEngine:
    """
    Owns /dev/video* persistently so Google Meet & browsers always detect PhoneCam.
    Continuously paces latest_frame at OUT_FPS into v4l2loopback.
    """

    def __init__(self):
        self.dev, self.label = find_virtual_camera()
        self.standby_frame = make_standby_frame(OUT_W, OUT_H)
        self.latest_frame = self.standby_frame
        self.frame_lock = threading.Lock()
        self.stop_event = threading.Event()

        self.writer_proc = None
        self.decoder_proc = None
        self.decoder_lock = threading.Lock()
        self.decoder_reader_thread = None

        self.pacat_proc = None
        self.pacat_lock = threading.Lock()

        self.code = load_or_create_code()
        self.connected = False
        self.client_name = ""
        self.client_transport = ""  # "native" or "web"
        self.phone_rotation = 0
        self.phone_mirror = False
        self.user_rotation = 0
        self.user_mirror = False
        self.filters = {"brightness": 100, "contrast": 100, "saturation": 100}
        self.fps_count = 0
        self.measured_fps = 0
        self.last_fps_ts = time.monotonic()
        self.bytes_rx = 0
        self.last_rx_ts = 0.0

    def start(self):
        if self.dev:
            self._start_v4l2_writer()
            threading.Thread(target=self._pacing_loop, daemon=True).start()
        else:
            print("WARNING: No /dev/video* found; running in audio-only mode", flush=True)

    def stop(self):
        self.stop_event.set()
        self.stop_decoder()
        self.stop_audio()
        if self.writer_proc:
            try:
                self.writer_proc.stdin.close()
            except Exception:
                pass
            try:
                self.writer_proc.terminate()
                self.writer_proc.wait(timeout=2)
            except Exception:
                pass
            self.writer_proc = None

    def _start_v4l2_writer(self):
        cmd = [
            "ffmpeg",
            "-hide_banner",
            "-loglevel", "error",
            "-fflags", "nobuffer",
            "-flags", "low_delay",
            "-f", "rawvideo",
            "-pixel_format", "yuv420p",
            "-video_size", f"{OUT_W}x{OUT_H}",
            "-framerate", str(OUT_FPS),
            "-i", "pipe:0",
            "-f", "v4l2",
            "-pix_fmt", "yuv420p",
            self.dev,
        ]
        self.writer_proc = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )

    def _pacing_loop(self):
        interval = 1.0 / OUT_FPS
        next_t = time.monotonic()
        while not self.stop_event.is_set():
            if self.writer_proc is None or self.writer_proc.poll() is not None:
                time.sleep(0.5)
                self._start_v4l2_writer()
                next_t = time.monotonic()
                continue

            with self.frame_lock:
                buf = self.latest_frame

            try:
                self.writer_proc.stdin.write(buf)
                self.writer_proc.stdin.flush()
            except (BrokenPipeError, OSError):
                try:
                    self.writer_proc.kill()
                except Exception:
                    pass
                self.writer_proc = None
                continue

            next_t += interval
            now = time.monotonic()
            if next_t < now - interval * 3:
                next_t = now
            elif next_t > now:
                time.sleep(next_t - now)

    def _build_vf_filter(self):
        parts = []
        total_rot = (self.phone_rotation + self.user_rotation) % 360
        if total_rot == 90:
            parts.append("transpose=1")
        elif total_rot == 180:
            parts.append("transpose=1,transpose=1")
        elif total_rot == 270:
            parts.append("transpose=2")

        if self.phone_mirror ^ self.user_mirror:
            parts.append("hflip")

        b = max(-1.0, min(1.0, (float(self.filters.get("brightness", 100)) - 100.0) / 100.0))
        c = max(0.0, min(2.0, float(self.filters.get("contrast", 100)) / 100.0))
        s = max(0.0, min(3.0, float(self.filters.get("saturation", 100)) / 100.0))
        if abs(b) > 0.01 or abs(c - 1.0) > 0.01 or abs(s - 1.0) > 0.01:
            parts.append(f"eq=brightness={b:.2f}:contrast={c:.2f}:saturation={s:.2f}")

        parts.append(
            f"scale={OUT_W}:{OUT_H}:force_original_aspect_ratio=decrease:flags=lanczos,"
            f"pad={OUT_W}:{OUT_H}:(ow-iw)/2:(oh-ih)/2:black,"
            f"format=yuv420p"
        )
        return ",".join(parts)

    def ensure_h264_decoder(self):
        with self.decoder_lock:
            if self.decoder_proc is not None and self.decoder_proc.poll() is None:
                return
            vf = self._build_vf_filter()
            cmd = [
                "ffmpeg",
                "-hide_banner",
                "-loglevel", "error",
                "-fflags", "nobuffer",
                "-flags", "low_delay",
                "-probesize", "32",
                "-analyzeduration", "0",
                "-f", "h264",
                "-i", "pipe:0",
                "-vf", vf,
                "-f", "rawvideo",
                "-pix_fmt", "yuv420p",
                "pipe:1",
            ]
            self.decoder_proc = subprocess.Popen(
                cmd,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
            )
            proc = self.decoder_proc
            self.decoder_reader_thread = threading.Thread(
                target=self._read_decoded_frames, args=(proc,), daemon=True
            )
            self.decoder_reader_thread.start()

    def restart_decoder(self):
        self.stop_decoder(reset_standby=False)

    def stop_decoder(self, reset_standby=True):
        with self.decoder_lock:
            proc = self.decoder_proc
            self.decoder_proc = None
        if proc is not None:
            try:
                proc.stdin.close()
            except Exception:
                pass
            try:
                proc.terminate()
                proc.wait(timeout=1)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
        if reset_standby:
            with self.frame_lock:
                self.latest_frame = self.standby_frame
            self.measured_fps = 0
            self.fps_count = 0

    def _read_decoded_frames(self, proc):
        while not self.stop_event.is_set():
            try:
                buf = proc.stdout.read(FRAME_BYTES)
            except Exception:
                break
            if not buf or len(buf) < FRAME_BYTES:
                break
            with self.frame_lock:
                self.latest_frame = buf
            self.fps_count += 1
            now = time.monotonic()
            if now - self.last_fps_ts >= 1.0:
                self.measured_fps = self.fps_count
                self.fps_count = 0
                self.last_fps_ts = now

    def push_h264(self, nal_bytes, rotation_deg, mirror):
        if rotation_deg != self.phone_rotation or mirror != self.phone_mirror:
            self.phone_rotation = rotation_deg
            self.phone_mirror = mirror
            self.restart_decoder()

        self.ensure_h264_decoder()
        proc = self.decoder_proc
        if proc is None or proc.stdin is None:
            return
        try:
            proc.stdin.write(nal_bytes)
            proc.stdin.flush()
            self.bytes_rx += len(nal_bytes)
            self.last_rx_ts = time.monotonic()
        except (BrokenPipeError, OSError):
            self.stop_decoder(reset_standby=False)

    def push_mjpeg_frame(self, jpg_bytes):
        """Fallback path for browser #send WebSocket (/video)."""
        vf = self._build_vf_filter()
        try:
            raw = subprocess.check_output(
                [
                    "ffmpeg", "-hide_banner", "-loglevel", "error",
                    "-f", "image2pipe", "-vcodec", "mjpeg", "-i", "pipe:0",
                    "-vf", vf, "-f", "rawvideo", "-pix_fmt", "yuv420p", "pipe:1",
                ],
                input=jpg_bytes,
                stderr=subprocess.DEVNULL,
                timeout=2,
            )
            if len(raw) == FRAME_BYTES:
                with self.frame_lock:
                    self.latest_frame = raw
                self.last_rx_ts = time.monotonic()
        except Exception:
            pass

    def ensure_audio(self):
        with self.pacat_lock:
            if self.pacat_proc is not None and self.pacat_proc.poll() is None:
                return
            cmd = [
                "pacat",
                "--playback",
                "--device=phonemic_sink",
                "--rate=48000",
                "--channels=1",
                "--format=s16le",
                "--latency-msec=10",
                "--client-name=usephone",
            ]
            self.pacat_proc = subprocess.Popen(
                cmd,
                stdin=subprocess.PIPE,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )

    def push_pcm_audio(self, pcm_bytes, muted=False):
        self.ensure_audio()
        proc = self.pacat_proc
        if proc is None or proc.stdin is None:
            return
        data = (b"\x00" * len(pcm_bytes)) if muted else pcm_bytes
        try:
            proc.stdin.write(data)
            proc.stdin.flush()
        except (BrokenPipeError, OSError):
            self.stop_audio()

    def stop_audio(self):
        with self.pacat_lock:
            proc = self.pacat_proc
            self.pacat_proc = None
        if proc is not None:
            try:
                proc.stdin.close()
            except Exception:
                pass
            try:
                proc.terminate()
                proc.wait(timeout=1)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass

    def get_preview_jpeg(self):
        """Encodes the current frame as a 640x360 JPEG on demand for dashboard preview."""
        with self.frame_lock:
            buf = self.latest_frame
        try:
            return subprocess.check_output(
                [
                    "ffmpeg", "-hide_banner", "-loglevel", "error",
                    "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", f"{OUT_W}x{OUT_H}",
                    "-i", "pipe:0",
                    "-frames:v", "1", "-vf", "scale=640:360", "-q:v", "5", "-f", "mjpeg", "pipe:1",
                ],
                input=buf,
                stderr=subprocess.DEVNULL,
                timeout=2,
            )
        except Exception:
            return b""


engine = VideoEngine()
active_native_writer = None


async def handle_native_tcp(reader, writer):
    """Handles binary stream from Android app over Wi-Fi TCP or USB adb forward."""
    global active_native_writer
    peer = writer.get_extra_info("peername")
    print(f"Native client connected from {peer}", flush=True)

    if active_native_writer and active_native_writer is not writer:
        try:
            active_native_writer.close()
        except Exception:
            pass
    active_native_writer = writer

    engine.connected = True
    engine.client_transport = "native"
    engine.client_name = str(peer[0]) if peer else "Android"

    try:
        while True:
            hdr = await reader.readexactly(6)
            ptype, flags, length = struct.unpack("!BBI", hdr)
            if length > 16 * 1024 * 1024:
                break
            payload = await reader.readexactly(length) if length > 0 else b""

            if ptype == PKT_VIDEO_H264:
                rot = (flags & 0x03) * 90
                mirror = bool(flags & 0x04)
                engine.push_h264(payload, rot, mirror)
            elif ptype == PKT_AUDIO_PCM:
                muted = bool(flags & 0x01)
                engine.push_pcm_audio(payload, muted=muted)
            elif ptype == PKT_HELLO:
                try:
                    info = json.loads(payload.decode("utf-8"))
                    req_code = str(info.get("code", ""))
                    if req_code and req_code != engine.code:
                        ack = json.dumps({"ok": False, "error": "Invalid code"}).encode("utf-8")
                        writer.write(struct.pack("!BBI", PKT_ACK, 0, len(ack)) + ack)
                        await writer.drain()
                        break
                    if info.get("device"):
                        engine.client_name = str(info["device"])
                    ack = json.dumps({
                        "ok": True,
                        "host": socket.gethostname(),
                        "width": OUT_W,
                        "height": OUT_H,
                        "fps": OUT_FPS,
                    }).encode("utf-8")
                    writer.write(struct.pack("!BBI", PKT_ACK, 0, len(ack)) + ack)
                    await writer.drain()
                except Exception:
                    pass
            elif ptype == PKT_CONTROL:
                try:
                    msg = json.loads(payload.decode("utf-8"))
                    if msg.get("type") == "ping":
                        pong = json.dumps({"type": "pong", "t": msg.get("t")}).encode("utf-8")
                        writer.write(struct.pack("!BBI", PKT_ACK, 0, len(pong)) + pong)
                        await writer.drain()
                except Exception:
                    pass
    except (asyncio.IncompleteReadError, ConnectionResetError, OSError):
        pass
    finally:
        print(f"Native client disconnected ({peer})", flush=True)
        if active_native_writer is writer:
            active_native_writer = None
            engine.connected = False
            engine.client_name = ""
            engine.client_transport = ""
            engine.stop_decoder(reset_standby=True)
            engine.stop_audio()
        try:
            writer.close()
        except Exception:
            pass


def udp_discovery_loop():
    """Responds to Android LAN discovery broadcasts on UDP 19839."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
    try:
        sock.bind(("0.0.0.0", UDP_PORT))
    except OSError as e:
        print(f"UDP discovery bind failed: {e}", flush=True)
        return

    hostname = socket.gethostname()
    while not engine.stop_event.is_set():
        try:
            data, addr = sock.recvfrom(1024)
            if b"USEPHONE_DISCOVER" in data:
                reply = json.dumps({
                    "service": "usephone",
                    "host": hostname,
                    "ip": get_lan_ip(),
                    "port": TCP_PORT,
                    "code": engine.code,
                }).encode("utf-8")
                sock.sendto(reply, addr)
        except OSError:
            break
    sock.close()


def cors_headers():
    return (
        "Access-Control-Allow-Origin: *\r\n"
        "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
        "Access-Control-Allow-Headers: *\r\n"
        "Access-Control-Allow-Private-Network: true\r\n"
    )


async def read_ws_frame(reader):
    header = await reader.readexactly(2)
    b1, b2 = header[0], header[1]
    opcode = b1 & 0x0F
    masked = (b2 & 0x80) != 0
    length = b2 & 0x7F
    if length == 126:
        length = struct.unpack("!H", await reader.readexactly(2))[0]
    elif length == 127:
        length = struct.unpack("!Q", await reader.readexactly(8))[0]
    mask_key = await reader.readexactly(4) if masked else b""
    payload = await reader.readexactly(length) if length > 0 else b""
    if masked and length > 0:
        rep = (mask_key * ((length // 4) + 1))[:length]
        payload = (int.from_bytes(payload, "little") ^ int.from_bytes(rep, "little")).to_bytes(length, "little")
    return opcode, payload


def build_ws_frame(opcode, payload=b""):
    length = len(payload)
    first = 0x80 | (opcode & 0x0F)
    if length < 126:
        return bytes([first, length]) + payload
    if length < 65536:
        return struct.pack("!BBH", first, 126, length) + payload
    return struct.pack("!BBQ", first, 127, length) + payload


async def handle_web_video_ws(reader, writer, headers):
    key = headers.get("sec-websocket-key", "")
    if not key:
        writer.close()
        return
    accept = base64.b64encode(hashlib.sha1((key + WS_GUID).encode("ascii")).digest()).decode("ascii")
    writer.write((
        "HTTP/1.1 101 Switching Protocols\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
    ).encode("ascii"))
    await writer.drain()

    writer.write(build_ws_frame(0x1, json.dumps({"type": "ready", "device": engine.dev, "label": engine.label}).encode("utf-8")))
    await writer.drain()

    try:
        while True:
            opcode, payload = await read_ws_frame(reader)
            if opcode == 0x8:
                break
            if opcode == 0x9:
                writer.write(build_ws_frame(0xA, payload))
                await writer.drain()
                continue
            if opcode == 0x2 and payload:
                engine.push_mjpeg_frame(payload)
    except (asyncio.IncompleteReadError, ConnectionResetError, OSError):
        pass
    finally:
        if not engine.connected:
            engine.stop_decoder(reset_standby=True)
        try:
            writer.close()
        except Exception:
            pass


async def handle_http(reader, writer):
    try:
        raw = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=5)
    except Exception:
        writer.close()
        return

    lines = raw.decode("utf-8", errors="replace").split("\r\n")
    if not lines or " " not in lines[0]:
        writer.close()
        return

    parts = lines[0].split(" ")
    method = parts[0].upper()
    path = parts[1].split("?")[0]

    headers = {}
    for line in lines[1:]:
        if ":" in line:
            k, v = line.split(":", 1)
            headers[k.strip().lower()] = v.strip()

    if headers.get("upgrade", "").lower() == "websocket" and path == "/video":
        await handle_web_video_ws(reader, writer, headers)
        return

    content_len = int(headers.get("content-length", "0") or "0")
    body_bytes = b""
    if content_len > 0:
        try:
            body_bytes = await asyncio.wait_for(reader.readexactly(content_len), timeout=5)
        except Exception:
            body_bytes = b""

    if method == "OPTIONS":
        writer.write(("HTTP/1.1 204 No Content\r\n" + cors_headers() + "Content-Length: 0\r\n\r\n").encode("ascii"))
        await writer.drain()
        writer.close()
        return

    if method == "GET" and path == "/status":
        lan_ip = get_lan_ip()
        body = json.dumps({
            "ok": bool(engine.dev),
            "device": engine.dev,
            "label": engine.label,
            "code": engine.code,
            "lanIp": lan_ip,
            "tcpPort": TCP_PORT,
            "pairUri": f"usephone://{lan_ip}:{TCP_PORT}/{engine.code}",
            "streaming": engine.connected,
            "transport": engine.client_transport,
            "clientName": engine.client_name,
            "fps": engine.measured_fps,
            "width": OUT_W,
            "height": OUT_H,
        }).encode("utf-8")
        writer.write((
            "HTTP/1.1 200 OK\r\n" + cors_headers()
            + "Content-Type: application/json\r\n"
            + f"Content-Length: {len(body)}\r\nConnection: close\r\n\r\n"
        ).encode("ascii") + body)
        await writer.drain()
        writer.close()
        return

    if method == "GET" and path == "/preview.jpg":
        jpg = await asyncio.get_running_loop().run_in_executor(None, engine.get_preview_jpeg)
        writer.write((
            "HTTP/1.1 200 OK\r\n" + cors_headers()
            + "Content-Type: image/jpeg\r\nCache-Control: no-store\r\n"
            + f"Content-Length: {len(jpg)}\r\nConnection: close\r\n\r\n"
        ).encode("ascii") + jpg)
        await writer.drain()
        writer.close()
        return

    if method == "POST" and path in ("/new-code", "/disconnect"):
        engine.code = rotate_code()
        if active_native_writer:
            try:
                active_native_writer.close()
            except Exception:
                pass
        body = json.dumps({"code": engine.code}).encode("utf-8")
        writer.write((
            "HTTP/1.1 200 OK\r\n" + cors_headers()
            + "Content-Type: application/json\r\n"
            + f"Content-Length: {len(body)}\r\nConnection: close\r\n\r\n"
        ).encode("ascii") + body)
        await writer.drain()
        writer.close()
        return

    if method == "POST" and path == "/control":
        try:
            ctrl = json.loads(body_bytes.decode("utf-8"))
            changed = False
            if "rotation" in ctrl:
                new_rot = int(ctrl["rotation"]) % 360
                if new_rot != engine.user_rotation:
                    engine.user_rotation = new_rot
                    changed = True
            if "mirror" in ctrl:
                new_m = bool(ctrl["mirror"])
                if new_m != engine.user_mirror:
                    engine.user_mirror = new_m
                    changed = True
            if isinstance(ctrl.get("filters"), dict):
                engine.filters.update(ctrl["filters"])
                changed = True
            if changed and engine.connected and engine.client_transport == "native":
                engine.restart_decoder()
        except Exception:
            pass
        writer.write(("HTTP/1.1 200 OK\r\n" + cors_headers() + "Content-Length: 2\r\nConnection: close\r\n\r\n{}").encode("ascii"))
        await writer.drain()
        writer.close()
        return

    if method == "GET":
        rel = "index.html" if path == "/" else path.lstrip("/")
        target = os.path.abspath(os.path.join(WEB_ROOT, rel))
        if target.startswith(WEB_ROOT) and os.path.isfile(target):
            ctype, _ = mimetypes.guess_type(target)
            ctype = ctype or "application/octet-stream"
            with open(target, "rb") as f:
                body = f.read()
            writer.write((
                "HTTP/1.1 200 OK\r\n"
                + f"Content-Type: {ctype}\r\n"
                + f"Content-Length: {len(body)}\r\nConnection: close\r\n\r\n"
            ).encode("ascii") + body)
            await writer.drain()
            writer.close()
            return

    writer.write(("HTTP/1.1 404 Not Found\r\n" + cors_headers() + "Content-Length: 0\r\nConnection: close\r\n\r\n").encode("ascii"))
    await writer.drain()
    writer.close()


async def main():
    engine.start()
    threading.Thread(target=udp_discovery_loop, daemon=True).start()

    http_srv = await asyncio.start_server(handle_http, HTTP_HOST, HTTP_PORT)
    tcp_srv = await asyncio.start_server(handle_native_tcp, "0.0.0.0", TCP_PORT)

    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, lambda: (engine.stop(), sys.exit(0)))

    print(
        f"usephone daemon ready | http://{HTTP_HOST}:{HTTP_PORT} | tcp://0.0.0.0:{TCP_PORT} | udp:{UDP_PORT} | cam={engine.dev} | code={engine.code}",
        flush=True,
    )
    await asyncio.gather(http_srv.serve_forever(), tcp_srv.serve_forever())


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        engine.stop()
