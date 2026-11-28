"""End-to-end UI test: an operator drives the GCS in headless Chrome against PX4
SIH through two link bridges (Wi-Fi + radio). Screenshots go to
$DL_SCREENSHOTS when set."""
import os
import time

import pytest

from tests.harness import requires_sitl, requires_chrome, Sih, Bridge, open_page

pytestmark = [requires_sitl, requires_chrome]
SHOTS = os.environ.get("DL_SCREENSHOTS")


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"))


def wait(page, js, timeout=30):
    t0 = time.time()
    while time.time() - t0 < timeout:
        if page.evaluate("() => { try { return !!(%s); } catch (e) { return false; } }" % js):
            return True
        time.sleep(0.25)
    return False


def slide(page):
    """Drag the slide-to-confirm knob all the way."""
    page.wait_for_selector(".slide-knob")
    kb = page.locator(".slide-knob").bounding_box()
    tb = page.locator(".slide-track").bounding_box()
    page.mouse.move(kb["x"] + kb["width"] / 2, kb["y"] + kb["height"] / 2)
    page.mouse.down()
    for i in range(1, 11):
        page.mouse.move(kb["x"] + kb["width"] / 2 + (tb["width"] - kb["width"]) * i / 10, kb["y"] + kb["height"] / 2)
    page.mouse.up()


def toast_text(page):
    return page.evaluate("() => GCS.toastLog.map(t => t.title + ': ' + t.detail).join(' | ')")


@pytest.fixture(scope="module")
def ui():
    from playwright.sync_api import sync_playwright
    sih = Sih()
    radio = Bridge("radio", "udpin:0.0.0.0:14550")
    wifi = Bridge("wifi", "udpin:0.0.0.0:14540")
    errors = []
    with sync_playwright() as pw:
        br, page = open_page(pw, f"http://{radio.host}/#fly", {"bridges": [wifi.host]}, errors)
        try:
            assert wait(page, "GCS.vehicle.connected() && GCS.vehicle.s.home && GCS.links.links.length === 2 && GCS.links.links.every(l => l.healthy())", 40)
            yield {"page": page, "errors": errors, "base": f"http://{radio.host}/"}
        finally:
            br.close()
            wifi.stop(); radio.stop(); sih.stop()


def test_toolbar_shows_both_links_and_vehicle(ui):
    p = ui["page"]
    assert wait(p, "document.querySelectorAll('.tb-link').length === 2", 10)
    # both link chips show a round-trip time once the vehicle is heard on each link
    assert wait(p, "[...document.querySelectorAll('.tb-link .v')].every(e => / ms$/.test(e.textContent))", 15), p.inner_text("#toolbar")
    txt = p.inner_text("#toolbar").lower()
    assert "radio" in txt and "wifi" in txt and "hold" in txt and "disarmed" in txt
    shot(p, "01_fly_1280")


def test_params_view_load_and_edit(ui):
    p = ui["page"]
    p.goto(ui["base"] + "#params")
    assert wait(p, "GCS.vehicle.params.state === 'complete'", 90)
    p.fill(".view-params input.input", "MPC_XY_CRUISE")
    p.click("text=MPC_XY_CRUISE")
    p.wait_for_selector(".modal input.input")
    p.fill(".modal input.input", "6.5")
    p.click(".modal-actions .btn.warnb")
    assert wait(p, "GCS.toastLog.some(t => /MPC_XY_CRUISE saved/.test(t.title))", 10), toast_text(p)
    assert p.evaluate("() => GCS.vehicle.params.get('MPC_XY_CRUISE')") == pytest.approx(6.5)
    shot(p, "02_params")


def test_plan_survey_and_waypoints_upload(ui):
    p = ui["page"]
    p.goto(ui["base"] + "#plan")
    p.wait_for_selector(".plan-tools")
    p.evaluate("GCS.map.leaflet.setView([GCS.vehicle.s.home.lat, GCS.vehicle.s.home.lon], 18)")
    time.sleep(0.5)
    box = p.locator("#map").bounding_box()
    cx, cy = box["x"] + (box["width"] - 380) / 2, box["y"] + box["height"] / 2
    # survey polygon by tapping corners, finish on the first corner
    p.click("[data-tool=survey]")
    for dx, dy in ((-60, -80), (120, -80), (120, 90), (-60, 90)):
        p.mouse.click(cx + dx, cy + dy)
        time.sleep(0.15)
    p.mouse.click(cx - 60, cy - 80)
    assert wait(p, "GCS.plan.items.some(i => i.kind === 'survey' && i.polygon.length === 4)", 5), \
        p.evaluate("() => GCS.plan.items.map(i => i.kind + ':' + (i.polygon ? i.polygon.length : ''))")
    assert wait(p, "document.querySelector('.plan-side').innerText.indexOf('GSD') >= 0", 5)
    # two extra waypoints
    p.click("[data-tool=wp]")
    p.mouse.click(cx - 150, cy + 60)
    p.mouse.click(cx - 150, cy - 60)
    p.click("[data-tool=wp]")
    n = p.evaluate("() => GCS.views.plan.expanded().length")
    assert n > 6
    shot(p, "03_plan_1280")
    p.click("text=Upload")
    p.click(".modal-actions .btn.primary")
    assert wait(p, "GCS.toastLog.some(t => /Mission upload/.test(t.title))", 30), toast_text(p)
    assert "Mission upload: accepted by vehicle" in toast_text(p)
    assert wait(p, "GCS.vehicle.mission.onVehicle[0] && GCS.vehicle.mission.onVehicle[0].length === %d" % n, 10)


