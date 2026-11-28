/* Shared Leaflet map: tiles (offline sets from every bridge, or an online
 * template), vehicle, trail, home, vehicle mission/fence/rally overlay.
 * Views add their own layers through GCS.map.layer(name). */
'use strict';
(function () {
  var M = GCS.map = { follow: true };
  var map, veh, vehRot, trail, home, layers = {}, base = null, centred = false;
  var VEH = '<svg viewBox="0 0 44 44"><g><path d="M22 4 L34 38 L22 31 L10 38 Z" fill="#ffd33d" stroke="#000" stroke-width="1.6"/></g></svg>';

  M.init = function () {
    map = M.leaflet = L.map('map', { zoomControl: false, attributionControl: false, preferCanvas: true, maxZoom: 23, tap: true });
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    L.control.scale({ imperial: GCS.settings.get('units') === 'imperial', position: 'bottomright' }).addTo(map);
    var c = GCS.settings.get('mapCenter');
    map.setView(c || [20, 0], c ? GCS.settings.get('mapZoom') : 3);
    ['vmission', 'vfence', 'vrally', 'plan', 'planfence', 'planrally', 'survey', 'draw', 'guided'].forEach(function (k) {
      layers[k] = L.layerGroup().addTo(map);
    });
    trail = L.polyline([], { color: '#ff7b72', weight: 2.5, opacity: .9 }).addTo(map);
    map.on('click', function (e) { if (M.onClick) M.onClick(e.latlng, e); });
    map.on('dragstart', function () { M.setFollow(false); });
    map.on('moveend', function () {
      GCS.settings.set('mapCenter', [map.getCenter().lat, map.getCenter().lng]);
      GCS.settings.set('mapZoom', map.getZoom());
    });
    GCS.vehicle.on('update', update);
    GCS.vehicle.mission.on('downloaded', function (t) { M.drawVehicleMission(); });
    GCS.vehicle.mission.on('uploaded', function (t) { M.drawVehicleMission(); });
    GCS.vehicle.on('mission_current', function () { M.drawVehicleMission(); });
    M.setTiles();
    GCS.bus.on('settings', function (k) { if (k === 'mapSource' || k === 'onlineTiles') M.setTiles(); });
  };
  M.layer = function (k) { return layers[k]; };
  M.invalidate = function () { if (map) setTimeout(function () { map.invalidateSize(); }, 30); };
  M.setFollow = function (on) { M.follow = on; GCS.bus.emit('follow', on); };

  /* tile sets from every bridge that serves them */
  M.tileSets = function () {
    var out = [];
    Object.keys(GCS.links.bridges).forEach(function (host) {
      var b = GCS.links.bridges[host];
      if (b.ok && b.info.tilesets) b.info.tilesets.forEach(function (t) { out.push({ host: host, name: t.name, meta: t }); });
    });
    return out;
  };
  M.setTiles = function () {
    if (base) { map.removeLayer(base); base = null; }
    var src = GCS.settings.get('mapSource');
    var sets = M.tileSets();
    var el = GCS.$('#map');
    if (src === 'online' && GCS.settings.get('onlineTiles')) {
      base = L.tileLayer(GCS.settings.get('onlineTiles'), { maxZoom: 23, maxNativeZoom: 19 });
    } else if (sets.length) {
      var pick = sets.filter(function (s) { return src === 'offline:' + s.host + '/' + s.name; })[0] || sets[0];
      var m = pick.meta;
      base = L.tileLayer('http://' + pick.host + '/tiles/' + pick.name + '/{z}/{x}/{y}.' + (m.format || 'png'),
        { maxZoom: 23, maxNativeZoom: m.maxzoom || 19, minZoom: 1 });
      if (!centred && m.bounds) map.fitBounds([[m.bounds[1], m.bounds[0]], [m.bounds[3], m.bounds[2]]]);
    }
    el.classList.toggle('grid-bg', !base);
    if (base) base.addTo(map).bringToBack();
  };
  GCS.bus.on('bridges', function () { if (!base) M.setTiles(); });

  function update(s) {
    if (s.lat === undefined || (!s.lat && !s.lon)) return;
    var ll = [s.lat, s.lon];
    if (!veh) {
      veh = L.marker(ll, { icon: L.divIcon({ className: 'mk-veh', html: VEH, iconSize: [44, 44], iconAnchor: [22, 22] }),
                           interactive: false, zIndexOffset: 2000 }).addTo(map);
      vehRot = veh.getElement().querySelector('g');
    } else veh.setLatLng(ll);
    var hdg = s.yaw !== undefined ? s.yaw : s.heading;
    if (vehRot && hdg !== undefined) vehRot.setAttribute('transform', 'rotate(' + hdg.toFixed(1) + ' 22 22)');
    trail.setLatLngs(GCS.vehicle.trail);
    if (s.home) {
      var hl = [s.home.lat, s.home.lon];
      if (!home) home = L.marker(hl, { icon: L.divIcon({ className: '', html: '<div class="mk-home">H</div>', iconSize: [28, 28], iconAnchor: [14, 14] }),
                                       interactive: false, zIndexOffset: 500 }).addTo(map);
      else home.setLatLng(hl);
    }
    if (!centred) { map.setView(ll, 18); centred = true; }
    else if (M.follow && GCS.views.current === 'fly') {
      var p = map.latLngToContainerPoint(ll), sz = map.getSize();
      if (p.x < sz.x * .25 || p.x > sz.x * .75 || p.y < sz.y * .25 || p.y > sz.y * .75) map.panTo(ll);
    }
  }
  M.centerVehicle = function () {
    var s = GCS.vehicle.s;
    if (s.lat) { map.setView([s.lat, s.lon], Math.max(map.getZoom(), 17)); M.setFollow(true); }
  };
  M.clearTrail = function () { GCS.vehicle.trail.length = 0; trail.setLatLngs([]); };

  M.wpIcon = function (label, cls) {
    return L.divIcon({ className: '', html: '<div class="mk-wp ' + (cls || '') + '">' + label + '</div>', iconSize: [28, 28], iconAnchor: [14, 14] });
  };

  /* mission on the vehicle (Fly view overlay) */
  M.drawVehicleMission = function () {
    var mm = GCS.vehicle.mission.onVehicle;
    layers.vmission.clearLayers(); layers.vfence.clearLayers(); layers.vrally.clearLayers();
    var items = mm[0] || [];
    var cur = GCS.vehicle.s.mission_seq;
    var pts = [], n = 0;
    items.forEach(function (it, i) {
      if (!GCS.planutil.hasLocation(it)) return;
      n++;
      pts.push([it.lat, it.lon]);
      var cls = it.command === 22 ? 'takeoff' : (it.command === 21 ? 'land' : (i === cur ? 'cur' : (cur !== undefined && i < cur ? 'done' : '')));
      L.marker([it.lat, it.lon], { icon: M.wpIcon(n, items.length > 80 ? cls + ' small' : cls), interactive: false }).addTo(layers.vmission);
    });
    if (pts.length > 1) L.polyline(pts, { color: '#2ea6ff', weight: 2.5, opacity: .85 }).addTo(layers.vmission);
    GCS.planutil.drawFence(mm[1] || [], layers.vfence, false);
    (mm[2] || []).forEach(function (r) {
      L.marker([r.lat, r.lon], { icon: L.divIcon({ className: '', html: '<div class="mk-rally">R</div>', iconSize: [24, 24], iconAnchor: [12, 12] }),
                                 interactive: false }).addTo(layers.vrally);
    });
  };
  M.showVehicleOverlay = function (on) {
    ['vmission', 'vfence', 'vrally'].forEach(function (k) { if (on) layers[k].addTo(map); else map.removeLayer(layers[k]); });
  };
})();

