"""Link bridge: framing, serial (pty), auto-probe, UDP forward (router), key auth, HTTP."""
import asyncio
import gzip
import json
import os
import random
import socket
import sys
import threading
import time
import urllib.error
import urllib.request

import pytest

os.environ.setdefault("MAVLINK20", "1")
from pymavlink.dialects.v20 import ardupilotmega as apm  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "bridge"))
import duallink_bridge as B  # noqa: E402
from tests.harness import Bridge  # noqa: E402


def mav_bytes(n=30, sysid=1, signed=False):
    m = apm.MAVLink(None, srcSystem=sysid, srcComponent=1)
    out = b""
    for i in range(n):
        out += m.heartbeat_encode(2, 12, 81, 0, 3).pack(m)
        out += m.attitude_encode(i, 0.1, 0.2, 0.3, 0, 0, 0).pack(m)
        out += m.statustext_encode(6, b"hello %d" % i).pack(m)
    return out


def test_frame_splitter_keeps_every_byte_and_finds_heartbeats():
    data = b"\x00junk" + mav_bytes(20) + b"\xfe"            # garbage, frames, partial trailing byte
    rng = random.Random(3)
    sp = B.FrameSplitter()
    out, i, hb = b"", 0, 0
    while i < len(data):
        n = rng.randint(1, 37)
        for info, frame in sp.feed(data[i:i + n]):
            out += frame
            if info and info[2] == 0:
                hb += 1
        i += n
    assert data.startswith(out) and len(data) - len(out) <= 1      # only the dangling byte is pending
    assert hb == 20


def test_heartbeat_crc_counter_rejects_corruption():
    good = mav_bytes(3)
    assert B.count_valid_heartbeats(good) == 3
    bad = bytearray(good)
    for k in range(len(bad)):
        if bad[k] == 0xFD:
            bad[k + 12] ^= 0xFF                                     # corrupt first heartbeat payload
            break
    assert B.count_valid_heartbeats(bytes(bad)) == 2
    assert B.count_valid_heartbeats(bytes(random.Random(1).getrandbits(8) for _ in range(5000))) == 0


@pytest.fixture
def pty_pair():
    master, slave = os.openpty()
    path = os.ttyname(slave)
    yield master, path
    os.close(master)
    os.close(slave)


def test_probe_finds_mavlink_on_serial(pty_pair):
    master, path = pty_pair
    stop = threading.Event()

    def feeder():
        while not stop.is_set():
            os.write(master, mav_bytes(1))
            time.sleep(0.1)
    th = threading.Thread(target=feeder, daemon=True)
    th.start()
    try:
        found = B.probe_serial(devices=[path], bauds=[57600], seconds=2, log=lambda m: None)
    finally:
        stop.set()
    assert found and found[0][0] == path and found[0][2] >= 2


def test_probe_ignores_non_mavlink_serial(pty_pair):
    master, path = pty_pair
    os.write(master, bytes(range(256)) * 8)
    assert B.probe_serial(devices=[path], bauds=[57600], seconds=1, log=lambda m: None) == []


def ws_roundtrip(url, send=b"", seconds=2.0):
    from websockets.asyncio.client import connect

    async def run():
        got = b""
        async with connect(url) as ws:
            if send:
                await ws.send(send)
            t0 = time.time()
            while time.time() - t0 < seconds:
                try:
                    got += await asyncio.wait_for(ws.recv(), 0.3)
                except asyncio.TimeoutError:
                    pass
        return got
    return asyncio.run(run())


def test_serial_link_both_directions(pty_pair):
    master, path = pty_pair
    br = Bridge("ser", f"serial:{path}:57600")
    try:
        time.sleep(1.0)
        stop = threading.Event()

        def feeder():                       # a vehicle sending ~10 frames/s for 3 s
            for _ in range(30):
                if stop.is_set():
                    break
                os.write(master, mav_bytes(1))
                time.sleep(0.1)
        threading.Thread(target=feeder, daemon=True).start()
        gcs = apm.MAVLink(None, srcSystem=255, srcComponent=190)
        cmd = gcs.command_long_encode(1, 1, 400, 0, 1, 0, 0, 0, 0, 0, 0).pack(gcs)
        got = ws_roundtrip(f"ws://{br.host}/link/ser", send=cmd, seconds=2.0)
        stop.set()
        p = apm.MAVLink(None)
        msgs = p.parse_buffer(got) or []
        assert sum(1 for m in msgs if m.get_type() == "HEARTBEAT") >= 5          # vehicle -> GCS
        os.set_blocking(master, False)
        back = b""
        for _ in range(20):
            try:
                back += os.read(master, 4096)
            except BlockingIOError:
                time.sleep(0.05)
        assert cmd in back                                                     # GCS -> vehicle
        info = json.load(urllib.request.urlopen(f"http://{br.host}/api/bridge"))
        assert info["links"][0]["vehicle"] == {"sysid": 1, "compid": 1}
    finally:
        br.stop()


