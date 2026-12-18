#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BRIDGE_PATH="${SCRIPT_DIR}/bridge.py"

echo "=== usephone Linux Setup ==="

# 1. Install minimal native media packages
MISSING_PKGS=()
for pkg in v4l2loopback-dkms v4l2loopback-utils ffmpeg pulseaudio-utils python3; do
  if ! dpkg -s "$pkg" >/dev/null 2>&1; then
    MISSING_PKGS+=("$pkg")
  fi
done

if [ "${#MISSING_PKGS[@]}" -gt 0 ]; then
  echo "Installing missing packages: ${MISSING_PKGS[*]}"
  sudo apt-get update
  sudo apt-get install -y "${MISSING_PKGS[@]}"
else
  echo "All required packages already installed."
fi

# 2. Persist and load v4l2loopback kernel module for virtual camera
if [ ! -f /etc/modules-load.d/usephone.conf ] || [ ! -f /etc/modprobe.d/usephone.conf ]; then
  echo "Configuring v4l2loopback to auto-load on boot..."
  echo "v4l2loopback" | sudo tee /etc/modules-load.d/usephone.conf >/dev/null
  echo 'options v4l2loopback exclusive_caps=1 card_label="PhoneCam"' | sudo tee /etc/modprobe.d/usephone.conf >/dev/null
fi

if ! lsmod | grep -q '^v4l2loopback'; then
  echo "Loading v4l2loopback kernel module..."
  sudo modprobe v4l2loopback exclusive_caps=1 card_label="PhoneCam"
else
  echo "v4l2loopback module already loaded."
fi

CAM_DEV="Not detected"
for vpath in /sys/class/video4linux/video*; do
  [ -e "$vpath/name" ] || continue
  vname=$(cat "$vpath/name")
  if [[ "$vname" == *"PhoneCam"* || "$vname" == *"usephone Camera"* || "$vname" == *"Dummy"* ]]; then
    CAM_DEV="/dev/$(basename "$vpath")"
    break
  fi
done
if [ "$CAM_DEV" = "Not detected" ]; then
  FIRST_VID=$(ls /dev/video* 2>/dev/null | head -n 1 || true)
  [ -n "$FIRST_VID" ] && CAM_DEV="$FIRST_VID"
fi

# 3. Ensure a single clean PipeWire/PulseAudio virtual microphone (Phone Mic)
SINK_COUNT=$(pactl list short sinks 2>/dev/null | grep -c 'phonemic_sink' || true)
MIC_COUNT=$(pactl list short sources 2>/dev/null | grep -c 'phonemic_mic' || true)
if [ "$SINK_COUNT" -ne 1 ] || [ "$MIC_COUNT" -ne 1 ]; then
  echo "Resetting virtual mic (Phone Mic)..."
  pactl unload-module module-remap-source 2>/dev/null || true
  pactl unload-module module-null-sink 2>/dev/null || true
  pactl load-module module-null-sink sink_name=phonemic_sink sink_properties=device.description=PhoneMic_Output >/dev/null
  pactl load-module module-remap-source master=phonemic_sink.monitor source_name=phonemic_mic source_properties=device.description="Phone Mic" >/dev/null
else
  echo "Virtual mic already active (Phone Mic)."
fi

# 4. Install and start background usephone daemon (systemd user service)
chmod +x "$BRIDGE_PATH"
USER_UNIT_DIR="${HOME}/.config/systemd/user"
mkdir -p "$USER_UNIT_DIR"

cat > "${USER_UNIT_DIR}/usephone-bridge.service" <<EOF
[Unit]
Description=usephone Native Virtual Camera & Mic Daemon
After=default.target pipewire-pulse.service

[Service]
ExecStart=/usr/bin/python3 ${BRIDGE_PATH}
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable usephone-bridge.service >/dev/null 2>&1 || true
systemctl --user restart usephone-bridge.service

echo ""
echo "=== Setup Complete ==="
echo "Virtual Mic Input  (Google Meet) : Phone Mic"
echo "Virtual Camera     (Google Meet) : PhoneCam (${CAM_DEV})"
echo "Dashboard                        : http://localhost:19837/#receive"
echo "Native TCP / UDP Discovery       : 19838 / 19839"
