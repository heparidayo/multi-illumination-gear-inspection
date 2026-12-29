import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toGray, resizeArea, upscale256to512, topMean, peakOf, sigmoid } from '../app/js/pixels.js';
import { assessQuality } from '../app/js/quality.js';

const fixtures = JSON.parse(readFileSync(new URL('./.fixtures/resize.json', import.meta.url)));
const bytes = s => new Uint8Array(Buffer.from(s, 'base64'));
const floats = s => new Float32Array(bytes(s).buffer);
const worst = (a, b) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);

test('toGray matches Pillow convert("L")', () => {
  assert.deepEqual(toGray(bytes(fixtures.gray.src), 64, 64), bytes(fixtures.gray.want));
  assert.throws(() => toGray(new Uint8Array(3), 1, 1), RangeError);
});

for (const { w, h, out, src, want } of fixtures.area) {
  test(`resizeArea ${w}x${h} -> ${out} matches cv2.INTER_AREA`, () => {
    const got = resizeArea(bytes(src), w, h, out), ref = bytes(want);
    const wrong = got.reduce((n, v, i) => n + (v !== ref[i]), 0);
    assert.equal(wrong, 0, `${wrong} pixels differ, worst ${worst(got, ref)}`);
  });
}

test('upscale256to512 and peakOf match cv2.INTER_LINEAR', () => {
  const heat = floats(fixtures.linear.src);
  assert.ok(worst(upscale256to512(heat), floats(fixtures.linear.want)) <= 1.2e-7);
  assert.deepEqual(peakOf(heat), fixtures.linear.peak);
});

test('peakOf picks the first pixel in row order on ties', () => {
  assert.deepEqual(peakOf(new Float32Array(65536).fill(0.5)), { x: 0, y: 0 });
  const map = new Float32Array(65536);
  map[200 * 256 + 10] = map[100 * 256 + 50] = 1;
  assert.deepEqual(peakOf(map), { x: 100, y: 200 });
});

test('topMean averages only the highest cells and sigmoid is standard', () => {
  const map = new Float32Array(65536);
  for (let i = 0; i < 32; i++) map[i * 1000] = i < 16 ? 1 : 0.5;
  assert.equal(topMean(map, 32), 0.75);
  assert.deepEqual([...sigmoid([0, 1000, -1000])], [0.5, 1, 0]);
});

test('assessQuality refuses to judge a photo without a gear', () => {
  for (const value of [0, 128, 255]) {
    const q = assessQuality(new Uint8Array(512 * 512).fill(value), '501');
    assert.equal(q.roi_ok, false);
    assert.equal(q.hold, true);
    assert.deepEqual(q.reasons, [{ code: 'no-gear', text: '기어를 찾지 못했습니다' }]);
  }
  assert.throws(() => assessQuality(new Uint8Array(512 * 512), '500'), RangeError);
});
