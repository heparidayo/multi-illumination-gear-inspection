// 화면 상태와 흐름. 판정은 모두 pipeline.js의 inspect()와 엔진이 낸다.
import { RULES, inspect, comparePeaks } from './pipeline.js';
import { createEngine } from './engine.js';
import { createStore } from './store.js';
import { createViewer, grayCanvas, heatCanvas, maskCanvas, maskDistance, paintLegend } from './viewer.js';
import { $, h, pair, px, VERDICT, reasonText } from './ui-dom.js';
import { fetchBlob, grayFrom, maskFrom } from './ui-photo.js';
import { renderSteps, renderBusy, renderFailed, renderResult } from './ui-panels.js';
import { setupRecords } from './ui-records.js';
import { setupUpload } from './ui-upload.js';

const store = createStore();
const state = {
  gears: [],          // { id, label, example, truth, mask, lights, open(light), done, row }
  run: null,          // 화면에 열린 검사
  active: null,       // 모델이 지금 처리하는 검사 (전체 검사 중에는 run과 다를 수 있다)
  batch: null,        // { startedAt, tried, follow, stop }
  filter: 'all',
  engine: { phase: 'download', loaded: 0, total: 0, message: '' },
  heat: true, mask: false,
};

class Aborted extends Error {}

/* ---------- 엔진 ---------- */

let engineReady;
let engineTurn = 0;     // 다시 만든 뒤 옛 엔진이 보낸 상태는 무시한다
let queue = Promise.resolve();

function startEngine() {
  const turn = ++engineTurn;
  const update = (status) => {
    if (turn !== engineTurn) return;
    const before = state.engine.phase;
    state.engine = { ...state.engine, ...status, wasReady: state.engine.wasReady || status.phase === 'ready' };
    renderEngine();
    if (state.engine.phase !== before && ['ready', 'error'].includes(state.engine.phase)) renderAll();
  };
  state.engine = { phase: 'download', loaded: 0, total: 0, message: '', wasReady: false };
  engineReady = createEngine({ onStatus: update });
  engineReady.then(
    () => { if (state.engine.phase !== 'error') update({ phase: 'ready' }); },
    (error) => update({ phase: 'error', message: error?.message || '' }));
}

// 모델 호출은 한 번에 하나씩. 취소된 검사의 남은 호출은 모델까지 가지 않는다.
function callModel(run, method, gray, wanted = () => true) {
  const job = queue.then(async () => {
    if (run.aborted || !wanted()) throw new Aborted();
    const engine = await engineReady;
    if (run.aborted) throw new Aborted();
    const out = await engine[method](gray);
    if (run.aborted) throw new Aborted();
    return out;
  });
  queue = job.catch(() => {});
  return job;
}

/* ---------- 검사 ---------- */

function newRun(gear) {
  const draft = gear.done?.draft || store.latest(gear.id);
  return {
    gear, status: 'running', aborted: false, startedAt: performance.now(),
    first: null, views: [], compare: null, quality: null, result: null, error: null,
    gray: new Map(),    // 조명 → Promise<Uint8Array>
    extra: new Map(),   // 조명 → 판정에 쓰지 않고 따로 돌린 U-Net 결과
    paint: new Map(),   // 조명 → { photo, heat, failed }
    pending: new Set(),
    left: gear.lights[0], right: null, picked: false,
    draft: { decision: draft?.decision || null },
    shownMs: 0, shownAt: 0,
  };
}

function loadGray(run, light) {
  if (!run.gray.has(light)) {
    const job = run.gear.open(light).then(grayFrom);
    job.catch(() => run.gray.delete(light));
    run.gray.set(light, job);
  }
  return run.gray.get(light);
}

function startRun(gear) {
  if (state.active) { state.active.aborted = true; }
  const run = newRun(gear);
  state.active = run;
  run.finished = execute(run);
  renderRow(gear);
  return run;
}

async function execute(run) {
  const { gear } = run;
  const guarded = {
    resnet: (gray) => callModel(run, 'resnet', gray),
    unet: (gray) => callModel(run, 'unet', gray),
  };
  const photos = gear.lights.map((light) => ({ light, load: async () => {
    if (run.aborted) throw new Aborted();
    return loadGray(run, light);
  } }));
  try {
    const result = await inspect(photos, guarded, (event) => { if (!run.aborted) onStep(run, event); });
    if (run.aborted) throw new Aborted();
    Object.assign(run, { result, status: 'done', first: result.first, views: result.views, compare: result.compare, quality: result.quality });
    gear.done = run;
    choosePanes(run);
  } catch (error) {
    run.status = run.aborted ? 'aborted' : 'error';
    run.error = error;
    if (!run.aborted) console.error(error);
  }
  if (state.active === run) state.active = null;
  trimMemory();
  renderRow(gear);
  renderTotals();
  if (state.run === run) {
    renderAll();
    if (run.status === 'done') {
      startClock();
      const distance = run.result.compare ? ` 두 점 사이 거리 ${px(run.result.compare.distance)}.` : '';
      $('announce').textContent = `기어 ${gear.label}. ${run.result.hold ? '사람 확인 필요' : '자동 판정 완료'}. AI 의견 ${VERDICT[run.result.verdict] || '판정 안 함'}. ${reasonText(run.result, RULES.lights.length)}${distance}`;
    }
  }
}

