#!/usr/bin/env python3
"""DualLink link bridge: MAVLink serial/UDP/TCP  <->  WebSocket, plus the GCS web server.

The browser GCS speaks MAVLink itself; this bridge only moves bytes. Run one
bridge wherever a MAVLink link terminates:

  Jetson (Wi-Fi path, Pixhawk TELEM2):
    python3 duallink_bridge.py --link wifi=serial:/dev/ttyTHS1:921600
  Skydroid H12 under Termux (RF path, air unit <-> Pixhawk TELEM1):
    python3 duallink_bridge.py --link radio=serial:/dev/ttyHS1:57600
  Laptop with SITL / USB radio:
    python3 duallink_bridge.py --link sitl=udpin:0.0.0.0:14550 --link usb=serial:/dev/ttyUSB0:57600

Then open http://<bridge-host>:8765/ . The GCS discovers this bridge's links
from /api/bridge and can also connect to links on other bridges (e.g. the H12
page connects to its local RF bridge AND to the Jetson Wi-Fi bridge).

Link sources:  serial:DEVICE:BAUD   udpin:HOST:PORT   udpout:HOST:PORT   tcp:HOST:PORT
Router role:   --forward NAME=udpout:127.0.0.1:14560  (copies the link to other local
               software and relays its replies, e.g. a companion app on the Jetson)
Access:        --key SECRET  -> WebSocket clients must connect with ?key=SECRET

Dependencies: python3, websockets>=13, pyserial (only for serial links).
"""
from __future__ import annotations

import argparse
import asyncio
import gzip
import json
import logging
import mimetypes
import os
import socket
import sys
import time
from http import HTTPStatus
from typing import Dict, List, Optional, Set

from websockets.asyncio.server import serve, ServerConnection
from websockets.datastructures import Headers
from websockets.exceptions import ConnectionClosed
from websockets.http11 import Response

VERSION = "1.0.0"
log = logging.getLogger("duallink")


# --------------------------------------------------------------- framing
class FrameSplitter:
    """Splits a byte stream at MAVLink frame boundaries (no CRC check; the GCS
    validates CRC). Bytes are never dropped, so the stream reaching the GCS is
    byte-identical; splitting is only needed for UDP datagrams and heartbeat
    detection."""

    def __init__(self):
        self.buf = bytearray()

    def feed(self, data: bytes):
        self.buf += data
        out = []
        i, b = 0, self.buf
        start = 0
        while i < len(b):
            if b[i] not in (0xFD, 0xFE):
                i += 1
                continue
            v2 = b[i] == 0xFD
            hdr = 10 if v2 else 6
            if len(b) - i < 3:
                break
            total = hdr + b[i + 1] + 2 + (13 if v2 and (b[i + 2] & 1) else 0)
            if len(b) - i < total:
                break
            if i > start:                       # interleaved non-MAVLink bytes: keep them
                out.append((None, bytes(b[start:i])))
            out.append((self._info(b, i, v2), bytes(b[i:i + total])))
            i += total
            start = i
        if start < i and i >= len(b):
            out.append((None, bytes(b[start:i])))
            start = i
        del self.buf[:start]
        if len(self.buf) > 8192:
            out.append((None, bytes(self.buf)))
            self.buf.clear()
        return out

    @staticmethod
    def _info(b, i, v2):
        if v2:
            return (b[i + 5], b[i + 6], b[i + 7] | (b[i + 8] << 8) | (b[i + 9] << 16))
        return (b[i + 3], b[i + 4], b[i + 5])


# ----------------------------------------------------------------- probing
def _crc_x25(data: bytes, crc: int = 0xFFFF) -> int:
    for b in data:
        t = (b ^ (crc & 0xFF)) & 0xFF
        t = (t ^ (t << 4)) & 0xFF
        crc = ((crc >> 8) ^ (t << 8) ^ (t << 3) ^ (t >> 4)) & 0xFFFF
    return crc


