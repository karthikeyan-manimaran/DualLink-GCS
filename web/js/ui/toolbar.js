/* Top toolbar: brand, flight mode selector, armed state, one chip per link
 * (kind, quality bars, primary marker), GPS, battery, RC, messages. */
'use strict';
(function () {
  var h = GCS.h;
  var T = GCS.toolbar = {};
  var els = {};

  function chip(id, icon, label, onclick, cls) {
    var v = h('span', { class: 'v' }, '--');
    var c = h('div', { class: 'tb-chip ' + (cls || ''), id: 'tb-' + id, onclick: onclick },
      icon ? GCS.icon(icon) : null, h('div', { class: 't' }, h('span', { class: 'l' }, label), v));
    c.v = v;
    els[id] = c;
    return c;
  }
  function state(c, s) { c.classList.remove('ok', 'warn', 'bad', 'off'); if (s) c.classList.add(s); }
  function qbars(q, color) {
    var b = h('span', { class: 'qbar ' + color });
    [4, 7, 10, 13, 16].forEach(function (ht, i) {
      b.appendChild(h('i', { class: q > i * 20 ? 'on' : '', style: { height: ht + 'px' } }));
    });
    return b;
  }

  T.init = function () {
    var tb = GCS.$('#toolbar');
    // handset layout: the views are in this menu instead of the side rail
    tb.appendChild(h('div', { class: 'tb-chip tb-menu', title: 'Menu', onclick: function () { GCS.navDrawer(); } }, GCS.icon('menu')));
    tb.appendChild(h('div', { class: 'tb-brand' }, h('span', null, 'Dual', h('b', null, 'Link'))));
    tb.appendChild(chip('mode', null, 'Flight mode', T.modeMenu, 'tb-mode'));
    tb.appendChild(chip('armed', 'power', 'State', null, 'tb-armed'));
    els.links = h('div', { class: 'row', style: { margin: 0 } });
    tb.appendChild(els.links);
    tb.appendChild(chip('gps', 'gps', 'GPS', function () { location.hash = '#setup'; }));
    tb.appendChild(chip('batt', 'battery', 'Battery', function () { location.hash = '#setup'; }));
    tb.appendChild(chip('rc', 'rc', 'RC', function () { location.hash = '#setup'; }));
    tb.appendChild(chip('time', null, 'Flight', null));
    var bell = chip('msgs', 'bell', 'Messages', T.messages);
    els.badge = h('span', { class: 'badge hidden' }, '0');
    bell.appendChild(els.badge);
    tb.appendChild(bell);
    var fs = h('div', { class: 'tb-chip tb-fs', title: 'Fullscreen', onclick: function () { GCS.fullscreen.toggle(); } }, GCS.icon('expand'));
    tb.appendChild(fs);
    // handset layout: emergency stop always one tap away (still needs the typed confirmation)
    tb.appendChild(h('div', { class: 'tb-chip tb-kill', title: 'Emergency motor stop', onclick: function () { if (GCS.flyKill) GCS.flyKill(); } },
      GCS.icon('kill'), h('span', null, 'KILL')));
    GCS.vehicle.on('update', T.update);
    GCS.links.on('links', T.renderLinks);
    GCS.links.on('primary', T.renderLinks);
    GCS.links.on('tick', T.renderLinks);
    GCS.vehicle.on('statustext', function (m) {
      if (m.severity <= 4) { T.unread = (T.unread || 0) + 1; els.badge.textContent = T.unread; els.badge.classList.remove('hidden'); }
      if (m.severity <= 3) GCS.toast(m.sev, m.text, 'bad', 7000);
    });
    setInterval(function () { T.update(GCS.vehicle.s); }, 1000);
    T.update({});
  };

  T.renderLinks = function () {
    var box = els.links;
    GCS.clear(box);
    GCS.links.links.forEach(function (l) {
      var q = l.quality();
      var c = h('div', { class: 'tb-chip tb-link' + (l === GCS.links.primary ? ' primary' : ''),
                         onclick: function () { location.hash = '#settings'; } },
        GCS.icon(l.kind === 'radio' ? 'radio' : (l.kind === 'wifi' ? 'wifi' : 'link'), 'link-' + l.kind),
        h('div', { class: 't' }, h('span', { class: 'l' }, l.name + (l === GCS.links.primary ? ' • active' : '')),
          h('span', { class: 'v', title: l.statusText() }, !l.enabled ? 'off' : l.state !== 'open' ? 'no bridge'
            : !l.healthy() ? (l.bridgeError() ? 'link error' : 'no vehicle')
            : (l.stats.rttMs !== null ? l.stats.rttMs.toFixed(0) + ' ms' : 'up'))),
        qbars(q, 'link-' + l.kind));
      if (!l.enabled) state(c, 'off'); else if (!l.healthy()) state(c, 'bad'); else if (q < 50) state(c, 'warn');
      box.appendChild(c);
    });
    if (!GCS.links.links.length) {
      var c = h('div', { class: 'tb-chip bad', onclick: function () { location.hash = '#settings'; } },
        GCS.icon('link'), h('div', { class: 't' }, h('span', { class: 'l' }, 'Links'), h('span', { class: 'v' }, 'none')));
      box.appendChild(c);
    }
  };

  T.update = function () {
    var v = GCS.vehicle, s = v.s, con = v.connected();
    GCS.setText(els.mode.v, con ? (s.mode || '--') : 'Disconnected');
    state(els.mode, con ? null : 'bad');
    GCS.setText(els.armed.v, !con ? '--' : (s.armed ? 'ARMED' : 'Disarmed'));
    els.armed.classList.toggle('armed', !!(con && s.armed));
    var fix = s.gps_fix;
    GCS.setText(els.gps.v, fix === undefined ? '--' : (s.gps_fix_name + ' ' + GCS.fmt(s.satellites)));
    state(els.gps, fix === undefined ? null : (fix >= 3 ? 'ok' : (fix >= 2 ? 'warn' : 'bad')));
    var pct = s.battery_pct;
    if (s.battery_v === undefined) { els.battPct = null; els.batt.v._t = null; GCS.setText(els.batt.v, '--'); }
    else {
      if (!els.battPct) {                          // "54 %" + "23.0 V" (the voltage is hidden on handsets)
        GCS.clear(els.batt.v); els.batt.v._t = null;
        els.battPct = h('span'); els.battV = h('span', { class: 'tb-batt-v' });
        els.batt.v.appendChild(els.battPct); els.batt.v.appendChild(els.battV);
      }
      GCS.setText(els.battPct, GCS.fmt(pct, 0, '%'));
      GCS.setText(els.battV, ' ' + GCS.fmt(s.battery_v, 1, 'V'));
    }
    state(els.batt, pct === undefined || pct === null ? null : (pct > 35 ? 'ok' : (pct > 20 ? 'warn' : 'bad')));
    GCS.setText(els.rc.v, s.rc_count === undefined ? '--' : (s.rc_count ? (s.rc_rssi !== null && s.rc_rssi !== undefined ? Math.round(s.rc_rssi / 2.54) + '%' : s.rc_count + ' ch') : 'none'));
    state(els.rc, s.rc_count === undefined ? null : (s.rc_count ? 'ok' : 'warn'));
    GCS.setText(els.time.v, GCS.dur(v.flightTime()));
  };

  T.modeMenu = function () {
    var v = GCS.vehicle;
    if (!v.connected()) return GCS.toast('No vehicle', 'connect a link first', 'warn');
    var list = h('div', { class: 'cards', style: { gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))' } });
    var p = GCS.modal({ title: 'Flight mode', body: list, buttons: [{ label: 'Cancel', value: null }] });
    v.modes().forEach(function (m) {
      list.appendChild(h('button', { class: 'btn ' + (m === v.s.mode ? 'primary' : ''), onclick: function () {
        GCS.$('.modal-wrap').remove();
        v.setMode(m).then(function (r) { GCS.result('Mode ' + m, r); });
      } }, m));
    });
    return p;
  };

  T.messages = function () {
    T.unread = 0; els.badge.classList.add('hidden');
    var box = h('div', { style: { maxHeight: '60vh', overflowY: 'auto' } });
    GCS.vehicle.messages.slice().reverse().forEach(function (m) {
      box.appendChild(h('div', { class: 'msg s' + m.severity }, h('time', null, new Date(m.t).toLocaleTimeString()), m.sev + ': ' + m.text));
    });
    if (!GCS.vehicle.messages.length) box.appendChild(h('p', { class: 'dim' }, 'No messages from the vehicle yet.'));
    GCS.modal({ title: 'Vehicle messages', body: box, cls: 'wide' });
  };
})();