def test_fly_takeoff_with_slide_confirm(ui):
    p = ui["page"]
    p.goto(ui["base"] + "#fly")
    p.wait_for_selector(".fly-actions")
    p.click(".fly-actions >> text=Takeoff")
    p.fill(".slide-panel input", "8")
    slide(p)
    assert wait(p, "GCS.vehicle.s.armed && GCS.vehicle.s.rel_alt > 6", 45), (
        p.evaluate("() => [GCS.vehicle.s.armed, GCS.vehicle.s.rel_alt, GCS.vehicle.s.mode]"), toast_text(p),
        p.evaluate("() => GCS.vehicle.messages.slice(-6).map(m => m.text)"))
    assert wait(p, "document.querySelector('#tb-armed').innerText.indexOf('ARMED') >= 0", 5)
    shot(p, "04_fly_airborne")
    p.click(".fly-actions >> text=Land")
    slide(p)
    assert wait(p, "GCS.vehicle.s.mode === 'Land'", 5)
    assert wait(p, "GCS.vehicle.s.armed === false", 90)


def test_analyze_inspector_and_links(ui):
    p = ui["page"]
    p.goto(ui["base"] + "#analyze")
    assert wait(p, "document.querySelector('.inspector') && document.querySelector('.inspector').innerText.indexOf('HEARTBEAT') >= 0", 10)
    p.click("text=HEARTBEAT")
    assert wait(p, "document.querySelector('.inspector .detail').innerText.indexOf('custom_mode') >= 0", 5)
    p.click(".tabs >> text=Link statistics")
    assert wait(p, "document.querySelectorAll('.view-analyze .card').length === 2", 5)
    assert "PRIMARY" in p.inner_text(".view-analyze")
    shot(p, "05_analyze_links")


def test_setup_tabs_render(ui):
    p = ui["page"]
    for tab in ("Summary", "Calibration", "Radio", "Flight modes", "Power", "Safety", "Motors", "Sensors", "Outputs"):
        p.goto(ui["base"] + "#setup")
        p.click(".tabs >> text=" + tab)
        time.sleep(0.8)
        if tab == "Safety":
            assert wait(p, "document.querySelector('.view-setup').innerText.indexOf('RC loss') >= 0", 20)
            shot(p, "06_setup_safety")
        if tab == "Summary":
            assert "Sensor health" in p.inner_text(".view-setup")


def test_small_screen_layout(ui):
    """H12-class viewport: everything reachable, nothing overlapping the action buttons."""
    p = ui["page"]
    p.set_viewport_size({"width": 640, "height": 360})
    for v in ("fly", "plan", "params", "setup", "settings"):
        p.goto(ui["base"] + "#" + v)
        time.sleep(1.2)
        shot(p, "07_small_" + v)
    p.goto(ui["base"] + "#fly")
    time.sleep(1)
    overlap = p.evaluate("""() => {
      const hud = document.querySelector('.fly-hud').getBoundingClientRect();
      return [...document.querySelectorAll('.fly-actions .btn')].some(b => { const r = b.getBoundingClientRect();
        return !(r.right <= hud.left || r.left >= hud.right || r.bottom <= hud.top || r.top >= hud.bottom); }); }""")
    assert not overlap
    last = p.evaluate("() => { const b = [...document.querySelectorAll('.fly-actions .btn')].pop().getBoundingClientRect(); return b.bottom; }")
    assert last <= 360, f"action buttons run off screen ({last}px)"
    p.set_viewport_size({"width": 1280, "height": 720})


def test_no_browser_errors(ui):
    errs = [e for e in ui["errors"] if "WebSocket" not in e and "ERR_CONNECTION_REFUSED" not in e]
    assert not errs, errs
