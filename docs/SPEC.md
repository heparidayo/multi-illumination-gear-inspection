# 다중 조명 기반 금속 기어 결함 검사 · 구현 명세

과제 1-1 "AI 외관검사 판정 보류 및 작업자 재검토 도구". 12월 29일 전시장 노트북에서 인터넷 없이 돌아가는 화면이다.

## 1. 화면 설계

발표 시연과 작업자 검토를 위해 다음 요구사항을 반영했다.

| 지적 | 구현 |
| --- | --- |
| 샘플을 눌러도 "보류"만 나오고 무엇을 봤는지 모르겠다 | AI가 의심한 위치를 히트맵과 표시로 보여 주고 판정 이유를 한 문장으로 쓴다 |
| 사진 2를 바꿔도 아무것도 안 변한다 | 사진을 바꾸면 히트맵, 위치, 거리, 같은 위치 여부가 바로 바뀐다 |
| 합성 기어로 시연한다 | 실제 CSEM-MISD 시험 기어 38개를 쓴다 |
| 현장 재검토·블라인드 연습·검사 분석 탭의 관계를 모르겠다 | 화면 하나로 합친다. 블라인드 연습과 분석 탭은 없다 |
| 발표 자료의 파이프라인과 웹이 다르다 | 발표 자료의 ResNet-18 → U-Net → 25.6px 비교를 그대로 실행한다 |
| 위치 지도, 전체 점수라는 말을 모르겠다 | "히트맵", "컨피던스"로 쓴다 |
| HTML로 조작한 목업이면 안 된다 | 저장된 결과를 보여 주지 않는다. 누를 때마다 모델을 실행한다 |

## 2. 판정 규칙 (바꾸지 말 것)

상수는 `app/js/pipeline.js`의 `RULES` 한 곳에만 둔다.

1. 첫 사진(조명 501)을 ResNet-18에 넣는다. 점수 ≥ `0.5460534691810608` 이면 **불량**, 끝. (`first-photo`)
2. 미만이면 조명 501 → 503 → 505 → 507 → 509 → 511 순서로 한 장씩 U-Net에 넣는다.
   - 장별 점수 = 256×256 히트맵(sigmoid 후)에서 가장 높은 32칸의 평균
   - 의심 위치 = 히트맵을 512×512로 키운 뒤(bilinear, half-pixel, cv2.INTER_LINEAR와 동일) 최댓값의 좌표. 동점이면 행 우선 첫 번째
   - 점수 ≥ `0.42351341247558594` 이면 경보. 첫 경보에서 멈춘다
3. 경보가 나면 그 사진의 의심 위치와 **앞선 모든 사진**의 의심 위치 사이 거리 중 최솟값을 구한다.
   - ≤ 25.6px → **불량** (`same-spot`)
   - 초과 → **정상 유지** (`different-spot`)
   - 앞선 사진이 없음 → **정상 유지** (`single-alert`)
4. 끝까지 경보가 없으면 **정상** (`no-alert`)
5. 보류(사람 확인 필요)는 AI 판정과 별개다. **첫 사진**이 화질 기준에 걸리면 `hold = true`. AI 의견은 그대로 함께 보여 준다.
6. 사진에서 기어를 찾지 못하면 판정하지 않는다. `verdict = null`, `path = 'no-gear'`, `hold = true`. 둥근 영역을 찾아도 기어 이가 없으면 기어를 찾지 못한 것으로 본다. 가장자리 원을 따라 밝기가 60번(이 60개) 고르게 반복되는지로 확인하며, 기준값은 `quality.js`의 `TEETH`에 둔다.

### 전처리 (숫자가 달라지는 지점)

- 흑백: `(19595*R + 38470*G + 7471*B + 32768) >> 16` (Pillow `convert('L')`). 컬러 원본이 섞여 있다.
- 크기 변경: **cv2.INTER_AREA**, uint8 결과. 512→256은 2×2 평균 `(a+b+c+d+2)>>2`. 512→224는 면적 가중 평균 후 반올림(동점은 짝수).
- ResNet-18: 224×224, `/255`, 3채널 복제, ImageNet 정규화. 출력 1개에 sigmoid.
- U-Net(smp Unet, resnet18 encoder, in_channels=1, classes=1): 256×256, `/255`만. 출력에 sigmoid.
- 화질 기준과 기어 형태 검사는 [quality.js](../app/js/quality.js)에 구현되어 있다.

### 합격 기준

