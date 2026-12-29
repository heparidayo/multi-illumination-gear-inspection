// One shard of golden.test.mjs: the app's own modules and the vendored WASM, on real photos.
import { parentPort, workerData } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { configureOrt, createSession, MODELS, runResnet, runUnet } from '../app/js/engine.worker.js';
import { toGray } from '../app/js/pixels.js';
import { assessQuality } from '../app/js/quality.js';
import { inspect } from '../app/js/pipeline.js';

configureOrt(1);
const sessions = {
  resnet: await createSession(readFileSync(MODELS.resnet)),
  unet: await createSession(readFileSync(MODELS.unet)),
};
const rgba = new URL('./.fixtures/rgba/', import.meta.url);
const gears = [];
for (const { gear_id, views } of workerData.gears) {
  const photos = [], seen = [], cache = new Map();
  // Every photo goes through the U-Net once; inspect() reuses the same run.
  const engine = {
    resnet: gray => runResnet(sessions.resnet, gray),
    unet: async gray => cache.get(gray),
  };
  for (const { light } of views) {
    const gray = toGray(new Uint8Array(readFileSync(new URL(`${gear_id}-${light}.bin`, rgba))), 512, 512);
    const out = await runUnet(sessions.unet, gray);
    cache.set(gray, out);
    seen.push({ light, score: out.score, peak: out.peak, quality: assessQuality(gray, light).reasons.map(r => r.code) });
    photos.push({ light, load: async () => gray });
  }
  const { score: resnet } = await engine.resnet(photos[0] && await photos[0].load());
  const { verdict, path, hold, photosUsed, compare } = await inspect(photos, engine);
  gears.push({ gear_id, resnet, seen, verdict, path, hold, photosUsed, distance: compare?.distance ?? null });
}
parentPort.postMessage(gears);
