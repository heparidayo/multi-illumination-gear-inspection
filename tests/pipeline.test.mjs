import test from 'node:test';
import assert from 'node:assert/strict';
import { RULES, comparePeaks, inspect } from '../app/js/pipeline.js';
import { gear } from './shapes.mjs';

const GEAR = gear(60), BLANK = new Uint8Array(512 * 512);

// views: [score, x, y] per light
function setup({ resnet = 0, views = [], pixels = GEAR }) {
  const calls = { load: [], resnet: 0, unet: 0 }, steps = [];
  const photos = RULES.lights.map(light => ({ light, load: async () => { calls.load.push(light); return pixels; } }));
  const engine = {
    resnet: async () => { calls.resnet++; return { score: resnet, ms: 1 }; },
    unet: async () => {
      const [score, x = 0, y = 0] = views[calls.unet++] ?? [0];
      return { score, peak: { x, y }, map: new Float32Array(65536), ms: 1 };
    },
  };
  return { calls, steps, run: () => inspect(photos, engine, s => steps.push(s)) };
}
const types = steps => steps.map(s => s.type);

test('rules are the fixed ones', () => {
  assert.deepEqual({ ...RULES, lights: [...RULES.lights] }, {
    lights: ['501', '503', '505', '507', '509', '511'],
    resnetCut: 0.5460534691810608, unetCut: 0.42351341247558594, topK: 32, radius: 25.6,
  });
});

test('first photo at exactly the cut is a defect and loads nothing else', async () => {
  const t = setup({ resnet: RULES.resnetCut }), r = await t.run();
  assert.deepEqual([r.verdict, r.path, r.photosUsed, r.views.length, r.compare], ['defect', 'first-photo', 1, 0, null]);
  assert.deepEqual(t.calls, { load: ['501'], resnet: 1, unet: 0 });
  assert.deepEqual(types(t.steps), ['quality', 'first', 'done']);
  assert.equal(t.steps.at(-1).result, r);
});

test('just below the cut continues to the U-Net', async () => {
  const t = setup({ resnet: RULES.resnetCut - 1e-9 }), r = await t.run();
  assert.equal(r.path, 'no-alert');
  assert.equal(t.calls.unet, 6);
});

test('no alert uses all six photos, each loaded once', async () => {
  const t = setup({}), r = await t.run();
  assert.deepEqual([r.verdict, r.path, r.photosUsed, r.compare], ['normal', 'no-alert', 6, null]);
  assert.deepEqual(t.calls.load, RULES.lights);
});

test('alert on the first view keeps normal and never loads the rest', async () => {
  const t = setup({ views: [[RULES.unetCut, 5, 5]] }), r = await t.run();
  assert.deepEqual([r.verdict, r.path, r.photosUsed, r.compare], ['normal', 'single-alert', 1, null]);
  assert.equal(r.views[0].alert, true);
  assert.deepEqual(t.calls.load, ['501']);
  assert.deepEqual(types(t.steps), ['quality', 'first', 'view', 'done']);
});

test('alert compares with every earlier view and stops', async () => {
  const t = setup({ views: [[0.1, 100, 100], [0.1, 300, 300], [0.9, 103, 104]] }), r = await t.run();
  assert.deepEqual([r.verdict, r.path, r.photosUsed], ['defect', 'same-spot', 3]);
  assert.deepEqual(r.compare, {
    alertLight: '505', nearestLight: '501', distance: 5, radius: 25.6, same: true,
    all: [{ light: '501', distance: 5 }, { light: '503', distance: Math.hypot(197, 196) }],
  });
  assert.deepEqual(t.calls.load, ['501', '503', '505']);
  assert.deepEqual(types(t.steps), ['quality', 'first', 'view', 'view', 'view', 'compare', 'done']);
});

test('alert somewhere else keeps normal', async () => {
  const r = await setup({ views: [[0.1, 0, 0], [0.9, 26, 0]] }).run();
  assert.deepEqual([r.verdict, r.path, r.compare.same], ['normal', 'different-spot', false]);
});

test('comparePeaks includes the radius itself', () => {
  assert.deepEqual(comparePeaks({ x: 0, y: 0 }, { x: 25.6, y: 0 }), { distance: 25.6, same: true });
  assert.equal(comparePeaks({ x: 0, y: 0 }, { x: 25.7, y: 0 }).same, false);
});

test('no gear gives no verdict and runs no model', async () => {
  const t = setup({ pixels: BLANK }), r = await t.run();
  assert.deepEqual([r.verdict, r.path, r.hold, r.first, r.views.length], [null, 'no-gear', true, null, 0]);
  assert.deepEqual(t.calls, { load: ['501'], resnet: 0, unet: 0 });
  assert.deepEqual(types(t.steps), ['quality', 'done']);
});

test('quality hold does not change the AI verdict', async () => {
  const dark = GEAR.map(v => v >> 2);
  const r = await setup({ resnet: 0.9, pixels: dark }).run();
  assert.equal(r.quality.roi_ok, true);
  assert.deepEqual([r.verdict, r.hold], ['defect', true]);
});

test('engine and load errors reach the caller', async () => {
  const boom = async () => { throw new Error('boom'); };
  await assert.rejects(inspect([{ light: '501', load: boom }], {}), /boom/);
  await assert.rejects(inspect([{ light: '501', load: async () => GEAR }], { resnet: boom }), /boom/);
  await assert.rejects(inspect([], {}));
});
