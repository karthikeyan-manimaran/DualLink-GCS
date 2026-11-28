/* MAVLink v1/v2 codec for the browser (ES2018, Chrome 66: no BigInt).
 * Definitions come from defs.js (generated with pymavlink's parser).
 *   var p = new MAV.Parser(function (pkt) { var msg = MAV.decode(pkt); ... });
 *   p.push(uint8array);
 *   var bytes = MAV.encode('COMMAND_LONG', {...}, {sysid: 255, compid: 190, seq: n});
 * 64-bit integers decode to Number (exact up to 2^53). */
'use strict';
(function (root) {
  var D = root.MAVDEFS;
  var SIZE = { char: 1, int8_t: 1, uint8_t: 1, int16_t: 2, uint16_t: 2, int32_t: 4, uint32_t: 4,
               float: 4, int64_t: 8, uint64_t: 8, double: 8 };
  var MSG = {}, BYNAME = {};
  Object.keys(D.messages).forEach(function (id) {
    var m = D.messages[id];
    var off = 0, fields = [];
    m[3].forEach(function (f) {
      var n = f[2] || 1;
      fields.push({ name: f[0], type: f[1], len: f[2], ext: !!f[3], off: off, size: SIZE[f[1]] });
      off += SIZE[f[1]] * n;
    });
    var def = { id: +id, name: m[0], crc: m[1], minLen: m[2], maxLen: off, fields: fields };
    MSG[id] = def;
    BYNAME[m[0]] = def;
  });

  function crcAcc(b, crc) {
    var t = (b ^ (crc & 0xff)) & 0xff;
    t = (t ^ (t << 4)) & 0xff;
    return ((crc >> 8) ^ (t << 8) ^ (t << 3) ^ (t >> 4)) & 0xffff;
  }
  function crcBuf(buf, start, end, crc) {
    for (var i = start; i < end; i++) crc = crcAcc(buf[i], crc);
    return crc;
  }

  /* ------------------------------------------------------------ parser */
  function Parser(onPacket) {
    this.onPacket = onPacket;
    this.buf = new Uint8Array(0);
    this.stats = { packets: 0, crcErrors: 0, unknown: 0, bytes: 0, dropped: 0 };
  }
  Parser.prototype.push = function (data) {
    var b = data instanceof Uint8Array ? data : new Uint8Array(data);
    this.stats.bytes += b.length;
    if (this.buf.length) {
      var n = new Uint8Array(this.buf.length + b.length);
      n.set(this.buf, 0); n.set(b, this.buf.length);
      b = n;
    }
    var i = 0, L = b.length;
    while (i < L) {
      var stx = b[i];
      if (stx !== 0xFD && stx !== 0xFE) { i++; this.stats.dropped++; continue; }
      var v2 = stx === 0xFD, hdr = v2 ? 10 : 6;
      if (L - i < hdr) break;
      var plen = b[i + 1];
      var sig = v2 && (b[i + 2] & 0x01) ? 13 : 0;
      var total = hdr + plen + 2 + sig;
      if (L - i < total) break;
      var msgid = v2 ? (b[i + 7] | (b[i + 8] << 8) | (b[i + 9] << 16)) : b[i + 5];
      var def = MSG[msgid];
      if (!def) { this.stats.unknown++; i += total; continue; }   // cannot check CRC without CRC_EXTRA
      var crc = crcBuf(b, i + 1, i + hdr + plen, 0xffff);
      crc = crcAcc(def.crc, crc);
      var got = b[i + hdr + plen] | (b[i + hdr + plen + 1] << 8);
      if (crc !== got) { this.stats.crcErrors++; i++; continue; }   // resync on next byte
      this.stats.packets++;
      var pkt = {
        v2: v2, msgid: msgid, len: plen, seq: b[i + (v2 ? 4 : 2)],
        sysid: b[i + (v2 ? 5 : 3)], compid: b[i + (v2 ? 6 : 4)],
        payload: b.slice(i + hdr, i + hdr + plen), raw: b.slice(i, i + total)
      };
      i += total;
      try { this.onPacket(pkt); } catch (e) { if (root.console) console.error('MAVLink handler', e); }
    }
    this.buf = i < L ? b.slice(i) : new Uint8Array(0);
    if (this.buf.length > 4096) this.buf = new Uint8Array(0);
  };

  /* ------------------------------------------------------------ decode */
  var td = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;
  function readScalar(dv, off, type) {
    switch (type) {
      case 'uint8_t': case 'char': return dv.getUint8(off);
      case 'int8_t': return dv.getInt8(off);
      case 'uint16_t': return dv.getUint16(off, true);
      case 'int16_t': return dv.getInt16(off, true);
      case 'uint32_t': return dv.getUint32(off, true);
      case 'int32_t': return dv.getInt32(off, true);
      case 'float': return dv.getFloat32(off, true);
      case 'double': return dv.getFloat64(off, true);
      case 'uint64_t': return dv.getUint32(off + 4, true) * 4294967296 + dv.getUint32(off, true);
      case 'int64_t': return dv.getInt32(off + 4, true) * 4294967296 + dv.getUint32(off, true);
    }
    return 0;
  }
  function decode(pkt) {
    var def = MSG[pkt.msgid];
    if (!def) return null;
    var p = pkt.payload;
    var full = p;
    if (p.length < def.maxLen) {            // v2 zero-truncation
      full = new Uint8Array(def.maxLen);
      full.set(p, 0);
    }
    var dv = new DataView(full.buffer, full.byteOffset, full.byteLength);
    var o = { _name: def.name, _id: def.id, _sysid: pkt.sysid, _compid: pkt.compid, _seq: pkt.seq };
    for (var k = 0; k < def.fields.length; k++) {
      var f = def.fields[k];
      if (f.type === 'char' && f.len) {
        var end = f.off;
        while (end < f.off + f.len && full[end] !== 0) end++;
        var bytes = full.subarray(f.off, end);
        o[f.name] = td ? td.decode(bytes) : String.fromCharCode.apply(null, bytes);
      } else if (f.len) {
        var arr = new Array(f.len);
        for (var j = 0; j < f.len; j++) arr[j] = readScalar(dv, f.off + j * f.size, f.type);
        o[f.name] = arr;
      } else {
        o[f.name] = readScalar(dv, f.off, f.type);
      }
    }
    return o;
  }

  /* ------------------------------------------------------------ encode */
  function writeScalar(dv, off, type, v) {
    v = v === undefined || v === null ? 0 : v;
    if (typeof v === 'boolean') v = v ? 1 : 0;
    switch (type) {
      case 'uint8_t': case 'char': dv.setUint8(off, v & 0xff); break;
      case 'int8_t': dv.setInt8(off, v); break;
      case 'uint16_t': dv.setUint16(off, v & 0xffff, true); break;
      case 'int16_t': dv.setInt16(off, v, true); break;
      case 'uint32_t': dv.setUint32(off, v >>> 0, true); break;
      case 'int32_t': dv.setInt32(off, v | 0, true); break;
      case 'float': dv.setFloat32(off, v, true); break;
      case 'double': dv.setFloat64(off, v, true); break;
      case 'uint64_t': case 'int64_t':
        var lo = v % 4294967296, hi = Math.floor(v / 4294967296);
        if (lo < 0) { lo += 4294967296; }
        dv.setUint32(off, lo >>> 0, true); dv.setUint32(off + 4, hi >>> 0, true); break;
    }
  }
  var te = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  function encode(name, fields, hdr) {
    var def = BYNAME[name];
    if (!def) throw new Error('unknown MAVLink message ' + name);
    var pl = new Uint8Array(def.maxLen);
    var dv = new DataView(pl.buffer);
    def.fields.forEach(function (f) {
      var v = fields[f.name];
      if (f.type === 'char' && f.len) {
        var s = v === undefined || v === null ? '' : String(v);
        var b = te ? te.encode(s) : s.split('').map(function (c) { return c.charCodeAt(0) & 0xff; });
        for (var j = 0; j < Math.min(b.length, f.len); j++) pl[f.off + j] = b[j];
      } else if (f.len) {
        for (var k = 0; k < f.len; k++) writeScalar(dv, f.off + k * f.size, f.type, v ? v[k] : 0);
      } else {
        writeScalar(dv, f.off, f.type, v);
      }
    });
    var n = pl.length;
    while (n > 1 && pl[n - 1] === 0) n--;           // MAVLink 2 trailing-zero truncation
    var pkt = new Uint8Array(10 + n + 2);
    pkt[0] = 0xFD; pkt[1] = n; pkt[2] = 0; pkt[3] = 0;
    pkt[4] = (hdr && hdr.seq || 0) & 0xff;
    pkt[5] = hdr && hdr.sysid !== undefined ? hdr.sysid : 255;
    pkt[6] = hdr && hdr.compid !== undefined ? hdr.compid : 190;
    pkt[7] = def.id & 0xff; pkt[8] = (def.id >> 8) & 0xff; pkt[9] = (def.id >> 16) & 0xff;
    pkt.set(pl.subarray(0, n), 10);
    var crc = crcBuf(pkt, 1, 10 + n, 0xffff);
    crc = crcAcc(def.crc, crc);
    pkt[10 + n] = crc & 0xff; pkt[11 + n] = crc >> 8;
    return pkt;
  }

  function enumName(en, v) {
    var e = D.enums[en];
    if (!e) return String(v);
    return e.values[String(v)] || String(v);
  }
  function enumValue(en, name) {
    var e = D.enums[en];
    if (!e) return undefined;
    var ks = Object.keys(e.values);
    for (var i = 0; i < ks.length; i++) if (e.values[ks[i]] === name) return +ks[i];
    return undefined;
  }
  function bits(en, v) {
    var e = D.enums[en], out = [];
    if (!e) return out;
    Object.keys(e.values).forEach(function (k) { if (+k && (v & +k) === +k) out.push(e.values[k]); });
    return out;
  }

  var C = {};   // constants: C.MAV_CMD_NAV_WAYPOINT etc.
  Object.keys(D.enums).forEach(function (en) {
    var vals = D.enums[en].values;
    Object.keys(vals).forEach(function (k) { if (!(vals[k] in C)) C[vals[k]] = +k; });
  });

  root.MAV = { Parser: Parser, decode: decode, encode: encode, MSG: MSG, BYNAME: BYNAME,
               enumName: enumName, enumValue: enumValue, bits: bits, C: C, commands: D.commands,
               crc: function (b) { return crcBuf(b, 0, b.length, 0xffff); } };
})(typeof window !== 'undefined' ? window : global);
