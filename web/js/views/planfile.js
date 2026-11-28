/* Plan files: QGroundControl .plan (mission, geofence, rally) and
 * "QGC WPL 110" .waypoints (also read by Mission Planner). Surveys are written
 * as expanded SimpleItems (any GCS can fly them) plus a "dualLink" section that
 * restores the editable survey in this GCS. */
'use strict';
(function () {
  var uid = 1;
  GCS.newUid = function () { return uid++; };

  function simpleToQgc(it, jump) {
    var p = [it.param1, it.param2, it.param3, it.param4, it.lat, it.lon, it.alt].map(function (v) {
      return v === undefined || v === null || (typeof v === 'number' && isNaN(v)) ? null : v;
    });
    return { type: 'SimpleItem', autoContinue: it.autocontinue !== 0, command: it.command, doJumpId: jump, frame: it.frame,
             params: p, AMSLAltAboveTerrain: null, Altitude: it.alt, AltitudeMode: it.frame === 0 ? 2 : (it.frame === 10 ? 3 : 1) };
  }
  function qgcToSimple(q) {
    var p = (q.params || []).map(function (v) { return v === null ? NaN : v; });
    return { uid: GCS.newUid(), kind: 'simple', command: q.command, frame: q.frame, param1: p[0], param2: p[1], param3: p[2],
             param4: p[3], lat: p[4], lon: p[5], alt: p[6], autocontinue: q.autoContinue === false ? 0 : 1 };
  }

  GCS.planfile = {
    toPlan: function (plan, expanded, fw) {
      var jump = 1;
      var items = expanded.map(function (it) { return simpleToQgc(it, jump++); });
      var home = plan.home || [0, 0, 0];
      return JSON.stringify({
        fileType: 'Plan', version: 1, groundStation: 'DualLink GCS',
        mission: { version: 2, firmwareType: fw === 'ArduPilot' ? 3 : 12, vehicleType: 2, cruiseSpeed: plan.speed || 5,
                   hoverSpeed: plan.speed || 5, plannedHomePosition: [home[0], home[1], home[2] || 0], items: items },
        geoFence: { version: 2,
          polygons: plan.fence.filter(function (f) { return f.kind === 'polygon'; }).map(function (f) {
            return { inclusion: f.inclusion, polygon: f.vertices, version: 1 }; }),
          circles: plan.fence.filter(function (f) { return f.kind === 'circle'; }).map(function (f) {
            return { circle: { center: f.center, radius: f.radius }, inclusion: f.inclusion, version: 1 }; }) },
        rallyPoints: { version: 2, points: plan.rally.map(function (r) { return [r.lat, r.lon, r.alt]; }) },
        dualLink: { version: 1, items: plan.items.map(function (it) {
          return it.kind === 'survey' ? { kind: 'survey', polygon: it.polygon, cfg: it.cfg } : { kind: 'simple', index: expanded.indexOf(it) };
        }) }
      }, null, 2);
    },

    fromPlan: function (text) {
      var d = JSON.parse(text);
      if (d.fileType !== 'Plan') throw new Error('not a QGroundControl .plan file');
      var m = d.mission || {};
      var plan = { items: [], fence: [], rally: [], home: m.plannedHomePosition || null, speed: m.cruiseSpeed || 5 };
      if (d.dualLink && d.dualLink.items) {
        var simple = (m.items || []).filter(function (q) { return q.type === 'SimpleItem'; });
        // our own file: rebuild surveys, keep the user's simple items
        var used = {};
        d.dualLink.items.forEach(function (x) {
          if (x.kind === 'survey') plan.items.push({ uid: GCS.newUid(), kind: 'survey', polygon: x.polygon, cfg: x.cfg });
          else if (simple[x.index]) { plan.items.push(qgcToSimple(simple[x.index])); used[x.index] = 1; }
        });
      } else {
        (m.items || []).forEach(function (q) {
          if (q.type === 'SimpleItem') plan.items.push(qgcToSimple(q));
          else if (q.type === 'ComplexItem' && q.complexItemType === 'survey' && q.polygon) {
            var cc = q.CameraCalc || {};
            plan.items.push({ uid: GCS.newUid(), kind: 'survey', polygon: q.polygon, cfg: Object.assign({}, GCS.survey.DEFAULT_CFG, {
              alt: cc.DistanceToSurface || 40, front: cc.FrontalOverlap || 75, side: cc.SideOverlap || 65,
              angle: q.angle !== undefined ? q.angle : null, camera: 'custom',
              sw: cc.SensorWidth || 13.2, sh: cc.SensorHeight || 8.8, f: cc.FocalLength || 8.8,
              imgW: cc.ImageWidth || 5472, imgH: cc.ImageHeight || 3648, landscape: cc.Landscape !== false }) });
          } else if (q.type === 'ComplexItem' && q.TransectStyleComplexItem && q.TransectStyleComplexItem.Items) {
            q.TransectStyleComplexItem.Items.forEach(function (x) { if (x.type === 'SimpleItem') plan.items.push(qgcToSimple(x)); });
          } else throw new Error('unsupported plan item: ' + (q.complexItemType || q.type));
        });
      }
      var gf = d.geoFence || {};
      (gf.polygons || []).forEach(function (p) { plan.fence.push({ uid: GCS.newUid(), kind: 'polygon', inclusion: p.inclusion !== false, vertices: p.polygon }); });
      (gf.circles || []).forEach(function (c) { plan.fence.push({ uid: GCS.newUid(), kind: 'circle', inclusion: c.inclusion !== false, center: c.circle.center, radius: c.circle.radius }); });
      ((d.rallyPoints || {}).points || []).forEach(function (p) { plan.rally.push({ uid: GCS.newUid(), lat: p[0], lon: p[1], alt: p[2] }); });
      return plan;
    },

    toWpl: function (plan, expanded) {
      var h = plan.home || [0, 0, 0];
      var lines = ['QGC WPL 110', ['0', '1', '0', '16', '0', '0', '0', '0', h[0], h[1], h[2] || 0, '1'].join('\t')];
      expanded.forEach(function (it, i) {
        var f = function (v) { return v === undefined || v === null || isNaN(v) ? 0 : v; };
        lines.push([i + 1, 0, it.frame, it.command, f(it.param1), f(it.param2), f(it.param3), f(it.param4),
                    f(it.lat).toFixed(8), f(it.lon).toFixed(8), f(it.alt).toFixed(3), it.autocontinue === 0 ? 0 : 1].join('\t'));
      });
      return lines.join('\n') + '\n';
    },

    fromWpl: function (text) {
      var rows = text.trim().split(/\r?\n/);
      if (!/^QGC WPL/.test(rows[0])) throw new Error('not a QGC WPL file');
      var plan = { items: [], fence: [], rally: [], home: null };
      rows.slice(1).forEach(function (r) {
        var f = r.split(/\t/);
        if (f.length < 12) return;
        var it = { uid: GCS.newUid(), kind: 'simple', frame: +f[2], command: +f[3], param1: +f[4], param2: +f[5], param3: +f[6],
                   param4: +f[7], lat: +f[8], lon: +f[9], alt: +f[10], autocontinue: +f[11] };
        if (+f[0] === 0) plan.home = [it.lat, it.lon, it.alt];
        else plan.items.push(it);
      });
      return plan;
    }
  };
})();
