#!/usr/bin/env python3
"""
Direct PeerJS + GStreamer receiver daemon for usephone on Linux.

Connects directly to PeerJS (0.peerjs.com) with a persistent 6-digit code,
terminates WebRTC natively in GStreamer (webrtcbin), and routes:
  - Audio -> PulseAudio/PipeWire null sink (phonemic_sink -> "Phone Mic")
  - Video -> v4l2loopback (/dev/video0 -> "PhoneCam")

No browser middleman, no Brave Shields localhost block, no setSinkId() drift.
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
import ssl
import struct
import subprocess
import sys
import threading

HOST = os.environ.get("USEPHONE_BRIDGE_HOST", "127.0.0.1")
PORT = int(os.environ.get("USEPHONE_BRIDGE_PORT", "19837"))
PEERJS_HOST = os.environ.get("USEPHONE_PEERJS_HOST", "0.peerjs.com")
PEERJS_PORT = int(os.environ.get("USEPHONE_PEERJS_PORT", "443"))
PEER_PREFIX = "usephone-"
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
WEB_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
STATE_DIR = os.path.join(os.path.expanduser("~"), ".config", "usephone")
CODE_FILE = os.path.join(STATE_DIR, "code")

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
        and Gst.ElementFactory.find("pulsesink")
        and Gst.ElementFactory.find("nicesrc")
        and Gst.ElementFactory.find("dtlsenc")
        and Gst.ElementFactory.find("srtpenc")
    ):
        HAS_GST_WEBRTC = True
except Exception:
    HAS_GST_WEBRTC = False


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


class GstPeerSession:
    """One GStreamer webrtcbin peer connection (media or data) for PeerJS."""

    def __init__(self, peerjs_client, remote_peer, conn_id, kind, dev, loop):
        self.peerjs = peerjs_client
        self.remote_peer = remote_peer
        self.conn_id = conn_id
        self.kind = kind  # "media" or "data"
        self.dev = dev
        self.loop = loop

        self.pipeline = Gst.Pipeline.new(f"usephone-{kind}-{conn_id[:8]}")
        self.webrtc = Gst.ElementFactory.make("webrtcbin", "recv")
        self.webrtc.set_property("bundle-policy", GstWebRTC.WebRTCBundlePolicy.MAX_BUNDLE)
        self.webrtc.set_property("latency", 0)
        self.webrtc.set_property("stun-server", "stun://stun.l.google.com:19302")
        self.pipeline.add(self.webrtc)

        self.videoflip = None
        self.videobalance = None
        self.volume = None
        self.data_channel = None
        self.pending_candidates = []
        self.remote_desc_set = False

        self.webrtc.connect("on-ice-candidate", self._on_ice_candidate)
        self.webrtc.connect("pad-added", self._on_pad_added)
        self.webrtc.connect("on-data-channel", self._on_data_channel)

        self.pipeline.set_state(Gst.State.PLAYING)

    def _on_data_channel(self, _webrtc, channel):
        self.data_channel = channel
        channel.connect("on-message-string", self._on_dc_message)
        channel.connect("on-message-data", self._on_dc_data)

    def _on_dc_data(self, _dc, gbytes):
        try:
            self._handle_dc_text(gbytes.get_data().decode("utf-8", errors="ignore"))
        except Exception:
            pass

    def _on_dc_message(self, _dc, text):
        self._handle_dc_text(text)

    def _handle_dc_text(self, text):
        try:
            msg = json.loads(text)
        except Exception:
            return
        if not isinstance(msg, dict):
            return
        mtype = msg.get("type")
        if mtype == "ping":
            self._send_dc({"type": "pong", "t": msg.get("t"), "jitterMs": 0})
        elif mtype == "mute":
            self.peerjs.set_muted(bool(msg.get("muted")))
        elif mtype == "filters" and isinstance(msg.get("filters"), dict):
            self.peerjs.update_filters(msg["filters"])
        elif mtype == "bye":
            asyncio.run_coroutine_threadsafe(self.peerjs.disconnect_remote(), self.loop)

    def _send_dc(self, obj):
        if self.data_channel:
            try:
                self.data_channel.emit("send-string", json.dumps(obj))
            except Exception:
                pass

    def send_bye(self):
        self._send_dc({"type": "bye"})

    def _on_pad_added(self, _element, pad):
        if pad.get_direction() != Gst.PadDirection.SRC:
            return
        caps = pad.get_current_caps() or pad.query_caps()
        if not caps:
            return
        cap_str = caps.to_string()
        media = ""
        if caps.get_size() > 0:
            st = caps.get_structure(0)
            media = st.get_string("media") or ""

        if media == "audio" or "audio" in cap_str:
            bin_desc = (
                "decodebin ! queue leaky=downstream max-size-buffers=8 "
                "! audioconvert ! audioresample "
                "! volume name=avol volume=1.0 "
                "! pulsesink device=phonemic_sink sync=false"
            )
            try:
                abin = Gst.parse_bin_from_description(bin_desc, True)
                self.volume = abin.get_by_name("avol")
                if self.peerjs.muted and self.volume:
                    self.volume.set_property("volume", 0.0)
                self.pipeline.add(abin)
                abin.sync_state_with_parent()
                pad.link(abin.get_static_pad("sink"))
            except Exception as e:
                print(f"Audio pad link error: {e}", flush=True)
            return

        if (media == "video" or "video" in cap_str) and self.dev:
            bin_desc = (
                "decodebin ! queue leaky=downstream max-size-buffers=2 "
                "! videoconvert "
                "! videoflip name=vflip method=8 "
                "! videobalance name=vbal "
                "! videoscale add-borders=true "
                "! videoconvert "
                "! video/x-raw,width=1280,height=720,format=YUY2 "
                "! identity drop-allocation=true "
                f"! v4l2sink device={self.dev} sync=false"
            )
            try:
                vbin = Gst.parse_bin_from_description(bin_desc, True)
                self.videoflip = vbin.get_by_name("vflip")
                self.videobalance = vbin.get_by_name("vbal")
                self.apply_transform(self.peerjs.rotation, self.peerjs.mirror)
                self.apply_filters(self.peerjs.filters)
                self.pipeline.add(vbin)
                vbin.sync_state_with_parent()
                pad.link(vbin.get_static_pad("sink"))
                self.peerjs.connected = True
            except Exception as e:
                print(f"Video pad link error: {e}", flush=True)

    def _on_ice_candidate(self, _element, mlineindex, candidate):
        payload = {
            "candidate": {
                "candidate": candidate,
                "sdpMLineIndex": int(mlineindex),
                "sdpMid": str(mlineindex),
            },
            "type": self.kind,
            "connectionId": self.conn_id,
        }
        asyncio.run_coroutine_threadsafe(
            self.peerjs.send_signal("CANDIDATE", self.remote_peer, payload),
            self.loop,
        )

    def handle_offer(self, sdp_text):
        res, sdp_msg = GstSdp.SDPMessage.new_from_text(sdp_text)
        if res != GstSdp.SDPResult.OK:
            return
        offer = GstWebRTC.WebRTCSessionDescription.new(GstWebRTC.WebRTCSDPType.OFFER, sdp_msg)
        promise = Gst.Promise.new_with_change_func(self._on_offer_set, None, None)
        self.webrtc.emit("set-remote-description", offer, promise)

    def _on_offer_set(self, promise, _u1, _u2):
        promise.wait()
        self.remote_desc_set = True
        for cand_obj in self.pending_candidates:
            self._add_candidate_now(cand_obj)
        self.pending_candidates.clear()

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
        payload = {
            "sdp": {"type": "answer", "sdp": sdp_text},
            "type": self.kind,
            "connectionId": self.conn_id,
            "browser": "GStreamer",
        }
        asyncio.run_coroutine_threadsafe(
            self.peerjs.send_signal("ANSWER", self.remote_peer, payload),
            self.loop,
        )

    def handle_candidate(self, cand_obj):
        if not cand_obj:
            return
        if not self.remote_desc_set:
            self.pending_candidates.append(cand_obj)
        else:
            self._add_candidate_now(cand_obj)

    def _add_candidate_now(self, cand_obj):
        cand = cand_obj.get("candidate", "")
        mline = cand_obj.get("sdpMLineIndex", 0)
        if cand:
            try:
                self.webrtc.emit("add-ice-candidate", int(mline), cand)
            except Exception:
                pass

    def apply_muted(self, muted):
        if self.volume:
            try:
                self.volume.set_property("volume", 0.0 if muted else 1.0)
            except Exception:
                pass

    def apply_transform(self, rotation, mirror):
        if not self.videoflip:
            return
        method_map = {0: 8, 90: 1, 180: 2, 270: 3}
        m = method_map.get(int(rotation or 0) % 360, 8)
        if mirror and (int(rotation or 0) % 360) == 0:
            m = 4
        try:
            self.videoflip.set_property("method", m)
        except Exception:
            pass

    def apply_filters(self, f):
        if not self.videobalance or not isinstance(f, dict):
            return
        try:
            b = (float(f.get("brightness", 100)) - 100.0) / 100.0
            c = float(f.get("contrast", 100)) / 100.0
            s = float(f.get("saturation", 100)) / 100.0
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


class PeerJsClient:
    """Maintains persistent WebSocket connection to 0.peerjs.com and dispatches calls to GstPeerSession."""

    def __init__(self, loop):
        self.loop = loop
        self.code = load_or_create_code()
        self.reader = None
        self.writer = None
        self.write_lock = asyncio.Lock()
        self.sessions = {}  # connectionId -> GstPeerSession
        self.connected = False
        self.muted = False
        self.rotation = 0
        self.mirror = False
        self.filters = {"brightness": 100, "contrast": 100, "saturation": 100}
        self._stop_flag = False
        self._glib_loop = None

        if HAS_GST_WEBRTC:
            self._glib_loop = GLib.MainLoop()
            threading.Thread(target=self._glib_loop.run, daemon=True).start()

    async def run_forever(self):
        while not self._stop_flag:
            try:
                await self._connect_and_loop()
            except Exception as e:
                print(f"PeerJS reconnect in 3s: {e}", flush=True)
            await self.disconnect_remote()
            if not self._stop_flag:
                await asyncio.sleep(3)

    async def _connect_and_loop(self):
        if not HAS_GST_WEBRTC:
            await asyncio.sleep(60)
            return

        token = f"tok{random.randint(100000, 999999)}"
        peer_id = f"{PEER_PREFIX}{self.code}"
        ssl_ctx = ssl.create_default_context()
        self.reader, self.writer = await asyncio.open_connection(
            PEERJS_HOST, PEERJS_PORT, ssl=ssl_ctx, server_hostname=PEERJS_HOST
        )

        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            f"GET /peerjs?key=peerjs&id={peer_id}&token={token} HTTP/1.1\r\n"
            f"Host: {PEERJS_HOST}\r\n"
            f"Upgrade: websocket\r\n"
            f"Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            f"Sec-WebSocket-Version: 13\r\n\r\n"
        )
        self.writer.write(req.encode("ascii"))
        await self.writer.drain()

        resp = await asyncio.wait_for(self.reader.readuntil(b"\r\n\r\n"), timeout=10)
        if b"101 " not in resp.split(b"\r\n")[0]:
            raise RuntimeError("PeerJS WebSocket upgrade failed")

        print(f"PeerJS registered as {peer_id}", flush=True)
        hb_task = asyncio.create_task(self._heartbeat())
        try:
            while True:
                opcode, payload = await read_ws_frame(self.reader, client_side=True)
                if opcode == 0x8:
                    break
                if opcode == 0x9:
                    async with self.write_lock:
                        self.writer.write(build_ws_frame(0xA, payload, mask=True))
                        await self.writer.drain()
                    continue
                if opcode == 0x1 and payload:
                    await self._handle_peerjs_msg(json.loads(payload.decode("utf-8")))
        finally:
            hb_task.cancel()
            try:
                self.writer.close()
            except Exception:
                pass
            self.writer = None
            self.reader = None

    async def _heartbeat(self):
        while True:
            await asyncio.sleep(20)
            await self.send_raw({"type": "HEARTBEAT"})

    async def send_raw(self, obj):
        if not self.writer:
            return
        data = json.dumps(obj).encode("utf-8")
        async with self.write_lock:
            if not self.writer:
                return
            try:
                self.writer.write(build_ws_frame(0x1, data, mask=True))
                await self.writer.drain()
            except Exception:
                pass

    async def send_signal(self, sig_type, dst, payload):
        await self.send_raw({"type": sig_type, "dst": dst, "payload": payload})

    async def _handle_peerjs_msg(self, msg):
        mtype = msg.get("type")
        if mtype == "ID-TAKEN":
            self.code = rotate_code()
            raise RuntimeError("ID taken, rotating code")
        if mtype not in ("OFFER", "CANDIDATE"):
            return

        src = msg.get("src")
        payload = msg.get("payload") or {}
        conn_id = payload.get("connectionId")
        kind = payload.get("type", "media")
        if not src or not conn_id:
            return

        if mtype == "OFFER":
            sdp_obj = payload.get("sdp") or {}
            sdp_text = sdp_obj.get("sdp")
            if not sdp_text:
                return
            if conn_id in self.sessions:
                self.sessions[conn_id].stop()
            dev, _ = find_virtual_camera()
            sess = GstPeerSession(self, src, conn_id, kind, dev, self.loop)
            self.sessions[conn_id] = sess
            sess.handle_offer(sdp_text)
            if kind == "media":
                self.connected = True
        elif mtype == "CANDIDATE":
            sess = self.sessions.get(conn_id)
            if sess:
                sess.handle_candidate(payload.get("candidate"))

    def set_muted(self, muted):
        self.muted = bool(muted)
        for s in self.sessions.values():
            s.apply_muted(self.muted)

    def update_transform(self, rotation, mirror):
        self.rotation = int(rotation or 0) % 360
        self.mirror = bool(mirror)
        for s in self.sessions.values():
            s.apply_transform(self.rotation, self.mirror)

    def update_filters(self, f):
        if isinstance(f, dict):
            self.filters.update(f)
            for s in self.sessions.values():
                s.apply_filters(self.filters)

    async def disconnect_remote(self):
        for s in list(self.sessions.values()):
            s.send_bye()
            s.stop()
        self.sessions.clear()
        self.connected = False

    async def new_code(self):
        await self.disconnect_remote()
        self.code = rotate_code()
        if self.writer:
            try:
                self.writer.close()
            except Exception:
                pass
        return self.code


def cors_headers():
    return (
        "Access-Control-Allow-Origin: *\r\n"
        "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
        "Access-Control-Allow-Headers: *\r\n"
        "Access-Control-Allow-Private-Network: true\r\n"
    )


async def read_ws_frame(reader, client_side=False):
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


def build_ws_frame(opcode, payload=b"", mask=False):
    length = len(payload)
    first = 0x80 | (opcode & 0x0F)
    mask_bit = 0x80 if mask else 0x00
    if length < 126:
        hdr = bytes([first, mask_bit | length])
    elif length < 65536:
        hdr = struct.pack("!BBH", first, mask_bit | 126, length)
    else:
        hdr = struct.pack("!BBQ", first, mask_bit | 127, length)

    if mask:
        key = os.urandom(4)
        rep = (key * ((length // 4) + 1))[:length]
        masked = (int.from_bytes(payload, "little") ^ int.from_bytes(rep, "little")).to_bytes(length, "little") if length else b""
        return hdr + key + masked
    return hdr + payload


peer_client = None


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

    content_len = int(headers.get("content-length", "0") or "0")
    body_bytes = b""
    if content_len > 0:
        try:
            body_bytes = await asyncio.wait_for(reader.readexactly(content_len), timeout=5)
        except Exception:
            body_bytes = b""

    if method == "OPTIONS":
        resp = ("HTTP/1.1 204 No Content\r\n" + cors_headers() + "Content-Length: 0\r\n\r\n").encode("ascii")
        writer.write(resp)
        await writer.drain()
        writer.close()
        return

    if method == "GET" and path == "/status":
        dev, label = find_virtual_camera()
        body = json.dumps({
            "ok": bool(dev),
            "device": dev,
            "label": label,
            "native": HAS_GST_WEBRTC,
            "code": peer_client.code if peer_client else "",
            "streaming": peer_client.connected if peer_client else False,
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

    if method == "POST" and path == "/new-code" and peer_client:
        code = await peer_client.new_code()
        body = json.dumps({"code": code}).encode("utf-8")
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

    if method == "POST" and path == "/disconnect" and peer_client:
        code = await peer_client.new_code()
        body = json.dumps({"code": code}).encode("utf-8")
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

    if method == "POST" and path == "/control" and peer_client:
        try:
            ctrl = json.loads(body_bytes.decode("utf-8"))
            if "rotation" in ctrl or "mirror" in ctrl:
                peer_client.update_transform(ctrl.get("rotation", 0), ctrl.get("mirror", False))
            if isinstance(ctrl.get("filters"), dict):
                peer_client.update_filters(ctrl["filters"])
        except Exception:
            pass
        resp = ("HTTP/1.1 200 OK\r\n" + cors_headers() + "Content-Length: 2\r\nConnection: close\r\n\r\n{}").encode("ascii")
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

    resp = ("HTTP/1.1 404 Not Found\r\n" + cors_headers() + "Content-Length: 0\r\nConnection: close\r\n\r\n").encode("ascii")
    writer.write(resp)
    await writer.drain()
    writer.close()


async def main():
    global peer_client
    loop = asyncio.get_running_loop()
    peer_client = PeerJsClient(loop)
    server = await asyncio.start_server(handle_client, HOST, PORT)
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, lambda: sys.exit(0))
    print(f"usephone native bridge [gst_webrtc={HAS_GST_WEBRTC}] on http://{HOST}:{PORT}", flush=True)
    await asyncio.gather(server.serve_forever(), peer_client.run_forever())


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