def count_valid_heartbeats(data: bytes) -> int:
    """Number of CRC-valid MAVLink v1/v2 HEARTBEAT frames in a byte buffer."""
    n, i = 0, 0
    while i < len(data) - 8:
        stx = data[i]
        if stx not in (0xFD, 0xFE):
            i += 1
            continue
        v2 = stx == 0xFD
        hdr = 10 if v2 else 6
        plen = data[i + 1]
        end = i + hdr + plen + 2
        if end > len(data):
            break
        msgid = (data[i + 7] | data[i + 8] << 8 | data[i + 9] << 16) if v2 else data[i + 5]
        if msgid == 0:
            crc = _crc_x25(bytes([50]), _crc_x25(data[i + 1:i + hdr + plen]))   # HEARTBEAT CRC_EXTRA = 50
            if crc == (data[end - 2] | data[end - 1] << 8):
                n += 1
                i = end
                continue
        i += 1
    return n


SERIAL_CANDIDATES = ["/dev/ttyHS0", "/dev/ttyHS1", "/dev/ttyHS2", "/dev/ttyMSM1", "/dev/ttyMT1", "/dev/ttyMT2",
                     "/dev/ttyS1", "/dev/ttyS2", "/dev/ttyS3", "/dev/ttyTHS0", "/dev/ttyTHS1", "/dev/ttyAMA0",
                     "/dev/ttyUSB0", "/dev/ttyUSB1", "/dev/ttyACM0", "/dev/ttyACM1"]
BAUDS = [57600, 115200, 921600, 460800, 230400, 38400, 19200]


def probe_serial(devices=None, bauds=None, seconds=2.5, log=print):
    """Find serial ports carrying MAVLink. Returns [(device, baud, heartbeats)]."""
    import glob
    import serial
    devs = devices or sorted(set([d for d in SERIAL_CANDIDATES if os.path.exists(d)] + glob.glob("/dev/ttyUSB*") + glob.glob("/dev/ttyACM*")))
    found = []
    for d in devs:
        if not os.access(d, os.R_OK | os.W_OK):
            log(f"  {d}: no permission (ls -l {d})")
            continue
        for b in bauds or BAUDS:
            try:
                with serial.Serial(d, b, timeout=0.2) as ser:
                    t0, buf = time.time(), b""
                    while time.time() - t0 < seconds:
                        buf += ser.read(4096)
                        if count_valid_heartbeats(buf) >= 2:
                            break
                hb = count_valid_heartbeats(buf)
                log(f"  {d} @ {b}: {len(buf)} bytes, {hb} valid heartbeats")
                if hb:
                    found.append((d, b, hb))
                    break
            except Exception as e:
                log(f"  {d} @ {b}: {e}")
                break
    return found


