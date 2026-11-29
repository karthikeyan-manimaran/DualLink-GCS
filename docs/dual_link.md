# Dual-link setup: Wi-Fi + RF

## The two paths

| | Wi-Fi path | RF path |
|---|---|---|
| Autopilot port | TELEM2 (or USB) → companion computer | TELEM1 → RC air unit (H12 receiver) |
| Carrier | Wi-Fi / Ethernet (IP) | the H12's 2.4 GHz radio link (shared with RC) |
| Bridge runs on | companion computer (Jetson, Pi, ...) | the H12 handset (Termux) |
| Bandwidth | high (Mbit/s) | low (typically 57 600 baud ≈ 5–6 KB/s) |
| Range | Wi-Fi range (hundreds of metres with a good AP) | RC range (km) |
| Default priority | 10 (preferred) | 20 (backup) |

Both paths are independent MAVLink instances on the autopilot, so either can
fail without affecting the other. The RC sticks go to the autopilot (SBUS)
regardless of either link.

## Autopilot settings (PX4)

| Parameter | Value |
|---|---|
| `MAV_0_CONFIG` | the port the air unit is wired to, e.g. TELEM 2 (102) |
| `MAV_0_MODE` | Normal |
| `SER_TELx_BAUD` (that port) | the air unit's telemetry UART baud. **Skydroid H12 air unit: 2000000.** Others: find it with `tools/find_air_baud.py` |
| `MAV_0_RATE` | 4000 (bytes/s; enough for every stream at full rate) |
| `MAV_1_CONFIG` | the companion's UART port with `MAV_1_MODE` = Onboard and its baud at 921600, **or 0** when the companion uses USB |
| `NAV_DLL_ACT` | your choice. PX4 triggers it only when **no** GCS heartbeat arrives on any instance; DualLink sends heartbeats on every link. |

ArduPilot: `SERIALn_PROTOCOL=2` and `SERIALn_BAUD` (the air unit's baud) for the
air unit's port; `SERIALm_PROTOCOL=2` at 921 for a companion UART.

## Companion computer (Wi-Fi bridge)

```bash
python3 bridge/duallink_bridge.py --name drone-wifi --link wifi=serial:/dev/ttyTHS1:921600 --tiles ~/gcs_tiles   # TELEM2 UART
python3 bridge/duallink_bridge.py --name drone-wifi --link wifi=serial:/dev/ttyACM0:115200 --tiles ~/gcs_tiles   # or Pixhawk USB
```

* **Pixhawk connection:** TELEM2 UART or USB. Wiring, autopilot settings and
  USB caveats are in the README section "Connecting the companion computer to
  the Pixhawk".

* **Network:** the H12 must reach the companion over IP. Either the companion
  runs a Wi-Fi access point (e.g. `nmcli device wifi hotspot ...`, which gives
  the companion 10.42.0.1), or both join the same AP.
* **Sharing the Pixhawk port with other onboard software** (for example the
  Aerial-Terrain-Mapper onboard stack): add
  `--forward wifi=udpout:127.0.0.1:14560` and point that software at
  `udpin:0.0.0.0:14560`. The bridge then acts as a small MAVLink router.
* Autostart: `bridge/systemd/duallink-bridge.service`.

## Handset radio bridge (Skydroid H12 and other Android handsets)

The handset receives the air unit's telemetry over its radio and exposes it to
Android as an **internal serial port**. Browsers cannot open serial ports, so a
small bridge in Termux relays it.

* **Which port?** `bridge/android/radio.conf` has `DEVICE=auto`: the preset for
  the handset model from `bridge/android/handsets.conf` is used (Skydroid H12:
  **`/dev/ttyHS0` at 4000000 baud**, verified with a TX-RX loopback on the air
  unit, 7-20 ms round trip; `/dev/ttyHS1` is not the telemetry channel). For a
  model that is not listed, the bridge scans every serial port at every baud
  until it sees MAVLink (the drone must be on) and remembers the result.
* **New handset:** `bridge/android/radio_loopback_test.py` finds the port with
  a TX-RX jumper on the air unit and prints the `handsets.conf` line.
* The air unit's own UART baud (air unit ↔ autopilot) is a separate setting on
  the autopilot side; find it with `tools/find_air_baud.py`.

Set-up:
1. Install **Termux** and **Termux:Boot** from F-Droid (Android 7+); open
   Termux:Boot once.
2. In Termux:
   ```bash
   pkg update -y && pkg install -y python git
   git clone https://github.com/karthikeyan-manimaran/DualLink-GCS ~/DualLink-GCS
   bash ~/DualLink-GCS/bridge/android/termux_setup.sh
   echo "allow-external-apps = true" >> ~/.termux/termux.properties
   ```
   The setup installs the Python packages, registers the bridge with
   Termux:Boot and scans the ports. **Close the vendor's ground-station app
   first**: only one app can hold the port.
3. Install the **DualLink GCS app** (`android-app/DualLink-GCS.apk`): it starts
   the bridge and shows the GCS. Or start the bridge by hand
   (`bash ~/DualLink-GCS/bridge/android/boot_radio_bridge.sh`) and open
   `http://127.0.0.1:8765/` in Chrome. The page is served by the handset's own
   bridge, so **it works even when the Wi-Fi is down**; the companion's
   Wi-Fi bridge is found automatically on the network.

### If the handset's serial port is not accessible
`--probe` prints `no permission` when Android does not let user apps open the
device. Options:
* **Rooted / developer firmware:** `su -c chmod 666 /dev/ttyHSx` at boot.
* **Ask Skydroid** whether your firmware exposes telemetry over UDP or
  Bluetooth. The bridge accepts `udpin:` / `tcp:` sources too.
* **Use the radio from a laptop:** many air-unit setups also offer the
  telemetry stream on the ground unit's USB. Run the bridge on the laptop with
  `serial:/dev/ttyUSB0:57600`, and both the laptop and the H12 (over Wi-Fi) can
  use it.
* **Wi-Fi only:** the GCS works with a single link.

## Failover behaviour

* Health per link: WebSocket open **and** a vehicle heartbeat within 2.5 s.
* The primary is the healthy link with the lowest priority number. It drives
  the vehicle state, parameter and mission transfers, and commands.
* Primary lost → switch immediately to the next healthy link. A command or
  transfer in flight is retried on the new link (each step has its own
  retries).
* Better link back → switch after 3 s of continuous health (no flapping).
* Pin a link in Settings → Links → Preferred link. Automatic failover still
  applies when the pinned link dies (unless failover is disabled).
* Per-link stream profiles: choose **Low bandwidth** for the radio link. On PX4
  the request only changes that MAVLink instance's rates.
* Over the radio, parameter download, mission transfer and log download are
  slower. The GCS uses longer timeouts and smaller request batches there and
  tells you.

## Security

Anyone who can reach a bridge can command the vehicle. Use WPA2 on the Wi-Fi
and start bridges with `--key SECRET`, then add the key in Settings → Links. The
H12 bridge listens on all interfaces by default. Use `--host 127.0.0.1` if only
the H12's own browser should reach it.
