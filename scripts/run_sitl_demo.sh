#!/usr/bin/env bash
# Try the dual-link GCS on a laptop with PX4 SITL (SIH, no Gazebo needed).
# PX4 SIH has two MAVLink instances, like a Pixhawk with TELEM1 + TELEM2:
#   UDP 14550 -> "radio" bridge on port 8765   (stands in for the H12 RF link)
#   UDP 14540 -> "wifi"  bridge on port 8766   (stands in for the Jetson Wi-Fi link)
# Open http://localhost:8765/?bridge=localhost:8766  and try stopping one bridge (Ctrl-C in
# its terminal is not available here; use: pkill -f "port 8766") to watch the failover.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PX4_DIR="${PX4_DIR:-$HOME/PX4-Autopilot}"
BUILD="$PX4_DIR/build/px4_sitl_default"
[ -x "$BUILD/bin/px4" ] || { echo "build PX4 SITL first: cd $PX4_DIR && make px4_sitl"; exit 1; }
WORK=$(mktemp -d -t duallink_sih_XXXX); mkdir -p "$WORK/rootfs"
( cd "$WORK/rootfs" && PX4_SYS_AUTOSTART=10040 PX4_SIM_MODEL=sihsim_quadx HEADLESS=1 \
  PX4_HOME_LAT="${PX4_HOME_LAT:-13.6288}" PX4_HOME_LON="${PX4_HOME_LON:-79.4192}" PX4_HOME_ALT=150 \
  "$BUILD/bin/px4" "$BUILD/etc" -s etc/init.d-posix/rcS -d > "$WORK/px4.log" 2>&1 ) &
PIDS=($!)
trap 'kill "${PIDS[@]}" 2>/dev/null; pkill -f "^$BUILD/bin/px4" 2>/dev/null; true' EXIT
for _ in $(seq 60); do grep -q "Ready for takeoff" "$WORK/px4.log" 2>/dev/null && break; sleep 1; done
python3 "$ROOT/bridge/duallink_bridge.py" --name sitl-radio --link radio=udpin:0.0.0.0:14550 --port 8765 & PIDS+=($!)
python3 "$ROOT/bridge/duallink_bridge.py" --name sitl-wifi --link wifi=udpin:0.0.0.0:14540 --port 8766 & PIDS+=($!)
sleep 1
echo
echo "  Open:  http://localhost:8765/?bridge=localhost:8766"
echo "  Failover demo: kill the wifi bridge with   kill ${PIDS[2]}"
echo
wait
