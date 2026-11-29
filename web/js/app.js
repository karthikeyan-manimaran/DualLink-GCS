/* Bootstrap: links, vehicle, router. */
'use strict';
(function () {
  var VIEWS = [
    { id: 'fly', label: 'Fly', icon: 'fly', map: true },
    { id: 'plan', label: 'Plan', icon: 'plan', map: true },
    { id: 'setup', label: 'Setup', icon: 'setup' },
    { id: 'params', label: 'Params', icon: 'params' },
    { id: 'analyze', label: 'Analyze', icon: 'analyze' },
    { id: 'settings', label: 'Settings', icon: 'settings' }
  ];
  GCS.VIEWS = VIEWS;
  var current = null;

  function route() {
    var id = (location.hash || '#fly').slice(1).split('/')[0];
    var def = VIEWS.filter(function (v) { return v.id === id; })[0] || VIEWS[0];
    var view = GCS.views[def.id];
    if (current && current.unmount) current.unmount();
    GCS.$$('#nav a').forEach(function (a) { a.classList.toggle('active', a.getAttribute('data-id') === def.id); });
    GCS.$('#mapwrap').classList.toggle('hidden', !def.map);
    var host = GCS.$('#view');
    GCS.clear(host);
    host.className = def.map ? 'overlay-view view-' + def.id : 'page-view view-' + def.id;
    if (view && view.mount) view.mount(host);
    current = view;
    if (def.map && GCS.map) GCS.map.invalidate();
  }

  function buildNav() {
    var nav = GCS.$('#nav');
    VIEWS.forEach(function (v) {
      nav.appendChild(GCS.h('a', { href: '#' + v.id, 'data-id': v.id }, GCS.icon(v.icon), GCS.h('span', null, v.label)));
    });
  }

  function applyTheme() {
    var b = document.body;
    b.classList.remove('theme-dark', 'theme-sunlight');
    b.classList.add('theme-' + GCS.settings.get('theme'));
  }

  /* Compact layout for handset screens (Skydroid H12: 1080p at device pixel
   * ratio ~3 = a 640 x 360 CSS viewport, less the browser bar). */
  GCS.isCompact = function () {
    var mode = GCS.settings.get('layout');
    if (mode === 'compact') return true;
    if (mode === 'full') return false;
    return window.innerWidth <= 900 || window.innerHeight <= 500;
  };
  function applyLayout() {
    var c = GCS.isCompact();
    if (document.body.classList.contains('compact') === c) return;
    document.body.classList.toggle('compact', c);
    GCS.bus.emit('layout', c);
    if (GCS.map) GCS.map.invalidate();
  }

  /* Handset menu (replaces the side rail on small screens) */
  GCS.navDrawer = function () {
    var h = GCS.h, cur = (location.hash || '#fly').slice(1).split('/')[0];
    var bg = h('div', { class: 'nav-drawer-bg' }), d = h('div', { class: 'nav-drawer' });
    var close = function () { bg.remove(); d.remove(); window.removeEventListener('hashchange', close); };
    window.addEventListener('hashchange', close);
    bg.onclick = close;
    var hb = function (icon, title, fn) { return h('button', { class: 'btn', title: title, onclick: function () { close(); fn(); } }, GCS.icon(icon)); };
    d.appendChild(h('div', { class: 'head' }, h('span', null, 'Dual', h('b', null, 'Link')), h('span', { class: 'spacer' }),
      hb('bell', 'Vehicle messages', function () { GCS.toolbar.messages(); }),
      hb('sun', 'Sunlight / dark theme', function () { GCS.settings.set('theme', GCS.settings.get('theme') === 'sunlight' ? 'dark' : 'sunlight'); }),
      hb('expand', 'Fullscreen', function () { GCS.fullscreen.toggle(); })));
    VIEWS.forEach(function (v) {
      d.appendChild(h('a', { href: '#' + v.id, class: v.id === cur ? 'active' : '', onclick: close }, GCS.icon(v.icon), v.label));
    });
    document.body.appendChild(bg);
    document.body.appendChild(d);
  };

  /* Fullscreen gives the map the browser bar's height back (Chrome 66: webkit prefix) */
  GCS.fullscreen = {
    active: function () { return !!(document.fullscreenElement || document.webkitFullscreenElement); },
    toggle: function () {
      var d = document.documentElement;
      if (GCS.fullscreen.active()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      else {
        var req = d.requestFullscreen || d.webkitRequestFullscreen;
        if (req) { var p = req.call(d); if (p && p.catch) p.catch(function () { /* refused */ }); }
      }
    }
  };
  function autoFullscreen() {
    var once = function () {
      document.removeEventListener('touchend', once, true);
      if (GCS.isCompact() && String(GCS.settings.get('autoFullscreen')) !== 'false' &&!GCS.fullscreen.active()) GCS.fullscreen.toggle();
    };
    document.addEventListener('touchend', once, true);
  }

  /* ?bridge=host:port[&bridge=...] adds bridges on load (bookmark-friendly setup) */
  function bridgesFromUrl() {
    var q = location.search.replace(/^\?/, '').split('&');
    var list = GCS.settings.get('bridges').slice(), changed = false;
    q.forEach(function (kv) {
      var p = kv.split('=');
      if (p[0] === 'bridge' && p[1]) {
        var host = decodeURIComponent(p[1]);
        if (/^[\w.-]+:\d+$/.test(host) && list.indexOf(host) < 0 && host !== location.host) { list.push(host); changed = true; }
      }
    });
    if (changed) GCS.settings.set('bridges', list);
  }

  GCS.start = function () {
    bridgesFromUrl();
    applyTheme();
    applyLayout();
    GCS.bus.on('settings', function (k) { if (k === 'theme') applyTheme(); if (k === 'layout') applyLayout(); });
    window.addEventListener('resize', applyLayout);
    // handset: tap a shortened help text to read all of it
    document.addEventListener('click', function (e) {
      var t = e.target;
      if (t && t.matches && document.body.classList.contains('compact') && t.matches('.card > p.dim')) t.classList.toggle('open');
    });
    autoFullscreen();
    GCS.links = new GCS.core.LinkManager();
    GCS.vehicle = new GCS.core.Vehicle();
    GCS.tlog = new GCS.core.Tlog();
    buildNav();
    if (GCS.toolbar) GCS.toolbar.init();
    if (GCS.map) GCS.map.init();
    GCS.vehicle.on('connected', function () {
      GCS.toast('Vehicle connected', GCS.vehicle.fw.name + ' system ' + GCS.vehicle.sysid, 'ok');
      GCS.vehicle.params.autoMetadata();
    });
    GCS.vehicle.on('lost', function () { GCS.toast('Vehicle link lost', 'no heartbeat on any link', 'bad', 8000); });
    GCS.links.on('primary', function (l, prev) {
      if (l && prev) GCS.toast('Link switched', prev.name + ' → ' + l.name, 'warn');
    });
    window.addEventListener('hashchange', route);
    // Are we served by a bridge? Then use it, plus any configured bridges.
    fetch('/api/bridge', { cache: 'no-store' }).then(function (r) { return r.json(); })
      .then(function () { GCS.servedByBridge = true; })
      .catch(function () { GCS.servedByBridge = false; })
      .then(function () {
        GCS.links.discover().then(function () {
          if (!GCS.links.links.length) GCS.toast('No links', 'Add a bridge in Settings → Links', 'warn', 8000);
        });
      });
    route();
  };

  window.addEventListener('load', GCS.start);
})();
