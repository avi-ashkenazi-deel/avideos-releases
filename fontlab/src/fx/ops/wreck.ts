/**
 * Wreck ops: structural "destroyer" outline effects. Copies, slices, holes,
 * spikes, grid quantisation and a vertical crush. All outline-stage, all
 * boolean-clean (results go through the polygon clipper).
 */
import type { Contour, Vec } from '../../core/glyph';
import { bboxContours, clamp, dedupe, mapContours, pointInPolygon, signedArea } from '../../core/geometry';
import type { Ring } from '../../outline/strokeExpand';
import { normalizeContours, subtractRings, unionSets, unionWithRings } from '../../dna/clip';
import { densifyClosed, inkArea, ringNormals } from '../../dna/util';
import type { FxCtx, FxParamDef, OutlineOp } from '../types';

const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : d);

const hasInk = (cs: Contour[]) => cs.some((c) => c.points.length >= 3);
/** never hand back nothing when the input had ink */
const orInput = (out: Contour[], input: Contour[]) => (out.length === 0 && hasInk(input) ? input : out);
const translate = (cs: Contour[], dx: number, dy: number) => mapContours(cs, ([x, y]) => [x + dx, y + dy]);
/** nonzero containment: inside more outers than holes */
function insideInk(p: Vec, contours: Contour[]): boolean {
  let w = 0;
  for (const c of contours) {
    if (c.points.length < 3 || !pointInPolygon(p, c.points)) continue;
    w += signedArea(c.points) > 0 ? 1 : -1;
  }
  return w > 0;
}
/** drop degenerate rings */
const cleanup = (cs: Contour[], minArea: number) => cs.map((c) => ({ points: dedupe(c.points) })).filter((c) => c.points.length >= 3 && Math.abs(signedArea(c.points)) >= minArea);

/** union of the glyph with N translated copies */
const echo: OutlineOp = (contours, params) => {
  const copies = Math.round(num(params.copies, 1, 6, 2));
  const dx = num(params.dx, -80, 80, 18);
  const dy = num(params.dy, -80, 80, -12);
  if (!hasInk(contours) || (dx === 0 && dy === 0)) return contours;
  const sets: Contour[][] = [contours];
  for (let i = 1; i <= copies; i++) sets.push(translate(contours, i * dx, i * dy));
  return orInput(unionSets(sets), contours);
};

/** the part of a ring between y0 and y1 (Sutherland–Hodgman against both edges) */
function bandOf(points: Vec[], y0: number, y1: number): Vec[] {
  let ring = points;
  for (const [level, keep] of [[y0, 1], [y1, -1]] as const) {
    const out: Vec[] = [];
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length], dp = (p[1] - level) * keep, dq = (q[1] - level) * keep;
      if (dp >= 0) out.push(p);
      if ((dp > 0 && dq < 0) || (dp < 0 && dq > 0)) out.push([p[0] + ((q[0] - p[0]) * dp) / (dp - dq), level]);
    }
    ring = out;
    if (ring.length < 3) return [];
  }
  return ring;
}