# ----------------------------------------------------------------- links
class Link:
    def __init__(self, name: str, spec: str, loop):
        self.name, self.spec, self.loop = name, spec, loop
        self.kind, _, rest = spec.partition(":")
        self.clients: Set[ServerConnection] = set()
        self.forwards: List["UdpForward"] = []
        self.split = FrameSplitter()
        self.connected = False
        self.error: Optional[str] = None
        self.last_vehicle_hb: Optional[float] = None
        self.vehicle: Optional[dict] = None
        self.rx_bytes = self.tx_bytes = 0
        self._rate = {"t": time.monotonic(), "rx": 0, "tx": 0, "rx_bps": 0.0, "tx_bps": 0.0}
        self.writer = None
        if self.kind == "serial":
            dev, _, baud = rest.rpartition(":")
            self.dev, self.baud = dev, int(baud)
        elif self.kind in ("udpin", "udpout", "tcp"):
            host, _, port = rest.rpartition(":")
            self.host, self.port = host, int(port)
        else:
            raise ValueError(f"link {name}: unknown source '{spec}'")

    # ---- inbound from the vehicle side
    def on_rx(self, data: bytes):
        self.rx_bytes += len(data)
        for info, frame in self.split.feed(data):
            if info and info[2] == 0 and info[0] != 255 and info[1] in (1,):
                self.last_vehicle_hb = time.monotonic()
                self.vehicle = {"sysid": info[0], "compid": info[1]}
            for c in list(self.clients):
                self.loop.create_task(self._send_ws(c, frame))
            if info:
                for f in self.forwards:
                    f.send(frame)

    async def _send_ws(self, c, frame):
        try:
            await asyncio.wait_for(c.send(frame), 2.0)
        except Exception:
            self.clients.discard(c)

    # ---- outbound to the vehicle
    def write(self, data: bytes):
        if self.writer is None:
            return False
        try:
            self.writer(data)
            self.tx_bytes += len(data)
            return True
        except Exception as e:
            self.error = f"write failed: {e}"
            return False

    def status(self) -> dict:
        now = time.monotonic()
        r = self._rate
        dt = now - r["t"]
        if dt >= 1.0:
            r["rx_bps"] = (self.rx_bytes - r["rx"]) / dt
            r["tx_bps"] = (self.tx_bytes - r["tx"]) / dt
            r.update(t=now, rx=self.rx_bytes, tx=self.tx_bytes)
        return {"name": self.name, "source": self.spec, "kind": self.kind, "path": f"/link/{self.name}",
                "connected": self.connected, "error": self.error, "clients": len(self.clients),
                "vehicle": self.vehicle,
                "vehicle_heartbeat_age_s": None if self.last_vehicle_hb is None else round(now - self.last_vehicle_hb, 2),
                "rx_bps": round(r["rx_bps"]), "tx_bps": round(r["tx_bps"]),
                "forwards": [f.spec for f in self.forwards]}

    # ---- transports
    async def run(self):
        while True:
            try:
                if self.kind == "serial":
                    await self._run_serial()
                elif self.kind in ("udpin", "udpout"):
                    await self._run_udp()
                else:
                    await self._run_tcp()
            except asyncio.CancelledError:
                raise
            except Exception as e:
                self.error = str(e)
                log.warning("link %s: %s (retrying)", self.name, e)
            self.connected = False
            self.writer = None
            await asyncio.sleep(2.0)

    async def _run_serial(self):
        import serial  # pyserial
        dev = self.dev
        if dev == "auto":
            found = await self.loop.run_in_executor(None, lambda: probe_serial(bauds=[self.baud], log=lambda m: log.info(m)))
            if not found:
                raise ConnectionError(f"auto: no serial port carries MAVLink at {self.baud} baud")
            dev = found[0][0]
            log.info("link %s: auto-detected MAVLink on %s", self.name, dev)
            self.spec = f"serial:{dev}:{self.baud} (auto)"
        ser = serial.Serial(dev, self.baud, timeout=0.05)
        self.connected, self.error = True, None
        self.writer = ser.write
        log.info("link %s: serial %s @ %d open", self.name, dev, self.baud)
        try:
            while True:
                data = await self.loop.run_in_executor(None, ser.read, 4096)
                if data:
                    self.on_rx(data)
        finally:
            self.writer = None
            ser.close()

    async def _run_udp(self):
        link = self
        peer = {"addr": None if self.kind == "udpin" else (self.host, self.port)}

        class Proto(asyncio.DatagramProtocol):
            def connection_made(self, tr):
                self.tr = tr

            def datagram_received(self, data, addr):
                if link.kind == "udpin":
                    peer["addr"] = addr
                link.on_rx(data)

            def error_received(self, exc):
                link.error = str(exc)

        if self.kind == "udpin":
            tr, _ = await self.loop.create_datagram_endpoint(Proto, local_addr=(self.host, self.port))
        else:
            tr, _ = await self.loop.create_datagram_endpoint(Proto, remote_addr=(self.host, self.port))
        self.connected, self.error = True, None

        def w(data):
            if peer["addr"] is not None:
                tr.sendto(data, peer["addr"] if link.kind == "udpin" else None)
        self.writer = w
        log.info("link %s: %s %s:%d", self.name, self.kind, self.host, self.port)
        try:
            await asyncio.Future()
        finally:
            tr.close()

    async def _run_tcp(self):
        reader, writer = await asyncio.open_connection(self.host, self.port)
        self.connected, self.error = True, None
        self.writer = writer.write
        log.info("link %s: tcp %s:%d connected", self.name, self.host, self.port)
        try:
            while True:
                data = await reader.read(4096)
                if not data:
                    raise ConnectionError("TCP peer closed")
                self.on_rx(data)
        finally:
            writer.close()


