"""Browser compatibility for the Skydroid H12 (Android 8.1, Chrome 66) and offline use."""
import os
import re
import shutil
import subprocess

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, "web")


def js_files(include_generated=True):
    out = []
    for d, _, fs in os.walk(os.path.join(WEB, "js")):
        for f in fs:
            if f.endswith(".js") and (include_generated or f != "defs.js"):
                out.append(os.path.join(d, f))
    return sorted(out)


@pytest.mark.skipif(shutil.which("npx") is None, reason="node/npx not installed")
@pytest.mark.parametrize("path", js_files(), ids=lambda p: os.path.relpath(p, WEB))
def test_parses_as_es2018(path):
    r = subprocess.run(["npx", "--yes", "acorn@8.12.1", "--ecma2018", "--silent", path], capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr


BANNED = {
    r"\?\.(?!\d)": "optional chaining (Chrome 80)", r"\?\?": "nullish coalescing (Chrome 80)",
    r"\.flat\(|\.flatMap\(": "Array.flat (Chrome 69)", r"Object\.fromEntries": "Object.fromEntries (Chrome 73)",
    r"\.replaceAll\(": "replaceAll (Chrome 85)", r"\bglobalThis\b": "globalThis (Chrome 71)",
    r"\.matchAll\(": "matchAll (Chrome 73)", r"\bBigInt\b|\d+n\b": "BigInt (Chrome 67)",
    r"structuredClone": "structuredClone (Chrome 98)", r"\.at\(-?\d": "Array.at (Chrome 92)",
    r"Promise\.allSettled|Promise\.any": "Promise.allSettled/any (Chrome 76/85)",
    r"DecompressionStream|CompressionStream": "Compression streams (Chrome 80)",
    r"\.toSorted\(|\.findLast\(": "ES2023 array methods",
    r"^\s*(import|export)\s": "ES modules (classic scripts are used)",
}


@pytest.mark.parametrize("path", js_files(include_generated=False), ids=lambda p: os.path.relpath(p, WEB))
def test_no_post_chrome66_apis(path):
    src = open(path).read()
    code = re.sub(r"'(?:\\.|[^'\\\n])*'|\"(?:\\.|[^\"\\\n])*\"", "''", src)
    code = re.sub(r"/\*.*?\*/|//[^\n]*", "", code, flags=re.S)
    code = re.sub(r"/(?:\\.|[^/\\\n])+/[gimuy]*", "/r/", code)        # regex literals
    for pat, why in BANNED.items():
        m = re.search(pat, code, flags=re.M)
        assert not m, f"{why}: ...{code[max(0, m.start() - 40):m.end() + 40]}..."


def test_css_chrome66():
    css = re.sub(r"/\*.*?\*/", "", open(os.path.join(WEB, "css", "app.css")).read(), flags=re.S)
    assert not re.search(r"(?<![-\w])gap\s*:", css), "flexbox gap needs Chrome 84 (use grid-gap / margins)"
    for bad in ("inset:", "aspect-ratio", ":is(", ":where(", ":focus-visible", ":has("):
        assert bad not in css, bad


def test_offline_assets():
    html = open(os.path.join(WEB, "index.html")).read()
    for ref in re.findall(r"(?:src|href)=\"([^\"]+)\"", html):
        if ref.startswith(("#", "data:")):
            continue
        assert not ref.startswith("http"), f"external resource {ref}"
        assert os.path.exists(os.path.join(WEB, ref)), f"missing {ref}"
    for p in js_files(include_generated=False):
        assert not re.search(r"https?://(?!\{|'\s*\+|www\.w3\.org)", open(p).read().replace("http://' + ", "")), p