/** strips at any angle, shifted along their length: alternately, or scattered */
const slice: OutlineOp = (contours, params, ctx) => {
  const strips = Math.round(num(params.strips, 2, 120, 6));
  const shift = num(params.shift, 0, 200, 30), scatter = num(params.scatter, 0, 1, 0), gap = num(params.gap, 0, 20, 0);
  const angle = (num(params.angle, -90, 90, 0) * Math.PI) / 180;
  if (!hasInk(contours) || (shift === 0 && gap === 0)) return contours;
  const m = bboxContours(contours), cx = (m.minX + m.maxX) / 2, cy = (m.minY + m.maxY) / 2, co = Math.cos(angle), si = Math.sin(angle);
  const turn = ([x, y]: Vec, s: number): Vec => (angle === 0 ? [x, y] : [cx + (x - cx) * co - (y - cy) * s, cy + (x - cx) * s + (y - cy) * co]);
  // lay the strips level, cut, shift, turn back
  const level = mapContours(contours, (p) => turn(p, -si)), b = bboxContours(level), h = b.maxY - b.minY;
  if (h <= 0) return contours;
  // the clipper wants ink and holes apart: ink, minus its holes, plus what lies in those holes
  const nested = level.filter((c) => c.points.length >= 3).map((c) => { const inside = level.filter((o) => o !== c && o.points.length >= 3 && pointInPolygon(c.points[0], o.points)).length; return { c, inside }; });
  const depth = Math.max(0, ...nested.map((n) => n.inside));
  const zone = ctx.zone, pieces: Contour[][] = Array.from({ length: depth + 1 }, () => []);
  for (let i = 0; i < strips; i++) {
    const y0 = b.minY + (h * i) / strips - (i === 0 ? 1 : 0) + gap / 2, y1 = b.minY + (h * (i + 1)) / strips + (i === strips - 1 ? 1 : 0) - gap / 2;
    if (y1 - y0 < 0.5) continue;
    const even = i % 2 === 0 ? 1 : -1;
    // neighbours move somewhat alike, and drift with time
    const wild = scatter > 0 ? clamp(1.7 * ctx.rng.noise2(i * 0.73 + 0.5, 11.3 + ctx.time * 2), -1, 1) : 0;
    const d = shift * (even * (1 - scatter) + wild * scatter);
    const move = (points: Vec[]): Vec[] => (zone ? densifyClosed(points, 24).map((p): Vec => { const o = turn(p, si); return [p[0] + d * zone(o[0], o[1]), p[1]]; }) : points.map((p): Vec => [p[0] + d, p[1]]));
    for (const { c, inside } of nested) {
      const part = bandOf(signedArea(c.points) < 0 ? [...c.points].reverse() : c.points, y0, y1);
      if (part.length >= 3) pieces[inside].push({ points: move(part) });
    }
  }
  const cut = pieces.reduce((acc, layer, i) => (!layer.length ? acc : i === 0 ? unionSets(layer.map((c) => [c])) : i % 2 ? subtractRings(acc, layer.map((c) => c.points)) : unionWithRings(acc, layer.map((c) => c.points))), [] as Contour[]);
  return orInput(mapContours(cut, (p) => turn(p, si)), contours);
};

/** subtract seeded circles whose centres lie inside the ink */
const holes: OutlineOp = (contours, params, ctx) => {
  const amount = num(params.amount, 0, 1, 0.5);
  const size = num(params.size, 10, 120, 40);
  if (!hasInk(contours) || amount <= 0) return contours;
  const b = bboxContours(contours);
  const pitch = size * 1.6;
  const rings: Ring[] = [];
  const rng = ctx.rng;
  for (let y = b.minY + pitch * 0.5; y <= b.maxY; y += pitch) {
    for (let x = b.minX + pitch * 0.5; x <= b.maxX; x += pitch) {
      // draw every random value regardless of outcome so the pattern is stable per seed
      const cx = x + rng.range(-0.4, 0.4) * pitch;
      const cy = y + rng.range(-0.4, 0.4) * pitch;
      const keep = rng() < amount;
      const r = size * rng.range(0.5, 1);
      if (!keep || rings.length >= 80 || !insideInk([cx, cy], contours)) continue;
      const ring: Ring = [];
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        ring.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
      }
      rings.push(ring);
    }
  }
  if (rings.length === 0) return contours;
  return orInput(subtractRings(contours, rings), contours);
};

/** outward triangles at a seeded fraction of the (densified) vertices */
const spikes: OutlineOp = (contours, params, ctx) => {
  const amount = num(params.amount, 0, 1, 0.4);
  const length = num(params.length, 10, 200, 60);
  if (!hasInk(contours) || amount <= 0) return contours;
  const hw = length * 0.35 * 0.5;
  const rings: Ring[] = [];
  const rng = ctx.rng;
  outer: for (const c of contours) {
    if (c.points.length < 3) continue;
    const ring = densifyClosed(dedupe(c.points), 20);
    const normals = ringNormals(ring);
    for (let i = 0; i < ring.length; i++) {
      if (rng() >= amount) continue;
      if (rings.length >= 400) break outer;
      const v = ring[i], n = normals[i];
      const t: Vec = [-n[1], n[0]];
      // base sits 2 units inside the ink so the triangle always overlaps it
      const bx = v[0] - n[0] * 2, by = v[1] - n[1] * 2;
      rings.push([
        [bx - t[0] * hw, by - t[1] * hw],
        [bx + t[0] * hw, by + t[1] * hw],
        [v[0] + n[0] * length, v[1] + n[1] * length],
      ]);
    }
  }
  if (rings.length === 0) return contours;
  return orInput(unionWithRings(contours, rings), contours);
};

