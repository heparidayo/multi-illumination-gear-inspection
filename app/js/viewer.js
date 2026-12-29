// 사진 두 장을 같은 배율과 위치로 그린다. 좌표는 모두 512×512 사진 기준이다.
const SIZE = 512;
const MAX_ZOOM = 8;

// inferno 색표의 다항식 근사. 밝기가 값과 함께 늘어나 순서를 읽을 수 있다.
const INFERNO = [
  [0.0002189403691192265, 0.001651004631001012, -0.01948089843709184],
  [0.1065134194856116, 0.5639564367884091, 3.932712388889277],
  [11.60249308247187, -3.972853965665698, -15.9423941062914],
  [-41.70399613139459, 17.43639888205313, 44.35414519872813],
  [77.162935699427, -33.40235894210092, -81.80730925738993],
  [-71.31942824499214, 32.62606426397723, 73.20951985803202],
  [25.13112622477341, -12.24266895238567, -23.07032500287172],
];
// 색은 0~1 고정 눈금이다. 사진마다 최댓값에 맞춰 늘리지 않으므로 사진끼리 비교할 수 있다.
const LUT = new Uint8ClampedArray(256 * 4);
for (let i = 0; i < 256; i++) {
  const t = i / 255;
  for (let c = 0; c < 3; c++) {
    let v = 0;
    for (let k = 6; k >= 0; k--) v = v * t + INFERNO[k][c];
    LUT[i * 4 + c] = v * 255;
  }
  const a = Math.min(1, t / 0.5);
  LUT[i * 4 + 3] = 255 * 0.82 * a * a * (3 - 2 * a);
}

function canvasOf(width, height, fill) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(width, height);
  fill(image.data);
  ctx.putImageData(image, 0, 0);
  return canvas;
}

export function grayCanvas(gray) {
  return canvasOf(SIZE, SIZE, (out) => {
    for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
      out[j] = out[j + 1] = out[j + 2] = gray[i];
      out[j + 3] = 255;
    }
  });
}

export function heatCanvas(map) {
  const n = Math.sqrt(map.length);
  return canvasOf(n, n, (out) => {
    for (let i = 0; i < map.length; i++) {
      const k = Math.round(Math.min(1, Math.max(0, map[i])) * 255) * 4;
      out[i * 4] = LUT[k]; out[i * 4 + 1] = LUT[k + 1]; out[i * 4 + 2] = LUT[k + 2]; out[i * 4 + 3] = LUT[k + 3];
    }
  });
}

export function paintLegend(canvas) {
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(256, 1);
  for (let i = 0; i < 256; i++) {
    // 어두운 사진 위에 얹힌 모습과 같도록 투명도까지 반영한다.
    const a = LUT[i * 4 + 3] / 255;
    for (let c = 0; c < 3; c++) image.data[i * 4 + c] = LUT[i * 4 + c] * a + 34 * (1 - a);
    image.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
}

// 정답 마스크를 외곽선과 옅은 칠로 바꾼다. 0보다 크면 흠집이고, 비어 있으면 null.
export function maskCanvas(gray, width, height) {
  const on = (x, y) => x >= 0 && y >= 0 && x < width && y < height && gray[y * width + x] > 0;
  if (!gray.some((v) => v > 0)) return null;
  return canvasOf(width, height, (out) => {
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const inside = on(x, y);
      let edge = false;
      for (let d = -2; d <= 2 && !edge; d++) edge = on(x + d, y) !== inside || on(x, y + d) !== inside;
      if (!inside && !edge) continue;
      out.set([124, 255, 107, edge ? 255 : 60], (y * width + x) * 4);
    }
  });
}