`tests/golden.json`과 비교한다. 사진 155장의 점수 오차 ≤ 1e-4, 의심 위치 전부 일치, 38개의 `verdict`·`path`·`photos_used`·`hold` 전부 일치. 합계는 사진 119장, 정답 일치 37/38, 오탐 0, 누락 1(060번), 보류 27.
기준에 못 미치면 golden이나 허용 오차를 고치지 말고 보고한다.

## 3. 파일과 계약

```
multi-illumination-gear-inspection/
  START.cmd                 더블클릭 실행
  app/
    index.html
    css/app.css
    fonts/PretendardVariable.woff2
    js/pixels.js            toGray, resizeArea, upscale256to512
    js/quality.js           assessQuality
    js/pipeline.js          RULES, inspect, comparePeaks   (DOM·네트워크 없음)
    js/engine.worker.js     onnxruntime-web 실행
    js/engine.js            createEngine (메인 스레드 쪽)
    js/store.js             검사자 판정 기록, CSV
    js/app.js, js/viewer.js 화면
    vendor/ort/             onnxruntime-web 실행 파일 (CDN 금지)
    models/resnet18.onnx, models/unet.onnx
    data/gears.json, data/photos/<gear_id>/<light>.png, data/masks/<gear_id>.png
  tools/                    serve.ps1, export_onnx.py, build_data.py
  tests/                    golden.json, *.test.mjs, e2e
  docs/
```

빌드 도구와 프레임워크를 쓰지 않는다. 브라우저가 ES 모듈을 바로 읽는다. 팀원이 파일을 열어 고치고 새로고침하면 반영된다.

```js
// pixels.js — 모두 순수 함수
toGray(rgba, width, height) -> Uint8Array
resizeArea(gray, width, height, out) -> Uint8Array(out*out)
upscale256to512(map) -> Float32Array(512*512)

// quality.js
assessQuality(gray512, light) -> { roi_ok, p05, p50, p95, contrast, hold,
                                   reasons: [{ code: 'glare'|'dark'|'contrast'|'no-gear', text }] }
// text: glare "빛 반사가 강합니다" / dark "사진이 어둡습니다" / contrast "명암 차이가 약합니다" / no-gear "기어를 찾지 못했습니다"

// engine.js
createEngine({ onStatus }) -> Promise<engine>
//   onStatus({ phase: 'download'|'compile'|'ready'|'error', loaded, total, message })
engine.resnet(gray512) -> Promise<{ score, ms }>
engine.unet(gray512)   -> Promise<{ score, peak: {x, y}, map: Float32Array(65536), ms }>
//   gray512: Uint8Array(512*512). 호출자가 계속 쓰므로 transfer하지 않는다.

// pipeline.js
RULES = { lights: ['501','503','505','507','509','511'], resnetCut, unetCut, topK: 32, radius: 25.6 }
comparePeaks(a, b) -> { distance, same }
inspect(photos, engine, onStep) -> Promise<Result>
//   photos: [{ light, load: async () => gray512 }]   첫 항목이 첫 사진. 필요할 때만 load()를 부른다.
//   onStep: { type:'quality', quality } | { type:'first', first } | { type:'view', view, index }
//         | { type:'compare', compare } | { type:'done', result }
Result = {
  verdict: 'defect'|'normal'|null,
  path: 'first-photo'|'same-spot'|'different-spot'|'single-alert'|'no-alert'|'no-gear',
  hold: boolean, quality,
  first: { light, score, cut, ms } | null,
  views: [{ light, score, cut, alert, peak, map, ms }],      // U-Net이 실제로 본 사진만
  compare: null | { alertLight, nearestLight, distance, radius, same, all: [{ light, distance }] },
  photosUsed, ms
}
```

`data/gears.json`

```json
{ "dataset": "CSEM-MISD Gear v0.2.0", "license": "CC BY-NC-ND 4.0", "doi": "10.5281/zenodo.7410513",
  "gears": [ { "id": "028", "label": "01", "ref": "028", "truth": "defect", "example": "발표 자료 028번",
               "photos": { "501": "data/photos/028/501.png" }, "mask": "data/masks/028.png" } ] }
```

- `label`은 화면에 보이는 이름이며 목록 순번 `01`~`38`이다. 데이터셋 번호는 154번 이상과 `defect_`가 모두 불량이라 정답을 짐작하게 하므로 쓰지 않는다.
- `ref`는 데이터셋 번호다(`defect_005`는 `C-05`). 판정을 저장한 뒤 정답과 함께만 보여 준다. 화면, CSV, 접근성 문구 어디에도 `defect_`가 보이면 안 된다.
- `example`은 예시 4개에만 있고 결과를 미리 말하지 않는다: `028` "발표 자료 028번", `048` "발표 자료 048번", `defect_005` "첫 사진에서 끝나는 예", `060` "발표 자료 060번".
- 화면의 사진은 AI에 들어가는 것과 같은 흑백(`toGray`)으로 그린다. 컬러 원본은 전부 불량이라 색으로 정답이 드러난다.
- 순서는 예시 4개를 앞에 두고, 나머지는 정답이 몰리지 않게 섞되 항상 같은 순서로 둔다.
- 사진은 원본 PNG 바이트 그대로 복사한다(라이선스 ND). 다시 저장하지 않는다.

