/* UI components: toast, modal, confirm/prompt/typed confirm, slide-to-confirm,
 * tabs, rolling chart, bar meter. */
'use strict';
(function () {
  var h = GCS.h;

  /* ---------------------------------------------------------- toast */
  GCS.toastLog = [];          // recent notifications (operator can review missed results)
  GCS.toast = function (title, detail, kind, ms) {
    GCS.toastLog.push({ t: Date.now(), title: title, detail: detail || '', kind: kind || 'info' });
    if (GCS.toastLog.length > 200) GCS.toastLog.shift();
    var box = GCS.$('#toasts');
    var t = h('div', { class: 'toast ' + (kind || '') }, h('b', null, title), detail ? h('span', null, detail) : null);
    box.appendChild(t);
    var max = document.body.classList.contains('compact') ? 2 : 4;     // small screens: keep the page visible
    while (box.children.length > max) box.removeChild(box.firstChild);
    setTimeout(function () { t.classList.add('out'); setTimeout(function () { t.remove(); }, 300); }, ms || (kind === 'bad' ? 8000 : 4000));
  };
  GCS.result = function (label, r) {
    if (!r) return;
    var ok = !!r.ok;
    GCS.toast(label + (ok ? '' : ': ' + (r.resultName || r.error || 'failed')), ok ? 'accepted by vehicle' : (r.detail || r.error || ''), ok ? 'ok' : 'bad');
    return r;
  };

  /* ---------------------------------------------------------- modal */
  GCS.modal = function (opts) {
    return new Promise(function (resolve) {
      var root = GCS.$('#modal-root');
      var body = h('div', { class: 'modal-body' });
      if (typeof opts.body === 'string') body.innerHTML = opts.body; else if (opts.body) body.appendChild(opts.body);
      var close = function (v) { wrap.remove(); document.removeEventListener('keydown', key); resolve(v); };
      var actions = h('div', { class: 'modal-actions' }, (opts.buttons || [{ label: 'Close', value: null }]).map(function (b) {
        return h('button', { class: 'btn ' + (b.cls || ''), onclick: function () {
          var v = typeof b.value === 'function' ? b.value(body) : b.value;
          if (v !== undefined) close(v);
        } }, b.label);
      }));
      var wrap = h('div', { class: 'modal-wrap', onclick: function (e) { if (e.target === wrap && opts.dismiss !== false) close(null); } },
        h('div', { class: 'modal ' + (opts.cls || '') }, opts.title ? h('div', { class: 'modal-title' }, opts.title) : null, body, actions));
      var key = function (e) { if (e.key === 'Escape' && opts.dismiss !== false) close(null); };
      document.addEventListener('keydown', key);
      root.appendChild(wrap);
      var first = body.querySelector('input, select, textarea');
      if (first) setTimeout(function () { first.focus(); }, 50);
    });
  };
  GCS.confirm = function (title, text, ok, cls) {
    return GCS.modal({ title: title, body: '<p>' + text + '</p>',
      buttons: [{ label: 'Cancel', value: false }, { label: ok || 'OK', value: true, cls: cls || 'primary' }] });
  };
  GCS.prompt = function (title, label, value, type) {
    var inp = h('input', { class: 'input wide', type: type || 'text', value: value === undefined ? '' : value });
    return GCS.modal({ title: title, body: h('label', { class: 'field-v' }, h('span', null, label), inp),
      buttons: [{ label: 'Cancel', value: null }, { label: 'OK', cls: 'primary', value: function () { return inp.value; } }] });
  };
  GCS.typedConfirm = function (title, text, phrase) {
    var inp = h('input', { class: 'input wide', autocomplete: 'off' });
    return GCS.modal({ title: title, cls: 'danger', body: h('div', null, h('p', { html: text }),
        h('p', null, 'Type ', h('b', { class: 'mono' }, phrase), ' to confirm'), inp),
      buttons: [{ label: 'Cancel', value: false }, { label: 'Execute', cls: 'danger', value: function () {
        if (inp.value.trim() !== phrase) { inp.classList.add('invalid'); return undefined; }
        return true;
      } }] });
  };

  /* ---------------------------------------------------------- slide to confirm */
  /* QGC-style guided action confirmation: the operator drags a knob across. */
  GCS.slideConfirm = function (opts) {
    return new Promise(function (resolve) {
      var knob = h('div', { class: 'slide-knob' }, GCS.icon(opts.icon || 'check'));
      var track = h('div', { class: 'slide-track ' + (opts.cls || '') }, h('span', { class: 'slide-label' }, opts.label || 'Slide to confirm'), knob);
      var extra = opts.extra || null;
      var bar = h('div', { class: 'slide-panel' },
        h('div', { class: 'slide-title' }, opts.title),
        opts.text ? h('div', { class: 'slide-text' }, opts.text) : null,
        extra, track,
        h('button', { class: 'btn ghost slide-cancel', onclick: function () { done(false); } }, 'Cancel'));
      var root = GCS.$('#modal-root');
      var done = function (v) { bar.remove(); resolve(v); };
      root.appendChild(bar);
      var dragging = false, startX = 0, max = 0, x = 0;
      var down = function (e) {
        dragging = true;
        startX = (e.touches ? e.touches[0].clientX : e.clientX) - x;
        max = track.clientWidth - knob.offsetWidth - 6;
        e.preventDefault();
      };
      var move = function (e) {
        if (!dragging) return;
        x = Math.max(0, Math.min(max, (e.touches ? e.touches[0].clientX : e.clientX) - startX));
        knob.style.transform = 'translateX(' + x + 'px)';
      };
      var up = function () {
        if (!dragging) return;
        dragging = false;
        if (x >= max * 0.92) { done(true); }
        else { x = 0; knob.style.transform = ''; }
      };
      knob.addEventListener('mousedown', down); knob.addEventListener('touchstart', down);
      document.addEventListener('mousemove', move); document.addEventListener('touchmove', move, { passive: false });
      document.addEventListener('mouseup', up); document.addEventListener('touchend', up);
    });
  };

  /* ---------------------------------------------------------- tabs */
  GCS.tabs = function (items, onSelect, initial) {
    var bar = h('div', { class: 'tabs' });
    var sel = function (id) {
      GCS.$$('button', bar).forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-id') === id); });
      onSelect(id);
    };
    items.forEach(function (it) {
      bar.appendChild(h('button', { 'data-id': it.id, onclick: function () { sel(it.id); } }, it.icon ? GCS.icon(it.icon) : null, it.label));
    });
    setTimeout(function () { sel(initial || items[0].id); }, 0);
    bar.select = sel;
    return bar;
  };

  /* ---------------------------------------------------------- rolling chart */
  var COLORS = ['#4fc3f7', '#ffb74d', '#81c784', '#e57373', '#ba68c8', '#fff176', '#4db6ac', '#f06292'];
  GCS.Chart = function (canvas, opts) {
    this.c = canvas; this.opts = opts || {};
    this.window = (this.opts.seconds || 20) * 1000;
    this.series = [];
    var self = this;
    this._raf = null;
    this._loop = function () { self.draw(); self._raf = requestAnimationFrame(self._loop); };
    this._raf = requestAnimationFrame(this._loop);
  };
  GCS.Chart.prototype.addSeries = function (name, color) {
    var s = { name: name, color: color || COLORS[this.series.length % COLORS.length], pts: [] };
    this.series.push(s);
    return s;
  };
  GCS.Chart.prototype.push = function (name, v) {
    var s = this.series.filter(function (x) { return x.name === name; })[0] || this.addSeries(name);
    if (typeof v !== 'number' || !isFinite(v)) return;
    var t = performance.now();
    s.pts.push([t, v]);
    while (s.pts.length && s.pts[0][0] < t - this.window - 1000) s.pts.shift();
  };
  GCS.Chart.prototype.destroy = function () { cancelAnimationFrame(this._raf); };
  GCS.Chart.prototype.draw = function () {
    var c = this.c;
    if (!c.isConnected) return this.destroy();
    var dpr = window.devicePixelRatio || 1, w = c.clientWidth, hh = c.clientHeight;
    if (!w || !hh) return;
    if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(hh * dpr); }
    var g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, hh);
    var now = performance.now(), t0 = now - this.window;
    var lo = Infinity, hi = -Infinity;
    this.series.forEach(function (s) { s.pts.forEach(function (p) { if (p[0] >= t0) { lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); } }); });
    if (this.opts.min !== undefined) lo = Math.min(lo, this.opts.min);
    if (this.opts.max !== undefined) hi = Math.max(hi, this.opts.max);
    if (!isFinite(lo)) { lo = -1; hi = 1; }
    if (hi - lo < 1e-9) { hi += 0.5; lo -= 0.5; }
    var pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
    var L = 44, B = 4;
    var css = getComputedStyle(document.body);
    g.strokeStyle = css.getPropertyValue('--grid') || '#223'; g.fillStyle = css.getPropertyValue('--dim') || '#889';
    g.lineWidth = 1; g.font = '10px sans-serif';
    for (var i = 0; i <= 4; i++) {
      var y = B + (hh - 2 * B) * i / 4, val = hi - (hi - lo) * i / 4;
      g.beginPath(); g.moveTo(L, y); g.lineTo(w, y); g.stroke();
      g.fillText(Math.abs(val) >= 1000 ? val.toFixed(0) : val.toPrecision(3), 2, y + 3);
    }
    var self = this;
    this.series.forEach(function (s) {
      g.strokeStyle = s.color; g.lineWidth = 1.6; g.beginPath();
      var first = true;
      s.pts.forEach(function (p) {
        if (p[0] < t0) return;
        var x = L + (w - L) * (p[0] - t0) / self.window, y = B + (hh - 2 * B) * (hi - p[1]) / (hi - lo);
        if (first) { g.moveTo(x, y); first = false; } else g.lineTo(x, y);
      });
      g.stroke();
    });
    var lx = L + 6;
    this.series.forEach(function (s) {
      var last = s.pts.length ? s.pts[s.pts.length - 1][1] : null;
      var txt = s.name + (last !== null ? ' ' + (Math.abs(last) >= 100 ? last.toFixed(1) : last.toPrecision(4)) : '');
      g.fillStyle = s.color; g.fillText(txt, lx, 12); lx += g.measureText(txt).width + 14;
    });
  };

  /* ---------------------------------------------------------- bar meter */
  GCS.meter = function (label, min, max, center) {
    var fill = h('div', { class: 'meter-fill' });
    var val = h('span', { class: 'meter-val' }, '--');
    var el = h('div', { class: 'meter' }, h('span', { class: 'meter-label' }, label), h('div', { class: 'meter-track' }, fill), val);
    var last;
    el.set = function (v, text) {
      if (v === last) return;                       // unchanged: no layout work
      last = v;
      if (v === undefined || v === null) { val.textContent = '--'; fill.style.width = '0'; return; }
      var f = Math.max(0, Math.min(1, (v - min) / (max - min)));
      if (center !== undefined) {
        var c = (center - min) / (max - min);
        fill.style.left = (Math.min(f, c) * 100) + '%'; fill.style.width = (Math.abs(f - c) * 100) + '%';
      } else { fill.style.left = '0'; fill.style.width = (f * 100) + '%'; }
      val.textContent = text !== undefined ? text : String(v);
    };
    return el;
  };

  /* labelled field */
  GCS.field = function (label, input, help) {
    return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), input, help ? h('small', { class: 'dim' }, help) : null);
  };
})();
