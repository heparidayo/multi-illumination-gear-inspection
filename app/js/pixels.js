// 사진 픽셀을 모델 입력으로 바꾸고, 모델 출력을 점수와 위치로 바꾼다. 모두 순수 함수.
// 학습 때 쓴 Pillow/OpenCV와 숫자가 같아야 하므로 float32 반올림(Math.fround) 순서까지 맞췄다.
const f32 = Math.fround;

// Pillow convert('L')
export function toGray(rgba, width, height) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      rgba?.length !== width * height * 4) {
    throw new RangeError('사진 크기와 픽셀 수가 맞지 않습니다.');
  }
  const gray = new Uint8Array(width * height);
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
    gray[i] = (19595 * rgba[j] + 38470 * rgba[j + 1] + 7471 * rgba[j + 2] + 32768) >> 16;
  }
  return gray;
}

// cvRound: 반올림, 동점은 짝수
function roundEven(v) {
  const down = Math.floor(v), rest = v - down;
  if (rest !== 0.5) return rest > 0.5 ? down + 1 : down;
  return down & 1 ? down + 1 : down;
}

// OpenCV computeResizeAreaTab: 출력 한 칸이 덮는 입력 칸과 가중치
function areaTable(size, out) {
  const scale = size / out;
  return Array.from({ length: out }, (_, d) => {
    const from = d * scale, to = from + scale, cell = Math.min(scale, size - from);
    const last = Math.min(Math.floor(to), size - 1), first = Math.min(Math.ceil(from), last);
    const index = [], weight = [];
    if (first - from > 1e-3) { index.push(first - 1); weight.push(f32((first - from) / cell)); }
    for (let s = first; s < last; s++) { index.push(s); weight.push(f32(1 / cell)); }
    if (to - last > 1e-3) { index.push(last); weight.push(f32(Math.min(to - last, 1, cell) / cell)); }
    return { index, weight };
  });
}

function shrinkArea(gray, width, height, out) {
  const xs = areaTable(width, out), ys = areaTable(height, out);
  const result = new Uint8Array(out * out), row = new Float32Array(out), sum = new Float32Array(out);
  for (let y = 0; y < out; y++) {
    sum.fill(0);
    const { index, weight } = ys[y];
    for (let k = 0; k < index.length; k++) {
      const base = index[k] * width, beta = weight[k];
      for (let x = 0; x < out; x++) {
        const cell = xs[x];
        let v = 0;
        for (let i = 0; i < cell.index.length; i++) v = f32(v + f32(gray[base + cell.index[i]] * cell.weight[i]));
        row[x] = v;
      }
      for (let x = 0; x < out; x++) sum[x] = f32(sum[x] + f32(beta * row[x]));
    }
    for (let x = 0; x < out; x++) result[y * out + x] = roundEven(sum[x]);
  }
  return result;
}

// 512→256처럼 정확히 정수배일 때 OpenCV가 쓰는 별도 경로
function shrinkInteger(gray, width, height, out) {
  const kx = width / out, ky = height / out, scale = f32(1 / (kx * ky));
  const result = new Uint8Array(out * out);
  for (let y = 0; y < out; y++) for (let x = 0; x < out; x++) {
    let sum = 0;
    for (let j = 0; j < ky; j++) for (let i = 0; i < kx; i++) sum += gray[(y * ky + j) * width + x * kx + i];
    result[y * out + x] = kx === 2 && ky === 2 ? (sum + 2) >> 2 : roundEven(f32(sum * scale));
  }
  return result;
}

// 512보다 작은 사진을 키울 때. OpenCV는 INTER_AREA 확대를 정수 계수 선형 보간으로 처리한다.
function enlargeTable(size, out) {
  const scale = size / out, inverse = out / size;
  return Array.from({ length: out }, (_, d) => {
    let s = Math.floor(d * scale);
    let f = f32((d + 1) - (s + 1) * inverse);
    f = f <= 0 ? 0 : f32(f - Math.floor(f));
    if (s >= size - 1) { s = size - 1; f = 0; }
    return [s, Math.min(s + 1, size - 1), roundEven(f32(f32(1 - f) * 2048)), roundEven(f32(f * 2048))];
  });
}

