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
| **Settings** | Bridges and links (priority, kind, enable, stream profile), failover policy, units, **sunlight high-contrast theme**, offline/online map tiles, GCS system id. |

## Quick start

**Try it now with PX4 SITL** (PX4 built with `make px4_sitl`):
```bash
scripts/run_sitl_demo.sh
# open http://localhost:8765/?bridge=localhost:8766   then kill the wifi bridge to watch the failover
```

**On the drone (companion computer, Wi-Fi path):**
```bash
python3 bridge/duallink_bridge.py --link wifi=serial:/dev/ttyTHS1:921600 --tiles ~/gcs_tiles
# or install bridge/systemd/duallink-bridge.service
```

**On the Skydroid H12 (RF path):** Termux, `bash bridge/android/termux_setup.sh`,
then in Chrome `http://127.0.0.1:8765/?bridge=<drone-ip>:8765`. Full steps and
limitations: [docs/dual_link.md](docs/dual_link.md).

**Laptop with a USB telemetry radio:**
`python3 bridge/duallink_bridge.py --link usb=serial:/dev/ttyUSB0:57600`, then
open `http://localhost:8765/`.

Requirements: Python ≥ 3.8 with `websockets>=13` (plus `pyserial` for serial
links). The web app is static files: no Node or build.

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
