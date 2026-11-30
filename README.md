# DualLink GCS

A complete ground control station that runs **in a browser or as an Android
app**, speaks **MAVLink directly**, and uses **two links to the same drone at
once**: the companion computer's **Wi-Fi** and the RC system's **radio
telemetry**. It switches between them automatically, by health and by
latency.

* Works with **any MAVLink autopilot** (PX4 tested on hardware, ArduPilot),
  **any Linux companion computer** (Jetson, Raspberry Pi, …), **Android RC
  handsets with a built-in telemetry radio** (Skydroid H12 preset; other
  handsets are detected automatically), and **any phone, tablet or laptop**.
* **Nothing to configure by address:** bridges find each other on the network,
  the GCS and the app find the bridges.
* No internet needed in the field, no cloud, no build step for the web app.

**Download the Android app:**
[DualLink-GCS.apk](https://github.com/karthikeyan-manimaran/DualLink-GCS/releases/latest/download/DualLink-GCS.apk)
(all releases: [Releases](https://github.com/karthikeyan-manimaran/DualLink-GCS/releases))

```mermaid
flowchart LR
  subgraph Drone
    FC["Pixhawk 6X<br/>PX4"]
    CC["Jetson Orin Nano<br/>bridge: wifi"]
    AU["Skydroid H12<br/>air unit"]
    FC -- "USB (or TELEM UART)<br/>MAVLink" --- CC
    FC -- "TELEM2 @ 2 Mbaud<br/>MAVLink" --- AU
    AU -- "SBUS → RC IN" --- FC
  end
  subgraph H12["Skydroid H12 handset"]
    BR["Termux: bridge: radio<br/>/dev/ttyHS0 @ 4 Mbaud"]
    APP["DualLink GCS app<br/>(GCS in a WebView)"]
    BR -- "WebSocket (127.0.0.1)" --- APP
  end
  PH["Phone / tablet / laptop<br/>app or browser"]
  AU <-. "2.4 GHz radio<br/>(RC + telemetry)" .-> BR
  CC <-. "Wi-Fi" .-> APP
  CC <-. "Wi-Fi" .-> PH
```

## Contents
1. [How it works](#how-it-works)
2. [Features](#features)
3. [Supported hardware](#supported-hardware)
4. [Try it without hardware (PX4 SITL)](#try-it-without-hardware-px4-sitl)
5. [Hardware setup (reference build)](#hardware-setup-reference-build)
6. [Adding another handset, radio or autopilot](#adding-another-handset-radio-or-autopilot)
7. [The Android app (handsets and phones)](#the-android-app-handsets-and-phones)
8. [Using the GCS](#using-the-gcs)
9. [Latency and responsiveness](#latency-and-responsiveness)
10. [Maps and offline use](#maps-and-offline-use)
11. [Troubleshooting](#troubleshooting)
12. [Bridge reference](#bridge-reference)
13. [Development and tests](#development-and-tests)
14. [Verified](#verified)

---

## How it works

* **The GCS is a web app** (`web/`). It parses and builds MAVLink in
  JavaScript (`web/js/mavlink`, generated from the official XML, cross-checked
  against pymavlink on 276 messages) and contains all GCS logic: vehicle state,
  parameters, missions, commands, logs, shell. It runs in Chrome 66+ (H12),
  any modern browser, or the Android app (a full-screen WebView).
* **A link bridge** (`bridge/duallink_bridge.py`, one Python file) runs wherever
  a MAVLink link ends and relays raw bytes between that link (serial, UDP or
  TCP) and a WebSocket. It also serves the web app and caches map tiles.
  * **Wi-Fi path:** a bridge on the companion computer (Jetson Orin Nano),
    connected to the Pixhawk by USB or a TELEM UART.
  * **Radio path:** a bridge on the H12 itself (Termux), connected to the H12's
    internal radio-module serial port. The air unit on the drone is wired to a
    Pixhawk TELEM port, so MAVLink travels over the RC system's own 2.4 GHz
    link. Browsers cannot open serial ports; this small relay is the way in.
* **Discovery:** every bridge answers a UDP broadcast ("DUALLINK?", port 8765)
  and asks for others every few seconds. The GCS connects to every bridge it
  hears of, the app finds the bridges by itself; a bridge reached under two
  addresses is used once. No IP address has to be typed anywhere (manual
  addresses still work, e.g. across routed networks).
* **The GCS connects to every link at once:**
  * health per link: vehicle heartbeat, packet loss (sequence gaps), round trip
    (TIMESYNC through the autopilot on that link);
  * the **primary** link carries vehicle state, commands, parameters and
    missions. It is the healthy link with the best priority (Wi-Fi 10, radio
    20) — **unless it is slow**: a link whose smoothed round trip stays above
    150 ms gives way to a faster healthy link;
  * failover is immediate when the primary loses the vehicle; switching back
    waits until the better link has been better for 3 s (no flapping);
  * GCS heartbeats go out on **all** links, so the autopilot sees the GCS on
    every channel.
* **Stream rates are set automatically per link** (PX4 keeps message rates per
  MAVLink instance): radio "Normal", Wi-Fi "High", re-applied after every
  reconnect or reboot. Pages that show fast-changing data (Radio, Flight modes,
  Sensors) raise the rates they need while they are open (e.g. RC channels at
  20 Hz) and restore them afterwards.

## Features

| Area | What you get |
|---|---|
| **Fly** | Live map (satellite/streets, offline cache) with vehicle, trail, home, mission (done/current/pending), fence and rally points. PFD (horizon, speed/altitude/heading tapes, VS). Configurable telemetry panel. Arm, takeoff, land, RTL, hold, mission start/pause/resume, **go-to by tapping the map**, change altitude, emergency kill behind typed confirmation. QGC-style **slide-to-confirm** for every action. Vehicle messages, mission progress. Raw-GPS position shown when the estimator has none. |
| **Plan** | Mission editor for **any MAV_CMD** with labels, units and ranges from the MAVLink definitions. Draggable waypoints, insert/reorder, altitude frames. **Survey tool** (camera presets or custom, GSD, overlaps, angle, turnaround, trigger by distance or hover-and-capture). **Geofence** polygons/circles, **rally points**. Upload/download/clear. QGroundControl **.plan** and Mission Planner **.waypoints** import/export. |
| **Setup** (Betaflight-style) | Sensor health and EKF summary. **Calibration** (gyro, accel with orientation guide, compass, level, baro, airspeed). **Radio** (live channels at 20 Hz). **Flight-mode slots** (live active slot). Power and safety/failsafe editors. **Motor test** with props-off interlock. **Live sensor graphs.** Outputs. |
| **Params** | All parameters (1100+ on PX4) with groups, search, "changed from default", range checks, flight-critical warnings, writes confirmed by read-back, reset to default, save/load/**compare .params files**, reboot. **Option lists and bitmasks exactly like QGroundControl:** the bridge reads the autopilot's own parameter metadata for its firmware and board (component metadata over MAVLink FTP, e.g. `MAV_1_CONFIG` = TELEM 1/2/3, GPS, Ethernet…; baud lists), caches it, and the GCS shows dropdowns/checkboxes wherever QGC does. Robust over lossy links: keeps re-requesting missing parameters while it makes progress; any single parameter can be read on demand. |
| **Analyze** | **MAVLink inspector** (any link, live rates, fields), **plotter**, **link statistics**, **MAVLink console** (PX4 nsh), **onboard log download** (.ulg/.bin), **.tlog recording**. |
| **Settings** | Bridges and links (priority, kind, enable, stream profile), failover and "prefer the faster link", units, **sunlight high-contrast theme**, **compact / full layout**, map source and **offline area download**, GCS system id. |
| **Handset layout** | Automatic below 900 × 500 CSS px (H12: 640 × 360): thin toolbar and icon rail, one column of essential actions (Arm, Takeoff, Land, RTL, Hold, More…, Kill), 6 telemetry values, hideable PFD, one-line warning ticker, fullscreen. |
| **Android app** | Full screen, landscape, screen kept on, **Wi-Fi power saving off while open**, starts the H12 radio bridge itself, finds the drone's Wi-Fi bridge on phones, saves files to `Download/DualLink/`. |

## Supported hardware

| Category | Tested | Expected to work |
|---|---|---|
| Autopilot | Holybro Pixhawk 6X, **PX4 1.17** | any PX4 board; ArduPilot (plugin written to its documented behaviour) |
| Companion computer | NVIDIA **Jetson Orin Nano** (Ubuntu) | any Linux with Python 3.8+: Raspberry Pi, other Jetsons, x86, a laptop |
| Companion ↔ autopilot | USB (`/dev/serial/by-id/…`) | any TELEM UART, UDP (`udpin:`), TCP |
| RC handset (radio path) | **Skydroid H12** (Android 8.1): radio module `/dev/ttyHS0` @ 4 Mbaud, air unit UART @ 2 Mbaud | other Android handsets whose radio module appears as a serial port (auto-detected, see below). Handsets that expose telemetry by UDP: `--link radio=udpin:0.0.0.0:PORT` |
| Ground radio on a computer | – | any USB telemetry radio (SiK, RFD900, ELRS backpack…): `serial:/dev/ttyUSB0:57600` |
| GCS screen | H12 app, Ubuntu Chrome | any Android 5+ phone/tablet (app), any browser (Chrome 66+, Firefox, Safari, Edge) |

Known handsets are listed in [`bridge/android/handsets.conf`](bridge/android/handsets.conf)
(model → serial port → baud). Please add yours (see
[Adding another handset](#adding-another-handset-radio-or-autopilot)).

## Try it without hardware (PX4 SITL)

With PX4 built for SITL (`make px4_sitl`):
```bash
scripts/run_sitl_demo.sh
# open http://localhost:8765/?bridge=localhost:8766
# kill the "wifi" bridge to watch the failover to "radio"
```

Requirements for the bridge: Python ≥ 3.8 with `websockets>=13` and `pyserial`
(`pip install websockets pyserial`). The web app is static files: no Node, no build.

---

## Hardware setup (reference build)

This is the configuration the project is tested on. Other autopilots,
companions and radios work the same way; only port names and baud rates change.

| Part | Role |
|---|---|
| Holybro **Pixhawk 6X**, PX4 1.17 | flight controller |
| NVIDIA **Jetson Orin Nano** devkit (Ubuntu, JetPack) | companion computer, Wi-Fi bridge |
| **Skydroid H12** handset + air unit | RC, radio telemetry, the GCS screen |
| 6S LiPo (8000 mAh) + power module | power |

### 1. Wiring

| From | To | Notes |
|---|---|---|
| H12 air unit **SBUS** + GND | Pixhawk **RC IN** | stick commands |
| H12 air unit telemetry **TX / RX / GND** | Pixhawk **TELEM2** (pin 3 RX / pin 2 TX / pin 6 GND) | crossed: air TX → Pixhawk RX, air RX → Pixhawk TX |
| H12 air unit power | drone battery (per Skydroid) | not from the 5 V of a TELEM port |
| Pixhawk **USB-C** | Orin **USB-A** port | Wi-Fi path. *Not* the Orin's USB-C: on the devkit it is a device-mode port and the Pixhawk does not appear there |
| (alternative) Pixhawk TELEM1 TX/RX/GND | Orin 40-pin UART (pin 8 TX, 10 RX, 6 GND, `/dev/ttyTHS1`) | instead of USB; set `MAV_1_CONFIG` = 101, `SER_TEL1_BAUD` = 921600, `MAV_1_MODE` = Onboard |

Pixhawk 6X TELEM connectors (JST-GH 6-pin): 1 = 5 V, 2 = TX, 3 = RX, 4 = CTS,
5 = RTS, 6 = GND. 3.3 V logic on both sides.

### 2. PX4 parameters

Set them in **Params** (or QGroundControl), then reboot the Pixhawk.

| Parameter | Value | Why |
|---|---|---|
| `MAV_0_CONFIG` | **102** (TELEM2) | MAVLink on the port the air unit is wired to |
| `SER_TEL2_BAUD` | **2000000** | the H12 air unit's telemetry UART runs at 2 Mbaud. At any other baud the handset receives bytes but no valid MAVLink |
| `MAV_0_MODE` | 0 (Normal) | GCS stream set |
| `MAV_0_RATE` | **4000** | bytes/s for this link. 4000 lets every stream run at full rate; the radio stays at ~28 ms round trip |
| `MAV_1_CONFIG` | 0 (disabled) | or 101 (TELEM1) if the companion uses a UART; never the same port as `MAV_0_CONFIG` |
| `BAT1_N_CELLS` | 6 | cells in series |
| `BAT1_V_CHARGED` | **4.05** | volts **per cell**, not per pack (24.2 here gives 0 % forever) |
| `BAT1_V_EMPTY` | **3.6** | volts **per cell** |
| `BAT1_CAPACITY` | 8000 | mAh |
| `BAT1_V_DIV` | match a multimeter | Setup → Power: adjust until the shown voltage equals the measured pack voltage |

USB to the companion needs no parameter on PX4 1.14+ (MAVLink starts on USB
automatically, mode Onboard). If PX4 refuses to arm with a "USB connected"
message, `CBRK_USB_CHK` = 197848 disables that check — only for a companion
that stays connected in flight.

### 3. Companion computer (Jetson Orin Nano)

```bash
sudo apt install -y python3-pip git && pip3 install websockets pyserial
git clone https://github.com/karthikeyan-manimaran/DualLink-GCS ~/DualLink-GCS
cd ~/DualLink-GCS
python3 bridge/duallink_bridge.py --probe          # optional: shows where MAVLink is
sudo bash scripts/setup_companion.sh --name orin   # once
sudo reboot                                        # once, applies the Wi-Fi driver setting
```

`scripts/setup_companion.sh`:
* finds the Pixhawk (`/dev/serial/by-id/*PX4*`, else `/dev/ttyTHS1` at 921600;
  override with `--link serial:DEV:BAUD`);
* installs the bridge as the systemd service **`duallink-bridge`** (starts at
  boot, restarts on failure, `Nice=-5`), adds the user to `dialout`;
* turns **Wi-Fi power saving off** in NetworkManager and, for the Orin devkit's
  Realtek RTL8822CE card, in the driver (`rtw_power_mgnt=0`, needs one reboot);
* optional `--key SECRET`: WebSocket clients must then add the key (Settings → Links).

Check: `systemctl status duallink-bridge`, and from another device
`http://<orin-ip>:8765/` shows the GCS with the **wifi** link chip.

Sharing the Pixhawk with other onboard software (only one program can open a
serial port): add `--forward wifi=udpout:127.0.0.1:14560` to the bridge and
point the other program at `udpin:0.0.0.0:14560`.

### 4. RC handset (Skydroid H12 or another Android handset)

The radio bridge runs on the handset in Termux and opens the radio module's
serial port. With the default `DEVICE=auto` in `bridge/android/radio.conf` it
uses the preset for the handset model from `bridge/android/handsets.conf`
(Skydroid H12: **`/dev/ttyHS0` at 4 000 000 baud**). On a model that is not
listed it scans every serial port at every baud until it sees MAVLink, then
remembers the result.

1. Install **Termux** and **Termux:Boot** from [F-Droid](https://f-droid.org)
   (the Play Store Termux is outdated). Open **Termux:Boot once** so it can start
   things at power-on.
2. In Termux:
   ```bash
   pkg update -y && pkg install -y python git openssh
   git clone https://github.com/karthikeyan-manimaran/DualLink-GCS ~/DualLink-GCS
   bash ~/DualLink-GCS/bridge/android/termux_setup.sh
   echo "allow-external-apps = true" >> ~/.termux/termux.properties
   ```
   `termux_setup.sh` installs `websockets` and `pyserial`, puts the radio
   bridge into Termux:Boot and scans the serial ports. The bridge settings are
   in `bridge/android/radio.conf` (`DEVICE=auto` = preset or scan; or a fixed
   `DEVICE=/dev/ttyXXX` with `BAUD=NNN`). `allow-external-apps` lets the
   DualLink app start the bridge.
   *If `git`/`curl` fail with "cannot locate symbol SSL_…", the Termux packages
   are out of step: run `termux-change-repo` (pick any mirror) and
   `apt update && apt full-upgrade`.*
3. Install the **DualLink GCS app** (next section).
4. Optional, for remote maintenance from a laptop: `sshd` in Termux (port 8022);
   `~/.termux/boot/start-sshd` with the line `sshd` starts it at boot.

After a reboot of everything: the companion bridge and the handset radio
bridge start by themselves, find each other, and the autopilot keeps its
parameters — **open the DualLink app**.

---

## Adding another handset, radio or autopilot

Two tools turn the trial and error into two commands.

**1. Which serial port and baud does the handset's radio module use?**
On the drone, unplug the air unit's telemetry cable from the autopilot and
**jumper the air unit's telemetry TX to its RX** (keep it powered and linked).
On the handset, in Termux:
```bash
pkill -f "[d]uallink_bridge.py"                       # free the port
python ~/DualLink-GCS/bridge/android/radio_loopback_test.py
```
It writes test data to every serial port at every baud (9600 … 4 000 000).
Where the data comes back unchanged with a radio-like delay, that is the radio
module; it prints the line for `handsets.conf`. (A local echo, under 1 ms, is
reported and ignored.) Remove the jumper and reconnect the air unit afterwards.

**2. At which baud does the air unit talk to the autopilot? (PX4)**
Wire the air unit to a TELEM port, enable MAVLink there (`MAV_0_CONFIG` = the
port, e.g. 102 for TELEM2) and reboot. Start the radio bridge on the handset.
Then, from any computer that reaches the autopilot by another link:
```bash
python3 tools/find_air_baud.py --fc ws://<companion-ip>:8765/link/wifi --radio ws://<handset-ip>:8765/link/radio
#   --fc may also be a USB port (/dev/ttyACM0) or udpin:0.0.0.0:14550
#   add --apply SER_TEL2_BAUD to save the result, then reboot the autopilot
```
It restarts the port at each baud for a few seconds (temporary, the vehicle
must be disarmed), counts valid MAVLink arriving through the radio, and puts
the port back. On the reference build it finds 2 000 000.

**Other radios:** a ground radio with its own USB port works on any computer:
`--link radio=serial:/dev/ttyUSB0:57600` (or `serial:auto`). A handset that
forwards telemetry over UDP: `--link radio=udpin:0.0.0.0:<port>`.
**ArduPilot:** set `SERIALn_PROTOCOL` = 2 and `SERIALn_BAUD` for the air
unit's port (`find_air_baud.py` uses the PX4 shell, so on ArduPilot try the
bauds by changing `SERIALn_BAUD` and rebooting).

---

## The Android app (handsets and phones)

`android-app/DualLink-GCS.apk` — or download the latest from
[Releases](https://github.com/karthikeyan-manimaran/DualLink-GCS/releases/latest/download/DualLink-GCS.apk).
Android 5.0 or newer.

### Install
1. Copy or download the APK to the device and open it.
2. Allow "install unknown apps" for the app you opened it with (Files, Chrome
   or Termux) when Android asks.
3. On first start, allow the permissions: **Termux command** (H12 only) and
   **storage** (for saving missions, parameters and logs).

Updates install over the old version (same signing key); settings are kept.

### What it does

| | Handset with radio bridge (Termux installed) | Phone / tablet |
|---|---|---|
| Links | **radio + Wi-Fi** | **Wi-Fi** |
| On start | starts the radio bridge in Termux if it is not running, waits for it | finds the drone's bridge(s) on the network (UDP broadcast) |
| GCS loaded from | `127.0.0.1:8765` (the local radio bridge); the companion's bridge is found automatically | the first bridge found (or the saved addresses, then `10.42.0.1:8765`) |
| At power-on | starts the radio bridge (with Termux:Boot as backup) | – |

Always: full screen, landscape, screen stays on, **Wi-Fi power saving off while
the app is open** (Android's Wi-Fi power saving otherwise adds 100–600 ms per
packet), files saved by the GCS go to `Download/DualLink/` (or the app's own
folder if Android refuses).

**Wi-Fi bridge address** (button on the start screen): normally empty — bridges
are found automatically. Enter `host:port` (comma separated) only where
broadcasts do not reach, e.g. across routed networks. `10.42.0.1:8765` (a
companion running its own hotspot) is always tried. Inside the GCS, Settings →
Links lists the bridges found and lets you add or switch off discovery.

**A phone needs to be on the same Wi-Fi network as the companion computer**
(the router the Orin is on, or the Orin's hotspot).

### Build the APK yourself
No Android Studio or Gradle needed: JDK 8+ and two packages from Google's
Android repository (~120 MB).
```bash
mkdir -p ~/android-sdk-min && cd ~/android-sdk-min
curl -LO https://dl.google.com/android/repository/build-tools_r30.0.3-linux.zip
curl -LO https://dl.google.com/android/repository/platform-27_r03.zip
unzip -q build-tools_r30.0.3-linux.zip && unzip -q platform-27_r03.zip
cd ~/DualLink-GCS/android-app && bash build.sh      # -> android-app/DualLink-GCS.apk
```
The first build creates a signing key in `~/.android/duallink.keystore`. Keep
it: Android installs updates only when they are signed with the same key.

### Without the app
Any browser works too; the other bridges are found automatically:
* handset Chrome: `http://127.0.0.1:8765/` (radio + Wi-Fi)
* laptop / phone: `http://<companion-ip>:8765/` (or the handset's address).
  The bridge prints its addresses when it starts.

---

## Using the GCS

Detailed guide: [docs/user_guide.md](docs/user_guide.md). In short:

* **Toolbar:** flight mode (tap to change), armed state, **one chip per link**
  (round trip, quality bars, underline = link in use; tap for Settings → Links),
  GPS, battery, RC, flight time, messages.
* **Fly:** tap an action, read what will happen, **slide to confirm**. The
  result shown is always the vehicle's answer (accepted / denied / reason).
  Kill requires typing KILL.
* **Plan:** waypoint and survey tools on the map; Upload sends mission, fence
  and rally, each confirmed by the vehicle.
* **Setup:** calibrations, radio, flight modes, power (battery), safety,
  motors, sensors.
* **Params:** load once (all 1100+ in a few seconds over either link); type an
  exact name to read a single parameter directly.
* **Settings → Links:** bridges, priorities, stream profiles, failover,
  "prefer the faster link".

## Latency and responsiveness

Measured on the reference build:

| Path | Round trip (GCS → Pixhawk → GCS) |
|---|---|
| Wi-Fi bridge, Orin + Pixhawk USB, good Wi-Fi | **4 ms** median |
| Radio, H12 → air unit → TELEM2 @ 2 Mbaud | **26–29 ms** median, ≤ 52 ms max, ~100 % replies |
| RC sticks on Setup → Radio | **20 Hz** updates, drawn ≤ 17 ms after arrival |
| Parameter download (1143 params) over radio | **4 s** |

How it is kept low:
* the bridge reads serial ports the moment bytes arrive (event-driven, no read
  timeout) and forwards each read as one WebSocket message;
* the UI redraws on the next frame after new data (no fixed timers), skips
  unchanged values, the PFD redraws only on new attitude data;
* streams are requested at useful rates per link, and boosted while a page
  needs them;
* the GCS prefers the faster link automatically.

**The usual cause of lag is the Wi-Fi network, not the GCS:**
* **Power saving** on the companion and on the phone/H12 — handled by
  `setup_companion.sh` and by the app.
* **2.4 GHz congestion.** The H12's radio link uses 2.4 GHz too; with the drone
  powered, a 2.4 GHz Wi-Fi network next to it degrades badly (measured: laptop →
  router 49 ms average, H12 → Orin seconds with heavy loss). The GCS then runs on
  the radio (28 ms). For a fast Wi-Fi link use **5 GHz**: a 5 GHz router, or the
  Orin as a 5 GHz hotspot (`nmcli device wifi hotspot ifname <wlan> band a ssid
  DualLink-Orin password <pw>`, GCS address `10.42.0.1:8765`).
* Check: `ping <companion-ip>` should be a few ms. The toolbar link chips show
  the live round trip through the autopilot.

## Maps and offline use

Satellite (Esri World Imagery) and streets (OpenStreetMap) tiles are fetched
**through the bridge**, which keeps each tile in `~/.cache/duallink/tiles`.
Anything you have looked at while the bridge had internet keeps working in the
field without it. **Settings → Map → Offline map area** downloads the visible
area (zoom 10 up to the chosen level) for satellite imagery; OSM does not allow
bulk downloads. The layers button on the map switches source. Bridge options:
`--tile-cache DIR|off`, `--no-tile-fetch`, `--tile-source NAME=URL`,
`--tiles DIR` (pre-made tile sets).

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Radio chip says **no vehicle** | Check in order: air unit powered from the battery; TX/RX crossed on the TELEM port; MAVLink enabled on that port; the handset's radio port (`radio_loopback_test.py`); the air unit's baud (`find_air_baud.py`; H12: `SER_TEL2_BAUD` = **2000000**). |
| A bridge is not found automatically | Both devices on the same network and subnet? Some routers block broadcasts ("AP/client isolation"). Add the address by hand (app: "Wi-Fi bridge address"; GCS: Settings → Links). |
| Battery always **0 %** | `BAT1_V_CHARGED` / `BAT1_V_EMPTY` set per pack instead of **per cell** (use 4.05 / 3.6). |
| Some parameters missing (e.g. `MAV_1_CONFIG`) | Type the exact name in Params → "Read … from vehicle"; Load again. Lossy Wi-Fi causes it, the radio does not. |
| Pixhawk not found on the Orin (no `/dev/ttyACM0`) | Use an Orin **USB-A** port, not USB-C (device mode on the devkit). `ls /dev/serial/by-id/`. |
| Wi-Fi chip slow / flapping | 2.4 GHz congestion or power saving — see [Latency](#latency-and-responsiveness). The GCS falls back to the radio automatically. |
| Attitude display does not move, "ekf2 missing data", "Compasses inconsistent" | The estimator is not running: calibrate the compass (Setup → Calibration) with the external compass orientation set correctly, reboot the Pixhawk. The map then shows the estimated position instead of the dimmed raw-GPS one. |
| App: "Radio bridge not running" on the H12 | Termux not allowed: `allow-external-apps = true` in `~/.termux/termux.properties`, allow the app's Termux permission, or start it once in Termux: `bash ~/DualLink-GCS/bridge/android/boot_radio_bridge.sh`. |
| App on a phone: "No drone Wi-Fi bridge reachable" | Phone not on the companion's network, or wrong address: "Wi-Fi bridge address" on the start screen. |
| Link chip **link error** | Tap it: Settings → Links shows the bridge's message (missing or busy serial port, …). |
| `--probe` finds nothing on the H12 | Close other apps that use the radio port. Ports are probed at all common bauds including 4 Mbaud. |

## Bridge reference

```
python3 bridge/duallink_bridge.py --link NAME=SOURCE [--link ...] [options]

SOURCE   serial:DEVICE:BAUD | serial:DEVICE:0 (any baud) | serial:auto (any port, any baud) | serial:auto:BAUD
         udpin:HOST:PORT | udpout:HOST:PORT | tcp:HOST:PORT
--probe                 scan serial ports (CRC-checked heartbeats) and MAVLink UDP ports, then exit
--forward NAME=udpout:HOST:PORT   share a link with other local software (router)
--name NAME             bridge name shown in the GCS        --port 8765   HTTP/WebSocket port
--host 0.0.0.0          listen address                     --key SECRET  require ?key= on WebSockets
--tile-cache DIR|off    map tile cache (~/.cache/duallink/tiles)   --no-tile-fetch   cache only
--tile-source NAME=URL  add/override a tile source         --tiles DIR   offline tile sets
--no-discovery          do not announce / find bridges    --discovery-port 8765   UDP discovery port
-v                      verbose logging
```
HTTP endpoints: `/` (GCS), `/api/bridge` (status JSON incl. `id` and discovered `peers`), `/link/NAME` (WebSocket),
`/api/param_metadata?link=NAME` (the vehicle's parameter metadata; 202 while it is being read),
`/tiles/@SOURCE/z/x/y`, `/api/tiles/prefetch`.

Security: anyone who can reach a bridge can command the vehicle. Use WPA2 Wi-Fi
and `--key` (`setup_companion.sh --key`, `KEY=` in `radio.conf`).

## Development and tests

```bash
pip install pytest playwright pymavlink websockets pyserial
python3 -m pytest -q          # 76 tests; the SITL/UI tests need PX4 SITL and Chrome
```

| Suite | Covers |
|---|---|
| `test_codec.py` | MAVLink encode/decode vs pymavlink (276 messages), chunked/garbage/corrupt input |
| `test_bridge.py` | framing, serial (pty) both ways, probe, `serial:auto` (port + baud, cached), discovery between bridges, UDP router, key auth, HTTP/gzip, tile cache, serial latency |
| `test_core_sitl.py` | PX4 SITL with two links: discovery, RTT/loss, parameters, missions, modes, arm/takeoff, failover in flight |
| `test_ui_sitl.py` | headless Chrome operator flow, every Setup tab, 640×360 handset layout |
| `test_web_compat.py` | every script parses as ES2018 (Chrome 66) |

Layout:
```
web/          the GCS: index.html, css/, js/{lib,mavlink,core,ui,views}, vendor/leaflet, metadata/
bridge/       duallink_bridge.py; android/ (handset: Termux setup, boot script, radio.conf,
              handsets.conf presets, radio_loopback_test.py); systemd/
android-app/  the Android app (Java, WebView): src/, AndroidManifest.xml, build.sh, DualLink-GCS.apk
scripts/      setup_companion.sh (companion service + Wi-Fi), run_sitl_demo.sh
tools/        find_air_baud.py (air-unit baud finder), gen_mavlink_defs.py + MAVLink XML
tests/        see above
docs/         user_guide.md, dual_link.md, architecture.md, testing.md
```

## Verified

* **Real hardware:** Pixhawk 6X (PX4 1.17) + Jetson Orin Nano + Skydroid H12:
  Wi-Fi link (USB), radio link (TELEM2 @ 2 Mbaud ↔ H12 `/dev/ttyHS0` @ 4 Mbaud),
  both at once in the app with automatic switching, full parameter download and
  writes, battery configuration, map with GPS position, autostart after reboot.
* **PX4 SITL** (two MAVLink instances as two links) in headless Chrome: dual-link
  discovery, parameters (PX4 bytewise ints), mission/fence/rally round trips,
  modes, arm, takeoff, go-to, **Wi-Fi bridge killed in flight → failover to
  radio → RTL and landing over radio → switch back**.
* **Chrome 66** (H12): all scripts parse as ES2018; no newer APIs or CSS.

Not yet flown: a full outdoor flight on the reference build (the estimator must
be running first), and ArduPilot hardware (the plugin follows ArduPilot's
documented behaviour; only PX4 was run).
