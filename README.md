# DualLink GCS

A full ground control station that runs **in a web browser**, speaks
**MAVLink directly**, and uses **two links to the same drone at the same
time**: the companion computer's Wi-Fi and the RC radio's telemetry link. It
fails over automatically between them.

Built for the Skydroid H12 handset (Android 8.1, Chrome 66). It also runs in
any desktop or tablet browser. Works with PX4 and ArduPilot. Needs no
internet, no app install and no build step.

```mermaid
flowchart LR
  subgraph Drone
    FC["Flight controller<br/>(Pixhawk, PX4 / ArduPilot)"]
    CC["Companion computer<br/>(Jetson / Pi)<br/>bridge: wifi"]
    AU["RC air unit<br/>(H12 receiver)"]
    FC -- "TELEM2 MAVLink" --- CC
    FC -- "TELEM1 MAVLink + SBUS" --- AU
  end
  subgraph H12["Skydroid H12 handset"]
    BR["Termux: bridge: radio<br/>(H12 telemetry serial port)"]
    UI["Chrome: DualLink GCS<br/>(MAVLink in JavaScript)"]
    BR -- "WebSocket" --- UI
  end
  AU <-. "2.4 GHz RF link<br/>(RC + telemetry)" .-> BR
  CC <-. "Wi-Fi (IP)" .-> UI
```

## How the dual link works

* The **browser is the GCS**. It parses and builds MAVLink itself
  (`web/js/mavlink`, cross-checked against pymavlink on 276 messages) and holds
  all GCS logic: parameters, missions, commands, logs and the shell.
* A **link bridge** (`bridge/duallink_bridge.py`, one Python file) runs wherever
  a MAVLink link ends and relays raw bytes between that link (serial, UDP or
  TCP) and a WebSocket. It also serves the web app and offline map tiles.
  * **Wi-Fi path:** a bridge on the companion computer, connected to the Pixhawk's TELEM2.
  * **RF path:** a bridge on the H12 itself under Termux, connected to the H12's
    internal telemetry serial port, which carries the air unit ↔ Pixhawk TELEM1 link.
    Chrome cannot open serial ports, so this small relay is the way in. The port
    is found automatically (`--probe`, CRC-checked heartbeats).
* The GCS **connects to every link at once**:
  * It measures each link's health: vehicle heartbeat, packet loss from sequence
    gaps, round-trip time via TIMESYNC on that link, and RSSI.
  * The **primary** link is the healthy one with the best priority (Wi-Fi 10,
    radio 20). Vehicle state, parameters and mission transfers use it.
  * If the primary loses the vehicle, the next healthy link takes over at once.
    Switching back waits until the better link has been stable for 3 s.
  * GCS heartbeats go out on **all** links, so the autopilot sees the GCS on
    every channel.
* Per-link **stream profiles**. PX4 sets message rates per MAVLink instance, so
  the radio link can be set to low bandwidth while Wi-Fi stays high rate.

## Features

| Area | What you get |
|---|---|
| **Fly** | Live map with vehicle, trail, home, mission (done/current/pending), fence and rally points. PFD (horizon, speed/altitude/heading tapes, VS). Configurable telemetry panel. Arm, takeoff, land, RTL, hold, mission start/pause/resume, **go-to by tapping the map**, change altitude, and emergency kill behind typed confirmation. QGC-style **slide-to-confirm**. Vehicle messages, mission progress. |
| **Plan** | Mission editor for **any MAV_CMD**, with labels, units and ranges from the MAVLink definitions. Draggable waypoints, insert/reorder, altitude frames (relative/AMSL/terrain). **Survey tool:** camera presets or custom, GSD, overlaps, auto/fixed angle, turnaround, trigger by distance or hover-and-capture. **Geofence:** inclusion/exclusion polygons and circles. **Rally points.** Upload, download and clear for all three. QGroundControl **.plan** and Mission Planner **.waypoints** import/export. Distance, time and altitude statistics. |
| **Setup** (Betaflight-style) | Summary with sensor health grid and EKF ratios. **Calibration** (gyro, accel with orientation guidance, compass, level, baro, airspeed). Radio (live channels). **Flight-mode slots** (live active slot). Power and safety/failsafe editors. **Motor test** with props-off interlock. **Live sensor graphs.** Servo/ESC outputs. |
| **Params** | Every parameter from the vehicle. Groups, search, "changed from default", enum and bitmask editors, range checks, flight-critical warnings, write confirmed by read-back. Reset to default. Save, load and **compare .params files**. PX4 / ArduPilot metadata. Reboot. |
| **Analyze** | **MAVLink inspector** (any link, live rates, fields), **plotter**, **link statistics**, **MAVLink console** (PX4 nsh), **onboard log download** (.ulg/.bin), **.tlog recording**. |
| **Settings** | Bridges and links (priority, kind, enable, stream profile), failover policy, units, **sunlight high-contrast theme**, **compact layout** for handsets, map tiles (satellite/streets cached on the bridge, **download an area for offline use**), GCS system id. |
| **Handset (H12)** | Compact layout (automatic below 900 × 500 CSS px): thin toolbar and icon rail, one column of essential actions (Arm, Takeoff, Land, RTL, Hold, More…, Kill), 6-value telemetry, hideable PFD, one-line warning ticker, fullscreen button (and fullscreen on first touch). |

