#!/data/data/com.termux/files/usr/bin/bash
# Starts the RF-link bridge on the H12 (also used by Termux:Boot at power-on).
# Settings: bridge/android/radio.conf  (DEVICE=/dev/ttyHS1  BAUD=57600  PORT=8765  KEY=)
HERE="$HOME/DualLink-GCS/bridge"
DEVICE=auto; BAUD=57600; PORT=8765; KEY=""
[ -f "$HERE/android/radio.conf" ] && . "$HERE/android/radio.conf"
termux-wake-lock 2>/dev/null || true
EXTRA=""
[ -n "$KEY" ] && EXTRA="--key $KEY"
cd "$HOME"
while true; do
  python "$HERE/duallink_bridge.py" --name h12-radio --link "radio=serial:$DEVICE:$BAUD" --port "$PORT" $EXTRA \
    >> "$HOME/duallink_bridge.log" 2>&1
  sleep 3            # restart if it exits (port busy, USB re-enumeration, ...)
done
