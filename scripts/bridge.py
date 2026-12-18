#!/usr/bin/env python3
"""
Local WebRTC-to-v4l2loopback bridge for usephone.

Primary mode ("webrtc"):
  Uses GStreamer (webrtcbin -> decodebin -> videoflip -> videobalance ->
  videoscale -> videoconvert -> v4l2sink) to receive a direct loopback WebRTC
  stream from #receive and write raw YUY2 frames to /dev/video* with
  zero Canvas/JPEG overhead and zero browser background-tab throttling.

Fallback mode ("mjpeg"):
  If gir1.2-gst-plugins-bad-1.0 (GstWebRTC) is not installed yet, falls back
  to the /video WebSocket -> ffmpeg pipe.
"""

import asyncio
import base64
import glob
import hashlib
import json
import mimetypes
import os
import signal
import struct
import subprocess
import sys
import threading

HOST = os.environ.get("USEPHONE_BRIDGE_HOST", "127.0.0.1")
PORT = int(os.environ.get("USEPHONE_BRIDGE_PORT", "19837"))
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
WEB_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

HAS_GST_WEBRTC = False
try:
    import gi
    gi.require_version("Gst", "1.0")
    gi.require_version("GstWebRTC", "1.0")
    gi.require_version("GstSdp", "1.0")
    from gi.repository import Gst, GstWebRTC, GstSdp, GLib
    Gst.init(None)
    if (
        Gst.ElementFactory.find("webrtcbin")
        and Gst.ElementFactory.find("v4l2sink")
        and Gst.ElementFactory.find("nicesrc")
        and Gst.ElementFactory.find("dtlsenc")
        and Gst.ElementFactory.find("srtpenc")
    ):
        HAS_GST_WEBRTC = True
except Exception:
    HAS_GST_WEBRTC = False

active_ffmpeg = None
active_gst = None


def find_virtual_camera():
    """Find the v4l2loopback device path and label."""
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


def stop_ffmpeg():
    global active_ffmpeg
    proc = active_ffmpeg
    active_ffmpeg = None
    if proc is None:
        return
    try:
        if proc.stdin:
            proc.stdin.close()
    except OSError:
        pass
    try:
        proc.terminate()
        proc.wait(timeout=2)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def start_ffmpeg(dev):
    stop_ffmpeg()
    cmd = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel", "error",
        "-fflags", "nobuffer",
        "-flags", "low_delay",
        "-use_wallclock_as_timestamps", "1",
        "-f", "image2pipe",
        "-vcodec", "mjpeg",
        "-i", "pipe:0",
        "-fps_mode", "passthrough",
        "-pix_fmt", "yuv420p",
        "-f", "v4l2",
        dev,
    ]
    return subprocess.Popen(
        cmd,
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )


