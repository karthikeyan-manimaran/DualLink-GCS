#!/usr/bin/env python3
"""Find the baud at which an RC air unit's telemetry UART talks to the autopilot (PX4).

The autopilot must be reachable over another link (USB, the companion's Wi-Fi
bridge, UDP), and the handset's radio bridge must be running. The tool
restarts the autopilot's MAVLink instance on the air-unit port at each baud
(temporarily, with the PX4 shell; nothing is saved) and counts valid MAVLink
arriving through the radio. It restores the port afterwards, or saves the
winning baud with --apply.

  python3 tools/find_air_baud.py --fc ws://ORIN-IP:8765/link/wifi --radio ws://H12-IP:8765/link/radio
  python3 tools/find_air_baud.py --fc /dev/ttyACM0 --radio ws://H12-IP:8765/link/radio --apply SER_TEL2_BAUD

--fc / --radio accept ws://... (a DualLink bridge link), a serial device
(/dev/ttyACM0[:BAUD]) or udpin:HOST:PORT. First configure MAVLink on the
air-unit port (e.g. MAV_0_CONFIG = 102 for TELEM2) and reboot, so a MAVLink
instance exists on it.
"""
import argparse
import os
import re
import socket
import struct
import sys
import time

os.environ.setdefault("MAVLINK20", "1")
from pymavlink.dialects.v20 import ardupilotmega as apm  # noqa: E402

BAUDS = [57600, 115200, 230400, 460800, 921600, 1500000, 2000000, 3000000, 38400, 19200, 9600]


class Conn:
    """Raw MAVLink byte transport: ws://, serial device, or udpin:HOST:PORT."""

    def __init__(self, spec):
        self.spec, self.kind = spec, None
        if spec.startswith("ws://"):
            from websockets.sync.client import connect
            # no own keepalive (slow Wi-Fi), unbounded queue: the reader thread must
            # keep answering the bridge's pings even while we are busy
            self.ws = connect(spec, max_size=2 ** 20, ping_interval=None, open_timeout=15, max_queue=None)
            self.kind = "ws"
        elif spec.startswith("udpin:"):
            host, port = spec[6:].rsplit(":", 1)
            self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            self.sock.bind((host, int(port)))
            self.sock.settimeout(0.05)
            self.peer = None
            self.kind = "udp"
        else:
            import serial
            dev, _, baud = spec.partition(":")
            self.ser = serial.Serial(dev, int(baud or 115200), timeout=0.05)
            self.kind = "serial"

    def send(self, data):
        if self.kind == "ws":
            self.ws.send(data)
        elif self.kind == "udp":
            if self.peer:
                self.sock.sendto(data, self.peer)
        else:
            self.ser.write(data)

    def recv(self, timeout=0.05):
        try:
            if self.kind == "ws":                     # everything waiting, not one message
                data = self.ws.recv(timeout=timeout)
                try:
                    while True:
                        data += self.ws.recv(timeout=0)
                except TimeoutError:
                    return data
            if self.kind == "udp":
                d, self.peer = self.sock.recvfrom(65535)
                return d
            return self.ser.read(4096)
        except (TimeoutError, socket.timeout):
            return b""

    def close(self):
        try:
            (self.ws.close() if self.kind == "ws" else self.sock.close() if self.kind == "udp" else self.ser.close())
        except Exception:
            pass


class Autopilot:
    def __init__(self, conn):
        self.c, self.tx, self.rx = conn, apm.MAVLink(None, srcSystem=254, srcComponent=191), apm.MAVLink(None)
        self.rx.robust_parsing = True
        self.sysid = None
        t0 = time.time()
        while time.time() - t0 < 10 and self.sysid is None:
            for m in self.rx.parse_buffer(self.c.recv()) or []:
                if m.get_type() == "HEARTBEAT" and m.autopilot != 8 and m.type not in (6, 18, 26):
                    self.sysid, self.compid = m.get_srcSystem(), m.get_srcComponent()
                    self.armed = bool(m.base_mode & 128)
        if self.sysid is None:
            raise SystemExit(f"no autopilot heartbeat on {conn.spec}")

    def shell(self, cmd, secs=2.5, until_prompt=True):
        """run a PX4 nsh command; returns its output (reads until the next prompt, at most secs*3)"""
        data = list(cmd.encode())
        for i in range(0, len(data), 70):
            ch = data[i:i + 70]
            self.c.send(self.tx.serial_control_encode(10, 6, 0, 0, len(ch), ch + [0] * (70 - len(ch))).pack(self.tx))
        out, t0 = "", time.time()
        while time.time() - t0 < secs * 3:
            self.c.send(self.tx.serial_control_encode(10, 6, 0, 0, 0, [0] * 70).pack(self.tx))
            for m in self.rx.parse_buffer(self.c.recv()) or []:
                if m.get_type() == "SERIAL_CONTROL" and m.count:
                    out += bytes(m.data[:m.count]).decode(errors="replace")
            clean = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", out)
            if until_prompt and cmd.strip() and clean.rstrip().endswith("nsh>") and len(clean) > len(cmd) + 4:
                return clean
            if not until_prompt and time.time() - t0 >= secs:
                break
        return re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", out)

    def set_int_param(self, name, value):
        f = struct.unpack("<f", struct.pack("<i", value))[0]           # PX4 bytewise int encoding
        for _ in range(3):
            self.c.send(self.tx.param_set_encode(self.sysid, self.compid, name.encode(), f, 6).pack(self.tx))
            t0 = time.time()
            while time.time() - t0 < 2:
                for m in self.rx.parse_buffer(self.c.recv()) or []:
                    if m.get_type() == "PARAM_VALUE" and m.param_id == name:
                        return struct.unpack("<i", struct.pack("<f", m.param_value))[0]
        return None


