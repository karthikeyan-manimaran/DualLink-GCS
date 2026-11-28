/* Onboard log list / download / erase (LOG_* messages), MAVLink shell
 * (SERIAL_CONTROL, PX4 nsh) and telemetry log recording (.tlog). */
'use strict';
(function () {
  /* -------------------------------------------------------- onboard logs */
  function LogManager(v) {
    GCS.Emitter.call(this);
    this.v = v;
    this.entries = [];
    this.active = null;
    var self = this;
    GCS.links.on('message', function (m) {
      if (m._sysid !== v.sysid) return;
      if (m._name === 'LOG_ENTRY' && self._listCb) self._listCb(m);
      if (m._name === 'LOG_DATA' && self.active) self._onData(m);
    });
  }
  LogManager.prototype = Object.create(GCS.Emitter.prototype);

  LogManager.prototype.list = function () {
    var self = this, v = this.v;
    return new Promise(function (resolve) {
      var got = {}, total = null, timer;
      var finish = function () {
        clearTimeout(timer); self._listCb = null;
        self.entries = Object.keys(got).map(function (k) { return got[k]; }).sort(function (a, b) { return a.id - b.id; });
        resolve(self.entries);
      };
      var bump = function () { clearTimeout(timer); timer = setTimeout(finish, 2500); };
      self._listCb = function (m) {
        total = m.num_logs;
        if (m.num_logs > 0) got[m.id] = { id: m.id, size: m.size, time: m.time_utc ? new Date(m.time_utc * 1000) : null };
        if (total !== null && Object.keys(got).length >= total) finish(); else bump();
      };
      GCS.links.send('LOG_REQUEST_LIST', { target_system: v.sysid, target_component: v.compid, start: 0, end: 0xffff });
      bump();
    });
  };

  LogManager.prototype.download = function (entry, onProgress) {
    var self = this, v = this.v;
    if (this.active) return Promise.reject(new Error('a download is already running'));
    var CH = 90, nChunks = Math.ceil(entry.size / CH);
    var a = this.active = { id: entry.id, size: entry.size, data: new Uint8Array(entry.size), have: new Uint8Array(nChunks),
                            n: 0, nChunks: nChunks, last: performance.now(), onProgress: onProgress, cancelled: false };
    var req = function (ofs, count) {
      GCS.links.send('LOG_REQUEST_DATA', { target_system: v.sysid, target_component: v.compid, id: entry.id, ofs: ofs, count: count });
    };
    req(0, 0xffffffff);
    return new Promise(function (resolve, reject) {
      a.resolve = resolve; a.reject = reject;
      a.timer = setInterval(function () {
        if (a.cancelled) { clearInterval(a.timer); self.active = null; return reject(new Error('cancelled')); }
        if (a.n >= nChunks) return;
        if (performance.now() - a.last > 1000) {
          // request the first missing run (up to 50 chunks)
          var i = 0;
          while (i < nChunks && a.have[i]) i++;
          var j = i;
          while (j < nChunks && !a.have[j] && j - i < 50) j++;
          req(i * CH, (j - i) * CH);
          a.last = performance.now();
        }
      }, 300);
    });
  };

  LogManager.prototype._onData = function (m) {
    var a = this.active;
    if (m.id !== a.id) return;
    var idx = Math.floor(m.ofs / 90);
    if (idx < a.nChunks && !a.have[idx] && m.count > 0) {
      a.data.set(m.data.slice(0, Math.min(m.count, a.size - m.ofs)), m.ofs);
      a.have[idx] = 1;
      a.n++;
      a.last = performance.now();
      if (a.onProgress && (a.n % 20 === 0 || a.n === a.nChunks)) a.onProgress(a.n * 90, a.size);
    }
    if (a.n >= a.nChunks) {
      clearInterval(a.timer);
      GCS.links.send('LOG_REQUEST_END', { target_system: this.v.sysid, target_component: this.v.compid });
      this.active = null;
      a.resolve(new Blob([a.data], { type: 'application/octet-stream' }));
    }
  };

  LogManager.prototype.cancel = function () { if (this.active) this.active.cancelled = true; };
  LogManager.prototype.eraseAll = function () {
    GCS.links.send('LOG_ERASE', { target_system: this.v.sysid, target_component: this.v.compid });
    return GCS.sleep(1500).then(this.list.bind(this));
  };

  /* -------------------------------------------------------- shell */
  var DEV_SHELL = 10, RESPOND = 2, EXCLUSIVE = 4;
  function Shell(v) {
    GCS.Emitter.call(this);
    this.v = v;
    this.open = false;
    var self = this;
    var dec = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;
    GCS.links.on('message', function (m) {
      if (m._name !== 'SERIAL_CONTROL' || m._sysid !== v.sysid || m.device !== DEV_SHELL || !m.count) return;
      var bytes = new Uint8Array(m.data.slice(0, m.count));
      self.emit('data', dec ? dec.decode(bytes) : String.fromCharCode.apply(null, bytes));
    });
  }
  Shell.prototype = Object.create(GCS.Emitter.prototype);
  Shell.prototype._send = function (bytes) {
    var d = new Array(70).fill(0);
    for (var i = 0; i < bytes.length; i++) d[i] = bytes[i];
    GCS.links.send('SERIAL_CONTROL', { device: DEV_SHELL, flags: RESPOND | EXCLUSIVE, timeout: 0, baudrate: 0,
                                       count: bytes.length, data: d, target_system: this.v.sysid, target_component: this.v.compid });
  };
  Shell.prototype.start = function () {
    var self = this;
    if (this.open) return;
    this.open = true;
    this._poll = setInterval(function () { self._send([]); }, 150);
    this.write('\n');
  };
  Shell.prototype.stop = function () { this.open = false; clearInterval(this._poll); };
  Shell.prototype.write = function (text) {
    var b = typeof TextEncoder !== 'undefined' ? Array.prototype.slice.call(new TextEncoder().encode(text))
      : text.split('').map(function (c) { return c.charCodeAt(0); });
    for (var i = 0; i < b.length; i += 70) this._send(b.slice(i, i + 70));
  };

  /* -------------------------------------------------------- tlog recorder */
  function Tlog() {
    this.recording = false;
    this.chunks = []; this.bytes = 0; this.packets = 0; this.started = null;
    this.limit = 200 * 1024 * 1024;
    var self = this;
    GCS.links.on('message', function (m, link, pkt) {
      if (!self.recording || !pkt) return;
      var us = Date.now() * 1000;
      var rec = new Uint8Array(8 + pkt.raw.length);
      var dv = new DataView(rec.buffer);
      dv.setUint32(0, Math.floor(us / 4294967296), false);          // big-endian uint64 µs (QGC/MP tlog)
      dv.setUint32(4, us % 4294967296, false);
      rec.set(pkt.raw, 8);
      self.chunks.push(rec); self.bytes += rec.length; self.packets++;
      if (self.bytes > self.limit) self.stop();
    });
  }
  Tlog.prototype.start = function () { this.chunks = []; this.bytes = 0; this.packets = 0; this.started = new Date(); this.recording = true; };
  Tlog.prototype.stop = function () { this.recording = false; };
  Tlog.prototype.blob = function () { return new Blob(this.chunks, { type: 'application/octet-stream' }); };
  Tlog.prototype.filename = function () {
    var d = this.started || new Date();
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + '-' + p(d.getMinutes()) + '-' + p(d.getSeconds()) + '.tlog';
  };

  GCS.core.LogManager = LogManager;
  GCS.core.Shell = Shell;
  GCS.core.Tlog = Tlog;
})();
