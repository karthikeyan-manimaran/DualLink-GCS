/* Mission protocol (MISSION_ITEM_INT) for mission (0), geofence (1) and rally (2).
 * Editor items: {command, frame, param1..param4, lat, lon, alt, autocontinue}.
 * ArduPilot stores HOME as item 0 of the mission: added on upload, removed on download. */
'use strict';
(function () {
  var GLOBAL_FRAMES = { 0: 1, 3: 1, 5: 1, 6: 1, 10: 1, 11: 1 };
  var INT_FRAME = { 0: 5, 3: 6, 10: 11 };                       // float frame -> INT variant
  var TYPES = { mission: 0, fence: 1, rally: 2 };

  function MissionManager(v) {
    GCS.Emitter.call(this);
    this.v = v;
    this.busy = false;
    this.onVehicle = { 0: null, 1: null, 2: null };            // last downloaded/uploaded items
    var self = this;
    this._q = [];
    GCS.links.on('message', function (m) {
      if (m._sysid !== v.sysid) return;
      if (/^MISSION_(REQUEST|REQUEST_INT|ACK|COUNT|ITEM_INT)$/.test(m._name)) self._q.forEach(function (fn) { fn(m); });
    });
  }
  MissionManager.prototype = Object.create(GCS.Emitter.prototype);
  MissionManager.TYPES = TYPES;

  function toWire(it, seq, type) {
    var glob = GLOBAL_FRAMES[it.frame];
    return {
      target_system: 0, target_component: 0, seq: seq,
      frame: INT_FRAME[it.frame] !== undefined ? INT_FRAME[it.frame] : it.frame,
      command: it.command, current: 0, autocontinue: it.autocontinue === 0 ? 0 : 1,
      param1: num(it.param1), param2: num(it.param2), param3: num(it.param3), param4: num(it.param4),
      x: glob ? Math.round((it.lat || 0) * 1e7) : Math.round(it.lat || 0),
      y: glob ? Math.round((it.lon || 0) * 1e7) : Math.round(it.lon || 0),
      z: num(it.alt), mission_type: type
    };
  }
  function num(v) { return v === undefined || v === null || v === '' ? 0 : +v; }
  function fromWire(m) {
    var glob = GLOBAL_FRAMES[m.frame];
    var back = { 5: 0, 6: 3, 11: 10 };
    return { command: m.command, frame: back[m.frame] !== undefined ? back[m.frame] : m.frame,
             param1: m.param1, param2: m.param2, param3: m.param3, param4: m.param4,
             lat: glob ? m.x / 1e7 : m.x, lon: glob ? m.y / 1e7 : m.y, alt: m.z, autocontinue: m.autocontinue };
  }
  MissionManager.toWire = toWire;
  MissionManager.fromWire = fromWire;

  MissionManager.prototype._stepTimeout = function () {
    var p = GCS.links.primary;
    return p && p.kind === 'radio' ? 3000 : 1500;
  };

  MissionManager.prototype._run = function (fn) {
    var self = this;
    if (this.busy) return Promise.resolve({ ok: false, error: 'another transfer is in progress' });
    this.busy = true;
    return new Promise(function (resolve) {
      fn(function (r) {
        self.busy = false;
        self._q = [];
        resolve(r);
      });
    });
  };

  MissionManager.prototype.upload = function (type, items, onProgress) {
    var self = this, v = this.v;
    items = items.slice();
    if (type === 0 && v.fw.name === 'ArduPilot') {
      var h = v.s.home || { lat: 0, lon: 0, alt: 0 };
      items.unshift({ command: 16, frame: 0, lat: h.lat, lon: h.lon, alt: h.alt });
    }
    var wire = items.map(function (it, i) { return toWire(it, i, type); });
    return this._run(function (done) {
      var n = wire.length, sentMax = -1, tries = 0, timer = null, last;
      var sendCount = function () {
        GCS.links.send('MISSION_COUNT', { target_system: v.sysid, target_component: v.compid, count: n, mission_type: type, opaque_id: 0 });
      };
      var arm = function () {
        clearTimeout(timer);
        timer = setTimeout(function () {
          if (++tries > 6) { done({ ok: false, error: 'timeout: vehicle stopped requesting items (' + (sentMax + 1) + '/' + n + ')' }); return; }
          last();
          arm();
        }, self._stepTimeout());
      };
      self._q.push(function (m) {
        if ((m.mission_type || 0) !== type) return;
        if (m._name === 'MISSION_ACK') {
          var res = MAV.enumName('MAV_MISSION_RESULT', m.type).replace('MAV_MISSION_', '');
          if (res === 'ACCEPTED' && (sentMax === n - 1 || n === 0)) {
            clearTimeout(timer);
            self.onVehicle[type] = items;
            self.emit('uploaded', type, items);
            done({ ok: true, count: n });
          } else if (res !== 'ACCEPTED') {
            clearTimeout(timer);
            done({ ok: false, error: 'vehicle rejected: ' + res });
          }
          return;
        }
        if (m._name === 'MISSION_REQUEST_INT' || m._name === 'MISSION_REQUEST') {
          if (m.seq < 0 || m.seq >= n) return;
          tries = 0;
          last = function () { GCS.links.send('MISSION_ITEM_INT', Object.assign({}, wire[m.seq], { target_system: v.sysid, target_component: v.compid })); };
          last();
          sentMax = Math.max(sentMax, m.seq);
          if (onProgress) onProgress(m.seq + 1, n);
          arm();
        }
      });
      last = sendCount;
      sendCount();
      arm();
    });
  };

  MissionManager.prototype.download = function (type, onProgress) {
    var self = this, v = this.v;
    return this._run(function (done) {
      var count = null, items = [], timer = null, tries = 0, req;
      var arm = function () {
        clearTimeout(timer);
        timer = setTimeout(function () {
          if (++tries > 6) { done({ ok: false, error: 'timeout during download' }); return; }
          req();
          arm();
        }, self._stepTimeout());
      };
      var requestItem = function (seq) {
        req = function () { GCS.links.send('MISSION_REQUEST_INT', { target_system: v.sysid, target_component: v.compid, seq: seq, mission_type: type }); };
        req();
        arm();
      };
      self._q.push(function (m) {
        if ((m.mission_type || 0) !== type) return;
        if (m._name === 'MISSION_COUNT' && count === null) {
          count = m.count; tries = 0;
          if (count === 0) {
            clearTimeout(timer);
            GCS.links.send('MISSION_ACK', { target_system: v.sysid, target_component: v.compid, type: 0, mission_type: type });
            self.onVehicle[type] = [];
            return done({ ok: true, items: [] });
          }
          requestItem(0);
        } else if (m._name === 'MISSION_ITEM_INT' && count !== null && m.seq === items.length) {
          tries = 0;
          items.push(fromWire(m));
          if (onProgress) onProgress(items.length, count);
          if (items.length < count) requestItem(items.length);
          else {
            clearTimeout(timer);
            GCS.links.send('MISSION_ACK', { target_system: v.sysid, target_component: v.compid, type: 0, mission_type: type });
            if (type === 0 && v.fw.name === 'ArduPilot') items.shift();
            self.onVehicle[type] = items;
            self.emit('downloaded', type, items);
            done({ ok: true, items: items });
          }
        }
      });
      req = function () { GCS.links.send('MISSION_REQUEST_LIST', { target_system: v.sysid, target_component: v.compid, mission_type: type }); };
      req();
      arm();
    });
  };

  MissionManager.prototype.clear = function (type) {
    var self = this, v = this.v;
    return this._run(function (done) {
      var tries = 0, timer;
      var send = function () {
        if (tries++ > 4) return done({ ok: false, error: 'no MISSION_ACK' });
        GCS.links.send('MISSION_CLEAR_ALL', { target_system: v.sysid, target_component: v.compid, mission_type: type });
        timer = setTimeout(send, self._stepTimeout());
      };
      self._q.push(function (m) {
        if (m._name === 'MISSION_ACK' && (m.mission_type || 0) === type) {
          clearTimeout(timer);
          var res = MAV.enumName('MAV_MISSION_RESULT', m.type).replace('MAV_MISSION_', '');
          if (res === 'ACCEPTED') { self.onVehicle[type] = []; self.emit('uploaded', type, []); }
          done({ ok: res === 'ACCEPTED', error: res === 'ACCEPTED' ? null : res });
        }
      });
      send();
    });
  };

  GCS.core.MissionManager = MissionManager;
})();
