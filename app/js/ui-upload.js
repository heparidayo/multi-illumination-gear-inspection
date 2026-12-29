// 사진 넣기 창. 같은 기어의 사진 1~6장과 조명 번호를 받는다.
import { $, h } from './ui-dom.js';
import { grayFrom } from './ui-photo.js';
import { assessQuality } from './quality.js';
import { grayCanvas } from './viewer.js';

const MAX_BYTES = 40 * 1024 * 1024;
const MAX_SIDE = 8192;

export function setupUpload({ lights, onSubmit }) {
  const dialog = $('upload');
  let items = [];
  let errors = [];

  const input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/bmp', multiple: true, class: 'sr', id: 'upload-input', tabindex: '-1' });
  let batch = 0;
  const list = h('ul', { class: 'up-list' });
  const message = h('div', { class: 'up-message', role: 'alert' });
  const start = h('button', { type: 'button', class: 'primary', onclick: submit }, '검사 시작');
  const drop = h('div', { class: 'drop' },
    h('p', {}, '사진을 여기에 끌어다 놓으세요.'),
    h('button', { type: 'button', onclick: () => input.click() }, '파일 선택'),
    input);

  dialog.append(
    h('div', { class: 'dialog-head' },
      h('h2', { id: 'upload-title' }, '사진 넣기'),
      h('button', { type: 'button', onclick: () => dialog.close() }, '닫기')),
    h('p', { class: 'dim' }, `같은 기어를 조명만 바꿔 찍은 정사각형 사진 1~${lights.length}장. 사진은 이 컴퓨터 밖으로 나가지 않습니다.`),
    drop, list, message,
    h('div', { class: 'dialog-foot' }, start));

  input.addEventListener('change', () => { add([...input.files]); input.value = ''; });
  dialog.addEventListener('close', () => { clearItems(); drop.classList.remove('over'); });

  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if ($('app').hidden || document.querySelector('dialog[open]:not(#upload)')) return;
    if (!dialog.open) open();
    drop.classList.add('over');
  });
  window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) drop.classList.remove('over'); });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    drop.classList.remove('over');
    if (dialog.open) add([...e.dataTransfer.files]);
  });

  function clearItems() {
    batch++; // 닫기 전에 읽던 사진은 버린다
    items = [];
    errors = [];
    render();
  }

  async function add(files) {
    const mine = batch;
    errors = [];
    const accepted = [];
    const notGears = [];
    message.replaceChildren(h('p', { class: 'dim' }, '사진을 읽는 중'));
    for (const file of files) {
      try {
        if (!file.type.startsWith('image/')) throw new Error('사진 파일이 아닙니다.');
        if (file.size > MAX_BYTES) throw new Error('파일이 40MB보다 큽니다.');
        const bitmap = await createImageBitmap(file).catch(() => { throw new Error('사진을 읽지 못했습니다.'); });
        const { width, height } = bitmap;
        bitmap.close();
        if (width !== height) throw new Error(`정사각형 사진이 아닙니다 (${width}×${height}).`);
        if (width > MAX_SIDE) throw new Error(`사진이 너무 큽니다 (${width}×${height}).`);
        const gray = await grayFrom(file);
        const item = { file, name: file.name, photo: grayCanvas(gray) };
        // 모양만 보므로 조명 번호는 결과에 영향이 없다.
        if (assessQuality(gray, lights[0]).roi_ok) accepted.push(item);
        else { notGears.push(item); errors.push(`${file.name}: 기어를 찾지 못해 뺐습니다.`); }
      } catch (error) { errors.push(`${file.name}: ${error.message}`); }
    }
    if (!dialog.open || mine !== batch) return;
    accepted.sort((a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true }));
    const room = lights.length - items.length;
    if (accepted.length > room) errors.push(`사진은 ${lights.length}장까지 넣을 수 있어 ${accepted.length - room}장을 뺐습니다.`);
    const added = accepted.slice(0, room).map((item) => ({ ...item, light: null }));
    const taken = new Set(items.map((i) => i.light));
    for (const item of added) {
      const named = lights.find((l) => new RegExp(`(^|\\D)${l}(\\D|$)`).test(item.file.name));
      if (named && !taken.has(named)) { item.light = named; taken.add(named); }
    }
    for (const item of added) {
      if (item.light) continue;
      item.light = lights.find((l) => !taken.has(l));
      taken.add(item.light);
    }
    items.push(...added);
    // 기어 사진이 하나도 없으면 판정하지 않은 결과 화면을 그대로 보여 준다.
    if (!items.length && notGears.length) {
      const photos = notGears.slice(0, lights.length).map(({ file }, i) => ({ file, light: lights[i] }));
      const leftOut = errors;
      dialog.close();
      onSubmit(photos, leftOut);
      return;
    }
    render();
  }

  function render() {
    list.replaceChildren(...items.map((item) => h('li', {},
      item.photo,
      h('span', { class: 'up-name' }, item.file.name),
      h('label', {}, '조명 ', h('select', { onchange: (e) => { item.light = e.target.value; validate(); } },
        lights.map((l) => h('option', { value: l, selected: l === item.light }, l)))),
      h('button', { type: 'button', 'aria-label': `${item.file.name} 빼기`, onclick: () => {
        items = items.filter((i) => i !== item);
        render();
      } }, '빼기'))));
    validate();
  }

  function validate() {
    const clash = new Set(items.map((i) => i.light)).size !== items.length;
    const lines = [...errors, clash && '조명 번호가 겹칩니다. 사진마다 다른 번호를 고르세요.'].filter(Boolean);
    message.replaceChildren(...lines.map((t) => h('p', {}, t)));
    start.disabled = !items.length || clash;
  }

  function submit() {
    const photos = items.map(({ file, light }) => ({ file, light }))
      .sort((a, b) => lights.indexOf(a.light) - lights.indexOf(b.light));
    dialog.close();
    onSubmit(photos);
  }

  function open() { render(); dialog.showModal(); }
  return { open };
}
