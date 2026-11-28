# User guide

## Toolbar
Flight mode (tap to change), armed state, **one chip per link** (Wi-Fi/radio
icon, round-trip time, quality bars, underline = active link), GPS, battery,
RC, flight time and messages (bell; count of warnings). Tap a link chip to open
Settings → Links.

## Fly
* **Actions** (left): Arm/Disarm, Takeoff, Land, RTL, Hold (Pause during a
  mission), Mission/Resume, **Go to** (then tap the map), Altitude, Center,
  **Kill**. Each opens a slide-to-confirm panel explaining what will happen.
  Drag the knob to the end to execute. Kill needs the word KILL typed: motors
  stop immediately and the aircraft falls.
* The result always comes from the vehicle: "accepted by vehicle", or the
  reason it refused (e.g. DENIED, TEMPORARILY_REJECTED, NO_ACK).
* **Telemetry** (right): tap *Edit* to choose values. **PFD** (bottom):
  horizon, speed and altitude tapes, heading, vertical speed.
* The mission on the vehicle is drawn with completed (green) and current
  (orange) items. Vehicle messages appear bottom right; errors also pop up.

## Plan
* **Waypoint**: tap the map to add, inserted after the selected item. The
  first waypoint also adds a Takeoff. Drag markers to move them. Tap an item in
  the list to edit command, altitude frame and parameters. *Add item* inserts
  non-navigation commands (speed change, camera, ROI, gimbal, delay, jump, ...).
  *Other command…* lists every MAVLink command.
* **Survey**: tap the area's corners, then tap the first corner again. Choose
  the camera, altitude, overlaps, angle (empty = best), turnaround and photo
  mode. GSD, footprint, spacing, photo count and time update live. Drag
  corners, tap mid-points to add corners, right-click a corner to remove it.
* **Fence / Fence ○**: polygon or circle, inclusion or exclusion. **Rally**:
  alternative landing points.
* **Upload** sends mission, fence and rally (each confirmed by the vehicle).
  **Download** and **Clear vehicle** do the reverse. **Open/.plan/.waypoints**
  for files. *List* hides the side panel on small screens.

## Setup
Summary (health, navigation, battery, EKF), Calibration, Radio, Flight modes,
Power, Safety, Motors (remove props!), Sensors (live graphs), Outputs. Values
are written to the vehicle as soon as you change a field. "saved" appears only
after the vehicle echoes the new value.

## Params
*Load from vehicle*, pick a group or search, tap a row to edit. ⚠ marks
flight-critical parameters; a yellow bar marks values changed from default.
*Save file* / *Load / compare file* use the QGC .params format. *Metadata…*
loads descriptions matching your firmware.

## Analyze
MAVLink inspector (choose the link, tick fields to plot), Plot, Link
statistics, Console (PX4 nsh shell), Onboard logs (download .ulg/.bin; slow
over radio), Telemetry log (.tlog recording).

## Settings
Links: add bridges (`host:port`), enable/disable links, priority, kind,
per-link stream profile, preferred link, failover. General: theme (**Sunlight**
for outdoor screens), units, GCS id. Map: offline tile sets from bridges or an
online URL.
