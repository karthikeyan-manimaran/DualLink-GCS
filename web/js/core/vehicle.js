/* Vehicle state, built only from received MAVLink (primary link).
 * Emits: 'update' (<= 10 Hz), 'connected', 'lost', 'armed', 'mode', 'statustext',
 *        'home', 'mission_current', 'reached', 'msg' (every message). */
'use strict';
(function () {
  var GPS_FIX = { 0: 'No GPS', 1: 'No fix', 2: '2D', 3: '3D', 4: 'DGPS', 5: 'RTK float', 6: 'RTK fixed', 7: 'Static', 8: 'PPP' };
  var SEV = ['EMERGENCY', 'ALERT', 'CRITICAL', 'ERROR', 'WARNING', 'NOTICE', 'INFO', 'DEBUG'];
  var LANDED = { 0: 'Unknown', 1: 'On ground', 2: 'In air', 3: 'Taking off', 4: 'Landing' };

  function Vehicle() {
    GCS.Emitter.call(this);
    this.sysid = null; this.compid = 1;
    this.fw = GCS.core.firmwareFor(-1);
    this.s = {};
    this.messages = [];
    this.trail = [];
    this.lastHb = 0;
    this.armedAt = null; this.flightAccum = 0;
    this.cmd = new GCS.core.CommandSender(this);
    this.params = new GCS.core.ParamManager(this);
    this.mission = new GCS.core.MissionManager(this);
    this.logs = new GCS.core.LogManager(this);
    this.shell = new GCS.core.Shell(this);
    var self = this;
    GCS.links.on('message', function (m) { self._on(m); });
    setInterval(function () { self._watch(); }, 500);
    // 'update' fires on the next animation frame after new data (at most ~30 Hz),
    // instead of on a fixed 100 ms tick that added up to 100 ms of display lag.
    this._dirty = false;
    this._lastEmit = 0;
    this._queued = false;
    var emit = function () {
      self._queued = false;
      if (!self._dirty) return;
      self._dirty = false;
      self._lastEmit = performance.now();
      self.emit('update', self.s);
    };
    this._schedule = function () {
      if (self._queued) return;
      self._queued = true;
      var wait = 33 - (performance.now() - self._lastEmit);
      if (wait > 0) setTimeout(function () { requestAnimationFrame(emit); }, wait);
      else requestAnimationFrame(emit);
    };
    // background tabs get no animation frames: keep a slow fallback
    setInterval(function () { if (self._dirty && document.hidden) emit(); }, 500);
  }
  Vehicle.prototype = Object.create(GCS.Emitter.prototype);

  Vehicle.prototype.connected = function () { return this.sysid !== null && performance.now() - this.lastHb < 3000; };

  Vehicle.prototype._watch = function () {
    if (this.sysid !== null && this._wasConnected && !this.connected()) {
      this._wasConnected = false;
      this.emit('lost');
    }
  };

  Vehicle.prototype._on = function (m) {
    var s = this.s, n = m._name;
    if (n === 'HEARTBEAT') {
      if (m.autopilot === 8 || m.type === 6 || m.type === 18 || m.type === 26) return;   // GCS / companions / gimbals
      if (this.sysid === null) { this.sysid = m._sysid; this.compid = m._compid; }
      if (m._sysid !== this.sysid || m._compid !== this.compid) return;
      this.lastHb = performance.now();
      if (!this._wasConnected) {
        this._wasConnected = true;
        this.fw = GCS.core.firmwareFor(m.autopilot);
        s.autopilot = m.autopilot; s.type = m.type;
        this.emit('connected');
        this._onConnect();
      }
      var armed = this.fw.armed(m), mode = this.fw.modeName(m);
      if (s.armed !== undefined && armed !== s.armed) {
        if (armed) this.armedAt = performance.now();
        else if (this.armedAt) { this.flightAccum += (performance.now() - this.armedAt) / 1000; this.armedAt = null; }
        this.emit('armed', armed);
      } else if (s.armed === undefined && armed) this.armedAt = performance.now();
      if (s.mode !== undefined && mode !== s.mode) this.emit('mode', mode, s.mode);
      s.armed = armed; s.mode = mode; s.type = m.type; s.custom_mode = m.custom_mode;
      s.system_status = MAV.enumName('MAV_STATE', m.system_status).replace('MAV_STATE_', '');
    } else if (m._sysid !== this.sysid) {
      return;
    } else if (n === 'SYS_STATUS') {
      s.battery_v = m.voltage_battery === 65535 ? null : m.voltage_battery / 1000;
      s.battery_a = m.current_battery < 0 ? null : m.current_battery / 100;
      s.battery_pct = m.battery_remaining < 0 ? null : m.battery_remaining;
      s.sensors = { present: m.onboard_control_sensors_present, enabled: m.onboard_control_sensors_enabled,
                    health: m.onboard_control_sensors_health };
      s.load = m.load / 10;
      s.drop_rate = m.drop_rate_comm / 100;
    } else if (n === 'BATTERY_STATUS') {
      var cells = m.voltages.filter(function (c) { return c !== 65535 && c !== 0; });
      s.cells = cells.map(function (c) { return c / 1000; });
      s.battery_mah = m.current_consumed < 0 ? null : m.current_consumed;
      s.battery_time = m.time_remaining || null;
      if (s.battery_pct === null || s.battery_pct === undefined) s.battery_pct = m.battery_remaining < 0 ? null : m.battery_remaining;
    } else if (n === 'GPS_RAW_INT') {
      s.gps_fix = m.fix_type; s.gps_fix_name = GPS_FIX[m.fix_type] || String(m.fix_type);
      s.satellites = m.satellites_visible === 255 ? null : m.satellites_visible;
      s.hdop = m.eph === 65535 ? null : m.eph / 100;
      s.vdop = m.epv === 65535 ? null : m.epv / 100;
      s.gps_h_acc = m.h_acc ? m.h_acc / 1000 : null;
      s.gps_alt = m.alt / 1000;
      // No estimator position (EKF not running/converged): show the raw GPS fix
      // on the map so the operator still sees where the vehicle is.
      if (m.fix_type >= 2 && (m.lat || m.lon) && !(this._gpiT && performance.now() - this._gpiT < 3000)) {
        s.lat = m.lat / 1e7; s.lon = m.lon / 1e7; s.pos_src = 'gps';
        if (s.home) s.dist_home = GCS.geo.distance([s.lat, s.lon], [s.home.lat, s.home.lon]);
      }
    } else if (n === 'GPS2_RAW') {
      s.gps2_fix = m.fix_type; s.gps2_sats = m.satellites_visible;
    } else if (n === 'GLOBAL_POSITION_INT' && !m.lat && !m.lon && s.pos_src === 'gps') {
      // no valid estimate yet (zeros): keep showing the raw GPS position
    } else if (n === 'GLOBAL_POSITION_INT') {
      this._gpiT = performance.now(); s.pos_src = 'ekf';
      s.lat = m.lat / 1e7; s.lon = m.lon / 1e7; s.alt_msl = m.alt / 1000; s.rel_alt = m.relative_alt / 1000;
      s.vn = m.vx / 100; s.ve = m.vy / 100; s.vd = m.vz / 100;
      s.heading = m.hdg === 65535 ? s.yaw : m.hdg / 100;
      if (s.lat || s.lon) {
        var last = this.trail[this.trail.length - 1];
        if (!last || Math.abs(last[0] - s.lat) + Math.abs(last[1] - s.lon) > 5e-6) {
          this.trail.push([s.lat, s.lon]);
          if (this.trail.length > 5000) this.trail.splice(0, 1000);
        }
        if (s.home) s.dist_home = GCS.geo.distance([s.lat, s.lon], [s.home.lat, s.home.lon]);
      }
    } else if (n === 'ATTITUDE') {
      s.roll = m.roll * 57.2957795; s.pitch = m.pitch * 57.2957795; s.yaw = (m.yaw * 57.2957795 + 360) % 360;
      s.rollspeed = m.rollspeed; s.pitchspeed = m.pitchspeed; s.yawspeed = m.yawspeed;
    } else if (n === 'VFR_HUD') {
      s.airspeed = m.airspeed; s.groundspeed = m.groundspeed; s.throttle = m.throttle; s.climb = m.climb;
      if (s.heading === undefined) s.heading = m.heading;
    } else if (n === 'HOME_POSITION') {
      var h = { lat: m.latitude / 1e7, lon: m.longitude / 1e7, alt: m.altitude / 1000 };
      var changed = !s.home || s.home.lat !== h.lat || s.home.lon !== h.lon;
      s.home = h;
      if (changed) this.emit('home', h);
    } else if (n === 'EXTENDED_SYS_STATE') {
      s.landed = LANDED[m.landed_state] || String(m.landed_state);
      s.landed_state = m.landed_state;
    } else if (n === 'MISSION_CURRENT') {
      if (s.mission_seq !== m.seq) this.emit('mission_current', m.seq);
      s.mission_seq = m.seq;
      s.mission_total = m.total === 65535 ? null : m.total;
      s.mission_state = m.mission_state;
    } else if (n === 'MISSION_ITEM_REACHED') {
      s.reached = m.seq;
      this.emit('reached', m.seq);
    } else if (n === 'NAV_CONTROLLER_OUTPUT') {
      s.wp_dist = m.wp_dist; s.alt_error = m.alt_error; s.xtrack_error = m.xtrack_error; s.target_bearing = m.target_bearing;
    } else if (n === 'STATUSTEXT') {
      var rec = { t: Date.now(), severity: m.severity, sev: SEV[m.severity] || String(m.severity), text: m.text };
      this.messages.push(rec);
      if (this.messages.length > 500) this.messages.shift();
      this.emit('statustext', rec);
    } else if (n === 'RC_CHANNELS') {
      var ch = [];
      for (var i = 1; i <= 18; i++) ch.push(m['chan' + i + '_raw']);
      s.rc = ch.slice(0, Math.max(m.chancount, 8)); s.rc_count = m.chancount;
      s.rc_rssi = m.rssi === 255 ? null : m.rssi;
    } else if (n === 'SERVO_OUTPUT_RAW') {
      var out = [];
      for (var j = 1; j <= 16; j++) out.push(m['servo' + j + '_raw'] || 0);
      s.servo = out;
    } else if (n === 'VIBRATION') {
      s.vibe = [m.vibration_x, m.vibration_y, m.vibration_z]; s.clip = [m.clipping_0, m.clipping_1, m.clipping_2];
    } else if (n === 'ESTIMATOR_STATUS') {
      s.ekf_flags = m.flags; s.ekf = { vel: m.vel_ratio, pos_h: m.pos_horiz_ratio, pos_v: m.pos_vert_ratio,
                                       mag: m.mag_ratio, hagl: m.hagl_ratio, tas: m.tas_ratio };
    } else if (n === 'AUTOPILOT_VERSION') {
      var v = m.flight_sw_version;
      s.fw_version = ((v >> 24) & 0xff) + '.' + ((v >> 16) & 0xff) + '.' + ((v >> 8) & 0xff);
      s.fw_type = MAV.enumName('FIRMWARE_VERSION_TYPE', v & 0xff).replace('FIRMWARE_VERSION_TYPE_', '');
      s.capabilities = m.capabilities;
      s.uid = m.uid;
    } else if (n === 'SCALED_PRESSURE') {
      s.press = m.press_abs; s.temp = m.temperature / 100;
    } else if (n === 'WIND_COV' || n === 'WIND') {
      s.wind_speed = n === 'WIND' ? m.speed : Math.hypot(m.wind_x, m.wind_y);
      s.wind_dir = n === 'WIND' ? m.direction : (Math.atan2(-m.wind_y, -m.wind_x) * 57.3 + 360) % 360;
    } else if (n === 'DISTANCE_SENSOR') {
      s.rangefinder = m.current_distance / 100;
    }
    this._dirty = true;
    this._schedule();
    this.emit('msg', m);
  };

  Vehicle.prototype._onConnect = function () {
    var self = this;
    // ask for version + home; stream rates are left to the vehicle / per-link profile
    this.cmd.send(MAV.C.MAV_CMD_REQUEST_MESSAGE, [148, 0, 0, 0, 0, 0, 0], { retries: 2 });
    this.cmd.send(MAV.C.MAV_CMD_REQUEST_MESSAGE, [242, 0, 0, 0, 0, 0, 0], { retries: 2 });
    setTimeout(function () { GCS.bus.emit('vehicle-ready', self); }, 500);
  };

  Vehicle.prototype.flightTime = function () {
    return this.flightAccum + (this.armedAt ? (performance.now() - this.armedAt) / 1000 : 0);
  };

  /* Health: list of {name, ok} for sensors present & enabled */
  Vehicle.prototype.health = function () {
    var sn = this.s.sensors;
    if (!sn) return [];
    return MAV.bits('MAV_SYS_STATUS_SENSOR', sn.present).filter(function (b) {
      return (sn.enabled & MAV.C[b]) !== 0;
    }).map(function (b) {
      return { name: b.replace('MAV_SYS_STATUS_SENSOR_', '').replace('MAV_SYS_STATUS_', '').replace(/_/g, ' '),
               ok: (sn.health & MAV.C[b]) !== 0 };
    });
  };

  /* convenience wrappers with firmware semantics */
  ['takeoff', 'land', 'rtl', 'hold', 'missionStart', 'missionPause', 'missionResume', 'gotoLocation', 'changeAltitude', 'motorTest']
    .forEach(function (k) {
      Vehicle.prototype[k] = function () {
        var a = [this].concat(Array.prototype.slice.call(arguments));
        return this.fw[k].apply(this.fw, a);
      };
    });
  Vehicle.prototype.setMode = function (name) { return this.fw.setMode(this, name); };
  Vehicle.prototype.modes = function () {
    return this.fw.modesFor ? this.fw.modesFor(this) : (this.fw.selectableModes || []);
  };
  Vehicle.prototype.arm = function (on, force) {
    return this.cmd.send(MAV.C.MAV_CMD_COMPONENT_ARM_DISARM, [on ? 1 : 0, force ? 21196 : 0]);
  };
  Vehicle.prototype.reboot = function () {
    return this.cmd.send(MAV.C.MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN, [1, 0, 0, 0, 0, 0, 0], { retries: 1 });
  };
  Vehicle.prototype.setCurrentItem = function (seq) {
    return this.cmd.send(MAV.C.MAV_CMD_DO_SET_MISSION_CURRENT, [seq]);
  };
  Vehicle.prototype.setMessageInterval = function (msgName, hz) {
    var def = MAV.BYNAME[msgName];
    if (!def) return Promise.resolve({ ok: false });
    // hz > 0: rate; 0: back to the autopilot's default; < 0: stop the message
    return this.cmd.send(MAV.C.MAV_CMD_SET_MESSAGE_INTERVAL, [def.id, hz < 0 ? -1 : hz === 0 ? 0 : Math.round(1e6 / hz)], { retries: 1 });
  };

  GCS.core.Vehicle = Vehicle;
  GCS.core.GPS_FIX = GPS_FIX;
})();