/* Plan helpers shared by map, fly and plan */
GCS.planutil = {
  NAV_LOC: { 16: 1, 17: 1, 18: 1, 19: 1, 21: 1, 22: 1, 31: 1, 82: 1, 84: 1, 85: 1, 201: 1, 195: 1, 5100: 1 },
  hasLocation: function (it) {
    return !!(GCS.planutil.NAV_LOC[it.command] && (it.lat || it.lon) && (it.command !== 195 || it.lat));
  },
  isNav: function (cmd) { return cmd < 100 || (cmd >= 80 && cmd < 100); },
  drawFence: function (items, layer, editable) {
    var i = 0;
    while (i < items.length) {
      var it = items[i];
      if (it.command === 5001 || it.command === 5002) {
        var n = Math.max(3, Math.round(it.param1));
        var poly = items.slice(i, i + n).map(function (x) { return [x.lat, x.lon]; });
        L.polygon(poly, { color: it.command === 5001 ? '#3fcf6e' : '#ff5c5c', weight: 2, dashArray: '6 4',
                          fillOpacity: it.command === 5001 ? .04 : .15, interactive: !!editable }).addTo(layer);
        i += n;
      } else if (it.command === 5003 || it.command === 5004) {
        L.circle([it.lat, it.lon], { radius: it.param1, color: it.command === 5003 ? '#3fcf6e' : '#ff5c5c', weight: 2,
                                     dashArray: '6 4', fillOpacity: it.command === 5003 ? .04 : .15, interactive: !!editable }).addTo(layer);
        i++;
      } else i++;
    }
  }
};
