/**
 * Zones: an effect that works only inside a circle, fading out towards its
 * edge. The circle belongs to the effect, not to one letter: across, it sits
 * at a share of each letter's width; up and in size it is in font units, so it
 * lies at the same height in every letter.
 *
 * Three ways, best first:
 *  - effects that move points and know about zones scale the movement (they
 *    read `ctx.zone` themselves);
 *  - effects that keep every point (stretch, tilt …) are mixed point by point;
 *  - all others are cut to the circle, and along its soft rim the shape is
 *    worked out in between the two versions.
 */
import type { Contour, Glyph, StrokePoint, Vec } from '../core/glyph';
import { resampleStroke } from '../core/geometry';
import { densifyClosed } from '../dna/util';
import { normalizeContours } from '../dna/clip';
import { booleanContours } from '../outline/union';
import type { FxZone } from './types';

export const DEFAULT_ZONE: FxZone = { x: 0.75, y: 350, r: 260, soft: 0.5 };
/** limits of the zone's fields */
export const ZONE_RANGE = { x: [-1, 2], y: [-600, 1400], r: [30, 1400], soft: [0, 1] } as const;
/** effects for which a zone makes no sense: they set spacing, not shape */
export const NO_ZONE = new Set(['tracking']);
/** effects that move points without adding or reordering any */
export const KEEPS_POINTS = new Set(['slant', 'bounce', 'jitter', 'stretch', 'xHeight']);

const lim = (v: unknown, [lo, hi]: readonly [number, number], d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

/** Read a zone from a project file; undefined when there is none. */
export function parseZone(raw: unknown): FxZone | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>, d = DEFAULT_ZONE, R = ZONE_RANGE;
  return { x: lim(r.x, R.x, d.x), y: lim(r.y, R.y, d.y), r: lim(r.r, R.r, d.r), soft: lim(r.soft, R.soft, d.soft) };
}

export const mixZone = (a: FxZone, b: FxZone, t: number): FxZone => {
  const m = (p: number, q: number) => Math.round((p + (q - p) * t) * 1000) / 1000;
  return { x: m(a.x, b.x), y: m(a.y, b.y), r: m(a.r, b.r), soft: m(a.soft, b.soft) };
};

/** Strength of the effect at a point: 1 in the middle, 0 at the edge and beyond. */
export function zoneWeight(z: FxZone, advance: number): (x: number, y: number) => number {
  const cx = z.x * advance;
  return (x, y) => {
    const d = Math.hypot(x - cx, y - z.y) / z.r;
    if (d >= 1) return 0;
    if (d <= 1 - z.soft) return 1;
    const t = (1 - d) / z.soft;
    return t * t * (3 - 2 * t);
  };
}

const sameShape = (a: Contour[], b: Contour[]) => a.length === b.length && a.every((c, i) => c.points.length === b[i].points.length);
const circle = (cx: number, cy: number, r: number): Contour[] => [{ points: Array.from({ length: 72 }, (_, i) => { const a = (i / 72) * Math.PI * 2; return [cx + Math.cos(a) * r, cy + Math.sin(a) * r] as Vec; }) }];

/**
 * Run an outline effect in a zone. `run` runs the effect on what it is given.
 * `points`: the effect gives every point back in the same order, so the two
 * versions can be mixed point by point.
 */
export function zonedOutline(contours: Contour[], z: FxZone, advance: number, run: (input: Contour[]) => Contour[], opts: { points?: boolean } = {}): Contour[] {
  const cx = z.x * advance, w = zoneWeight(z, advance);
  if (opts.points) {
    const dense = contours.map((c) => ({ points: densifyClosed(c.points, 12) })), full = run(dense);
    if (sameShape(dense, full)) {
      const mixed = dense.map((c, i) => ({ points: c.points.map((p, k) => { const q = full[i].points[k], t = w(p[0], p[1]); return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t] as Vec; }) }));
      const fixed = normalizeContours(mixed);
      return fixed.length ? fixed : mixed;
    }
  }
  const full = run(contours), inner = z.r * (1 - z.soft);
  const outside = booleanContours(contours, circle(cx, z.y, z.r), 'subtract');
  if (z.r - inner < 12) return booleanContours(outside, booleanContours(full, circle(cx, z.y, z.r + 0.6), 'intersect'), 'union');
  // middle: the effect as it is; rim: a shape halfway between the two, by how deep each point lies in either
  const rim = morph(contours, full, cx, z.y, inner, z.r, w);
  const parts = [booleanContours(rim, circle(cx, z.y, z.r + 0.6), 'intersect')];
  if (inner > 1) { parts[0] = booleanContours(parts[0], circle(cx, z.y, inner), 'subtract'); parts.push(booleanContours(full, circle(cx, z.y, inner + 0.6), 'intersect')); }
  return parts.reduce((acc, p) => booleanContours(acc, p, 'union'), outside);
}