class UdpForward:
    """Router endpoint: copies the vehicle's frames to another program over UDP
    and relays that program's packets back to the vehicle."""

    def __init__(self, link: Link, spec: str):
        self.link, self.spec = link, spec
        kind, _, rest = spec.partition(":")
        if kind != "udpout":
            raise ValueError("--forward supports udpout:HOST:PORT")
        host, _, port = rest.rpartition(":")
        self.addr = (host, int(port))
        self.tr = None
        self.split = FrameSplitter()

    async def start(self, loop):
        fwd = self

        class P(asyncio.DatagramProtocol):
            def datagram_received(self, data, addr):
                fwd.link.write(data)
        self.tr, _ = await loop.create_datagram_endpoint(P, remote_addr=self.addr)

    def send(self, frame):
        if self.tr is not None:
            try:
                self.tr.sendto(frame)
            except Exception:
                pass


# ---------------------------------------------------------------- server
COMPRESSIBLE = (".js", ".css", ".html", ".json", ".svg", ".txt")


class Bridge:
    def __init__(self, args):
        self.args = args
        self.web_root = os.path.abspath(args.web)
        self.tiles = os.path.abspath(os.path.expanduser(args.tiles)) if args.tiles else None
        self.links: Dict[str, Link] = {}
        self._gz: Dict[str, tuple] = {}
        self.started = time.time()

    def _response(self, status: int, body: bytes, ctype: str, extra: Optional[dict] = None) -> Response:
        h = Headers()
        h["Content-Type"] = ctype
        h["Content-Length"] = str(len(body))
        h["Cache-Control"] = "no-cache"
        h["Access-Control-Allow-Origin"] = "*"
        for k, v in (extra or {}).items():
            h[k] = v
        return Response(status, HTTPStatus(status).phrase, h, body)

    def _static(self, path: str, accept_gzip: bool) -> Response:
        rel = path.lstrip("/") or "index.html"
        full = os.path.normpath(os.path.join(self.web_root, rel))
        if not full.startswith(self.web_root) or not os.path.isfile(full):
            return self._response(404, b"not found", "text/plain")
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype += "; charset=utf-8"
        mtime = os.path.getmtime(full)
        if accept_gzip and full.endswith(COMPRESSIBLE):
            c = self._gz.get(full)
            if c is None or c[0] != mtime:
                with open(full, "rb") as fh:
                    c = (mtime, gzip.compress(fh.read(), 6))
                self._gz[full] = c
            return self._response(200, c[1], ctype, {"Content-Encoding": "gzip", "Vary": "Accept-Encoding"})
        with open(full, "rb") as fh:
            return self._response(200, fh.read(), ctype)

    def _tile(self, path: str) -> Response:
        if not self.tiles:
            return self._response(204, b"", "text/plain")
        parts = path.split("/")[2:]
        if len(parts) != 4 or not all(p.replace(".", "").replace("_", "").replace("-", "").isalnum() for p in parts):
            return self._response(404, b"", "text/plain")
        full = os.path.join(self.tiles, *parts)
        if not os.path.isfile(full):
            return self._response(204, b"", "text/plain")
        with open(full, "rb") as fh:
            return self._response(200, fh.read(), mimetypes.guess_type(full)[0] or "image/png",
                                  {"Cache-Control": "max-age=86400"})

    def info(self) -> dict:
        tilesets = []
        if self.tiles and os.path.isdir(self.tiles):
            for n in sorted(os.listdir(self.tiles)):
                mp = os.path.join(self.tiles, n, "metadata.json")
                if os.path.exists(mp):
                    with open(mp) as fh:
                        tilesets.append({"name": n, **json.load(fh)})
        return {"bridge": self.args.name, "version": VERSION, "uptime_s": round(time.time() - self.started),
                "key_required": bool(self.args.key), "links": [l.status() for l in self.links.values()],
                "tilesets": tilesets, "host": socket.gethostname()}

    async def process_request(self, conn: ServerConnection, request):
        path = request.path.split("?")[0]
        if path.startswith("/link/"):
            name = path[len("/link/"):]
            if name not in self.links:
                return self._response(404, b"no such link", "text/plain")
            if self.args.key and f"key={self.args.key}" not in request.path:
                return self._response(401, b"key required", "text/plain")
            return None                     # proceed with the WebSocket handshake
        if path == "/api/bridge":
            return self._response(200, json.dumps(self.info()).encode(), "application/json")
        if path.startswith("/tiles/"):
            return self._tile(path)
        return self._static(path, "gzip" in request.headers.get("Accept-Encoding", ""))

    async def ws_handler(self, conn: ServerConnection):
        name = conn.request.path.split("?")[0][len("/link/"):]
        link = self.links[name]
        link.clients.add(conn)
        peer = conn.remote_address[0] if conn.remote_address else "?"
        log.info("GCS client %s joined link %s", peer, name)
        try:
            async for msg in conn:
                if isinstance(msg, (bytes, bytearray)):
                    link.write(bytes(msg))
        except ConnectionClosed:
            pass
        finally:
            link.clients.discard(conn)
            log.info("GCS client %s left link %s", peer, name)

    async def main(self):
        loop = asyncio.get_running_loop()
        for item in self.args.link:
            name, _, spec = item.partition("=")
            self.links[name] = Link(name, spec, loop)
        for item in self.args.forward or []:
            name, _, spec = item.partition("=")
            if name not in self.links:
                raise SystemExit(f"--forward: unknown link {name}")
            f = UdpForward(self.links[name], spec)
            await f.start(loop)
            self.links[name].forwards.append(f)
        tasks = [loop.create_task(l.run()) for l in self.links.values()]
        async with serve(self.ws_handler, self.args.host, self.args.port, process_request=self.process_request,
                         max_size=2 ** 20, ping_interval=10, ping_timeout=20, compression=None) as server:
            print(f"DualLink bridge '{self.args.name}' on port {self.args.port}; links: "
                  + ", ".join(f"{n} ({l.spec})" for n, l in self.links.items()), flush=True)
            for a in local_addresses():
                print(f"  GCS: http://{a}:{self.args.port}/", flush=True)
            if not self.args.key:
                print("  WARNING: no --key: anyone on this network can command the vehicle", flush=True)
            await server.serve_forever()
        for t in tasks:
            t.cancel()


