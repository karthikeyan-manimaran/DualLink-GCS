# Architecture

## Principles
* **The browser speaks MAVLink.** Bridges are dumb byte relays, so any number
  of links of any kind can be combined, and the GCS behaves the same over all
  of them.
* **Nothing is shown as done until the vehicle confirms it:** COMMAND_ACK
  result, PARAM_VALUE echo, MISSION_ACK, and HEARTBEAT showing the new mode or
  arm state.
* **Plain ES2018, classic scripts, no build step.** Runs on Chrome 66, is easy
  to read and patch, and is served by any static server.

## Web app (`web/js`)
| Layer | Files | Role |
|---|---|---|
| lib | `util.js`, `icons.js` | DOM helper `GCS.h`, events, settings (localStorage), formatting, geodesy, SVG icons |
| mavlink | `defs.js` (generated), `codec.js` | parser (v1/v2, CRC_EXTRA, signing skip, truncation, resync), decode/encode, enums |
| core | `link.js` | one WebSocket link: parser, per-link seq, health (heartbeat, loss, TIMESYNC RTT, RSSI), rates |
| | `linkmanager.js` | bridge discovery, primary selection and failover, heartbeats on all links, send |
| | `firmware.js` | PX4 / ArduPilot plugins: modes, guided actions, calibration, motor test, param encoding |
| | `vehicle.js` | vehicle state from messages, events, convenience actions |
| | `command.js` | COMMAND_LONG/INT with ACK, retries, IN_PROGRESS, link-aware timeouts |
| | `params.js` | parameter protocol, metadata (PX4 json / ArduPilot pdef), .params files |
| | `mission.js` | mission/fence/rally protocol, ArduPilot home item |
| | `logs.js` | LOG_* download with gap filling, SERIAL_CONTROL shell, .tlog recorder |
| ui | `components.js` | toast, modal, slide-to-confirm, tabs, chart, meter |
| | `map.js`, `hud.js`, `toolbar.js` | Leaflet map, PFD, status bar |
| views | `fly`, `plan` (+`survey`, `planfile`), `setup`, `params`, `analyze`, `settings` | screens |

## Bridge (`bridge/duallink_bridge.py`)
* asyncio + `websockets` (HTTP served through `process_request`).
* Sources: `serial:DEV:BAUD` (incl. `serial:auto:BAUD` probing),
  `udpin:`, `udpout:`, `tcp:`. Reconnects automatically.
* `FrameSplitter` cuts the byte stream at MAVLink frame boundaries without
  dropping bytes. That is needed for UDP forwarding and vehicle-heartbeat
  detection.
* `/link/<name>` is a WebSocket. Binary frames are raw MAVLink, fanned out to
  every client, and client frames are written to the link.
* `/api/bridge` returns link status (connected, error, vehicle, rates). The GCS
  shows bridge-side errors, such as a missing serial port or a UDP port in use.
* Static files gzip-compressed, `/tiles/<set>/{z}/{x}/{y}`, optional `--key`.

## Regenerating MAVLink definitions
`python3 tools/gen_mavlink_defs.py` reads `tools/mavlink_xml/` (development +
ardupilotmega dialects) with pymavlink's parser and writes
`web/js/mavlink/defs.js`. Replace the XML files to follow a newer MAVLink.
