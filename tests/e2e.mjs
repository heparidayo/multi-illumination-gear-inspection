// Browser smoke test, one to two minutes. Starts its own server and Edge, and stops both.
//   npm install playwright-core      (in any folder outside this app)
//   set PLAYWRIGHT_CORE=<that folder>\node_modules\playwright-core
//   node tests\e2e.mjs
// EDGE_PATH overrides the browser. Exit code 0 means every check passed.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const core = process.env.PLAYWRIGHT_CORE && resolve(process.env.PLAYWRIGHT_CORE);
if (!core || !existsSync(join(core, 'package.json'))) {
  console.error('playwright-core not found. Run "npm install playwright-core" in a folder outside this app,\n' +
    'then set PLAYWRIGHT_CORE to <that folder>\\node_modules\\playwright-core.');
  process.exit(2);
}
const { chromium } = createRequire(join(core, 'package.json'))(core);
const edge = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const golden = JSON.parse(readFileSync(join(root, 'tests/golden.json'), 'utf8'));
const { gears } = JSON.parse(readFileSync(join(root, 'app/data/gears.json'), 'utf8'));
const want = new Map(golden.gears.map(g => [g.gear_id, g]));
const VERDICT = { defect: '불량', normal: '정상' };
const REASON = {
  'first-photo': /^첫 사진의 컨피던스/, 'same-spot': /^동일 위치에서 이상 징후가 반복되었습니다/, 'different-spot': /^동일 위치에서 이상 징후가 반복되지 않았습니다/,
  'single-alert': /^첫 사진에서 바로 경보/, 'no-alert': /^조명 6개 모두/,
};

let failed = 0;
const check = (name, problems) => {
  const list = [problems].flat().filter(Boolean);
  if (list.length) failed++;
  console.log(`${list.length ? 'FAIL' : 'PASS'}  ${name}${list.length ? `\n      ${list.join('\n      ')}` : ''}`);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const reachable = port => new Promise(done => {
  const socket = net.connect(port, '127.0.0.1', () => { socket.destroy(); done(true); });
  socket.on('error', () => done(false));
});
async function freePort() {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port;
}

// Anything that sticks out of its box, or two neighbours lying over each other.
const layoutProblems = () => {
  const found = [], shown = e => e.getClientRects().length && !e.closest('.sr');
  if (document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight) found.push('page scrolls');
  for (const e of document.querySelectorAll('#app *')) {
    if (shown(e) && e.clientWidth && e.scrollWidth > e.clientWidth + 1) found.push(`clipped: ${e.className || e.tagName} "${e.textContent.trim().slice(0, 24)}"`);
  }
  const groups = ['.top > *, .top-actions > *', '.cell, .cell > *', '.pane-head > *, .lights button', '.tools > *, .tools button', '.pane-info > *',
    '.live > *', '.foot > *', '.decide > *, .choice, .chip', '.step', '.step-head > *, .step-body > *, .step-out', '.filter button'];
  for (const group of groups) {
    const items = [...document.querySelectorAll(group)].filter(shown).map(e => [e, e.getBoundingClientRect()]).filter(([, r]) => r.width);
    items.forEach(([a, r], i) => items.slice(i + 1).forEach(([b, s]) => {
      if (!a.contains(b) && Math.min(r.right, s.right) - Math.max(r.left, s.left) > 1.5 && Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top) > 1.5) {
        found.push(`overlap: "${a.textContent.trim().slice(0, 16)}" and "${b.textContent.trim().slice(0, 16)}"`);
      }
    }));
  }
  return found;
};