function onStep(run, event) {
  if (event.type === 'quality') run.quality = event.quality;
  else if (event.type === 'first') run.first = event.first;
  else if (event.type === 'view') {
    run.views = [...run.views, event.view];
    run.left = event.view.light;
    run.right = run.views.length > 1 ? run.views[0].light : null;
  } else if (event.type === 'compare') run.compare = event.compare;
  if (state.run === run) renderPhotos();
}

// 비교 사진은 경보 사진, 기준 사진은 가장 가까운 앞 사진. 비교가 없으면 첫 두 장.
function choosePanes(run) {
  const { lights } = run.gear;
  const { compare, path } = run.result;
  // 첫 사진에서 끝난 경우 다른 사진을 열거나 참고 히트맵을 생성하지 않는다.
  if (path === 'first-photo' || path === 'no-gear') {
    run.left = lights[0];
    run.right = null;
    return;
  }
  run.left = compare?.alertLight ?? lights[0];
  run.right = compare?.nearestLight ?? lights[1] ?? null;
}

// 사진 원본은 최근에 연 기어 몇 개만 들고 있는다. 결과와 히트맵 값은 남긴다.
const recent = [];
function trimMemory() {
  for (const gear of state.gears) {
    const run = gear.done;
    if (run && run !== state.run && run !== state.active && !recent.includes(run)) { run.gray.clear(); run.paint.clear(); }
  }
}

function openRun(run) {
  if (state.run === run) return;
  stopClock();
  state.run = run;
  state.mask = false; // 저장한 기어를 다시 열어도 정답 위치는 직접 켰을 때만 보인다.
  $('result').scrollTop = 0;
  recent.unshift(run);
  recent.length = Math.min(recent.length, 3);
  if (run.status === 'done') startClock();
  viewer.reset();
  for (const gear of state.gears) paintRow(gear);
  renderFilter();
  renderAll();
}

// 목록에서 누르면 모델을 다시 실행한다. 전체 검사 중에는 끝난 기어를 멈춤 없이 열어 준다.
function selectGear(gear) {
  if ($('picker').open) $('picker').close();
  if (state.batch) {
    state.batch.follow = false;
    renderBatch();
    if (gear.done && gear.done.startedAt >= state.batch.startedAt) {
      if (state.run === gear.done) renderResultPanel();
      return openRun(gear.done);
    }
  }
  if (state.active?.gear === gear) { openRun(state.active); renderResultPanel(); return; }
  openRun(startRun(gear));
}

// 위쪽 이동 버튼은 판정 저장 여부와 관계없이 목록의 이웃 기어를 연다.
function moveGear(offset) {
  if (!state.run) return;
  const gear = state.gears[state.gears.indexOf(state.run.gear) + offset];
  if (!gear) return;
  state.filter = 'all';
  selectGear(gear);
}

// 두 번 누르기가 시작과 멈춤으로 이어지지 않게 한다.
const DOUBLE_CLICK_MS = 600;
let batchPressed = -Infinity;

function pressBatch() {
  const now = performance.now();
  if (now - batchPressed < DOUBLE_CLICK_MS) return;
  batchPressed = now;
  if (state.batch) stopBatch(); else runBatch();
}

async function runBatch() {
  const targets = state.gears.filter((g) => !g.done);
  const list = targets.length ? targets : state.gears.slice();
  state.filter = 'all';
  const batch = { startedAt: performance.now(), tried: new Set(), follow: true, stop: false, total: list.length };
  if (state.active) state.active.aborted = true;
  state.active = null;
  state.batch = batch;
  renderBatch();
  const finished = (g) => batch.tried.has(g) || (g.done && g.done.startedAt >= batch.startedAt);
  while (!batch.stop) {
    if (state.active) { await state.active.finished; continue; }
    const gear = list.find((g) => !finished(g));
    batch.count = list.filter(finished).length;
    renderBatch();
    if (!gear) break;
    const run = startRun(gear);
    batch.run = run;
    if (batch.follow) openRun(run);
    await run.finished;
    if (run.status === 'error') {
      batch.tried.add(gear);
      if (state.engine.phase === 'error') batch.stop = true;
    }
  }
  if (state.batch !== batch) return; // 새로 시작으로 이미 정리됐다
  state.batch = null;
  renderBatch();
  if (state.run?.status === 'aborted') {
    // 멈추면서 버린 검사는 빈 화면 대신 마지막으로 끝난 기어를 보여 준다.
    const last = list.filter((g) => g.done && g.done.startedAt >= batch.startedAt).at(-1);
    if (last) openRun(last.done); else { state.run = null; renderAll(); }
  }
  for (const gear of state.gears) paintRow(gear);
  renderFilter();
  renderResultPanel();
  records.refresh();
  if (batch.follow && !batch.stop && !document.querySelector('dialog[open]')) showList();
}

function stopBatch() {
  if (!state.batch) return;
  state.batch.stop = true;
  if (state.active && state.active === state.batch.run) state.active.aborted = true;
  $('btn-batch').disabled = true;
}

/* ---------- 검사자 판정 ---------- */

// 결과가 화면에 떠 있던 시간만 센다.
function startClock() { if (!document.hidden && state.run && !state.run.shownAt) state.run.shownAt = performance.now(); }
function stopClock() {
  const run = state.run;
  if (run?.shownAt) { run.shownMs += performance.now() - run.shownAt; run.shownAt = 0; }
}