/** Signed distance to the edge of a shape at grid nodes: positive in ink. Only as far as `reach`. */
function depth(contours: Contour[], x0: number, y0: number, step: number, n: number, want: Uint8Array): Float32Array {
  const ax: number[] = [], ay: number[] = [], bx: number[] = [], by: number[] = [];
  for (const c of contours) for (let i = 0, m = c.points.length; i < m; i++) { const p = c.points[i], q = c.points[(i + 1) % m]; ax.push(p[0]); ay.push(p[1]); bx.push(q[0]); by.push(q[1]); }
  const out = new Float32Array(n * n).fill(-1e3), m = ax.length;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    if (!want[j * n + i]) continue;
    const x = x0 + i * step, y = y0 + j * step;
    let best = Infinity, wind = 0;
    for (let k = 0; k < m; k++) {
      const dx = bx[k] - ax[k], dy = by[k] - ay[k], px = x - ax[k], py = y - ay[k];
      if ((ay[k] <= y) !== (by[k] <= y)) { const cross = dx * py - px * dy; if (dy > 0 ? cross > 0 : cross < 0) wind += dy > 0 ? 1 : -1; }
      const l = dx * dx + dy * dy, t = l ? Math.min(1, Math.max(0, (px * dx + py * dy) / l)) : 0, ex = px - t * dx, ey = py - t * dy, d = ex * ex + ey * ey;
      if (d < best) best = d;
    }
    out[j * n + i] = (wind !== 0 ? 1 : -1) * Math.min(1e3, Math.sqrt(best));
  }
  return out;
}

/** A shape between `a` and `b`, more of `b` where the weight is high, for the ring between two radii. */
function morph(a: Contour[], b: Contour[], cx: number, cy: number, inner: number, outer: number, w: (x: number, y: number) => number): Contour[] {
  const edges = a.concat(b).reduce((s, c) => s + c.points.length, 0);
  // fine enough for a clean edge, coarse enough to stay quick on very detailed shapes
  const n = Math.min(200, Math.max(24, Math.ceil((2 * outer) / 5))) > Math.sqrt(3e7 / Math.max(1, edges)) ? Math.max(24, Math.floor(Math.sqrt(3e7 / edges))) : Math.min(200, Math.max(24, Math.ceil((2 * outer) / 5)));
  const step = (2 * outer + 8) / (n - 1), x0 = cx - outer - 4, y0 = cy - outer - 4;
  const want = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const d = Math.hypot(x0 + i * step - cx, y0 + j * step - cy); if (d > inner - 2 * step && d < outer + 2 * step) want[j * n + i] = 1; }
  const da = depth(a, x0, y0, step, n, want), db = depth(b, x0, y0, step, n, want), f = new Float32Array((n + 2) * (n + 2)).fill(-1);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (want[j * n + i]) { const t = w(x0 + i * step, y0 + j * step); f[(j + 1) * (n + 2) + i + 1] = da[j * n + i] * (1 - t) + db[j * n + i] * t || -1e-6; }
  return trace(f, n + 2, x0 - step, y0 - step, step);
}

/** Outlines of the area where a field is positive (marching squares), counter-clockwise around ink. The border must be negative. */
function trace(f: Float32Array, n: number, x0: number, y0: number, step: number): Contour[] {
  // an edge of the grid that the outline crosses: horizontal ones are even, vertical ones odd
  const H = (i: number, j: number) => (j * n + i) * 2, V = (i: number, j: number) => (j * n + i) * 2 + 1;
  const next = new Map<number, number>();
  const link = (from: number, to: number) => next.set(from, to);
  for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) {
    const a = f[j * n + i] > 0, b = f[j * n + i + 1] > 0, c = f[(j + 1) * n + i + 1] > 0, d = f[(j + 1) * n + i] > 0;
    const k = (a ? 1 : 0) | (b ? 2 : 0) | (c ? 4 : 0) | (d ? 8 : 0);
    if (k === 0 || k === 15) continue;
    const S = H(i, j), E = V(i + 1, j), N = H(i, j + 1), W = V(i, j);
    // ink on the left of the direction of travel
    switch (k) {
      case 1: link(S, W); break; case 2: link(E, S); break; case 3: link(E, W); break; case 4: link(N, E); break;
      case 6: link(N, S); break; case 7: link(N, W); break; case 8: link(W, N); break; case 9: link(S, N); break;
      case 11: link(E, N); break; case 12: link(W, E); break; case 13: link(S, E); break; case 14: link(W, S); break;
      case 5: link(S, W); link(N, E); break; case 10: link(E, S); link(W, N); break;
    }
  }
  const at = (e: number): Vec => {
    const c = e >> 1, i = c % n, j = (c - i) / n, v = e & 1, p = f[c], q = f[v ? c + n : c + 1], t = p / (p - q);
    return [x0 + (i + (v ? 0 : t)) * step, y0 + (j + (v ? t : 0)) * step];
  };
  const out: Contour[] = [];
  while (next.size) {
    const start = next.keys().next().value as number, points: Vec[] = [];
    for (let e: number | undefined = start; e !== undefined && next.has(e); ) { points.push(at(e)); const to: number = next.get(e)!; next.delete(e); e = to; }
    if (points.length >= 3) out.push({ points });
  }
  return out;
}

/** Points close enough together for a zone to act on part of a stroke. */
export function denseStrokes(g: Glyph): Glyph {
  return { ...g, strokes: (g.strokes ?? []).map((s) => ({ ...s, points: s.points.length > 1 ? resampleStroke(s.points, 14) : s.points })) };
}

/** Mix two versions of a stroke glyph by zone, or null when their points do not match. */
export function zonedStrokes(before: Glyph, after: Glyph, z: FxZone): Glyph | null {
  const a = before.strokes ?? [], b = after.strokes ?? [], w = zoneWeight(z, before.advance);
  if (a.length !== b.length || a.some((s, i) => s.points.length !== b[i].points.length)) return null;
  return { ...before, strokes: a.map((s, i) => ({ ...s, points: s.points.map((p, k): StrokePoint => { const q = b[i].points[k], t = w(p.x, p.y); return { ...p, x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t, w: p.w + (q.w - p.w) * t }; }) })) };
}
