/**
 * Finding ink by colour. Brightness alone fails when ink and paper overlap in
 * it: gold on grey, red on blue, a page that runs from light to dark. Here a
 * pixel is ink when its colour differs from the colour of the paper, whatever
 * its brightness.
 *
 * Two steps. `colorScore` gives every pixel 0 (surely ink) … 255 (surely
 * paper), used like a grey image to split the two. `refineEdges` then places
 * the edges: pictures are often stored with less detail in colour than in
 * brightness, so the pixels along an edge are placed by comparing them with
 * the ink and the paper right next to them, in full colour.
 */
import type { ImageLike } from './raster';

export type RGB = [number, number, number];

/** Added to the sum of the channels, so that the noise of near-black pixels does not count as colour. */
const DARK_GUARD = 45;
/** Colour difference (in the units of `chroma`) below which ink and paper count as the same colour. */
export const MIN_COLOR_CONTRAST = 0.045;

/** Colour without brightness: a surface keeps its value from light to shadow. */
function chroma(r: number, g: number, b: number): [number, number] {
  const s = r + g + b + DARK_GUARD;
  return [(r - g) / s, (b - (r + g) / 2) / s];
}

/** R, G, B per pixel over white, or null for a grey image. */
export function toRgb(img: ImageLike): Uint8ClampedArray | null {
  const n = img.width * img.height, ch = n ? img.data.length / n : 0, d = img.data;
  if (ch !== 3 && ch !== 4) return null;
  const out = new Uint8ClampedArray(n * 3);
  for (let i = 0, j = 0, k = 0; i < n; i++, j += ch, k += 3) {
    const a = ch === 4 ? d[j + 3] / 255 : 1;
    for (let c = 0; c < 3; c++) out[k + c] = d[j + c] * a + 255 * (1 - a);
  }
  return out;
}

const median = (v: number[]): number => { const s = v.sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };

/** The paper: the middle value of the pixels around the edge of the picture. */
function paperColor(rgb: Uint8ClampedArray, w: number, h: number): RGB {
  const r: number[] = [], g: number[] = [], b: number[] = [];
  const t = Math.max(1, Math.round(Math.min(w, h) * 0.01)), step = Math.max(1, Math.floor((w + h) / 1500));
  const take = (x: number, y: number) => { const k = (y * w + x) * 3; r.push(rgb[k]); g.push(rgb[k + 1]); b.push(rgb[k + 2]); };
  for (let x = 0; x < w; x += step) for (let d = 0; d < t; d++) { take(x, d); take(x, h - 1 - d); }
  for (let y = 0; y < h; y += step) for (let d = 0; d < t; d++) { take(d, y); take(w - 1 - d, y); }
  return [median(r), median(g), median(b)];
}

export interface ColorScore {
  /** 0 = ink … 255 = paper, per pixel */
  score: Float32Array;
  /** colour difference that maps to 0 (the most ink-like pixels) */
  range: number;
}

/**
 * How much each pixel is ink. Without `ink`, everything that is not the colour
 * of the paper is ink, so letters in several colours are found together. With
 * `ink` (a colour the user picked), pixels closer to it than to the paper are,
 * and pixels of a third colour are not; brightness then counts too, so black
 * can be picked out from among colours.
 */
export function colorScore(rgb: Uint8ClampedArray, w: number, h: number, ink?: RGB): ColorScore {
  const n = w * h, score = new Float32Array(n), paper = paperColor(rgb, w, h);
  const [pa, pb] = chroma(...paper);
  if (ink) {
    const [ia, ib] = chroma(...ink), L = (r: number, g: number, b: number) => (r + g + b) / 765;
    const pl = L(...paper), il = L(...ink), W = 0.35; // brightness counts for less: it also varies with the light
    // how far in colour alone a pixel may be from the picked one
    const reach = Math.max(0.1, 0.6 * Math.hypot(ia - pa, ib - pb));
    for (let i = 0, k = 0; i < n; i++, k += 3) {
      const [a, b] = chroma(rgb[k], rgb[k + 1], rgb[k + 2]), l = L(rgb[k], rgb[k + 1], rgb[k + 2]);
      const di = Math.hypot(a - ia, b - ib, W * (l - il)), dp = Math.hypot(a - pa, b - pb, W * (l - pl));
      score[i] = Math.min(255, Math.max(di + dp > 1e-6 ? (255 * di) / (di + dp) : 255, (127.5 * Math.hypot(a - ia, b - ib)) / reach));
    }
    return { score, range: Math.hypot(ia - pa, ib - pb, W * (il - pl)) };
  }
  const hist = new Uint32Array(1024);
  for (let i = 0, k = 0; i < n; i++, k += 3) {
    const [a, b] = chroma(rgb[k], rgb[k + 1], rgb[k + 2]);
    const d = Math.hypot(a - pa, b - pb);
    score[i] = d;
    hist[Math.min(1023, Math.floor(d * 700))]++;
  }
  // scale to the strongest colour that is there in some quantity (0.5 % of the picture)
  let seen = 0, top = 1023;
  while (top > 0 && (seen += hist[top]) < n * 0.005) top--;
  const range = Math.max(1e-3, (top + 1) / 700);
  for (let i = 0; i < n; i++) score[i] = 255 * (1 - Math.min(1, score[i] / range));
  return { score, range };
}

