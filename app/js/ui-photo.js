// 사진 파일을 읽어 엔진이 받는 512×512 흑백으로 바꾼다. 사진은 이 브라우저 밖으로 나가지 않는다.
import { toGray, resizeArea } from './pixels.js';

const SIZE = 512;

async function pixels(blob) {
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  } finally { bitmap.close(); }
}

export async function fetchBlob(url) {
  const response = await fetch(url);
  if (!response.ok) throw Object.assign(new Error(`파일을 열지 못했습니다 (${response.status}).`), { status: response.status });
  return response.blob();
}

export async function grayFrom(blob) {
  const image = await pixels(blob);
  if (image.width !== image.height) throw new Error('정사각형 사진이 아닙니다.');
  const gray = toGray(image.data, image.width, image.height);
  return image.width === SIZE ? gray : resizeArea(gray, image.width, image.height, SIZE);
}

export async function maskFrom(url) {
  const { data, width, height } = await pixels(await fetchBlob(url));
  return { gray: toGray(data, width, height), width, height };
}
