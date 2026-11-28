/* Survey (area coverage) generator: camera footprint, line spacing from side
 * overlap, trigger distance from forward overlap, best sweep angle, lawnmower
 * pattern with turnarounds, expanded into standard mission items. */
'use strict';
(function () {
  var CAMERAS = {
    custom: { label: 'Custom (enter values)' },
    gopro_linear: { label: 'GoPro HERO 9-12, Linear photo (4:3) — verify FOV', hfov: 86.0, imgW: 5568, imgH: 4176 },
    a6000_16: { label: 'Sony a6000 + 16 mm', sw: 23.5, sh: 15.6, f: 16, imgW: 6000, imgH: 4000 },
    rx100: { label: 'Sony RX100 III/IV (8.8 mm)', sw: 13.2, sh: 8.8, f: 8.8, imgW: 5472, imgH: 3648 },
    p4p: { label: '1" 20 MP, 8.8 mm (Phantom 4 Pro class)', sw: 13.2, sh: 8.8, f: 8.8, imgW: 5472, imgH: 3648 },
    rpicam3: { label: 'Raspberry Pi Camera Module 3 (wide)', hfov: 102, imgW: 4608, imgH: 2592 }
  };
  var DEFAULT_CFG = { camera: 'gopro_linear', sw: 13.2, sh: 8.8, f: 8.8, hfov: null, imgW: 4000, imgH: 3000, landscape: true,
                      alt: 40, front: 75, side: 65, angle: null, turnaround: 10, trigger: 'distance', hold: 2, speed: 5 };

  function cam(cfg) {
    var c = cfg.camera !== 'custom' ? Object.assign({}, cfg, CAMERAS[cfg.camera]) : cfg;
    var hf, vf;
    if (c.hfov) { hf = c.hfov * Math.PI / 180; vf = 2 * Math.atan(Math.tan(hf / 2) * c.imgH / c.imgW); }
    else { hf = 2 * Math.atan(c.sw / (2 * c.f)); vf = 2 * Math.atan(c.sh / (2 * c.f)); }
    return { hf: hf, vf: vf, imgW: c.imgW, imgH: c.imgH };
  }

  /* footprint & spacing for the config */
  function calc(cfg) {
    var k = cam(cfg), alt = +cfg.alt;
    var fw = 2 * alt * Math.tan(k.hf / 2), fh = 2 * alt * Math.tan(k.vf / 2);   // image width / height on ground
    var across = cfg.landscape ? fw : fh, along = cfg.landscape ? fh : fw;      // landscape: long side across track
    var pxAcross = cfg.landscape ? k.imgW : k.imgH;
    return { gsd: across / pxAcross * 100, footprintAcross: across, footprintAlong: along,
             spacing: across * (1 - cfg.side / 100), trigger: along * (1 - cfg.front / 100) };
  }

  function intervals(poly, y) {
    var xs = [];
    for (var i = 0; i < poly.length; i++) {
      var a = poly[i], b = poly[(i + 1) % poly.length];
      if ((a[1] > y) !== (b[1] > y)) xs.push(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
    }
    xs.sort(function (p, q) { return p - q; });
    return xs.length >= 2 ? [xs[0], xs[xs.length - 1]] : null;     // span (simple lawnmower over concavities)
  }
  function rot(pts, a) {
    var c = Math.cos(a), s = Math.sin(a);
    return pts.map(function (p) { return [p[0] * c - p[1] * s, p[0] * s + p[1] * c]; });
  }

  function lines(polyEN, spacing, ang, turn) {
    var r = rot(polyEN, -ang);
    var ys = r.map(function (p) { return p[1]; });
    var y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    var n = Math.max(1, Math.ceil((y1 - y0) / spacing));
    var off = (y1 - y0 - (n - 1) * spacing) / 2;
    var out = [];
    for (var i = 0; i < n; i++) {
      var y = y0 + off + i * spacing;
      var iv = intervals(r, y);
      if (!iv) continue;
      var seg = [[iv[0] - turn, y], [iv[1] + turn, y]];
      if (out.length % 2) seg.reverse();
      out.push(rot(seg, ang));
    }
    return out;
  }
  function pathLen(ls) {
    var d = 0, prev = null;
    ls.forEach(function (s) {
      if (prev) d += Math.hypot(s[0][0] - prev[0], s[0][1] - prev[1]);
      d += Math.hypot(s[1][0] - s[0][0], s[1][1] - s[0][1]);
      prev = s[1];
    });
    return d;
  }

  /* Generate. polygon: [[lat,lon],...]. Returns {items, lines(latlon), stats}. */
  function generate(polygon, cfg) {
    if (!polygon || polygon.length < 3) return { items: [], lines: [], stats: null };
    var cx = 0, cy = 0;
    polygon.forEach(function (p) { cx += p[0]; cy += p[1]; });
    var loc = new GCS.geo.Local([cx / polygon.length, cy / polygon.length]);
    var en = polygon.map(loc.toEN);
    var c = calc(cfg);
    if (!(c.spacing > 0.5) || !(c.trigger > 0.2)) return { items: [], lines: [], stats: { error: 'overlap/altitude give a spacing < 0.5 m' } };
    var best = null;
    var cands = [];
    if (cfg.angle !== null && cfg.angle !== undefined && cfg.angle !== '') cands.push((90 - +cfg.angle) * Math.PI / 180);
    else for (var i = 0; i < en.length; i++) {
      var a = en[i], b = en[(i + 1) % en.length];
      cands.push(Math.atan2(b[1] - a[1], b[0] - a[0]));
    }
    cands.forEach(function (ang) {
      var ls = lines(en, c.spacing, ang, +cfg.turnaround || 0);
      var len = pathLen(ls);
      if (!best || len < best.len) best = { ang: ang, ls: ls, len: len };
    });
    var LL = function (p) { var r = loc.toLL(p); return [r[0], r[1]]; };
    var alt = +cfg.alt, items = [], images = 0, nWps = 0;
    var wp = function (ll, hold) {
      nWps++;
      return { command: 16, frame: 3, param1: hold || 0, param2: 0, param3: 0, param4: NaN, lat: ll[0], lon: ll[1], alt: alt };
    };
    if (cfg.trigger === 'distance') {
      best.ls.forEach(function (s, k) {
        items.push(wp(LL(s[0])));
        if (k === 0) items.push({ command: 206, frame: 2, param1: c.trigger, param2: 0, param3: 1 });
        items.push(wp(LL(s[1])));
        images += Math.floor(Math.hypot(s[1][0] - s[0][0], s[1][1] - s[0][1]) / c.trigger) + 1;
      });
      items.push({ command: 206, frame: 2, param1: 0, param2: 0, param3: 0 });
    } else {
      best.ls.forEach(function (s) {
        var L = Math.hypot(s[1][0] - s[0][0], s[1][1] - s[0][1]);
        var n = Math.max(1, Math.ceil(L / c.trigger));
        for (var j = 0; j <= n; j++) {
          var p = [s[0][0] + (s[1][0] - s[0][0]) * j / n, s[0][1] + (s[1][1] - s[0][1]) * j / n];
          items.push(wp(LL(p), cfg.trigger === 'hover' ? +cfg.hold : 0));
          if (cfg.trigger === 'hover') { items.push({ command: 2000, frame: 2, param1: 0, param2: 0, param3: 1, param4: 0 }); images++; }
        }
      });
    }
    var area = 0;
    for (var q = 0; q < en.length; q++) { var u = en[q], w = en[(q + 1) % en.length]; area += u[0] * w[1] - w[0] * u[1]; }
    var time = best.len / (+cfg.speed || 5) + (cfg.trigger === 'hover' ? images * (+cfg.hold + 4) : 0);
    return {
      items: items,
      lines: best.ls.map(function (s) { return [LL(s[0]), LL(s[1])]; }),
      stats: { gsd: c.gsd, footprint: [c.footprintAcross, c.footprintAlong], spacing: c.spacing, trigger: c.trigger,
               lines: best.ls.length, images: images, waypoints: nWps, distance: best.len, area: Math.abs(area) / 2,
               angle: (90 - best.ang * 180 / Math.PI + 360) % 180, time: time }
    };
  }

  GCS.survey = { CAMERAS: CAMERAS, DEFAULT_CFG: DEFAULT_CFG, calc: calc, generate: generate };
})();
