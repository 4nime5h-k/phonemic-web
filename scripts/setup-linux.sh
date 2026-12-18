#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BRIDGE_PATH="${SCRIPT_DIR}/bridge.py"

echo "=== usephone Linux Setup ==="

# 1. Check and install required packages
MISSING_PKGS=()
for pkg in v4l2loopback-dkms v4l2loopback-utils ffmpeg pulseaudio-utils python3 python3-gi gstreamer1.0-plugins-bad gstreamer1.0-plugins-good gstreamer1.0-libav gstreamer1.0-nice gir1.2-gst-plugins-bad-1.0; do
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

# 3. Create PipeWire/PulseAudio virtual microphone (idempotent)
if pactl list short sinks 2>/dev/null | grep -q 'phonemic_sink'; then
  echo "Virtual mic already active (Phone Mic)."
else
  echo "Creating virtual mic (Phone Mic)..."
  pactl load-module module-null-sink sink_name=phonemic_sink sink_properties=device.description=PhoneMic_Output >/dev/null
  pactl load-module module-remap-source master=phonemic_sink.monitor source_name=phonemic_mic source_properties=device.description="Phone Mic" >/dev/null
fi

# 4. Install and start background camera bridge (systemd user service)
chmod +x "$BRIDGE_PATH"
USER_UNIT_DIR="${HOME}/.config/systemd/user"
mkdir -p "$USER_UNIT_DIR"

cat > "${USER_UNIT_DIR}/usephone-bridge.service" <<EOF
[Unit]
Description=usephone Virtual Camera Bridge
After=default.target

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
echo "Virtual Mic Output (select in #setup) : PhoneMic_Output"
echo "Virtual Mic Input  (select in apps)   : Phone Mic"
echo "Virtual Camera     (v4l2loopback)     : ${CAM_DEV}"
echo "Camera Bridge      (systemd --user)   : active on 127.0.0.1:19837"
echo ""
echo "Open the Receiver page in your browser, pair your phone, and pick PhoneCam in Google Meet."
