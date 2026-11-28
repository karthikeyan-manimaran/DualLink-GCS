/* Firmware plugins: PX4 and ArduPilot (Copter / Plane / Rover). They encode
 * flight modes and implement guided actions with each stack's semantics. */
'use strict';
(function () {
  var C = MAV.C, NaN_ = NaN;

  /* ------------------------------------------------------------ PX4 */
  var PX4_MODES = {
    'Manual': [1, 0], 'Altitude': [2, 0], 'Position': [3, 0], 'Orbit': [3, 1], 'Acro': [5, 0],
    'Offboard': [6, 0], 'Stabilized': [7, 0], 'Ready': [4, 1], 'Takeoff': [4, 2], 'Hold': [4, 3],
    'Mission': [4, 4], 'Return': [4, 5], 'Land': [4, 6], 'Follow Me': [4, 8], 'Precision Land': [4, 9],
    'Termination': [10, 0]
  };
  var PX4 = {
    name: 'PX4', bytewiseParams: true, shell: true,
    selectableModes: ['Manual', 'Stabilized', 'Acro', 'Altitude', 'Position', 'Hold', 'Mission', 'Return', 'Land', 'Takeoff', 'Offboard'],
    modeName: function (hb) {
      var main = (hb.custom_mode >> 16) & 0xff, sub = (hb.custom_mode >> 24) & 0xff;
      if (main !== 4 && main !== 3) sub = 0;
      var keys = Object.keys(PX4_MODES);
      for (var i = 0; i < keys.length; i++) if (PX4_MODES[keys[i]][0] === main && PX4_MODES[keys[i]][1] === sub) return keys[i];
      return 'PX4 ' + main + '.' + sub;
    },
    setMode: function (v, name) {
      var m = PX4_MODES[name];
      if (!m) return Promise.resolve({ ok: false, resultName: 'UNKNOWN_MODE' });
      return v.cmd.send(C.MAV_CMD_DO_SET_MODE, [1, m[0], m[1]]);
    },
    takeoff: function (v, alt) {
      if (!v.s.home) return Promise.resolve({ ok: false, resultName: 'NO_HOME', detail: 'home position not set' });
      return v.cmd.send(C.MAV_CMD_NAV_TAKEOFF, [NaN_, 0, 0, NaN_, NaN_, NaN_, v.s.home.alt + alt]);
    },
    land: function (v) { return PX4.setMode(v, 'Land'); },
    rtl: function (v) { return PX4.setMode(v, 'Return'); },
    hold: function (v) { return PX4.setMode(v, 'Hold'); },
    missionStart: function (v) { return v.cmd.send(C.MAV_CMD_MISSION_START, [0, 0]); },
    missionPause: function (v) { return PX4.setMode(v, 'Hold'); },
    missionResume: function (v) { return PX4.setMode(v, 'Mission'); },
    gotoLocation: function (v, lat, lon, altRel) {
      var amsl = (v.s.home ? v.s.home.alt : 0) + altRel;
      return v.cmd.send(C.MAV_CMD_DO_REPOSITION, [-1, 1, 0, NaN_, Math.round(lat * 1e7), Math.round(lon * 1e7), amsl],
                        { int: true, frame: C.MAV_FRAME_GLOBAL });
    },
    changeAltitude: function (v, altRel) { return PX4.gotoLocation(v, v.s.lat, v.s.lon, altRel); },
    motorTest: function (v, motor, pct, sec) {          // PX4 >= 1.14 actuator test, motors are functions 101..108
      return v.cmd.send(C.MAV_CMD_ACTUATOR_TEST, [pct / 100, sec, 0, 0, 100 + motor, 0, 0]);
    },
    calibrate: {
      gyro: [1, 0, 0, 0, 0, 0, 0], mag: [0, 1, 0, 0, 0, 0, 0], baro: [0, 0, 1, 0, 0, 0, 0],
      accel: [0, 0, 0, 0, 1, 0, 0], level: [0, 0, 0, 0, 2, 0, 0], airspeed: [0, 0, 0, 0, 0, 1, 0],
      esc: [0, 0, 0, 0, 0, 0, 1]
    },
    flightModeParams: { channel: 'RC_MAP_FLTMODE', slots: ['COM_FLTMODE1', 'COM_FLTMODE2', 'COM_FLTMODE3', 'COM_FLTMODE4', 'COM_FLTMODE5', 'COM_FLTMODE6'] },
    armed: function (hb) { return (hb.base_mode & 128) !== 0; }
  };

  /* ------------------------------------------------------------ ArduPilot */
  var AP_MODES = {
    copter: { 0: 'Stabilize', 1: 'Acro', 2: 'AltHold', 3: 'Auto', 4: 'Guided', 5: 'Loiter', 6: 'RTL', 7: 'Circle', 9: 'Land',
              11: 'Drift', 13: 'Sport', 14: 'Flip', 15: 'AutoTune', 16: 'PosHold', 17: 'Brake', 18: 'Throw',
              20: 'Guided NoGPS', 21: 'Smart RTL', 22: 'FlowHold', 23: 'Follow', 24: 'ZigZag', 27: 'Auto RTL' },
    plane: { 0: 'Manual', 1: 'Circle', 2: 'Stabilize', 3: 'Training', 4: 'Acro', 5: 'FBWA', 6: 'FBWB', 7: 'Cruise',
             8: 'AutoTune', 10: 'Auto', 11: 'RTL', 12: 'Loiter', 13: 'Takeoff', 15: 'Guided', 17: 'QStabilize',
             18: 'QHover', 19: 'QLoiter', 20: 'QLand', 21: 'QRTL', 22: 'QAutoTune', 23: 'QAcro', 24: 'Thermal' },
    rover: { 0: 'Manual', 1: 'Acro', 3: 'Steering', 4: 'Hold', 5: 'Loiter', 6: 'Follow', 7: 'Simple', 10: 'Auto',
             11: 'RTL', 12: 'Smart RTL', 15: 'Guided' }
  };
  function apClass(type) {
    if ([1, 16, 19, 20, 21, 22, 23, 24, 25].indexOf(type) >= 0) return 'plane';
    if ([10, 11].indexOf(type) >= 0) return 'rover';
    return 'copter';
  }
  function apNum(v, name) {
    var t = AP_MODES[apClass(v.s.type)];
    var ks = Object.keys(t);
    for (var i = 0; i < ks.length; i++) if (t[ks[i]] === name) return +ks[i];
    return null;
  }
  var AP = {
    name: 'ArduPilot', bytewiseParams: false, shell: false,
    get selectableModes() { return null; },             // computed per vehicle class
    modesFor: function (v) {
      var t = AP_MODES[apClass(v.s.type)];
      return Object.keys(t).map(function (k) { return t[k]; });
    },
    modeName: function (hb) {
      var t = AP_MODES[apClass(hb.type)];
      return t[hb.custom_mode] || ('Mode ' + hb.custom_mode);
    },
    setMode: function (v, name) {
      var n = apNum(v, name);
      if (n === null) return Promise.resolve({ ok: false, resultName: 'UNKNOWN_MODE' });
      return v.cmd.send(C.MAV_CMD_DO_SET_MODE, [1, n, 0]);
    },
    takeoff: function (v, alt) {
      return AP.setMode(v, apClass(v.s.type) === 'plane' ? 'Takeoff' : 'Guided').then(function (r) {
        if (!r.ok) return r;
        return v.cmd.send(C.MAV_CMD_NAV_TAKEOFF, [0, 0, 0, NaN_, 0, 0, alt]);
      });
    },
    land: function (v) { return AP.setMode(v, apClass(v.s.type) === 'plane' ? 'QLand' : 'Land'); },
    rtl: function (v) { return AP.setMode(v, 'RTL'); },
    hold: function (v) { return AP.setMode(v, apClass(v.s.type) === 'copter' ? 'Brake' : (apClass(v.s.type) === 'rover' ? 'Hold' : 'Loiter')); },
    missionStart: function (v) {
      return AP.setMode(v, 'Auto').then(function (r) { return r.ok ? v.cmd.send(C.MAV_CMD_MISSION_START, [0, 0]) : r; });
    },
    missionPause: function (v) { return AP.hold(v); },
    missionResume: function (v) { return AP.setMode(v, 'Auto'); },
    gotoLocation: function (v, lat, lon, altRel) {
      return AP.setMode(v, 'Guided').then(function (r) {
        if (!r.ok) return r;
        return v.cmd.send(C.MAV_CMD_DO_REPOSITION, [-1, 0, 0, NaN_, Math.round(lat * 1e7), Math.round(lon * 1e7), altRel],
                          { int: true, frame: C.MAV_FRAME_GLOBAL_RELATIVE_ALT_INT });
      });
    },
    changeAltitude: function (v, altRel) { return AP.gotoLocation(v, v.s.lat, v.s.lon, altRel); },
    motorTest: function (v, motor, pct, sec) {
      return v.cmd.send(C.MAV_CMD_DO_MOTOR_TEST, [motor, 0, pct, sec, 0, 0, 0]);
    },
    calibrate: { gyro: [1, 0, 0, 0, 0, 0, 0], baro: [0, 0, 1, 0, 0, 0, 0], accel: [0, 0, 0, 0, 1, 0, 0], level: [0, 0, 0, 0, 2, 0, 0] },
    flightModeParams: { channel: 'FLTMODE_CH', slots: ['FLTMODE1', 'FLTMODE2', 'FLTMODE3', 'FLTMODE4', 'FLTMODE5', 'FLTMODE6'] },
    armed: function (hb) { return (hb.base_mode & 128) !== 0; }
  };

  var GENERIC = {
    name: 'Generic', bytewiseParams: false, shell: false, selectableModes: [],
    modeName: function (hb) { return 'custom ' + hb.custom_mode; },
    setMode: function () { return Promise.resolve({ ok: false, resultName: 'UNSUPPORTED' }); },
    armed: function (hb) { return (hb.base_mode & 128) !== 0; },
    calibrate: {}
  };
  ['takeoff', 'land', 'rtl', 'hold', 'missionStart', 'missionPause', 'missionResume', 'gotoLocation', 'changeAltitude', 'motorTest']
    .forEach(function (k) { GENERIC[k] = function () { return Promise.resolve({ ok: false, resultName: 'UNSUPPORTED' }); }; });

  GCS.core.firmwareFor = function (autopilot) {
    if (autopilot === 12) return PX4;
    if (autopilot === 3) return AP;
    return GENERIC;
  };
  GCS.core.apClass = apClass;
})();
