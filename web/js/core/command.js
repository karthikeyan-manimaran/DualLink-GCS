/* Command protocol: COMMAND_LONG / COMMAND_INT with COMMAND_ACK, retries
 * (confirmation field incremented), IN_PROGRESS handling, link-aware timeouts.
 * Resolves {ok, result, resultName, progress} — never "ok" without an ACK. */
'use strict';
(function () {
  function CommandSender(vehicle) {
    this.v = vehicle;
    this.pending = {};      // command id -> handler
    var self = this;
    GCS.links.on('message', function (m) {
      if (m._name !== 'COMMAND_ACK' || m._sysid !== self.v.sysid) return;
      var h = self.pending[m.command];
      if (h) h(m);
    });
  }

  CommandSender.prototype._timeout = function () {
    var p = GCS.links.primary;
    return p && p.kind === 'radio' ? 2500 : 1500;
  };

  function resultName(code) { return MAV.enumName('MAV_RESULT', code).replace('MAV_RESULT_', ''); }

  /* opts: {int: true, frame, retries, timeout, target_component} params: [p1..p7] (x,y as int for COMMAND_INT) */
  CommandSender.prototype.send = function (cmd, params, opts) {
    opts = opts || {};
    var self = this;
    var p = (params || []).slice();
    while (p.length < 7) p.push(0);
    if (this.pending[cmd]) return Promise.resolve({ ok: false, result: -1, resultName: 'BUSY', detail: 'same command already in progress' });
    return new Promise(function (resolve) {
      var tries = 0, maxTries = (opts.retries === undefined ? 3 : opts.retries) + 1, timer = null;
      var done = function (r) {
        clearTimeout(timer);
        delete self.pending[cmd];
        resolve(r);
      };
      self.pending[cmd] = function (ack) {
        var rn = resultName(ack.result);
        if (rn === 'IN_PROGRESS') {
          clearTimeout(timer);
          timer = setTimeout(function () { done({ ok: false, result: -2, resultName: 'TIMEOUT', detail: 'in progress, no final ACK' }); }, 30000);
          if (opts.onProgress) opts.onProgress(ack.progress);
          return;
        }
        done({ ok: rn === 'ACCEPTED', result: ack.result, resultName: rn, progress: ack.progress });
      };
      var attempt = function () {
        if (tries >= maxTries) return done({ ok: false, result: -3, resultName: 'NO_ACK', detail: 'no acknowledgement from vehicle' });
        var tc = opts.target_component === undefined ? self.v.compid : opts.target_component;
        var used;
        if (opts.int) {
          used = GCS.links.send('COMMAND_INT', { target_system: self.v.sysid, target_component: tc,
            frame: opts.frame === undefined ? 6 : opts.frame, command: cmd, current: 0, autocontinue: 0,
            param1: p[0], param2: p[1], param3: p[2], param4: p[3], x: p[4] | 0, y: p[5] | 0, z: p[6] });
        } else {
          used = GCS.links.send('COMMAND_LONG', { target_system: self.v.sysid, target_component: tc, command: cmd,
            confirmation: tries, param1: p[0], param2: p[1], param3: p[2], param4: p[3], param5: p[4], param6: p[5], param7: p[6] });
        }
        tries++;
        if (!used) return done({ ok: false, result: -4, resultName: 'NO_LINK', detail: 'no open link' });
        timer = setTimeout(attempt, opts.timeout || self._timeout());
      };
      attempt();
    });
  };

  /* fire-and-forget (e.g. message interval requests, heartbeats) */
  CommandSender.prototype.sendNoAck = function (cmd, params) {
    var p = (params || []).slice();
    while (p.length < 7) p.push(0);
    return GCS.links.send('COMMAND_LONG', { target_system: this.v.sysid, target_component: this.v.compid, command: cmd,
      confirmation: 0, param1: p[0], param2: p[1], param3: p[2], param4: p[3], param5: p[4], param6: p[5], param7: p[6] });
  };

  GCS.core.CommandSender = CommandSender;
  GCS.core.resultName = resultName;
})();
