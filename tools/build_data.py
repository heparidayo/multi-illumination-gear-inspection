"""CSEM-MISD Gear 원본에서 앱용 사진, 마스크, gears.json을 만든다.

python -I -X utf8 build_data.py <raw/Gear 폴더> <golden.json> <app/data 폴더>

사진과 마스크는 원본 PNG 바이트를 그대로 복사한다(CC BY-NC-ND). 다시 저장하지 않는다.
"""
import argparse
import hashlib
import json
import pathlib
import sys

import numpy as np
from PIL import Image

LIGHTS = ["501", "503", "505", "507", "509", "511"]
EXAMPLES = {
    "028": "발표 자료 028번",
    "048": "발표 자료 048번",
    "defect_005": "첫 사진에서 끝나는 예",
    "060": "발표 자료 060번",
}
# _mask는 흠집 위치, _segmentation은 기어 전체 영역이다. 흠집 위치만 쓴다.
MASK_NAME = "gear_{id}_mask.png"


def reference(gear_id):
    """데이터셋 번호. 검사자가 판정을 저장한 뒤에만 화면에 나온다. defect_005는 C-05로 바꾼다."""
    if gear_id.startswith("defect_"):
        return f"C-{int(gear_id.removeprefix('defect_')):02d}"
    return gear_id


def longest_run(values):
    best = run = 0
    previous = object()
    for value in values:
        run = run + 1 if value == previous else 1
        previous = value
        best = max(best, run)
    return best


def fixed_order(truth):
    """예시 4개 뒤에 나머지를 해시 순서로 둔다. 입력이 같으면 결과도 늘 같다.

    같은 정답이 4개 이상 이어지거나 앞·뒤 절반의 불량 수가 2개 이상 차이 나면 다음 씨앗을 쓴다.
    번갈아 놓으면 다음 정답을 짐작할 수 있으므로 일부러 번갈아 놓지 않는다.
    """
    rest = [g for g in truth if g not in EXAMPLES]
    for seed in range(100000):
        order = sorted(rest, key=lambda g: hashlib.sha256(f"{seed}:{g}".encode()).hexdigest())
        answers = [truth[g] == "defect" for g in order]
        half = len(answers) // 2
        if longest_run(answers) <= 3 and abs(sum(answers[:half]) - sum(answers[half:])) <= 1:
            return list(EXAMPLES) + order
    raise SystemExit("순서를 정하지 못했습니다")


def read_png(path):
    data = path.read_bytes()
    with Image.open(path) as image:
        image.load()
        if image.format != "PNG" or image.size != (512, 512):
            raise SystemExit(f"512x512 PNG가 아닙니다: {path} {image.format} {image.size}")
        return data, np.asarray(image)


def copy_bytes(data, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)
    if target.read_bytes() != data:
        raise SystemExit(f"복사 결과가 원본과 다릅니다: {target}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("raw", type=pathlib.Path)
    parser.add_argument("golden", type=pathlib.Path)
    parser.add_argument("out", type=pathlib.Path)
    args = parser.parse_args()

    golden = json.loads(args.golden.read_text(encoding="utf-8"))
    truth = {g["gear_id"]: g["truth"] for g in golden["gears"]}
    test = args.raw / "Test"

    # 하나라도 없으면 아무것도 쓰지 않고 멈춘다.
    missing = [str(p) for g in truth for light in LIGHTS
               if not (p := test / g / f"gear_{g}_{light}.png").is_file()]
    if missing:
        raise SystemExit("원본 사진이 없습니다:\n" + "\n".join(missing))

    gears = []
    # 화면 이름은 목록 순번이다. 데이터셋 번호는 154번 이상과 defect_ 가 모두 불량이라 정답을 짐작하게 한다.
    for number, gear_id in enumerate(fixed_order(truth), 1):
        photos = {}
        for light in LIGHTS:
            data, _ = read_png(test / gear_id / f"gear_{gear_id}_{light}.png")
            relative = f"photos/{gear_id}/{light}.png"
            copy_bytes(data, args.out / relative)
            photos[light] = f"data/{relative}"
        mask = None
        source = test / gear_id / MASK_NAME.format(id=gear_id)
        if source.is_file():
            data, _ = read_png(source)
            copy_bytes(data, args.out / f"masks/{gear_id}.png")
            mask = f"data/masks/{gear_id}.png"
        gears.append({"id": gear_id, "label": f"{number:02d}", "ref": reference(gear_id), "truth": truth[gear_id],
                      "example": EXAMPLES.get(gear_id), "photos": photos, "mask": mask})

    document = {"dataset": "CSEM-MISD Gear v0.2.0", "license": "CC BY-NC-ND 4.0",
                "doi": "10.5281/zenodo.7410513", "gears": gears}
    (args.out / "gears.json").write_text(
        json.dumps(document, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
    print(f"기어 {len(gears)}, 사진 {sum(len(g['photos']) for g in gears)}, "
          f"마스크 {sum(g['mask'] is not None for g in gears)}")


if __name__ == "__main__":
    sys.exit(main())