const locked = () => !!(state.batch && state.batch.follow);
const canDecide = () => state.run?.status === 'done' && !locked();

function setDecision(value) {
  if (!canDecide()) return;
  state.run.draft.decision = value;
  renderResultPanel();
}

function save() {
  const run = state.run;
  if (!canDecide() || !run.draft.decision || store.latest(run.gear.id)?.decision === run.draft.decision) return;
  const { gear, result, draft } = run;
  stopClock();
  store.add({
    at: new Date().toISOString(), gearId: gear.id, label: gear.label, ref: gear.ref || null, truth: gear.truth || null,
    ai: result.verdict, aiHold: result.hold, path: result.path,
    decision: draft.decision, reason: null, seconds: run.shownMs / 1000,
    revised: !!(gear.truth && store.latest(gear.id)),
  });
  run.shownMs = 0;
  renderNotice();
  renderRow(gear);
  renderTotals();
  state.mask = false;
  startClock();
  renderAll();
}

function next(from) {
  const order = state.gears;
  const at = order.indexOf(from);
  const rest = [...order.slice(at + 1), ...order.slice(0, at)].filter((g) => !store.latest(g.id));
  const gear = rest.find((g) => state.filter === 'all' || needsPerson(g));
  if (gear) {
    selectGear(gear);
    return;
  }
  renderAll();
  startClock();
  $('toast').hidden = true;
  toast(state.filter === 'hold' && rest.length ? '확인이 필요한 기어를 모두 판정했습니다.' : '모든 기어를 판정했습니다.');
}

let toastTimer;
function toast(text) {
  const el = $('toast');
  clearTimeout(toastTimer);
  el.textContent = text;
  el.hidden = false;
  toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
}

function showList() {
  renderFilter();
  $('picker').showModal();
  $('list').scrollTop = 0;
}

/* ---------- 목록과 합계 ---------- */

const needsPerson = (gear) => gear.done?.result.hold && !store.latest(gear.id);

function gearStatus(gear) {
  if (state.active?.gear === gear) return ['검사 중', 'busy'];
  if (store.latest(gear.id)) return ['확인 완료', 'saved'];
  if (!gear.done) return ['검사 전', 'none'];
  const { hold, verdict } = gear.done.result;
  if (hold) return ['확인 필요', 'hold'];
  return verdict === 'defect' ? ['자동 불량', 'defect'] : ['자동 정상', 'normal'];
}

function addRow(gear, prepend) {
  gear.status = h('span', { class: 'row-status' });
  gear.row = h('button', { type: 'button', class: 'row', onclick: () => selectGear(gear) },
    h('span', { class: 'row-name' }, gear.label),
    h('span', { class: 'row-note' }, gear.uploaded ? gear.example : ''), gear.status);
  gear.item = h('li', {}, gear.row);
  if (prepend) $('list').prepend(gear.item); else $('list').append(gear.item);
  paintRow(gear);
}

function renderRow(gear) {
  paintRow(gear);
  renderFilter();
}

function paintRow(gear) {
  const [text, tone] = gearStatus(gear);
  gear.status.textContent = text;
  gear.status.className = `row-status s-${tone}`;
  if (state.run?.gear === gear) gear.row.setAttribute('aria-current', 'true');
  else gear.row.removeAttribute('aria-current');
}

function renderFilter() {
  const waiting = state.gears.filter(needsPerson).length;
  $('filter-all').textContent = `전체 ${state.gears.length}`;
  $('filter-hold').textContent = `확인 필요 ${waiting}`;
  $('filter-all').setAttribute('aria-pressed', String(state.filter === 'all'));
  $('filter-hold').setAttribute('aria-pressed', String(state.filter === 'hold'));
  for (const gear of state.gears) gear.item.hidden = state.filter === 'hold' && !needsPerson(gear);
  const empty = $('list-empty');
  empty.hidden = state.filter === 'all' || waiting > 0;
  empty.textContent = state.gears.some((g) => g.done) ? '지금 확인이 필요한 기어가 없습니다.' : '아직 검사한 기어가 없습니다. 전체 검사를 누르면 확인이 필요한 기어가 모입니다.';
}

function renderTotals() {
  const own = state.gears.filter((g) => !g.uploaded);
  const done = own.filter((g) => g.done);
  const holds = done.filter((g) => g.done.result.hold).length;
  const used = done.reduce((n, g) => n + g.done.result.photosUsed, 0);
  const available = done.length * RULES.lights.length;
  $('totals').replaceChildren(...[
    ['검사한 기어', `${done.length} / ${own.length}`],
    ['사용한 사진', `${used}장`],
    ['자동 판정', String(done.length - holds)],
    ['확인 요청', String(holds)],
  ].map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v))));
  const correct = done.filter(g => g.done.result.verdict === g.truth).length;
  const misses = done.filter(g => g.truth === 'defect' && g.done.result.verdict !== 'defect').length;
  const falseAlarms = done.filter(g => g.truth === 'normal' && g.done.result.verdict === 'defect').length;
  $('score').hidden = !done.length || done.length !== own.length;
  $('score').textContent = `AI 정답 일치 ${correct} / ${done.length}   ·   오탐 ${falseAlarms}개   ·   누락 ${misses}개   ·   사진 ${available}장 중 ${available-used}장 절감`;
}

