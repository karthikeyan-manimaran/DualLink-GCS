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

Link sources:  serial:DEVICE:BAUD   serial:auto (any port, any baud)   udpin:HOST:PORT   udpout:HOST:PORT   tcp:HOST:PORT
Discovery:     bridges find each other by UDP broadcast (port 8765); the GCS connects to all of them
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
import struct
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
BAUDS = [57600, 115200, 921600, 460800, 230400, 38400, 19200, 4000000, 2000000, 1500000]   # 4000000: Skydroid H12 /dev/ttyHS0


def all_serial_devices():
    """Every hardware-looking serial device node (ttyHS*, ttyMSM*, ttyS*, ttyUSB*, ...),
    not virtual consoles or pseudo terminals."""
    import glob
    import re
    out = set(d for d in SERIAL_CANDIDATES if os.path.exists(d))
    for d in glob.glob("/dev/tty*"):
        n = os.path.basename(d)
        if re.match(r"^tty[A-Za-z]+[A-Za-z_]*\d+$", n) and not re.match(r"^tty(p|q|r|s|t|u|v|w|x|y|z|a|b|c|d|e)[0-9a-f]$", n):
            out.add(d)
    return sorted(out)


def probe_serial(devices=None, bauds=None, seconds=2.5, log=print, report=None):
    """Find serial ports carrying MAVLink. Returns [(device, baud, heartbeats)].
    A port that stays silent at the first baud is not tried at the others (any
    baud shows SOME bytes when data flows), which keeps a full scan short.
    report (optional dict) receives per-device outcome: 'no-permission' |
    'silent' | 'data-no-mavlink' | 'mavlink' | 'error: ...'."""
    import serial
    devs = devices or all_serial_devices()
    found = []
    for d in devs:
        if not os.access(d, os.R_OK | os.W_OK):
            log(f"  {d}: no permission (ls -l {d})")
            if report is not None:
                report[d] = "no-permission"
            continue
        total = 0
        for b in bauds or BAUDS:
            try:
                with serial.Serial(d, b, timeout=0.2) as ser:
                    t0, buf = time.time(), b""
                    while time.time() - t0 < seconds:
                        buf += ser.read(4096)
                        if count_valid_heartbeats(buf) >= 2:
                            break
                hb = count_valid_heartbeats(buf)
                total += len(buf)
                log(f"  {d} @ {b}: {len(buf)} bytes, {hb} valid heartbeats")
                if hb:
                    found.append((d, b, hb))
                    if report is not None:
                        report[d] = f"mavlink @ {b}"
                    break
                if not buf:
                    if report is not None:
                        report[d] = "silent"
                    break
                if report is not None:
                    report[d] = "data-no-mavlink"
            except Exception as e:
                log(f"  {d} @ {b}: {e}")
                if report is not None:
                    report[d] = f"error: {e}"
                break
    return found


def probe_udp(ports=(14550, 14551, 14552, 14555, 14540), seconds=4.0, log=print):
    """Listen on the usual MAVLink UDP ports (some handsets forward telemetry
    over their internal network instead of a serial port)."""
    socks, found = [], []
    for p in ports:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.bind(("0.0.0.0", p))
            s.setblocking(False)
            socks.append((p, s, bytearray(), set()))
        except OSError as e:
            log(f"  udp {p}: {e} (another app is using it; close it and retry)")
            s.close()
    t0 = time.time()
    while time.time() - t0 < seconds and socks:
        for p, s, buf, peers in socks:
            try:
                data, addr = s.recvfrom(65535)
                buf += data
                peers.add(addr[0])
            except (BlockingIOError, OSError):
                pass
        time.sleep(0.01)
    for p, s, buf, peers in socks:
        hb = count_valid_heartbeats(bytes(buf))
        log(f"  udp {p}: {len(buf)} bytes, {hb} valid heartbeats" + (f" from {', '.join(sorted(peers))}" if peers else ""))
        if hb:
            found.append((p, hb))
        s.close()
    return found


AUTO_CACHE = os.path.expanduser("~/.cache/duallink/serial_auto.json")


def auto_serial(baud: int, name: str, devices=None):
    """Find the serial port (and baud, if baud == 0) carrying MAVLink. Tries the
    last result first (fast start), then every port at every baud. Raises if
    nothing is found yet (e.g. the drone is still off): the link retries."""
    tried = None
    try:
        with open(AUTO_CACHE) as fh:
            c = json.load(fh).get(name)
        if c and os.path.exists(c["dev"]) and (not baud or c["baud"] == baud) and (not devices or c["dev"] in devices):
            tried = (c["dev"], c["baud"])
            if probe_serial(devices=[c["dev"]], bauds=[c["baud"]], log=lambda m: log.debug(m)):
                return c["dev"], c["baud"]
    except Exception:
        pass
    found = probe_serial(devices=devices, bauds=[baud] if baud else None, log=lambda m: log.debug(m))
    if not found:
        raise ConnectionError("auto: no serial port carries MAVLink yet" + (f" at {baud} baud" if baud else "")
                              + " (drone off or radio not linked?)" + (f"; last good was {tried[0]} @ {tried[1]}" if tried else ""))
    dev, b, _ = found[0]
    log.info("link %s: found MAVLink on %s @ %d", name, dev, b)
    try:
        os.makedirs(os.path.dirname(AUTO_CACHE), exist_ok=True)
        data = {}
        if os.path.exists(AUTO_CACHE):
            with open(AUTO_CACHE) as fh:
                data = json.load(fh)
        data[name] = {"dev": dev, "baud": b}
        with open(AUTO_CACHE, "w") as fh:
            json.dump(data, fh)
    except Exception:
        pass
    return dev, b


