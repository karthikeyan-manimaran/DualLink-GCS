"""GCS core (links, vehicle, commands, params, missions, failover) running in
headless Chrome against real PX4 (SIH) through two link bridges."""
import time

import pytest

from tests.harness import requires_sitl, requires_chrome, Sih, Bridge, open_page

pytestmark = [requires_sitl, requires_chrome]


@pytest.fixture(scope="module")
def env():
    from playwright.sync_api import sync_playwright
    sih = Sih()
    radio = Bridge("radio", "udpin:0.0.0.0:14550")
    wifi = Bridge("wifi", "udpin:0.0.0.0:14540")
    errors = []
    with sync_playwright() as pw:
        br, page = open_page(pw, f"http://{radio.host}/", {"bridges": [wifi.host]}, errors)
        env = {"page": page, "radio": radio, "wifi": wifi, "sih": sih, "errors": errors}
        try:
            yield env
        finally:
            br.close()
            env["wifi"].stop()          # the test may have replaced the Wi-Fi bridge
            radio.stop(); sih.stop()


def ev(page, js, timeout=60000):
    return page.evaluate("async () => { %s }" % js) if timeout is None else page.evaluate(
        "(js) => Promise.race([ (async () => { %s })(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), %d)) ])"
        % (js, timeout), None)


def wait(page, cond_js, timeout=30):
    t0 = time.time()
    while time.time() - t0 < timeout:
        if page.evaluate("() => { try { return !!(%s); } catch (e) { return false; } }" % cond_js):
            return True
        time.sleep(0.25)
    return False


def test_01_both_links_up_and_vehicle_identified(env):
    p = env["page"]
    assert wait(p, "GCS.links.links.length === 2 && GCS.links.links.every(l => l.healthy())", 30), \
        p.evaluate("() => GCS.links.links.map(l => [l.name, l.state, l.hbAge()])")
    assert wait(p, "GCS.vehicle.connected() && GCS.vehicle.s.lat && GCS.vehicle.s.home", 30)
    info = p.evaluate("() => ({fw: GCS.vehicle.fw.name, prim: GCS.links.primary.name, kinds: GCS.links.links.map(l => l.kind),"
                      "mode: GCS.vehicle.s.mode, armed: GCS.vehicle.s.armed, fix: GCS.vehicle.s.gps_fix_name})")
    assert info["fw"] == "PX4"
    assert sorted(info["kinds"]) == ["radio", "wifi"]
    # Wi-Fi is preferred (priority 10 < 20); if radio connected first, the switch
    # happens once Wi-Fi has been healthy for 3 s (hysteresis)
    assert wait(p, "GCS.links.primary.name === 'wifi'", 8), info["prim"]
    assert info["armed"] is False and info["mode"] in ("Hold", "Position", "Ready")
    assert wait(p, "GCS.vehicle.s.fw_version", 10)


def test_02_link_metrics(env):
    p = env["page"]
    assert wait(p, "GCS.links.links.every(l => l.stats.rttMs !== null && l.stats.rxBps > 0)", 15), \
        p.evaluate("() => GCS.links.links.map(l => [l.name, l.stats.rttMs, l.stats.rxBps])")
    m = p.evaluate("() => GCS.links.links.map(l => ({n: l.name, rtt: l.stats.rttMs, loss: l.stats.lossPct, q: l.quality()}))")
    for l in m:
        assert l["rtt"] < 100 and l["q"] > 50


def test_03_params_fetch_and_verified_write(env):
    p = env["page"]
    r = ev(p, "return await GCS.vehicle.params.fetchAll();", 90000)
    assert r["state"] == "complete" and r["received"] > 500, r
    assert wait(p, "Object.keys(GCS.vehicle.params.meta).length > 1000", 10)   # PX4 metadata loaded
    res = ev(p, "const P = GCS.vehicle.params; const a = await P.set('MPC_XY_CRUISE', 7.5);"
                "const b = await P.set('NAV_RCL_ACT', P.get('NAV_RCL_ACT') === 3 ? 2 : 3);"
                "const back = await P.read('MPC_XY_CRUISE'); return {a, b, back: back && back.value, t: P.typeName('NAV_RCL_ACT')};")
    assert res["a"]["ok"] and abs(res["back"] - 7.5) < 1e-5
    assert res["b"]["ok"] and res["t"] == "INT32"


