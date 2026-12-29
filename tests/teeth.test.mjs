import test from 'node:test';
import assert from 'node:assert/strict';
import { assessQuality } from '../app/js/quality.js';
import { gear, disc, sunburst, clock, face } from './shapes.mjs';

const NO_GEAR = { roi_ok: false, p05: null, p50: null, p95: null, contrast: null, hold: true,
  reasons: [{ code: 'no-gear', text: '기어를 찾지 못했습니다' }] };

for (const [name, px] of [['disc', disc()], ['face', face()], ['sunburst with 60 rays', sunburst()],
  ['clock with 60 ticks', clock()], ['20 teeth', gear(20)], ['30 teeth', gear(30)], ['36 teeth', gear(36)], ['72 teeth', gear(72)]]) {
  test(`${name} is not this gear`, () => assert.deepEqual(assessQuality(px, '501'), NO_GEAR));
}
for (const options of [{}, { turn: 0.03 }, { turn: 0.07, radius: 220 }]) {
  test(`60 teeth pass ${JSON.stringify(options)}`, () => assert.equal(assessQuality(gear(60, options), '501').roi_ok, true));
}
