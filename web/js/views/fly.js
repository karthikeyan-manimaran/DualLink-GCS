/* FLY view: guided actions with slide-to-confirm, telemetry panel, PFD,
 * vehicle messages, mission progress, go-to by tapping the map. */
'use strict';
(function () {
  var h = GCS.h;
  var F = GCS.views.fly = {};
  var root, offs = [], actionsEl, valuesEl, msgsEl, progEl, hint, tickerEl, tickerTimer, gotoMode = false;

  var VALUES = {
    rel_alt: ['Altitude (rel)', function (s) { return GCS.alt(s.rel_alt); }],
    alt_msl: ['Altitude (AMSL)', function (s) { return GCS.alt(s.alt_msl); }],
    groundspeed: ['Ground speed', function (s) { return GCS.spd(s.groundspeed); }],
    airspeed: ['Air speed', function (s) { return GCS.spd(s.airspeed); }],
    climb: ['Climb rate', function (s) { return GCS.spd(s.climb); }],
    heading: ['Heading', function (s) { return GCS.fmt(s.yaw, 0, '°'); }],
    dist_home: ['Distance home', function (s) { return GCS.dist(s.dist_home); }],
    battery_v: ['Voltage', function (s) { return GCS.fmt(s.battery_v, 2, 'V'); }],
    battery_pct: ['Battery', function (s) { return GCS.fmt(s.battery_pct, 0, '%'); }],
    battery_a: ['Current', function (s) { return GCS.fmt(s.battery_a, 1, 'A'); }],
    battery_mah: ['Consumed', function (s) { return GCS.fmt(s.battery_mah, 0, 'mAh'); }],
    satellites: ['Satellites', function (s) { return GCS.fmt(s.satellites); }],
    hdop: ['HDOP', function (s) { return GCS.fmt(s.hdop, 2); }],
    gps_fix: ['GPS fix', function (s) { return s.gps_fix_name || '--'; }],
    flight_time: ['Flight time', function () { return GCS.dur(GCS.vehicle.flightTime()); }],
    wp_dist: ['To waypoint', function (s) { return GCS.dist(s.wp_dist); }],
    throttle: ['Throttle', function (s) { return GCS.fmt(s.throttle, 0, '%'); }],
    roll: ['Roll', function (s) { return GCS.fmt(s.roll, 1, '°'); }],
    pitch: ['Pitch', function (s) { return GCS.fmt(s.pitch, 1, '°'); }],
    wind: ['Wind', function (s) { return s.wind_speed === undefined ? '--' : GCS.spd(s.wind_speed) + ' ' + GCS.fmt(s.wind_dir, 0, '°'); }],
    rangefinder: ['Rangefinder', function (s) { return GCS.dist(s.rangefinder); }],
    vibe: ['Vibration', function (s) { return s.vibe ? Math.max.apply(null, s.vibe).toFixed(1) : '--'; }],
    xtrack: ['Cross-track', function (s) { return GCS.dist(s.xtrack_error); }],
    load: ['CPU load', function (s) { return GCS.fmt(s.load, 0, '%'); }]
  };
  F.VALUES = VALUES;

  F.mount = function (host) {
    root = host;
    GCS.views.current = 'fly';
    GCS.map.showVehicleOverlay(true);
    GCS.map.layer('plan').clearLayers(); GCS.map.layer('planfence').clearLayers();
    GCS.map.layer('planrally').clearLayers(); GCS.map.layer('survey').clearLayers(); GCS.map.layer('draw').clearLayers();
    actionsEl = h('div', { class: 'fly-actions' });
    valuesEl = h('div', { class: 'fly-values panel' });
    var pfd = h('canvas');
    msgsEl = h('div', { class: 'panel-b' });
    progEl = h('div', { class: 'fly-progress panel hidden' });
    hint = h('div', { class: 'guided-hint panel hidden' });
    host.appendChild(actionsEl);
    host.appendChild(valuesEl);
    // PFD: tap to hide (compact screens need the map); the eye button brings it back
    var hud = h('div', { class: 'fly-hud panel', title: 'Tap to hide', onclick: function () { if (GCS.isCompact()) setPfd(false); } }, pfd);
    var hudBtn = h('button', { class: 'btn icon fly-hud-show', title: 'Show attitude display', onclick: function () { setPfd(true); } }, GCS.icon('eye'));
    function setPfd(on) {
      GCS.settings.set('showPfd', on);
      var show = on || !GCS.isCompact();
      hud.classList.toggle('hidden', !show); hudBtn.classList.toggle('hidden', show);
    }
    host.appendChild(hud);
    host.appendChild(hudBtn);
    setPfd(GCS.settings.get('showPfd') !== false);
    host.appendChild(h('div', { class: 'fly-msgs panel' }, h('div', { class: 'panel-h' }, 'Vehicle messages'), msgsEl));
    // compact: latest warning as a one-line ticker (tap = all messages)
    tickerEl = h('div', { class: 'fly-ticker hidden', onclick: function () { GCS.toolbar.messages(); } });
    host.appendChild(tickerEl);
    host.appendChild(progEl);
    host.appendChild(hint);
    new GCS.PFD(pfd);
    renderActions(); renderValues(); renderMsgs();
    offs.push(GCS.vehicle.on('update', function () { renderValues(); renderProgress(); }));
    offs.push(GCS.vehicle.on('armed', renderActions));
    offs.push(GCS.vehicle.on('mode', renderActions));
    offs.push(GCS.vehicle.on('connected', renderActions));
    offs.push(GCS.vehicle.on('statustext', renderMsgs));
    offs.push(GCS.bus.on('layout', function () { renderActions(); GCS.clear(valuesEl); renderValues(); setPfd(GCS.settings.get('showPfd') !== false); }));
    GCS.map.onClick = onMapClick;
    if (GCS.vehicle.connected() && GCS.vehicle.mission.onVehicle[0] === null && !GCS.vehicle.mission.busy) {
      GCS.vehicle.mission.download(0).then(function () { GCS.map.drawVehicleMission(); });
    } else GCS.map.drawVehicleMission();
  };
  F.unmount = function () {
    offs.forEach(function (f) { f(); }); offs = [];
    GCS.map.onClick = null; gotoMode = false;
    GCS.map.layer('guided').clearLayers();
    GCS.views.current = null;
  };

  function act(label, icon, fn, cls) {
    var b = h('button', { class: 'btn ' + (cls || ''), onclick: fn, title: label, 'data-icon': icon }, GCS.icon(icon), h('span', null, label));
    b._fn = fn;
    return b;
  }
  function needVehicle() {
    if (!GCS.vehicle.connected()) { GCS.toast('No vehicle', 'no heartbeat on any link', 'bad'); return false; }
    return true;
  }
  function confirmThen(opts, fn) {
    if (!needVehicle()) return;
    GCS.slideConfirm(opts).then(function (ok) {
      if (!ok) return;
      Promise.resolve(fn()).then(function (r) { GCS.result(opts.title, r); });
    });
  }

  /* Compact layout: the essentials stay one tap away in a single column; the
   * rest goes into a "More" menu. Kill is always visible. */
  var COMPACT_MAIN = ['Arm', 'Disarm', 'Takeoff', 'Land', 'RTL', 'Hold', 'Pause', 'Kill'];
  function renderActions() {
    if (!actionsEl) return;
    var tmp = h('div');
    buildActions(tmp);
    GCS.clear(actionsEl);
    var all = Array.prototype.slice.call(tmp.children);
    if (!GCS.isCompact()) { all.forEach(function (b) { actionsEl.appendChild(b); }); return; }
    var more = [];
    all.forEach(function (b) {
      if (COMPACT_MAIN.indexOf(b.title) >= 0) { if (b.title !== 'Kill') actionsEl.appendChild(b); } else more.push(b);
    });
    actionsEl.appendChild(act('More', 'more', function () {
      var box = h('div', { class: 'more-actions' });
      more.forEach(function (b) {
        box.appendChild(h('button', { class: 'btn ' + b.className.replace('btn', ''), onclick: function () {
          var w = GCS.$('.modal-wrap'); if (w) w.remove();
          b._fn();
        } }, GCS.icon(iconOf(b)), b.title));
      });
      GCS.modal({ title: 'Actions', body: box, buttons: [{ label: 'Close', value: null }] });
    }, gotoMode ? 'on' : ''));
    all.filter(function (b) { return b.title === 'Kill'; }).forEach(function (b) { actionsEl.appendChild(b); });
  }
  function iconOf(btn) { return btn.getAttribute('data-icon') || 'info'; }

  function buildActions(actionsEl) {
    var v = GCS.vehicle, s = v.s, armed = !!s.armed;
    var inMission = s.mode === 'Mission' || s.mode === 'Auto';
    actionsEl.appendChild(armed
      ? act('Disarm', 'power', function () {
          confirmThen({ title: 'Disarm', text: s.landed_state === 2 ? 'Vehicle is IN THE AIR. Disarming will be refused by the autopilot.' : 'Stop the motors.',
                        label: 'Slide to disarm', cls: 'warn', icon: 'power' }, function () { return v.arm(false); });
        }, 'armed-state')
      : act('Arm', 'power', function () {
          confirmThen({ title: 'Arm motors', text: 'Propellers will spin. Make sure the area is clear.', label: 'Slide to arm', cls: 'warn', icon: 'power' },
                      function () { return v.arm(true); });
        }));
    actionsEl.appendChild(act('Takeoff', 'up', function () {
      var alt = h('input', { class: 'input num', type: 'number', value: GCS.settings.get('takeoffAlt'), min: 1, max: 500 });
      confirmThen({ title: 'Takeoff', text: 'Arm (if needed) and climb to the altitude below, then hold.', label: 'Slide to take off', icon: 'up',
                    extra: GCS.field('Altitude above home (m)', alt) }, function () {
        var a = parseFloat(alt.value);
        GCS.settings.set('takeoffAlt', a);
        return (s.armed ? Promise.resolve({ ok: true }) : v.arm(true)).then(function (r) { return r.ok ? v.takeoff(a) : r; });
      });
    }));
    actionsEl.appendChild(act('Land', 'down', function () {
      confirmThen({ title: 'Land', text: 'Land at the current position.', label: 'Slide to land', cls: 'warn', icon: 'down' }, function () { return v.land(); });
    }));
    actionsEl.appendChild(act('RTL', 'home', function () {
      confirmThen({ title: 'Return to launch', text: 'The autopilot climbs to its return altitude and flies home.', label: 'Slide to return', cls: 'warn', icon: 'home' },
                  function () { return v.rtl(); });
    }));
    actionsEl.appendChild(inMission
      ? act('Pause', 'pause', function () { confirmThen({ title: 'Pause mission', text: 'Hold position.', label: 'Slide to pause', icon: 'pause' }, function () { return v.missionPause(); }); })
      : act('Hold', 'pause', function () { confirmThen({ title: 'Hold', text: 'Stop and hold the current position.', label: 'Slide to hold', icon: 'pause' }, function () { return v.hold(); }); }));
    var paused = s.mission_seq !== undefined && s.mission_seq > 0 && !inMission && armed;
    actionsEl.appendChild(act(paused ? 'Resume' : 'Mission', 'play', function () {
      var items = v.mission.onVehicle[0];
      if (!items || !items.length) return GCS.toast('No mission on vehicle', 'upload one in Plan', 'warn');
      if (paused) confirmThen({ title: 'Resume mission', text: 'Continue from item ' + s.mission_seq + '.', label: 'Slide to resume', icon: 'play' }, function () { return v.missionResume(); });
      else confirmThen({ title: 'Start mission', text: items.length + ' items' + (armed ? '' : '. The vehicle will be armed first.'), label: 'Slide to start', icon: 'play' },
        function () { return (armed ? Promise.resolve({ ok: true }) : v.arm(true)).then(function (r) { return r.ok ? v.missionStart() : r; }); });
    }));
    actionsEl.appendChild(act('Go to', 'target', function () {
      if (!needVehicle()) return;
      gotoMode = !gotoMode;
      hint.textContent = 'Tap the map to choose the go-to location';
      hint.classList.toggle('hidden', !gotoMode);
    }, gotoMode ? 'on' : ''));
    actionsEl.appendChild(act('Altitude', 'updown', function () {
      var alt = h('input', { class: 'input num', type: 'number', value: Math.round(s.rel_alt || 10), min: 1, max: 1000 });
      confirmThen({ title: 'Change altitude', text: 'Climb or descend at the current position.', label: 'Slide to change', icon: 'updown',
                    extra: GCS.field('New altitude above home (m)', alt) }, function () { return v.changeAltitude(parseFloat(alt.value)); });
    }));
    actionsEl.appendChild(act('Center', 'center', function () { GCS.map.centerVehicle(); }));
    actionsEl.appendChild(act('Kill', 'kill', killAction, 'kill'));
  }

  function killAction() {
      var v = GCS.vehicle;
      if (!needVehicle()) return;
      GCS.typedConfirm('EMERGENCY MOTOR STOP', 'All motors stop <b>immediately</b>. In flight the vehicle will <b>fall</b>. Use only to prevent injury.', 'KILL')
        .then(function (ok) { if (ok) v.arm(false, true).then(function (r) { GCS.result('Emergency stop', r); }); });
    }
  GCS.flyKill = function () { killAction(); };

  function onMapClick(ll) {
    if (!gotoMode) return;
    gotoMode = false; hint.classList.add('hidden'); renderActions();
    var g = GCS.map.layer('guided');
    g.clearLayers();
    L.marker(ll, { icon: L.divIcon({ className: '', html: '<div class="mk-goto"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }) }).addTo(g);
    var s = GCS.vehicle.s;
    var alt = h('input', { class: 'input num', type: 'number', value: Math.round(s.rel_alt > 2 ? s.rel_alt : 10), min: 1 });
    var d = s.lat ? GCS.geo.distance([s.lat, s.lon], [ll.lat, ll.lng]) : null;
    confirmThen({ title: 'Go to location', text: 'Fly to the marked point (' + GCS.dist(d) + ' away) and hold.', label: 'Slide to go', icon: 'target',
                  extra: GCS.field('Altitude above home (m)', alt) }, function () {
      return GCS.vehicle.gotoLocation(ll.lat, ll.lng, parseFloat(alt.value));
    });
  }

  function renderValues() {
    if (!valuesEl) return;
    var s = GCS.vehicle.s, keys = GCS.settings.get('flyValues');
    if (!valuesEl.firstChild) {
      valuesEl.appendChild(h('div', { class: 'panel-h' }, 'Telemetry', h('span', { class: 'spacer' }),
        h('button', { class: 'btn sm ghost', onclick: chooseValues }, 'Edit')));
      valuesEl.appendChild(h('div', { class: 'grid', onclick: function () { if (GCS.isCompact()) chooseValues(); } }));
    }
    if (GCS.isCompact()) keys = keys.slice(0, 4);        // handset: 4 large values
    var grid = valuesEl.lastChild;
    if (grid.children.length !== keys.length) {
      GCS.clear(grid);
      keys.forEach(function (k) { grid.appendChild(h('div', { class: 'val' }, h('div', { class: 'l' }, (VALUES[k] || [k])[0]), h('div', { class: 'v' }, '--'))); });
    }
    keys.forEach(function (k, i) {
      var d = VALUES[k];
      GCS.setText(grid.children[i].lastChild, d && GCS.vehicle.connected() ? d[1](s) : '--');
    });
  }
  function chooseValues() {
    var cur = GCS.settings.get('flyValues');
    var box = h('div', { class: 'cards', style: { gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))' } });
    Object.keys(VALUES).forEach(function (k) {
      box.appendChild(h('label', { class: 'check' }, h('input', { type: 'checkbox', value: k, checked: cur.indexOf(k) >= 0 }), VALUES[k][0]));
    });
    GCS.modal({ title: 'Telemetry values', body: box, buttons: [{ label: 'Cancel', value: null }, { label: 'Save', cls: 'primary', value: function (b) {
      return GCS.$$('input:checked', b).map(function (i) { return i.value; });
    } }] }).then(function (sel) {
      if (sel) { GCS.settings.set('flyValues', sel); GCS.clear(valuesEl); renderValues(); }
    });
  }

  function renderMsgs() {
    if (!msgsEl) return;
    GCS.clear(msgsEl);
    var last = GCS.vehicle.messages[GCS.vehicle.messages.length - 1];
    if (tickerEl && last && last.severity <= 4 && Date.now() - last.t < 15000) {
      tickerEl.className = 'fly-ticker msg s' + last.severity;
      tickerEl.textContent = last.text;
      clearTimeout(tickerTimer);
      tickerTimer = setTimeout(function () { tickerEl.classList.add('hidden'); }, 10000);
    }
    var m = GCS.vehicle.messages.slice(-8).reverse();
    if (!m.length) msgsEl.appendChild(h('div', { class: 'dim' }, 'No messages'));
    m.forEach(function (x) { msgsEl.appendChild(h('div', { class: 'msg s' + x.severity }, h('time', null, new Date(x.t).toLocaleTimeString()), x.text)); });
  }

  function renderProgress() {
    var items = GCS.vehicle.mission.onVehicle[0], s = GCS.vehicle.s;
    if (!items || !items.length || s.mission_seq === undefined) { progEl.classList.add('hidden'); return; }
    progEl.classList.remove('hidden');
    var pct = Math.min(100, 100 * s.mission_seq / Math.max(1, items.length - 1));
    var key = s.mission_seq + '/' + items.length + '/' + GCS.dist(s.wp_dist);
    if (progEl._key === key) return;                 // unchanged: keep the DOM
    progEl._key = key;
    GCS.clear(progEl);
    progEl.appendChild(h('div', { class: 'row' }, h('b', null, 'Mission'), h('span', { class: 'dim' }, 'item ' + s.mission_seq + ' / ' + (items.length - 1)),
      h('span', { class: 'spacer' }), h('span', null, GCS.dist(s.wp_dist))));
    var bar = h('div', { class: 'progress', style: { marginTop: '6px' } }, h('div', { style: { width: pct + '%' } }));
    progEl.appendChild(bar);
  }
})();
