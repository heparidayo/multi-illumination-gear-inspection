// 화면 쪽에서 쓰는 엔진. 계산은 모두 engine.worker.js가 한다.

const CRASHED = '검사 엔진이 멈췄습니다. 다시 준비해 주세요.';

// threads는 시험용이다. 비워 두면 워커가 컴퓨터에 맞게 정한다.
// 준비된 뒤에 엔진이 멈추면 onStatus로 'error'를 알리고, 남은 요청과 그 뒤 요청은 모두 실패한다.
// 그때는 createEngine을 다시 부르면 새 워커로 시작한다.
export async function createEngine({ onStatus = () => {}, threads } = {}) {
  const worker = new Worker(new URL('./engine.worker.js', import.meta.url), { type: 'module' });
  const waiting = new Map();
  let nextId = 0, dead = null, ready = null;

  const stop = error => {
    if (dead) return;
    dead = error;
    worker.terminate();
    for (const { reject } of waiting.values()) reject(dead);
    waiting.clear();
  };
  const crash = (message, detail) => {
    if (dead) return;
    stop(new Error(ready ? CRASHED : message, { cause: detail }));
    // 준비 중에 멈춘 경우는 아래 catch가 알린다.
    if (ready) onStatus({ phase: 'error', loaded: 0, total: 0, message: CRASHED });
  };
  worker.onmessage = ({ data }) => {
    if (dead) return;
    if (data.type === 'status') return onStatus(data.status);
    if (data.type === 'failure') return crash(data.message, data.message); // 입력은 아래에서 걸렀으므로 엔진 고장이다
    const request = waiting.get(data.id);
    waiting.delete(data.id);
    request?.resolve(data.value);
  };
  worker.onerror = event => {
    event.preventDefault();
    crash(`검사 엔진을 실행하지 못했습니다. app/js와 app/vendor/ort 폴더를 확인하세요.${event.message ? ` (${event.message})` : ''}`, event.message);
  };
  worker.onmessageerror = () => crash('검사 엔진과 데이터를 주고받지 못했습니다.');

  const call = (type, extra) => new Promise((resolve, reject) => {
    if (dead) return reject(dead);
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, type, ...extra }); // 사진은 복사해서 보낸다. 호출자가 계속 쓴다.
  });
  const ask = async (type, gray) => {
    if (!(gray instanceof Uint8Array) || gray.length !== 512 * 512) throw new RangeError('512×512 흑백 사진이 필요합니다.');
    return call(type, { gray });
  };

  try {
    ready = await call('init', { threads });
  } catch (error) {
    stop(error);
    onStatus({ phase: 'error', loaded: 0, total: 0, message: error.message });
    throw error;
  }
  onStatus({ phase: 'ready', loaded: ready.loaded, total: ready.total, message: '모델 준비 완료' });
  return {
    threads: ready.threads,
    resnet: gray => ask('resnet', gray),
    unet: gray => ask('unet', gray),
    close: () => stop(new Error('검사 엔진을 닫았습니다.')),
  };
}