# ----------------------------------------------------------------- links
class ClientQueue:
    """Outgoing queue of one WebSocket client. A single sender task keeps the
    byte order; everything queued while a send was in progress is joined into
    the next message. A client that cannot keep up loses whole frames (never
    partial ones), so its live view stays current instead of lagging behind."""
    LIMIT = 256 * 1024

    def __init__(self, conn):
        self.conn = conn
        self.parts: List[bytes] = []
        self.size = 0
        self.dropped = 0
        self.ev = asyncio.Event()

    def push(self, blob: bytes):
        if self.size + len(blob) > self.LIMIT:
            self.dropped += self.size
            self.parts.clear()
            self.size = 0
        self.parts.append(blob)
        self.size += len(blob)
        self.ev.set()

    async def run(self):
        while True:
            await self.ev.wait()
            self.ev.clear()
            if not self.parts:
                continue
            data = self.parts[0] if len(self.parts) == 1 else b"".join(self.parts)
            self.parts.clear()
            self.size = 0
            try:
                await self.conn.send(data)
            except Exception:
                return                      # closed: the handler cleans up


class Link:
    def __init__(self, name: str, spec: str, loop):
        self.name, self.spec, self.loop = name, spec, loop
        self.kind, _, rest = spec.partition(":")
        self.clients: Dict[ServerConnection, ClientQueue] = {}
        self.forwards: List["UdpForward"] = []
        self.listeners: list = []                  # callables(info, frame) for every MAVLink frame (metadata client)
        self.split = FrameSplitter()
        self.connected = False
        self.error: Optional[str] = None
        self.last_vehicle_hb: Optional[float] = None
        self.vehicle: Optional[dict] = None
        self.rx_bytes = self.tx_bytes = 0
        self._rate = {"t": time.monotonic(), "rx": 0, "tx": 0, "rx_bps": 0.0, "tx_bps": 0.0}
        self.writer = None
        if self.kind == "serial":
            if rest == "auto":                       # serial:auto = any port, any baud
                self.dev, self.baud = "auto", 0
            else:
                dev, _, baud = rest.rpartition(":")
                self.dev, self.baud = dev, int(baud)
        elif self.kind in ("udpin", "udpout", "tcp"):
            host, _, port = rest.rpartition(":")
            self.host, self.port = host, int(port)
        else:
            raise ValueError(f"link {name}: unknown source '{spec}'")

    # ---- inbound from the vehicle side
    def on_rx(self, data: bytes):
        """Called as soon as bytes arrive. Complete frames from one read go to
        every GCS client as ONE WebSocket message (the browser parser is a
        stream parser), which keeps the packet count and per-frame overhead
        low; nothing waits for more data, so no latency is added."""
        self.rx_bytes += len(data)
        parts = []
        for info, frame in self.split.feed(data):
            if info and info[2] == 0 and info[0] != 255 and info[1] in (1,):
                self.last_vehicle_hb = time.monotonic()
                self.vehicle = {"sysid": info[0], "compid": info[1]}
            parts.append(frame)
            if info:
                for f in self.forwards:
                    f.send(frame)
                for fn in self.listeners:
                    try:
                        fn(info, frame)
                    except Exception as e:
                        log.debug("listener: %s", e)
        if parts:
            blob = parts[0] if len(parts) == 1 else b"".join(parts)
            for c in list(self.clients.values()):
                c.push(blob)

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
        dev, baud = self.dev, self.baud
        if dev == "auto" or not baud:                # any port and/or any baud
            fixed = None if dev == "auto" else [dev]
            dev, baud = await self.loop.run_in_executor(None, lambda: auto_serial(self.baud, self.name, fixed))
            self.spec = f"serial:{dev}:{baud} (auto)"
        # Low latency: on POSIX the event loop is woken by the kernel the moment
        # bytes arrive (add_reader); there is no read timeout to wait out and no
        # thread hop. Elsewhere a thread reads whatever is waiting, 1 ms polls.
        posix = os.name == "posix" and hasattr(self.loop, "add_reader")
        ser = serial.Serial(dev, baud, timeout=0 if posix else 0.001, write_timeout=1)
        self.connected, self.error = True, None
        self.writer = ser.write
        log.info("link %s: serial %s @ %d open%s", self.name, dev, baud, " (event-driven)" if posix else "")
        try:
            if posix:
                fd = ser.fileno()
                dead = self.loop.create_future()

                def readable():
                    try:
                        data = os.read(fd, 65536)
                    except (BlockingIOError, InterruptedError):
                        return
                    except OSError as e:
                        data, err = None, e
                    else:
                        err = None if data else "device closed"
                    if data:
                        self.on_rx(data)
                    elif not dead.done():
                        dead.set_exception(ConnectionError(f"serial {dev}: {err}"))
                self.loop.add_reader(fd, readable)
                try:
                    await dead
                finally:
                    self.loop.remove_reader(fd)
            else:
                def read_some():
                    d = ser.read(1)
                    n = ser.in_waiting
                    return d + ser.read(n) if n else d
                while True:
                    data = await self.loop.run_in_executor(None, read_some)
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


