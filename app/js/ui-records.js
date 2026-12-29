// 검사 기록 패널: 표, 정답 대조 요약, CSV.
import { $, h, VERDICT } from './ui-dom.js';
import { toCsv } from './store.js';

const time = (iso) => {
  const d = new Date(iso);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
};
const aiText = (r) => VERDICT[r.ai] || '판정 안 함';

// 검사자의 정답률은 정답을 보기 전 첫 판정으로만 센다.
function inspectorScore(records) {
  const seen = new Set();
  const score = { agreed: 0, judged: 0, held: 0 };
  for (const r of records) {
    if (!r.truth || seen.has(r.gearId)) continue;
    seen.add(r.gearId);
    if (r.decision === 'hold') score.held++;
    else { score.judged++; if (r.decision === r.truth) score.agreed++; }
  }
  return score;
}

export function setupRecords({ store, gears }) {
  const dialog = $('records');

  function aiSummary() {
    const all = gears().filter((g) => g.truth);
    const done = all.filter((g) => g.done);
    if (!all.length || done.length < all.length) {
      return h('p', { class: 'dim' }, `기어 ${all.length}개를 모두 검사하면 AI와 정답을 대조한 합계가 나옵니다. 지금 ${done.length}개.`);
    }
    const count = (test) => done.filter((g) => test(g.done.result.verdict, g.truth)).length;
    return stats([
      ['AI 정답 일치', `${count((v, t) => v === t)} / ${done.length}`],
      ['정상을 불량으로', `${count((v, t) => v === 'defect' && t === 'normal')}`],
      ['불량을 놓침', `${count((v, t) => v !== 'defect' && t === 'defect')}`],
    ]);
  }

  const stats = (rows) => h('dl', { class: 'stats' }, rows.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v))));

  function download() {
    const header = ['시각', '기어', 'AI 의견', 'AI 확인 요청', '검사자 판정', '이유', '걸린 시간(초)', '데이터셋 번호', '데이터셋 정답', '정답 확인 뒤 수정'];
    const rows = store.all().map((r) => [time(r.at), r.label, aiText(r), r.aiHold ? '확인 필요' : '자동 판정',
      VERDICT[r.decision], r.reason || '', r.seconds.toFixed(1), r.ref || '', VERDICT[r.truth] || '', r.revised ? '예' : '']);
    const url = URL.createObjectURL(new Blob([toCsv(header, rows)], { type: 'text/csv;charset=utf-8' }));
    const link = h('a', { href: url, download: `codevision-${time(new Date().toISOString()).replace(/[: ]/g, '-')}.csv` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  function render() {
    const records = store.all();
    const mine = inspectorScore(records);
    dialog.replaceChildren(
      h('div', { class: 'dialog-head' },
        h('h2', { id: 'records-title' }, `검사 기록 ${records.length}건`),
        h('button', { type: 'button', onclick: () => dialog.close() }, '닫기')),
      store.problem && h('p', { class: 'warn' }, store.problem) || '',
      h('section', { class: 'summary' },
        h('div', {}, h('h3', {}, 'AI와 정답 대조'), aiSummary()),
        h('div', {}, h('h3', {}, '검사자와 정답 대조'),
          mine.judged + mine.held
            ? stats([['검사자 정답 일치', `${mine.agreed} / ${mine.judged}`], ['판단 보류', `${mine.held}`]])
            : h('p', { class: 'dim' }, '판정을 저장하면 정답과 대조합니다. 정답을 보기 전 첫 판정만 셉니다.'))),
      h('div', { class: 'table-wrap', tabindex: '0', role: 'region', 'aria-label': '기록 표' },
        records.length
          ? h('table', {},
            h('thead', {}, h('tr', {}, ['시각', '기어', 'AI 의견', '검사자 판정', '정답', '걸린 시간'].map((t) => h('th', { scope: 'col' }, t)))),
            h('tbody', {}, records.toReversed().map((r) => h('tr', {},
              h('td', {}, time(r.at).slice(5)),
              h('td', {}, r.label),
              h('td', { class: `v-${r.ai}` }, aiText(r)),
              h('td', { class: `v-${r.decision}` }, VERDICT[r.decision], r.revised && h('small', {}, ' 수정')),
              h('td', { class: `v-${r.truth}` }, VERDICT[r.truth] || '–', r.ref && h('small', {}, ` ${r.ref}`)),
              h('td', { class: 'num' }, `${r.seconds.toFixed(1)}초`)))))
          : h('p', { class: 'empty' }, '저장한 판정이 없습니다. 기어를 검사한 뒤 오른쪽에서 판정을 저장하면 여기에 쌓입니다.')),
      h('div', { class: 'dialog-foot' },
        h('button', { type: 'button', disabled: !records.length, onclick: download }, 'CSV 내려받기')));
  }

  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  return {
    open() { render(); dialog.showModal(); },
    refresh() { if (dialog.open) render(); },
  };
}
