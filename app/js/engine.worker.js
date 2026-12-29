// 모델을 실행하는 워커. 모든 파일은 이 앱 폴더에서만 읽는다.
import * as ort from '../vendor/ort/ort.wasm.min.mjs';
import { resnetInput, unetInput, sigmoid, topMean, peakOf } from './pixels.js';
import { RULES } from './pipeline.js';

const VENDOR = new URL('../vendor/ort/', import.meta.url);
export const MODELS = {
  resnet: new URL('../models/resnet18.onnx', import.meta.url),
  unet: new URL('../models/unet.onnx', import.meta.url),
};

export function configureOrt(threads) {
  // mjs와 wasm은 ort.wasm.min.mjs와 같은 배포본(1.31.1)이어야 한다.
  ort.env.wasm.wasmPaths = {
    mjs: new URL('ort-wasm-simd-threaded.mjs', VENDOR).href,
    wasm: new URL('ort-wasm-simd-threaded.wasm', VENDOR).href,
  };
  ort.env.wasm.numThreads = threads;
}

export const createSession = bytes =>
  ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });

async function run(session, data, dims) {
  const input = new ort.Tensor('float32', data, dims);
  const outputs = await session.run({ [session.inputNames[0]]: input });
  return outputs[session.outputNames[0]].data; // 두 모델 모두 sigmoid 전 값을 낸다
}

export async function runResnet(session, gray512) {
  const started = performance.now();
  const [score] = sigmoid(await run(session, resnetInput(gray512), [1, 3, 224, 224]));
  return { score, ms: performance.now() - started };
}

export async function runUnet(session, gray512) {
  const started = performance.now();
  const map = sigmoid(await run(session, unetInput(gray512), [1, 1, 256, 256]));
  const score = topMean(map, RULES.topK), peak = peakOf(map);
  return { score, peak, map, ms: performance.now() - started };
}

// 코어 수의 절반까지, 최대 8. SharedArrayBuffer를 못 쓰는 환경이면 1.
export function pickThreads(requested) {
  if (!globalThis.crossOriginIsolated) return 1;
  return requested ?? Math.max(1, Math.min(8, Math.floor((navigator.hardwareConcurrency || 2) / 2)));
}

function startWorker() {
  const status = value => self.postMessage({ type: 'status', status: value });

  // 두 모델을 함께 받는다. 전체 크기를 먼저 알아야 진행률이 뒤로 가지 않는다.
  async function download() {
    const files = await Promise.all(Object.entries(MODELS).map(async ([name, url]) => {
      const missing = `모델 파일을 찾지 못했습니다: models/${url.pathname.split('/').pop()}. app/models 폴더를 확인하세요.`;
      let response;
      try { response = await fetch(url); } catch (cause) {
        throw new Error(`모델 파일을 읽지 못했습니다. START.cmd 창이 열려 있는지 확인하세요. (${url.pathname.split('/').pop()})`, { cause });
      }
      if (!response.ok) throw new Error(missing);
      return { name, response, size: Number(response.headers.get('content-length')) || 0 };
    }));
    const total = files.every(f => f.size) ? files.reduce((sum, f) => sum + f.size, 0) : 0;
    let loaded = 0;
    const report = () => status({ phase: 'download', loaded, total, message: '모델을 불러오는 중입니다.' });
    report();
    const bytes = {};
    await Promise.all(files.map(async ({ name, response }) => {
      const chunks = [];
      const reader = response.body.getReader();
      for (let part = await reader.read(); !part.done; part = await reader.read()) {
        chunks.push(part.value);
        loaded += part.value.length;
        report();
      }
      bytes[name] = new Uint8Array(await new Blob(chunks).arrayBuffer());
    }));
    return { bytes, loaded, total };
  }

  async function init(requested) {
    const threads = pickThreads(requested);
    configureOrt(threads);
    const { bytes, loaded, total } = await download();
    status({ phase: 'compile', loaded, total, message: '모델을 준비하는 중입니다.' });
    const sessions = {};
    for (const name of Object.keys(MODELS)) {
      try { sessions[name] = await createSession(bytes[name]); } catch (cause) {
        throw new Error(`모델을 준비하지 못했습니다. app/models와 app/vendor/ort 폴더의 파일을 확인하세요. (${name}: ${cause?.message ?? cause})`);
      }
    }
    // 첫 실행은 메모리 준비 때문에 느리다. 검사 시간에 섞이지 않게 미리 한 번 돌린다.
    const blank = new Uint8Array(512 * 512);
    await runResnet(sessions.resnet, blank);
    await runUnet(sessions.unet, blank);
    return { sessions, loaded, total, threads };
  }

  let sessions = null;
  let queue = Promise.resolve();
  const handle = async ({ id, type, gray, threads }) => {
    try {
      if (type === 'init') {
        const ready = await init(threads);
        sessions = ready.sessions;
        self.postMessage({ type: 'result', id, value: { loaded: ready.loaded, total: ready.total, threads: ready.threads } });
        return;
      }
      if (!sessions) throw new Error('모델이 아직 준비되지 않았습니다.');
      const value = type === 'resnet' ? await runResnet(sessions.resnet, gray) : await runUnet(sessions.unet, gray);
      self.postMessage({ type: 'result', id, value }, value.map ? [value.map.buffer] : []);
    } catch (error) {
      self.postMessage({ type: 'failure', id, message: error?.message ?? String(error) });
    }
  };
  // 한 번에 하나씩, 받은 순서대로 실행한다.
  self.onmessage = ({ data }) => { queue = queue.then(() => handle(data)); };
}

// Node 테스트에서는 위 함수만 가져다 쓴다.
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) startWorker();