/** quantise every vertex to a grid: stairs, or blobs once the corners are rounded */
const gridSnap: OutlineOp = (contours, params) => {
  const cell = num(params.cell, 8, 160, 40), tall = num(params.tall, 0, 160, 0) || cell, round = num(params.round, 0, 100, 0);
  const cellY = Math.max(8, tall);
  if (!hasInk(contours)) return contours;
  const snap = ([x, y]: Vec): Vec => [Math.round(x / cell) * cell, Math.round(y / cellY) * cellY];
  const minArea = cell * cellY;
  // walk the outline on the grid, one direction at a time, so that slopes become steps
  const stairs = (points: Vec[]): Vec[] => {
    const on = dedupe(densifyClosed(points, Math.min(cell, cellY) / 2).map(snap)), out: Vec[] = [];
    if (params.steps < 0.5) return on;
    on.forEach((p, i) => { const q = on[(i + 1) % on.length]; out.push(p); if (p[0] !== q[0] && p[1] !== q[1]) out.push([q[0], p[1]]); });
    return out;
  };
  const snapped = cleanup(contours.map((c) => ({ points: stairs(c.points) })), minArea);
  if (snapped.length === 0) return contours;
  // the clipper can add off-grid intersection vertices; pull those back onto the grid too
  const out = cleanup(mapContours(normalizeContours(snapped), snap), minArea);
  const done = out.length ? out : snapped;
  return orInput(round >= 2 ? normalizeContours(roundSteps(dropStraight(done), round)) : done, contours);
};

/** Round every corner with a true arc; neighbours share the edge between them, so that small steps turn into a wave. */
const roundSteps = (cs: Contour[], radius: number): Contour[] => cs.map((c) => {
  const p = c.points, n = p.length, len = (i: number) => Math.hypot(p[(i + 1) % n][0] - p[i][0], p[(i + 1) % n][1] - p[i][1]), out: Vec[] = [];
  for (let i = 0; i < n; i++) {
    const v = p[i], a = p[(i + n - 1) % n], b = p[(i + 1) % n], la = len((i + n - 1) % n), lb = len(i), r = Math.min(radius, la / 2, lb / 2);
    const s: Vec = [v[0] + ((a[0] - v[0]) * r) / la, v[1] + ((a[1] - v[1]) * r) / la], e: Vec = [v[0] + ((b[0] - v[0]) * r) / lb, v[1] + ((b[1] - v[1]) * r) / lb];
    // the weight that makes a rational curve through the corner a circular arc
    const cos = ((a[0] - v[0]) * (b[0] - v[0]) + (a[1] - v[1]) * (b[1] - v[1])) / (la * lb), k = Math.sqrt(Math.max(0, (1 - cos) / 2)), steps = Math.max(3, Math.min(12, Math.round(r / 5)));
    for (let j = 0; j <= steps; j++) { const t = j / steps, m = 1 - t, w = m * m + 2 * k * m * t + t * t; out.push([(m * m * s[0] + 2 * k * m * t * v[0] + t * t * e[0]) / w, (m * m * s[1] + 2 * k * m * t * v[1] + t * t * e[1]) / w]); }
  }
  return { points: out };
});

/** remove vertices that lie on a straight line: rounding needs the real corners */
const dropStraight = (cs: Contour[]): Contour[] => cs.map((c) => ({
  points: c.points.filter((p, i, all) => { const a = all[(i + all.length - 1) % all.length], b = all[(i + 1) % all.length]; return Math.abs((p[0] - a[0]) * (b[1] - p[1]) - (p[1] - a[1]) * (b[0] - p[0])) > 1e-6; }),
})).filter((c) => c.points.length >= 3);

/** insert vertices where edges cross y = level */
function splitAtY(points: Vec[], level: number): Vec[] {
  const n = points.length;
  const out: Vec[] = [];
  for (let i = 0; i < n; i++) {
    const a = points[i], b = points[(i + 1) % n];
    out.push(a);
    if ((a[1] < level && b[1] > level) || (a[1] > level && b[1] < level)) {
      const t = (level - a[1]) / (b[1] - a[1]);
      out.push([a[0] + (b[0] - a[0]) * t, level]);
    }
  }
  return out;
}

