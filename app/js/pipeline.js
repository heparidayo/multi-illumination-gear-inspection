// 판정 규칙. 화면과 네트워크를 모른다. 기준값은 RULES 한 곳에만 둔다.
import { assessQuality } from './quality.js';

export const RULES = Object.freeze({
  lights: Object.freeze(['501', '503', '505', '507', '509', '511']),
  resnetCut: 0.5460534691810608,
  unetCut: 0.42351341247558594,
  topK: 32,
  radius: 25.6,
});

export function comparePeaks(a, b) {
  const distance = Math.hypot(a.x - b.x, a.y - b.y);
  return { distance, same: distance <= RULES.radius };
}

// photos: [{ light, load }] 첫 항목이 첫 사진. load()는 그 사진이 필요할 때 한 번만 부른다.
export async function inspect(photos, engine, onStep = () => {}) {
  if (!photos?.length) throw new Error('검사할 사진이 없습니다.');
  const started = performance.now();
  const [firstPhoto] = photos;
  const firstGray = await firstPhoto.load();

  const quality = assessQuality(firstGray, firstPhoto.light);
  onStep({ type: 'quality', quality });

  let first = null, compare = null;
  const views = [];
  const finish = (verdict, path) => {
    const result = {
      verdict, path, hold: quality.hold, quality, first, views, compare,
      photosUsed: Math.max(1, views.length), ms: performance.now() - started,
    };
    onStep({ type: 'done', result });
    return result;
  };

  if (!quality.roi_ok) return finish(null, 'no-gear');

  const { score, ms } = await engine.resnet(firstGray);
  first = { light: firstPhoto.light, score, cut: RULES.resnetCut, ms };
  onStep({ type: 'first', first });
  if (score >= RULES.resnetCut) return finish('defect', 'first-photo');

  for (const [index, photo] of photos.entries()) {
    const gray = index === 0 ? firstGray : await photo.load();
    const seen = await engine.unet(gray);
    const alert = seen.score >= RULES.unetCut;
    const view = { light: photo.light, score: seen.score, cut: RULES.unetCut, alert, peak: seen.peak, map: seen.map, ms: seen.ms };
    views.push(view);
    onStep({ type: 'view', view, index });
    if (!alert) continue;
    if (index === 0) return finish('normal', 'single-alert');

    const all = views.slice(0, -1).map(v => ({ light: v.light, distance: comparePeaks(view.peak, v.peak).distance }));
    const nearest = all.reduce((best, v) => (v.distance < best.distance ? v : best));
    const same = nearest.distance <= RULES.radius;
    compare = { alertLight: view.light, nearestLight: nearest.light, distance: nearest.distance, radius: RULES.radius, same, all };
    onStep({ type: 'compare', compare });
    return same ? finish('defect', 'same-spot') : finish('normal', 'different-spot');
  }
  return finish('normal', 'no-alert');
}
