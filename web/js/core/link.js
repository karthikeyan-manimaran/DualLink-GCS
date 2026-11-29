/* One MAVLink link = one WebSocket to a bridge endpoint (/link/<name>).
 * Tracks health per link: vehicle heartbeat age, packet loss (sequence gaps),
 * round-trip time (TIMESYNC on this link), rates, RADIO_STATUS RSSI. */
'use strict';
(function () {
  var nowMs = function () { return performance.now(); };

  function Link(cfg) {
    GCS.Emitter.call(this);
    this.url = cfg.url;
    this.name = cfg.name || cfg.url;
    this.kind = cfg.kind || 'other';            // wifi | radio | other
    this.priority = cfg.priority === undefined ? 30 : cfg.priority;
    this.enabled = cfg.enabled !== false;
    this.bridge = cfg.bridge || null;
    this.state = 'idle';
    this.ws = null;
    this.seq = 0;
    this.backoff = 500;
    var self = this;
    this.parser = new MAV.Parser(function (pkt) { self._onPacket(pkt); });
    this.resetStats();
  }
  Link.prototype = Object.create(GCS.Emitter.prototype);

  Link.prototype.resetStats = function () {
    this.stats = { rxBytes: 0, txBytes: 0, rxPkts: 0, txPkts: 0, lastRx: null, lastVehicleHb: null,
                   rxBps: 0, pps: 0, lossPct: null, rttMs: null, rttAvg: null, rssi: null, remrssi: null, noise: null,
                   rates: {}, openedAt: null, failures: 0 };
    this._win = { t: nowMs(), bytes: 0, pkts: 0, counts: {} };
    this._seqs = {};
    this._loss = { rx: 0, lost: 0 };
  };

  Link.prototype.connect = function () {
    if (!this.enabled || this.state === 'connecting' || this.state === 'open') return;
    var self = this;
    this.state = 'connecting';
    this.emit('state', this.state);
    var ws;
    try { ws = new WebSocket(this.url); } catch (e) { return this._closed(); }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    var timer = setTimeout(function () { if (self.state === 'connecting') { try { ws.close(); } catch (e) { /* */ } } }, 6000);
    ws.onopen = function () {
      clearTimeout(timer);
      self.state = 'open'; self.backoff = 500; self.stats.openedAt = nowMs();
      self.emit('state', self.state);
    };
    ws.onmessage = function (ev) {
      var b = new Uint8Array(ev.data);
      self.stats.rxBytes += b.length; self._win.bytes += b.length;
      self.stats.lastRx = nowMs();
      self.parser.push(b);
    };
    ws.onclose = function () { clearTimeout(timer); self._closed(); };
    ws.onerror = function () { /* onclose follows */ };
  };

  Link.prototype._closed = function () {
    var was = this.state;
    this.state = 'closed';
    this.ws = null;
    if (was === 'open') this.stats.failures++;
    this.emit('state', this.state);
    if (!this.enabled) return;
    var self = this;
    setTimeout(function () { self.connect(); }, this.backoff);
    this.backoff = Math.min(this.backoff * 2, 8000);
  };

  Link.prototype.disconnect = function () {
    this.enabled = false;
    if (this.ws) { try { this.ws.close(); } catch (e) { /* */ } }
    this.state = 'idle';
    this.emit('state', this.state);
  };

  Link.prototype._onPacket = function (pkt) {
    var s = this.stats;
    s.rxPkts++; this._win.pkts++;
    var msg = MAV.decode(pkt);
    if (!msg) return;
    this._win.counts[msg._name] = (this._win.counts[msg._name] || 0) + 1;
    // packet loss: sequence gaps from the autopilot component
    if (msg._compid === 1 && msg._sysid !== 255) {
      var key = msg._sysid;
      var last = this._seqs[key];
      if (last !== undefined) {
        var gap = (pkt.seq - last - 1) & 0xff;
        if (gap < 128) this._loss.lost += gap;          // ignore reordering / restarts
      }
      this._seqs[key] = pkt.seq;
      this._loss.rx++;
      if (msg._name === 'HEARTBEAT' && msg.autopilot !== 8 && msg.type !== 6) s.lastVehicleHb = nowMs();
    }
    if (msg._name === 'TIMESYNC' && msg.tc1 !== 0 && this._tsSent && Math.abs(msg.ts1 - this._tsSent) < 1) {
      s.rttMs = Math.round((nowMs() * 1e6 - this._tsSent) / 1e4) / 100;
      this._tsSent = null;
      this._rttSample(s.rttMs);
    }
    if (msg._name === 'RADIO_STATUS') { s.rssi = msg.rssi; s.remrssi = msg.remrssi; s.noise = msg.noise; }
    this.emit('message', msg, pkt);
  };

  Link.prototype.tick = function () {                 // called at 1 Hz by the manager
    var w = this._win, now = nowMs(), dt = (now - w.t) / 1000;
    if (dt <= 0) return;
    var s = this.stats;
    s.rxBps = w.bytes / dt; s.pps = w.pkts / dt;
    var rates = {};
    Object.keys(w.counts).forEach(function (k) { rates[k] = w.counts[k] / dt; });
    s.rates = rates;
    var L = this._loss;
    if (L.rx + L.lost > 20) {
      s.lossPct = 100 * L.lost / (L.rx + L.lost);
      L.rx = Math.floor(L.rx / 2); L.lost = Math.floor(L.lost / 2);   // decaying window
    }
    this._win = { t: now, bytes: 0, pkts: 0, counts: {} };
    if (this._tsSent) this._rttSample(1000);          // last probe unanswered for a second: count as slow
    if (this.state === 'open' && s.lastVehicleHb !== null) {
      this._tsSent = Math.round(nowMs() * 1e6);
      this.send('TIMESYNC', { tc1: 0, ts1: this._tsSent, target_system: 0, target_component: 0 });
    }
  };

  /* Smoothed round trip (GCS -> autopilot -> GCS). A link becomes "slow" above
   * 150 ms and fast again below 100 ms (hysteresis); the link manager prefers a
   * fast link over a slow one. */
  Link.prototype._rttSample = function (ms) {
    var s = this.stats;
    s.rttAvg = s.rttAvg === null || s.rttAvg === undefined ? ms : s.rttAvg * 0.7 + ms * 0.3;
    if (s.rttAvg > 150) this.slow = true;
    else if (s.rttAvg < 100) this.slow = false;
  };

  /* error reported by the bridge for this link's source (e.g. serial port missing, UDP port in use) */
  Link.prototype.bridgeError = function () {
    var b = this.bridge && GCS.links.bridges[this.bridge];
    if (!b || !b.ok) return null;
    var name = this.url.split('/link/')[1].split('?')[0];
    var st = b.info.links.filter(function (x) { return x.name === name; })[0];
    if (!st) return 'link no longer offered by bridge';
    if (!st.connected) return st.error || 'source not connected';
    return null;
  };
  Link.prototype.statusText = function () {
    if (!this.enabled) return 'disabled';
    if (this.state !== 'open') return this.state === 'connecting' ? 'connecting' : 'bridge unreachable';
    if (this.healthy()) return 'vehicle OK';
    var e = this.bridgeError();
    return e ? 'bridge: ' + e : 'no vehicle on this link';
  };

  Link.prototype.hbAge = function () {
    return this.stats.lastVehicleHb === null ? Infinity : (nowMs() - this.stats.lastVehicleHb) / 1000;
  };
  Link.prototype.healthy = function () { return this.state === 'open' && this.hbAge() < 2.5; };

  Link.prototype.send = function (name, fields) {
    if (this.state !== 'open') return false;
    var bytes = MAV.encode(name, fields, { sysid: GCS.settings.get('gcsSysid'), compid: GCS.settings.get('gcsCompid'),
                                           seq: this.seq });
    this.seq = (this.seq + 1) & 0xff;
    return this.sendRaw(bytes);
  };
  Link.prototype.sendRaw = function (bytes) {
    if (this.state !== 'open' || !this.ws) return false;
    try { this.ws.send(bytes); } catch (e) { return false; }
    this.stats.txBytes += bytes.length; this.stats.txPkts++;
    return true;
  };

  /* quality 0..100 for the toolbar indicator */
  Link.prototype.quality = function () {
    if (!this.healthy()) return 0;
    var q = 100;
    if (this.stats.lossPct !== null) q -= Math.min(70, this.stats.lossPct * 3);
    var age = this.hbAge();
    if (age > 1.2) q -= 30;
    if (this.slow) q -= 30;
    if (this.stats.rssi !== null && this.stats.rssi < 255) q = Math.min(q, this.stats.rssi / 2.54);
    return Math.max(5, Math.round(q));
  };

  GCS.core.Link = Link;
})();
