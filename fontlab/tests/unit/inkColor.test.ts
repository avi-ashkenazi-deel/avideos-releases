import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import { binarize, findInk, otsuThreshold, toGray, traceImage, type ImageLike, type RGB, type TraceOptions } from '../../src/inputs/image';
import { decodePng } from './pngDecode';

const W = 160, H = 90;
/** three bars and a disc on paper; `paint` gives the colours, `light` darkens the page from left to right */
const inkAt = (x: number, y: number) => (y > 15 && y < 75 && [20, 60, 100].some((x0) => x >= x0 && x < x0 + 18)) || Math.hypot(x - 138, y - 45) < 12;
function scene(ink: (x: number) => RGB, paper: RGB, light: (x: number) => number = () => 1): ImageLike {
  const data = new Uint8ClampedArray(W * H * 4);
  let seed = 5; const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 8;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const c = inkAt(x, y) ? ink(x) : paper, n = noise(), i = (y * W + x) * 4;
    for (let k = 0; k < 3; k++) data[i + k] = c[k] * light(x) + n;
    data[i + 3] = 255;
  }
  return { width: W, height: H, data };
}
const wrong = (img: ImageLike, opts: Partial<TraceOptions> = {}) => {
  const f = findInk(img, opts), m = binarize(f.gray, f.cut, f.inkBy === 'brightness' && f.inverted);
  let n = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (!!m[y * W + x] !== inkAt(x, y)) n++;
  return { by: f.inkBy, share: n / (W * H) };
};
const fade = (x: number) => 1 - 0.5 * (x / W);

describe('finding ink by colour', () => {
  it('gold on grey, both running from light to dark, is found by colour', () => {
    const r = wrong(scene((x) => [235 - x * 0.7, 205 - x * 0.6, 145 - x * 0.5], [225, 225, 226], fade));
    expect(r.by).toBe('color'); expect(r.share).toBeLessThan(0.01);
  });
  it('letters in several colours of the same brightness as the paper are found together', () => {
    const r = wrong(scene((x) => (x < 50 ? [200, 90, 90] : x < 90 ? [70, 140, 90] : [90, 110, 220]), [128, 128, 128]));
    expect(r.by).toBe('color'); expect(r.share).toBeLessThan(0.01);
  });
  it('grey letters on coloured paper: the paper is the colour of the edge, not the pale one', () => {
    const r = wrong(scene(() => [130, 130, 130], [205, 105, 95]));
    expect(r.by).toBe('color'); expect(r.share).toBeLessThan(0.01);
  });
  it('dark ink on pale paper stays with brightness, coloured or not', () => {
    for (const [ink, paper] of [[[25, 24, 22], [245, 240, 225]], [[35, 50, 120], [250, 250, 250]], [[60, 60, 62], [235, 220, 190]]] as [RGB, RGB][]) {
      const r = wrong(scene(() => ink, paper));
      expect(r.by, String(ink)).toBe('brightness'); expect(r.share).toBeLessThan(0.01);
    }
  });
  it('a grey picture has no colour to go by, even when asked', () => {
    const g = new Uint8Array(W * H).map((_, i) => (inkAt(i % W, (i / W) | 0) ? 20 : 230));
    expect(wrong({ width: W, height: H, data: g }, { inkBy: 'color' })).toEqual({ by: 'brightness', share: 0 });
  });
  it('a picked colour takes only the letters of that colour, black included', () => {
    const img = scene((x) => (x < 50 ? [200, 60, 60] : x < 90 ? [20, 20, 20] : [60, 90, 210]), [235, 235, 235]);
    for (const [pick, from, to] of [[[200, 60, 60], 20, 38], [[20, 20, 20], 60, 78], [[60, 90, 210], 100, 150]] as [RGB, number, number][]) {
      const f = findInk(img, { inkColor: pick }), m = binarize(f.gray, f.cut);
      const xs = [...m.keys()].filter((i) => m[i]).map((i) => i % W);
      expect(f.inkBy).toBe('color');
      expect(Math.min(...xs)).toBeGreaterThanOrEqual(from - 1); expect(Math.max(...xs)).toBeLessThanOrEqual(to);
    }
  });
  it('ink and paper can be swapped', () => {
    const img = scene(() => [200, 90, 90], [128, 128, 128]);
    const a = findInk(img, { inkBy: 'color' }), b = findInk(img, { inkBy: 'color', invert: true });
    const n = (f: typeof a) => binarize(f.gray, f.cut).reduce((s, v) => s + v, 0);
    expect(n(a) + n(b)).toBeGreaterThan(W * H * 0.98); expect(n(a) + n(b)).toBeLessThan(W * H * 1.02);
  });
});

describe('a small compressed picture of gold letters on grey', () => {
  const read = (f: string) => decodePng(fs.readFileSync(`tests/fixtures/${f}.png`));
  const img = read('poster-gold'), truth = toGray(read('poster-gold-truth'));
  const errors = (g: Float32Array, cut: number) => g.reduce((n, v, i) => n + (v < cut !== truth[i] < 127.5 ? 1 : 0), 0);
  it('by brightness is hopeless; by colour the letters come out within a pixel', () => {
    const g = toGray(img), f = findInk(img, {});
    expect(errors(g, otsuThreshold(g))).toBeGreaterThan(20000);
    expect(f.inkBy).toBe('color');
    expect(errors(f.gray, f.cut)).toBeLessThan(600); // of 187,200 pixels
  });
  it('gives twelve letters on three lines, as outlines', async () => {
    const r = await traceImage(img, { mode: 'outline' });
    expect([r.cells.length, r.lines, r.heavy, r.inkBy]).toEqual([12, 3, true, 'color']);
    for (const c of r.cells) expect(c.bbox.y1 - c.bbox.y0).toBeGreaterThan(95);
  });
});