function enlarge(gray, width, height, out) {
  const xs = enlargeTable(width, out), ys = enlargeTable(height, out), result = new Uint8Array(out * out);
  for (let y = 0; y < out; y++) {
    const [y0, y1, b0, b1] = ys[y];
    for (let x = 0; x < out; x++) {
      const [x0, x1, a0, a1] = xs[x];
      const top = gray[y0 * width + x0] * a0 + gray[y0 * width + x1] * a1;
      const bottom = gray[y1 * width + x0] * a0 + gray[y1 * width + x1] * a1;
      result[y * out + x] = (((b0 * (top >> 4)) >> 16) + ((b1 * (bottom >> 4)) >> 16) + 2) >> 2;
    }
  }
  return result;
}

// cv2.resize(gray, (out, out), interpolation=cv2.INTER_AREA)
export function resizeArea(gray, width, height, out) {
  if (gray?.length !== width * height || !Number.isSafeInteger(out) || out < 1) {
    throw new RangeError('사진 크기와 픽셀 수가 맞지 않습니다.');
  }
  if (width === out && height === out) return Uint8Array.from(gray);
  if (width < out || height < out) return enlarge(gray, width, height, out);
  if (width % out === 0 && height % out === 0) return shrinkInteger(gray, width, height, out);
  return shrinkArea(gray, width, height, out);
}

// cv2.resize(map, (512, 512), interpolation=cv2.INTER_LINEAR)
export function upscale256to512(map) {
  const n = 256, out = 512;
  if (map?.length !== n * n) throw new RangeError('히트맵 크기가 256×256이 아닙니다.');
  const wide = new Float32Array(n * out), result = new Float32Array(out * out);
  // 출력 d의 중심은 입력 좌표 (d + 0.5) / 2 - 0.5. 가중치는 항상 0.75와 0.25이고 가장자리는 그대로 둔다.
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const v = map[y * n + x], left = map[y * n + Math.max(0, x - 1)], right = map[y * n + Math.min(n - 1, x + 1)];
    wide[y * out + 2 * x] = f32(left * 0.25) + f32(v * 0.75);
    wide[y * out + 2 * x + 1] = f32(v * 0.75) + f32(right * 0.25);
  }
  for (let y = 0; y < n; y++) {
    const above = Math.max(0, y - 1) * out, here = y * out, below = Math.min(n - 1, y + 1) * out;
    for (let x = 0; x < out; x++) {
      const v = f32(wide[here + x] * 0.75);
      result[2 * y * out + x] = f32(wide[above + x] * 0.25) + v;
      result[(2 * y + 1) * out + x] = v + f32(wide[below + x] * 0.25);
    }
  }
  return result;
}

// --- 모델 입력과 출력 ---

const MEAN = [0.485, 0.456, 0.406].map(f32), STD = [0.229, 0.224, 0.225].map(f32);

// ResNet-18 입력: float32[1,3,224,224], ImageNet 정규화
export function resnetInput(gray512) {
  const small = resizeArea(gray512, 512, 512, 224), n = small.length, input = new Float32Array(3 * n);
  for (let c = 0; c < 3; c++) for (let i = 0; i < n; i++) {
    input[c * n + i] = f32(f32(small[i] / 255) - MEAN[c]) / STD[c];
  }
  return input;
}

// U-Net 입력: float32[1,1,256,256], 0~1
export function unetInput(gray512) {
  return Float32Array.from(resizeArea(gray512, 512, 512, 256), v => v / 255);
}

export function sigmoid(logits) {
  return Float32Array.from(logits, v => 1 / (1 + Math.exp(-v)));
}

// 가장 높은 k칸의 평균 (float32)
export function topMean(map, k) {
  if (!(k >= 1 && k <= map.length)) throw new RangeError('평균 낼 칸 수가 잘못되었습니다.');
  const sorted = Float32Array.from(map).sort();
  let sum = 0;
  for (let i = sorted.length - k; i < sorted.length; i++) sum += sorted[i];
  return f32(sum / k);
}

// 히트맵을 512×512로 키운 뒤 최댓값의 좌표. 동점이면 행 우선 첫 번째
export function peakOf(map) {
  const large = upscale256to512(map);
  let best = 0;
  for (let i = 1; i < large.length; i++) if (large[i] > large[best]) best = i;
  return { x: best % 512, y: best >> 9 };
}
