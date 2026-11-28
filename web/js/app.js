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
    document.body.className = 'theme-' + GCS.settings.get('theme');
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
    GCS.bus.on('settings', function (k) { if (k === 'theme') applyTheme(); });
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