## Quick start

**Try it now with PX4 SITL** (PX4 built with `make px4_sitl`):
```bash
scripts/run_sitl_demo.sh
# open http://localhost:8765/?bridge=localhost:8766   then kill the wifi bridge to watch the failover
```

**On the drone (companion computer, Wi-Fi path):** connect the companion
computer to the Pixhawk (UART or USB, see the next section), then
```bash
python3 bridge/duallink_bridge.py --link wifi=serial:/dev/ttyTHS1:921600 --tiles ~/gcs_tiles   # TELEM2 UART
python3 bridge/duallink_bridge.py --link wifi=serial:/dev/ttyACM0:115200 --tiles ~/gcs_tiles   # or USB
# or, once, as a service that starts at boot (also turns Wi-Fi power saving off):
sudo bash scripts/setup_companion.sh          # auto-detects the Pixhawk on USB, else TELEM2
```

**On the Skydroid H12 (RF path):** Termux, `bash bridge/android/termux_setup.sh`,
then in Chrome `http://127.0.0.1:8765/?bridge=<drone-ip>:8765`. Full steps and
limitations: [docs/dual_link.md](docs/dual_link.md).

**Skydroid H12 app (recommended on the handset):** `android-app/DualLink-GCS.apk`
(build it with `android-app/build.sh`). Opening the app starts the radio bridge in
Termux if needed, disables Android's Wi-Fi power saving while it is open (100-600 ms
less latency per packet) and shows the GCS full screen with the radio link and the
drone's Wi-Fi bridge (address editable in the app). Files saved in the GCS go to
`Download/DualLink/`. One-time setup on the H12: Termux with
`allow-external-apps = true` in `~/.termux/termux.properties`, Termux:Boot opened
once (starts the bridge at power-on), and the app's Termux permission allowed.

**Laptop with a USB telemetry radio:**
`python3 bridge/duallink_bridge.py --link usb=serial:/dev/ttyUSB0:57600`, then
open `http://localhost:8765/`.

Requirements: Python ≥ 3.8 with `websockets>=13` (plus `pyserial` for serial
links). The web app is static files: no Node or build.

## Connecting the companion computer to the Pixhawk

The companion (offboard) computer, for example a Jetson Orin Nano or a
Raspberry Pi, talks MAVLink to the Pixhawk over **either** of two
connections. Both carry the same MAVLink; the bridge only needs the device
name and baud rate.

```mermaid
flowchart LR
  subgraph A["Option A: TELEM2 serial (recommended for flight)"]
    P1["Pixhawk TELEM2<br/>TX RX GND"] -- "3.3 V UART<br/>TX→RX, RX→TX, GND" --- J1["Jetson 40-pin UART<br/>pin 8 TX, 10 RX, 6 GND<br/>/dev/ttyTHS1"]
  end
  subgraph B["Option B: USB"]
    P2["Pixhawk USB-C"] -- "USB cable" --- J2["Companion USB port<br/>/dev/ttyACM0"]
  end
```

### Option A: TELEM2 serial (UART)

