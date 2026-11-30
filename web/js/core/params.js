/* Parameter protocol + metadata.
 * Values always come from the vehicle (PARAM_VALUE). A write succeeds only when
 * the vehicle echoes the requested value. PX4 integers are byte-wise encoded. */
'use strict';
(function () {
  var REAL32 = 9;
  var INT = { 1: ['Uint8', 1], 2: ['Int8', 1], 3: ['Uint16', 2], 4: ['Int16', 2], 5: ['Uint32', 4], 6: ['Int32', 4] };
  var TYPE_NAME = { 1: 'UINT8', 2: 'INT8', 3: 'UINT16', 4: 'INT16', 5: 'UINT32', 6: 'INT32', 9: 'FLOAT' };
  var buf = new DataView(new ArrayBuffer(4));

  function decodeVal(raw, type, bytewise) {
    if (type === REAL32 || !INT[type]) return raw;
    if (!bytewise) return Math.round(raw);
    buf.setFloat32(0, raw, true);
    return buf['get' + INT[type][0]](0, true);
  }
  function encodeVal(v, type, bytewise) {
    if (type === REAL32 || !INT[type]) return v;
    if (!bytewise) return Math.round(v);
    buf.setUint32(0, 0, true);
    buf['set' + INT[type][0]](0, Math.round(v), true);
    return buf.getFloat32(0, true);
  }

  function ParamManager(v) {
    GCS.Emitter.call(this);
    this.v = v;
    this.values = {};
    this.count = null;
    this.state = 'idle';           // idle | loading | complete | partial
    this.meta = {};
    this.metaSource = null;
    this._waiters = [];
    var self = this;
    GCS.links.on('message', function (m) {
      if (m._name !== 'PARAM_VALUE' || m._sysid !== v.sysid) return;
      var name = m.param_id;
      var val = decodeVal(m.param_value, m.param_type, v.fw.bytewiseParams);
      var prev = self.values[name];
      self.values[name] = { value: val, type: m.param_type, index: m.param_index };
      if (m.param_count && m.param_count !== 65535) self.count = m.param_count;
      self._lastRx = performance.now();
      self._waiters.slice().forEach(function (w) { w(name, val, m); });
      if (self.state === 'complete' && prev && prev.value !== val) self.emit('changed', name, val);
      self.emit('value', name, val);
    });
  }
  ParamManager.prototype = Object.create(GCS.Emitter.prototype);

  /* internal entries such as PX4's _HASH_CHECK are not user parameters */
  ParamManager.prototype.list = function () { return Object.keys(this.values).filter(function (n) { return n[0] !== '_'; }).sort(); };
  ParamManager.prototype.get = function (n) { var p = this.values[n]; return p ? p.value : undefined; };
  ParamManager.prototype.has = function (n) { return n in this.values; };
  ParamManager.prototype.typeName = function (n) { var p = this.values[n]; return p ? TYPE_NAME[p.type] || String(p.type) : ''; };
  ParamManager.prototype.isFloat = function (n) { var p = this.values[n]; return p && p.type === REAL32; };

  ParamManager.prototype.fetchAll = function () {
    var self = this, v = this.v;
    if (this.state === 'loading') return this._loading;
    this.values = {}; this.count = null; this.state = 'loading';
    this.emit('state', this.state);
    var radio = function () { return GCS.links.primary && GCS.links.primary.kind === 'radio'; };
    var t0 = performance.now(); this._lastRx = t0;
    // Lossy links (radio: 5-15 % packet loss) lose dozens of parameters in the
    // first pass. Keep re-requesting the missing ones as long as each round
    // still makes progress; give up only after several rounds without any.
    var idle = 0, lastN = 0;
    GCS.links.send('PARAM_REQUEST_LIST', { target_system: v.sysid, target_component: v.compid });
    this._loading = new Promise(function (resolve) {
      var timer = setInterval(function () {
        var n = Object.keys(self.values).length;
        self.emit('progress', n, self.count);
        if (self.count && n >= self.count) return finish('complete');
        var stall = performance.now() - self._lastRx;
        if (stall > (radio() ? 1500 : 1000)) {
          idle = n > lastN ? 0 : idle + 1;
          lastN = n;
          if (idle > 8) return finish('partial');
          if (!self.count) {
            GCS.links.send('PARAM_REQUEST_LIST', { target_system: v.sysid, target_component: v.compid });
          } else {
            var have = {};
            Object.keys(self.values).forEach(function (k) { have[self.values[k].index] = 1; });
            var missing = [];
            for (var i = 0; i < self.count && missing.length < (radio() ? 24 : 60); i++) if (!have[i]) missing.push(i);
            missing.forEach(function (idx) {
              GCS.links.send('PARAM_REQUEST_READ', { target_system: v.sysid, target_component: v.compid, param_id: '', param_index: idx });
            });
          }
          self._lastRx = performance.now();
        }
      }, 250);
      function finish(st) {
        clearInterval(timer);
        self.state = st;
        self.emit('state', st);
        self.emit('progress', Object.keys(self.values).length, self.count);
        resolve({ state: st, received: Object.keys(self.values).length, total: self.count,
                  seconds: (performance.now() - t0) / 1000 });
      }
    });
    return this._loading;
  };

  ParamManager.prototype._wait = function (name, timeout) {
    var self = this;
    return new Promise(function (resolve) {
      var w = function (n, val, m) { if (n === name) { done(val, m); } };
      var t = setTimeout(function () { done(undefined); }, timeout);
      function done(val, m) {
        clearTimeout(t);
        self._waiters = self._waiters.filter(function (x) { return x !== w; });
        resolve(val === undefined ? null : { value: val, msg: m });
      }
      self._waiters.push(w);
    });
  };

  ParamManager.prototype.read = function (name) {
    var self = this, v = this.v;
    var attempt = function (k) {
      GCS.links.send('PARAM_REQUEST_READ', { target_system: v.sysid, target_component: v.compid, param_id: name, param_index: -1 });
      return self._wait(name, 2000).then(function (r) { return r || (k < 2 ? attempt(k + 1) : null); });
    };
    return attempt(0);
  };

  ParamManager.prototype.validate = function (name, value) {
    if (!this.has(name)) return 'unknown parameter (load parameters first)';
    if (typeof value !== 'number' || !isFinite(value)) return 'not a number';
    if (!this.isFloat(name) && Math.round(value) !== value) return 'integer parameter';
    var md = this.meta[name];
    if (md) {
      if (md.min !== undefined && md.min !== null && value < md.min) return 'below minimum ' + md.min;
      if (md.max !== undefined && md.max !== null && value > md.max) return 'above maximum ' + md.max;
    }
    return null;
  };

  /* make sure one parameter is known (read it on demand if the list download
   * missed it, e.g. over a lossy radio link) */
  ParamManager.prototype.ensure = function (name) {
    if (this.has(name)) return Promise.resolve(true);
    return this.read(name).then(function (r) { return !!r; });
  };

  ParamManager.prototype.set = function (name, value) {
    var self = this;
    if (!this.has(name)) {
      return this.ensure(name).then(function (ok) {
        return ok ? self._set(name, value) : { ok: false, error: 'unknown parameter (vehicle did not answer)' };
      });
    }
    return this._set(name, value);
  };
  ParamManager.prototype._set = function (name, value) {
    var self = this, v = this.v;
    var type = this.values[name].type;
    var raw = encodeVal(value, type, v.fw.bytewiseParams);
    var want = decodeVal(raw, type, v.fw.bytewiseParams);
    var attempt = function (k) {
      var link = GCS.links.send('PARAM_SET', { target_system: v.sysid, target_component: v.compid, param_id: name,
                                               param_value: raw, param_type: type });
      if (!link) return Promise.resolve({ ok: false, error: 'no link' });
      return self._wait(name, link.kind === 'radio' ? 3000 : 1500).then(function (r) {
        if (!r) return k < 2 ? attempt(k + 1) : { ok: false, error: 'no PARAM_VALUE echo' };
        var same = type === REAL32 ? Math.abs(r.value - want) <= Math.max(1e-6, Math.abs(want) * 1e-6) : r.value === want;
        return same ? { ok: true, value: r.value } : { ok: false, value: r.value, error: 'vehicle kept ' + r.value };
      });
    };
    return attempt(0);
  };

  /* ------------------------------------------------------- metadata */
  ParamManager.prototype.loadMetadata = function (doc, source, overlay) {
    var meta = overlay ? Object.assign({}, this.meta) : {};
    if (doc && doc.parameters) {                                   // PX4 parameters.json
      doc.parameters.forEach(function (p) {
        meta[p.name] = { group: p.group, short: p.shortDesc, long: p.longDesc, units: p.units, min: p.min, max: p.max,
                         def: p.default, decimals: p.decimalPlaces, inc: p.increment, values: p.values,
                         bitmask: p.bitmask, reboot: p.rebootRequired, category: p.category };
      });
    } else if (doc && typeof doc === 'object') {                   // ArduPilot apm.pdef.json
      Object.keys(doc).forEach(function (grp) {
        if (typeof doc[grp] !== 'object') return;
        Object.keys(doc[grp]).forEach(function (pn) {
          var p = doc[grp][pn];
          if (!p || typeof p !== 'object' || !p.DisplayName) return;
          var name = pn.indexOf(':') >= 0 ? pn.split(':')[1] : pn;
          var vals = p.Values ? Object.keys(p.Values).map(function (k) { return { value: +k, description: p.Values[k] }; }) : null;
          var bm = p.Bitmask ? Object.keys(p.Bitmask).map(function (k) { return { index: +k, description: p.Bitmask[k] }; }) : null;
          meta[name] = { group: grp || name.split('_')[0], short: p.DisplayName, long: p.Description, units: p.Units,
                         min: p.Range ? +p.Range.low : null, max: p.Range ? +p.Range.high : null,
                         values: vals, bitmask: bm, reboot: p.RebootRequired === 'True', category: p.User };
        });
      });
    }
    this.meta = meta;
    this.metaSource = source;
    this.emit('metadata', source, Object.keys(meta).length);
    return Object.keys(meta).length;
  };

  /* Metadata: the bundled file first (instant), then - like QGroundControl -
   * the vehicle's own metadata for its exact firmware and board (option lists
   * such as MAV_1_CONFIG = TELEM 1/2/3, Ethernet, baud lists, bitmasks), read by
   * the bridge from the autopilot (MAVLink FTP) and cached there. */
  ParamManager.prototype.autoMetadata = function () {
    var self = this;
    var file = this.v.fw.name === 'PX4' ? 'metadata/px4_parameters.json'
      : this.v.fw.name === 'ArduPilot' ? 'metadata/apm.pdef.json' : null;
    if (!file) return Promise.resolve(false);
    var bundled = this.metaSource ? Promise.resolve(true)
      : fetch(file).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
          .then(function (d) { return self.loadMetadata(d, file); }).catch(function () { return false; });
    return bundled.then(function () { return self.v.fw.name === 'PX4' && self.metaSource !== 'vehicle' ? self.vehicleMetadata() : false; });
  };
  ParamManager.prototype.vehicleMetadata = function (refresh) {
    var self = this, tries = 0, l = GCS.links.primary;
    if (!l || !l.bridge || this._metaReading) return Promise.resolve(false);
    var name = l.url.split('/link/')[1].split('?')[0];
    var url = 'http://' + l.bridge + '/api/param_metadata?link=' + encodeURIComponent(name) + (refresh ? '&refresh=1' : '');
    this._metaReading = true;
    this.emit('metadata-state', { state: 'fetching', got: 0, total: 0 });
    return new Promise(function (resolve) {
      var done = function (v) { self._metaReading = false; resolve(v); };
      (function poll() {
        fetch(tries ? url.replace('&refresh=1', '') : url, { cache: 'no-store' }).then(function (r) {
          if (r.status === 200) return r.json().then(function (doc) { self.loadMetadata(doc, 'vehicle', true); done(true); });
          return r.json().then(function (st) {
            self.emit('metadata-state', st);
            if (r.status === 202 && ++tries < 90) setTimeout(poll, 1500); else done(false);
          });
        }).catch(function () { if (++tries < 4) setTimeout(poll, 3000); else done(false); });
      })();
    });
  };

  ParamManager.prototype.group = function (name) {
    var md = this.meta[name];
    return md && md.group ? md.group : name.split('_')[0];
  };

  /* QGC .params file */
  ParamManager.prototype.toFile = function () {
    var self = this, v = this.v;
    var lines = ['# Onboard parameters for Vehicle ' + v.sysid, '#', '# Stack: ' + v.fw.name + ' ' + (v.s.fw_version || ''),
                 '# Vehicle-Id Component-Id Name Value Type'];
    this.list().forEach(function (n) {
      var p = self.values[n];
      var val = p.type === REAL32 ? Number(p.value.toPrecision(9)) : p.value;
      lines.push([v.sysid, v.compid, n, val, p.type].join('\t'));
    });
    return lines.join('\n') + '\n';
  };
  ParamManager.parseFile = function (text) {
    var out = {};
    text.split(/\r?\n/).forEach(function (line) {
      line = line.trim();
      if (!line || line[0] === '#') return;
      var p = line.split(/[\t ,]+/);
      if (p.length >= 5 && /^\d+$/.test(p[0])) out[p[2]] = parseFloat(p[3]);
      else if (p.length >= 2) out[p[0]] = parseFloat(p[1]);
    });
    return out;
  };

  GCS.core.ParamManager = ParamManager;
  GCS.core.paramCodec = { decode: decodeVal, encode: encodeVal };
})();