# --------------------------------------------------------------- discovery
class Discovery:
    """Finds other DualLink bridges on the local network and lets them find
    this one, so nothing needs a fixed IP address. UDP broadcast on the
    discovery port (default 8765): "DUALLINK?" is answered with
    "DUALLINK!" + JSON {id, name, port, links, key_required}. Each bridge asks
    every few seconds; the GCS reads the result from /api/bridge (peers) and
    connects to them. The random id lets a bridge recognise itself and the GCS
    recognise one bridge reached under two addresses."""

    def __init__(self, bridge, port: int):
        self.b, self.port = bridge, port
        self.id = os.urandom(6).hex()
        self.peers: Dict[str, dict] = {}
        self.tr = self.ask_tr = None

    def hello(self) -> bytes:
        a = self.b.args
        return b"DUALLINK!" + json.dumps({"duallink": 1, "id": self.id, "name": a.name, "port": a.port,
                                          "links": list(self.b.links), "key_required": bool(a.key)}).encode()

    async def start(self, loop):
        disc = self

        class P(asyncio.DatagramProtocol):
            def datagram_received(self, data, addr):
                disc.received(data, addr)

        # listener: answers questions on the shared discovery port (several
        # bridges on one host can share it: SO_REUSEADDR delivers broadcasts to all)
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        try:
            s.bind(("0.0.0.0", self.port))
            s.setblocking(False)
            self.tr, _ = await loop.create_datagram_endpoint(P, sock=s)
        except OSError as e:
            s.close()
            log.warning("discovery: UDP port %d unavailable (%s); other bridges cannot find this one", self.port, e)
        # asker: its own port, so answers come back to exactly this bridge
        q = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        q.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        q.bind(("0.0.0.0", 0))
        q.setblocking(False)
        self.ask_tr, _ = await loop.create_datagram_endpoint(P, sock=q)
        loop.create_task(self._ask_loop())

    def received(self, data: bytes, addr):
        try:
            if data.startswith(b"DUALLINK?") and self.tr is not None:
                self.tr.sendto(self.hello(), addr)
            elif data.startswith(b"DUALLINK!"):
                info = json.loads(data[9:].decode())
                if info.get("id") == self.id:
                    return                                   # our own answer
                host = f"{addr[0]}:{int(info['port'])}"
                self.peers[host] = {"host": host, "id": info.get("id"), "name": info.get("name"),
                                    "links": info.get("links", []), "key_required": info.get("key_required", False),
                                    "seen": time.monotonic()}
        except Exception:
            pass

    async def _ask_loop(self):
        while True:
            for dst in broadcast_addresses():
                try:
                    self.ask_tr.sendto(b"DUALLINK?", (dst, self.port))
                except Exception:
                    pass
            now = time.monotonic()
            for h in [h for h, p in self.peers.items() if now - p["seen"] > 60]:
                del self.peers[h]
            await asyncio.sleep(5 if not self.peers else 15)

    def list(self):
        now = time.monotonic()
        return [dict({k: v for k, v in p.items() if k != "seen"}, age_s=round(now - p["seen"], 1)) for p in self.peers.values()]


def broadcast_addresses():
    """255.255.255.255 plus each interface's directed broadcast (from `ip`, if allowed)."""
    out = ["255.255.255.255"]
    try:
        import subprocess
        txt = subprocess.run(["ip", "-4", "-o", "addr", "show"], capture_output=True, text=True, timeout=2).stdout
        for line in txt.splitlines():
            p = line.split()
            if "brd" in p and p[1] != "lo":
                b = p[p.index("brd") + 1]
                if b not in out:
                    out.append(b)
    except Exception:
        pass
    return out


# ------------------------------------------- vehicle parameter metadata
# Like QGroundControl: the autopilot (PX4 >= 1.13) keeps the parameter metadata
# of its exact firmware and board (option lists such as MAV_1_CONFIG = TELEM 2,
# bitmasks, units, ranges) as .json.xz on its flash. COMPONENT_METADATA gives
# the URI of a "general" file that lists the parameter file; both are read with
# MAVLink FTP and unpacked here (Python's lzma), then cached by checksum.
MSG_COMMAND_LONG, MSG_FTP, MSG_COMP_META, MSG_COMP_INFO = 76, 110, 397, 395
CRC_EXTRA = {76: 152, 110: 84, 397: 182, 395: 0}
MSG_LEN = {76: 33, 110: 254, 397: 108, 395: 212}
FTP_ACK, FTP_NAK = 128, 129
FTP_TERMINATE, FTP_RESET, FTP_OPEN_RO, FTP_READ, FTP_BURST = 1, 2, 4, 5, 15
FTP_ERR_EOF = 6
META_CACHE = os.path.expanduser("~/.cache/duallink/metadata")


