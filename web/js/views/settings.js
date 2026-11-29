/* SETTINGS: bridges & links (dual-link configuration), failover, per-link
 * stream profiles, general, map tiles, about. */
'use strict';
(function () {
  var h = GCS.h;
  var V = GCS.views.settings = {};
  var pane, timers = [];

  var PROFILES = {
    auto: { label: 'Automatic (radio: Normal, Wi-Fi: High)', rates: null },
    vehicle: { label: 'Vehicle default', rates: null },
    low: { label: 'Low bandwidth', rates: { ATTITUDE: 4, GLOBAL_POSITION_INT: 2, VFR_HUD: 2, SYS_STATUS: 1, GPS_RAW_INT: 1, BATTERY_STATUS: 0.5,
                                            EXTENDED_SYS_STATE: 0.5, MISSION_CURRENT: 1, RC_CHANNELS: 1, HIGHRES_IMU: -1, SERVO_OUTPUT_RAW: -1, ESTIMATOR_STATUS: -1 } },
    normal: { label: 'Normal', rates: { ATTITUDE: 10, GLOBAL_POSITION_INT: 5, VFR_HUD: 4, SYS_STATUS: 2, GPS_RAW_INT: 2, BATTERY_STATUS: 1,
                                        EXTENDED_SYS_STATE: 1, MISSION_CURRENT: 2, RC_CHANNELS: 5, SERVO_OUTPUT_RAW: 2, ESTIMATOR_STATUS: 1 } },
    high: { label: 'High rate', rates: { ATTITUDE: 30, GLOBAL_POSITION_INT: 10, VFR_HUD: 10, SYS_STATUS: 2, GPS_RAW_INT: 5, BATTERY_STATUS: 2,
                                         EXTENDED_SYS_STATE: 2, MISSION_CURRENT: 2, RC_CHANNELS: 10, SERVO_OUTPUT_RAW: 5, ESTIMATOR_STATUS: 2, VIBRATION: 2 } }
  };
  GCS.streamProfiles = PROFILES;

  /* the profile a link uses: chosen in Settings, else by link type (the H12
     radio carries ~10 KB/s at ~28 ms, so "Normal" costs it nothing) */
  GCS.profileFor = function (link) {
    var p = (GCS.settings.get('streamProfiles') || {})[link.url] || 'auto';
    return p === 'auto' ? (link.kind === 'radio' ? 'normal' : 'high') : p;
  };

  function sendRate(link, name, hz) {             // hz: >0 rate, 0 = autopilot default, <0 = off
    var v = GCS.vehicle, def = MAV.BYNAME[name];
    if (!link || !def || !v.connected()) return;
    link.send('COMMAND_LONG', { target_system: v.sysid, target_component: v.compid, command: MAV.C.MAV_CMD_SET_MESSAGE_INTERVAL,
                                confirmation: 0, param1: def.id, param2: hz < 0 ? -1 : hz === 0 ? 0 : Math.round(1e6 / hz),
                                param3: 0, param4: 0, param5: 0, param6: 0, param7: 0 });
  }

  /* Message intervals are per MAVLink instance on PX4, so a profile requested
     over the radio link changes only that link's streams. */
  GCS.applyProfile = function (link, name) {
    var p = PROFILES[name === 'auto' ? GCS.profileFor(link) : name];
    if (!p || !p.rates || !GCS.vehicle.connected()) return;
    Object.keys(p.rates).forEach(function (m) { sendRate(link, m, p.rates[m]); });
    Object.keys(boosts).forEach(function (m) { if (link === GCS.links.primary) sendRate(link, m, boosts[m]); });
  };

  /* Each link gets its profile as soon as it is healthy with a vehicle, and
     again after it drops (the autopilot may have rebooted) or the vehicle
     reconnects. No manual step needed. */
  var applied = {};
  GCS.bus.on('vehicle-ready', function () { applied = {}; });
  setInterval(function () {
    if (!GCS.links || !GCS.vehicle || !GCS.vehicle.connected()) return;
    GCS.links.links.forEach(function (l) {
      if (!l.healthy()) { delete applied[l.url]; return; }
      if (applied[l.url]) return;
      applied[l.url] = true;
      GCS.applyProfile(l, GCS.profileFor(l));
    });
  }, 1500);

  /* Live rate boost while a page shows fast-changing data (RC sticks, motor
     outputs). Returns a function that restores the profile rate. */
  var boosts = {};
  GCS.liveRate = function (name, hz) {
    boosts[name] = hz;
    sendRate(GCS.links.primary, name, hz);
    return function () {
      delete boosts[name];
      var l = GCS.links.primary, p = l && PROFILES[GCS.profileFor(l)];
      var r = p && p.rates && p.rates[name] !== undefined ? p.rates[name] : 0;
      sendRate(l, name, r);
    };
  };
  GCS.bus.on('vehicle-ready', function () {
    GCS.links.on('primary', function (l) { Object.keys(boosts).forEach(function (m) { sendRate(l, m, boosts[m]); }); });
  });

  V.mount = function (host) {
    var page = h('div', { class: 'page' });
    pane = h('div', { style: { marginTop: '14px' } });
    page.appendChild(GCS.tabs([{ id: 'links', label: 'Links', icon: 'link' }, { id: 'general', label: 'General', icon: 'settings' },
                               { id: 'map', label: 'Map', icon: 'layers' }, { id: 'about', label: 'About', icon: 'info' }], show));
    page.appendChild(pane);
    host.appendChild(page);
  };
  V.unmount = function () { timers.forEach(clearInterval); timers = []; };
  function show(id) {
    timers.forEach(clearInterval); timers = [];
    GCS.clear(pane);
    ({ links: links, general: general, map: map, about: about })[id]();
  }

  /* ------------------------------------------------------------ links */
  function links() {
    var S = GCS.settings;
    var bridges = h('div', { class: 'bridge-list' }), list = h('div', { class: 'link-list' });
    var addInp = h('input', { class: 'input', placeholder: 'host:port  (only if not found automatically)', style: { width: '280px' } });
    var keyInp = h('input', { class: 'input', placeholder: 'key (optional)', style: { width: '160px' } });
    var fo = h('input', { type: 'checkbox', checked: S.get('autoFailover'), onchange: function () { S.set('autoFailover', this.checked); } });
    var ad = h('input', { type: 'checkbox', checked: S.get('autoDiscover') !== false, onchange: function () { S.set('autoDiscover', this.checked); GCS.links.discover().then(render); } });
    var pref = h('select', { class: 'input', onchange: function () { S.set('preferredLink', this.value); } });
    pane.appendChild(h('div', { class: 'cards' },
      h('div', { class: 'card' }, h('h3', null, GCS.icon('link'), 'Bridges'),
        h('p', { class: 'dim', style: { fontSize: '13px' } }, 'A bridge is the small relay where a MAVLink link ends: on the drone’s companion computer (Wi-Fi), on the H12 itself (radio) or on a laptop. ' +
          (GCS.servedByBridge ? 'This page is served by ' + location.host + ', which is always used.' : 'This page is not served by a bridge; add one below.')),
        bridges,
        h('label', { class: 'check', style: { marginTop: '6px' } }, ad, 'Find bridges on the network automatically (drone companion, handset radio)'),
        h('div', { class: 'row wrap', style: { marginTop: '8px' } }, addInp, keyInp, h('button', { class: 'btn primary sm', onclick: function () {
          var host = addInp.value.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
          if (!/^[\w.-]+:\d+$/.test(host)) return GCS.toast('Use host:port', '', 'bad');
          var b = S.get('bridges'); if (b.indexOf(host) < 0) b.push(host); S.set('bridges', b);
          if (keyInp.value) { var k = S.get('bridgeKeys') || {}; k[host] = keyInp.value; S.set('bridgeKeys', k); }
          addInp.value = ''; GCS.links.discover().then(render);
        } }, GCS.icon('plus'), 'Add bridge'))),
      h('div', { class: 'card' }, h('h3', null, GCS.icon('shield'), 'Failover'),
        h('label', { class: 'check' }, fo, 'Automatic failover between links'),
        h('label', { class: 'check', style: { marginTop: '6px' } },
          h('input', { type: 'checkbox', checked: S.get('preferFast') !== false, onchange: function () { S.set('preferFast', this.checked); } }),
          'Prefer the faster link (a link whose round trip stays above 150 ms gives way to a faster one)'),
        GCS.field('Preferred link', pref),
        h('p', { class: 'dim', style: { fontSize: '13px' } }, 'Auto: the healthy link with the lowest priority number is primary (Wi-Fi 10, radio 20 by default). ' +
          'If it loses the vehicle, the next healthy link takes over immediately; switching back waits until the better link has been stable for 3 s. ' +
          'GCS heartbeats are sent on every link.'))));
    pane.appendChild(h('h2', null, 'Links'));
    pane.appendChild(list);
    function render() {
      GCS.clear(bridges);
      GCS.links.bridgeHosts().forEach(function (host) {
        var b = GCS.links.bridges[host] || {};
        bridges.appendChild(h('div', { class: 'row', style: { margin: '4px 0' } },
          h('span', { class: 'pill ' + (b.ok ? 'ok' : b.dup ? '' : 'bad') }, b.ok ? 'online' : b.dup ? 'duplicate' : 'offline'), h('b', { class: 'mono' }, host),
          h('span', { class: 'dim' }, (b.ok ? (b.info.bridge + ' • ' + b.info.links.length + ' link(s)') : (b.error || 'not contacted'))
            + ((GCS.links.discovered || []).indexOf(host) >= 0 ? ' • found automatically' : '')),
          h('span', { class: 'spacer' }),
          (S.get('bridges').indexOf(host) >= 0) ? h('button', { class: 'btn sm icon ghost', onclick: function () {
            S.set('bridges', S.get('bridges').filter(function (x) { return x !== host; }));
            GCS.links.links.filter(function (l) { return l.bridge === host; }).forEach(function (l) { GCS.links.remove(l); });
            render();
          } }, GCS.icon('trash')) : null));
      });
      GCS.clear(pref);
      pref.appendChild(h('option', { value: 'auto' }, 'Automatic (by priority and health)'));
      GCS.links.links.forEach(function (l) { pref.appendChild(h('option', { value: l.url, selected: S.get('preferredLink') === l.url }, l.name)); });
      GCS.clear(list);
      var t = h('table', { class: 'tbl' }, h('tr', null, h('th', null, 'On'), h('th', null, 'Name'), h('th', null, 'Kind'), h('th', null, 'Priority'),
        h('th', null, 'Status'), h('th', null, 'Stream profile'), h('th', null, '')));
      GCS.links.links.forEach(function (l) {
        var prof = h('select', { class: 'input', onchange: function () {
          var pr = S.get('streamProfiles') || {}; pr[l.url] = this.value; S.set('streamProfiles', pr); GCS.applyProfile(l, this.value);
          if (this.value !== 'vehicle') GCS.toast('Stream rates requested on ' + l.name, PROFILES[GCS.profileFor(l)].label, 'ok');
        } }, Object.keys(PROFILES).map(function (k) { return h('option', { value: k, selected: ((S.get('streamProfiles') || {})[l.url] || 'auto') === k }, PROFILES[k].label); }));
        t.appendChild(h('tr', l === GCS.links.primary ? { class: 'sel' } : null,
          h('td', null, h('input', { type: 'checkbox', checked: l.enabled, onchange: function () { GCS.links.configure(l, { enabled: this.checked }); } })),
          h('td', null, h('input', { class: 'input', value: l.name, style: { width: '140px' }, onchange: function () { GCS.links.configure(l, { label: this.value }); } }),
            h('div', { class: 'faint mono', style: { fontSize: '11px' } }, l.url)),
          h('td', null, h('select', { class: 'input', onchange: function () { GCS.links.configure(l, { kind: this.value }); } },
            ['wifi', 'radio', 'other'].map(function (k) { return h('option', { value: k, selected: l.kind === k }, k); }))),
          h('td', null, h('input', { class: 'input num', type: 'number', value: l.priority, style: { width: '70px' },
            onchange: function () { GCS.links.configure(l, { priority: +this.value }); } })),
          h('td', { class: 'link-status' }), h('td', null, prof),
          h('td', null, h('button', { class: 'btn sm icon ghost', title: 'remove', onclick: function () { GCS.links.remove(l); render(); } }, GCS.icon('trash')))));
      });
      list.appendChild(GCS.links.links.length ? t : h('p', { class: 'dim' }, 'No links yet. Add a bridge above.'));
      status();
    }
    function status() {
      GCS.$$('.link-status', list).forEach(function (td, i) {
        var l = GCS.links.links[i];
        if (!l) return;
        td.textContent = l.healthy()
          ? 'vehicle OK • ' + GCS.fmt(l.stats.rttMs, 0, 'ms') + ' • loss ' + GCS.fmt(l.stats.lossPct, 1, '%') + (l === GCS.links.primary ? ' • PRIMARY' : '')
          : l.statusText();
        td.className = 'link-status ' + (l.healthy() ? 'ok' : (l.state === 'open' ? 'warn' : 'bad'));
      });
    }
    render();
    timers.push(setInterval(status, 1000));
    timers.push(setInterval(function () { if (GCS.links.links.length !== GCS.$$('.link-status', list).length) render(); }, 2000));
  }

  /* ------------------------------------------------------------ general */
  function general() {
    var S = GCS.settings;
    var sel = function (key, opts) {
      return h('select', { class: 'input', onchange: function () { S.set(key, this.value); } },
        opts.map(function (o) { return h('option', { value: o[0], selected: String(S.get(key)) === String(o[0]) }, o[1]); }));
    };
    var num = function (key) { return h('input', { class: 'input num', type: 'number', value: S.get(key), onchange: function () { S.set(key, +this.value); } }); };
    pane.appendChild(h('div', { class: 'cards' },
      h('div', { class: 'card' }, h('h3', null, GCS.icon('sun'), 'Display'),
        GCS.field('Theme', sel('theme', [['dark', 'Dark'], ['sunlight', 'Sunlight (high contrast)']])),
        GCS.field('Layout', sel('layout', [['auto', 'Automatic'], ['compact', 'Compact (handset / H12)'], ['full', 'Full (tablet / laptop)']])),
        GCS.field('Fullscreen on first touch (compact)', sel('autoFullscreen', [['true', 'Yes'], ['false', 'No']])),
        GCS.field('Distance units', sel('units', [['metric', 'Metric'], ['imperial', 'Imperial']])),
        GCS.field('Speed units', sel('speedUnits', [['m/s', 'm/s'], ['km/h', 'km/h'], ['kn', 'knots']]))),
      h('div', { class: 'card' }, h('h3', null, GCS.icon('fly'), 'Flight'),
        GCS.field('Default takeoff altitude (m)', num('takeoffAlt')),
        GCS.field('Mission speed for estimates (m/s)', num('missionSpeed')),
        GCS.field('Warn above altitude (m)', num('maxAltWarn'))),
      h('div', { class: 'card' }, h('h3', null, GCS.icon('link'), 'MAVLink identity'),
        GCS.field('GCS system id', num('gcsSysid')), GCS.field('GCS component id', num('gcsCompid')),
        h('p', { class: 'dim', style: { fontSize: '12px' } }, 'Use different system ids if two ground stations share a vehicle.'),
        h('button', { class: 'btn sm danger', onclick: function () {
          GCS.confirm('Reset settings', 'Forget bridges, links and preferences on this device?', 'Reset', 'danger').then(function (ok) { if (ok) S.reset(); });
        } }, 'Reset all settings'))));
  }

  /* ------------------------------------------------------------ map */
  function map() {
    var S = GCS.settings;
    var all = GCS.map.sources();
    var src = h('select', { class: 'input', onchange: function () { S.set('mapSource', this.value); } },
      h('option', { value: 'auto' }, 'Automatic'),
      all.map(function (s) { return h('option', { value: s.id, selected: S.get('mapSource') === s.id }, s.title); }));
    var url = h('input', { class: 'input wide', value: S.get('onlineTiles'), placeholder: 'https://{s}.example.com/{z}/{x}/{y}.png',
                           onchange: function () { S.set('onlineTiles', this.value.trim()); } });
    pane.appendChild(h('div', { class: 'cards' },
      h('div', { class: 'card' }, h('h3', null, GCS.icon('layers'), 'Map tiles'),
        GCS.field('Source', src),
        h('p', { class: 'dim', style: { fontSize: '13px' } },
          'Satellite / Streets come through the bridge: each tile is downloaded once while the bridge has internet and kept on it, ' +
          'so areas you have viewed (or downloaded below) also work in the field without internet. Offline sets from --tiles DIR are listed too.'),
        h('label', { class: 'field-v' }, h('span', null, 'Online tile URL (direct from this device; needs internet; respect the provider’s terms)'), url),
        h('div', { class: 'row', style: { marginTop: '10px' } },
          h('button', { class: 'btn sm', onclick: function () { GCS.map.clearTrail(); } }, 'Clear flight trail'))),
      offlineCard()));
  }

  /* pre-download the area currently shown on the map into the bridge's cache */
  function offlineCard() {
    var cur = GCS.map.currentSource;
    var bulk = GCS.map.sources().filter(function (s) { return s.bulk; });
    var pick = cur && cur.bulk ? cur : bulk[0];
    var card = h('div', { class: 'card' }, h('h3', null, GCS.icon('download'), 'Offline map area'));
    if (!pick) {
      card.appendChild(h('p', { class: 'dim' }, 'No bridge offers a downloadable tile source. Open the GCS from a bridge (it caches satellite imagery).'));
      return card;
    }
    var zmax = h('select', { class: 'input' }, [15, 16, 17, 18, 19].map(function (z) { return h('option', { value: z, selected: z === 18 }, String(z)); }));
    var est = h('span', { class: 'mono' }), prog = h('div', { class: 'progress' }, h('div')), status = h('div', { class: 'dim', style: { fontSize: '12px', marginTop: '6px' } });
    var lm = GCS.map.leaflet;
    function bbox() { var b = lm.getBounds(); return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]; }
    function count() {
      var b = bbox(), n = 0, zm = parseInt(zmax.value, 10);
      for (var z = 10; z <= zm; z++) {
        var a = lm.project([b[3], b[0]], z).divideBy(256).floor(), c = lm.project([b[1], b[2]], z).divideBy(256).floor();
        n += (c.x - a.x + 1) * (c.y - a.y + 1);
      }
      est.textContent = n + ' tiles (~' + Math.round(n * 18 / 1024) + ' MB)';
      return n;
    }
    zmax.onchange = count; count();
    var host = pick.host, timer = null;
    function api(q) {
      var key = GCS.settings.get('bridgeKeys') && GCS.settings.get('bridgeKeys')[host];
      return fetch('http://' + host + '/api/tiles/prefetch?' + q + (key ? '&key=' + encodeURIComponent(key) : ''))
        .then(function (r) { return r.json(); });
    }
    function poll() {
      fetch('http://' + host + '/api/bridge').then(function (r) { return r.json(); }).then(function (info) {
        var j = info.tilecache && info.tilecache.job;
        if (!j) return;
        prog.firstChild.style.width = (100 * j.done / Math.max(1, j.total)) + '%';
        status.textContent = (j.running ? 'Downloading… ' : 'Finished: ') + j.done + ' / ' + j.total +
          (j.cached ? ' (' + j.cached + ' already cached)' : '') + (j.failed ? ', ' + j.failed + ' failed (no internet on the bridge?)' : '');
        if (j.running && card.isConnected) timer = setTimeout(poll, 1000);
      }).catch(function () { /* bridge unreachable */ });
    }
    card.appendChild(h('p', { class: 'dim', style: { fontSize: '13px' } },
      'Downloads the area visible on the map (zoom 10 up to the level below) from ' + pick.title + ' into the bridge at ' + host +
      ', while it has internet. Do this at home before going to the field.'));
    card.appendChild(GCS.field('Up to zoom', zmax));
    card.appendChild(GCS.field('Size', est));
    card.appendChild(h('div', { class: 'row', style: { margin: '8px 0' } },
      h('button', { class: 'btn sm primary', onclick: function () {
        if (count() > 30000) return GCS.toast('Area too large', 'zoom the map in or lower the zoom level', 'warn');
        var b = bbox().map(function (v) { return v.toFixed(6); }).join(',');
        api('src=' + pick.src + '&bbox=' + b + '&zmin=10&zmax=' + zmax.value).then(function (r) {
          if (r.error) GCS.toast('Download refused', r.error, 'bad'); else { clearTimeout(timer); poll(); }
        }).catch(function (e) { GCS.toast('Bridge unreachable', String(e), 'bad'); });
      } }, 'Download visible area'),
      h('button', { class: 'btn sm', onclick: function () { api('cancel=1').then(poll); } }, 'Stop')));
    card.appendChild(prog);
    card.appendChild(status);
    poll();
    return card;
  }

  /* ------------------------------------------------------------ about */
  function about() {
    pane.appendChild(h('div', { class: 'card', style: { maxWidth: '760px' } }, h('h3', null, GCS.icon('info'), 'DualLink GCS'),
      h('p', null, 'A browser ground control station that talks MAVLink directly and uses several links at once: the drone’s companion computer over Wi-Fi ' +
        'and the RC radio’s telemetry link, with automatic failover.'),
      h('div', { class: 'kv' },
        h('span', null, 'MAVLink'), h('span', null, Object.keys(MAV.MSG).length + ' messages (' + window.MAVDEFS.dialects.join(', ') + ')'),
        h('span', null, 'Vehicle'), h('span', null, GCS.vehicle.connected() ? GCS.vehicle.fw.name + ' ' + (GCS.vehicle.s.fw_version || '') : 'not connected'),
        h('span', null, 'Browser'), h('span', { style: { fontSize: '12px' } }, navigator.userAgent))));
  }
})();
