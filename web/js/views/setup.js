/* SETUP view (Betaflight-style tabs): summary, calibration, radio, flight modes,
 * power, safety, motors, live sensors, outputs. All values are the vehicle's. */
'use strict';
(function () {
  var h = GCS.h;
  var S = GCS.views.setup = {};
  var root, pane, offs = [], timers = [], charts = [], restoreRates = [];

  var TABS = [
    { id: 'summary', label: 'Summary', icon: 'info' }, { id: 'calibration', label: 'Calibration', icon: 'compass' },
    { id: 'radio', label: 'Radio', icon: 'rc' }, { id: 'modes', label: 'Flight modes', icon: 'fly' },
    { id: 'power', label: 'Power', icon: 'battery' }, { id: 'safety', label: 'Safety', icon: 'shield' },
    { id: 'motors', label: 'Motors', icon: 'motor' }, { id: 'sensors', label: 'Sensors', icon: 'analyze' },
    { id: 'outputs', label: 'Outputs', icon: 'setup' }
  ];

  S.mount = function (host) {
    root = host;
    var page = h('div', { class: 'page' });
    pane = h('div', { style: { marginTop: '14px' } });
    page.appendChild(GCS.tabs(TABS, show, (location.hash.split('/')[1]) || 'summary'));
    page.appendChild(pane);
    host.appendChild(page);
  };
  S.unmount = function () { cleanup(); root = null; };
  function cleanup() {
    offs.forEach(function (f) { f(); }); offs = [];
    timers.forEach(clearInterval); timers = [];
    charts.forEach(function (c) { c.destroy(); }); charts = [];
    restoreRates.forEach(function (release) { release(); }); restoreRates = [];   // back to the link's profile rate
    if (S._calOff) { S._calOff(); S._calOff = null; }
  }
  function show(id) {
    cleanup();
    GCS.clear(pane);
    if (!GCS.vehicle.connected() && id !== 'summary') {
      pane.appendChild(h('p', { class: 'dim' }, 'Connect to a vehicle to use this page.'));
      return;
    }
    ({ summary: summary, calibration: calibration, radio: radio, modes: modes, power: power, safety: safety,
       motors: motors, sensors: sensors, outputs: outputs })[id]();
  }
  function card(title, icon) {
    var c = h('div', { class: 'card' }, h('h3', null, icon ? GCS.icon(icon) : null, title));
    return c;
  }
  function every(ms, fn) { fn(); timers.push(setInterval(fn, ms)); }
  /* run fn on the next animation frame after a given message arrives (coalesced) */
  function onMsg(name, fn) {
    var queued = false;
    offs.push(GCS.vehicle.on('msg', function (m) {
      if (m._name !== name || queued) return;
      queued = true;
      requestAnimationFrame(function () { queued = false; if (root) fn(); });
    }));
  }
  function needParams(cb) {
    var P = GCS.vehicle.params;
    if (P.state === 'complete' || P.state === 'partial') return cb();
    var p = h('div', { class: 'card' }, h('p', null, 'Loading parameters from the vehicle…'), h('div', { class: 'progress' }, h('div')));
    pane.appendChild(p);
    var off = P.on('progress', function (n, t) { p.querySelector('.progress div').style.width = (t ? 100 * n / t : 5) + '%'; });
    P.fetchAll().then(function () { off(); p.remove(); cb(); });
  }

  /* parameter-bound control */
  function pctl(name, label) {
    var P = GCS.vehicle.params;
    if (!P.has(name)) {
      if (P.state !== 'partial') return null;               // the vehicle has no such parameter
      // the list download over a lossy link missed it: read it on demand
      var ph = GCS.field(label || name, h('small', { class: 'dim' }, 'reading…'));
      P.ensure(name).then(function (ok) {
        var f = ok ? pctl(name, label) : null;
        if (f && ph.parentNode) ph.parentNode.replaceChild(f, ph);
        else if (ph.parentNode) ph.parentNode.removeChild(ph);
      });
      return ph;
    }
    var md = P.meta[name] || {}, val = P.get(name);
    var input;
    if (md.values && !md.bitmask) {
      input = h('select', { class: 'input' }, md.values.map(function (o) { return h('option', { value: o.value, selected: +o.value === +val }, o.description); }));
      if (!md.values.some(function (o) { return +o.value === +val; })) input.appendChild(h('option', { value: val, selected: true }, String(val)));
    } else {
      input = h('input', { class: 'input num', type: 'number', step: 'any', value: P.isFloat(name) ? +Number(val).toPrecision(6) : val });
    }
    var status = h('small', { class: 'dim' }, md.units || '');
    input.onchange = function () {
      var x = parseFloat(input.value), err = P.validate(name, x);
      if (err) { status.textContent = err; status.className = 'bad'; return; }
      status.textContent = 'writing…'; status.className = 'dim';
      P.set(name, x).then(function (r) {
        status.textContent = r.ok ? 'saved' : (r.error || 'failed'); status.className = r.ok ? 'ok' : 'bad';
        if (!r.ok && r.value !== undefined) input.value = r.value;
      });
    };
    var f = GCS.field((label || md.short || name), h('span', { class: 'row' }, input, status));
    f.title = name + (md.long ? '\n' + md.long : '');
    return f;
  }
  function paramCard(title, icon, names) {
    var c = card(title, icon), n = 0;
    names.forEach(function (x) { var f = pctl(x[0], x[1]); if (f) { c.appendChild(f); n++; } });
    if (!n) c.appendChild(h('p', { class: 'dim' }, 'None of these parameters exist on this vehicle.'));
    return c;
  }

  /* ------------------------------------------------------------ summary */
  function summary() {
    var v = GCS.vehicle, cards = h('div', { class: 'cards' });
    var info = card('Vehicle', 'fly'), health = card('Sensor health', 'shield'), nav = card('Navigation', 'gps'), batt = card('Battery', 'battery');
    var ekf = card('Estimator', 'compass');
    cards.appendChild(info); cards.appendChild(health); cards.appendChild(nav); cards.appendChild(batt); cards.appendChild(ekf);
    pane.appendChild(cards);
    var kv = function (rows) { return h('div', { class: 'kv' }, rows.map(function (r) { return [h('span', null, r[0]), h('span', null, r[1])]; })); };
    every(1000, function () {
      var s = v.s;
      GCS.clear(info).appendChild(h('h3', null, GCS.icon('fly'), 'Vehicle'));
      info.appendChild(kv([['Connected', v.connected() ? 'yes' : 'no'], ['Firmware', v.fw.name + ' ' + (s.fw_version || '') + ' ' + (s.fw_type || '')],
        ['Type', MAV.enumName('MAV_TYPE', s.type).replace('MAV_TYPE_', '')], ['System id', v.sysid === null ? '--' : v.sysid],
        ['Mode', s.mode || '--'], ['State', s.system_status || '--'], ['Landed', s.landed || '--'],
        ['Primary link', GCS.links.primary ? GCS.links.primary.name : '--']]));
      if (v.connected()) info.appendChild(h('div', { class: 'row', style: { marginTop: '10px' } },
        h('button', { class: 'btn sm warnb', onclick: function () {
          GCS.confirm('Reboot vehicle', 'Reboot the autopilot now? Only on the ground.', 'Reboot', 'danger').then(function (ok) {
            if (ok) v.reboot().then(function (r) { GCS.result('Reboot', r); });
          });
        } }, GCS.icon('refresh'), 'Reboot autopilot')));
      GCS.clear(health).appendChild(h('h3', null, GCS.icon('shield'), 'Sensor health'));
      var hl = v.health();
      health.appendChild(hl.length ? h('div', { class: 'health' }, hl.map(function (x) { return h('div', { class: x.ok ? 'ok' : 'bad' }, (x.ok ? '✓ ' : '✗ ') + x.name); }))
        : h('p', { class: 'dim' }, 'No SYS_STATUS yet'));
      GCS.clear(nav).appendChild(h('h3', null, GCS.icon('gps'), 'Navigation'));
      nav.appendChild(kv([['GPS fix', s.gps_fix_name || '--'], ['Satellites', GCS.fmt(s.satellites)], ['HDOP', GCS.fmt(s.hdop, 2)],
        ['Position', s.lat ? s.lat.toFixed(7) + ', ' + s.lon.toFixed(7) : '--'], ['Altitude AMSL', GCS.alt(s.alt_msl)],
        ['Home', s.home ? s.home.lat.toFixed(6) + ', ' + s.home.lon.toFixed(6) : 'not set'], ['Distance home', GCS.dist(s.dist_home)]]));
      GCS.clear(batt).appendChild(h('h3', null, GCS.icon('battery'), 'Battery'));
      batt.appendChild(kv([['Voltage', GCS.fmt(s.battery_v, 2, 'V')], ['Current', GCS.fmt(s.battery_a, 1, 'A')],
        ['Remaining', GCS.fmt(s.battery_pct, 0, '%')], ['Consumed', GCS.fmt(s.battery_mah, 0, 'mAh')],
        ['Cells', s.cells && s.cells.length ? s.cells.map(function (c) { return c.toFixed(2); }).join(' ') : '--']]));
      GCS.clear(ekf).appendChild(h('h3', null, GCS.icon('compass'), 'Estimator test ratios (< 1 = good)'));
      var e = s.ekf;
      if (!e) ekf.appendChild(h('p', { class: 'dim' }, 'No ESTIMATOR_STATUS'));
      else ['vel', 'pos_h', 'pos_v', 'mag', 'hagl', 'tas'].forEach(function (k) {
        var m = GCS.meter(k, 0, 1.5);
        if (!isFinite(e[k])) { m.set(null); ekf.appendChild(m); return; }   // e.g. airspeed ratio on a multicopter
        m.set(e[k], e[k].toFixed(2));
        m.querySelector('.meter-fill').style.background = e[k] < 0.5 ? 'var(--ok)' : e[k] < 1 ? 'var(--warn)' : 'var(--bad)';
        ekf.appendChild(m);
      });
    });
  }

  /* ------------------------------------------------------------ calibration */
  function calibration() {
    var v = GCS.vehicle, cal = v.fw.calibrate || {};
    var c = card('Sensor calibration', 'compass');
    var log = h('div', { class: 'term', style: { height: '220px' } });
    var prog = h('div', { class: 'progress' }, h('div'));
    var orient = h('div', { class: 'calib-orient' });
    var SIDES = ['up', 'down', 'left', 'right', 'front', 'back'];
    var btns = h('div', { class: 'row wrap' });
    var LABELS = { gyro: 'Gyroscope', accel: 'Accelerometer', mag: 'Compass', level: 'Level horizon', baro: 'Barometer', airspeed: 'Airspeed', esc: 'ESC' };
    var running = null;
    Object.keys(cal).forEach(function (k) {
      btns.appendChild(h('button', { class: 'btn', onclick: function () { start(k); } }, LABELS[k] || k));
    });
    btns.appendChild(h('button', { class: 'btn danger', onclick: function () {
      v.cmd.send(MAV.C.MAV_CMD_PREFLIGHT_CALIBRATION, [0, 0, 0, 0, 0, 0, 0]).then(function (r) { GCS.result('Cancel calibration', r); });
    } }, 'Cancel'));
    c.appendChild(h('p', { class: 'dim' }, 'Vehicle must be disarmed. Follow the instructions from the autopilot below.' +
      (v.fw.name === 'ArduPilot' ? ' (ArduPilot: full accelerometer calibration needs the 6-position dialog of Mission Planner; level, gyro and baro work here.)' : '')));
    c.appendChild(btns);
    c.appendChild(h('div', { style: { margin: '10px 0' } }, prog));
    c.appendChild(orient);
    c.appendChild(log);
    pane.appendChild(c);
    var sideState = {};
    function drawSides() {
      GCS.clear(orient);
      if (running !== 'accel' && running !== 'mag') return;
      SIDES.forEach(function (sd) { orient.appendChild(h('div', { class: sideState[sd] || '' }, sd.toUpperCase())); });
    }
    function start(k) {
      if (v.s.armed) return GCS.toast('Disarm first', '', 'bad');
      running = k; sideState = {}; prog.firstChild.style.width = '0'; GCS.clear(log); drawSides();
      v.cmd.send(MAV.C.MAV_CMD_PREFLIGHT_CALIBRATION, cal[k], { timeout: 3000 }).then(function (r) {
        if (!r.ok && r.resultName !== 'IN_PROGRESS') GCS.result(LABELS[k] + ' calibration', r);
      });
    }
    S._calOff = v.on('statustext', function (m) {
      if (!running) return;
      log.appendChild(h('div', { class: m.severity <= 3 ? 'bad' : '' }, m.text));
      log.scrollTop = log.scrollHeight;
      var t = m.text;
      var pm = /progress <(\d+)>/.exec(t);
      if (pm) prog.firstChild.style.width = pm[1] + '%';
      var pend = /pending:\s*(.*)$/.exec(t);
      if (pend) SIDES.forEach(function (sd) { if (sideState[sd] !== 'done') sideState[sd] = pend[1].indexOf(sd) >= 0 ? '' : 'done'; });
      var det = /(\w+) orientation detected/.exec(t);
      if (det) { SIDES.forEach(function (sd) { if (sideState[sd] === 'active') sideState[sd] = ''; }); sideState[det[1]] = 'active'; }
      var dn = /(\w+) side done/.exec(t);
      if (dn) sideState[dn[1]] = 'done';
      drawSides();
      if (/calibration done/.test(t)) { prog.firstChild.style.width = '100%'; GCS.toast('Calibration done', running, 'ok'); running = null; }
      if (/calibration (failed|cancelled)/.test(t)) { GCS.toast('Calibration ' + (/failed/.test(t) ? 'failed' : 'cancelled'), t, 'bad'); running = null; }
    });
  }

  /* ------------------------------------------------------------ radio */
  function radio() {
    var c = card('RC channels', 'rc'), info = h('div', { class: 'kv', style: { marginBottom: '10px' } }), bars = h('div', { class: 'rc-bars' });
    c.classList.add('wide');
    c.appendChild(info); c.appendChild(bars);
    pane.appendChild(h('div', { class: 'cards' }, c));
    var meters = [];
    var nCh = h('span', null, '--'), rssi = h('span', null, '--');
    info.appendChild(h('span', null, 'Channels')); info.appendChild(nCh);
    info.appendChild(h('span', null, 'RSSI')); info.appendChild(rssi);
    // drawn on the next frame after each RC_CHANNELS (20 Hz while this page is open)
    var draw = function () {
      var s = GCS.vehicle.s, rc = s.rc || [];
      nCh.textContent = GCS.fmt(s.rc_count);
      rssi.textContent = s.rc_rssi === null || s.rc_rssi === undefined ? '--' : Math.round(s.rc_rssi / 2.54) + '%';
      while (meters.length < Math.max(8, rc.length)) { var m = GCS.meter('Ch ' + (meters.length + 1), 900, 2100, 1500); meters.push(m); bars.appendChild(m); }
      meters.forEach(function (m, i) { var v = rc[i]; m.set(v && v !== 65535 && v !== 0 ? v : null, v && v !== 65535 && v !== 0 ? String(v) : '--'); });
    };
    onMsg('RC_CHANNELS', draw);
    draw();
    restoreRates.push(GCS.liveRate('RC_CHANNELS', 20));
    var maps = GCS.vehicle.fw.name === 'PX4'
      ? [['RC_MAP_ROLL'], ['RC_MAP_PITCH'], ['RC_MAP_YAW'], ['RC_MAP_THROTTLE'], ['RC_MAP_FLTMODE'], ['RC_MAP_KILL_SW'], ['RC_MAP_RETURN_SW']]
      : [['RCMAP_ROLL'], ['RCMAP_PITCH'], ['RCMAP_YAW'], ['RCMAP_THROTTLE'], ['FLTMODE_CH']];
    needParams(function () { GCS.$('.cards', pane).appendChild(paramCard('Channel mapping', 'setup', maps)); });
  }

  /* ------------------------------------------------------------ flight modes */
  function modes() {
    needParams(function () {
      var fp = GCS.vehicle.fw.flightModeParams;
      if (!fp) return pane.appendChild(h('p', { class: 'dim' }, 'Not supported for this firmware.'));
      var c = card('Flight mode switch', 'fly');
      var ch = pctl(fp.channel, 'Mode switch channel');
      if (ch) c.appendChild(ch);
      var rows = [];
      fp.slots.forEach(function (sl, i) {
        var f = pctl(sl, 'Position ' + (i + 1));
        if (f) { rows.push(f); c.appendChild(f); }
      });
      c.appendChild(h('p', { class: 'dim', style: { fontSize: '12px' } }, 'The active position is highlighted from the live RC input.'));
      pane.appendChild(h('div', { class: 'cards' }, c));
      restoreRates.push(GCS.liveRate('RC_CHANNELS', 20));
      var hl = function () {
        var P = GCS.vehicle.params, chan = P.get(fp.channel), rc = GCS.vehicle.s.rc || [];
        var pwm = chan ? rc[chan - 1] : null, slot = -1;
        if (pwm) slot = pwm < 1231 ? 0 : pwm < 1361 ? 1 : pwm < 1491 ? 2 : pwm < 1621 ? 3 : pwm < 1750 ? 4 : 5;
        rows.forEach(function (r, i) { r.style.background = i === slot ? 'var(--bg3)' : ''; r.style.boxShadow = i === slot ? 'inset 3px 0 0 var(--ok)' : ''; });
      };
      onMsg('RC_CHANNELS', hl);
      hl();
    });
  }

  /* ------------------------------------------------------------ power / safety */
  function power() {
    needParams(function () {
      var px4 = GCS.vehicle.fw.name === 'PX4';
      var cards = h('div', { class: 'cards' });
      cards.appendChild(paramCard('Battery', 'battery', px4
        ? [['BAT1_SOURCE'], ['BAT1_N_CELLS'], ['BAT1_CAPACITY'], ['BAT1_V_CHARGED'], ['BAT1_V_EMPTY'], ['BAT1_V_LOAD_DROP'], ['BAT1_R_INTERNAL']]
        : [['BATT_MONITOR'], ['BATT_CAPACITY'], ['BATT_ARM_VOLT'], ['BATT_LOW_VOLT'], ['BATT_CRT_VOLT']]));
      cards.appendChild(paramCard('Power module', 'setup', px4 ? [['BAT1_V_DIV'], ['BAT1_A_PER_V'], ['BAT1_V_CHANNEL'], ['BAT1_I_CHANNEL']]
        : [['BATT_VOLT_MULT'], ['BATT_AMP_PERVLT'], ['BATT_AMP_OFFSET']]));
      var live = card('Live', 'analyze');
      cards.appendChild(live);
      pane.appendChild(cards);
      every(500, function () {
        var s = GCS.vehicle.s;
        GCS.clear(live).appendChild(h('h3', null, GCS.icon('analyze'), 'Live'));
        live.appendChild(h('div', { class: 'kv' }, h('span', null, 'Voltage'), h('span', null, GCS.fmt(s.battery_v, 2, 'V')),
          h('span', null, 'Current'), h('span', null, GCS.fmt(s.battery_a, 2, 'A')), h('span', null, 'Remaining'), h('span', null, GCS.fmt(s.battery_pct, 0, '%')),
          h('span', null, 'Consumed'), h('span', null, GCS.fmt(s.battery_mah, 0, 'mAh'))));
      });
    });
  }
  function safety() {
    needParams(function () {
      var px4 = GCS.vehicle.fw.name === 'PX4';
      var cards = h('div', { class: 'cards' });
      if (px4) {
        cards.appendChild(paramCard('RC loss', 'rc', [['NAV_RCL_ACT'], ['COM_RC_LOSS_T'], ['COM_RCL_EXCEPT']]));
        cards.appendChild(paramCard('GCS / data link loss', 'link', [['NAV_DLL_ACT'], ['COM_DL_LOSS_T']]));
        cards.appendChild(paramCard('Low battery', 'battery', [['COM_LOW_BAT_ACT'], ['BAT_LOW_THR'], ['BAT_CRIT_THR'], ['BAT_EMERGEN_THR']]));
        cards.appendChild(paramCard('Geofence', 'polygon', [['GF_ACTION'], ['GF_MAX_HOR_DIST'], ['GF_MAX_VER_DIST'], ['GF_PREDICT']]));
        cards.appendChild(paramCard('Return to launch', 'home', [['RTL_RETURN_ALT'], ['RTL_DESCEND_ALT'], ['RTL_LAND_DELAY'], ['RTL_TYPE']]));
        cards.appendChild(paramCard('Land / disarm', 'down', [['COM_DISARM_LAND'], ['COM_DISARM_PRFLT'], ['MPC_LAND_SPEED'], ['MIS_TAKEOFF_ALT']]));
      } else {
        cards.appendChild(paramCard('RC loss', 'rc', [['FS_THR_ENABLE'], ['FS_THR_VALUE']]));
        cards.appendChild(paramCard('GCS loss', 'link', [['FS_GCS_ENABLE'], ['FS_GCS_TIMEOUT']]));
        cards.appendChild(paramCard('Battery', 'battery', [['BATT_FS_LOW_ACT'], ['BATT_LOW_VOLT'], ['BATT_LOW_MAH'], ['BATT_FS_CRT_ACT'], ['BATT_CRT_VOLT']]));
        cards.appendChild(paramCard('Geofence', 'polygon', [['FENCE_ENABLE'], ['FENCE_TYPE'], ['FENCE_ACTION'], ['FENCE_ALT_MAX'], ['FENCE_RADIUS']]));
        cards.appendChild(paramCard('Return to launch', 'home', [['RTL_ALT'], ['RTL_ALT_FINAL'], ['RTL_LOIT_TIME'], ['LAND_SPEED']]));
      }
      pane.appendChild(h('p', { class: 'dim' }, 'These are the autopilot’s own failsafes. Changes are written to the vehicle and confirmed by read-back.'));
      pane.appendChild(cards);
    });
  }

  /* ------------------------------------------------------------ motors */
  function motors() {
    var v = GCS.vehicle;
    var ok = h('input', { type: 'checkbox' });
    // motor count from the vehicle type (MAV_TYPE): tri 3, quad 4, hexa 6, octo 8, coax 2, dodeca 12
    var byType = { 2: 4, 3: 2, 13: 6, 14: 8, 15: 3, 29: 12 }, def = byType[v.s.type] || 4;
    var count = h('select', { class: 'input' }, [1, 2, 3, 4, 6, 8, 12].map(function (n) { return h('option', { value: n, selected: n === def }, n + ' motors'); }));
    var grid = h('div', { class: 'motor-grid' });
    var dur = h('input', { class: 'input num', type: 'number', value: 2, min: 1, max: 10 });
    var c = card('Motor test', 'motor');
    c.classList.add('wide');
    c.appendChild(h('div', { class: 'msg s2' }, 'REMOVE ALL PROPELLERS. Motors will spin. The vehicle must be disarmed.'));
    c.appendChild(h('div', { class: 'motor-head' },
      h('label', { class: 'check' }, ok, 'Propellers removed, vehicle secured'),
      h('label', { class: 'motor-opt' }, h('span', { class: 'dim' }, 'Motors'), count),
      h('label', { class: 'motor-opt' }, h('span', { class: 'dim' }, 'Duration (s)'), dur)));
    c.appendChild(grid);
    pane.appendChild(c);
    var build = function () {
      GCS.clear(grid);
      for (var i = 1; i <= +count.value; i++) (function (m) {
        var sl = h('input', { type: 'range', min: 0, max: 100, value: 10 });
        var lbl = h('span', { class: 'motor-pct' }, '10 %');
        sl.oninput = function () { lbl.textContent = sl.value + ' %'; };
        grid.appendChild(h('div', { class: 'card motor-card' }, h('div', { class: 'motor-top' }, h('b', null, 'Motor ' + m), lbl), sl,
          h('button', { class: 'btn', onclick: function () {
            if (!ok.checked) return GCS.toast('Confirm propellers are removed', '', 'bad');
            if (v.s.armed) return GCS.toast('Disarm first', '', 'bad');
            v.motorTest(m, +sl.value, +dur.value).then(function (r) { GCS.result('Motor ' + m, r); });
          } }, 'Spin')));
      })(i);
    };
    count.onchange = build; build();
  }

  /* ------------------------------------------------------------ live sensors */
  function sensors() {
    var v = GCS.vehicle;
    var mk = function (title, series, opts) {
      var cv = h('canvas', { class: 'chart' }), c = card(title, 'analyze');
      c.appendChild(cv);
      var ch = new GCS.Chart(cv, opts); series.forEach(function (s) { ch.addSeries(s); });
      charts.push(ch);
      return { card: c, chart: ch };
    };
    var att = mk('Attitude (°)', ['roll', 'pitch', 'yaw']), gyro = mk('Gyro (rad/s)', ['x', 'y', 'z']),
        acc = mk('Accelerometer (m/s²)', ['x', 'y', 'z']), mag = mk('Magnetometer (gauss)', ['x', 'y', 'z']),
        baro = mk('Barometer altitude (m)', ['alt']), vib = mk('Vibration (m/s²)', ['x', 'y', 'z'], { min: 0 });
    pane.appendChild(h('div', { class: 'cards', style: { gridTemplateColumns: 'repeat(auto-fill, minmax(420px, 1fr))' } },
      att.card, gyro.card, acc.card, mag.card, baro.card, vib.card));
    ['HIGHRES_IMU', 'ATTITUDE', 'VIBRATION', 'ALTITUDE'].forEach(function (m) { restoreRates.push(GCS.liveRate(m, m === 'VIBRATION' ? 5 : 20)); });
    offs.push(v.on('msg', function (m) {
      if (m._name === 'ATTITUDE') { att.chart.push('roll', m.roll * 57.3); att.chart.push('pitch', m.pitch * 57.3); att.chart.push('yaw', m.yaw * 57.3);
        gyro.chart.push('x', m.rollspeed); gyro.chart.push('y', m.pitchspeed); gyro.chart.push('z', m.yawspeed); }
      else if (m._name === 'HIGHRES_IMU') { acc.chart.push('x', m.xacc); acc.chart.push('y', m.yacc); acc.chart.push('z', m.zacc);
        mag.chart.push('x', m.xmag); mag.chart.push('y', m.ymag); mag.chart.push('z', m.zmag); baro.chart.push('alt', m.pressure_alt); }
      else if (m._name === 'SCALED_IMU') { acc.chart.push('x', m.xacc / 1000 * 9.81); acc.chart.push('y', m.yacc / 1000 * 9.81); acc.chart.push('z', m.zacc / 1000 * 9.81);
        mag.chart.push('x', m.xmag / 1000); mag.chart.push('y', m.ymag / 1000); mag.chart.push('z', m.zmag / 1000); }
      else if (m._name === 'ALTITUDE') baro.chart.push('alt', m.altitude_amsl);
      else if (m._name === 'VIBRATION') { vib.chart.push('x', m.vibration_x); vib.chart.push('y', m.vibration_y); vib.chart.push('z', m.vibration_z); }
    }));
  }

  /* ------------------------------------------------------------ outputs */
  function outputs() {
    var c = card('Servo / ESC outputs (SERVO_OUTPUT_RAW)', 'setup'), meters = [];
    for (var i = 0; i < 16; i++) { var m = GCS.meter('Out ' + (i + 1), 800, 2200); meters.push(m); c.appendChild(m); }
    pane.appendChild(h('div', { class: 'cards' }, c));
    every(150, function () {
      var out = GCS.vehicle.s.servo || [];
      meters.forEach(function (m, k) { var v = out[k]; m.set(v ? v : null, v ? String(v) : '--'); });
    });
  }
})();