const started = Date.now();
const port = await freePort();
const server = spawn(`${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
  ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'tools/serve.ps1'), '-NoBrowser', '-Port', String(port)],
  { stdio: 'ignore', windowsHide: true });
const serverGone = once(server, 'exit');
let browser;
try {
  for (let i = 0; !(await reachable(port)); i++) {
    if (i > 100 || server.exitCode !== null) throw new Error('serve.ps1 did not start');
    await sleep(150);
  }
  browser = await chromium.launch({ executablePath: edge, headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1366, height: 768 } })).newPage();
  page.setDefaultTimeout(30000);
  const problems = [];
  page.on('pageerror', e => problems.push(e.message));
  page.on('console', m => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('request', r => { if (!r.url().startsWith(`http://127.0.0.1:${port}/`) && !/^(data|blob):/.test(r.url())) problems.push(`outside request ${r.url()}`); });
  // The app announces every finished gear to screen readers. Keep them all.
  await page.addInitScript(() => {
    const Real = window.Worker;
    window.workers = [];
    window.Worker = class extends Real { constructor(...args) { super(...args); window.workers.push(this); } };
  });
  await page.addInitScript(() => addEventListener('DOMContentLoaded', () => {
    window.announced = [];
    const el = document.getElementById('announce');
    new MutationObserver(() => window.announced.push(el.textContent)).observe(el, { childList: true });
  }));
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.locator('#engine.is-ready').waitFor();

  const snapshot = async name => {
    if (process.env.CV_SCREENSHOTS) await page.screenshot({ path: join(process.env.CV_SCREENSHOTS, name + '.png') });
  };
  await page.waitForFunction(() => document.querySelectorAll('.thumb canvas').length === 4);
  await snapshot('01_home');
  // The landing page and preset switcher both start the actual model.
  const clickPreset = async i => {
    await page.locator('#quick button').nth(i).click();
    await page.locator('.opinion').waitFor();
  };
  await page.locator('.examples button').first().click();
  await page.locator('.opinion').waitFor();
  check('one click to compare', [!(await page.locator('#live').innerText()).includes('1.4px') && 'wrong distance',
    (await page.locator('#picker').isVisible()) && 'list obscures images']);
  check('same location explanation', (await page.locator('#result .why').innerText()) !== '동일 위치에서 이상 징후가 반복되었습니다.' && 'wrong explanation');
  await snapshot('02_compare');
  const prevGear = page.locator('#btn-prev'), nextGear = page.locator('#btn-next');
  check('first gear', !(await prevGear.isDisabled()) && 'previous enabled on first gear');
  await clickPreset(1);
  check('second preset', !(await page.locator('#live').innerText()).includes('65.8px') && 'wrong distance');
  check('normal verdict without redundant distance', [
    (await page.locator('.opinion').innerText()) !== '정상' && 'wrong verdict',
    (await page.locator('#result .why').innerText()) !== '동일 위치에서 이상 징후가 반복되지 않았습니다.' && 'wrong explanation',
    !(await page.locator('#btn-detail').isVisible()) && 'missing details',
  ]);
  await snapshot('06_normal');
  await clickPreset(2);
  check('early exit has no invented comparison', [await page.locator('#pane-right').isVisible() && 'second photo visible', await page.locator('#tg-heat').isVisible() && 'unexpected heatmap']);
  await clickPreset(3);
  check('no alert', !(await page.locator('#live').innerText()).includes('위치 비교 생략') && 'misleading comparison');
  await page.keyboard.press('Digit1');
  for (const [button, label] of [[nextGear, '05'], [nextGear, '06'], [prevGear, '05']]) {
    await button.click();
    await page.locator('.opinion').waitFor();
    check('page to ' + label, [
      (await page.locator('#position').textContent()) !== label + ' / 38' && 'wrong position',
      (await page.locator('#current').textContent()) !== '기어 ' + label && 'wrong gear',
      (await page.locator('#picker').isVisible()) && 'picker opened',
      (await page.evaluate(() => JSON.parse(localStorage.getItem('codevision.records.v1') || '[]').length)) && 'unexpected save',
    ]);
  }
  await snapshot('05_navigation');
  await page.locator('#btn-list').click();
  await page.locator('#list .row').last().click();
  await page.locator('.opinion').waitFor();
  check('last gear', !(await nextGear.isDisabled()) && 'next enabled on last gear');
  await page.locator('#btn-reset').click();
  // Full run
  const batch = page.locator('#btn-batch');
  const batchStart = Date.now();
  await batch.dblclick(); // the second click must not stop the run
  await page.waitForFunction(() => /^멈추기/.test(document.querySelector('#btn-batch').textContent));
  await page.waitForFunction(() => document.querySelector('#btn-batch').textContent === '전체 검사', null, { timeout: 300000 }); // slow when the computer is busy
  await page.locator('#picker[open]').waitFor();
  console.log('Batch seconds', (Date.now()-batchStart)/1000);
  check('automatic batch summary', !(await page.locator('#score').innerText()).includes('37 / 38') && 'missing score');
  await snapshot('04_summary');
  await page.locator('#filter-hold').click();
  check('review queue', (await page.locator('#list .row:visible').count()) !== golden.totals.hold && 'wrong queue');
  await page.locator('#filter-all').click();
  await page.locator('#close-list').click();
  const announced = await page.evaluate(() => window.announced);
  check('full run: 38 verdicts, paths, holds, distances', gears.map(({ id, label }) => {
    const g = want.get(id), text = announced.find(t => t.startsWith(`기어 ${label}. `));
    if (!text) return `${id}: not announced`;
    const [, hold, verdict, reason] = text.match(/^기어 \S+\. (.+?)\. AI 의견 (.+?)\. (.+)$/);
    const ok = hold === (g.hold ? '사람 확인 필요' : '자동 판정 완료') && verdict === VERDICT[g.verdict] && REASON[g.path].test(reason) &&
      (g.distance === null || reason.includes(`${g.distance.toFixed(1)}px`));
    return ok ? null : `${id}: ${text}`;
  }));
  const totals = (await page.locator('#totals dd').allTextContents()).join('\n'), t = golden.totals;
  check('full run: totals', [`${t.gears} / ${t.gears}`, `${t.photos}장`, `${t.gears - t.hold}`, `${t.hold}`]
    .filter(v => !totals.split('\n').includes(v)).map(v => `${v} missing in ${JSON.stringify(totals)}`));

  // A shown score may carry extra digits near a cut, never fewer than two.
  const near = (text, value) => { const m = text.match(/\d\.(\d{2,5})(?!\d)/); return !!m && Math.abs(m[0] - value) <= 0.5 * 10 ** -m[1].length + 1e-4; };
  const open = async id => {
    const { label } = gears.find(g => g.id === id);
    await page.evaluate(() => { window.announced.length = 0; });
    if (!(await page.locator('#picker').isVisible())) await page.locator('#btn-list:visible, #all-gears:visible').click();
    await page.locator('#list .row').filter({ has: page.locator('.row-name', { hasText: new RegExp(`^${label}$`) }) }).click();
    await page.waitForFunction(l => window.announced.some(a => a.startsWith(`기어 ${l}. `)), label);
  };
  for (const { id } of gears.filter(g => g.example)) {
    await open(id);
    await page.locator('#btn-detail').click();
    const g = want.get(id), first = await page.locator('.step .big').first().innerText();
    const cells = await page.locator('.cell').allInnerTexts();
    await page.locator('#close-detail').click();
    const seen = g.path === 'first-photo' ? 0 : g.photos_used;
    check(`example ${id}: ${g.path}`, [
      !near(first, g.resnet) && `ResNet ${first}, expected ${g.resnet}`,
      ...g.views.slice(0, seen).map((v, i) => !near(cells[i].replace(/^\d+/, ''), v.score) && `${v.light} ${cells[i]}, expected ${v.score}`),
      cells.filter(c => /\d\.\d\d/.test(c)).length !== seen && `scores shown for more than ${seen} photos`]);
  }

  // Changing a light must change positions, distance and the same-spot text.
  await open('060'); // golden.json has all six photos of this gear
  const views = want.get('060').views, lines = new Set();
  for (const [left, right] of [['505', '501'], ['511', '501'], ['511', '507'], ['503', '507']]) {
    for (const [side, light] of [['left', left], ['right', right]]) await page.locator(`#pane-${side} .lights`).selectOption(light);
    const [a, b] = [left, right].map(l => views.find(v => v.light === l).peak), distance = Math.hypot(a.x - b.x, a.y - b.y);
    const expected = `${distance.toFixed(1)}px`;
    const live = page.locator('#live');
    await live.filter({ hasText: `조명 ${left} · ${right}` }).filter({ hasText: '거리' }).waitFor();
    const line = await live.innerText(), info = await page.locator('.pane-info .num').evaluateAll(els => els.map(el => el.title));
    lines.add(line);
    check(`light ${left}/${right}: ${expected}`, [
      !line.includes(expected) && line, !line.includes(distance <= golden.rules.radius ? '같은 위치' : '다른 위치') && line,
      !info[0].includes(`(${a.x}, ${a.y})`) && info[0], !info[1].includes(`(${b.x}, ${b.y})`) && info[1]]);
  }
  check('every light change changed the comparison', lines.size !== 4 && [...lines].join(' / '));

  // A photo the AI never used is computed on the spot and marked as reference only.
  await open('028');
  const before = await page.locator('#live').innerText();
  await page.locator('#pane-left .lights').selectOption('511');
  await page.locator('#live').filter({ hasText: '조명 511' }).filter({ hasText: '거리' }).waitFor();
  check('unused photo: new comparison, marked as reference', [(await page.locator('#live').innerText()) === before && before,
    !(await page.locator('#pane-left .tag').innerText()).startsWith('참고') && 'no reference tag']);

  // Save, answer, CSV
  const body = () => page.evaluate(() => document.body.textContent);
  check('no answer before saving', (await body()).includes('데이터셋 정답') && 'answer is in the page');
  await open('028');
  const maskToggle = page.locator('#tg-mask');
  check('mask unavailable before saving', await maskToggle.isVisible() && 'mask control visible');
  await page.keyboard.press('Digit2');
  await page.locator('[data-save]').click();
  const checkMaskOff = async name => {
    await maskToggle.waitFor();
    check(name, [
      (await maskToggle.getAttribute('aria-pressed')) !== 'false' && 'toggle active',
      await page.locator('#key-mask').isVisible() && 'mask legend visible',
      (await page.locator('.gap').count()) && 'distance visible',
    ]);
  };
  await checkMaskOff('mask off after saving');
  await snapshot('03_answer');
  await maskToggle.click();
  await page.locator('#key-mask').waitFor();
  await snapshot('03_answer_mask');
  check('mask on', (await page.locator('.gap').count()) !== 2 && 'missing distance to scratch');
  await maskToggle.click();
  await checkMaskOff('mask off on second click');
  await maskToggle.click();
  await open('048');
  await open('028');
  await checkMaskOff('mask off when revisiting saved gear');
  await page.locator('.answer').waitFor();
  check('answer after saving', !(await page.locator('.answer').innerText()).includes('데이터셋 번호 028') && 'no dataset number');
  await page.locator('#btn-records').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'CSV 내려받기' }).click()]);
  const csv = readFileSync(await download.path(), 'utf8'), rows = csv.trim().split('\r\n');
  check('CSV', [csv.charCodeAt(0) !== 0xFEFF && 'no BOM', rows.length !== 2 && `${rows.length} lines`,
    !/^[\d-]+ [\d:]+,01,불량,확인 필요,불량,/.test(rows[1]) && rows[1], csv.includes('defect_') && 'defect_ in CSV']);
  await page.locator('#records .dialog-head button').click();

  // Enter saves on the same gear, then advances. Tab still reaches other actions.
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('codevision.records.v1') || '[]').length);
  await open('048');
  let count = await saved();
  await page.keyboard.press('Digit1');
  const focused = await page.evaluate(() => document.activeElement.dataset.choice);
  await page.keyboard.press('Enter');
  check('Enter saves and stays for answer', [focused !== 'normal' && 'wrong focus', (await saved()) !== count+1 && 'not saved',
    !(await page.locator('.answer').innerText()).includes('048') && 'wrong answer']);
  await page.keyboard.press('Enter');
  await page.locator('.opinion').waitFor();
  check('next without duplicate', [(await saved()) !== count+1 && 'duplicate', (await page.locator('#current').textContent()) !== '기어 03' && 'wrong gear']);
  await open('048');
  count = await saved();
  await page.keyboard.press('Digit2');
  await page.locator('#btn-batch').focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  check('Enter still presses a button reached with Tab', [(await page.locator('#records[open]').count()) !== 1 && 'records did not open', (await saved()) !== count && 'saved instead']);
  await page.keyboard.press('Escape');
  await page.keyboard.press('KeyH');
  check('original photo', await page.locator('#key-ai').isVisible() && 'markers not hidden');
  await page.keyboard.press('KeyH');
  await page.locator('#zoom-in').click();
  check('zoom', (await page.locator('#zoom-value').innerText()) !== '125%' && 'wrong zoom');
  await page.locator('#zoom-fit').click();

  // Zoomed laptops: 125% and 150% of 1366x768, and Windows scaling at 1920x1080.
  const layouts = new Map([[1920, 1080], [1366, 768], [1280, 720], [1093, 614], [911, 512]].map(size => [size, []]));
  for (const id of ['028', '031', 'defect_005']) { // 031 has a three-digit distance
    await open(id);
    for (const [[width, height], found] of layouts) {
      await page.setViewportSize({ width, height });
      await sleep(150);
      found.push(...(await page.evaluate(layoutProblems)).map(text => `${id}: ${text}`));
    }
  }
  for (const [size, found] of layouts) check(`layout ${size.join('x')}`, found);
  await page.setViewportSize({ width: 1366, height: 768 });

  // Uploads: enlarging a small photo, leaving out photos that are not gears.
  const picture = (size, kind) => page.evaluate(async ([n, k]) => {
    const c = Object.assign(document.createElement('canvas'), { width: n, height: n }), x = c.getContext('2d');
    x.fillStyle = '#000'; x.fillRect(0, 0, n, n);
    if (k === 'gear') x.drawImage(await createImageBitmap(await (await fetch('data/photos/028/503.png')).blob()), 0, 0, n, n);
    if (k === 'disc') { x.fillStyle = '#999'; x.beginPath(); x.arc(n / 2, n / 2, n * 0.45, 0, 7); x.fill(); }
    return c.toDataURL().split(',')[1];
  }, [size, kind]);
  const file = async (name, size, kind) => ({ name, mimeType: 'image/png', buffer: Buffer.from(await picture(size, kind), 'base64') });
  await page.locator('#btn-upload').click();
  await page.setInputFiles('#upload-input', [await file('small_503.png', 400, 'gear'), await file('black.png', 512), await file('disc.png', 512, 'disc')]);
  await page.locator('.up-list li').first().waitFor();
  const note = await page.locator('.up-message').innerText();
  check('upload: not-a-gear photos are left out by name', [(await page.locator('.up-list li').count()) !== 1 && 'wrong number of photos kept',
    ...['black.png', 'disc.png'].map(n => !note.includes(`${n}: 기어를 찾지 못해`) && `${n} not explained: ${note}`)]);
  await page.evaluate(() => { window.announced.length = 0; });
  await page.getByRole('button', { name: '검사 시작' }).click();
  await page.waitForFunction(() => window.announced.length);
  check('upload label', (await page.locator('#current').textContent()) !== '넣은 사진 1' && 'wrong upload label');
  check('upload: a 400px photo is inspected', !(await page.locator('.opinion').innerText()).match(/불량|정상/) && 'no verdict');
  await page.evaluate(() => { window.announced.length = 0; });
  await page.locator('#btn-upload').click();
  await page.setInputFiles('#upload-input', [await file('disc.png', 512, 'disc')]);
  await page.waitForFunction(() => window.announced.length);
  const none = await page.locator('#result').innerText();
  check('upload: no gear at all', [!none.includes('판정 안 함') && none, !none.includes('disc.png') && 'file not named']);

  // A dead worker is reported, and 다시 시도 builds a new one.
  const errorsBefore = problems.length;
  await page.evaluate(() => window.workers.at(-1).dispatchEvent(new ErrorEvent('error', { message: 'test crash' })));
  await page.locator('#engine.is-error').waitFor({ timeout: 5000 });
  await page.locator('#guide').getByRole('button', { name: '다시 시도' }).click();
  await page.locator('#engine.is-ready').waitFor();
  problems.length = errorsBefore;
  await open('028');
  check('worker crash: shown, then recovered', [(await page.evaluate(() => window.workers.length)) !== 2 && 'no new worker', !(await page.locator('.opinion').innerText()).includes('불량') && 'no verdict after retry']);

  // Bad stored records are skipped, good ones stay.
  await page.evaluate(() => {
    const list = JSON.parse(localStorage.getItem('codevision.records.v1')), { seconds, ...bad } = list[0];
    localStorage.setItem('codevision.records.v1', JSON.stringify([bad, list[0], { ...list[0], at: 'x' }, null]));
  });
  await page.reload();
  await page.locator('#engine.is-ready').waitFor();
  await page.locator('#btn-records').click();
  check('stored record without seconds', [(await page.locator('#records tbody tr').count()) !== 1 && 'wrong number of rows', !(await page.locator('#notice').innerText()).includes('읽지 못해') && 'not reported']);
  await page.locator('#records .dialog-head button').click();

  // 새로 시작, in the middle of a full run and without a reload.
  await page.evaluate(() => { window.sameLoad = true; });
  await batch.click();
  await page.waitForFunction(() => /^[3-9] \/ 38$/.test(document.querySelector('#totals dd').textContent));
  const stored = await saved();
  await page.locator('#btn-reset').click();
  await page.locator('#reset-no').click();
  const kept = await saved();
  await page.locator('#btn-reset').click();
  await page.locator('#reset-yes').click();
  await sleep(1500); // a cancelled inspection must not come back
  check('새로 시작', [kept !== stored && '취소 removed records', (await saved()) !== 0 && 'records left', !(await page.evaluate(() => window.sameLoad)) && 'page was reloaded',
    !(await page.locator('.examples').isVisible()) && 'no opening screen', !(await page.locator('#totals').textContent()).includes('0 / 38') && 'results left',
    (await page.locator('.row-status:not(.s-none)').count()) && 'list still has results', (await batch.innerText()) !== '전체 검사' && 'batch still running',
    (await body()).includes('데이터셋 정답') && 'answer left']);
  await open('028');
  check('no answer after 새로 시작', (await body()).includes('데이터셋 정답') && 'answer is in the page');
  check('no page errors, no outside requests', problems);
} catch (error) {
  check('test completed', error.stack);
} finally {
  await browser?.close();
  server.kill();
  await serverGone;
  check('server stopped', (await reachable(port)) && `port ${port} still answers`);
}
console.log(`${failed ? `${failed} failed` : 'all passed'} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
process.exitCode = failed ? 1 : 0;
