// Small procedural 512x512 pictures. paint(r, angle) returns a gray level; r = 1 is the outer edge.
export function draw(paint, radius = 244) {
  const px = new Uint8Array(512 * 512);
  for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) {
    px[y * 512 + x] = paint(Math.hypot(x - 255.5, y - 255.5) / radius, Math.atan2(y - 255.5, x - 255.5));
  }
  return px;
}
const metal = a => 40 + 180 * Math.abs(Math.cos(a - 1)) ** 12; // bright streak, the rest dark
export const gear = (teeth, { turn = 0, radius } = {}) =>
  draw((r, a) => (r < (Math.cos(teeth * (a - turn)) > 0 ? 1 : 0.93) ? metal(a) : 6), radius);
export const disc = () => draw((r, a) => (r < 1 ? metal(a) : 6));
export const sunburst = () => draw((r, a) => (r < 1 ? (Math.cos(60 * a) > 0 ? 210 : 40) : 6));
export const clock = () => draw((r, a) => (r > 1 ? 6 : r > 0.86 && r < 0.93 && Math.cos(60 * a) > 0.5 ? 20 : 210));
export const face = () => draw((r, a) => {
  if (r > 1) return 6;
  const x = r * Math.cos(a), y = r * Math.sin(a);
  const eye = Math.hypot(Math.abs(x) - 0.35, y + 0.3) < 0.1, mouth = y > 0.2 && Math.abs(r - 0.6) < 0.04;
  return eye || mouth ? 20 : 200;
});
