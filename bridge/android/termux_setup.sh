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
cat <<'EOF'

Next:
  * Put the device found above into ~/DualLink-GCS/bridge/android/radio.conf (DEVICE=... BAUD=...).
    Skydroid H12: DEVICE=/dev/ttyHS0 BAUD=4000000 (already the default).
    If nothing was found: see docs/dual_link.md ("H12 serial port not accessible").
  * Start now:   bash ~/DualLink-GCS/bridge/android/boot_radio_bridge.sh
  * It also starts automatically at boot (Termux:Boot).
  * Allow the DualLink app to start the bridge:
                 echo "allow-external-apps = true" >> ~/.termux/termux.properties
  * Open the DualLink GCS app (android-app/DualLink-GCS.apk), or in Chrome:
                 http://127.0.0.1:8765/?bridge=<companion-ip>:8765
                 (the second bridge is the drone's Wi-Fi bridge on the companion computer)
EOF