/* ---------- 사진 비교 ---------- */

const panes = ['left', 'right'].map((side, index) => {
  const canvas = h('canvas', { class: 'stage', tabindex: '0', role: 'img' });
  const lights = h('select', { class: 'lights', 'aria-label': `사진 ${index + 1} 조명`,
    onchange: () => pickLight(side, lights.value) },
    RULES.lights.map(light => h('option', { value: light }, `조명 ${light}`)));
  const info = h('figcaption', { class: 'pane-info' });
  const cover = h('div', { class: 'cover', hidden: true });
  $(`pane-${side}`).append(
    h('div', { class: 'pane-head' }, lights, info),
    h('div', { class: 'stage-wrap' }, canvas, cover));
  return { side, canvas, lights, info, cover };
});

const viewer = createViewer(panes.map((p) => p.canvas), {
  onZoom: (zoom) => {
    $('zoom-value').textContent = `${Math.round(zoom * 100)}%`;
    $('zoom-out').disabled = $('zoom-fit').disabled = zoom <= 1;
  },
});

function pickLight(side, light) {
  const run = state.run;
  if (run?.status !== 'done' || !run.right || !run.gear.lights.includes(light)) return;
  if (state.batch) { state.batch.follow = false; renderBatch(); renderResultPanel(); }
  const other = side === 'left' ? 'right' : 'left';
  if (run[other] === light) {
    const swap = run[side] || run.gear.lights.find((l) => l !== light);
    if (!swap) return; // 사진이 한 장뿐이라 바꿀 사진이 없다
    run[other] = swap;
  }
  run[side] = light;
  run.picked = true;
  renderPhotos();
}

const viewOf = (run, light) => run.views.find((v) => v.light === light) || run.extra.get(light) || null;
const noModel = (run) => run.result?.path === 'no-gear' || (run.quality && !run.quality.roi_ok);

// 화면에 필요한 사진과 히트맵을 준비한다. 끝났을 때 아직 같은 검사가 열려 있을 때만 다시 그린다.
async function prepare(run, light) {
  if (run.pending.has(light)) return;
  run.pending.add(light);
  const paint = run.paint.get(light) || {};
  run.paint.set(light, paint);
  try {
    const gray = await loadGray(run, light);
    if (!paint.photo) { paint.photo = grayCanvas(gray); if (state.run === run) renderPhotos(); }
    // 판정에 쓰지 않은 사진은 고른 순간 U-Net을 실행한다.
    if (!viewOf(run, light) && run.status === 'done' && !noModel(run)) {
      const { score, peak, map } = await callModel(run, 'unet', gray, () => state.run === run);
      run.extra.set(light, { light, score, peak, map, cut: RULES.unetCut, alert: score >= RULES.unetCut, reference: true });
    }
  } catch (error) {
    if (!(error instanceof Aborted)) { paint.failed = paint.photo ? 'model' : 'photo'; console.error(error); }
  } finally {
    run.pending.delete(light);
    if (state.run === run) renderPhotos();
  }
}

function sceneFor(run, light) {
  const paint = run.paint.get(light);
  const view = viewOf(run, light);
  const waiting = run.result?.path !== 'first-photo' && !view && run.status === 'done' && !noModel(run);
  if (!paint?.failed && !run.aborted && (!paint?.photo || waiting)) prepare(run, light);
  if (view && paint && !paint.heat) paint.heat = heatCanvas(view.map);
  return { photo: paint?.photo, heat: paint?.heat, view, failed: paint?.failed, waiting };
}

function tagFor(run, light, view) {
  if (run.status !== 'done') return ['', ''];
  const { result } = run;
  if (noModel(run)) return ['기어를 찾지 못한 사진', ''];
  if (result.compare?.alertLight === light) return ['경보가 나온 사진', 'alert'];
  if (result.compare?.nearestLight === light) return ['가장 가까운 앞 사진', ''];
  if (result.views.some((v) => v.light === light)) return [view?.alert ? '경보가 나온 사진' : '판정에 쓴 사진', view?.alert ? 'alert' : ''];
  if (result.first?.light === light) return ['첫 사진', ''];
  return ['참고 · 판정에 쓰지 않은 사진', 'ref'];
}

