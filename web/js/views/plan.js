/* PLAN view: mission editor (any MAV_CMD with parameter metadata), survey
 * polygons, geofence (inclusion/exclusion polygons and circles), rally points,
 * upload / download / clear for all three, .plan and .waypoints files. */
'use strict';
(function () {
  var h = GCS.h;
  var P = GCS.views.plan = {};
  var plan = GCS.plan = { items: [], fence: [], rally: [], home: null, speed: 5 };
  var root, side, body, statsEl, tool = null, sel = null, tab = 'mission', drawPts = [], offs = [];
  var defaultAlt = 30;

  var GROUPS = [
    ['Navigation', [16, 22, 21, 20, 19, 17, 18, 31, 82, 84, 85, 93]],
    ['Actions', [178, 195, 197, 206, 2000, 2001, 2500, 2501, 1000, 183, 177, 211, 3000, 203]],
    ['Conditions', [112, 114, 115]]
  ];
  var LOC_PARAMS = { 5: 1, 6: 1, 7: 1 };

  function cmdName(c) {
    var d = MAV.commands[c];
    if (!d) return 'Command ' + c;
    return d.name.replace('MAV_CMD_', '').replace('NAV_', '').replace('DO_', '').replace('CONDITION_', '').toLowerCase()
      .replace(/_/g, ' ').replace(/^./, function (x) { return x.toUpperCase(); });
  }
  function isLoc(c) { return !!GCS.planutil.NAV_LOC[c]; }
  function homeLL() {
    var s = GCS.vehicle.s;
    if (s.home) return [s.home.lat, s.home.lon, s.home.alt];
    return plan.home;
  }

  /* expanded simple items for upload / stats */
  function expanded() {
    var out = [];
    plan.items.forEach(function (it) {
      if (it.kind === 'survey') {
        it.gen = GCS.survey.generate(it.polygon, it.cfg);
        it.gen.items.forEach(function (x) { out.push(x); });
      } else out.push(it);
    });
    return out;
  }
  P.expanded = expanded;

  /* ------------------------------------------------------------ mount */
  P.mount = function (host) {
    root = host;
    GCS.views.current = 'plan';
    GCS.map.showVehicleOverlay(false);
    var tools = h('div', { class: 'plan-tools' });
    [['wp', 'Waypoint', 'waypoint'], ['survey', 'Survey', 'survey'], ['fence', 'Fence', 'polygon'], ['circle', 'Fence ○', 'circle'],
     ['rally', 'Rally', 'flag']].forEach(function (t) {
      tools.appendChild(h('button', { class: 'btn', 'data-tool': t[0], onclick: function () { setTool(tool === t[0] ? null : t[0]); } },
        GCS.icon(t[2]), t[1]));
    });
    tools.appendChild(h('button', { class: 'btn', onclick: function () { side.classList.toggle('collapsed'); } }, GCS.icon('menu'), 'List'));
    tools.appendChild(h('button', { class: 'btn', onclick: function () {
      var pts = [];
      expanded().forEach(function (it) { if (isLoc(it.command)) pts.push([it.lat, it.lon]); });
      plan.fence.forEach(function (f) { if (f.vertices) pts = pts.concat(f.vertices); });
      if (pts.length) GCS.map.leaflet.fitBounds(L.latLngBounds(pts).pad(0.2));
    } }, GCS.icon('center'), 'Fit'));
    statsEl = h('div', { class: 'plan-stats panel' });
    body = h('div', { class: 'body' });
    var tabs = GCS.tabs([{ id: 'mission', label: 'Mission', icon: 'plan' }, { id: 'fence', label: 'Fence', icon: 'polygon' },
                         { id: 'rally', label: 'Rally', icon: 'flag' }], function (id) { tab = id; renderList(); }, tab);
    var foot = h('div', { class: 'foot' },
      h('div', { class: 'row wrap' },
        h('button', { class: 'btn primary sm', onclick: upload, title: 'Upload mission, fence and rally to the vehicle' }, GCS.icon('upload'), 'Upload'),
        h('button', { class: 'btn sm', onclick: download, title: 'Download from the vehicle' }, GCS.icon('download'), 'Download'),
        h('button', { class: 'btn sm', onclick: clearVehicle, title: 'Clear the vehicle\'s mission, fence and rally' }, GCS.icon('trash'), 'Clear vehicle')),
      h('div', { class: 'row wrap', style: { marginTop: '6px' } },
        h('button', { class: 'btn sm', onclick: newPlan, title: 'New plan' }, GCS.icon('plus'), 'New'),
        h('button', { class: 'btn sm', onclick: openFile, title: 'Open .plan or .waypoints file' }, GCS.icon('open'), 'Open'),
        h('button', { class: 'btn sm', onclick: function () { saveFile('plan'); }, title: 'Save as QGroundControl .plan' }, GCS.icon('save'), '.plan'),
        h('button', { class: 'btn sm', onclick: function () { saveFile('wpl'); }, title: 'Save as .waypoints (QGC WPL 110)' }, GCS.icon('save'), '.waypoints')));
    side = h('div', { class: 'plan-side' }, tabs, body, foot);
    host.appendChild(tools); host.appendChild(statsEl); host.appendChild(side);
    GCS.map.onClick = onMapClick;
    offs.push(GCS.vehicle.on('home', redraw));
    if (!plan.items.length && !plan.fence.length && GCS.vehicle.connected() && GCS.vehicle.mission.onVehicle[0]) loadFromVehicle();
    redraw();
  };
  P.unmount = function () {
    offs.forEach(function (f) { f(); }); offs = [];
    GCS.map.onClick = null; setTool(null);
    ['plan', 'planfence', 'planrally', 'survey', 'draw'].forEach(function (k) { GCS.map.layer(k).clearLayers(); });
    GCS.views.current = null;
  };

  function setTool(t) {
    tool = t; drawPts = [];
    GCS.$$('.plan-tools [data-tool]').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-tool') === t); });
    if (GCS.map.layer('draw')) GCS.map.layer('draw').clearLayers();
    if (t === 'survey' || t === 'fence') GCS.toast(t === 'survey' ? 'Survey area' : 'Fence polygon', 'Tap the corners; tap the first corner (or the tool again) to finish', 'info', 5000);
    if (t === 'fence' || t === 'circle') { tab = 'fence'; }
    if (t === 'rally') { tab = 'rally'; }
    if (t === 'wp' || t === 'survey') { tab = 'mission'; }
    var tb = side && side.querySelector('.tabs');
    if (t && tb && tb.select) tb.select(tab);
  }

  /* ------------------------------------------------------------ map clicks */
  function onMapClick(ll) {
    var p = [ll.lat, ll.lng];
    if (tool === 'wp') {
      if (!plan.items.length) {
        plan.items.push({ uid: GCS.newUid(), kind: 'simple', command: 22, frame: 3, param1: 0, param2: 0, param3: 0, param4: NaN,
                          lat: p[0], lon: p[1], alt: defaultAlt });
      }
      var it = { uid: GCS.newUid(), kind: 'simple', command: 16, frame: 3, param1: 0, param2: 0, param3: 0, param4: NaN,
                 lat: p[0], lon: p[1], alt: defaultAlt, autocontinue: 1 };
      var idx = sel ? plan.items.indexOf(sel) + 1 : plan.items.length;
      if (idx <= 0) idx = plan.items.length;
      plan.items.splice(idx, 0, it);
      sel = it;
      redraw();
    } else if (tool === 'survey' || tool === 'fence') {
      if (drawPts.length >= 3 && GCS.map.leaflet.distance(ll, L.latLng(drawPts[0])) < 8 * Math.pow(2, 19 - GCS.map.leaflet.getZoom())) return finishPoly();
      drawPts.push(p);
      var g = GCS.map.layer('draw');
      g.clearLayers();
      if (drawPts.length > 1) L.polyline(drawPts.concat([drawPts[0]]), { color: '#ff9800', dashArray: '4 4' }).addTo(g);
      drawPts.forEach(function (q, i) {
        var m = L.marker(q, { icon: L.divIcon({ className: '', html: '<div class="mk-vtx"></div>', iconSize: [20, 20], iconAnchor: [10, 10] }) });
        if (i === 0) m.on('click', finishPoly);
        m.addTo(g);
      });
    } else if (tool === 'circle') {
      GCS.prompt('Circular fence', 'Radius (m)', 50, 'number').then(function (r) {
        if (!r) return;
        plan.fence.push({ uid: GCS.newUid(), kind: 'circle', inclusion: true, center: p, radius: +r });
        setTool(null); redraw();
      });
    } else if (tool === 'rally') {
      plan.rally.push({ uid: GCS.newUid(), lat: p[0], lon: p[1], alt: defaultAlt });
      redraw();
    }
  }
  function finishPoly() {
    if (drawPts.length < 3) return GCS.toast('Need 3 corners', '', 'warn');
    if (tool === 'survey') {
      var s = { uid: GCS.newUid(), kind: 'survey', polygon: drawPts.slice(), cfg: Object.assign({}, GCS.survey.DEFAULT_CFG, { alt: defaultAlt }) };
      if (!plan.items.length) {
        var c = drawPts[0];
        plan.items.push({ uid: GCS.newUid(), kind: 'simple', command: 22, frame: 3, param4: NaN, lat: c[0], lon: c[1], alt: defaultAlt });
      }
      plan.items.push(s); sel = s;
    } else {
      plan.fence.push({ uid: GCS.newUid(), kind: 'polygon', inclusion: true, vertices: drawPts.slice() });
    }
    setTool(null); redraw();
  }

  /* ------------------------------------------------------------ drawing */
  function redraw() {
    if (!root) return;
    var exp = expanded();
    var g = GCS.map.layer('plan'), sv = GCS.map.layer('survey'), fl = GCS.map.layer('planfence'), rl = GCS.map.layer('planrally');
    g.clearLayers(); sv.clearLayers(); fl.clearLayers(); rl.clearLayers();
    var home = homeLL();
    var path = home ? [[home[0], home[1]]] : [];
    var n = 0;
    plan.items.forEach(function (it) {
      if (it.kind === 'survey') {
        var poly = L.polygon(it.polygon, { color: '#3fcf6e', weight: 2, fillOpacity: .08 }).addTo(sv);
        poly.on('click', function () { sel = it; tab = 'mission'; renderList(); });
        it.gen.lines.forEach(function (ln) { path.push(ln[0], ln[1]); });
        L.polyline(it.gen.lines.reduce(function (a, l) { return a.concat(l); }, []), { color: '#3fcf6e', weight: 1.5, opacity: .9 }).addTo(sv);
        if (it === sel) it.polygon.forEach(function (v, k) {
          var m = L.marker(v, { draggable: true, icon: L.divIcon({ className: '', html: '<div class="mk-vtx"></div>', iconSize: [20, 20], iconAnchor: [10, 10] }) });
          m.on('drag', function () { var q = m.getLatLng(); it.polygon[k] = [q.lat, q.lng]; });
          m.on('dragend', redraw);
          m.on('contextmenu', function () { if (it.polygon.length > 3) { it.polygon.splice(k, 1); redraw(); } });
          m.addTo(sv);
          var nx = it.polygon[(k + 1) % it.polygon.length];
          var mid = L.marker([(v[0] + nx[0]) / 2, (v[1] + nx[1]) / 2], { icon: L.divIcon({ className: '', html: '<div class="mk-vtx mid"></div>', iconSize: [14, 14], iconAnchor: [7, 7] }) });
          mid.on('click', function () { it.polygon.splice(k + 1, 0, [(v[0] + nx[0]) / 2, (v[1] + nx[1]) / 2]); redraw(); });
          mid.addTo(sv);
        });
        return;
      }
      if (!isLoc(it.command) || (!it.lat && !it.lon)) return;
      n++;
      if (it.command !== 195) path.push([it.lat, it.lon]);
      var cls = (it === sel ? 'sel ' : '') + (it.command === 22 ? 'takeoff' : it.command === 21 ? 'land' : '');
      var m = L.marker([it.lat, it.lon], { draggable: true, icon: GCS.map.wpIcon(it.command === 22 ? 'T' : it.command === 21 ? 'L' : it.command === 195 ? 'R' : n, cls) });
      m.on('click', function () { sel = it; tab = 'mission'; renderList(); redraw(); });
      m.on('dragend', function () { var q = m.getLatLng(); it.lat = q.lat; it.lon = q.lng; redraw(); });
      m.addTo(g);
    });
    if (exp.length && exp[exp.length - 1].command === 20 && home) path.push([home[0], home[1]]);
    if (path.length > 1) L.polyline(path, { color: '#2ea6ff', weight: 3, opacity: .9 }).addTo(g);
    plan.fence.forEach(function (f) {
      var col = f.inclusion ? '#3fcf6e' : '#ff5c5c';
      var shape = f.kind === 'polygon'
        ? L.polygon(f.vertices, { color: col, weight: 2, dashArray: '6 4', fillOpacity: f.inclusion ? .04 : .18 })
        : L.circle(f.center, { radius: f.radius, color: col, weight: 2, dashArray: '6 4', fillOpacity: f.inclusion ? .04 : .18 });
      shape.addTo(fl);
      if (f.kind === 'polygon') f.vertices.forEach(function (v, k) {
        var m = L.marker(v, { draggable: true, icon: L.divIcon({ className: '', html: '<div class="mk-vtx"></div>', iconSize: [20, 20], iconAnchor: [10, 10] }) });
        m.on('dragend', function () { var q = m.getLatLng(); f.vertices[k] = [q.lat, q.lng]; redraw(); });
        if (tab === 'fence') m.addTo(fl);
      });
      else if (tab === 'fence') {
        var c = L.marker(f.center, { draggable: true, icon: L.divIcon({ className: '', html: '<div class="mk-vtx"></div>', iconSize: [20, 20], iconAnchor: [10, 10] }) });
        c.on('dragend', function () { var q = c.getLatLng(); f.center = [q.lat, q.lng]; redraw(); });
        c.addTo(fl);
      }
    });
    plan.rally.forEach(function (r, i) {
      var m = L.marker([r.lat, r.lon], { draggable: true, icon: L.divIcon({ className: '', html: '<div class="mk-rally">R' + (i + 1) + '</div>', iconSize: [24, 24], iconAnchor: [12, 12] }) });
      m.on('dragend', function () { var q = m.getLatLng(); r.lat = q.lat; r.lon = q.lng; });
      m.addTo(rl);
    });
    renderStats(exp);
    renderList();
  }
  P.redraw = redraw;

  function renderStats(exp) {
    var home = homeLL(), d = 0, maxAlt = 0, maxDist = 0, hold = 0, prev = home ? [home[0], home[1]] : null, speed = GCS.settings.get('missionSpeed');
    exp.forEach(function (it) {
      if (it.command === 178 && it.param2 > 0) speed = it.param2;
      if (it.command === 16 || it.command === 19) hold += it.command === 19 ? (it.param1 || 0) : (it.param1 || 0);
      if (!isLoc(it.command) || it.command === 195 || (!it.lat && !it.lon)) return;
      var p = [it.lat, it.lon];
      if (prev) d += GCS.geo.distance(prev, p);
      if (home) maxDist = Math.max(maxDist, GCS.geo.distance([home[0], home[1]], p));
      maxAlt = Math.max(maxAlt, it.alt || 0);
      prev = p;
    });
    if (exp.length && exp[exp.length - 1].command === 20 && prev && home) d += GCS.geo.distance(prev, [home[0], home[1]]);
    var t = d / (speed || 5) + hold + maxAlt / 2 * 2;
    GCS.clear(statsEl);
    [['Items', exp.length], ['Distance', GCS.dist(d)], ['Time', '~' + GCS.dur(t)], ['Max alt', GCS.alt(maxAlt)],
     ['Max from home', GCS.dist(maxDist)], ['Fence', plan.fence.length], ['Rally', plan.rally.length]].forEach(function (x) {
      statsEl.appendChild(h('span', null, x[0] + ' ', h('b', null, String(x[1]))));
    });
    if (maxAlt > GCS.settings.get('maxAltWarn')) statsEl.appendChild(h('span', { class: 'bad' }, 'altitude above ' + GCS.settings.get('maxAltWarn') + ' m'));
    if (!home) statsEl.appendChild(h('span', { class: 'warn' }, 'no home position (connect vehicle)'));
  }

  /* ------------------------------------------------------------ side panel */
  function renderList() {
    if (!body) return;
    GCS.clear(body);
    if (tab === 'mission') return renderMission();
    if (tab === 'fence') return renderFence();
    return renderRally();
  }

  function renderMission() {
    var top = h('div', { class: 'panel-b row wrap' },
      GCS.field('Default altitude (m)', h('input', { class: 'input num', type: 'number', value: defaultAlt, onchange: function () { defaultAlt = +this.value; } })),
      h('button', { class: 'btn sm', onclick: function () { addCommand(); } }, GCS.icon('plus'), 'Add item'));
    body.appendChild(top);
    if (!plan.items.length) body.appendChild(h('div', { class: 'panel-b dim' }, 'Use Waypoint or Survey on the left and tap the map, or open a file.'));
    var n = 0;
    plan.items.forEach(function (it, idx) {
      var label, sub = '', numCls = '';
      if (it.kind === 'survey') {
        label = 'Survey'; numCls = 'survey';
        var st = it.gen && it.gen.stats;
        sub = st ? (st.images + ' photos, ' + st.lines + ' lines') : '';
      } else {
        label = cmdName(it.command);
        if (isLoc(it.command)) sub = GCS.alt(it.alt); else numCls = 'do';
      }
      var head = h('div', { class: 'item-h', onclick: function () { sel = sel === it ? null : it; redraw(); } },
        h('div', { class: 'num ' + numCls }, String(++n)), h('div', { class: 'ttl' }, label), h('span', { class: 'sub' }, sub));
      var box = h('div', { class: 'item' + (it === sel ? ' sel' : '') }, head);
      if (it === sel) box.appendChild(it.kind === 'survey' ? surveyEditor(it) : itemEditor(it, idx));
      body.appendChild(box);
    });
  }

  function numInput(obj, key, onchange, attrs) {
    var v = obj[key];
    return h('input', Object.assign({ class: 'input num', type: 'number', step: 'any', value: v === undefined || v === null || (typeof v === 'number' && isNaN(v)) ? '' : v,
      onchange: function () { obj[key] = this.value === '' ? NaN : parseFloat(this.value); if (onchange) onchange(); } }, attrs || {}));
  }

  function itemEditor(it, idx) {
    var d = MAV.commands[it.command] || { params: [], desc: '' };
    var b = h('div', { class: 'item-b' });
    var sel2 = h('select', { class: 'input', onchange: function () {
      var c = +this.value;
      if (c === -1) return pickCommand().then(function (x) { if (x) { it.command = x; redraw(); } });
      it.command = c;
      if (!isLoc(c)) it.frame = 2; else if (it.frame === 2) it.frame = 3;
      redraw();
    } });
    GROUPS.forEach(function (g) {
      var og = h('optgroup', { label: g[0] });
      g[1].forEach(function (c) { if (MAV.commands[c]) og.appendChild(h('option', { value: c, selected: c === it.command }, cmdName(c))); });
      sel2.appendChild(og);
    });
    if (GROUPS.every(function (g) { return g[1].indexOf(it.command) < 0; })) sel2.appendChild(h('option', { value: it.command, selected: true }, cmdName(it.command)));
    sel2.appendChild(h('option', { value: -1 }, 'Other command…'));
    b.appendChild(GCS.field('Command', sel2));
    if (d.desc) b.appendChild(h('div', { class: 'desc' }, d.desc));
    if (isLoc(it.command)) {
      var fr = h('select', { class: 'input', onchange: function () { it.frame = +this.value; redraw(); } },
        h('option', { value: 3, selected: it.frame === 3 }, 'Relative to home'), h('option', { value: 0, selected: it.frame === 0 }, 'AMSL'),
        h('option', { value: 10, selected: it.frame === 10 }, 'Above terrain'));
      b.appendChild(GCS.field('Altitude frame', fr));
      b.appendChild(GCS.field('Altitude (m)', numInput(it, 'alt', redraw)));
      b.appendChild(GCS.field('Latitude', numInput(it, 'lat', redraw, { step: '0.0000001' })));
      b.appendChild(GCS.field('Longitude', numInput(it, 'lon', redraw, { step: '0.0000001' })));
    }
    d.params.forEach(function (p) {
      if (isLoc(it.command) && LOC_PARAMS[p.i]) return;
      var key = p.i <= 4 ? 'param' + p.i : (p.i === 5 ? 'lat' : p.i === 6 ? 'lon' : 'alt');
      var label = (p.label || ('Param ' + p.i)) + (p.units ? ' (' + p.units + ')' : '');
      var input;
      var en = p.enum && GCS.planEnums(p.enum);
      if (en) {
        input = h('select', { class: 'input', onchange: function () { it[key] = +this.value; } },
          en.map(function (e) { return h('option', { value: e[0], selected: +it[key] === e[0] }, e[1]); }));
      } else input = numInput(it, key, null, { min: p.min === null ? undefined : p.min, max: p.max === null ? undefined : p.max });
      var f = GCS.field(label, input);
      f.title = p.desc;
      b.appendChild(f);
    });
    b.appendChild(h('div', { class: 'row wrap', style: { marginTop: '8px' } },
      h('button', { class: 'btn sm', onclick: function () { move(idx, -1); } }, '▲'),
      h('button', { class: 'btn sm', onclick: function () { move(idx, 1); } }, '▼'),
      h('button', { class: 'btn sm', onclick: function () { addCommand(idx + 1); } }, GCS.icon('plus'), 'Insert after'),
      h('button', { class: 'btn sm danger', onclick: function () { plan.items.splice(idx, 1); sel = null; redraw(); } }, GCS.icon('trash'), 'Delete')));
    return b;
  }

  function surveyEditor(it) {
    var c = it.cfg, b = h('div', { class: 'item-b' });
    var upd = function () { redraw(); };
    var camSel = h('select', { class: 'input', onchange: function () { c.camera = this.value; redraw(); } },
      Object.keys(GCS.survey.CAMERAS).map(function (k) { return h('option', { value: k, selected: c.camera === k }, GCS.survey.CAMERAS[k].label); }));
    b.appendChild(GCS.field('Camera', camSel));
    if (c.camera === 'custom') {
      b.appendChild(GCS.field('Sensor width (mm)', numInput(c, 'sw', upd)));
      b.appendChild(GCS.field('Sensor height (mm)', numInput(c, 'sh', upd)));
      b.appendChild(GCS.field('Focal length (mm)', numInput(c, 'f', upd)));
      b.appendChild(GCS.field('or horizontal FOV (°)', numInput(c, 'hfov', upd)));
      b.appendChild(GCS.field('Image width (px)', numInput(c, 'imgW', upd)));
      b.appendChild(GCS.field('Image height (px)', numInput(c, 'imgH', upd)));
    }
    b.appendChild(GCS.field('Orientation', h('select', { class: 'input', onchange: function () { c.landscape = this.value === '1'; redraw(); } },
      h('option', { value: '1', selected: c.landscape }, 'Landscape (long side across track)'), h('option', { value: '0', selected: !c.landscape }, 'Portrait'))));
    b.appendChild(GCS.field('Altitude (m)', numInput(c, 'alt', upd)));
    b.appendChild(GCS.field('Front overlap (%)', numInput(c, 'front', upd, { min: 0, max: 95 })));
    b.appendChild(GCS.field('Side overlap (%)', numInput(c, 'side', upd, { min: 0, max: 95 })));
    b.appendChild(GCS.field('Line angle (°, empty = auto)', numInput(c, 'angle', function () { if (isNaN(c.angle)) c.angle = null; redraw(); })));
    b.appendChild(GCS.field('Turnaround (m)', numInput(c, 'turnaround', upd)));
    b.appendChild(GCS.field('Photos', h('select', { class: 'input', onchange: function () { c.trigger = this.value; redraw(); } },
      h('option', { value: 'distance', selected: c.trigger === 'distance' }, 'Camera trigger by distance'),
      h('option', { value: 'hover', selected: c.trigger === 'hover' }, 'Hover and capture at each point'),
      h('option', { value: 'none', selected: c.trigger === 'none' }, 'No camera commands'))));
    if (c.trigger === 'hover') b.appendChild(GCS.field('Hover time (s)', numInput(c, 'hold', upd)));
    b.appendChild(GCS.field('Speed for estimate (m/s)', numInput(c, 'speed', upd)));
    var st = it.gen && it.gen.stats;
    if (st && !st.error) {
      b.appendChild(h('div', { class: 'kv', style: { marginTop: '8px' } },
        h('span', null, 'GSD'), h('span', null, st.gsd.toFixed(2) + ' cm/px'),
        h('span', null, 'Footprint'), h('span', null, st.footprint[0].toFixed(1) + ' × ' + st.footprint[1].toFixed(1) + ' m'),
        h('span', null, 'Line spacing'), h('span', null, st.spacing.toFixed(1) + ' m'),
        h('span', null, 'Photo interval'), h('span', null, st.trigger.toFixed(1) + ' m'),
        h('span', null, 'Lines / angle'), h('span', null, st.lines + ' / ' + st.angle.toFixed(0) + '°'),
        h('span', null, 'Photos'), h('span', null, String(st.images)),
        h('span', null, 'Area'), h('span', null, (st.area / 10000).toFixed(2) + ' ha'),
        h('span', null, 'Flight'), h('span', null, GCS.dist(st.distance) + ', ~' + GCS.dur(st.time))));
    } else if (st && st.error) b.appendChild(h('div', { class: 'bad' }, st.error));
    var idx = plan.items.indexOf(it);
    b.appendChild(h('div', { class: 'row wrap', style: { marginTop: '8px' } },
      h('span', { class: 'dim', style: { fontSize: '12px' } }, 'Drag corners; tap a mid-point to add one; right-click a corner to remove it.')));
    b.appendChild(h('div', { class: 'row wrap', style: { marginTop: '6px' } },
      h('button', { class: 'btn sm', onclick: function () { move(idx, -1); } }, '▲'),
      h('button', { class: 'btn sm', onclick: function () { move(idx, 1); } }, '▼'),
      h('button', { class: 'btn sm danger', onclick: function () { plan.items.splice(idx, 1); sel = null; redraw(); } }, GCS.icon('trash'), 'Delete survey')));
    return b;
  }

  function renderFence() {
    body.appendChild(h('div', { class: 'panel-b dim' }, 'Use Fence (polygon) or Fence ○ (circle) on the left. Inclusion = must stay inside; exclusion = must stay outside.'));
    plan.fence.forEach(function (f, i) {
      body.appendChild(h('div', { class: 'item' }, h('div', { class: 'item-h' },
        h('div', { class: 'num ' + (f.inclusion ? '' : 'do') }, String(i + 1)),
        h('div', { class: 'ttl' }, (f.kind === 'polygon' ? 'Polygon (' + f.vertices.length + ' pts)' : 'Circle r=' + f.radius + ' m')),
        h('select', { class: 'input', onchange: function () { f.inclusion = this.value === '1'; redraw(); } },
          h('option', { value: '1', selected: f.inclusion }, 'Inclusion'), h('option', { value: '0', selected: !f.inclusion }, 'Exclusion')),
        f.kind === 'circle' ? h('input', { class: 'input num', type: 'number', value: f.radius, onchange: function () { f.radius = +this.value; redraw(); } }) : null,
        h('button', { class: 'btn sm icon danger', onclick: function () { plan.fence.splice(i, 1); redraw(); } }, GCS.icon('trash')))));
    });
  }
  function renderRally() {
    body.appendChild(h('div', { class: 'panel-b dim' }, 'Rally points are alternative landing/return locations. Use Rally on the left and tap the map.'));
    plan.rally.forEach(function (r, i) {
      body.appendChild(h('div', { class: 'item' }, h('div', { class: 'item-h' },
        h('div', { class: 'num do' }, 'R' + (i + 1)), h('div', { class: 'ttl' }, r.lat.toFixed(6) + ', ' + r.lon.toFixed(6)),
        h('input', { class: 'input num', type: 'number', value: r.alt, title: 'altitude (m)', onchange: function () { r.alt = +this.value; } }),
        h('button', { class: 'btn sm icon danger', onclick: function () { plan.rally.splice(i, 1); redraw(); } }, GCS.icon('trash')))));
    });
  }

  function move(i, d) {
    var j = i + d;
    if (j < 0 || j >= plan.items.length) return;
    var t = plan.items[i]; plan.items[i] = plan.items[j]; plan.items[j] = t;
    redraw();
  }
  function addCommand(at) {
    var it = { uid: GCS.newUid(), kind: 'simple', command: 178, frame: 2, param1: 1, param2: 5, param3: -1, param4: 0, lat: 0, lon: 0, alt: 0 };
    plan.items.splice(at === undefined ? plan.items.length : at, 0, it);
    sel = it;
    redraw();
  }
  function pickCommand() {
    var list = h('div', { style: { maxHeight: '60vh', overflowY: 'auto' } });
    var q = h('input', { class: 'input wide', placeholder: 'search' });
    var render = function () {
      GCS.clear(list);
      Object.keys(MAV.commands).forEach(function (k) {
        var d = MAV.commands[k];
        if (q.value && d.name.toLowerCase().indexOf(q.value.toLowerCase()) < 0) return;
        list.appendChild(h('div', { class: 'item-h', onclick: function () { GCS.$('.modal-wrap').remove(); pick(+k); } },
          h('div', { class: 'ttl' }, d.name), h('span', { class: 'sub' }, k)));
      });
    };
    var pick;
    var p = new Promise(function (r) { pick = r; });
    q.oninput = render; render();
    GCS.modal({ title: 'All MAVLink commands', body: h('div', null, q, list), cls: 'wide' }).then(function () { pick(null); });
    return p;
  }

  /* ------------------------------------------------------------ vehicle transfer */
  function busy(text) { GCS.toast(text, '', 'info', 2500); }
  function upload() {
    var v = GCS.vehicle;
    if (!v.connected()) return GCS.toast('No vehicle', '', 'bad');
    var exp = expanded();
    var fenceItems = [];
    plan.fence.forEach(function (f) {
      if (f.kind === 'polygon') f.vertices.forEach(function (p) {
        fenceItems.push({ command: f.inclusion ? 5001 : 5002, frame: 0, param1: f.vertices.length, lat: p[0], lon: p[1], alt: 0 });
      });
      else fenceItems.push({ command: f.inclusion ? 5003 : 5004, frame: 0, param1: f.radius, lat: f.center[0], lon: f.center[1], alt: 0 });
    });
    var rally = plan.rally.map(function (r) { return { command: 5100, frame: 3, lat: r.lat, lon: r.lon, alt: r.alt }; });
    GCS.confirm('Upload to vehicle', exp.length + ' mission items, ' + fenceItems.length + ' fence items, ' + rally.length + ' rally points.' +
      (GCS.links.primary && GCS.links.primary.kind === 'radio' ? '<br><span class="warn">Primary link is the radio: the upload is slower.</span>' : ''), 'Upload')
      .then(function (ok) {
        if (!ok) return;
        var prog = function (a, b) { GCS.bus.emit('transfer', a, b); };
        busy('Uploading mission…');
        v.mission.upload(0, exp, prog).then(function (r) {
          GCS.result('Mission upload', r.ok ? r : { ok: false, error: r.error });
          if (!r.ok) return;
          return v.mission.upload(1, fenceItems, prog).then(function (r2) {
            GCS.result('Geofence upload', r2.ok ? r2 : { ok: false, error: r2.error });
            return v.mission.upload(2, rally, prog).then(function (r3) { GCS.result('Rally upload', r3.ok ? r3 : { ok: false, error: r3.error }); });
          });
        });
      });
  }
  function loadFromVehicle() {
    var mm = GCS.vehicle.mission.onVehicle;
    plan.items = (mm[0] || []).map(function (x) { return Object.assign({ uid: GCS.newUid(), kind: 'simple' }, x); });
    plan.fence = [];
    var f = mm[1] || [], i = 0;
    while (i < f.length) {
      var it = f[i];
      if (it.command === 5001 || it.command === 5002) {
        var n = Math.max(3, Math.round(it.param1));
        plan.fence.push({ uid: GCS.newUid(), kind: 'polygon', inclusion: it.command === 5001, vertices: f.slice(i, i + n).map(function (x) { return [x.lat, x.lon]; }) });
        i += n;
      } else { if (it.command === 5003 || it.command === 5004) plan.fence.push({ uid: GCS.newUid(), kind: 'circle', inclusion: it.command === 5003, center: [it.lat, it.lon], radius: it.param1 }); i++; }
    }
    plan.rally = (mm[2] || []).map(function (r) { return { uid: GCS.newUid(), lat: r.lat, lon: r.lon, alt: r.alt }; });
    sel = null;
    redraw();
  }
  function download() {
    var v = GCS.vehicle;
    if (!v.connected()) return GCS.toast('No vehicle', '', 'bad');
    busy('Downloading…');
    v.mission.download(0).then(function (r) {
      if (!r.ok) return GCS.toast('Download failed', r.error, 'bad');
      return v.mission.download(1).then(function () { return v.mission.download(2); }).then(function () {
        loadFromVehicle();
        GCS.toast('Downloaded', plan.items.length + ' items, ' + plan.fence.length + ' fences, ' + plan.rally.length + ' rally', 'ok');
      });
    });
  }
  function clearVehicle() {
    var v = GCS.vehicle;
    if (!v.connected()) return GCS.toast('No vehicle', '', 'bad');
    GCS.confirm('Clear vehicle', 'Remove mission, geofence and rally points stored on the vehicle?', 'Clear', 'danger').then(function (ok) {
      if (!ok) return;
      v.mission.clear(0).then(function (r) { GCS.result('Clear mission', r.ok ? r : { ok: false, error: r.error }); return v.mission.clear(1); })
        .then(function () { return v.mission.clear(2); });
    });
  }
  function newPlan() {
    GCS.confirm('New plan', 'Discard the current plan in the editor?', 'Discard', 'danger').then(function (ok) {
      if (ok) { plan.items = []; plan.fence = []; plan.rally = []; sel = null; redraw(); }
    });
  }
  function openFile() {
    GCS.pickFile('.plan,.waypoints,.txt,.json').then(function (f) {
      if (!f) return;
      try {
        var p = /^\s*QGC WPL/.test(f.text) ? GCS.planfile.fromWpl(f.text) : GCS.planfile.fromPlan(f.text);
        plan.items = p.items; plan.fence = p.fence; plan.rally = p.rally; plan.home = p.home; sel = null;
        redraw();
        var pts = [];
        expanded().forEach(function (it) { if (isLoc(it.command) && it.lat) pts.push([it.lat, it.lon]); });
        if (pts.length) GCS.map.leaflet.fitBounds(L.latLngBounds(pts).pad(0.2));
        GCS.toast('Opened ' + f.name, plan.items.length + ' items', 'ok');
      } catch (e) { GCS.toast('Cannot open ' + f.name, e.message, 'bad'); }
    });
  }
  function saveFile(fmt) {
    var exp = expanded();
    plan.home = homeLL() || plan.home;
    if (fmt === 'plan') GCS.download('mission.plan', GCS.planfile.toPlan(plan, exp, GCS.vehicle.fw.name), 'application/json');
    else GCS.download('mission.waypoints', GCS.planfile.toWpl(plan, exp), 'text/plain');
  }
  P.loadFromVehicle = loadFromVehicle;

  /* enum options for command parameters (subset with readable names) */
  GCS.planEnums = function (en) {
    var e = window.MAVDEFS.enums[en];
    if (!e || e.bitmask) return null;
    var prefix = en + '_';
    return Object.keys(e.values).map(function (k) { return [+k, e.values[k].replace(prefix, '').replace(/_/g, ' ').toLowerCase()]; });
  };
})();