## 4. 화면

- 첫 화면에서 예시 네 개 중 하나를 누르면 검사한다. 다른 기어는 `기어 목록`에서 선택한다. 각 버튼은 저장된 점수 대신 로컬 모델을 실행한다.
- 위치를 비교한 경우 왼쪽에 경보 사진, 오른쪽에 의심 위치가 가장 가까운 앞 사진을 표시한다. 히트맵과 십자 표시는 함께 끄고 켠다. 두 사진의 확대와 이동은 동기화한다. 조명을 수동으로 바꿔도 기존 판정은 유지한다.
- 첫 사진에서 불량 판정을 마치면 해당 사진만 보여 준다. 여섯 장 모두 경보가 없으면 첫 두 장을 보여 주고 위치 비교를 생략했다고 표시한다.
- 오른쪽에 AI 의견과 근거를 표시한다. 화질 때문에 확인이 필요한 경우에는 해당 이유를 따로 적는다. `판정 과정 보기`에서 ResNet-18, U-Net의 컨피던스와 기준, 의심 위치의 거리를 확인한다.
- 검사자는 정상, 불량, 판단 보류 중 하나를 골라 저장한다. 시험 기어의 정답은 저장 후 공개한다. 녹색 마스크는 판정을 저장하거나 기어를 열 때마다 꺼진다. 저장 후 `실제 흠집`을 누르면 마스크를 켜고 끌 수 있다. 히트맵과 마스크를 함께 켜면 AI 의심 위치에서 실제 흠집까지의 거리를 표시한다. 첫 판정과 이후 수정은 기록에서 구분한다.
- 단축키는 `1` 정상, `2` 불량, `3` 판단 보류, `Enter` 저장 또는 저장 후 다음 기어, `H` 히트맵이다. 입력 칸과 대화상자에서는 동작하지 않는다.
- 전체 검사가 끝나면 기어 목록의 합계를 연다. AI가 확인을 요청한 총수와 사람이 아직 확인하지 않은 수를 구분한다. 시험 기어 집계에는 사용자가 넣은 사진을 제외한다.
- 검사 기록은 브라우저에 저장하며 CSV로 내려받을 수 있다. 기존 CSV 형식의 이유 열은 새 기록에서 비워 둔다. 기록은 `새로 시작`에서 삭제한다.
- 사진 넣기는 정사각형 사진 1~6장을 받는다. 파일 이름에 조명 번호가 있으면 찾아서 배정하며, 없으면 순서대로 정한다. 같은 기어 사진만 넣어야 한다.

## 5. 실행

- `START.cmd` 더블클릭 → Windows에 기본으로 있는 PowerShell 5.1로 `tools/serve.ps1` 실행 → 기본 브라우저가 열림. Python, Node, 관리자 권한, 인터넷이 필요 없다.
- `127.0.0.1`에만 연결한다. 포트 3817, 쓰고 있으면 다음 번호.
- `app/` 밖의 파일을 내주지 않는다. `.wasm`, `.mjs`, `.onnx` MIME과 `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`를 보낸다.
- CSP `connect-src 'self'`로 외부 전송을 막는다.

## 6. 히트맵을 어떻게 말할 것인가

시험 기어의 정답 마스크를 기준으로 거리를 측정했다.

- 불량 기어 19개를 U-Net이 본 62장 중 의심 위치가 실제 흠집 위에 있던 것은 1장, 25.6px 안은 13장(21.0%)이다. 기어 위 아무 곳이나 찍어도 18.9%가 나온다.
- 028번에서 반복된 위치는 실제 흠집에서 약 45px 떨어져 있다. 불량이라는 판정은 맞았지만 그 흠집을 찾은 것은 아니다.
- 155장 중 110장(71%)의 의심 위치가 기어 축 바로 위와 아래 두 곳에 몰려 있다. 정상 기어에서도 같다.

그래서 화면과 문서에서 "흠집 위치", "결함 위치를 찾았다"고 쓰지 않는다. "AI가 의심한 위치"라고만 쓰고, 판정을 저장한 뒤 실제 흠집 위치와 직접 비교할 수 있게 한다.
