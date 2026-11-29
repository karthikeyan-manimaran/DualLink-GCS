/* Multi-link manager: discovers bridges, keeps every link connected, selects
 * the primary link, fails over automatically, sends GCS heartbeats on all links.
 *
 * Policy
 *  - healthy link = WebSocket open AND vehicle heartbeat seen < 2.5 s ago
 *  - primary = healthy link with the best (lowest) priority number; Wi-Fi
 *    defaults to 10 (high bandwidth), radio to 20 (long range)
 *  - failover is immediate when the primary becomes unhealthy; switching BACK
 *    to a better link waits until it has been healthy for 3 s (hysteresis)
 *  - vehicle state and transactions (parameters, missions, logs) use the
 *    primary only; every link is still monitored and heartbeated, so the
 *    autopilot sees the GCS on all its MAVLink instances
 *  - the operator can pin a link (settings.preferredLink) */
'use strict';
(function () {
  function guessKind(name) {
    var n = name.toLowerCase();
    if (/wifi|wlan|eth|lan|jetson|companion|net/.test(n)) return 'wifi';
    if (/radio|rf|telem|sik|h12|air|rc|serial|uart|915|433/.test(n)) return 'radio';
    return 'other';
  }
  var PRIO = { wifi: 10, radio: 20, other: 30 };

  function LinkManager() {
    GCS.Emitter.call(this);
    this.links = [];
    this.primary = null;
    this.bridges = {};            // host -> last /api/bridge info or error
    this._healthySince = {};
    var self = this;
    setInterval(function () { self._select(); }, 250);
    setInterval(function () { self._heartbeat(); }, 1000);
    setInterval(function () { self.discover(); }, 10000);
  }
  LinkManager.prototype = Object.create(GCS.Emitter.prototype);

  /* bridges to use: the one serving this page, the configured ones, and the
   * ones found automatically (bridges announce each other on the LAN, see
   * Discovery in duallink_bridge.py) */
  LinkManager.prototype.bridgeHosts = function () {
    var hosts = [];
    if (GCS.servedByBridge) hosts.push(location.host);
    (GCS.settings.get('bridges') || []).forEach(function (h) { if (hosts.indexOf(h) < 0) hosts.push(h); });
    if (GCS.settings.get('autoDiscover') !== false) {
      (this.discovered || []).forEach(function (h) { if (hosts.indexOf(h) < 0) hosts.push(h); });
    }
    return hosts;
  };

  LinkManager.prototype.discover = function (depth) {
    var self = this, hosts = this.bridgeHosts();
    var keys = GCS.settings.get('bridgeKeys') || {};
    this.discovered = this.discovered || [];
    return Promise.all(hosts.map(function (host) {
      var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var t = ctl ? setTimeout(function () { ctl.abort(); }, 4000) : null;
      return fetch('http://' + host + '/api/bridge', { cache: 'no-store', signal: ctl ? ctl.signal : undefined })
        .then(function (r) { return r.json(); })
        .then(function (info) { if (t) clearTimeout(t); return { host: host, info: info }; })
        .catch(function (e) { if (t) clearTimeout(t); return { host: host, error: String(e && e.message || e) }; });
    })).then(function (res) {
      // in list order, so the page's own bridge wins when one bridge answers under two addresses
      var ids = {}, fresh = false;
      res.forEach(function (r) {
        if (r.error) { self.bridges[r.host] = { ok: false, error: r.error, t: Date.now(), auto: self.discovered.indexOf(r.host) >= 0 }; return; }
        var id = r.info.id;
        if (id && ids[id] && ids[id] !== r.host) {
          self.bridges[r.host] = { ok: false, error: 'same bridge as ' + ids[id], dup: true, t: Date.now() };
          return;
        }
        if (id) ids[id] = r.host;
        self.bridges[r.host] = { ok: true, info: r.info, t: Date.now(), auto: self.discovered.indexOf(r.host) >= 0 };
        r.info.links.forEach(function (l) {
          var url = 'ws://' + r.host + l.path + (keys[r.host] ? '?key=' + encodeURIComponent(keys[r.host]) : '');
          if (!self.find(url)) self.add({ url: url, name: l.name, bridge: r.host, auto: true });
        });
      });
      // bridges announced by the ones we reach
      if (GCS.settings.get('autoDiscover') !== false) {
        res.forEach(function (r) {
          (r.info && r.info.peers || []).forEach(function (p) {
            if (ids[p.id] || hosts.indexOf(p.host) >= 0 || self.discovered.indexOf(p.host) >= 0) return;
            self.discovered.push(p.host); fresh = true;
          });
        });
      }
      self.emit('links'); GCS.bus.emit('bridges', self.bridges);
      if (fresh && (depth || 0) < 3) return self.discover((depth || 0) + 1);
    });
  };

  LinkManager.prototype.find = function (url) {
    for (var i = 0; i < this.links.length; i++) if (this.links[i].url === url) return this.links[i];
    return null;
  };

  LinkManager.prototype.add = function (cfg) {
    var saved = (GCS.settings.get('links') || {})[cfg.url] || {};
    var kind = saved.kind || cfg.kind || guessKind(cfg.name || cfg.url);
    var link = new GCS.core.Link({
      url: cfg.url, name: saved.label || cfg.name, kind: kind, bridge: cfg.bridge,
      priority: saved.priority !== undefined ? saved.priority : PRIO[kind],
      enabled: saved.enabled !== undefined ? saved.enabled : true
    });
    var self = this;
    link.on('message', function (msg, pkt) {
      self.emit('any', msg, link, pkt);
      if (link === self.primary) self.emit('message', msg, link, pkt);
    });
    link.on('state', function () { self.emit('links'); });
    this.links.push(link);
    link.connect();
    this.emit('links');
    return link;
  };

  LinkManager.prototype.remove = function (link) {
    link.disconnect();
    this.links = this.links.filter(function (l) { return l !== link; });
    var cfg = GCS.settings.get('links');
    delete cfg[link.url];
    GCS.settings.set('links', cfg);
    if (this.primary === link) this.primary = null;
    this.emit('links');
  };

  LinkManager.prototype.configure = function (link, patch) {
    Object.keys(patch).forEach(function (k) { link[k === 'label' ? 'name' : k] = patch[k]; });
    var cfg = GCS.settings.get('links') || {};
    cfg[link.url] = { enabled: link.enabled, priority: link.priority, kind: link.kind, label: link.name };
    GCS.settings.set('links', cfg);
    if (patch.enabled === true) link.connect();
    if (patch.enabled === false) link.disconnect();
    this.emit('links');
  };

  LinkManager.prototype._select = function () {
    var now = performance.now();
    var self = this;
    this.links.forEach(function (l) {
      if (l.healthy()) { if (!self._healthySince[l.url]) self._healthySince[l.url] = now; }
      else delete self._healthySince[l.url];
    });
    var pinned = GCS.settings.get('preferredLink');
    // rank: priority, but a slow link (smoothed round trip > 150 ms) loses to a fast one
    var fastFirst = GCS.settings.get('preferFast') !== false;
    var rank = function (l) { return l.priority + (fastFirst && l.slow ? 1000 : 0); };
    var cand = this.links.filter(function (l) { return l.enabled && l.healthy(); })
      .sort(function (a, b) { return rank(a) - rank(b); });
    var next = this.primary;
    if (pinned && pinned !== 'auto') {
      var p = this.find(pinned);
      if (p && p.healthy()) next = p;
      else if (!GCS.settings.get('autoFailover')) next = p || next;
      else if (cand.length) next = cand[0];
    } else if (!this.primary || !this.primary.healthy()) {
      next = cand.length ? cand[0] : this.primary;           // immediate failover
    } else if (cand.length && cand[0] !== this.primary && rank(cand[0]) < rank(this.primary)) {
      // a better link (higher priority, or fast while the primary is slow):
      // switch once it has been healthy AND better for 3 s (no flapping)
      if (this._better !== cand[0]) { this._better = cand[0]; this._betterSince = now; }
      if (now - this._betterSince > 3000 && now - this._healthySince[cand[0].url] > 3000) next = cand[0];
    } else {
      this._better = null;
    }
    if (!next) {                                              // nothing healthy yet: any open link
      var open = this.links.filter(function (l) { return l.state === 'open'; })
        .sort(function (a, b) { return a.priority - b.priority; });
      next = open[0] || null;
    }
    if (next !== this.primary) {
      var prev = this.primary;
      this.primary = next;
      this.emit('primary', next, prev);
    }
  };

  LinkManager.prototype._heartbeat = function () {
    this.links.forEach(function (l) {
      l.tick();
      l.send('HEARTBEAT', { type: 6, autopilot: 8, base_mode: 0, custom_mode: 0, system_status: 4, mavlink_version: 3 });
    });
    this.emit('tick');
  };

  /* Send on the primary link (fallback: any open link). Returns the link used or null. */
  LinkManager.prototype.send = function (name, fields) {
    var l = this.primary && this.primary.state === 'open' ? this.primary : null;
    if (!l) l = this.links.filter(function (x) { return x.state === 'open'; })[0] || null;
    if (!l) return null;
    return l.send(name, fields) ? l : null;
  };

  LinkManager.prototype.anyHealthy = function () {
    return this.links.some(function (l) { return l.healthy(); });
  };

  GCS.core.LinkManager = LinkManager;
  GCS.core.guessKind = guessKind;
})();