def mav2_frame(seq, sysid, compid, msgid, payload):
    p = payload.rstrip(b"\0") or b"\0"                  # MAVLink 2 trailing-zero truncation
    hdr = bytes([0xFD, len(p), 0, 0, seq & 255, sysid, compid, msgid & 255, (msgid >> 8) & 255, msgid >> 16])
    crc = _crc_x25(bytes([CRC_EXTRA[msgid]]), _crc_x25(hdr[1:] + p))
    return hdr + p + struct.pack("<H", crc)


def mav_payload(frame):
    """(msgid, sysid, compid, payload padded to full length) of a CRC-valid frame we know, else None"""
    if frame[0] == 0xFD:
        n, hl = frame[1], 10
        msgid = frame[7] | frame[8] << 8 | frame[9] << 16
        sysid, compid = frame[5], frame[6]
    else:
        n, hl = frame[1], 6
        msgid, sysid, compid = frame[5], frame[3], frame[4]
    if msgid not in CRC_EXTRA or len(frame) < hl + n + 2:
        return None
    crc = _crc_x25(bytes([CRC_EXTRA[msgid]]), _crc_x25(frame[1:hl + n]))
    if crc != (frame[hl + n] | frame[hl + n + 1] << 8):
        return None
    return msgid, sysid, compid, frame[hl:hl + n] + bytes(max(0, MSG_LEN[msgid] - n))


