#!/usr/bin/env bash
# One-time setup of the companion computer (Jetson Orin Nano / any Linux SBC):
#   1. low-latency Wi-Fi (power saving OFF in NetworkManager and, for the
#      Realtek RTL8822CE card of the Orin Nano devkit, in the driver)
#   2. the bridge as a systemd service that starts at boot and restarts itself
#
# Usage:  sudo bash scripts/setup_companion.sh [--link SPEC] [--key SECRET] [--name NAME]
#   default --link: the Pixhawk on USB (/dev/serial/by-id/*PX4*), else TELEM2 on /dev/ttyTHS1
#   e.g.    sudo bash scripts/setup_companion.sh --link serial:/dev/ttyTHS1:921600
set -euo pipefail

[ "$(id -u)" = 0 ] || { echo "run with sudo"; exit 1; }
HERE="$(cd "$(dirname "$0")/.." && pwd)"
USER_NAME="${SUDO_USER:-$(stat -c %U "$HERE")}"
LINK="" KEY="" NAME="drone-wifi"
while [ $# -gt 0 ]; do
  case "$1" in
    --link) LINK="$2"; shift 2 ;;
    --key) KEY="$2"; shift 2 ;;
    --name) NAME="$2"; shift 2 ;;
    *) echo "unknown option $1"; exit 1 ;;
  esac
done
if [ -z "$LINK" ]; then
  DEV="$(ls /dev/serial/by-id/*PX4* /dev/serial/by-id/*ArduPilot* /dev/serial/by-id/*Pixhawk* 2>/dev/null | head -n1 || true)"
  if [ -n "$DEV" ]; then LINK="serial:$DEV:115200"; else LINK="serial:/dev/ttyTHS1:921600"; fi
fi
echo "bridge link: wifi=$LINK"

# ---------------------------------------------------------------- 1. Wi-Fi latency
# NetworkManager: 2 = disable power saving (3 = enable, the Ubuntu default)
mkdir -p /etc/NetworkManager/conf.d
printf '[connection]\nwifi.powersave = 2\n' > /etc/NetworkManager/conf.d/default-wifi-powersave-on.conf
for c in $(nmcli -t -f NAME,TYPE connection show | awk -F: '$2=="802-11-wireless"{print $1}'); do
  nmcli connection modify "$c" 802-11-wireless.powersave 2 || true
done
for i in $(ls /sys/class/net | grep -E '^wl' || true); do iw dev "$i" set power_save off 2>/dev/null || true; done
# Realtek RTL8822CE (Orin Nano devkit M.2 card): the driver has its own power
# management that adds 100-500 ms of latency; takes effect after a reboot.
if grep -q '^rtl8822ce ' /proc/modules; then
  echo 'options rtl8822ce rtw_power_mgnt=0 rtw_enusbss=0 rtw_ips_mode=0' > /etc/modprobe.d/rtl8822ce-latency.conf
  echo "rtl8822ce: driver power management disabled (active after reboot)"
fi

# ---------------------------------------------------------------- 2. service
usermod -a -G dialout "$USER_NAME" || true
ARGS="--name $NAME --link wifi=$LINK --port 8765"
[ -n "$KEY" ] && ARGS="$ARGS --key $KEY"
cat > /etc/systemd/system/duallink-bridge.service <<EOF
[Unit]
Description=DualLink GCS bridge (Wi-Fi link)
After=network-online.target

[Service]
User=$USER_NAME
WorkingDirectory=$HERE
ExecStart=/usr/bin/python3 $HERE/bridge/duallink_bridge.py $ARGS
Restart=always
RestartSec=2
Nice=-5

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable duallink-bridge >/dev/null
systemctl restart duallink-bridge
sleep 2
systemctl --no-pager --lines=5 status duallink-bridge || true
IP="$(hostname -I | awk '{print $1}')"
echo
echo "GCS: http://$IP:8765/"
[ -f /etc/modprobe.d/rtl8822ce-latency.conf ] && echo "Reboot once (sudo reboot) to apply the Wi-Fi driver setting."