def local_addresses():
    out = ["127.0.0.1"]
    try:
        import subprocess
        txt = subprocess.run(["ip", "-4", "-o", "addr", "show"], capture_output=True, text=True, timeout=2).stdout
        for line in txt.splitlines():
            p = line.split()
            if len(p) >= 4 and p[1] != "lo":
                out.append(p[3].split("/")[0])
    except Exception:
        pass
    return out


def parse_args(argv=None):
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser(description="DualLink GCS link bridge")
    ap.add_argument("--link", action="append", help="NAME=serial:DEV:BAUD | serial:auto:BAUD | udpin:H:P | udpout:H:P | tcp:H:P")
    ap.add_argument("--probe", action="store_true", help="scan serial ports for MAVLink and exit")
    ap.add_argument("--forward", action="append", help="NAME=udpout:HOST:PORT (router endpoint)")
    ap.add_argument("--name", default=socket.gethostname())
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--web", default=os.path.join(os.path.dirname(here), "web"))
    ap.add_argument("--tiles", default=None, help="offline tiles dir: <set>/{z}/{x}/{y}.png + metadata.json")
    ap.add_argument("--key", default=None, help="shared secret required by WebSocket clients")
    ap.add_argument("-v", "--verbose", action="store_true")
    return ap.parse_args(argv)


def main(argv=None):
    a = parse_args(argv)
    if a.probe:
        print("Scanning serial ports for MAVLink heartbeats (CRC-checked)...")
        found = probe_serial()
        print("\nFound:" if found else "\nNo MAVLink found on any accessible serial port.")
        for d, b, n in found:
            print(f"  --link radio=serial:{d}:{b}")
        return
    if not a.link:
        raise SystemExit("give at least one --link (or --probe)")
    logging.basicConfig(level=logging.DEBUG if a.verbose else logging.INFO,
                        format="%(asctime)s %(levelname)s %(message)s")
    try:
        asyncio.run(Bridge(a).main())
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