class MetadataClient:
    """Reads the vehicle's parameter metadata over one link (runs on demand)."""
    SYSID, COMPID = 255, 191

    def __init__(self, link: "Link"):
        self.link = link
        self.q: asyncio.Queue = asyncio.Queue()
        self.seq = 0
        self.state = {"state": "idle", "got": 0, "total": 0, "error": None, "source": None}
        self.doc: Optional[bytes] = None
        self.task = None
        link.listeners.append(self._frame)

    def _frame(self, info, frame):
        if info[2] in (MSG_FTP, MSG_COMP_META, MSG_COMP_INFO):
            d = mav_payload(frame)
            if d and d[1] == (self.link.vehicle or {}).get("sysid"):
                if d[0] != MSG_FTP or (d[3][1] == self.SYSID and d[3][2] == self.COMPID):
                    self.q.put_nowait(d)

    def _send(self, msgid, payload):
        self.seq += 1
        self.link.write(mav2_frame(self.seq, self.SYSID, self.COMPID, msgid, payload))

    async def _recv(self, want, timeout):
        end = time.monotonic() + timeout
        while True:
            left = end - time.monotonic()
            if left <= 0:
                return None
            try:
                d = await asyncio.wait_for(self.q.get(), left)
            except asyncio.TimeoutError:
                return None
            if d[0] == want:
                return d

    async def request_uri(self, sysid):
        for _ in range(4):                                # COMMAND_LONG MAV_CMD_REQUEST_MESSAGE(397), then (395)
            for mid in (MSG_COMP_META, MSG_COMP_INFO):
                self._send(MSG_COMMAND_LONG, struct.pack("<7fHBBB", float(mid), 0, 0, 0, 0, 0, 0, 512, sysid, 1, 0))
                d = await self._recv(mid, 1.5)
                if d and mid == MSG_COMP_META:
                    crc, uri = struct.unpack("<I", d[3][4:8])[0], d[3][8:108].split(b"\0")[0].decode(errors="replace")
                    if uri:
                        return uri, crc
                if d and mid == MSG_COMP_INFO:
                    crc, uri = struct.unpack("<I", d[3][4:8])[0], d[3][12:112].split(b"\0")[0].decode(errors="replace")
                    if uri:
                        return uri, crc
        return None, None

    # ---- MAVLink FTP
    def _ftp(self, sysid, comp, opcode, session=0, offset=0, data=b"", size=None):
        fseq = self.seq & 0xFFFF
        hdr = struct.pack("<HBBBBBBI", fseq, session, opcode, len(data) if size is None else size, 0, 0, 0, offset)
        body = (hdr + data).ljust(251, b"\0")
        self._send(MSG_FTP, bytes([0, sysid, comp]) + body)

    @staticmethod
    def _ftp_parse(payload):
        b = payload[3:]
        seq, session, opcode, size, req, burst_done, _, offset = struct.unpack("<HBBBBBBI", b[:12])
        return {"session": session, "op": opcode, "size": size, "req": req, "burst_done": burst_done, "offset": offset, "data": b[12:12 + size]}

    async def ftp_read(self, sysid, comp, path):
        r = None
        for p in (path, "/" + path.lstrip("/")):
            for _ in range(3):
                self._ftp(sysid, comp, FTP_OPEN_RO, data=p.encode())
                d = await self._recv(MSG_FTP, 2.0)
                if d:
                    r = self._ftp_parse(d[3])
                    if r["req"] == FTP_OPEN_RO:
                        break
                    r = None
            if r and r["op"] == FTP_ACK:
                break
            if r and r["op"] == FTP_NAK and r["data"][:1] == bytes([5]):    # no free session: reset, retry
                self._ftp(sysid, comp, FTP_RESET)
                await self._recv(MSG_FTP, 1.0)
        if not r or r["op"] != FTP_ACK:
            raise IOError(f"FTP: cannot open {path}")
        session, total = r["session"], struct.unpack("<I", r["data"][:4].ljust(4, b"\0"))[0]
        self.state.update(got=0, total=total)
        chunks: Dict[int, bytes] = {}
        got = lambda: sum(len(v) for v in chunks.values())
        next_off = lambda: next((o for o in [0] + sorted(k + len(v) for k, v in chunks.items()) if o < total and o not in chunks), None)
        try:
            while got() < total:
                off = next_off()
                if off is None:
                    break
                self._ftp(sysid, comp, FTP_BURST, session=session, offset=off, size=239)
                idle = 0
                while True:
                    d = await self._recv(MSG_FTP, 0.8)
                    if not d:
                        idle += 1
                        break
                    r = self._ftp_parse(d[3])
                    if r["op"] == FTP_ACK and r["req"] in (FTP_BURST, FTP_READ) and r["size"]:
                        chunks[r["offset"]] = r["data"]
                        self.state["got"] = got()
                        if r["burst_done"] or got() >= total:
                            break
                    elif r["op"] == FTP_NAK:
                        break
                if idle > 5:
                    raise IOError("FTP: no data")
        finally:
            self._ftp(sysid, comp, FTP_TERMINATE, session=session)
        data = b"".join(chunks[k] for k in sorted(chunks))
        if len(data) < total:
            raise IOError(f"FTP: got {len(data)} of {total} bytes")
        return data[:total]

    async def fetch(self):
        import lzma
        st = self.state
        st.update(state="fetching", error=None, got=0, total=0)
        try:
            veh = self.link.vehicle
            if not veh:
                raise IOError("no vehicle on this link")
            sysid = veh["sysid"]
            uri, crc = await self.request_uri(sysid)
            if not uri:
                raise IOError("the autopilot does not offer component metadata (PX4 1.13+ needed)")
            os.makedirs(META_CACHE, exist_ok=True)
            idx_path = os.path.join(META_CACHE, "index.json")
            idx = json.load(open(idx_path)) if os.path.exists(idx_path) else {}
            cached = idx.get(f"{uri}|{crc}")
            if cached and os.path.exists(os.path.join(META_CACHE, cached)):
                self.doc = open(os.path.join(META_CACHE, cached), "rb").read()
                st.update(state="ready", source="cache")
                return

            def path_comp(u):
                rest = u[len("mftp://"):] if u.startswith("mftp://") else u
                comp = 1
                if rest.startswith("["):
                    tag, _, rest = rest[1:].partition("]")
                    for kv in tag.split(";"):
                        if kv.startswith("comp="):
                            comp = int(kv[5:])
                return rest, comp

            def unpack(name, data):
                return lzma.decompress(data) if name.endswith(".xz") else data
            p, comp = path_comp(uri)
            general = json.loads(unpack(p, await self.ftp_read(sysid, comp, p)))
            pm = next((m for m in general.get("metadataTypes", []) if m.get("type") == 1), None)
            if not pm:
                raise IOError("no parameter metadata listed by the autopilot")
            raw = None
            if pm.get("uri", "").startswith("mftp://"):
                try:
                    pp, pc = path_comp(pm["uri"])
                    raw = unpack(pp, await self.ftp_read(sysid, pc, pp))
                    st["source"] = "vehicle"
                except Exception as e:
                    log.info("metadata: FTP failed (%s), trying the fallback URL", e)
            if raw is None and (pm.get("uriFallback") or pm.get("uri", "")).startswith("http"):
                import urllib.request
                u = pm.get("uriFallback") or pm["uri"]
                data = await asyncio.get_running_loop().run_in_executor(None, lambda: urllib.request.urlopen(u, timeout=20).read())
                raw = unpack(u.split("?")[0], data)
                st["source"] = "internet"
            if raw is None:
                raise IOError("parameter metadata not readable")
            json.loads(raw)                                   # must be JSON
            name = f"params_{crc:08x}_{len(raw)}.json"
            with open(os.path.join(META_CACHE, name), "wb") as fh:
                fh.write(raw)
            idx[f"{uri}|{crc}"] = name
            with open(idx_path, "w") as fh:
                json.dump(idx, fh)
            self.doc = raw
            st.update(state="ready")
        except Exception as e:
            st.update(state="failed", error=str(e))
            log.info("metadata on link %s: %s", self.link.name, e)

    def start(self):
        if self.task is None or self.task.done():
            self.state.update(state="fetching", error=None)
            self.task = asyncio.get_running_loop().create_task(self.fetch())


