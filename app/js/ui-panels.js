// 진행 순서 3칸과 오른쪽 결과 패널. 상태를 받아 그리기만 한다.
import { h, pair, px, VERDICT, qualityText, reasonText } from './ui-dom.js';

const step = (n, title, sub, state, body, outcome, tone) =>
  h('li', { class: `step is-${state}`, 'aria-busy': state === 'running' },
    h('div', { class: 'step-head' }, h('b', { class: 'step-n' }, n), h('h2', {}, title), h('span', { class: 'step-sub' }, sub)),
    h('div', { class: 'step-body' }, body),
    h('p', { class: `step-out ${tone ? `t-${tone}` : ''}` }, outcome));

export function renderSteps(run, rules, busyText) {
  const running = run?.status === 'running';
  const noGear = run?.result?.path === 'no-gear';
  const first = run?.first;
  const views = run?.views || [];
  const alert = views.find((v) => v.alert);
  const done = run?.status === 'done';
  const result = run?.result;

  // 1. 첫 사진
  const [score, cut] = first ? pair(first.score, first.cut) : [null, rules.resnetCut.toFixed(2)];
  const bar = h('div', { class: 'meter' },
    h('div', { class: 'meter-track' }, h('i', { class: 'meter-fill' }), h('i', { class: 'meter-cut' })),
    h('span', { class: 'meter-label' }, `기준 ${cut}`));
  bar.querySelector('.meter-cut').style.left = bar.querySelector('.meter-label').style.left = `${rules.resnetCut * 100}%`;
  if (first) bar.querySelector('.meter-fill').style.width = `${first.score * 100}%`;
  const over = first && first.score >= first.cut;
  bar.classList.toggle('over', !!over);
  const one = step('1', '첫 사진', 'ResNet-18 컨피던스',
    first || noGear ? 'done' : running ? 'running' : 'idle',
    [h('strong', { class: `big ${over ? 't-defect' : ''}` }, score ?? '–'), bar],
    noGear ? '기어를 찾지 못했습니다' : first ? (over ? '기준 이상이라 불량' : '기준보다 낮아 조명을 바꿔 확인')
      : running ? (busyText || '첫 사진을 보는 중') : '첫 사진 한 장으로 먼저 판정', over ? 'defect' : null);

  // 2. 조명 바꿔 보기
  const active = first && !over && !noGear;
  const nextLight = running && active && !alert ? run.gear.lights.find((l) => !views.some((v) => v.light === l)) : null;
  const settled = done || alert || over;
  const cells = rules.lights.map((light) => {
    const view = views.find((v) => v.light === light);
    const [text, cls] = !view && over && light === first.light ? ['첫 사진', 'seen'] : view ? (view.alert ? ['경보', 'alert'] : ['통과', 'seen'])
      : light === nextLight ? ['보는 중', 'busy']
        : !run.gear.lights.includes(light) ? ['사진 없음', 'skip']
        : settled && (alert || over) ? ['검사 생략', 'skip']
          : noGear ? ['', 'wait'] : settled ? ['사진 없음', 'skip'] : ['', 'wait'];
    return h('li', { class: `cell ${cls}` }, h('span', {}, light),
      view ? [h('small', {}, text), h('b', {}, pair(view.score, view.cut)[0])] : h('em', {}, text || '–'));
  });
  const skipped = run.gear.lights.length - views.length;
  const two = step('2', '조명 바꿔 보기', `U-Net 컨피던스 · 기준 ${rules.unetCut.toFixed(2)}`,
    over || noGear ? 'skipped' : alert || (done && active) ? 'done' : running && active ? 'running' : 'idle',
    h('ol', { class: 'cells' }, cells),
    over ? '첫 사진에서 검사를 마쳤습니다'
      : noGear ? '판정하지 않았습니다'
        : alert ? `조명 ${alert.light}에서 경보${skipped ? `, 나머지 ${skipped}장은 검사하지 않았습니다` : ''}`
          : done ? `${views.length}장 모두 기준보다 낮음`
            : running && active ? `조명 ${nextLight ?? ''} 사진을 보는 중` : '경보가 나올 때까지 한 장씩 확인', alert ? 'hold' : null);

  // 3. 위치 비교
  const compare = run?.compare || result?.compare;
  let body = h('strong', { class: 'big' }, '–');
  let out = `두 위치가 ${px(rules.radius)} 안이면 불량`;
  let state = 'idle';
  let tone = null;
  if (compare) {
    state = 'done';
    tone = compare.same ? 'defect' : 'normal';
    const [d, r] = pair(compare.distance, compare.radius, 1);
    body = [h('strong', { class: `big t-${tone}` }, `${d}px`), h('span', { class: 'limit' }, `허용 ${r}px`)];
    out = compare.same ? '같은 위치를 반복해서 의심' : '다른 위치라 정상 유지';
  } else if (done) {
    state = 'skipped';
    out = { 'first-photo': '비교하지 않습니다', 'single-alert': '비교할 앞 사진이 없습니다',
      'no-alert': '경보가 없어 비교하지 않습니다', 'no-gear': '판정하지 않았습니다' }[result.path];
  } else if (running && alert) { state = 'running'; out = '의심 위치를 비교하는 중'; }
  return [one, two, step('3', '위치 비교', '경보와 앞 사진', state, body, out, tone)];
}