def drain(conn, secs=1.0):
    """discard everything queued so far (it was sent before the baud change)"""
    t0 = time.time()
    while time.time() - t0 < secs and conn.recv(0.01):
        pass


def count_valid(radio, sysid, secs):
    drain(radio)
    rx = apm.MAVLink(None)
    rx.robust_parsing = True
    n, t0 = 0, time.time()
    while time.time() - t0 < secs:
        for m in rx.parse_buffer(radio.recv()) or []:
            if m.get_type() != "BAD_DATA" and m.get_srcSystem() == sysid:
                n += 1
    return n


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--fc", required=True, help="a working link to the autopilot")
    ap.add_argument("--radio", required=True, help="the handset's radio link")
    ap.add_argument("--device", help="autopilot serial device of the air-unit port (default: every serial MAVLink instance)")
    ap.add_argument("--apply", metavar="PARAM", help="save the result in this baud parameter, e.g. SER_TEL2_BAUD")
    a = ap.parse_args()

    fc = Autopilot(Conn(a.fc))
    if fc.armed:
        raise SystemExit("vehicle is armed: refusing to touch its links")
    radio = Conn(a.radio)
    fc.shell("\n", 1, until_prompt=False)
    st = fc.shell("mavlink status\n", 5)
    ports = re.findall(r"transport protocol: serial \((/dev/tty\S+) @(\d+)\)", st)
    ports = [(d, int(b)) for d, b in ports if "ACM" not in d]
    if a.device:
        ports = [p for p in ports if p[0] == a.device] or [(a.device, None)]
    if not ports:
        raise SystemExit("no serial MAVLink instance on the autopilot (other than USB). Set MAV_x_CONFIG to the "
                         "air unit's TELEM port, reboot, and run again.")
    print(f"autopilot system {fc.sysid}; serial MAVLink ports: " + ", ".join(f"{d} @ {b}" for d, b in ports))
    best = None
    for dev, orig in ports:
        keep = orig
        try:
            for b in BAUDS:
                fc.shell(f"mavlink stop -d {dev}\n", 2.0)
                o = fc.shell(f"mavlink start -d {dev} -b {b} -r 4000\n", 2.0)
                if f"on {dev}" not in o:
                    print(f"  {dev} @ {b}: could not start ({o.strip().splitlines()[-1:] or '?'})")
                    continue
                time.sleep(0.5)
                n = count_valid(radio, fc.sysid, 4.0)
                print(f"  {dev} @ {b:>7}: {n} valid MAVLink messages through the radio", flush=True)
                if n and (best is None or n > best[2]):
                    best = (dev, b, n)
                if n >= 20:
                    break
            if best and best[0] == dev:
                keep = best[1]
        finally:
            # leave the port running: at the found baud, else as it was (also after an error)
            if keep:
                try:
                    fc.shell(f"mavlink stop -d {dev}\n", 2.0)
                    fc.shell(f"mavlink start -d {dev} -b {keep} -r 4000\n", 2.0)
                except Exception as e:
                    print(f"!! could not restore {dev} @ {keep}: {e}. Reboot the autopilot to restore its saved settings.")
        if best:
            break
    radio.close()
    if not best:
        print("\nNo baud worked. Check the wiring (air TX -> autopilot RX, air RX -> TX, GND), the air unit's link to the "
              "handset (radio_loopback_test.py) and that the radio bridge runs.")
        return 1
    dev, b, n = best
    print(f"\nAir unit telemetry: {dev} at {b} baud ({n} messages in 4 s). Running at that baud now (until reboot).")
    if a.apply:
        got = fc.set_int_param(a.apply, b)
        print(f"{a.apply} = {got}" + ("  (saved; reboot the autopilot)" if got == b else "  (NOT saved)"))
    else:
        print(f"Save it: set the port's baud parameter to {b} (PX4 TELEM2: SER_TEL2_BAUD), or rerun with --apply SER_TEL2_BAUD.")
    fc.c.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