def test_udp_link_forward_router_and_key():
    vport = Bridge_free_port()
    fport = Bridge_free_port()
    vehicle = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)          # pretend autopilot sending to the bridge
    companion = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)        # other onboard software
    companion.bind(("127.0.0.1", fport))
    companion.settimeout(2)
    br = Bridge("wifi", f"udpin:127.0.0.1:{vport}", extra=("--forward", f"wifi=udpout:127.0.0.1:{fport}", "--key", "s3cret"))
    try:
        time.sleep(0.8)
        vehicle.sendto(mav_bytes(2), ("127.0.0.1", vport))
        data, _ = companion.recvfrom(65535)                             # forwarded frame by frame
        assert apm.MAVLink(None).parse_buffer(data)
        companion.sendto(b"\xfd" + bytes(20), ("127.0.0.1", fport))   # not used; just ensure no crash
        with pytest.raises(Exception):
            ws_roundtrip(f"ws://{br.host}/link/wifi", seconds=0.3)       # no key -> rejected
        vehicle.sendto(mav_bytes(1), ("127.0.0.1", vport))
        got = ws_roundtrip(f"ws://{br.host}/link/wifi?key=s3cret", seconds=0.5)
        assert isinstance(got, bytes)
        info = json.load(urllib.request.urlopen(f"http://{br.host}/api/bridge"))
        assert info["key_required"] is True and info["links"][0]["forwards"]
    finally:
        br.stop(); vehicle.close(); companion.close()


def Bridge_free_port():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def test_http_static_gzip_traversal_and_tiles(tmp_path):
    t = tmp_path / "tiles" / "site" / "3" / "4"
    t.mkdir(parents=True)
    (t / "5.png").write_bytes(b"\x89PNG fake")
    (tmp_path / "tiles" / "site" / "metadata.json").write_text(json.dumps({"bounds": [0, 0, 1, 1], "maxzoom": 18}))
    br = Bridge("x", "udpin:127.0.0.1:0", extra=("--tiles", str(tmp_path / "tiles")))
    try:
        r = urllib.request.urlopen(urllib.request.Request(f"http://{br.host}/js/mavlink/codec.js", headers={"Accept-Encoding": "gzip"}))
        assert r.headers["Content-Encoding"] == "gzip" and b"MAV" in gzip.decompress(r.read())
        assert b"<!doctype html>" in urllib.request.urlopen(f"http://{br.host}/").read()
        with pytest.raises(urllib.error.HTTPError):
            urllib.request.urlopen(f"http://{br.host}/../bridge/duallink_bridge.py")
        assert urllib.request.urlopen(f"http://{br.host}/tiles/site/3/4/5.png").read() == b"\x89PNG fake"
        assert urllib.request.urlopen(f"http://{br.host}/tiles/site/3/4/6.png").status == 204
        info = json.load(urllib.request.urlopen(f"http://{br.host}/api/bridge"))
        assert info["tilesets"][0]["name"] == "site"
    finally:
        br.stop()


