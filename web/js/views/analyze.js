/* ANALYZE view: MAVLink inspector (all links), live plotter, MAVLink shell,
 * onboard log download, telemetry recording, link statistics. */
'use strict';
(function () {
  var h = GCS.h;
  var A = GCS.views.analyze = {};
  var pane, offs = [], timers = [], charts = [];
  var plotSel = [];          // "MSG.field"

  A.mount = function (host) {
    var page = h('div', { class: 'page' });
    pane = h('div', { style: { marginTop: '14px' } });
    page.appendChild(GCS.tabs([{ id: 'inspector', label: 'MAVLink inspector', icon: 'eye' }, { id: 'plot', label: 'Plot', icon: 'analyze' },
      { id: 'links', label: 'Link statistics', icon: 'link' }, { id: 'shell', label: 'Console', icon: 'terminal' },
      { id: 'logs', label: 'Onboard logs', icon: 'download' }, { id: 'tlog', label: 'Telemetry log', icon: 'record' }], show));
    page.appendChild(pane);
    host.appendChild(page);
  };
  A.unmount = function () { cleanup(); pane = null; };
  function cleanup() {
    offs.forEach(function (f) { f(); }); offs = [];
    timers.forEach(clearInterval); timers = [];
    charts.forEach(function (c) { c.destroy(); }); charts = [];
    if (GCS.vehicle.shell.open) GCS.vehicle.shell.stop();
  }
  function show(id) {
    cleanup(); GCS.clear(pane);
    ({ inspector: inspector, plot: plot, links: links, shell: shell, logs: logs, tlog: tlog })[id]();
  }

  /* ------------------------------------------------------------ inspector */
  function inspector() {
    var latest = {}, counts = {}, sel = null, linkFilter = 'primary';
    var list = h('div', { class: 'list' }), detail = h('div', { class: 'detail' });
    var lsel = h('select', { class: 'input', onchange: function () { linkFilter = this.value; latest = {}; counts = {}; } },
      h('option', { value: 'primary' }, 'Primary link'),
      GCS.links.links.map(function (l) { return h('option', { value: l.url }, l.name); }));
    pane.appendChild(h('div', { class: 'row', style: { marginBottom: '8px' } }, h('span', { class: 'dim' }, 'Source'), lsel));
    pane.appendChild(h('div', { class: 'inspector card', style: { padding: 0 } }, list, detail));
    offs.push(GCS.links.on('any', function (m, link) {
      if (linkFilter === 'primary' ? link !== GCS.links.primary : link.url !== linkFilter) return;
      var k = m._sysid + ':' + m._compid + ' ' + m._name;
      latest[k] = m; counts[k] = (counts[k] || 0) + 1;
    }));
    var last = {}, rates = {}, t0 = performance.now();
    timers.push(setInterval(function () {
      var dt = (performance.now() - t0) / 1000; t0 = performance.now();
      Object.keys(counts).forEach(function (k) { rates[k] = (counts[k] - (last[k] || 0)) / dt; last[k] = counts[k]; });
      GCS.clear(list);
      Object.keys(latest).sort(function (a, b) { return a.split(' ')[1] < b.split(' ')[1] ? -1 : 1; }).forEach(function (k) {
        list.appendChild(h('div', { class: 'item-h' + (k === sel ? ' sel' : ''), style: { background: k === sel ? 'var(--bg3)' : '' },
          onclick: function () { sel = k; } }, h('div', { class: 'ttl mono', style: { fontSize: '12px' } }, k.split(' ')[1]),
          h('span', { class: 'sub' }, (rates[k] || 0).toFixed(1) + ' Hz')));
      });
      GCS.clear(detail);
      if (!sel || !latest[sel]) { detail.appendChild(h('p', { class: 'dim' }, 'Select a message.')); return; }
      var m = latest[sel];
      detail.appendChild(h('h3', null, m._name, h('span', { class: 'dim', style: { fontWeight: 400, marginLeft: '8px' } },
        'id ' + m._id + ' • sys ' + m._sysid + ' comp ' + m._compid)));
      var t = h('table', { class: 'tbl' });
      Object.keys(m).filter(function (f) { return f[0] !== '_'; }).forEach(function (f) {
        var v = m[f], num = typeof v === 'number';
        var key = m._name + '.' + f;
        t.appendChild(h('tr', null, h('td', { class: 'mono' }, f),
          h('td', { class: 'mono' }, Array.isArray(v) ? JSON.stringify(v) : String(num && !Number.isInteger(v) ? +v.toPrecision(7) : v)),
          h('td', null, num ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: plotSel.indexOf(key) >= 0, onchange: function () {
            if (this.checked) { if (plotSel.length < 8) plotSel.push(key); } else plotSel = plotSel.filter(function (x) { return x !== key; });
          } }), 'plot') : null)));
      });
      detail.appendChild(t);
    }, 500));
  }

  /* ------------------------------------------------------------ plot */
  function plot() {
    if (!plotSel.length) plotSel = ['ATTITUDE.roll', 'ATTITUDE.pitch'];
    var cv = h('canvas', { class: 'chart', style: { height: '420px' } });
    var win = h('select', { class: 'input' }, [10, 30, 60, 120].map(function (s) { return h('option', { value: s, selected: s === 30 }, s + ' s'); }));
    pane.appendChild(h('div', { class: 'card' }, h('div', { class: 'row wrap', style: { marginBottom: '8px' } },
      h('b', null, 'Plotting: '), h('span', { class: 'mono' }, plotSel.join(', ')), h('span', { class: 'spacer' }), win,
      h('span', { class: 'dim' }, 'Pick fields with "plot" in the MAVLink inspector.')), cv));
    var ch = new GCS.Chart(cv, { seconds: 30 });
    charts.push(ch);
    win.onchange = function () { ch.window = +win.value * 1000; };
    plotSel.forEach(function (k) { ch.addSeries(k); });
    offs.push(GCS.links.on('message', function (m) {
      plotSel.forEach(function (k) {
        var p = k.split('.');
        if (p[0] === m._name) ch.push(k, m[p[1]]);
      });
    }));
  }

  /* ------------------------------------------------------------ links */
  function links() {
    var box = h('div', { class: 'cards' });
    pane.appendChild(box);
    timers.push(setInterval(function () {
      GCS.clear(box);
      GCS.links.links.forEach(function (l) {
        var s = l.stats;
        box.appendChild(h('div', { class: 'card' }, h('h3', null, GCS.icon(l.kind === 'radio' ? 'radio' : 'wifi', 'link-' + l.kind), l.name,
          l === GCS.links.primary ? h('span', { class: 'pill ok', style: { marginLeft: '8px' } }, 'PRIMARY') : null),
          h('div', { class: 'kv' },
            h('span', null, 'URL'), h('span', { class: 'mono', style: { fontSize: '11px' } }, l.url),
            h('span', null, 'State'), h('span', null, l.state + (l.healthy() ? ', vehicle OK' : '')),
            h('span', null, 'Priority / kind'), h('span', null, l.priority + ' / ' + l.kind),
            h('span', null, 'Quality'), h('span', null, l.quality() + ' %'),
            h('span', null, 'Round trip'), h('span', null, GCS.fmt(s.rttMs, 1, 'ms')),
            h('span', null, 'Packet loss'), h('span', null, GCS.fmt(s.lossPct, 1, '%')),
            h('span', null, 'Heartbeat age'), h('span', null, isFinite(l.hbAge()) ? l.hbAge().toFixed(1) + ' s' : '--'),
            h('span', null, 'Receive'), h('span', null, GCS.bytes(s.rxBps) + '/s, ' + s.pps.toFixed(0) + ' msg/s'),
            h('span', null, 'Totals rx / tx'), h('span', null, GCS.bytes(s.rxBytes) + ' / ' + GCS.bytes(s.txBytes)),
            h('span', null, 'Radio RSSI'), h('span', null, s.rssi === null ? '--' : s.rssi + ' / remote ' + s.remrssi),
            h('span', null, 'Reconnects'), h('span', null, String(s.failures)),
            h('span', null, 'CRC errors'), h('span', null, String(l.parser.stats.crcErrors)))));
      });
    }, 1000));
  }

  /* ------------------------------------------------------------ shell */
  function shell() {
    var v = GCS.vehicle;
    if (!v.fw.shell) { pane.appendChild(h('p', { class: 'dim' }, 'The MAVLink shell is available for PX4 (nsh).')); return; }
    var term = h('div', { class: 'term' });
    var hist = [], hi = 0;
    var inp = h('input', { class: 'input wide mono', placeholder: 'nsh command, e.g.  help, top once, listener vehicle_status, dmesg' });
    pane.appendChild(h('div', { class: 'card' }, term, h('div', { class: 'row', style: { marginTop: '8px' } }, inp,
      h('button', { class: 'btn sm', onclick: function () { v.shell.write('\x03'); } }, 'Ctrl-C'))));
    offs.push(v.shell.on('data', function (t) {
      term.appendChild(document.createTextNode(t.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')));
      term.scrollTop = term.scrollHeight;
    }));
    inp.onkeydown = function (e) {
      if (e.key === 'Enter') { hist.push(inp.value); hi = hist.length; v.shell.write(inp.value + '\n'); inp.value = ''; }
      else if (e.key === 'ArrowUp' && hi > 0) { inp.value = hist[--hi]; }
      else if (e.key === 'ArrowDown' && hi < hist.length) { inp.value = hist[++hi] || ''; }
    };
    v.shell.start();
    setTimeout(function () { inp.focus(); }, 100);
  }

  /* ------------------------------------------------------------ onboard logs */
  function logs() {
    var v = GCS.vehicle, box = h('div');
    var prog = h('div', { class: 'progress hidden' }, h('div'));
    pane.appendChild(h('div', { class: 'card' },
      h('div', { class: 'row wrap' }, h('button', { class: 'btn primary sm', onclick: refresh }, GCS.icon('refresh'), 'List logs'),
        h('button', { class: 'btn sm', onclick: function () { v.logs.cancel(); } }, 'Cancel download'),
        h('button', { class: 'btn sm danger', onclick: function () {
          GCS.confirm('Erase all logs', 'Delete every log stored on the vehicle?', 'Erase', 'danger').then(function (ok) { if (ok) v.logs.eraseAll().then(render); });
        } }, GCS.icon('trash'), 'Erase all'),
        GCS.links.primary && GCS.links.primary.kind === 'radio' ? h('span', { class: 'warn' }, 'Primary link is the radio: downloads will be very slow.') : null),
      h('div', { style: { margin: '10px 0' } }, prog), box));
    function render(list) {
      GCS.clear(box);
      var t = h('table', { class: 'tbl' }, h('tr', null, h('th', null, 'Id'), h('th', null, 'Date'), h('th', null, 'Size'), h('th', null, '')));
      (list || v.logs.entries).forEach(function (e) {
        t.appendChild(h('tr', null, h('td', null, String(e.id)), h('td', null, e.time ? e.time.toLocaleString() : '-'),
          h('td', { class: 'num' }, GCS.bytes(e.size)), h('td', null, h('button', { class: 'btn sm', onclick: function () { dl(e); } }, GCS.icon('download'), 'Download'))));
      });
      box.appendChild(t);
    }
    function refresh() {
      if (!v.connected()) return GCS.toast('No vehicle', '', 'bad');
      GCS.clear(box).appendChild(h('p', { class: 'dim' }, 'Requesting log list…'));
      v.logs.list().then(render);
    }
    function dl(e) {
      prog.classList.remove('hidden');
      var t0 = performance.now();
      v.logs.download(e, function (n, total) {
        prog.firstChild.style.width = (100 * n / total) + '%';
        prog.title = GCS.bytes(n) + ' / ' + GCS.bytes(total) + ' at ' + GCS.bytes(n / ((performance.now() - t0) / 1000)) + '/s';
      }).then(function (blob) {
        GCS.download('log_' + e.id + (v.fw.name === 'PX4' ? '.ulg' : '.bin'), blob);
        GCS.toast('Log ' + e.id + ' downloaded', GCS.bytes(blob.size), 'ok');
      }).catch(function (err) { GCS.toast('Download stopped', err.message, 'warn'); });
    }
    if (v.logs.entries.length) render(); else if (v.connected()) refresh();
  }

  /* ------------------------------------------------------------ tlog */
  function tlog() {
    var T = GCS.tlog, st = h('div', { class: 'kv' });
    var btn = h('button', { class: 'btn primary', onclick: function () { if (T.recording) T.stop(); else T.start(); upd(); } });
    pane.appendChild(h('div', { class: 'card' }, h('h3', null, GCS.icon('record'), 'Telemetry log (.tlog)'),
      h('p', { class: 'dim' }, 'Records every MAVLink packet from the primary link with timestamps, in the .tlog format read by QGroundControl, Mission Planner and pymavlink.'),
      st, h('div', { class: 'row', style: { marginTop: '10px' } }, btn,
        h('button', { class: 'btn', onclick: function () { if (!T.bytes) return GCS.toast('Nothing recorded', '', 'warn'); GCS.download(T.filename(), T.blob()); } },
          GCS.icon('download'), 'Download'))));
    function upd() {
      btn.textContent = T.recording ? 'Stop recording' : 'Start recording';
      btn.className = 'btn ' + (T.recording ? 'danger' : 'primary');
      GCS.clear(st);
      [['State', T.recording ? 'recording' : 'stopped'], ['Started', T.started ? T.started.toLocaleTimeString() : '-'],
       ['Packets', String(T.packets)], ['Size', GCS.bytes(T.bytes)]].forEach(function (r) { st.appendChild(h('span', null, r[0])); st.appendChild(h('span', null, r[1])); });
    }
    upd();
    timers.push(setInterval(upd, 1000));
  }
})();
