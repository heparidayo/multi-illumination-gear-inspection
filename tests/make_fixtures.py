"""Prepare local test inputs from the app's photographs.

Run from the repository root: python -I -X utf8 tests/make_fixtures.py

rgba/<name>.bin  raw 512x512 RGBA of each demo photo (decoded by Pillow, not converted to gray)
resize.json      small cv2.resize references for pixels.js
"""
import base64
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

TESTS = Path(__file__).resolve().parent
PHOTOS = TESTS.parent / "app" / "data" / "photos"
OUT = TESTS / ".fixtures"


def b64(a):
    return base64.b64encode(np.ascontiguousarray(a).tobytes()).decode()


def main():
    (OUT / "rgba").mkdir(parents=True, exist_ok=True)
    golden = json.loads((TESTS / "golden.json").read_text(encoding="utf-8"))
    count = 0
    for gear in golden["gears"]:
        for view in gear["views"]:
            name = f"{gear['gear_id']}-{view['light']}"
            with Image.open(PHOTOS / gear["gear_id"] / f"{view['light']}.png") as image:
                assert image.size == (512, 512)
                (OUT / "rgba" / f"{name}.bin").write_bytes(image.convert("RGBA").tobytes())
            count += 1
    rng = np.random.default_rng(7)
    area = []
    for w, h, out in [(512, 512, 224), (512, 512, 256), (1024, 1024, 512), (1536, 1536, 512), (1000, 1000, 512),
                      (700, 900, 512), (300, 300, 512), (256, 256, 512), (511, 511, 512), (512, 512, 512)]:
        src = rng.integers(0, 256, (h, w), np.uint8)
        area.append(dict(w=w, h=h, out=out, src=b64(src),
                         want=b64(cv2.resize(src, (out, out), interpolation=cv2.INTER_AREA))))
    heat = rng.random((256, 256), np.float32)
    big = cv2.resize(heat, (512, 512), interpolation=cv2.INTER_LINEAR)
    y, x = np.unravel_index(big.argmax(), big.shape)
    linear = dict(src=b64(heat), want=b64(big), peak=dict(x=int(x), y=int(y)))
    rgb = rng.integers(0, 256, (64, 64, 3), np.uint8)
    image = Image.fromarray(rgb)
    gray = dict(src=b64(np.asarray(image.convert("RGBA"))), want=b64(np.asarray(image.convert("L"))))
    (OUT / "resize.json").write_text(json.dumps(dict(area=area, linear=linear, gray=gray)))
    print(count, "photos written to", OUT)


if __name__ == "__main__":
    main()
