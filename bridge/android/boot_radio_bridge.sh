#!/data/data/com.termux/files/usr/bin/bash
# Starts the radio-link bridge on the handset. Used by Termux:Boot at power-on
# and by the DualLink GCS app (Termux RUN_COMMAND); safe to call repeatedly:
# only one copy runs.
# Settings: bridge/android/radio.conf; known handsets: bridge/android/handsets.conf
HERE="$HOME/DualLink-GCS/bridge"
DEVICE=auto; BAUD=0; PORT=8765; KEY=""; NAME=""
[ -f "$HERE/android/radio.conf" ] && . "$HERE/android/radio.conf"

LOCK="$HOME/.duallink_bridge.lock"
if [ -f "$LOCK" ] && kill -0 "$(cat "$LOCK" 2>/dev/null)" 2>/dev/null; then
  echo "radio bridge already running (pid $(cat "$LOCK"))"
  exit 0
fi
echo $$ > "$LOCK"
trap 'rm -f "$LOCK"' EXIT

MODEL="$(getprop ro.product.model 2>/dev/null | tr -d '\r')"
if [ "$DEVICE" = "auto" ] && [ -n "$MODEL" ] && [ -f "$HERE/android/handsets.conf" ]; then
  # first non-comment line whose MODEL matches (case-insensitive)
  read -r _ PDEV PBAUD _ < <(awk -v m="$MODEL" 'tolower($1) == tolower(m) && $1 !~ /^#/ { print; exit }' "$HERE/android/handsets.conf")
  if [ -n "$PDEV" ]; then DEVICE="$PDEV"; BAUD="$PBAUD"; fi
fi
if [ "$DEVICE" = "auto" ]; then
  SRC="serial:auto"; [ "${BAUD:-0}" != "0" ] && SRC="serial:auto:$BAUD"
else
  SRC="serial:$DEVICE:$BAUD"
fi
[ -z "$NAME" ] && NAME="$(echo "${MODEL:-handset}" | tr 'A-Z ' 'a-z-')-radio"
echo "handset '$MODEL': radio link $SRC, bridge name $NAME"

termux-wake-lock 2>/dev/null || true
EXTRA=""
[ -n "$KEY" ] && EXTRA="--key $KEY"
cd "$HOME"
# keep the log small
[ -f "$HOME/duallink_bridge.log" ] && [ "$(wc -c < "$HOME/duallink_bridge.log")" -gt 2000000 ] && \
  mv -f "$HOME/duallink_bridge.log" "$HOME/duallink_bridge.log.1"
while true; do
  python "$HERE/duallink_bridge.py" --name "$NAME" --link "radio=$SRC" --port "$PORT" $EXTRA \
    >> "$HOME/duallink_bridge.log" 2>&1
  sleep 3            # restart if it exits (port busy, device re-opened, ...)
done