class GstWebRtcSession:
    """Manages one GStreamer webrtcbin -> v4l2sink pipeline."""

    def __init__(self, dev, loop, send_ws_json):
        self.dev = dev
        self.loop = loop
        self.send_ws_json = send_ws_json
        self.pipeline = None
        self.webrtc = None
        self.videoflip = None
        self.videobalance = None
        self.glib_loop = None
        self.thread = None
        self.rotation = 0
        self.mirror = False
        self.filters = {"brightness": 100, "contrast": 100, "saturation": 100}

    def start(self):
        pipe_desc = (
            f"webrtcbin name=recv bundle-policy=max-bundle latency=0 "
            f"recv. ! decodebin ! queue leaky=downstream max-size-buffers=2 "
            f"! videoconvert "
            f"! videoflip name=vflip method=none "
            f"! videobalance name=vbal "
            f"! videoscale add-borders=true "
            f"! videoconvert "
            f"! video/x-raw,width=1280,height=720,format=YUY2 "
            f"! identity drop-allocation=true "
            f"! v4l2sink device={self.dev} sync=false"
        )
        # Note: we link recv's dynamic pad in on_pad_added instead of static link
        self.pipeline = Gst.Pipeline.new("usephone-webrtc")
        self.webrtc = Gst.ElementFactory.make("webrtcbin", "recv")
        self.webrtc.set_property("bundle-policy", GstWebRTC.WebRTCBundlePolicy.MAX_BUNDLE)
        self.webrtc.set_property("latency", 0)
        self.pipeline.add(self.webrtc)

        self.webrtc.connect("on-ice-candidate", self._on_ice_candidate)
        self.webrtc.connect("pad-added", self._on_pad_added)

        self.glib_loop = GLib.MainLoop()
        self.thread = threading.Thread(target=self.glib_loop.run, daemon=True)
        self.thread.start()
        self.pipeline.set_state(Gst.State.PLAYING)

    def _on_pad_added(self, _element, pad):
        if pad.get_direction() != Gst.PadDirection.SRC:
            return
        caps = pad.get_current_caps()
        if caps and not caps.to_string().startswith("video/"):
            return

        bin_desc = (
            "decodebin ! queue leaky=downstream max-size-buffers=2 "
            "! videoconvert "
            "! videoflip name=vflip method=none "
            "! videobalance name=vbal "
            "! videoscale add-borders=true "
            "! videoconvert "
            "! video/x-raw,width=1280,height=720,format=YUY2 "
            "! identity drop-allocation=true "
            f"! v4l2sink device={self.dev} sync=false"
        )
        sink_bin = Gst.parse_bin_from_description(bin_desc, True)
        self.videoflip = sink_bin.get_by_name("vflip")
        self.videobalance = sink_bin.get_by_name("vbal")
        self._apply_transform()
        self._apply_balance()

        self.pipeline.add(sink_bin)
        sink_bin.sync_state_with_parent()
        sink_pad = sink_bin.get_static_pad("sink")
        pad.link(sink_pad)

    def _on_ice_candidate(self, _element, mlineindex, candidate):
        msg = {
            "type": "candidate",
            "candidate": {"candidate": candidate, "sdpMLineIndex": mlineindex},
        }
        asyncio.run_coroutine_threadsafe(self.send_ws_json(msg), self.loop)

    def handle_offer(self, sdp_text):
        res, sdp_msg = GstSdp.SDPMessage.new_from_text(sdp_text)
        if res != GstSdp.SDPResult.OK:
            return
        offer = GstWebRTC.WebRTCSessionDescription.new(GstWebRTC.WebRTCSDPType.OFFER, sdp_msg)
        promise = Gst.Promise.new_with_change_func(self._on_offer_set, None, None)
        self.webrtc.emit("set-remote-description", offer, promise)

    def _on_offer_set(self, promise, _u1, _u2):
        promise.wait()
        ans_promise = Gst.Promise.new_with_change_func(self._on_answer_created, None, None)
        self.webrtc.emit("create-answer", None, ans_promise)

    def _on_answer_created(self, promise, _u1, _u2):
        promise.wait()
        reply = promise.get_reply()
        if not reply:
            return
        answer = reply.get_value("answer")
        if answer is None:
            return
        set_promise = Gst.Promise.new()
        self.webrtc.emit("set-local-description", answer, set_promise)
        sdp_text = answer.sdp.as_text()
        asyncio.run_coroutine_threadsafe(
            self.send_ws_json({"type": "answer", "sdp": sdp_text}),
            self.loop,
        )

    def handle_candidate(self, cand_obj):
        if not cand_obj:
            return
        cand = cand_obj.get("candidate", "")
        mline = cand_obj.get("sdpMLineIndex", 0)
        if cand:
            self.webrtc.emit("add-ice-candidate", int(mline), cand)

    def update_transform(self, rotation, mirror):
        self.rotation = int(rotation or 0) % 360
        self.mirror = bool(mirror)
        self._apply_transform()

    def _apply_transform(self):
        if not self.videoflip:
            return
        # GstVideoFlipMethod: 0=none, 1=90r, 2=180, 3=90l, 4=horiz, 8=automatic
        method_map = {0: 8, 90: 1, 180: 2, 270: 3}
        m = method_map.get(self.rotation, 8)
        if self.mirror and self.rotation == 0:
            m = 4
        try:
            self.videoflip.set_property("method", m)
        except Exception:
            pass

    def update_filters(self, f):
        if not isinstance(f, dict):
            return
        self.filters.update(f)
        self._apply_balance()

    def _apply_balance(self):
        if not self.videobalance:
            return
        try:
            b = (float(self.filters.get("brightness", 100)) - 100.0) / 100.0
            c = float(self.filters.get("contrast", 100)) / 100.0
            s = float(self.filters.get("saturation", 100)) / 100.0
            self.videobalance.set_property("brightness", max(-1.0, min(1.0, b)))
            self.videobalance.set_property("contrast", max(0.0, min(2.0, c)))
            self.videobalance.set_property("saturation", max(0.0, min(2.0, s)))
        except Exception:
            pass

    def stop(self):
        if self.pipeline:
            try:
                self.pipeline.set_state(Gst.State.NULL)
            except Exception:
                pass
            self.pipeline = None
        if self.glib_loop:
            try:
                self.glib_loop.quit()
            except Exception:
                pass
            self.glib_loop = None


