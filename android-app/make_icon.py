"""Draws the app icon (192 px PNG): two signal arcs (Wi-Fi + radio) over a drone arrow."""
import os
import sys

from PIL import Image, ImageDraw

out = sys.argv[1]
S = 192
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
d.rounded_rectangle([8, 8, S - 8, S - 8], radius=40, fill=(11, 15, 20, 255), outline=(46, 166, 255, 255), width=6)
# left arcs: Wi-Fi (blue); right arcs: radio (purple)
for r, w in ((34, 8), (56, 8)):
    d.arc([S / 2 - r - 26, 70 - r, S / 2 + r - 26, 70 + r], 200, 260, fill=(46, 166, 255, 255), width=w)
    d.arc([S / 2 - r + 26, 70 - r, S / 2 + r + 26, 70 + r], 280, 340, fill=(197, 140, 255, 255), width=w)
# drone arrow
d.polygon([(S / 2, 70), (S / 2 + 34, 156), (S / 2, 136), (S / 2 - 34, 156)], fill=(255, 211, 61, 255), outline=(0, 0, 0, 255))
os.makedirs(os.path.dirname(out), exist_ok=True)
img.save(out)
