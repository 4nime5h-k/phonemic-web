#!/usr/bin/env bash
set -euo pipefail

echo "=== usephone Linux Setup ==="

# 1. Check and install required packages
MISSING_PKGS=()
for pkg in v4l2loopback-dkms v4l2loopback-utils ffmpeg pulseaudio-utils; do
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

# 2. Load v4l2loopback kernel module for virtual camera
if ! lsmod | grep -q '^v4l2loopback'; then
  echo "Loading v4l2loopback kernel module..."
  sudo modprobe v4l2loopback exclusive_caps=1 card_label="usephone Camera"
else
  echo "v4l2loopback module already loaded."
fi

CAM_DEV="Not detected"
for vpath in /sys/class/video4linux/video*; do
  [ -e "$vpath/name" ] || continue
  vname=$(cat "$vpath/name")
  if [[ "$vname" == *"usephone Camera"* || "$vname" == *"Dummy"* ]]; then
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

echo ""
echo "=== Setup Complete ==="
echo "Virtual Mic Output (select in #setup) : PhoneMic_Output"
echo "Virtual Mic Input  (select in apps)   : Phone Mic"
echo "Virtual Camera     (v4l2loopback)     : ${CAM_DEV}"
echo ""
echo "Next: run 'npx serve .' and open http://localhost:3000"