const task = (title, ...lines) => h('section', { class: 'state' }, h('h2', {}, title), lines.map((t) => h('p', {}, t)));

export function renderBusy(engineState, retry) {
  if (engineState.phase === 'error') {
    return [task('검사할 수 없습니다', '모델을 쓸 수 없어 판정하지 않았습니다.'), h('button', { type: 'button', onclick: retry }, '다시 시도')];
  }
  if (engineState.phase !== 'ready') return [task('모델 준비 중', '준비가 끝나면 이 기어를 바로 검사합니다.')];
  return [task('검사 중', '모델이 사진을 보고 있습니다.')];
}

export function renderFailed(message, retry) {
  return [h('section', { class: 'state', role: 'alert' }, h('h2', {}, '검사를 마치지 못했습니다'), h('p', {}, message), h('p', {}, '판정하지 않았습니다.')),
    h('button', { type: 'button', onclick: retry }, '다시 검사')];
}

export function renderResult(ctx) {
  const { run, saved, locked } = ctx;
  const { result, draft, gear } = run;
  const unchanged = saved && draft.decision === saved.decision;
  const waiting = result.hold && !saved;
  const status = h('section', { class: 'verdict' },
    h('div', { class: 'status-line' }, h('h2', {}, 'AI 의견'),
      h('span', { class: waiting ? 'pending' : 'auto' },
        saved ? '판정 저장됨' : waiting ? '사람 확인 필요' : '자동 판정 완료')),
    h('p', { class: `opinion t-${result.verdict || 'none'}` }, VERDICT[result.verdict] || '판정 안 함'),
    h('p', { class: 'why' }, reasonText(result, ctx.lightCount)),
    !result.verdict && gear.leftOut?.map((t) => h('p', { class: 'left-out' }, t)),
    result.hold && result.verdict && h('p', { class: 'hold-why' }, result.quality.reasons.map(qualityText).join(' ')),
    result.verdict && !locked && h('button', { type: 'button', id: 'btn-detail', onclick: ctx.onDetails },
      `판정 과정 보기  ·  사진 ${result.photosUsed}장`, h('span', { 'aria-hidden': 'true' }, '›')));

  if (locked) return [status, task('전체 검사 중', '검사가 끝나면 기어 목록에서 결과를 확인할 수 있습니다.')];

  const choice = (value, key) => h('button', {
    type: 'button', class: `choice c-${value}`, 'data-choice': value, 'aria-pressed': String(draft.decision === value),
    onclick: () => ctx.onDecision(value),
  }, VERDICT[value], h('kbd', { 'aria-hidden': 'true' }, key));

  const form = h('section', { class: 'decide' },
    h('h2', {}, '검사자 판정'),
    h('div', { class: 'choices', role: 'group', 'aria-label': '검사자 판정' }, choice('normal', '1'), choice('defect', '2'), choice('hold', '3')),
    h('button', { type: 'button', class: 'primary', 'data-save': true,
      disabled: !draft.decision, onclick: unchanged ? ctx.onNext : ctx.onSave },
      unchanged ? '다음 기어' : saved ? '수정한 판정 저장' : gear.truth ? '저장하고 정답 보기' : '판정 저장',
      h('kbd', { 'aria-hidden': 'true' }, 'Enter')));

  const answer = saved && gear.truth && h('section', { class: 'answer' },
    h('p', { class: 'answer-main' }, '데이터셋 정답 ', h('b', { class: `t-${gear.truth}` }, VERDICT[gear.truth]),
      h('span', { class: 'answer-ref' }, `데이터셋 번호 ${gear.ref}`)),
    h('p', {}, `AI ${result.verdict === gear.truth ? '일치' : '불일치'}  ·  검사자 ${VERDICT[saved.decision]}`),
    ctx.maskNote && h('p', { class: 'dim' }, ctx.maskNote));
  return [status, answer, form].filter(Boolean);
}