/** squash a horizontal band around xHeight/2 to zero height */
const crush: OutlineOp = (contours, params, ctx: FxCtx) => {
  const amount = num(params.amount, 0, 1, 0.5);
  if (!hasInk(contours) || amount <= 0) return contours;
  const b = bboxContours(contours);
  const bh = amount * (b.maxY - b.minY) * 0.6;
  if (bh <= 0) return contours;
  const c = ctx.metrics.xHeight / 2;
  const b0 = c - bh / 2, b1 = c + bh / 2;
  const squash = ([x, y]: Vec): Vec => (y >= b1 ? [x, y - bh] : y > b0 ? [x, b0] : [x, y]);
  const mapped = cleanup(contours.map((k) => ({ points: splitAtY(splitAtY(k.points, b0), b1).map(squash) })), 1);
  if (mapped.length === 0) return contours;
  const out = normalizeContours(mapped);
  if (out.length === 0 || inkArea(out) <= 0) return orInput(mapped, contours);
  return out;
};

export const WRECK_OPS: Record<string, OutlineOp> = { echo, slice, holes, spikes, gridSnap, crush };

export const WRECK_DEFS: Record<string, { label: string; hint: string; params: FxParamDef[] }> = {
  echo: {
    label: 'Echo',
    hint: 'Repeated offset copies',
    params: [
      { key: 'copies', label: 'Copies', min: 1, max: 6, step: 1, default: 2 },
      { key: 'dx', label: 'Offset x', min: -80, max: 80, step: 1, default: 18 },
      { key: 'dy', label: 'Offset y', min: -80, max: 80, step: 1, default: -12 },
    ],
  },
  slice: {
    label: 'Slice',
    hint: 'Cut into strips at any angle and shift them, in turn or scattered',
    params: [
      { key: 'strips', label: 'Strips', min: 2, max: 120, step: 1, default: 6, hint: 'Many strips make a large font file' },
      { key: 'shift', label: 'Shift', min: 0, max: 200, step: 1, default: 30 },
      { key: 'angle', label: 'Angle', min: -90, max: 90, step: 1, default: 0 },
      { key: 'scatter', label: 'Scatter', min: 0, max: 1, step: 0.01, default: 0, hint: '0 = left and right in turn, 1 = every strip its own way' },
      { key: 'gap', label: 'Gap', min: 0, max: 20, step: 1, default: 0, hint: 'White between the strips, in font units' },
    ],
  },
  holes: {
    label: 'Holes',
    hint: 'Swiss-cheese the letter',
    params: [
      { key: 'amount', label: 'Amount', min: 0, max: 1, step: 0.01, default: 0.5 },
      { key: 'size', label: 'Size', min: 10, max: 120, step: 1, default: 40 },
    ],
  },
  spikes: {
    label: 'Spikes',
    hint: 'Thorns sprouting from the outline',
    params: [
      { key: 'amount', label: 'Amount', min: 0, max: 1, step: 0.01, default: 0.4 },
      { key: 'length', label: 'Length', min: 10, max: 200, step: 1, default: 60 },
    ],
  },
  gridSnap: {
    label: 'Grid snap',
    hint: 'Everything on a grid: stairs, or blobs with rounded corners',
    params: [
      { key: 'cell', label: 'Step width', min: 8, max: 160, step: 1, default: 40 },
      { key: 'tall', label: 'Step height', min: 0, max: 160, step: 1, default: 0, hint: '0 = the same as the width' },
      { key: 'round', label: 'Rounding', min: 0, max: 100, step: 1, default: 0, hint: 'Rounds every corner of the steps' },
      { key: 'steps', label: 'Right angles only', min: 0, max: 1, step: 1, default: 0, hint: 'Slopes become stairs instead of short diagonals' },
    ],
  },
  crush: {
    label: 'Crush',
    hint: 'Squash the middle band flat',
    params: [{ key: 'amount', label: 'Amount', min: 0, max: 1, step: 0.01, default: 0.5 }],
  },
};
