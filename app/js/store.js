// 검사자 판정 기록. 이 브라우저의 localStorage에만 남는다.
const KEY = 'codevision.records.v1';
const BACKUP = 'codevision.records.unreadable';

const VERDICTS = ['normal', 'defect', null];
const text = (v) => typeof v === 'string' && v !== '';
const optional = (v) => v == null || typeof v === 'string';
const valid = (r) => !!r && typeof r === 'object' &&
  text(r.gearId) && text(r.label) && text(r.at) && !Number.isNaN(Date.parse(r.at)) &&
  VERDICTS.includes(r.ai) && typeof r.aiHold === 'boolean' && text(r.path) &&
  ['normal', 'defect', 'hold'].includes(r.decision) && optional(r.reason) &&
  Number.isFinite(r.seconds) && r.seconds >= 0 &&
  VERDICTS.includes(r.truth) && optional(r.ref) && typeof r.revised === 'boolean';

export function createStore() {
  let records = [];
  let problem = null;

  function read() {
    const raw = localStorage.getItem(KEY);
    if (raw === null) return [];
    let data;
    try { data = JSON.parse(raw); } catch { data = null; }
    const good = Array.isArray(data) ? data.filter(valid) : [];
    if (!Array.isArray(data) || good.length !== data.length) {
      problem = '이전 검사 기록 일부를 읽지 못해 빼고 열었습니다.';
      try {
        // 읽지 못한 원본은 버리지 않고 따로 둔다.
        localStorage.setItem(BACKUP, raw);
        problem += ' 원본은 이 브라우저에 따로 남겨 두었습니다.';
      } catch { /* 원본을 옮기지 못해도 읽은 기록은 보여 준다 */ }
    }
    return good;
  }

  function write(next) {
    records = next;
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
      problem = null;
      return true;
    } catch {
      problem = '판정을 이 브라우저에 저장하지 못했습니다. 새로고침하면 사라지니 검사 기록에서 CSV를 내려받으세요.';
      return false;
    }
  }

  function reload() {
    try { records = read(); }
    catch { problem = '이 브라우저에서 저장 공간을 쓸 수 없습니다. 판정은 창을 닫으면 사라집니다.'; }
  }
  reload();

  return {
    get problem() { return problem; },
    all: () => records.slice(),
    // 정답을 보기 전에 남긴 첫 판정과 가장 최근 판정은 다를 수 있다.
    first: (gearId) => records.find((r) => r.gearId === gearId) || null,
    latest: (gearId) => records.findLast((r) => r.gearId === gearId) || null,
    add: (record) => write([...records, record]),
    clear() {
      records = [];
      try {
        localStorage.removeItem(KEY);
        problem = null;
        return true;
      } catch {
        problem = '이 브라우저에 남은 검사 기록을 지우지 못했습니다. 새로고침하면 다시 나타날 수 있습니다.';
        return false;
      }
    },
    // 다른 창에서 바뀐 기록을 따라간다.
    onExternalChange(fn) {
      window.addEventListener('storage', (e) => {
        if (e.key === KEY || e.key === null) { reload(); fn(); }
      });
    },
  };
}

// 엑셀이 수식으로 읽을 수 있는 글자로 시작하면 작은따옴표를 붙인다.
function cell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r\n]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(header, rows) {
  return '\uFEFF' + [header, ...rows].map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