function renderPhotos() {
  const run = state.run;
  if (!run) {
    for (const i of [0, 1]) viewer.set(i, null);
    return;
  }
  const scenes = panes.map(({ side }) => (run[side] ? sceneFor(run, run[side]) : null));
  const anchor = (run.compare || run.picked) && scenes[0]?.view?.peak;
  const single = !run.right && run.status === 'done';
  $('pane-right').hidden = single;

  panes.forEach((pane, i) => {
    const light = run[pane.side];
    const scene = scenes[i];
    const select = pane.lights;
    select.disabled = single || run.status !== 'done';
    for (const opt of select.options) {
      opt.disabled = !run.gear.lights.includes(opt.value);
      const used = run.views.some(v => v.light === opt.value) || run.first?.light === opt.value;
      opt.textContent = '조명 ' + opt.value + (!opt.disabled && !used && run.status === 'done' ? ' · 참고' : '');
    }
    select.value = light || '';
    const [tag, tone] = light ? tagFor(run, light, scene.view) : ['', ''];
    const view = scene?.view;
    // 실제 흠집을 켜면 AI가 의심한 위치와 얼마나 떨어졌는지도 숫자로 보여 준다.
    const gap = view && state.heat && state.mask && answerShown(run) && run.gear.maskImage ? maskDistance(run.gear.maskData, view.peak) : null;
    const scored = view || (run.first?.light === light ? run.first : null);
    pane.info.replaceChildren(
      h('span', { class: `tag ${tone}` }, tag),
      scored ? h('span', { class: 'num', title: view ? `AI 의심 위치 (${view.peak.x}, ${view.peak.y})` : 'ResNet-18' },
        gap === null ? `컨피던스 ${pair(scored.score, scored.cut)[0]}`
          : h('b', { class: 'gap' }, gap === 0 ? '실제 흠집 위' : `흠집까지 ${px(gap)}`)) : '');

    const cover = !light ? (run.gear.lights.length === 1 ? '이 기어는 사진이 한 장뿐이라 비교할 사진이 없습니다.'
      : run.status === 'running' ? '다음 사진을 기다리는 중' : '비교할 사진이 없습니다.')
      : scene.failed === 'photo' ? '사진 파일을 열지 못했습니다.'
        : !scene.photo ? '사진을 여는 중' : '';
    pane.cover.textContent = cover;
    pane.cover.hidden = !cover;
    const badge = scene?.failed === 'model' ? '히트맵을 만들지 못했습니다.' : scene?.photo && scene.waiting ? '히트맵 계산 중' : '';
    pane.cover.parentElement.dataset.badge = badge;

    const circle = anchor && state.heat
      ? { ...anchor, radius: RULES.radius, moved: i === 1, text: `조명 ${run.left} 위치 · 허용 ${px(RULES.radius)}` } : null;
    viewer.set(i, scene && {
      photo: scene.photo,
      heat: state.heat ? scene.heat : null,
      mask: state.mask && answerShown(run) ? run.gear.maskImage : null,
      peak: state.heat ? view?.peak : null,
      peakText: 'AI 의심 위치',
      circle: scene.photo && (i === 0 || view) ? circle : null,
    });
    pane.canvas.setAttribute('aria-label', light
      ? `조명 ${light} 사진. ${view ? `의심 위치 가로 ${view.peak.x}, 세로 ${view.peak.y}. 컨피던스 ${view.score.toFixed(2)}.` : ''} 더하기와 빼기로 확대, 화살표로 이동.`
      : '사진 없음');
  });

  const hasHeat = scenes.some(scene => scene?.view);
  $('tg-heat').hidden = !hasHeat;
  $('legend').hidden = $('key-ai').hidden = !hasHeat || !state.heat;
  renderLive(run, scenes);
  renderMaskToggle(run);
}

function renderLive(run, [left, right]) {
  const live = $('live');
  const say = (tone, ...content) => { live.className = `live ${tone}`; live.replaceChildren(...content); };
  if (run.status === 'running') {
    const light = run.gear.lights[run.views.length];
    return say('', h('strong', {}, '검사 중'), state.engine.phase !== 'ready' ? '모델을 준비하고 있습니다.'
      : !run.first ? '첫 사진을 확인하고 있습니다.' : light ? '조명 ' + light + ' 사진에서 의심 위치를 찾고 있습니다.' : '판정하고 있습니다.');
  }
  if (run.status === 'error') return say('', '검사를 마치지 못했습니다.');
  if (noModel(run)) return say('', h('span', {}, '기어를 찾지 못해 위치를 비교하지 않습니다.'));
  if (run.result?.path === 'first-photo') {
    const skip = run.gear.lights.length - 1;
    return say('', h('strong', {}, '첫 사진에서 검사 종료'), skip ? '나머지 ' + skip + '장은 사용하지 않았습니다.' : '');
  }
  if (!run.right) return say('', '한 장만 검사해 위치를 비교하지 않았습니다.');
  if (!left?.view || !right?.view) {
    return say('', h('span', {}, left?.failed || right?.failed ? '두 위치를 비교하지 못했습니다.' : '두 사진의 의심 위치를 찾는 중입니다.'));
  }
  const { distance, same } = comparePeaks(left.view.peak, right.view.peak);
  const [d, r] = pair(distance, RULES.radius, 1);
  const { compare } = run.result || {};
  const decided = compare && [run.left, run.right].every(light => light === compare.alertLight || light === compare.nearestLight);
  if (!compare && run.status === 'done' && !run.picked) {
    return say('', h('strong', {}, '위치 비교 생략'), run.result.path === 'no-alert' ? '모든 사진의 컨피던스가 기준보다 낮습니다.' : '첫 경보보다 앞선 사진이 없습니다.');
  }
  // 판정에 쓴 비교만 색으로 강조한다. 참고 비교가 AI 의견처럼 보이지 않게 한다.
  say(!decided ? '' : same ? 'same' : 'apart',
    h('span', { class: 'live-pair' }, `조명 ${run.left} · ${run.right}`),
    h('span', {}, '거리 ', h('b', {}, `${d}px`)),
    h('span', { class: 'dim' }, `허용 ${r}px`),
    h('strong', {}, same ? '같은 위치' : '다른 위치'),
    h('span', { class: 'live-note' }, decided ? 'AI가 판정에 쓴 비교' : '참고 비교 · AI 의견은 그대로입니다'));
}

