// 화면 조각을 만드는 작은 도구와 문구 형식.
export const $ = (id) => document.getElementById(id);

// h('p', { class: 'x', onclick: fn }, '글', 다른요소). 글은 항상 텍스트로 들어간다.
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}

export const VERDICT = { defect: '불량', normal: '정상', hold: '판단 보류' };

// 숫자를 소리 내어 읽을 때 받침이 있으면 '이', 없으면 '가'.
const subject = (text) => (/[013678]$/.test(text) ? '이' : '가');

export const px = (n) => `${n.toFixed(1)}px`;

// 두 값이 다른데 반올림해서 같아 보이면 자릿수를 늘린다.
export function pair(value, limit, digits = 2) {
  let d = digits;
  while (d < 5 && value !== limit && value.toFixed(d) === limit.toFixed(d)) d++;
  return [value.toFixed(d), limit.toFixed(d)];
}

const QUALITY = {
  glare: '첫 사진의 빛 반사가 강합니다.',
  dark: '첫 사진이 어둡습니다.',
  contrast: '첫 사진의 명암 차이가 약합니다.',
  'no-gear': '첫 사진에서 기어를 찾지 못했습니다.',
};
export const qualityText = (reason) => QUALITY[reason.code] || `첫 사진: ${reason.text}.`;

export function reasonText(result, lightCount) {
  switch (result.path) {
    case 'first-photo': {
      const [score, cut] = pair(result.first.score, result.first.cut);
      return `첫 사진의 컨피던스 ${score}${subject(score)} 기준 ${cut} 이상입니다.`;
    }
    case 'same-spot':
      return '동일 위치에서 이상 징후가 반복되었습니다.';
    case 'different-spot':
      return '동일 위치에서 이상 징후가 반복되지 않았습니다.';
    case 'single-alert':
      return '첫 사진에서 바로 경보가 나와 비교할 앞 사진이 없습니다.';
    case 'no-alert':
      return result.views.length === lightCount
        ? `조명 ${lightCount}개 모두 기준보다 낮습니다.`
        : `사진 ${result.views.length}장 모두 기준보다 낮습니다.`;
    default:
      return '사진에서 기어를 찾지 못해 판정하지 않았습니다.';
  }
}
