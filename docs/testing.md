# Testing

```bash
pip install pytest websockets pyserial pymavlink playwright
python3 -m pytest tests -q        # SITL/UI tests need PX4 SITL built and Google Chrome
```

| File | What it proves |
|---|---|
| `test_codec.py` | JS codec ⇄ pymavlink on every message both define identically (276): decode of chunked streams with garbage and a corrupted packet, and encode parsed by pymavlink |
| `test_bridge.py` | framing keeps every byte; heartbeat CRC check; serial link both ways (pty); `--probe` finds MAVLink and ignores noise; UDP forward (router) + key auth; gzip, traversal, tiles |
| `test_web_compat.py` | every script parses as ES2018; no post-Chrome-66 APIs/CSS; all assets local |
| `test_core_sitl.py` | in Chrome against PX4 SIH via two bridges: discovery, metrics, params (float/int verified), mission/fence/rally round trip, mode/arm/takeoff/go-to, **failover radio ⇄ Wi-Fi during a mission** |
| `test_ui_sitl.py` | operator flow through the UI: param edit, survey drawn by tapping, waypoints, upload, slide-to-confirm takeoff/land, inspector, link stats, all Setup tabs, 640×360 layout, no browser errors |

Field checklist (not automatable here): confirm the H12's telemetry port with
`--probe` on the device; measure Wi-Fi range; check that stream profiles keep
the radio link below its bandwidth (Analyze → Link statistics, bytes/s);
verify the failover by switching the companion's Wi-Fi off on the ground
before relying on it in flight.
