/* PARAMS view: full parameter editor (QGC-style) backed by the vehicle. */
'use strict';
(function () {
  var h = GCS.h;
  var V = GCS.views.params = {};
  var root, groupsEl, tableEl, stateEl, q, modOnly, group = null, offs = [], shown = 300;
  var CRIT = /^(ATT_|MC_|MPC_|EKF2_|COM_|NAV_|GF_|RTL_|BAT|CA_|PWM_|SENS_|CAL_|CBRK_|FD_|SERVO|INS_|AHRS_|ATC_|PSC_|WPNAV_|FS_|FENCE_|ARMING_|MOT_|EK3_)/;

  V.mount = function (host) {
    root = host;
    var P = GCS.vehicle.params;
    q = h('input', { class: 'input param-search', type: 'search', placeholder: 'Search name or description', oninput: function () { shown = 300; renderTable(); } });
    modOnly = h('input', { type: 'checkbox', onchange: function () { shown = 300; renderTable(); } });
    stateEl = h('span', { class: 'dim param-state' });
    var bar = h('div', { class: 'row wrap param-bar', style: { padding: '10px 12px', borderBottom: '1px solid var(--line)' } },
      h('button', { class: 'btn primary sm', onclick: refresh, title: 'Load from vehicle' }, GCS.icon('refresh'), 'Load', h('span', { class: 'long' }, ' from vehicle')), q,
      h('label', { class: 'check', title: 'Only parameters changed from their default' }, modOnly, 'Changed', h('span', { class: 'long' }, ' from default')),
      h('button', { class: 'btn sm', onclick: saveFile }, GCS.icon('save'), 'Save file'),
      h('button', { class: 'btn sm', onclick: loadFile }, GCS.icon('open'), 'Load / compare file'),
      h('button', { class: 'btn sm', onclick: loadMeta }, GCS.icon('info'), 'Metadata…'),
      h('button', { class: 'btn sm warnb', onclick: reboot }, GCS.icon('refresh'), 'Reboot'),
      h('span', { class: 'spacer' }), stateEl);
    groupsEl = h('div', { class: 'param-groups' });
    tableEl = h('div', { class: 'param-table' });
    host.appendChild(bar);
    host.appendChild(h('div', { class: 'param-layout' }, groupsEl, tableEl));
    offs.push(P.on('progress', function (n, t) { if (P.state === 'loading') stateEl.textContent = 'Loading ' + n + ' / ' + (t || '?'); }));
    offs.push(P.on('state', function () { renderAll(); }));
    offs.push(P.on('metadata', function () { renderAll(); }));
    offs.push(P.on('metadata-state', function (st) {
      if (st.state === 'fetching') stateEl.textContent = 'Reading parameter descriptions from the vehicle… ' + (st.total ? Math.round(100 * st.got / st.total) + ' %' : '');
      else if (st.state === 'failed') stateEl.textContent = 'Vehicle metadata not available (' + (st.error || 'error') + '); using the built-in descriptions';
    }));
    offs.push(P.on('changed', function () { renderTable(); }));
    renderAll();
    if (P.state === 'idle' && GCS.vehicle.connected()) refresh();
  };
  V.unmount = function () { offs.forEach(function (f) { f(); }); offs = []; root = null; };

  function refresh() {
    if (!GCS.vehicle.connected()) return GCS.toast('No vehicle', '', 'bad');
    var radio = GCS.links.primary && GCS.links.primary.kind === 'radio';
    if (radio) GCS.toast('Loading over radio', 'this takes longer on the RF link', 'info');
    GCS.vehicle.params.fetchAll().then(function (r) {
      GCS.toast('Parameters ' + r.state, r.received + ' of ' + r.total + ' in ' + r.seconds.toFixed(1) + ' s', r.state === 'complete' ? 'ok' : 'warn');
    });
  }

  function renderAll() {
    var P = GCS.vehicle.params;
    stateEl.textContent = P.state === 'idle' ? 'Not loaded' : P.state + ': ' + P.list().length + ' parameters' +
      (P.metaSource === 'vehicle' ? ' • descriptions from the vehicle' : P.metaSource ? ' • built-in descriptions' : ' • no descriptions');
    var groups = {};
    P.list().forEach(function (n) { var g = P.group(n); groups[g] = (groups[g] || 0) + 1; });
    GCS.clear(groupsEl);
    var add = function (g, label, n) {
      groupsEl.appendChild(h('a', { class: group === g ? 'active' : '', onclick: function () { group = g; shown = 300; renderAll(); } },
        label, h('span', { class: 'faint' }, ' ' + n)));
    };
    add(null, 'All', P.list().length);
    Object.keys(groups).sort().forEach(function (g) { add(g, g, groups[g]); });
    renderTable();
  }

  function fmtVal(name) {
    var P = GCS.vehicle.params, v = P.get(name), md = P.meta[name] || {};
    if (md.values) for (var i = 0; i < md.values.length; i++) if (+md.values[i].value === +v) return v + ' – ' + md.values[i].description;
    if (P.isFloat(name)) v = +Number(v).toPrecision(md.decimals !== undefined && md.decimals !== null ? Math.max(md.decimals + 2, 3) : 7);
    return v + (md.units ? ' ' + md.units : '');
  }
  function isModified(name) {
    var P = GCS.vehicle.params, md = P.meta[name];
    return md && md.def !== undefined && md.def !== null && Math.abs(+md.def - +P.get(name)) > 1e-6 * Math.max(1, Math.abs(md.def));
  }

  function renderTable() {
    if (!tableEl) return;
    var P = GCS.vehicle.params, s = q.value.trim().toUpperCase();
    var rows = P.list().filter(function (n) {
      if (group !== null && P.group(n) !== group) return false;
      var md = P.meta[n] || {};
      if (s && n.indexOf(s) < 0 && String(md.short || '').toUpperCase().indexOf(s) < 0) return false;
      if (modOnly.checked && !isModified(n)) return false;
      return true;
    });
    GCS.clear(tableEl);
    if (!P.list().length) return tableEl.appendChild(h('p', { class: 'dim', style: { padding: '12px' } }, GCS.vehicle.connected() ? 'Press "Load from vehicle".' : 'No vehicle connected.'));
    var t = h('table', { class: 'tbl' }, h('tr', null, h('th', null, 'Name'), h('th', null, 'Value'), h('th', null, 'Description')));
    rows.slice(0, shown).forEach(function (n) {
      var md = P.meta[n] || {};
      t.appendChild(h('tr', { class: 'click' + (isModified(n) ? ' modified' : ''), onclick: function () { edit(n); } },
        h('td', { class: 'mono' }, CRIT.test(n) ? h('span', { class: 'warn', title: 'flight critical' }, '⚠ ') : null, n),
        h('td', { class: 'mono' }, fmtVal(n)), h('td', { class: 'dim' }, md.short || '')));
    });
    tableEl.appendChild(t);
    // a full name that the list download missed (lossy radio link): read it directly
    if (s && /^[A-Z0-9_]{3,16}$/.test(s) && !P.has(s) && GCS.vehicle.connected()) {
      tableEl.appendChild(h('div', { style: { padding: '10px' } },
        h('button', { class: 'btn sm primary', onclick: function () {
          this.disabled = true;
          P.ensure(s).then(function (ok) {
            if (ok) { renderAll(); edit(s); } else GCS.toast(s, 'the vehicle has no parameter with this name (or did not answer)', 'warn');
          });
        } }, GCS.icon('download'), 'Read ' + s + ' from vehicle')));
    }
    if (rows.length > shown) tableEl.appendChild(h('div', { style: { padding: '10px' } },
      h('button', { class: 'btn sm', onclick: function () { shown += 500; renderTable(); } }, 'Show more (' + (rows.length - shown) + ')')));
  }

  function edit(name) {
    var P = GCS.vehicle.params, md = P.meta[name] || {}, val = P.get(name);
    var input, getVal;
    if (md.bitmask) {
      var boxes = md.bitmask.map(function (b) {
        return h('label', { class: 'check', style: { display: 'flex', margin: '3px 0' } },
          h('input', { type: 'checkbox', 'data-bit': b.index, checked: ((+val >> b.index) & 1) === 1 }), b.description);
      });
      input = h('div', null, boxes);
      getVal = function () { var x = 0; GCS.$$('input[data-bit]', input).forEach(function (c) { if (c.checked) x |= 1 << +c.getAttribute('data-bit'); }); return x; };
    } else if (md.values) {
      input = h('select', { class: 'input wide' }, md.values.map(function (o) { return h('option', { value: o.value, selected: +o.value === +val }, o.value + ' – ' + o.description); }));
      if (!md.values.some(function (o) { return +o.value === +val; })) input.insertBefore(h('option', { value: val, selected: true }, val + ' – (current value, not in the list)'), input.firstChild);
      getVal = function () { return parseFloat(input.value); };
    } else {
      input = h('input', { class: 'input wide', type: 'number', step: 'any', value: P.isFloat(name) ? +Number(val).toPrecision(7) : val });
      getVal = function () { return parseFloat(input.value); };
    }
    var err = h('div', { class: 'bad' });
    var body = h('div', null,
      CRIT.test(name) ? h('div', { class: 'msg s4' }, 'Flight-critical parameter. A wrong value can cause loss of control. Change on the ground and verify.') : null,
      h('p', null, h('b', null, md.short || '')),
      md.long ? h('p', { class: 'dim', style: { whiteSpace: 'pre-wrap', fontSize: '13px' } }, md.long) : null,
      h('div', { class: 'kv', style: { margin: '8px 0' } },
        h('span', null, 'Type'), h('span', null, P.typeName(name)), h('span', null, 'Units'), h('span', null, md.units || '-'),
        h('span', null, 'Range'), h('span', null, (md.min !== undefined && md.min !== null ? md.min : '-') + ' … ' + (md.max !== undefined && md.max !== null ? md.max : '-')),
        h('span', null, 'Default'), h('span', null, md.def === undefined || md.def === null ? '-' : String(md.def)),
        h('span', null, 'Vehicle value'), h('span', null, fmtVal(name))),
      md.reboot ? h('div', { class: 'msg s4' }, 'Reboot required for this change to take effect.') : null,
      input, err);
    GCS.modal({ title: name, body: body, buttons: [
      { label: 'Cancel', value: null },
      md.def !== undefined && md.def !== null ? { label: 'Reset to default', value: 'default' } : null,
      { label: 'Re-read', value: 'read' },
      { label: 'Save to vehicle', cls: CRIT.test(name) ? 'warnb' : 'primary', value: function () {
        var x = getVal(), e = P.validate(name, x);
        if (e && !/min|max/.test(e)) { err.textContent = e; return undefined; }
        if (e) { err.textContent = e + ' — press again to force'; if (!input._forced) { input._forced = true; return undefined; } }
        return { v: x };
      } }].filter(Boolean) }).then(function (r) {
      if (!r) return;
      if (r === 'read') return P.read(name).then(function (x) { GCS.toast(name, x ? 'vehicle value ' + x.value : 'no reply', x ? 'ok' : 'bad'); renderTable(); });
      var target = r === 'default' ? +md.def : r.v;
      P.set(name, target).then(function (res) {
        GCS.toast(name + (res.ok ? ' saved' : ' NOT saved'), res.ok ? 'vehicle now ' + res.value + (md.reboot ? ' (reboot required)' : '') : res.error, res.ok ? 'ok' : 'bad');
        renderTable();
      });
    });
  }

  function saveFile() {
    var P = GCS.vehicle.params;
    if (!P.list().length) return GCS.toast('Nothing to save', 'load parameters first', 'warn');
    GCS.download('vehicle' + GCS.vehicle.sysid + '_' + new Date().toISOString().slice(0, 10) + '.params', P.toFile(), 'text/plain');
  }

  function loadFile() {
    var P = GCS.vehicle.params;
    GCS.pickFile('.params,.param,.txt').then(function (f) {
      if (!f) return;
      var want = GCS.core.ParamManager.parseFile(f.text);
      var diff = Object.keys(want).filter(function (n) { return P.has(n) && Math.abs(P.get(n) - want[n]) > 1e-6 * Math.max(1, Math.abs(want[n])); });
      var missing = Object.keys(want).filter(function (n) { return !P.has(n); });
      var t = h('table', { class: 'tbl' }, h('tr', null, h('th', null, h('input', { type: 'checkbox', checked: true, onchange: function () {
        var on = this.checked; GCS.$$('input[data-n]', t).forEach(function (c) { c.checked = on; }); } })), h('th', null, 'Name'), h('th', null, 'Vehicle'), h('th', null, 'File')));
      diff.forEach(function (n) {
        t.appendChild(h('tr', null, h('td', null, h('input', { type: 'checkbox', 'data-n': n, checked: true })), h('td', { class: 'mono' }, CRIT.test(n) ? '⚠ ' + n : n),
          h('td', { class: 'num' }, String(P.get(n))), h('td', { class: 'num' }, String(want[n]))));
      });
      var body = h('div', null, h('p', null, diff.length + ' differences, ' + missing.length + ' names not on this vehicle.'), diff.length ? t : null);
      GCS.modal({ title: 'Compare with ' + f.name, body: body, cls: 'wide', buttons: [{ label: 'Close', value: null },
        diff.length ? { label: 'Write selected to vehicle', cls: 'warnb', value: function (b) {
          return GCS.$$('input[data-n]:checked', b).map(function (c) { return c.getAttribute('data-n'); });
        } } : null].filter(Boolean) }).then(function (names) {
        if (!names || !names.length) return;
        var okN = 0, bad = [];
        names.reduce(function (p, n) {
          return p.then(function () { return P.set(n, want[n]).then(function (r) { if (r.ok) okN++; else bad.push(n); }); });
        }, Promise.resolve()).then(function () {
          GCS.toast('Wrote ' + okN + ' / ' + names.length, bad.length ? 'failed: ' + bad.join(', ') : 'all confirmed by vehicle', bad.length ? 'bad' : 'ok');
          renderTable();
        });
      });
    });
  }

  function loadMeta() {
    GCS.modal({ title: 'Parameter metadata', body: h('div', null,
      h('p', null, 'Descriptions, ranges and options come from a metadata file that should match the vehicle firmware.'),
      h('p', { class: 'dim' }, 'PX4: parameters.json from your firmware build (build/<target>/parameters.json). ArduPilot: apm.pdef.json from autotest.ardupilot.org/Parameters/<vehicle>/. ' +
        'Bundled: PX4 metadata in web/metadata/px4_parameters.json (replace it with your firmware’s file).'),
      h('p', null, 'Current: ' + (GCS.vehicle.params.metaSource || 'none'))),
      buttons: [{ label: 'Close', value: null }, { label: 'Load file…', cls: 'primary', value: 'load' }] }).then(function (r) {
      if (r !== 'load') return;
      GCS.pickFile('.json').then(function (f) {
        if (!f) return;
        try { var n = GCS.vehicle.params.loadMetadata(JSON.parse(f.text), f.name); GCS.toast('Metadata loaded', n + ' definitions', 'ok'); }
        catch (e) { GCS.toast('Invalid metadata', e.message, 'bad'); }
      });
    });
  }

  function reboot() {
    if (!GCS.vehicle.connected()) return;
    GCS.confirm('Reboot autopilot', 'Only on the ground. The link drops for a few seconds.', 'Reboot', 'danger').then(function (ok) {
      if (ok) GCS.vehicle.reboot().then(function (r) { GCS.result('Reboot', r); });
    });
  }
})();