/* ---------- 정답 위치 ---------- */

const answerShown = (run) => run.status === 'done' && !!run.gear.truth && !!store.latest(run.gear.id);

async function loadMask(gear) {
  if (gear.maskState || !gear.mask) return;
  gear.maskState = 'loading';
  try {
    gear.maskData = await maskFrom(gear.mask);
    gear.maskImage = maskCanvas(gear.maskData.gray, gear.maskData.width, gear.maskData.height);
    gear.maskState = gear.maskImage ? 'ready' : 'empty';
  } catch (error) {
    gear.maskState = 'missing';
    if (error.status !== 404) console.error(error);
  }
  if (state.run?.gear === gear) { renderPhotos(); renderResultPanel(); }
}

function maskNote(gear) {
  if (gear.truth !== 'defect') return '';
  if (gear.maskState === 'loading') return '실제 흠집 위치를 불러오는 중입니다.';
  if (!gear.mask || gear.maskState === 'missing' || gear.maskState === 'empty') return '이 기어는 실제 흠집 위치 자료가 없습니다.';
  return '';
}

function renderMaskToggle(run) {
  const shown = answerShown(run) && run.gear.truth === 'defect' && !!run.gear.mask;
  if (shown) loadMask(run.gear);
  const button = $('tg-mask');
  button.hidden = !(shown && run.gear.maskState === 'ready');
  button.setAttribute('aria-pressed', String(state.mask));
  $('key-mask').hidden = button.hidden || !state.mask;
}

/* ---------- 그리기 ---------- */

function renderEngine() {
  const { phase, loaded, total, message } = state.engine;
  const percent = total ? ` ${Math.min(100, Math.round((loaded / total) * 100))}%` : '';
  const text = { download: `모델 여는 중${percent}`, compile: '모델 준비 중', ready: '모델 준비됨', error: state.engine.wasReady ? '모델이 멈췄습니다' : '모델을 열지 못했습니다' }[phase];
  const el = $('engine');
  if (el.textContent !== text) el.textContent = text;
  el.className = `engine is-${phase}`;
  el.title = phase === 'error' ? message : '';
  const bar = $('guide').querySelector('.load');
  if (bar) paintLoad(bar);
  renderBatch();
}

function paintLoad(bar) {
  const { phase, loaded, total } = state.engine;
  bar.hidden = phase === 'ready';
  bar.querySelector('i').style.width = `${phase === 'compile' ? 100 : total ? Math.min(100, (loaded / total) * 100) : 0}%`;
  bar.querySelector('span').textContent = phase === 'compile' ? '모델 준비 중. 곧 검사할 수 있습니다.' : '모델 여는 중. 기어를 먼저 눌러 두면 준비가 끝나는 대로 검사합니다.';
}

function renderBatch() {
  const button = $('btn-batch');
  const { batch } = state;
  button.textContent = batch ? `멈추기 ${batch.count || 0}/${batch.total}` : '전체 검사';
  button.classList.toggle('is-on', !!batch);
  button.disabled = state.engine.phase !== 'ready' || !state.gears.length || !!batch?.stop;
}

function renderNotice() {
  const el = $('notice');
  el.hidden = !store.problem;
  el.textContent = store.problem || '';
}

function showDetails() {
  $('steps').replaceChildren(...renderSteps(state.run, RULES));
  $('details').showModal();
}

function renderGuide() {
  const guide = $('guide');
  const failed = state.engine.phase === 'error';
  guide.hidden = !!state.run && !failed;
  $('workspace').hidden = !guide.hidden;
  if (guide.hidden) {
    const gear = state.run.gear;
    const index = state.gears.indexOf(gear);
    $('btn-prev').disabled = index === 0;
    $('btn-next').disabled = index === state.gears.length - 1;
    $('position').textContent = `${String(index + 1).padStart(2, '0')} / ${state.gears.length}`;
    $('current').replaceChildren(gear.uploaded ? gear.label : '기어',
      gear.uploaded ? '' : h('span', { class: gear.example ? 'sr' : '' }, ' ' + gear.label));
    for (const button of $('quick').children) {
      button.setAttribute('aria-pressed', String(button.textContent === gear.label));
    }
    return;
  }
  if (failed) {
    guide.replaceChildren(h('div', { class: 'guide-box', role: 'alert' },
      h('h2', {}, state.engine.wasReady ? '모델이 멈춰 검사할 수 없습니다' : '모델을 열지 못해 검사할 수 없습니다'),
      h('ol', {}, (state.engine.wasReady
        ? ['아래 다시 시도를 누르면 모델을 새로 엽니다.', '계속 멈추면 이 창을 닫고 START.cmd를 다시 실행하세요.']
        : ['app/models 폴더에 resnet18.onnx와 unet.onnx가 있는지 확인하세요.', '이 창을 닫고 START.cmd를 다시 실행하세요.'])
        .map((t) => h('li', {}, t))),
      state.engine.message && h('p', { class: 'dim detail' }, state.engine.message),
      h('button', { type: 'button', class: 'primary', onclick: retryEngine }, '다시 시도')));
    return;
  }
  const examples = state.gears.filter((g) => g.example && !g.uploaded);
  const load = h('div', { class: 'load' }, h('div', { class: 'load-track' }, h('i', {})), h('span', {}));
  guide.replaceChildren(h('div', { class: 'guide-box' },
    h('div', { class: 'intro' },
      h('div', {}, h('h2', {}, '검사할 기어를 선택하세요'),
        h('p', {}, '기어를 누르면 AI가 조명별 사진을 분석해 판정과 근거를 보여 줍니다.')),
      h('button', { type: 'button', id: 'all-gears', onclick: showList }, '기어 목록 보기  ›')),
    examples.length ? h('ul', { class: 'examples' }, examples.map(gear => h('li', {},
      h('button', { type: 'button', onclick: () => selectGear(gear) },
        gear.thumb, h('span', { class: 'sample-label' }, '기어 ' + gear.label, h('span', { 'aria-hidden': 'true' }, '→'))))))
      : h('p', { class: 'dim' }, '기어 목록을 열지 못했습니다. 사진 넣기로 직접 검사할 수 있습니다.'),
    load));
  paintLoad(load);
}