def test_04_mission_fence_rally_roundtrip(env):
    p = env["page"]
    res = ev(p, """
      const v = GCS.vehicle, h = v.s.home;
      const wp = (dn, de, alt) => ({command: 16, frame: 3, param1: 0, param2: 1, param3: 0, param4: NaN,
                                    lat: h.lat + dn / 111320, lon: h.lon + de / (111320 * Math.cos(h.lat * Math.PI / 180)), alt});
      const items = [{command: 22, frame: 3, param4: NaN, lat: h.lat, lon: h.lon, alt: 10}, wp(20, 0, 15), wp(20, 20, 15),
                     {command: 178, frame: 2, param1: 1, param2: 6, param3: -1}, wp(0, 20, 15), {command: 20, frame: 2}];
      const up = await v.mission.upload(0, items);
      const down = await v.mission.download(0);
      const fence = [[-60, -60], [-60, 80], [80, 80], [80, -60]].map(([n, e]) => Object.assign(wp(n, e, 0), {command: 5001, frame: 0, param1: 4}));
      const fu = await v.mission.upload(1, fence);
      const fd = await v.mission.download(1);
      const rally = [Object.assign(wp(-10, -10, 20), {command: 5100})];
      const ru = await v.mission.upload(2, rally);
      const rd = await v.mission.download(2);
      return {up, n: down.items.length, cmds: down.items.map(i => i.command), lat2: down.items[2].lat, exp2: items[2].lat,
              fu, fn: fd.items.length, ru, rn: rd.items.length};
    """, 120000)
    assert res["up"]["ok"] and res["n"] == 6 and res["cmds"] == [22, 16, 16, 178, 16, 20]
    assert abs(res["lat2"] - res["exp2"]) < 2e-7
    assert res["fu"]["ok"] and res["fn"] == 4 and res["ru"]["ok"] and res["rn"] == 1


def test_05_commands_flight_and_failover(env):
    p = env["page"]
    # an accepted mode change must show up in the vehicle's HEARTBEAT
    assert ev(p, "return await GCS.vehicle.setMode('Position');")["ok"]
    assert wait(p, "GCS.vehicle.s.mode === 'Position'", 5)
    assert ev(p, "return await GCS.vehicle.setMode('Hold');")["ok"]
    assert wait(p, "GCS.vehicle.s.mode === 'Hold'", 5)
    assert ev(p, "return await GCS.vehicle.arm(true);")["ok"]
    assert ev(p, "return await GCS.vehicle.takeoff(8);")["ok"]
    assert wait(p, "GCS.vehicle.s.rel_alt > 6", 40), p.evaluate("() => GCS.vehicle.s.rel_alt")
    # --- kill the Wi-Fi bridge: GCS must fail over to radio and keep flying commands
    env["wifi"].stop()
    assert wait(p, "GCS.links.primary && GCS.links.primary.name === 'radio'", 8), p.evaluate("() => GCS.links.primary && GCS.links.primary.name")
    assert wait(p, "GCS.vehicle.connected()", 3)
    r = ev(p, "return await GCS.vehicle.gotoLocation(GCS.vehicle.s.home.lat + 0.0002, GCS.vehicle.s.home.lon, 12);")
    assert r["ok"], r
    assert ev(p, "return await GCS.vehicle.missionStart();")["ok"]
    assert wait(p, "GCS.vehicle.s.mode === 'Mission'", 5)
    # mission on vehicle (uploaded in test_04) ends with RTL -> lands and disarms
    assert wait(p, "GCS.vehicle.s.armed === false && GCS.vehicle.s.landed_state === 1", 240), \
        p.evaluate("() => [GCS.vehicle.s.mode, GCS.vehicle.s.rel_alt, GCS.vehicle.s.mission_seq]")
    # --- Wi-Fi comes back: GCS switches back after it is stable
    env["wifi"] = Bridge("wifi", "udpin:0.0.0.0:14540", port=env["wifi"].port)
    assert wait(p, "GCS.links.primary && GCS.links.primary.name === 'wifi'", 25)


def test_06_no_script_errors(env):
    errs = [e for e in env["errors"] if "WebSocket" not in e and "ERR_CONNECTION_REFUSED" not in e]
    assert not errs, errs