**Wiring.** Pixhawk TELEM2 to the companion's UART, crossed: Pixhawk TX →
companion RX, Pixhawk RX → companion TX, GND → GND. Do **not** connect the 5 V
pin. On a Pixhawk 6X, TELEM2 is a 6-pin JST-GH: 1 = 5 V (leave unconnected),
2 = TX, 3 = RX, 4 = CTS, 5 = RTS, 6 = GND. Both sides use 3.3 V logic, so no
level shifter is needed. A USB-to-UART adapter (FTDI/CP2102, 3.3 V) also
works and appears as `/dev/ttyUSB0`.

**Autopilot settings** (once, with QGroundControl or this GCS):

| PX4 | ArduPilot |
|---|---|
| `MAV_1_CONFIG` = TELEM 2 (102) | `SERIAL2_PROTOCOL` = 2 (MAVLink 2) |
| `MAV_1_MODE` = Onboard | `SERIAL2_BAUD` = 921 |
| `SER_TEL2_BAUD` = 921600 | |

Reboot the autopilot after changing these.

**Companion settings.** On a Jetson, free the UART from the serial console and
allow your user to open it:
```bash
sudo systemctl disable --now nvgetty   # only if the UART is used by the console
sudo usermod -aG dialout $USER         # log out and back in afterwards
ls /dev/ttyTHS*                        # Orin Nano 40-pin UART is usually /dev/ttyTHS1
```

**Run:**
```bash
python3 bridge/duallink_bridge.py --name drone-wifi --link wifi=serial:/dev/ttyTHS1:921600
```

### Option B: USB

Connect the Pixhawk's USB-C port to a USB port on the companion. The Pixhawk
appears as a USB serial device (CDC ACM), normally `/dev/ttyACM0`, and starts
MAVLink on it automatically. The baud rate is ignored over USB, so any value
works.

**Autopilot settings.**
* PX4: `SYS_USB_AUTO` = 2 (MAVLink), if that parameter exists on your
  firmware. If PX4 refuses to arm with a "USB connected" message, the USB check
  can be disabled with `CBRK_USB_CHK` = 197848. Only do that for a companion
  computer that stays connected in flight.
* ArduPilot: USB is `SERIAL0` and uses MAVLink by default.

**Companion settings.** Use the stable by-id name so the device does not change
when other USB devices are plugged in:
```bash
sudo usermod -aG dialout $USER
ls /dev/serial/by-id/     # e.g. usb-Auterion_PX4_FMU_v6X.x_0-if00
```

**Run:**
```bash
python3 bridge/duallink_bridge.py --name drone-wifi --link wifi=serial:/dev/serial/by-id/usb-Auterion_PX4_FMU_v6X.x_0-if00:115200
# or simply: --link wifi=serial:/dev/ttyACM0:115200
```

**USB caveats for flight:**
* A USB connector can work loose under vibration. Secure the cable, or use TELEM2.
* The Pixhawk is also powered over USB. Keep the power module connected as the
  main supply; USB power alone is not enough for flight.
* If the Pixhawk reboots, the USB device disappears for a moment. The bridge
  reopens it automatically.

### Not sure which port or baud?
```bash
python3 bridge/duallink_bridge.py --probe
```
This scans the serial ports (`/dev/ttyTHS*`, `/dev/ttyACM*`, `/dev/ttyUSB*`, ...)
at common baud rates and lists every port where it sees valid MAVLink
heartbeats, with the exact `--link` argument to use. You can also let the
bridge find the port each time it starts: `--link wifi=serial:auto:921600`.

### Sharing the Pixhawk connection with other onboard software
Only one program can open the serial or USB port. If another program on the
companion also needs MAVLink (for example the Aerial-Terrain-Mapper onboard
software), let the bridge share the port:
```bash
python3 bridge/duallink_bridge.py --link wifi=serial:/dev/ttyACM0:115200 --forward wifi=udpout:127.0.0.1:14560
```
Point the other program at `udpin:0.0.0.0:14560`.

### Run the GCS
1. Start the bridge on the companion (command above, or as a service:
   `bridge/systemd/duallink-bridge.service`). Edit the `--link` line for UART
   or USB.
