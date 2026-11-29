/* Base utilities. ES2018 only (Chrome 66): no ?. ?? flat() fromEntries() globalThis BigInt. */
'use strict';
var GCS = window.GCS = { views: {}, core: {}, ui: {} };

/* ------------------------------------------------------------ DOM */
GCS.$ = function (s, r) { return (r || document).querySelector(s); };
GCS.$$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
GCS.h = function (tag, attrs) {
  var e = document.createElement(tag);
  var kids = Array.prototype.slice.call(arguments, 2);
  if (attrs) Object.keys(attrs).forEach(function (k) {
    var v = attrs[k];
    if (v === undefined || v === null || v === false) return;
    if (k === 'class') e.className = v;
    else if (k === 'style' && typeof v === 'object') Object.keys(v).forEach(function (s) { e.style[s] = v[s]; });
    else if (k === 'html') e.innerHTML = v;
    else if (k.indexOf('on') === 0 && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, '');
    else e.setAttribute(k, v);
  });
  kids.forEach(function add(c) {
    if (c === undefined || c === null || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else e.appendChild(c.nodeType ? c : document.createTextNode(String(c)));
  });
  return e;
};
GCS.esc = function (s) {
  return String(s === undefined || s === null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
};
GCS.clear = function (e) { while (e.firstChild) e.removeChild(e.firstChild); return e; };

/* ------------------------------------------------------------ events */
GCS.Emitter = function () { this._h = {}; };
GCS.Emitter.prototype.on = function (ev, fn) {
  (this._h[ev] = this._h[ev] || []).push(fn);
  var self = this;
  return function off() { self.off(ev, fn); };
};
GCS.Emitter.prototype.off = function (ev, fn) {
  var l = this._h[ev];
  if (l) { var i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); }
};
GCS.Emitter.prototype.emit = function (ev) {
  var args = Array.prototype.slice.call(arguments, 1);
  (this._h[ev] || []).slice().forEach(function (fn) {
    try { fn.apply(null, args); } catch (e) { console.error('handler for ' + ev, e); }
  });
};
GCS.bus = new GCS.Emitter();

/* ------------------------------------------------------------ settings */
GCS.settings = (function () {
  var KEY = 'duallink.settings.v1';
  var defaults = {
    gcsSysid: 255, gcsCompid: 190,
    bridges: [],                       // extra bridges "host:port" (the serving bridge is always used)
    links: {},                         // per link url: {enabled, priority, kind, label}
    autoFailover: true, preferFast: true, autoDiscover: true, preferredLink: 'auto',
    theme: 'dark', units: 'metric', speedUnits: 'm/s',
    layout: 'auto', autoFullscreen: true, showPfd: true,   // layout: auto | compact | full
    takeoffAlt: 10, gotoAlt: null, missionSpeed: 5,
    mapSource: 'auto', onlineTiles: '', mapCenter: null, mapZoom: 3,
    flyValues: ['rel_alt', 'groundspeed', 'climb', 'dist_home', 'battery_v', 'battery_pct', 'satellites', 'hdop', 'flight_time', 'wp_dist'],
    streamProfiles: {},                // per link url: 'vehicle' | 'low' | 'normal' | 'high'
    paramFavorites: [],
    maxAltWarn: 120
  };
  var s;
  try { s = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { s = {}; }
  Object.keys(defaults).forEach(function (k) { if (!(k in s)) s[k] = JSON.parse(JSON.stringify(defaults[k])); });
  return {
    get: function (k) { return s[k]; },
    set: function (k, v) { s[k] = v; localStorage.setItem(KEY, JSON.stringify(s)); GCS.bus.emit('settings', k, v); },
    all: function () { return s; },
    reset: function () { localStorage.removeItem(KEY); location.reload(); }
  };
})();

/* ------------------------------------------------------------ formatting */
GCS.fmt = function (v, d, unit) {
  if (v === undefined || v === null || (typeof v === 'number' && !isFinite(v))) return '--';
  var s = typeof v === 'number' && d !== undefined ? v.toFixed(d) : String(v);
  return unit ? s + ' ' + unit : s;
};
GCS.dur = function (sec) {
  if (sec === undefined || sec === null || !isFinite(sec)) return '--';
  sec = Math.max(0, Math.round(sec));
  var h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60;
  var p = function (n) { return (n < 10 ? '0' : '') + n; };
  return (h ? h + ':' + p(m) : m) + ':' + p(s);
};
GCS.bytes = function (b) {
  if (b === undefined || b === null) return '--';
  var u = ['B', 'KB', 'MB', 'GB'], i = 0;
  while (b >= 1024 && i < 3) { b /= 1024; i++; }
  return b.toFixed(i ? 1 : 0) + ' ' + u[i];
};
GCS.dist = function (m) {
  if (m === undefined || m === null || !isFinite(m)) return '--';
  if (GCS.settings.get('units') === 'imperial') return m * 3.28084 < 5280 ? (m * 3.28084).toFixed(0) + ' ft' : (m / 1609.34).toFixed(2) + ' mi';
  return m < 1000 ? m.toFixed(m < 10 ? 1 : 0) + ' m' : (m / 1000).toFixed(2) + ' km';
};
GCS.alt = function (m) {
  if (m === undefined || m === null || !isFinite(m)) return '--';
  return GCS.settings.get('units') === 'imperial' ? (m * 3.28084).toFixed(0) + ' ft' : m.toFixed(1) + ' m';
};
GCS.spd = function (v) {
  if (v === undefined || v === null || !isFinite(v)) return '--';
  var u = GCS.settings.get('speedUnits');
  if (u === 'km/h') return (v * 3.6).toFixed(1) + ' km/h';
  if (u === 'kn') return (v * 1.94384).toFixed(1) + ' kn';
  return v.toFixed(1) + ' m/s';
};
/* set text only when it changed (no DOM write = no style/layout work) */
GCS.setText = function (el, t) { t = String(t); if (el._t !== t) { el._t = t; el.textContent = t; } };
GCS.download = function (name, data, mime) {
  var blob = data instanceof Blob ? data : new Blob([data], { type: mime || 'application/octet-stream' });
  // Inside the DualLink Android app (WebView) browser downloads do not work:
  // hand the file to the app, which saves it to Download/DualLink/.
  if (window.DualLinkAndroid && window.DualLinkAndroid.saveFile) {
    var rd = new FileReader();
    rd.onload = function () {
      var path = window.DualLinkAndroid.saveFile(name, String(rd.result).split(',')[1] || '');
      GCS.toast(path ? 'Saved' : 'Save failed', path || name, path ? 'ok' : 'bad');
    };
    rd.readAsDataURL(blob);
    return;
  }
  var a = GCS.h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.appendChild(a); a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
};
GCS.pickFile = function (accept) {
  return new Promise(function (resolve) {
    var i = GCS.h('input', { type: 'file', accept: accept || '', style: { display: 'none' } });
    i.onchange = function () {
      var f = i.files[0];
      if (!f) return resolve(null);
      var r = new FileReader();
      r.onload = function () { resolve({ name: f.name, text: r.result }); };
      r.readAsText(f);
    };
    document.body.appendChild(i); i.click();
    setTimeout(function () { i.remove(); }, 60000);
  });
};
GCS.sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

/* ------------------------------------------------------------ geo */
GCS.geo = {
  R: 6371008.8,
  rad: function (d) { return d * Math.PI / 180; },
  deg: function (r) { return r * 180 / Math.PI; },
  distance: function (a, b) {          // [lat, lon]
    var R = GCS.geo.R, r = GCS.geo.rad;
    var dlat = r(b[0] - a[0]), dlon = r(b[1] - a[1]);
    var x = Math.sin(dlat / 2) * Math.sin(dlat / 2) + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(dlon / 2) * Math.sin(dlon / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
  },
  bearing: function (a, b) {
    var r = GCS.geo.rad;
    var y = Math.sin(r(b[1] - a[1])) * Math.cos(r(b[0]));
    var x = Math.cos(r(a[0])) * Math.sin(r(b[0])) - Math.sin(r(a[0])) * Math.cos(r(b[0])) * Math.cos(r(b[1] - a[1]));
    return (GCS.geo.deg(Math.atan2(y, x)) + 360) % 360;
  },
  /* local tangent plane (east, north metres) around an origin; accurate for survey-sized areas */
  Local: function (origin) {
    var lat0 = GCS.geo.rad(origin[0]);
    var a = 6378137.0, e2 = 0.00669437999014;
    var s = Math.sin(lat0);
    var rn = a / Math.sqrt(1 - e2 * s * s);                       // prime vertical radius
    var rm = rn * (1 - e2) / (1 - e2 * s * s);                    // meridional radius
    var kx = rn * Math.cos(lat0) * Math.PI / 180, ky = rm * Math.PI / 180;
    this.toEN = function (ll) { return [(ll[1] - origin[1]) * kx, (ll[0] - origin[0]) * ky]; };
    this.toLL = function (en) { return [origin[0] + en[1] / ky, origin[1] + en[0] / kx]; };
  }
};
