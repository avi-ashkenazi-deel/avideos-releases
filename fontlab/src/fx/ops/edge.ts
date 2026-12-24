/**
 * Outline wave: a wave that runs along the edge of the letter and pushes it in
 * and out, from a smooth ripple to leaning saw teeth.
 */
import type { Contour, Vec } from '../../core/glyph';
import { clamp } from '../../core/geometry';
import { normalizeContours } from '../../dna/clip';
import type { FxParamDef, OutlineOp } from '../types';

const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : d);
const frac = (v: number) => v - Math.floor(v);

/** the wave at position `u` (in waves): -1..1, a sine for k = 0, a saw that climbs and drops at once for k = 1 */
export const waveform = (u: number, k: number): number => (1 - k) * Math.sin(u * Math.PI * 2) + k * (2 * frac(u) - 1);

interface Walk { len: number; at: (s: number) => Vec; normal: (s: number, reach: number) => Vec; corners: number[] }

/** Position and outward direction by distance along a closed ring. */
function walk(points: Vec[]): Walk {
  const n = points.length, acc = [0];
  for (let i = 0; i < n; i++) { const a = points[i], b = points[(i + 1) % n]; acc.push(acc[i] + Math.hypot(b[0] - a[0], b[1] - a[1])); }
  const len = acc[n];
  const at = (s: number): Vec => {
    const d = ((s % len) + len) % len;
    let lo = 0, hi = n;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (acc[m] <= d) lo = m; else hi = m; }
    const a = points[lo], b = points[(lo + 1) % n], l = acc[lo + 1] - acc[lo] || 1, t = (d - acc[lo]) / l;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };
  return {
    len, at, corners: acc.slice(0, n),
    normal: (s, reach) => { const p = at(s - reach), q = at(s + reach), dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy); return l > 1e-6 ? [dy / l, -dx / l] : [0, 0]; },
  };
}

export const edgeWave: OutlineOp = (contours, params, ctx) => {
  const height = num(params.amount, 0, 150, 28), waves = num(params.waves, 2, 90, 16), teeth = num(params.teeth, 0, 1, 0), phase = num(params.phase, 0, 1, 0) + ctx.time * 0.5;
  const rings = contours.filter((c) => c.points.length >= 3);
  if (!rings.length || height === 0) return contours;
  const walks = rings.map((c) => walk(c.points)), longest = Math.max(...walks.map((w) => w.len));
  if (longest < 1) return contours;
  const mapped: Contour[] = walks.map((w) => {
    // waves are as long on every contour; a whole number of them, so that the ring closes
    const n = Math.max(1, Math.round((waves * w.len) / longest)), wave = w.len / n;
    const reach = clamp(wave * 0.14, 3, 24), step = Math.min(12, wave / 14), jump = Math.min(0.02, 0.4 / wave);
    // even samples, the corners of the letter, and both sides of every tooth's drop
    const us: number[] = [];
    for (let i = 0, m = Math.ceil(w.len / step); i < m; i++) us.push((i / m) * n);
    for (const s of w.corners) us.push(s / wave);
    if (teeth > 0.01) for (let i = 0; i < n; i++) us.push(i + jump - phase, i - jump - phase);
    const seen = us.map((u) => ((u % n) + n) % n).sort((a, b) => a - b).filter((u, i, all) => !i || u - all[i - 1] > 1e-5);
    return {
      points: seen.map((u): Vec => {
        const s = u * wave, p = w.at(s), t = ctx.zone ? ctx.zone(p[0], p[1]) : 1;
        if (t <= 0) return p;
        const d = height * t * waveform(u + phase, teeth), [nx, ny] = w.normal(s, reach);
        return [p[0] + nx * d, p[1] + ny * d];
      }),
    };
  });
  const out = normalizeContours(mapped);
  return out.length ? out : contours;
};

export const EDGE_DEFS: Record<string, { label: string; hint: string; params: FxParamDef[] }> = {
  edgeWave: {
    label: 'Outline wave', hint: 'A wave that runs along the edge of the letter, from a soft ripple to saw teeth.',
    params: [
      { key: 'amount', label: 'Depth', min: 0, max: 150, step: 1, default: 28, hint: 'How far the edge is pushed in and out, in font units' },
      { key: 'waves', label: 'Waves', min: 2, max: 90, step: 1, default: 16, hint: 'Along the longest edge of the letter' },
      { key: 'teeth', label: 'Teeth', min: 0, max: 1, step: 0.01, default: 0, hint: '0 = smooth, 1 = saw teeth' },
      { key: 'phase', label: 'Move', min: 0, max: 1, step: 0.01, default: 0, hint: 'Slides the wave along the edge; 0 and 1 are the same' }],
  },
};
