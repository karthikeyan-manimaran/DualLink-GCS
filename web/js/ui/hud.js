/* Primary flight display (canvas): artificial horizon with pitch ladder and roll
 * scale, speed tape (left), altitude tape (right), heading tape (top),
 * vertical speed, mode / armed annunciator. Redrawn on requestAnimationFrame. */
'use strict';
GCS.PFD = function (canvas) {
  this.c = canvas;
  var self = this, dirty = true, w = 0, hgt = 0, queued = false, lastConn = null;
  // Redraw only when new data arrives (on the next animation frame, so the
  // attitude shown is never older than one frame) or the size changes. A
  // permanent 60 fps redraw would load a handset's CPU and slow the whole UI.
  var FAST = { ATTITUDE: 1, ATTITUDE_QUATERNION: 1, VFR_HUD: 1, GLOBAL_POSITION_INT: 1, HEARTBEAT: 1 };
  var off = GCS.vehicle.on('msg', function (m) { if (FAST[m._name]) kick(); });
  var timer = setInterval(function () {                     // link-loss / size changes
    var con = GCS.vehicle.connected();
    if (con !== lastConn || canvas.clientWidth !== w || canvas.clientHeight !== hgt) { lastConn = con; kick(); }
  }, 250);
  function kick() { dirty = true; if (!queued) { queued = true; requestAnimationFrame(frame); } }
  function frame() {
    queued = false;
    if (!canvas.isConnected) { off(); clearInterval(timer); return; }
    if (!dirty) return;
    dirty = false; w = canvas.clientWidth; hgt = canvas.clientHeight;
    self.draw(GCS.vehicle.s);
  }
  kick();
};
GCS.PFD.prototype.draw = function (s) {
  var c = this.c, dpr = window.devicePixelRatio || 1, W = c.clientWidth, H = c.clientHeight;
  if (!W) return;
  if (c.width !== Math.round(W * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
  var g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  var have = s.roll !== undefined && GCS.vehicle.connected();
  var roll = have ? s.roll * Math.PI / 180 : 0, pitch = have ? s.pitch : 0;
  var cx = W / 2, cy = H / 2 + 8, ppd = H / 45;
  // horizon
  g.save();
  g.beginPath(); g.rect(0, 0, W, H); g.clip();
  g.translate(cx, cy); g.rotate(-roll); g.translate(0, pitch * ppd);
  var sky = g.createLinearGradient(0, -H, 0, 0); sky.addColorStop(0, have ? '#0b4f9c' : '#333'); sky.addColorStop(1, have ? '#3b8fdc' : '#444');
  var gnd = g.createLinearGradient(0, 0, 0, H); gnd.addColorStop(0, have ? '#8a5a2b' : '#2a2a2a'); gnd.addColorStop(1, have ? '#4a2f14' : '#1c1c1c');
  g.fillStyle = sky; g.fillRect(-W * 2, -H * 4, W * 4, H * 4);
  g.fillStyle = gnd; g.fillRect(-W * 2, 0, W * 4, H * 4);
  g.strokeStyle = '#fff'; g.lineWidth = 1.5;
  g.beginPath(); g.moveTo(-W * 2, 0); g.lineTo(W * 2, 0); g.stroke();
  g.font = '10px sans-serif'; g.fillStyle = '#fff'; g.textAlign = 'left';
  for (var p = -40; p <= 40; p += 5) {
    if (!p) continue;
    var y = -p * ppd, len = p % 10 === 0 ? 34 : 16;
    g.beginPath(); g.moveTo(-len, y); g.lineTo(len, y); g.stroke();
    if (p % 10 === 0) { g.fillText(String(p), len + 4, y + 3); g.fillText(String(p), -len - 18, y + 3); }
  }
  g.restore();
  // roll scale
  g.save(); g.translate(cx, cy);
  g.strokeStyle = '#fff'; g.lineWidth = 1.5;
  var R = Math.min(W, H) * 0.42;
  g.beginPath(); g.arc(0, 0, R, -Math.PI / 2 - 1.05, -Math.PI / 2 + 1.05); g.stroke();
  [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60].forEach(function (a) {
    var r = a * Math.PI / 180 - Math.PI / 2, l = a % 30 === 0 ? 10 : 6;
    g.beginPath(); g.moveTo(Math.cos(r) * R, Math.sin(r) * R); g.lineTo(Math.cos(r) * (R - l), Math.sin(r) * (R - l)); g.stroke();
  });
  g.rotate(-roll);
  g.fillStyle = '#ffd33d';
  g.beginPath(); g.moveTo(0, -R + 2); g.lineTo(-7, -R + 14); g.lineTo(7, -R + 14); g.closePath(); g.fill();
  g.restore();
  // aircraft symbol
  g.strokeStyle = '#ffd33d'; g.lineWidth = 4; g.lineCap = 'round';
  g.beginPath(); g.moveTo(cx - 60, cy); g.lineTo(cx - 22, cy); g.lineTo(cx - 12, cy + 9);
  g.moveTo(cx + 60, cy); g.lineTo(cx + 22, cy); g.lineTo(cx + 12, cy + 9); g.stroke();
  g.fillStyle = '#ffd33d'; g.beginPath(); g.arc(cx, cy, 3, 0, 7); g.fill();
  // tapes
  var tape = function (x, w, value, step, label, right) {
    g.fillStyle = 'rgba(0,0,0,.45)'; g.fillRect(x, 24, w, H - 48);
    g.save(); g.beginPath(); g.rect(x, 24, w, H - 48); g.clip();
    g.strokeStyle = '#fff'; g.fillStyle = '#fff'; g.lineWidth = 1; g.font = '10px sans-serif';
    g.textAlign = right ? 'left' : 'right';
    var px = 6;
    if (value !== undefined && value !== null && isFinite(value)) {
      var base = Math.floor(value / step) * step;
      for (var k = -8; k <= 8; k++) {
        var vv = base + k * step, y = cy - (vv - value) * px * (10 / step);
        g.beginPath();
        if (right) { g.moveTo(x, y); g.lineTo(x + 6, y); } else { g.moveTo(x + w - 6, y); g.lineTo(x + w, y); }
        g.stroke();
        g.fillText(String(Math.round(vv)), right ? x + 9 : x + w - 9, y + 3);
      }
    }
    g.restore();
    g.fillStyle = '#000'; g.strokeStyle = '#ffd33d'; g.lineWidth = 1.5;
    g.fillRect(x, cy - 12, w, 24); g.strokeRect(x, cy - 12, w, 24);
    g.fillStyle = '#fff'; g.font = 'bold 14px sans-serif'; g.textAlign = 'center';
    g.fillText(value === undefined || value === null || !isFinite(value) ? '--' : value.toFixed(1), x + w / 2, cy + 5);
    if (!small) { g.font = '10px sans-serif'; g.fillStyle = '#cfd8e3'; g.fillText(label, x + w / 2, H - 10); }
  };
  var small = W < 300, tw = small ? 46 : 54;
  tape(4, tw, have ? s.groundspeed : null, 2, 'GS m/s', false);
  tape(W - tw - 4, tw, have ? s.rel_alt : null, 5, 'ALT m', true);
  // heading tape
  g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(60, 2, W - 120, 20);
  var hdg = have ? (s.yaw !== undefined ? s.yaw : s.heading) : null;
  g.save(); g.beginPath(); g.rect(60, 2, W - 120, 20); g.clip();
  g.fillStyle = '#fff'; g.strokeStyle = '#fff'; g.font = '10px sans-serif'; g.textAlign = 'center';
  if (hdg !== null && hdg !== undefined) {
    var NAMES = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
    for (var d = Math.floor(hdg / 5) * 5 - 60; d <= hdg + 60; d += 5) {
      var x = cx + (d - hdg) * 3, dd = ((d % 360) + 360) % 360;
      g.beginPath(); g.moveTo(x, 22); g.lineTo(x, dd % 15 === 0 ? 15 : 18); g.stroke();
      if (dd % 15 === 0) g.fillText(NAMES[dd] || String(dd), x, 12);
    }
  }
  g.restore();
  g.fillStyle = '#ffd33d'; g.font = 'bold 11px sans-serif'; g.textAlign = 'center';
  g.fillText(hdg === null || hdg === undefined ? '---' : ('00' + Math.round(hdg) % 360).slice(-3) + '°', cx, 34);
  // vertical speed + annunciator
  g.textAlign = 'left'; g.font = 'bold 11px sans-serif'; g.fillStyle = '#fff';
  var vs = have ? s.climb : null;
  if (W >= 300) g.fillText('VS ' + (vs === null || vs === undefined ? '--' : (vs > 0 ? '+' : '') + vs.toFixed(1)), W - 120, H - 8);
  g.fillStyle = have ? (s.armed ? '#ff5c5c' : '#3fcf6e') : '#aaa';
  var ann = !GCS.vehicle.connected() ? 'NO DATA' : (s.armed ? 'ARMED' : 'DISARMED') + (small ? '' : '  ' + (s.mode || ''));
  if (small) { g.textAlign = 'center'; g.font = 'bold 10px sans-serif'; g.fillText(have || !GCS.vehicle.connected() ? ann : ann + ' · NO ATTITUDE', cx, H - 5); }
  else g.fillText(ann, 64, H - 8);
};
