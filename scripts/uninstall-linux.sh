#!/usr/bin/env bash
set -euo pipefail

echo "=== Removing usephone virtual devices ==="

pactl unload-module module-remap-source 2>/dev/null || true
pactl unload-module module-null-sink 2>/dev/null || true

if lsmod | grep -q '^v4l2loopback'; then
  sudo modprobe -r v4l2loopback 2>/dev/null || true
fi

echo "Removed virtual mic (Phone Mic) and unloaded v4l2loopback."
