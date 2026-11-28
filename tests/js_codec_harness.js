// Node harness: loads the browser codec and runs decode/encode jobs from stdin JSON.
// Used by tests/test_codec.py to cross-check against pymavlink.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const web = path.join(__dirname, '..', 'web', 'js', 'mavlink');
const ctx = { window: {}, console, TextDecoder, TextEncoder, Uint8Array, DataView, Math };
ctx.window.MAVDEFS = undefined;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(web, 'defs.js'), 'utf8'), ctx);
vm.runInContext(fs.readFileSync(path.join(web, 'codec.js'), 'utf8'), ctx);
const MAV = ctx.window.MAV;

const job = JSON.parse(fs.readFileSync(0, 'utf8'));
const out = { decoded: [], encoded: [], stats: null };
const stream = Buffer.from(job.stream_hex, 'hex');
const p = new MAV.Parser(function (pkt) { out.decoded.push(MAV.decode(pkt)); });
// feed in irregular chunks to exercise buffering
let i = 0, k = 1;
while (i < stream.length) { const n = (k++ * 7) % 61 + 1; p.push(stream.subarray(i, i + n)); i += n; }
out.stats = p.stats;
for (const e of job.encode) {
  const b = MAV.encode(e.name, e.fields, { sysid: 7, compid: 9, seq: e.seq });
  out.encoded.push(Buffer.from(b).toString('hex'));
}
process.stdout.write(JSON.stringify(out));