def cors_headers():
    return (
        "Access-Control-Allow-Origin: *\r\n"
        "Access-Control-Allow-Methods: GET, OPTIONS\r\n"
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


async def handle_webrtc_ws(reader, writer, dev, label):
    global active_gst
    if active_gst:
        active_gst.stop()
        active_gst = None

    loop = asyncio.get_running_loop()
    write_lock = asyncio.Lock()

    async def send_json(obj):
        data = json.dumps(obj).encode("utf-8")
        async with write_lock:
            try:
                writer.write(build_ws_frame(0x1, data))
                await writer.drain()
            except Exception:
                pass

    session = GstWebRtcSession(dev, loop, send_json)
    session.start()
    active_gst = session

    await send_json({"type": "ready", "device": dev, "label": label, "mode": "webrtc"})

    try:
        while True:
            opcode, payload = await read_ws_frame(reader)
            if opcode == 0x8:
                break
            if opcode == 0x9:
                async with write_lock:
                    writer.write(build_ws_frame(0xA, payload))
                    await writer.drain()
                continue
            if opcode == 0x1 and payload:
                try:
                    msg = json.loads(payload.decode("utf-8"))
                except Exception:
                    continue
                mtype = msg.get("type")
                if mtype == "offer" and msg.get("sdp"):
                    session.handle_offer(msg["sdp"])
                elif mtype == "candidate":
                    session.handle_candidate(msg.get("candidate"))
                elif mtype == "transform":
                    session.update_transform(msg.get("rotation", 0), msg.get("mirror", False))
                elif mtype == "filters":
                    session.update_filters(msg.get("filters"))
    except (asyncio.IncompleteReadError, ConnectionResetError, OSError):
        pass
    finally:
        session.stop()
        if active_gst is session:
            active_gst = None
        try:
            writer.close()
            await writer.wait_closed()
        except Exception:
            pass


async def handle_mjpeg_ws(reader, writer, dev, label):
    global active_ffmpeg
    active_ffmpeg = start_ffmpeg(dev)
    writer.write(build_ws_frame(0x1, json.dumps({"type": "ready", "device": dev, "label": label, "mode": "mjpeg"}).encode("utf-8")))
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
                if active_ffmpeg is None or active_ffmpeg.poll() is not None:
                    active_ffmpeg = start_ffmpeg(dev)
                try:
                    active_ffmpeg.stdin.write(payload)
                    active_ffmpeg.stdin.flush()
                except (BrokenPipeError, OSError):
                    stop_ffmpeg()
    except (asyncio.IncompleteReadError, ConnectionResetError, OSError):
        pass
    finally:
        stop_ffmpeg()
        try:
            writer.close()
            await writer.wait_closed()
        except Exception:
            pass


async def handle_websocket(reader, writer, headers, path):
    key = headers.get("sec-websocket-key", "")
    if not key:
        writer.close()
        return

    accept = base64.b64encode(
        hashlib.sha1((key + WS_GUID).encode("ascii")).digest()
    ).decode("ascii")

    resp = (
        "HTTP/1.1 101 Switching Protocols\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        f"Sec-WebSocket-Accept: {accept}\r\n"
        "\r\n"
    )
    writer.write(resp.encode("ascii"))
    await writer.drain()

    dev, label = find_virtual_camera()
    if not dev:
        writer.write(build_ws_frame(0x8, struct.pack("!H", 1011) + b"No virtual camera device"))
        await writer.drain()
        writer.close()
        return

    if path == "/webrtc" and HAS_GST_WEBRTC:
        await handle_webrtc_ws(reader, writer, dev, label)
    else:
        await handle_mjpeg_ws(reader, writer, dev, label)


async def handle_client(reader, writer):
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

    if headers.get("upgrade", "").lower() == "websocket" and path in ("/video", "/webrtc"):
        await handle_websocket(reader, writer, headers, path)
        return

    if method == "OPTIONS":
        resp = (
            "HTTP/1.1 204 No Content\r\n"
            + cors_headers()
            + "Content-Length: 0\r\n\r\n"
        )
        writer.write(resp.encode("ascii"))
        await writer.drain()
        writer.close()
        return

    if method == "GET" and path == "/status":
        dev, label = find_virtual_camera()
        streaming = (active_gst is not None) or (active_ffmpeg is not None and active_ffmpeg.poll() is None)
        body = json.dumps({
            "ok": bool(dev),
            "device": dev,
            "label": label,
            "mode": "webrtc" if HAS_GST_WEBRTC else "mjpeg",
            "streaming": streaming,
        }).encode("utf-8")
        resp = (
            "HTTP/1.1 200 OK\r\n"
            + cors_headers()
            + "Content-Type: application/json\r\n"
            + f"Content-Length: {len(body)}\r\n"
            + "Connection: close\r\n\r\n"
        ).encode("ascii") + body
        writer.write(resp)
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
            resp = (
                "HTTP/1.1 200 OK\r\n"
                + f"Content-Type: {ctype}\r\n"
                + f"Content-Length: {len(body)}\r\n"
                + "Connection: close\r\n\r\n"
            ).encode("ascii") + body
            writer.write(resp)
            await writer.drain()
            writer.close()
            return

    resp = (
        "HTTP/1.1 404 Not Found\r\n"
        + cors_headers()
        + "Content-Length: 0\r\nConnection: close\r\n\r\n"
    )
    writer.write(resp.encode("ascii"))
    await writer.drain()
    writer.close()


def cleanup_all():
    global active_gst
    if active_gst:
        active_gst.stop()
        active_gst = None
    stop_ffmpeg()


async def main():
    server = await asyncio.start_server(handle_client, HOST, PORT)
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, lambda: (cleanup_all(), sys.exit(0)))
    mode = "webrtc (GStreamer)" if HAS_GST_WEBRTC else "mjpeg (ffmpeg fallback)"
    print(f"usephone bridge [{mode}] listening on http://{HOST}:{PORT}", flush=True)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        cleanup_all()
