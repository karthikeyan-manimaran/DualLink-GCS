#!/data/data/com.termux/files/usr/bin/bash
# Set up the RF-link bridge on the Skydroid H12 (Android 8.1) using Termux.
#
# 1. Install Termux and Termux:Boot from F-Droid (the Play Store Termux is outdated).
# 2. Copy the DualLink-GCS folder to the H12 (USB: Download/DualLink-GCS), then in Termux:
#      termux-setup-storage
#      cp -r ~/storage/downloads/DualLink-GCS ~/
#      bash ~/DualLink-GCS/bridge/android/termux_setup.sh
set -e
pkg update -y
pkg install -y python
pip install --upgrade websockets pyserial
mkdir -p ~/.termux/boot
cp ~/DualLink-GCS/bridge/android/boot_radio_bridge.sh ~/.termux/boot/
chmod +x ~/.termux/boot/boot_radio_bridge.sh ~/DualLink-GCS/bridge/android/*.sh
echo
echo "Finding the telemetry serial port (close the Skydroid ground-station app first: only one app can open it)..."
python ~/DualLink-GCS/bridge/duallink_bridge.py --probe || true
MODEL="$(getprop ro.product.model 2>/dev/null)"
PRESET="$(awk -v m="$MODEL" 'tolower($1) == tolower(m) && $1 !~ /^#/ { print $2" @ "$3; exit }' ~/DualLink-GCS/bridge/android/handsets.conf 2>/dev/null)"
echo
if [ -n "$PRESET" ]; then echo "Handset '$MODEL': known, radio module $PRESET (bridge/android/handsets.conf)."
else echo "Handset '$MODEL': not in handsets.conf; the bridge will scan all ports and bauds (drone on). To add it: bridge/android/radio_loopback_test.py"; fi
cat <<'EOF'

Next:
  * Allow the DualLink app to start the bridge:
                 echo "allow-external-apps = true" >> ~/.termux/termux.properties
  * Open the DualLink GCS app (android-app/DualLink-GCS.apk), or start the bridge
    yourself and open Chrome:
                 bash ~/DualLink-GCS/bridge/android/boot_radio_bridge.sh &
                 http://127.0.0.1:8765/
    The drone's Wi-Fi bridge is found automatically on the network.
  * Settings: bridge/android/radio.conf (DEVICE=auto, or a fixed DEVICE/BAUD).
  * It starts automatically at boot (Termux:Boot; open the Termux:Boot app once).
EOF
