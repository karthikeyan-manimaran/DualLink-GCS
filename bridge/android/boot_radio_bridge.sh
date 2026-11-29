#!/data/data/com.termux/files/usr/bin/bash
# Starts the RF-link bridge on the H12. Used by Termux:Boot at power-on and by
# the DualLink GCS app (Termux RUN_COMMAND); safe to call repeatedly: only one
# copy runs.
# Settings: bridge/android/radio.conf  (H12: DEVICE=/dev/ttyHS0  BAUD=4000000  PORT=8765  KEY=)
HERE="$HOME/DualLink-GCS/bridge"
DEVICE=/dev/ttyHS0; BAUD=4000000; PORT=8765; KEY=""
[ -f "$HERE/android/radio.conf" ] && . "$HERE/android/radio.conf"

LOCK="$HOME/.duallink_bridge.lock"
if [ -f "$LOCK" ] && kill -0 "$(cat "$LOCK" 2>/dev/null)" 2>/dev/null; then
  echo "radio bridge already running (pid $(cat "$LOCK"))"
  exit 0
fi
echo $$ > "$LOCK"
trap 'rm -f "$LOCK"' EXIT

termux-wake-lock 2>/dev/null || true
EXTRA=""
[ -n "$KEY" ] && EXTRA="--key $KEY"
cd "$HOME"
# keep the log small
[ -f "$HOME/duallink_bridge.log" ] && [ "$(wc -c < "$HOME/duallink_bridge.log")" -gt 2000000 ] && \
  mv -f "$HOME/duallink_bridge.log" "$HOME/duallink_bridge.log.1"
while true; do
  python "$HERE/duallink_bridge.py" --name h12-radio --link "radio=serial:$DEVICE:$BAUD" --port "$PORT" $EXTRA \
    >> "$HOME/duallink_bridge.log" 2>&1
  sleep 3            # restart if it exits (port busy, device re-opened, ...)
done
