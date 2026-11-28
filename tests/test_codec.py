"""Browser MAVLink codec (web/js/mavlink/codec.js) vs pymavlink, both directions.

Every message whose definition is identical in our generated defs and in
pymavlink's dialect is packed by pymavlink with random values and decoded by
the JS parser (fed in irregular chunks, with garbage and a corrupted packet in
between), and encoded by JS and parsed back by pymavlink.
"""
import json
import math
import os
import random
import re
import subprocess

import pytest

os.environ.setdefault("MAVLINK20", "1")
from pymavlink.dialects.v20 import ardupilotmega as apm  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFS = os.path.join(ROOT, "web", "js", "mavlink", "defs.js")


def load_defs():
    txt = open(DEFS).read()
    return json.loads(txt[txt.index("{"):txt.rindex(";")])


def rand_value(t, rng):
    return {"uint8_t": lambda: rng.randint(0, 255), "int8_t": lambda: rng.randint(-128, 127),
            "uint16_t": lambda: rng.randint(0, 65535), "int16_t": lambda: rng.randint(-32768, 32767),
            "uint32_t": lambda: rng.randint(0, 2**32 - 1), "int32_t": lambda: rng.randint(-2**31, 2**31 - 1),
            "uint64_t": lambda: rng.randint(0, 2**53), "int64_t": lambda: rng.randint(-2**52, 2**52),
            "float": lambda: float(rng.choice([0.0, 1.5, -3.25, 1234.5, 1e-3])),
            "double": lambda: rng.uniform(-1e6, 1e6)}[t]()


def comparable():
    defs = load_defs()
    out = []
    for mid, (name, crc, minlen, fields) in defs["messages"].items():
        cls = apm.mavlink_map.get(int(mid))
        if cls is None or cls.crc_extra != crc:
            continue
        if [f[0] for f in fields] != list(cls.ordered_fieldnames):
            continue
        out.append((name, cls, fields))
    return out


def run_js(job):
    r = subprocess.run(["node", os.path.join(ROOT, "tests", "js_codec_harness.js")], input=json.dumps(job),
                       capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def close(a, b, t):
    if t in ("float",):
        return math.isclose(a, b, rel_tol=1e-6, abs_tol=1e-6)
    if t == "double":
        return math.isclose(a, b, rel_tol=1e-12)
    return a == b


@pytest.fixture(scope="module")
def cases():
    rng = random.Random(42)
    msgs = comparable()
    assert len(msgs) > 250, f"only {len(msgs)} comparable messages"
    mav = apm.MAVLink(None, srcSystem=1, srcComponent=1)
    stream = bytearray(b"\x00\xff garbage \xfd\x01")
    expected, enc_jobs = [], []
    for k, (name, cls, fields) in enumerate(msgs):
        vals = {}
        for fname, t, n, ext in fields:
            if t == "char":
                vals[fname] = "".join(rng.choice("ABCxyz019_") for _ in range(rng.randint(0, n or 1)))
            elif n:
                vals[fname] = [rand_value(t, rng) for _ in range(n)]
            else:
                vals[fname] = rand_value(t, rng)
        args = [vals[f] if not (isinstance(vals[f], str)) else vals[f].encode() for f in cls.fieldnames]
        m = cls(*args)
        buf = m.pack(mav)
        stream += buf
        if k == 5:   # a corrupted copy must be rejected, not misparsed
            bad = bytearray(buf)
            bad[-3] ^= 0x55
            stream += bad
        expected.append((name, fields, vals))
        enc_jobs.append({"name": name, "fields": vals, "seq": k % 256})
    js = run_js({"stream_hex": bytes(stream).hex(), "encode": enc_jobs})
    return expected, js


def test_js_decodes_every_pymavlink_message(cases):
    expected, js = cases
    dec = js["decoded"]
    assert len(dec) == len(expected), (len(dec), len(expected), js["stats"])
    assert js["stats"]["crcErrors"] >= 1
    for (name, fields, vals), d in zip(expected, dec):
        assert d["_name"] == name
        for fname, t, n, ext in fields:
            v = d[fname]
            if t == "char":
                assert v == vals[fname], (name, fname)
            elif n:
                assert all(close(a, b, t) for a, b in zip(v, vals[fname])), (name, fname, v, vals[fname])
            else:
                assert close(v, vals[fname], t), (name, fname, v, vals[fname])


def test_pymavlink_parses_every_js_encoded_message(cases):
    expected, js = cases
    p = apm.MAVLink(None)
    p.robust_parsing = True
    for (name, fields, vals), hexs in zip(expected, js["encoded"]):
        msgs = p.parse_buffer(bytes.fromhex(hexs))
        assert msgs and len(msgs) == 1, name
        m = msgs[0]
        assert m.get_type() == name and m.get_srcSystem() == 7 and m.get_srcComponent() == 9
        for fname, t, n, ext in fields:
            v = getattr(m, fname)
            if t == "char":
                v = v.decode() if isinstance(v, bytes) else v
                assert v == vals[fname], (name, fname)
            elif n:
                assert all(close(a, b, t) for a, b in zip(v, vals[fname])), (name, fname)
            else:
                assert close(v, vals[fname], t), (name, fname, v, vals[fname])
