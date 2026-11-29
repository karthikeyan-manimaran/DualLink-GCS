#!/usr/bin/env python3
"""Find which serial port and baud a handset's built-in radio module uses.

Works on any handset (Termux) or computer with a ground radio. Set-up:
  1. On the drone side, disconnect the air unit's telemetry cable from the
     autopilot and connect the air unit's telemetry TX to its own RX (jumper).
     Keep the air unit powered and linked to the handset.
  2. Stop the radio bridge if it runs:  pkill -f "[d]uallink_bridge.py"
  3. python radio_loopback_test.py            (add --all to keep scanning after a hit)

Everything written to the right port at the right baud travels over the air,
through the jumper and back, unchanged and with a radio-like delay (a few ms
or more). A local echo would come back in well under a millisecond. The
result line can be added to handsets.conf.
"""
import argparse
import os
import statistics
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from duallink_bridge import all_serial_devices  # noqa: E402

BAUDS = [57600, 115200, 230400, 460800, 921600, 1000000, 1500000, 2000000, 3000000, 4000000, 38400, 19200, 9600]


def loopback(dev, baud, seconds=2.0):
    import serial
    with serial.Serial(dev, baud, timeout=0) as s:
        s.reset_input_buffer()
        rtts, got, t_end = [], b"", time.time() + seconds
        k = 0
        while time.time() < t_end:
            k += 1
            msg = b"\x55\x55DUALLINK-LOOPBACK-%06d\n" % k
            t0 = time.perf_counter()
            s.write(msg)
            while time.perf_counter() - t0 < 0.25:
                got += s.read(4096)
                if msg in got:
                    rtts.append((time.perf_counter() - t0) * 1000)
                    break
                time.sleep(0.0005)
            got = got[-4096:]
        return k, rtts, len(got)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--device", action="append", help="test only this device (repeatable)")
    ap.add_argument("--all", action="store_true", help="keep scanning after a match")
    a = ap.parse_args()
    try:
        import urllib.request
        urllib.request.urlopen("http://127.0.0.1:8765/api/bridge", timeout=1)
        print("A bridge is running on this device and holds the port. Stop it first:  pkill -f \"[d]uallink_bridge.py\"")
        return 1
    except Exception:
        pass
    devs = a.device or all_serial_devices()
    print(f"Testing {len(devs)} serial devices: {' '.join(devs)}")
    found = []
    for d in devs:
        if not os.access(d, os.R_OK | os.W_OK):
            print(f"  {d}: no permission (root needed)")
            continue
        for b in BAUDS:
            try:
                sent, rtts, junk = loopback(d, b)
            except Exception as e:
                print(f"  {d}: {e}")
                break
            if rtts:
                med = statistics.median(rtts)
                kind = "LOCAL ECHO (not the radio)" if med < 1.0 else "RADIO LOOPBACK"
                print(f"  {d} @ {b}: {len(rtts)}/{sent} echoed, round trip median {med:.1f} ms  -> {kind}")
                if med >= 1.0:
                    found.append((d, b, med))
                    break
            elif junk:
                print(f"  {d} @ {b}: bytes came back but altered (wrong baud?)")
        if found and not a.all:
            break
    if not found:
        print("\nNo radio loopback found. Check the jumper (telemetry TX<->RX on the air unit), the air unit's power and link.")
        return 1
    model = os.popen("getprop ro.product.model 2>/dev/null").read().strip() or "MODEL"
    d, b, med = found[0]
    print("\nRadio module found. Add this line to bridge/android/handsets.conf:")
    print(f"{model:<12} {d:<14} {b:<9} loopback {med:.0f} ms")
    print("Then find the air unit's UART baud on the autopilot side with tools/find_air_baud.py.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