// 원본에는 컬러 사진이 섞여 있다. 색이 정답을 짐작하게 하므로 어디서나 AI가 받는 흑백으로 그린다.
function loadThumb(gear) {
  gear.thumb = h('span', { class: 'thumb' });
  gear.open(gear.lights[0]).then(grayFrom).then((gray) => gear.thumb.append(grayCanvas(gray)), console.error);
}

function renderResultPanel() {
  const panel = $('result');
  const { run } = state;
  // 다시 그려도 키보드 초점을 잃지 않게 같은 버튼을 찾아 돌려준다.
  const held = panel.contains(document.activeElement) ? document.activeElement : null;
  const selector = held?.id ? '#' + held.id : held?.dataset.choice ? `[data-choice="${held.dataset.choice}"]` : held ? '[data-save]' : null;
  let content;
  if (!run) { panel.replaceChildren(); return; }
  else if (run.status === 'error' && state.engine.phase !== 'error') content = renderFailed(run.error?.message || '알 수 없는 문제가 생겼습니다.', () => selectGear(run.gear));
  else if (run.status !== 'done') content = renderBusy(state.engine, retryEngine);
  else content = renderResult({
    run, locked: locked(), lightCount: RULES.lights.length,
    saved: store.latest(run.gear.id), maskNote: maskNote(run.gear),
    onDecision: setDecision, onDetails: showDetails, onSave: save, onNext: () => next(run.gear),
  });
  panel.replaceChildren(...content);
  if (selector) panel.querySelector(selector)?.focus({ preventScroll: true });
}

function renderAll() {
  renderGuide();
  renderPhotos();
  renderResultPanel();
}

function retryEngine() {
  const gear = state.run?.gear;
  if (state.active) state.active.aborted = true;
  state.active = null;
  state.run = null;
  queue = Promise.resolve();
  for (const { done } of state.gears) done?.paint.clear(); // 엔진이 멈춰 못 그린 히트맵을 다시 만든다
  const old = engineReady;
  startEngine();
  old.then((engine) => engine.close(), () => {});
  renderAll();
  if (gear) selectGear(gear);
}

/* ---------- 조작 ---------- */

const records = setupRecords({
  store, gears: () => state.gears,
});

// 다음 관람객을 위해 기록과 결과를 모두 지우고 처음 화면으로 돌아간다. 모델은 그대로 둔다.
function resetAll() {
  if (state.batch) state.batch.stop = true;
  state.batch = null;
  if (state.active) state.active.aborted = true;
  state.active = null;
  state.run = null;
  $('steps').replaceChildren();
  recent.length = 0;
  store.clear();
  for (const gear of state.gears) {
    gear.done = null;
    if (gear.uploaded) gear.item.remove();
  }
  state.gears = state.gears.filter((g) => !g.uploaded);
  uploads = 0;
  Object.assign(state, { filter: 'all', heat: true, mask: false });
  $('tg-heat').setAttribute('aria-pressed', 'true');
  clearTimeout(toastTimer);
  $('toast').hidden = true;
  $('announce').textContent = '';
  $('list').scrollTop = 0;
  viewer.reset();
  renderTotals();
  renderBatch();
  refreshSaved();
}

function askReset() {
  const count = store.all().length;
  if (!count) return resetAll();
  $('reset-text').textContent = `검사 기록 ${count}건과 검사 결과를 지우고 처음 화면으로 돌아갑니다. 되돌릴 수 없습니다.`;
  $('reset').showModal();
}
$('btn-reset').addEventListener('click', askReset);
$('reset-no').addEventListener('click', () => $('reset').close());
$('reset-yes').addEventListener('click', () => { $('reset').close(); resetAll(); });

function refreshSaved() {
  renderNotice();
  for (const gear of state.gears) paintRow(gear);
  renderFilter();
  renderAll();
  records.refresh();
}

let uploads = 0;
const upload = setupUpload({
  lights: RULES.lights,
  onSubmit: (photos, leftOut) => {
    uploads++;
    const files = new Map(photos.map((p) => [p.light, p.file]));
    const gear = {
      id: `upload-${Date.now()}`, label: `넣은 사진 ${uploads}`, example: `${photos.length}장`, truth: null, mask: null, uploaded: true, leftOut,
      lights: photos.map((p) => p.light), open: async (light) => files.get(light), done: null,
    };
    state.gears.unshift(gear);
    state.filter = 'all';
    addRow(gear, true);
    selectGear(gear);
  },
});

