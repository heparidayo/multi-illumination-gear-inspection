// All 155 photos and 38 gears against golden.json. Needs fixtures: see make_fixtures.py.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';

const golden = JSON.parse(readFileSync(new URL('./golden.json', import.meta.url)));
const TOLERANCE = 1e-4; // SPEC section 2. Do not relax.

const shardCount = Math.max(1, Math.min(8, availableParallelism() >> 1));
const shards = Array.from({ length: shardCount }, (_, s) => golden.gears.filter((_, i) => i % shardCount === s));
const results = new Map((await Promise.all(shards.map(gears => new Promise((resolve, reject) => {
  const worker = new Worker(new URL('./golden.worker.mjs', import.meta.url), { workerData: { gears } });
  worker.once('message', value => { resolve(value); worker.terminate(); });
  worker.once('error', reject);
  worker.once('exit', code => reject(new Error(`golden worker exited with ${code}`)));
})))).flat().map(g => [g.gear_id, g]));

for (const want of golden.gears) {
  test(`gear ${want.gear_id}`, () => {
    const got = results.get(want.gear_id);
    assert.ok(Math.abs(got.resnet - want.resnet) <= TOLERANCE, `resnet ${got.resnet} vs ${want.resnet}`);
    assert.equal(got.seen.length, want.views.length);
    got.seen.forEach((view, i) => {
      const ref = want.views[i];
      assert.ok(Math.abs(view.score - ref.score) <= TOLERANCE, `${ref.light}: ${view.score} vs ${ref.score}`);
      assert.deepEqual(view.peak, ref.peak, `${ref.light} peak`);
      assert.deepEqual(view.quality, ref.quality, `${ref.light} quality`);
    });
    assert.deepEqual([got.verdict, got.path, got.photosUsed, got.hold], [want.verdict, want.path, want.photos_used, want.hold]);
    if (want.distance === null) assert.equal(got.distance, null);
    else assert.ok(Math.abs(got.distance - want.distance) < 1e-9);
  });
}

test('totals', t => {
  const rows = golden.gears.map(want => ({ want, got: results.get(want.gear_id) }));
  const count = f => rows.filter(f).length;
  const views = rows.flatMap(({ want, got }) => got.seen.map((v, i) => [v, want.views[i]]));
  const totals = {
    gears: rows.length,
    photos: rows.reduce((n, { got }) => n + got.photosUsed, 0),
    correct: count(({ want, got }) => got.verdict === want.truth),
    false_alarm: count(({ want, got }) => got.verdict === 'defect' && want.truth === 'normal'),
    missed: count(({ want, got }) => got.verdict === 'normal' && want.truth === 'defect'),
    hold: count(({ got }) => got.hold),
  };
  t.diagnostic(JSON.stringify(totals));
  t.diagnostic(`photos ${views.length}, max U-Net error ${Math.max(...views.map(([a, b]) => Math.abs(a.score - b.score)))}, ` +
    `max ResNet error ${Math.max(...rows.map(({ want, got }) => Math.abs(got.resnet - want.resnet)))}, ` +
    `peak mismatches ${views.filter(([a, b]) => a.peak.x !== b.peak.x || a.peak.y !== b.peak.y).length}, ` +
    `quality mismatches ${views.filter(([a, b]) => a.quality.join() !== b.quality.join()).length}`);
  assert.equal(views.length, 155);
  assert.deepEqual(totals, golden.totals);
});
