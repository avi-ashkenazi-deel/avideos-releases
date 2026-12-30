import polygonClipping from 'polygon-clipping';
import type { Contour, Vec } from '../core/glyph';
import { dedupe, signedArea, pointInPolygon } from '../core/geometry';
import type { Ring } from './strokeExpand';

type PC = typeof polygonClipping;
const pc: PC = (polygonClipping as any).default ?? polygonClipping;

function toMulti(contours: Contour[]): [number, number][][][] {
  // Each contour as its own polygon; clipper sorts out holes by winding/containment.
  return contours.filter((c) => c.points.length >= 3).map((c) => [c.points.map((p) => [p[0], p[1]] as [number, number])]);
}

function fromMulti(mp: [number, number][][][]): Contour[] {
  const out: Contour[] = [];
  for (const poly of mp) {
    for (const ring of poly) {
      const pts = dedupe(ring.map((p) => [p[0], p[1]] as Vec));
      if (pts.length >= 3 && Math.abs(signedArea(pts)) > 0.5) out.push({ points: pts });
    }
  }
  return out;
}

/** Union many simple rings into clean contours (outer CCW, holes CW). */
export function unionRings(rings: Ring[]): Contour[] {
  const polys = rings.filter((r) => r.length >= 3).map((r) => [r.map((p) => [p[0], p[1]] as [number, number])]);
  if (polys.length === 0) return [];
  try {
    return fromMulti(pc.union(...(polys as [any, ...any[]])));
  } catch {
    // extremely rare degenerate input: retry with rounded coordinates
    const rounded = polys.map((p) => p.map((r) => r.map(([x, y]) => [Math.round(x * 4) / 4, Math.round(y * 4) / 4] as [number, number])));
    return fromMulti(pc.union(...(rounded as [any, ...any[]])));
  }
}

/**
 * Union existing contours (imported / traced / post-DNA) into clean contours.
 * Contours are grouped by nesting depth (even = outer, odd = hole in its
 * parent) so holes survive the union regardless of winding convention, and
 * overlapping outers at the same depth merge correctly.
 */
/** Group contours into polygon-clipping polygons by nesting depth (even = outer with its odd-depth holes). */
export function toPolygons(contours: Contour[]): [number, number][][][] {
  const cs = contours.filter((c) => c.points.length >= 3);
  const n = cs.length;
  if (n === 0) return [];
  const depth = new Array<number>(n).fill(0);
  const parent = new Array<number>(n).fill(-1);
  const areas = cs.map((c) => Math.abs(signedArea(c.points)));
  for (let i = 0; i < n; i++) {
    const probe = probePoint(cs[i].points);
    let best = -1;
    for (let j = 0; j < n; j++) {
      if (i === j || areas[j] <= areas[i]) continue;
      if (pointInPolygon(probe, cs[j].points) && liesWithin(cs[i].points, cs[j].points)) { depth[i]++; if (best < 0 || areas[j] < areas[best]) best = j; }
    }
    parent[i] = best;
  }
  const polys: [number, number][][][] = [];
  for (let i = 0; i < n; i++) {
    if (depth[i] % 2 !== 0) continue;
    const rings: [number, number][][] = [cs[i].points.map((p) => [p[0], p[1]] as [number, number])];
    for (let j = 0; j < n; j++) if (parent[j] === i && depth[j] === depth[i] + 1) rings.push(cs[j].points.map((p) => [p[0], p[1]] as [number, number]));
    polys.push(rings);
  }
  return polys;
}

/**
 * Union existing contours (imported / traced / post-DNA) into clean contours.
 * Holes survive regardless of winding convention; overlapping outers merge.
 */
export function unionContours(contours: Contour[]): Contour[] {
  const polys = toPolygons(contours);
  if (polys.length === 0) return [];
  return robust((p) => pc.union(...(p as [any, ...any[]])), polys) ?? contours;
}

type Polys = [number, number][][][];

/** The clipper gives up on rare, nearly touching shapes: try again on ever coarser coordinates. Null when nothing helps. */
function robust(op: (a: any, b: any) => any, a: Polys, b: Polys = []): Contour[] | null {
  const snap = (p: Polys, q: number): Polys => (q ? p.map((poly) => poly.map((r) => r.map(([x, y]) => [Math.round(x * q) / q, Math.round(y * q) / q] as [number, number]))) : p);
  for (const q of [0, 4, 3, 2, 1]) { try { return fromMulti(op(snap(a, q), snap(b, q))); } catch { /* next */ } }
  return null;
}

export type BooleanOp = 'union' | 'subtract' | 'intersect' | 'xor';

/** Generic boolean between two contour sets. */
export function booleanContours(a: Contour[], b: Contour[], op: BooleanOp): Contour[] {
  const pa = toPolygons(a), pb = toPolygons(b);
  const all = (p: Polys) => (p.length ? robust((x) => pc.union(...(x as [any, ...any[]])), p) : []);
  if (op === 'union') return all([...pa, ...pb]) ?? [...a, ...b];
  if (!pa.length) return op === 'xor' ? all(pb) ?? b : [];
  if (!pb.length) return op === 'intersect' ? [] : all(pa) ?? a;
  return robust(op === 'subtract' ? pc.difference : op === 'intersect' ? pc.intersection : pc.xor, pa, pb) ?? a;
}

/** Is the whole ring inside the other one (touching is fine)? A stroke that merely starts inside another, like the arms
 *  of an aleph in a font with overlapping parts, is ink and not a hole. */
function liesWithin(inner: Vec[], outer: Vec[]): boolean {
  const out = (p: Vec) => !pointInPolygon(p, outer) && distanceTo(p, outer) > 0.5;
  for (let i = 0, k = inner.length - 1; i < inner.length; k = i++) {
    const a = inner[k], b = inner[i];
    if (out(b) || out([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])) return false;
  }
  return true;
}
function distanceTo(p: Vec, ring: Vec[]): number {
  let best = Infinity;
  for (let i = 0, k = ring.length - 1; i < ring.length; k = i++) {
    const a = ring[k], dx = ring[i][0] - a[0], dy = ring[i][1] - a[1], l = dx * dx + dy * dy;
    const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
    best = Math.min(best, Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy));
  }
  return best;
}

/** a point guaranteed to be just inside the ring near its first vertex */
function probePoint(ring: Vec[]): Vec {
  // midpoint of first edge nudged along the inward normal (orientation-agnostic: test both sides)
  const a = ring[0], b = ring[1];
  const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l = Math.hypot(dx, dy) || 1;
  const nx = -dy / l, ny = dx / l;
  const p1: Vec = [mx + nx * 0.01, my + ny * 0.01];
  return pointInPolygon(p1, ring) ? p1 : [mx - nx * 0.01, my - ny * 0.01];
}

/** Subtract `cutters` from `subject`. */
export function differenceContours(subject: Contour[], cutters: Ring[]): Contour[] {
  const s = toMulti(subject);
  if (s.length === 0) return [];
  const c = cutters.filter((r) => r.length >= 3).map((r) => [r.map((p) => [p[0], p[1]] as [number, number])]);
  if (c.length === 0) return subject;
  return fromMulti(pc.difference(s as any, ...(c as [any, ...any[]])));
}
