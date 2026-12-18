#!/usr/bin/env bash
set -euo pipefail

echo "=== Removing usephone virtual devices ==="

systemctl --user stop usephone-bridge.service 2>/dev/null || true
systemctl --user disable usephone-bridge.service 2>/dev/null || true
rm -f "${HOME}/.config/systemd/user/usephone-bridge.service"
systemctl --user daemon-reload 2>/dev/null || true

pactl unload-module module-remap-source 2>/dev/null || true
pactl unload-module module-null-sink 2>/dev/null || true

if lsmod | grep -q '^v4l2loopback'; then
  sudo modprobe -r v4l2loopback 2>/dev/null || true
fi

if [ -f /etc/modules-load.d/usephone.conf ] || [ -f /etc/modprobe.d/usephone.conf ]; then
  sudo rm -f /etc/modules-load.d/usephone.conf /etc/modprobe.d/usephone.conf
fi

echo "Removed virtual mic (Phone Mic), camera bridge service, and unloaded v4l2loopback."