# ------------------------------------------------------------- map tiles
TILE_SOURCES = {
    # bulk: may the operator pre-download an area for offline use (provider terms)
    "satellite": {"title": "Satellite (Esri World Imagery)", "ext": "jpg", "maxzoom": 19, "bulk": True,
                  "url": "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"},
    "streets": {"title": "Streets (OpenStreetMap)", "ext": "png", "maxzoom": 19, "bulk": False,
                "url": "https://tile.openstreetmap.org/{z}/{x}/{y}.png"},
}


def tiles_for_bbox(w, s, e, n, zmin, zmax):
    import math

    def xy(lat, lon, z):
        lat = max(-85.0511, min(85.0511, lat))
        k = 2 ** z
        x = int((lon + 180.0) / 360.0 * k)
        r = math.radians(lat)
        y = int((1.0 - math.log(math.tan(r) + 1.0 / math.cos(r)) / math.pi) / 2.0 * k)
        return min(max(x, 0), k - 1), min(max(y, 0), k - 1)
    for z in range(zmin, zmax + 1):
        x0, y0 = xy(n, w, z)
        x1, y1 = xy(s, e, z)
        for x in range(x0, x1 + 1):
            for y in range(y0, y1 + 1):
                yield z, x, y


class TileCache:
    """Caching tile proxy. While the bridge has internet each tile is fetched
    once and kept on disk; afterwards (e.g. in the field, H12 on the
    companion's hotspot) it is served from the cache. An area can be
    pre-downloaded from Settings -> Map."""

    def __init__(self, root: str, fetch: bool, sources: dict):
        self.root, self.fetch, self.sources = root, fetch, sources
        self.sem = asyncio.Semaphore(6)
        self.inflight: Dict[str, asyncio.Future] = {}
        self.offline_until = 0.0
        self.job: Optional[dict] = None
        self._job_task = None

    def path(self, src, z, x, y):
        return os.path.join(self.root, src, str(z), str(x), f"{y}.{self.sources[src]['ext']}")

    def _download(self, url, dest):
        import urllib.request
        req = urllib.request.Request(url, headers={"User-Agent": f"DualLink-GCS/{VERSION} (tile cache)"})
        with urllib.request.urlopen(req, timeout=10) as r:
            data = r.read()
            if r.status != 200 or not data:
                raise IOError(f"HTTP {r.status}")
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        tmp = dest + ".part"
        with open(tmp, "wb") as fh:
            fh.write(data)
        os.replace(tmp, dest)
        return data

    async def get(self, src, z, x, y) -> Optional[bytes]:
        p = self.path(src, z, x, y)
        if os.path.isfile(p):
            with open(p, "rb") as fh:
                return fh.read()
        if not self.fetch or time.monotonic() < self.offline_until:
            return None
        if p in self.inflight:
            return await asyncio.shield(self.inflight[p])
        url = self.sources[src]["url"].format(z=z, x=x, y=y)
        fut = asyncio.get_running_loop().create_future()
        self.inflight[p] = fut
        try:
            async with self.sem:
                data = await asyncio.get_running_loop().run_in_executor(None, self._download, url, p)
            fut.set_result(data)
        except Exception as e:
            import urllib.error
            if not isinstance(e, urllib.error.HTTPError):          # server answered = online; tile just missing
                self.offline_until = time.monotonic() + 20      # no internet: stop trying for a while
                log.info("tile fetch failed (%s); serving cache only for 20 s", e)
            fut.set_result(None)
        finally:
            self.inflight.pop(p, None)
        return fut.result()

    def start_prefetch(self, src, bbox, zmin, zmax):
        if self._job_task and not self._job_task.done():
            raise ValueError("a download is already running")
        tiles = list(tiles_for_bbox(*bbox, zmin, zmax))
        if len(tiles) > 30000:
            raise ValueError(f"{len(tiles)} tiles: choose a smaller area or lower zoom (limit 30000)")
        self.job = {"src": src, "total": len(tiles), "done": 0, "cached": 0, "failed": 0, "running": True}
        self.offline_until = 0.0
        self._job_task = asyncio.get_running_loop().create_task(self._prefetch(src, tiles))
        return self.job

    async def _prefetch(self, src, tiles):
        job = self.job
        try:
            for z, x, y in tiles:
                if os.path.isfile(self.path(src, z, x, y)):
                    job["cached"] += 1
                elif await self.get(src, z, x, y) is None:
                    job["failed"] += 1
                job["done"] += 1
        finally:
            job["running"] = False

    def cancel(self):
        if self._job_task:
            self._job_task.cancel()
        if self.job:
            self.job["running"] = False

    def info(self):
        return {"sources": [{"name": k, "title": v["title"], "maxzoom": v["maxzoom"], "bulk": v["bulk"]}
                            for k, v in self.sources.items()],
                "fetch": self.fetch, "online": self.fetch and time.monotonic() >= self.offline_until, "job": self.job}


