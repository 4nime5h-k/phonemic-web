#!/usr/bin/env python3
"""
Local WebSocket-to-v4l2loopback bridge for usephone.
Receives JPEG frames from #receive in the browser and pipes them into
ffmpeg -> /dev/video* (v4l2loopback) so Google Meet / Zoom / Chrome see
a real camera with zero OBS required.
"""

import asyncio
import base64
import glob
import hashlib
import json
import os
import signal
import struct
import subprocess
import sys

HOST = os.environ.get("USEPHONE_BRIDGE_HOST", "127.0.0.1")
PORT = int(os.environ.get("USEPHONE_BRIDGE_PORT", "19837"))
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

active_ffmpeg = None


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
        # C-speed big-int XOR unmasking (avoids per-byte Python loop lag)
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


async def handle_websocket(reader, writer, headers):
    global active_ffmpeg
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

    active_ffmpeg = start_ffmpeg(dev)
    writer.write(build_ws_frame(0x1, json.dumps({"type": "ready", "device": dev, "label": label}).encode("utf-8")))
    await writer.drain()

    try:
        while True:
            opcode, payload = await read_ws_frame(reader)
            if opcode == 0x8:  # close
                break
            if opcode == 0x9:  # ping
                writer.write(build_ws_frame(0xA, payload))
                await writer.drain()
                continue
            if opcode == 0x2 and payload:  # binary JPEG frame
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

    if headers.get("upgrade", "").lower() == "websocket" and path == "/video":
        await handle_websocket(reader, writer, headers)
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
        body = json.dumps({
            "ok": bool(dev),
            "device": dev,
            "label": label,
            "streaming": active_ffmpeg is not None and active_ffmpeg.poll() is None,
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

    resp = (
        "HTTP/1.1 404 Not Found\r\n"
        + cors_headers()
        + "Content-Length: 0\r\nConnection: close\r\n\r\n"
    )
    writer.write(resp.encode("ascii"))
    await writer.drain()
    writer.close()


async def main():
    server = await asyncio.start_server(handle_client, HOST, PORT)
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, lambda: (stop_ffmpeg(), sys.exit(0)))
    print(f"usephone bridge listening on http://{HOST}:{PORT}", flush=True)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        stop_ffmpeg()
