"""Test harness: PX4 SIH + two link bridges (dual-link topology) + headless Chrome.

PX4 SIH has two MAVLink instances, like a real Pixhawk with TELEM1 + TELEM2:
  * GCS instance     -> UDP 14550   = "radio" bridge (stands in for the H12 RF link)
  * onboard instance -> UDP 14540   = "wifi"  bridge (stands in for the Jetson Wi-Fi link)
The page is served by the radio bridge (as it would be by the H12's local
bridge) and configured to also use the wifi bridge.
"""
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PX4_DIR = os.environ.get("PX4_DIR", os.path.expanduser("~/PX4-Autopilot"))
PX4_BIN = os.path.join(PX4_DIR, "build", "px4_sitl_default", "bin", "px4")
CHROME = shutil.which("google-chrome") or shutil.which("chromium")
requires_sitl = pytest.mark.skipif(not os.path.exists(PX4_BIN), reason="PX4 SITL not built")
requires_chrome = pytest.mark.skipif(CHROME is None, reason="Chrome not installed")
HOME = (13.6288, 79.4192, 150.0)


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


class Proc:
    def __init__(self, cmd, env=None, log=None):
        self.log = open(log, "w") if log else subprocess.DEVNULL
        self.p = subprocess.Popen(cmd, env={**os.environ, **(env or {})}, stdout=self.log, stderr=subprocess.STDOUT,
                                  start_new_session=True, cwd=ROOT)

    def stop(self):
        if self.p.poll() is None:
            os.killpg(self.p.pid, signal.SIGTERM)
            try:
                self.p.wait(8)
            except subprocess.TimeoutExpired:
                os.killpg(self.p.pid, signal.SIGKILL)


class Sih:
    def __init__(self):
        self.work = tempfile.mkdtemp(prefix="dl_sih_")
        os.makedirs(os.path.join(self.work, "rootfs"))
        env = {"PX4_SYS_AUTOSTART": "10040", "PX4_SIM_MODEL": "sihsim_quadx", "HEADLESS": "1",
               "PX4_HOME_LAT": str(HOME[0]), "PX4_HOME_LON": str(HOME[1]), "PX4_HOME_ALT": str(HOME[2])}
        build = os.path.dirname(os.path.dirname(PX4_BIN))
        self.logf = os.path.join(self.work, "px4.log")
        self.proc = Proc(["bash", "-c", f"cd {self.work}/rootfs && exec {PX4_BIN} {build}/etc -s etc/init.d-posix/rcS -d"],
                         env, self.logf)
        t0 = time.time()
        while time.time() - t0 < 60:
            if os.path.exists(self.logf) and "Ready for takeoff" in open(self.logf).read():
                return
            time.sleep(0.5)
        raise TimeoutError(open(self.logf).read()[-2000:])

    def stop(self):
        self.proc.stop()
        shutil.rmtree(self.work, ignore_errors=True)


class Bridge:
    def __init__(self, name, spec, port=None, extra=()):
        self.port = port or free_port()
        self.log = tempfile.mktemp(prefix=f"dl_bridge_{name}_", suffix=".log")
        if "--tile-cache" not in extra:              # tests never touch the user's cache or the internet
            extra = tuple(extra) + ("--tile-cache", tempfile.mkdtemp(prefix="dl_tiles_"), "--no-tile-fetch")
        if "--discovery-port" not in extra:          # ...nor find real bridges on the LAN
            extra = tuple(extra) + ("--no-discovery",)
        self.proc = Proc([sys.executable, os.path.join(ROOT, "bridge", "duallink_bridge.py"), "--link", f"{name}={spec}",
                          "--port", str(self.port), "--name", name, *extra], log=self.log)
        t0 = time.time()
        while time.time() - t0 < 10:
            try:
                socket.create_connection(("127.0.0.1", self.port), 0.2).close()
                return
            except OSError:
                time.sleep(0.1)
        raise TimeoutError(open(self.log).read())

    @property
    def host(self):
        return f"127.0.0.1:{self.port}"

    def stop(self):
        self.proc.stop()


def open_page(pw, url, settings=None, errors=None):
    br = pw.chromium.launch(executable_path=CHROME, headless=True)
    page = br.new_page(viewport={"width": 1280, "height": 720}, device_scale_factor=1, has_touch=True)
    if errors is not None:
        page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
        page.on("console", lambda m: errors.append("console: " + m.text) if m.type == "error" else None)
    if settings is not None:
        page.add_init_script("localStorage.setItem('duallink.settings.v1', %s)" % json.dumps(json.dumps(settings)))
    page.goto(url)
    return br, page