# ---------------------------------------------------------------- server
COMPRESSIBLE = (".js", ".css", ".html", ".json", ".svg", ".txt")


class Bridge:
    def __init__(self, args):
        self.args = args
        self.web_root = os.path.abspath(args.web)
        self.tiles = os.path.abspath(os.path.expanduser(args.tiles)) if args.tiles else None
        self.links: Dict[str, Link] = {}
        self.metadata: Dict[str, "MetadataClient"] = {}
        self._gz: Dict[str, tuple] = {}
        self.started = time.time()
        self.tilecache: Optional[TileCache] = None
        self.discovery: Optional[Discovery] = None if args.no_discovery else Discovery(self, args.discovery_port)
        if args.tile_cache.lower() != "off":
            sources = {k: dict(v) for k, v in TILE_SOURCES.items()}
            for item in args.tile_source or []:                 # NAME=URL template (override / add)
                n, _, url = item.partition("=")
                base = sources.get(n, {"title": n, "ext": "png", "maxzoom": 19, "bulk": False})
                sources[n] = dict(base, url=url)
            self.tilecache = TileCache(os.path.abspath(os.path.expanduser(args.tile_cache)), not args.no_tile_fetch, sources)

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
        return {"bridge": self.args.name, "id": self.discovery.id if self.discovery else None,
                "peers": self.discovery.list() if self.discovery else [],
                "version": VERSION, "uptime_s": round(time.time() - self.started),
                "key_required": bool(self.args.key), "links": [l.status() for l in self.links.values()],
                "tilesets": tilesets, "tilecache": self.tilecache.info() if self.tilecache else None,
                "host": socket.gethostname()}

    async def _cached_tile(self, path: str) -> Response:
        # /tiles/@SRC/Z/X/Y
        parts = path.split("/")[2:]
        tc = self.tilecache
        if tc is None or len(parts) != 4:
            return self._response(404, b"", "text/plain")
        src = parts[0][1:]
        y = parts[3].split(".")[0]
        if src not in tc.sources or not (parts[1].isdigit() and parts[2].isdigit() and y.isdigit()):
            return self._response(404, b"", "text/plain")
        z, x, yy = int(parts[1]), int(parts[2]), int(y)
        if z > 22 or x >= 2 ** z or yy >= 2 ** z:
            return self._response(404, b"", "text/plain")
        data = await tc.get(src, z, x, yy)
        if data is None:
            return self._response(204, b"", "text/plain", {"Cache-Control": "no-store"})
        return self._response(200, data, "image/jpeg" if tc.sources[src]["ext"] == "jpg" else "image/png",
                              {"Cache-Control": "max-age=604800"})

    def _prefetch_api(self, request) -> Response:
        from urllib.parse import parse_qs, urlsplit
        q = {k: v[0] for k, v in parse_qs(urlsplit(request.path).query).items()}
        tc = self.tilecache
        if tc is None:
            return self._response(404, b'{"error": "tile cache disabled"}', "application/json")
        if self.args.key and q.get("key") != self.args.key:
            return self._response(401, b'{"error": "key required"}', "application/json")
        try:
            if q.get("cancel"):
                tc.cancel()
                job = tc.job
            else:
                src = q.get("src", "satellite")
                if src not in tc.sources or not tc.sources[src]["bulk"]:
                    raise ValueError(f"'{src}' does not allow bulk download; pan the map to cache it instead")
                bbox = [float(v) for v in q["bbox"].split(",")]
                zmin, zmax = int(q.get("zmin", 1)), int(q.get("zmax", 18))
                zmax = min(zmax, tc.sources[src]["maxzoom"])
                job = tc.start_prefetch(src, bbox, max(0, zmin), zmax)
            return self._response(200, json.dumps({"job": job}).encode(), "application/json")
        except (KeyError, ValueError) as e:
            return self._response(400, json.dumps({"error": str(e)}).encode(), "application/json")

    def _param_metadata(self, request) -> Response:
        """GET /api/param_metadata?link=NAME[&refresh=1]: the vehicle's own parameter
        metadata (200, JSON), or 202 + progress while it is being read."""
        from urllib.parse import parse_qs, urlsplit
        q = {k: v[0] for k, v in parse_qs(urlsplit(request.path).query).items()}
        link = self.links.get(q.get("link", "")) or next(iter(self.links.values()), None)
        if link is None:
            return self._response(404, b'{"error": "no link"}', "application/json")
        mc = self.metadata.get(link.name)
        if mc is None:
            mc = self.metadata[link.name] = MetadataClient(link)
        if q.get("refresh"):
            mc.doc = None
        if mc.doc is not None and mc.state["state"] == "ready":
            body = mc.doc
            if "gzip" in request.headers.get("Accept-Encoding", ""):
                if getattr(mc, "_gz_src", None) is not body:
                    mc._gz, mc._gz_src = gzip.compress(body, 6), body
                return self._response(200, mc._gz, "application/json", {"Content-Encoding": "gzip", "Vary": "Accept-Encoding"})
            return self._response(200, body, "application/json")
        st = mc.state["state"]
        if st == "idle" or (st in ("failed", "ready") and (q.get("retry") or q.get("refresh"))):
            mc.start()                                   # reading takes ~10-60 s; the GCS polls
        return self._response(202 if mc.state["state"] == "fetching" else 503,
                              json.dumps(mc.state).encode(), "application/json")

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
        if path == "/api/tiles/prefetch":
            return self._prefetch_api(request)
        if path == "/api/param_metadata":
            return self._param_metadata(request)
        if path.startswith("/tiles/@"):
            return await self._cached_tile(path)
        if path.startswith("/tiles/"):
            return self._tile(path)
        return self._static(path, "gzip" in request.headers.get("Accept-Encoding", ""))

    async def ws_handler(self, conn: ServerConnection):
        name = conn.request.path.split("?")[0][len("/link/"):]
        link = self.links[name]
        q = ClientQueue(conn)
        link.clients[conn] = q
        sender = asyncio.get_running_loop().create_task(q.run())
        peer = conn.remote_address[0] if conn.remote_address else "?"
        log.info("GCS client %s joined link %s", peer, name)
        try:
            async for msg in conn:
                if isinstance(msg, (bytes, bytearray)):
                    link.write(bytes(msg))
        except ConnectionClosed:
            pass
        finally:
            link.clients.pop(conn, None)
            sender.cancel()
            if q.dropped:
                log.info("GCS client %s: %d bytes dropped (client too slow)", peer, q.dropped)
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
        if self.discovery:
            await self.discovery.start(loop)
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
    ap.add_argument("--link", action="append", help="NAME=serial:DEV:BAUD | serial:auto | serial:auto:BAUD | udpin:H:P | udpout:H:P | tcp:H:P")
    ap.add_argument("--probe", action="store_true", help="scan serial ports for MAVLink and exit")
    ap.add_argument("--forward", action="append", help="NAME=udpout:HOST:PORT (router endpoint)")
    ap.add_argument("--name", default=socket.gethostname())
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--web", default=os.path.join(os.path.dirname(here), "web"))
    ap.add_argument("--tiles", default=None, help="offline tiles dir: <set>/{z}/{x}/{y}.png + metadata.json")
    ap.add_argument("--tile-cache", default="~/.cache/duallink/tiles",
                    help="map tile cache directory ('off' to disable). Tiles are fetched once while online, then served offline")
    ap.add_argument("--no-tile-fetch", action="store_true", help="serve only tiles already in the cache (never go online)")
    ap.add_argument("--tile-source", action="append", help="NAME=URL template {z}/{x}/{y} to add or override a tile source")
    ap.add_argument("--key", default=None, help="shared secret required by WebSocket clients")
    ap.add_argument("--no-discovery", action="store_true", help="do not find / announce bridges on the LAN (UDP broadcast)")
    ap.add_argument("--discovery-port", type=int, default=8765, help="UDP port for bridge discovery (default 8765)")
    ap.add_argument("-v", "--verbose", action="store_true")
    return ap.parse_args(argv)