2. It prints the addresses it serves, e.g. `GCS: http://192.168.50.1:8765/`.
3. Open that address in the browser of a device on the same network: the H12,
   a laptop or a tablet. The status bar shows the **wifi** link with its
   round-trip time, and the vehicle's flight mode.
4. If the H12 also runs the radio bridge (see [docs/dual_link.md](docs/dual_link.md)),
   open `http://127.0.0.1:8765/?bridge=<companion-ip>:8765` instead. Both links
   then appear, and the GCS fails over between them automatically.

If the link chip shows **link error**, tap it: the Links page shows the
bridge's message, for example a missing or busy serial port.

### Latency
The GCS adds almost nothing: the bridge reads the serial port the moment bytes
arrive (no read timeout) and sends them as one WebSocket message per read, and
the PFD redraws on new attitude data only. Measured on a Jetson Orin Nano with a
Pixhawk 6X on USB: **4 ms median** MAVLink round trip GCS → Pixhawk → GCS.

What usually makes it slow is **Wi-Fi power saving**, on either end:
* Companion: `sudo bash scripts/setup_companion.sh` turns it off in
  NetworkManager and, on the Orin Nano devkit's Realtek RTL8822CE card, in the
  driver (`rtw_power_mgnt=0`; reboot once). Check with `iw dev` → `power_save off`
  and `ping <companion-ip>` (should be a few ms, not 100+).
* Network: a phone hotspot or a busy 2.4 GHz router adds 50-500 ms. In the
  field, let the companion run its own access point (`nmcli device wifi hotspot
  ...`) and connect the H12 to it directly.
* The toolbar shows the measured round trip of each link (TIMESYNC through the
  autopilot).

### Map
Satellite (Esri World Imagery) and streets (OpenStreetMap) tiles come through
the bridge, which keeps every tile it has fetched in `~/.cache/duallink/tiles`.
Areas you have looked at, or downloaded in **Settings → Map → Offline map
area** (satellite only; OSM does not allow bulk download), keep working in the
field with no internet. The layers button on the map switches source. Without
an estimator position the vehicle is drawn at its raw GPS fix, dimmed.
Bridge options: `--tile-cache DIR|off`, `--no-tile-fetch`, `--tile-source NAME=URL`.

## Verified

Tested against the **real PX4 flight stack** (SITL with SIH, two MAVLink
instances as the two links) in headless Chrome:

* **Codec:** 276 messages decoded and encoded in both directions against
  pymavlink, including chunked input, garbage and corrupted packets.
* **Core:**
  * dual-link discovery, RTT and loss measurement;
  * full parameter download with verified float/int writes (PX4 bytewise);
  * mission, fence and rally round trips;
  * mode changes confirmed in HEARTBEAT, arm, takeoff, go-to;
  * **Wi-Fi bridge killed in flight → automatic failover to radio** → the
    mission was flown to RTL and landed over radio → switched back when Wi-Fi
    returned.
* **UI:** an operator flow through the interface: parameter edit, survey drawn
  by tapping, waypoints, upload, slide-to-confirm takeoff and landing,
  inspector, link stats, every Setup tab, plus the **H12-class 640×360 layout**
  (nothing covers the action buttons). No browser errors.
* **Bridge:** framing preserves every byte; serial in both directions (pty);
  auto-probe finds MAVLink and rejects noise; UDP router/forward; key auth;
  gzip; path traversal blocked; tiles.
* **Chrome 66:** every script parses as ES2018 (acorn); no newer APIs or CSS
  are used.

Not yet tested: a real Skydroid H12 (Termux access to its telemetry serial port
must be confirmed on the device), real Pixhawk hardware, and ArduPilot (the
plugin is written to ArduPilot's documented behaviour; only PX4 was run).

## Layout

```
web/        the GCS (index.html, css/, js/{lib,mavlink,core,ui,views}, vendor/leaflet, metadata/)
bridge/     duallink_bridge.py, android/ (Termux on the H12), systemd/
tools/      gen_mavlink_defs.py + MAVLink XML (regenerates web/js/mavlink/defs.js)
tests/      codec, bridge, core (SITL), UI (SITL), browser compatibility
docs/       dual_link.md, user_guide.md, architecture.md, testing.md
scripts/    run_sitl_demo.sh
```