// 한 점에서 가장 가까운 흠집 픽셀까지의 거리. 흠집 위면 0.
export function maskDistance({ gray, width, height }, peak) {
  let best = Infinity;
  for (let i = 0; i < gray.length; i++) {
    if (!gray[i]) continue;
    const dx = ((i % width) + 0.5) * SIZE / width - 0.5 - peak.x;
    const dy = (Math.floor(i / width) + 0.5) * SIZE / height - 0.5 - peak.y;
    best = Math.min(best, dx * dx + dy * dy);
  }
  return Math.sqrt(best);
}

export function createViewer(canvases, { onZoom }) {
  const camera = { zoom: 1, x: SIZE / 2, y: SIZE / 2 };
  const panes = canvases.map((canvas) => ({ canvas, scene: null, w: 0, h: 0, dpr: 1 }));
  let queued = false;

  const fit = (pane) => Math.min(pane.w, pane.h) / SIZE;
  const project = (pane, p) => {
    const s = fit(pane) * camera.zoom;
    return [(p.x + 0.5 - camera.x) * s + pane.w / 2, (p.y + 0.5 - camera.y) * s + pane.h / 2];
  };

  function stroke(ctx, path, color, width, dash = []) {
    ctx.setLineDash([]);
    ctx.strokeStyle = 'rgba(0,0,0,.8)';
    ctx.lineWidth = width + 2.5;
    ctx.beginPath(); path(); ctx.stroke();
    ctx.setLineDash(dash);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath(); path(); ctx.stroke();
    ctx.setLineDash([]);
  }

  function label(pane, ctx, text, x, y, color) {
    ctx.font = "600 12px Pretendard, 'Malgun Gothic', sans-serif";
    ctx.textBaseline = 'middle';
    const w = ctx.measureText(text).width + 10;
    const left = Math.max(2, Math.min(pane.w - w - 2, x - w / 2));
    const top = Math.max(11, Math.min(pane.h - 11, y));
    ctx.fillStyle = 'rgba(6,8,11,.88)';
    ctx.fillRect(left, top - 10, w, 20);
    ctx.fillStyle = color;
    ctx.fillText(text, left + 5, top + 0.5);
  }

  function draw(pane) {
    const ctx = pane.canvas.getContext('2d');
    ctx.setTransform(pane.dpr, 0, 0, pane.dpr, 0, 0);
    ctx.clearRect(0, 0, pane.w, pane.h);
    const scene = pane.scene;
    if (!scene?.photo) return;
    const s = fit(pane) * camera.zoom;
    const x0 = pane.w / 2 - camera.x * s;
    const y0 = pane.h / 2 - camera.y * s;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(scene.photo, x0, y0, SIZE * s, SIZE * s);
    if (scene.heat) ctx.drawImage(scene.heat, x0, y0, SIZE * s, SIZE * s);
    if (scene.mask) ctx.drawImage(scene.mask, x0, y0, SIZE * s, SIZE * s);

    const { peak, circle } = scene;
    const labels = [];
    if (circle) {
      const [cx, cy] = project(pane, circle);
      const r = circle.radius * s;
      stroke(ctx, () => ctx.arc(cx, cy, r, 0, 7), '#5CE1FF', 1.75, circle.moved ? [6, 4] : []);
      if (peak && circle.moved) {
        const [mx, my] = project(pane, peak);
        const d = Math.hypot(mx - cx, my - cy);
        if (d > r) stroke(ctx, () => { ctx.moveTo(cx, cy); ctx.lineTo(mx, my); }, '#5CE1FF', 1.25, [2, 4]);
        // 표식 이름과 겹치지 않게 원 이름은 표식 반대쪽에 둔다.
        labels.push([circle.text, cx, my > cy + 8 ? cy - r - 14 : cy + r + 14, '#5CE1FF']);
      }
    }
    if (peak) {
      const [mx, my] = project(pane, peak);
      stroke(ctx, () => {
        for (const [ux, uy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          ctx.moveTo(mx + ux * 5, my + uy * 5);
          ctx.lineTo(mx + ux * 14, my + uy * 14);
        }
      }, '#FFFFFF', 2);
      let ly = my - 26;
      if (circle) {
        const [, cy] = project(pane, circle);
        const r = circle.radius * s;
        if (!circle.moved) ly = cy - r - 14;
        else if (Math.hypot(peak.x - circle.x, peak.y - circle.y) <= circle.radius * 2) ly = my > cy + 8 ? Math.max(my + 26, cy + r + 14) : Math.min(my - 26, cy - r - 14);
        else ly = my > cy + 8 ? my + 26 : my - 26;
      }
      labels.push([scene.peakText, mx, ly, '#FFFFFF']);
    }
    for (const args of labels) label(pane, ctx, ...args);
  }

  function redraw() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; panes.forEach(draw); });
  }

  function clamp() {
    camera.zoom = Math.min(MAX_ZOOM, Math.max(1, camera.zoom));
    const half = SIZE / 2 / camera.zoom;
    camera.x = Math.min(SIZE - half, Math.max(half, camera.x));
    camera.y = Math.min(SIZE - half, Math.max(half, camera.y));
    onZoom(camera.zoom);
    for (const { canvas } of panes) canvas.classList.toggle('can-pan', camera.zoom > 1);
    redraw();
  }

  function zoomBy(factor, pane, px, py) {
    const before = camera.zoom;
    const next = Math.min(MAX_ZOOM, Math.max(1, before * factor));
    if (pane) {
      const dx = (px - pane.w / 2) / fit(pane);
      const dy = (py - pane.h / 2) / fit(pane);
      camera.x += dx / before - dx / next;
      camera.y += dy / before - dy / next;
    }
    camera.zoom = next;
    clamp();
  }

  function reset() { camera.zoom = 1; camera.x = camera.y = SIZE / 2; clamp(); }

  const observer = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const pane = panes.find((p) => p.canvas === entry.target);
      pane.w = entry.contentRect.width;
      pane.h = entry.contentRect.height;
      pane.dpr = window.devicePixelRatio || 1;
      pane.canvas.width = Math.round(pane.w * pane.dpr);
      pane.canvas.height = Math.round(pane.h * pane.dpr);
      draw(pane);
    }
  });

  for (const pane of panes) {
    const { canvas } = pane;
    observer.observe(canvas);
    canvas.addEventListener('wheel', (e) => {
      if (e.ctrlKey || !pane.scene?.photo) return;
      e.preventDefault();
      zoomBy(Math.exp(-e.deltaY * 0.0015), pane, e.offsetX, e.offsetY);
    }, { passive: false });
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || camera.zoom === 1) return;
      canvas.setPointerCapture(e.pointerId);
      canvas.classList.add('panning');
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!canvas.hasPointerCapture(e.pointerId)) return;
      const s = fit(pane) * camera.zoom;
      camera.x -= e.movementX / s;
      camera.y -= e.movementY / s;
      clamp();
    });
    const drop = () => canvas.classList.remove('panning');
    canvas.addEventListener('pointerup', drop);
    canvas.addEventListener('pointercancel', drop);
    canvas.addEventListener('dblclick', reset);
    canvas.addEventListener('keydown', (e) => {
      const step = 40 / camera.zoom;
      const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (moves[e.key]) { camera.x += moves[e.key][0]; camera.y += moves[e.key][1]; clamp(); }
      else if (e.key === '+' || e.key === '=') zoomBy(1.25);
      else if (e.key === '-') zoomBy(0.8);
      else if (e.key === '0') reset();
      else return;
      e.preventDefault();
    });
  }

  document.fonts?.ready.then(redraw);

  return {
    zoomIn: () => zoomBy(1.25),
    zoomOut: () => zoomBy(0.8),
    reset,
    // scene: { photo, heat, mask, peak, peakText, circle: {x, y, radius, moved, text} } 또는 null
    set(index, scene) { panes[index].scene = scene; redraw(); },
  };
}