def main(argv=None):
    a = parse_args(argv)
    if a.probe:
        print("Scanning ALL serial ports for MAVLink heartbeats (CRC-checked)...")
        rep = {}
        found = probe_serial(report=rep)
        print("\nListening on MAVLink UDP ports...")
        ufound = probe_udp()
        print("\n=== Result ===")
        for d, b, n in found:
            print(f"  MAVLink on {d} at {b} baud  ->  --link radio=serial:{d}:{b}")
        for p, n in ufound:
            print(f"  MAVLink on UDP port {p}  ->  --link radio=udpin:0.0.0.0:{p}")
        if not found and not ufound:
            noperm = [d for d, r in rep.items() if r == "no-permission"]
            data = [d for d, r in rep.items() if r == "data-no-mavlink"]
            silent = [d for d, r in rep.items() if r == "silent"]
            print("  No MAVLink found.")
            if data:
                print(f"  Ports with data but no MAVLink (wrong baud or not telemetry): {' '.join(data)}")
            if silent:
                print(f"  Accessible but silent: {' '.join(silent)}")
            if noperm:
                print(f"  NOT accessible (Android permission): {' '.join(noperm)}")
                print("  -> the telemetry port is probably one of these. Needs root (su -c chmod 666 <port>)")
                print("     or the vendor's own app; see docs/dual_link.md 'If the H12 serial port is not accessible'.")
            if not rep:
                print("  No serial devices found at all.")
            print("  Also check: drone powered and bound to this H12, the Skydroid/QGC app closed,")
            print("  and the air unit's telemetry baud = the Pixhawk's SER_TEL1_BAUD.")
        return
    if not a.link:
        raise SystemExit("give at least one --link (or --probe)")
    logging.basicConfig(level=logging.DEBUG if a.verbose else logging.INFO,
                        format="%(asctime)s %(levelname)s %(message)s")
    if not a.verbose:                     # one line per HTTP request is noise (and I/O on a handset)
        logging.getLogger("websockets").setLevel(logging.WARNING)
    try:
        asyncio.run(Bridge(a).main())
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