def test_tile_cache_fetches_once_then_serves_offline(tmp_path):
    import http.server
    hits = []

    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            hits.append(self.path)
            if self.path.endswith("/404"):
                self.send_response(404); self.end_headers(); return
            body = b"\x89PNG tile " + self.path.encode()
            self.send_response(200); self.send_header("Content-Length", str(len(body))); self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass
    up = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=up.serve_forever, daemon=True).start()
    src = f"satellite=http://127.0.0.1:{up.server_address[1]}/{{z}}/{{x}}/{{y}}"
    cache = tmp_path / "cache"
    br = Bridge("x", "udpin:127.0.0.1:0", extra=("--tile-cache", str(cache), "--tile-source", src))
    try:
        url = f"http://{br.host}/tiles/@satellite/5/10/12"
        assert urllib.request.urlopen(url).read() == b"\x89PNG tile /5/10/12"
        assert urllib.request.urlopen(url).read() == b"\x89PNG tile /5/10/12"
        assert hits == ["/5/10/12"]                                       # fetched once, then from disk
        assert (cache / "satellite" / "5" / "10" / "12.jpg").is_file()
        with pytest.raises(urllib.error.HTTPError):
            urllib.request.urlopen(f"http://{br.host}/tiles/@nope/1/0/0")              # unknown source
        with pytest.raises(urllib.error.HTTPError):
            urllib.request.urlopen(f"http://{br.host}/tiles/@satellite/3/99/0")   # x out of range
        # pre-download an area (2 zoom levels)
        r = json.load(urllib.request.urlopen(f"http://{br.host}/api/tiles/prefetch?src=satellite&bbox=77.0,12.9,77.01,12.91&zmin=10&zmax=11"))
        assert r["job"]["total"] >= 2
        for _ in range(50):
            job = json.load(urllib.request.urlopen(f"http://{br.host}/api/bridge"))["tilecache"]["job"]
            if not job["running"]:
                break
            time.sleep(0.1)
        assert job["done"] == job["total"] and job["failed"] == 0
        with pytest.raises(urllib.error.HTTPError):                      # OSM: no bulk download
            urllib.request.urlopen(f"http://{br.host}/api/tiles/prefetch?src=streets&bbox=0,0,1,1")
    finally:
        br.stop()
    up.shutdown()
    # offline: a new bridge that may not fetch still serves the cached tile, and 204 for the rest
    br = Bridge("x", "udpin:127.0.0.1:0", extra=("--tile-cache", str(cache), "--no-tile-fetch"))
    try:
        assert urllib.request.urlopen(f"http://{br.host}/tiles/@satellite/5/10/12").read() == b"\x89PNG tile /5/10/12"
        assert urllib.request.urlopen(f"http://{br.host}/tiles/@satellite/5/10/13").status == 204
    finally:
        br.stop()


def test_serial_latency_is_event_driven(pty_pair):
    """A frame written to the serial port reaches the WebSocket client within a
    few ms (no read timeout to wait out)."""
    master, path = pty_pair
    br = Bridge("ser", f"serial:{path}:57600")
    from websockets.asyncio.client import connect

    async def run():
        async with connect(f"ws://{br.host}/link/ser") as ws:
            await asyncio.sleep(0.5)
            lat = []
            for i in range(20):
                t0 = time.perf_counter()
                os.write(master, mav_bytes(1))
                got = b""
                while len(got) < len(mav_bytes(1)):
                    got += await asyncio.wait_for(ws.recv(), 2)
                lat.append(time.perf_counter() - t0)
                await asyncio.sleep(0.02)
            return sorted(lat)
    try:
        time.sleep(1.0)
        lat = asyncio.run(run())
        assert lat[len(lat) // 2] < 0.015, lat                         # median well under the old 50 ms timeout
    finally:
        br.stop()


def test_bridges_discover_each_other():
    """Two bridges on one machine find each other by UDP broadcast and list the
    other one (not themselves) under peers, with a distinct id."""
    dport = Bridge_free_port()
    a = Bridge("a", "udpin:127.0.0.1:0", extra=("--discovery-port", str(dport), "--name", "bridge-a"))
    b = Bridge("b", "udpin:127.0.0.1:0", extra=("--discovery-port", str(dport), "--name", "bridge-b"))
    try:
        ia = ib = None
        for _ in range(40):
            ia = json.load(urllib.request.urlopen(f"http://{a.host}/api/bridge"))
            ib = json.load(urllib.request.urlopen(f"http://{b.host}/api/bridge"))
            if ia["peers"] and ib["peers"]:
                break
            time.sleep(0.5)
        assert ia["id"] and ib["id"] and ia["id"] != ib["id"]
        assert [p["id"] for p in ia["peers"]] == [ib["id"]], ia["peers"]
        assert [p["id"] for p in ib["peers"]] == [ia["id"]], ib["peers"]
        pa = ia["peers"][0]
        assert pa["host"].endswith(":" + str(b.port)) and pa["links"] == ["b"]
    finally:
        a.stop(); b.stop()


def test_serial_auto_finds_port_and_baud(pty_pair, tmp_path, monkeypatch):
    """serial:auto finds the port and baud by itself and remembers them."""
    master, path = pty_pair
    monkeypatch.setattr(B, "AUTO_CACHE", str(tmp_path / "auto.json"))
    stop = threading.Event()

    def feeder():
        while not stop.is_set():
            os.write(master, mav_bytes(1))
            time.sleep(0.1)
    threading.Thread(target=feeder, daemon=True).start()
    try:
        monkeypatch.setattr(B, "all_serial_devices", lambda: [path])
        dev, baud = B.auto_serial(0, "radio")
        assert dev == path and baud in B.BAUDS
        assert json.load(open(tmp_path / "auto.json"))["radio"] == {"dev": path, "baud": baud}
        assert B.auto_serial(0, "radio") == (path, baud)              # cached path: same answer
    finally:
        stop.set()