const toggle = (key, id) => {
  state[key] = !state[key];
  $(id).setAttribute('aria-pressed', String(state[key]));
  renderPhotos();
};

$('btn-list').addEventListener('click', showList);
$('btn-prev').addEventListener('click', () => moveGear(-1));
$('btn-next').addEventListener('click', () => moveGear(1));
$('close-list').addEventListener('click', () => $('picker').close());
$('close-detail').addEventListener('click', () => $('details').close());
$('btn-upload').addEventListener('click', () => upload.open());
$('btn-records').addEventListener('click', () => records.open());
$('btn-batch').addEventListener('click', pressBatch);
$('filter-all').addEventListener('click', () => { state.filter = 'all'; renderFilter(); });
$('filter-hold').addEventListener('click', () => { state.filter = 'hold'; renderFilter(); });
$('tg-heat').addEventListener('click', () => toggle('heat', 'tg-heat'));
$('tg-mask').addEventListener('click', () => toggle('mask', 'tg-mask'));
$('zoom-in').addEventListener('click', viewer.zoomIn);
$('zoom-out').addEventListener('click', viewer.zoomOut);
$('zoom-fit').addEventListener('click', viewer.reset);

$('list').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const rows = state.gears.filter((g) => !g.item.hidden).map((g) => g.row);
  const to = rows[rows.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1)];
  if (to) { e.preventDefault(); to.focus(); }
});

// 마우스로 누른 버튼에 남은 초점은 Enter로 다시 누르려는 뜻이 아니다. Tab으로 옮긴 초점만 그 버튼을 누른다.
let clicked = null;
document.addEventListener('pointerdown', (e) => { clicked = e.target.closest?.('button') || null; }, true);
document.addEventListener('focusin', (e) => { if (e.target !== clicked) clicked = null; });

// 한글 입력 상태에서도 같은 자리의 글쇠로 동작하도록 e.code를 쓴다.
document.addEventListener('keydown', (e) => {
  if (e.repeat || e.ctrlKey || e.altKey || e.metaKey || document.querySelector('dialog[open]')) return;
  const target = e.target;
  if (target.closest?.('input, select, textarea, [contenteditable]')) return;
  const choice = { Digit1: 'normal', Numpad1: 'normal', Digit2: 'defect', Numpad2: 'defect', Digit3: 'hold', Numpad3: 'hold' }[e.code];
  if (choice) {
    if (!canDecide()) return;
    setDecision(choice);
    $('result').querySelector(`[data-choice="${choice}"]`).focus({ preventScroll: true });
    return;
  }
  if (e.code === 'KeyH') return void (state.run && !$('tg-heat').hidden && toggle('heat', 'tg-heat'));
  if (e.key === 'Enter') {
    // 키보드로 옮겨 간 다른 버튼은 원래대로 눌린다. 판정 버튼, 지금 연 기어, 마우스로 누른 버튼에서는 저장한다.
    const button = target.closest?.('button');
    if (button?.closest('.pager')) return;
    const mine = !button || button.dataset.choice || button === state.run?.gear.row || (button === clicked && !$('result').contains(button));
    if (!mine || !canDecide()) return;
    e.preventDefault();
    if (!state.run.draft.decision) return;
    const primary = $('result').querySelector('[data-save]');
    primary?.click();
  }
});

document.addEventListener('visibilitychange', () => { if (document.hidden) stopClock(); else if (state.run?.status === 'done') startClock(); });
store.onExternalChange(refreshSaved);

/* ---------- 시작 ---------- */

async function start() {
  paintLegend($('legend-bar'));
  $('legend-cut').style.left = `${RULES.unetCut * 100}%`;
  $('legend').setAttribute('aria-label', `히트맵 색 눈금. 모든 사진이 0에서 1까지 같은 눈금을 씁니다. 세로선은 경보 기준 ${RULES.unetCut.toFixed(2)}.`);
  $('legend').title = `모든 사진이 같은 눈금을 씁니다. 세로선은 경보 기준 ${RULES.unetCut.toFixed(2)}입니다.`;
  viewer.reset();
  startEngine();
  try {
    const data = JSON.parse(await (await fetchBlob('data/gears.json')).text());
    $('credit').textContent = `사진: ${data.dataset}, ${data.license}, doi ${data.doi}`;
    state.gears = data.gears.map((g) => {
      const lights = RULES.lights.filter((l) => g.photos[l]);
      return { ...g, lights, open: (light) => fetchBlob(g.photos[light]), done: null };
    });
    for (const gear of state.gears) {
      addRow(gear);
      if (gear.example) {
        loadThumb(gear);
        $('quick').append(h('button', { type: 'button', 'aria-label': '기어 ' + gear.label,
          onclick: () => { state.filter = 'all'; selectGear(gear); } }, gear.label));
      }
    }
  } catch (error) {
    console.error(error);
    $('list').replaceChildren(h('li', { class: 'list-empty', role: 'alert' }, '기어 목록을 열지 못했습니다. app/data/gears.json이 있는지 확인하고 START.cmd로 다시 실행하세요.'));
  }
  $('boot').remove();
  $('app').hidden = false;
  renderNotice();
  renderFilter();
  renderTotals();
  renderEngine();
  renderAll();
}
start();