/** How cleanly a threshold splits the values into two groups: 0 (not at all) … 1 (two single values). */
export function separation(v: Float32Array, thr: number): { quality: number; contrast: number } {
  let n0 = 0, s0 = 0, n1 = 0, s1 = 0, ss = 0;
  for (let i = 0; i < v.length; i++) { const x = v[i]; ss += x * x; if (x < thr) { n0++; s0 += x; } else { n1++; s1 += x; } }
  if (!n0 || !n1) return { quality: 0, contrast: 0 };
  const n = n0 + n1, mean = (s0 + s1) / n, m0 = s0 / n0, m1 = s1 / n1, total = ss / n - mean * mean;
  return { quality: total > 1e-6 ? ((n0 / n) * (n1 / n) * (m1 - m0) ** 2) / total : 0, contrast: m1 - m0 };
}

/**
 * Edges for a mask found by colour. Returns a grey image: 0 = ink, 255 = paper,
 * in between along the edges, so that 127.5 is where the edge really runs.
 */
export function refineEdges(rgb: Uint8ClampedArray, mask: Uint8Array, w: number, h: number): Float32Array {
  const n = w * h, out = new Float32Array(n), sure = new Uint8Array(n);
  // a pixel is sure when everything two pixels around it is the same: colour detail can be that coarse
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, m = mask[i];
    let ok = 1;
    for (let dy = -2; dy <= 2 && ok; dy++) {
      const yy = y + dy; if (yy < 0 || yy >= h) continue;
      for (let dx = -2; dx <= 2; dx++) { const xx = x + dx; if (xx >= 0 && xx < w && mask[yy * w + xx] !== m) { ok = 0; break; } }
    }
    sure[i] = ok;
    out[i] = m ? 0 : 255;
  }
  // what ink and paper look like, block by block
  const S = Math.max(4, Math.round(Math.max(w, h) / 160)), gw = Math.ceil(w / S), gh = Math.ceil(h / S);
  const local = [1, 0].map((cls) => {
    const sum = new Float64Array(gw * gh * 4);
    for (const strict of [true, false]) {
      let any = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (mask[i] !== cls || (strict && !sure[i])) continue;
        const c = ((y / S) | 0) * gw + ((x / S) | 0);
        sum[c * 4] += rgb[i * 3]; sum[c * 4 + 1] += rgb[i * 3 + 1]; sum[c * 4 + 2] += rgb[i * 3 + 2]; sum[c * 4 + 3]++;
        any++;
      }
      if (any) break; // hairlines have no sure ink: take what there is
    }
    return fillBlocks(sum, gw, gh);
  });
  const [ink, paper] = local;
  if (!ink || !paper) return out;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (sure[i]) continue;
    const c = (((y / S) | 0) * gw + ((x / S) | 0)) * 3;
    let dot = 0, len = 0;
    for (let k = 0; k < 3; k++) { const d = ink[c + k] - paper[c + k]; dot += (rgb[i * 3 + k] - paper[c + k]) * d; len += d * d; }
    if (len < 150) continue; // too alike here to tell better than the mask
    out[i] = 255 * (1 - Math.min(1, Math.max(0, dot / len)));
  }
  return out;
}

/** Average colour per block, taken from as near as there is any. */
function fillBlocks(sum: Float64Array, gw: number, gh: number): Float32Array | null {
  // summed-area table: any window in constant time
  const T = new Float64Array((gw + 1) * (gh + 1) * 4), W = gw + 1;
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) for (let k = 0; k < 4; k++)
    T[((y + 1) * W + x + 1) * 4 + k] = sum[(y * gw + x) * 4 + k] + T[(y * W + x + 1) * 4 + k] + T[((y + 1) * W + x) * 4 + k] - T[(y * W + x) * 4 + k];
  if (!T[(gh * W + gw) * 4 + 3]) return null;
  const out = new Float32Array(gw * gh * 3);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    for (let r = 1; ; r *= 2) {
      const x0 = Math.max(0, x - r), x1 = Math.min(gw, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(gh, y + r + 1);
      const at = (k: number) => T[(y1 * W + x1) * 4 + k] - T[(y0 * W + x1) * 4 + k] - T[(y1 * W + x0) * 4 + k] + T[(y0 * W + x0) * 4 + k];
      const cnt = at(3);
      if (cnt < 0.5) continue;
      for (let k = 0; k < 3; k++) out[(y * gw + x) * 3 + k] = at(k) / cnt;
      break;
    }
  }
  return out;
}
