// engine.js against a stand-in Worker: crash handling and recovery.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../app/js/engine.js';

const GRAY = new Uint8Array(512 * 512), workers = [];
let failInit = false;
globalThis.Worker = class {
  constructor() { workers.push(this); this.sent = []; }
  terminate() { this.terminated = true; }
  reply(data) { this.onmessage({ data }); }
  postMessage(message) {
    this.sent.push(message);
    if (message.type !== 'init') return;
    queueMicrotask(() => (failInit
      ? this.reply({ type: 'failure', id: message.id, message: '모델 파일을 찾지 못했습니다' })
      : this.reply({ type: 'result', id: message.id, value: { loaded: 1, total: 1, threads: 1 } })));
  }
};
async function start() {
  const statuses = [], engine = await createEngine({ onStatus: s => statuses.push(s) });
  return { engine, statuses, worker: workers.at(-1) };
}

for (const [name, crash] of [
  ['uncaught worker error', w => w.onerror({ message: 'boom', preventDefault() {} })],
  ['failed model run', w => w.reply({ type: 'failure', id: 1, message: 'Aborted()' })],
]) {
  test(`${name}: reports once, rejects everything, and a new engine works`, async () => {
    const { engine, statuses, worker } = await start();
    const pending = [engine.resnet(GRAY), engine.unet(GRAY)].map(p => assert.rejects(p, /검사 엔진이 멈췄습니다/));
    await Promise.resolve();
    crash(worker);
    worker.onerror({ message: 'again', preventDefault() {} });
    await Promise.all(pending);
    await assert.rejects(engine.unet(GRAY), /검사 엔진이 멈췄습니다/);
    assert.deepEqual(statuses.map(s => s.phase), ['ready', 'error']);
    assert.match(statuses[1].message, /검사 엔진이 멈췄습니다/);
    assert.equal(worker.terminated, true);

    const next = await start();
    assert.notEqual(next.worker, worker);
    const run = next.engine.resnet(GRAY);
    await Promise.resolve();
    next.worker.reply({ type: 'result', id: next.worker.sent.at(-1).id, value: { score: 0.5, ms: 1 } });
    assert.deepEqual(await run, { score: 0.5, ms: 1 });
  });
}

test('failure while starting reports its own message once', async () => {
  failInit = true;
  const statuses = [];
  await assert.rejects(createEngine({ onStatus: s => statuses.push(s) }), /모델 파일/);
  failInit = false;
  assert.deepEqual(statuses.map(s => [s.phase, s.message]), [['error', '모델 파일을 찾지 못했습니다']]);
});

test('a wrong picture is refused without stopping the engine; close is not an error', async () => {
  const { engine, statuses } = await start();
  await assert.rejects(engine.unet(new Uint8Array(4)), RangeError);
  engine.close();
  await assert.rejects(engine.unet(GRAY), /닫았습니다/);
  assert.deepEqual(statuses.map(s => s.phase), ['ready']);
});
