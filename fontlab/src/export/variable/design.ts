/**
 * The designspace of the exported variable font: its axes, and for every
 * letter the places where a shape has to be stored.
 *
 * Each axis is stored at its ends. Between them a variable font moves points
 * in straight lines, and with two axes at once it adds the two movements up.
 * Where that would visibly differ from what FontLab draws, the letter gets a
 * further stored shape there: halfway along one axis, or at a corner where
 * two or three axes meet. Letters that do not need it do not get it, which
 * keeps the file small.
 */
import type { DnaParams, Glyph, Vec } from '../../core/glyph';
import { VariationModel, type NormLoc } from './model';
import { AXIS_DEFS, evaluate, pin, structureOf, planMasters, type GlyphStruct, type VarAxisTag } from './masters';
import type { VarAxisSpec } from './index';

/** Visible difference (font units, 1000 per em) from which a letter gets another stored shape. */
export const SHAPE_TOLERANCE = 5;

/** Slant is an angle, but points shift by its tangent: the axis is mapped so that equal steps shift equally. */
function slantMap(axis: VarAxisSpec): [number, number][] {
  const users = new Set<number>([axis.default]);
  for (let u = axis.min; u <= axis.max; u += 2.5) users.add(u);
  return [...users].sort((a, b) => a - b).map((u) => [u, Math.round(Math.tan((u * Math.PI) / 180) * 1e5) / 1e3]);
}

function interp(v: number, pts: [number, number][], from: 0 | 1, to: 0 | 1): number {
  if (v <= pts[0][from]) return pts[0][to];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    if (v <= b[from]) return a[to] + ((v - a[from]) / (b[from] - a[from])) * (b[to] - a[to]);
  }
  return pts[pts.length - 1][to];
}

export interface GlyphPlan {
  st: GlyphStruct;
  /** where this letter's shape is stored (normalized; the first is the default) */
  locs: NormLoc[];
  /** the stored shapes: x, y of every point, then the advance */
  shapes: Float64Array[];
  model: VariationModel;
  deltas: Float64Array[];
}

export class VarDesign {
  readonly axes: VarAxisSpec[];
  /** ends of the axes that differ from the default */
  readonly sides: NormLoc[];
  private readonly order: string[];
  private readonly toDna: (user: Record<string, number>) => DnaParams;

  constructor(dna: DnaParams, tags: VarAxisTag[]) {
    const plan = planMasters(dna, tags);
    this.axes = plan.axes.map((a) => (a.tag === 'slnt' ? { ...a, map: slantMap(a) } : a));
    this.order = this.axes.map((a) => a.tag);
    this.toDna = plan.dnaFor;
    this.sides = this.axes.flatMap((a) => [...(a.min < a.default ? [{ [a.tag]: -1 }] : []), ...(a.max > a.default ? [{ [a.tag]: 1 }] : [])]);
  }

  /** Normalized position → axis values as the font's users see them. */
  toUser(loc: NormLoc): Record<string, number> {
    return Object.fromEntries(this.axes.map((a) => {
      const n = loc[a.tag] ?? 0;
      const [lo, def, hi] = [a.min, a.default, a.max].map((v) => (a.map ? interp(v, a.map, 0, 1) : v));
      const d = n < 0 ? def + n * (def - lo) : def + n * (hi - def);
      return [a.tag, n === 0 ? a.default : a.map ? interp(d, a.map, 1, 0) : d];
    }));
  }

  /** Axis values → normalized position. */
  toNorm(user: Record<string, number>): NormLoc {
    const out: NormLoc = {};
    for (const a of this.axes) {
      const m = (v: number) => (a.map ? interp(v, a.map, 0, 1) : v);
      const v = Math.min(a.max, Math.max(a.min, user[a.tag] ?? a.default));
      const n = v < a.default ? (m(v) - m(a.default)) / (m(a.default) - m(a.min)) : v > a.default ? (m(v) - m(a.default)) / (m(a.max) - m(a.default)) : 0;
      if (n) out[a.tag] = n;
    }
    return out;
  }

  structure(g: Glyph): GlyphStruct { return pin(structureOf(g), this.toDna(this.toUser({}))); }

  /** points per contour: the same everywhere in the designspace */
  sizes(st: GlyphStruct): number[] { return evaluate(st, this.toDna(this.toUser({}))).rings.map((r) => r.length); }

  /** What FontLab draws at a position. */
  drawn(st: GlyphStruct, loc: NormLoc): Float64Array {
    const { rings, advance } = evaluate(st, this.toDna(this.toUser(loc)));
    const out = new Float64Array(rings.reduce((n, r) => n + r.length * 2, 1));
    let i = 0;
    for (const r of rings) for (const [x, y] of r) { out[i++] = x; out[i++] = y; }
    out[i] = advance;
    return out;
  }

  private model(locs: NormLoc[], shapes: Float64Array[]): Pick<GlyphPlan, 'model' | 'deltas'> {
    const model = new VariationModel(locs, this.order);
    return { model, deltas: model.deltas(shapes) };
  }

  /** Corners where `n` axes stand at an end each. */
  private corners(n: number, from = 0): NormLoc[] {
    if (n === 0) return [{}];
    return this.sides.slice(from).flatMap((a, i) => this.corners(n - 1, from + i + 1).filter((b) => !(Object.keys(a)[0] in b)).map((b) => ({ ...a, ...b })));
  }

  /**
   * Decide where this letter needs stored shapes. `extra: false` = only the
   * ends of the axes; `corners: false` = nothing for axis combinations (enough
   * to follow one axis at a time, and much quicker).
   */
  plan(g: Glyph, opts: { extra?: boolean; corners?: boolean } = {}): GlyphPlan {
    const st = this.structure(g);
    const sizes = this.sizes(st);
    const locs: NormLoc[] = [{}, ...this.sides];
    const shapes = locs.map((l) => this.drawn(st, l));
    let m = this.model(locs, shapes);
    if (opts.extra !== false) {
      const halves = this.sides.map((s) => Object.fromEntries(Object.entries(s).map(([t, v]) => [t, v / 2])));
      // one axis at its end while the other is halfway, for the shapes a corner alone does not settle
      const between = this.corners(2).flatMap((c) => Object.keys(c).map((t) => ({ ...c, [t]: c[t] / 2 })));
      for (const stage of opts.corners === false ? [halves] : [halves, this.corners(2), between, this.corners(3)]) {
        const add: [NormLoc, Float64Array][] = [];
        for (const loc of stage) {
          const want = this.drawn(st, loc);
          if (visibleGap(want, m.model.at(loc, m.deltas), sizes, SHAPE_TOLERANCE) > SHAPE_TOLERANCE) add.push([loc, want]);
        }
        if (!add.length) continue;
        for (const [l, s] of add) { locs.push(l); shapes.push(s); }
        m = this.model(locs, shapes);
      }
    }
    return { st, locs, shapes, ...m };
  }

  /** What the exported font shows at a position. */
  shown(p: GlyphPlan, loc: NormLoc): Float64Array { return p.model.at(loc, p.deltas); }

  /** The largest visible difference between the font and the drawing over a set of positions between the stored shapes. */
  worstGap(p: GlyphPlan): { gap: number; loc: NormLoc } {
    const sizes = this.sizes(p.st);
    let gap = 0, at: NormLoc = {};
    const probes: NormLoc[] = [];
    for (const s of this.sides) for (const k of [0.25, 0.5, 0.75]) probes.push(Object.fromEntries(Object.entries(s).map(([t, v]) => [t, v * k])));
    for (const c of this.corners(2)) for (const ks of [[0.5, 0.5], [0.75, 0.75], [1, 0.25], [1, 0.75], [0.25, 1], [0.75, 1]]) probes.push(Object.fromEntries(Object.entries(c).map(([t, v], i) => [t, v * ks[i]])));
    for (const loc of probes) {
      const d = visibleGap(this.drawn(p.st, loc), this.shown(p, loc), sizes, Math.max(gap, 1));
      if (d > gap) { gap = d; at = loc; }
    }
    return { gap, loc: at };
  }
}

/** Rebuild rings from a flat list of coordinates. */
export function toRings(flat: ArrayLike<number>, sizes: number[]): Vec[][] {
  let i = 0;
  return sizes.map((n) => Array.from({ length: n }, () => [flat[i++], flat[i++]] as Vec));
}

/** Is a point in ink (nonzero winding, as fonts are filled)? */
function inInk(x: number, y: number, flat: ArrayLike<number>, sizes: number[]): boolean {
  let w = 0, start = 0;
  for (const n of sizes) {
    let ax = flat[start + (n - 1) * 2], ay = flat[start + (n - 1) * 2 + 1];
    for (let k = 0; k < n; k++) {
      const bx = flat[start + k * 2], by = flat[start + k * 2 + 1];
      if (ay <= y !== by <= y) { const cross = (bx - ax) * (y - ay) - (x - ax) * (by - ay); if (by > ay ? cross > 0 : cross < 0) w += by > ay ? 1 : -1; }
      ax = bx; ay = by;
    }
    start += n * 2;
  }
  return w !== 0;
}

function edgeDistance(x: number, y: number, flat: ArrayLike<number>, sizes: number[]): number {
  let best = Infinity, start = 0;
  for (const n of sizes) {
    let ax = flat[start + (n - 1) * 2], ay = flat[start + (n - 1) * 2 + 1];
    for (let k = 0; k < n; k++) {
      const bx = flat[start + k * 2], by = flat[start + k * 2 + 1];
      const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
      const t = l ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / l)) : 0;
      const ex = x - ax - t * dx, ey = y - ay - t * dy, d = ex * ex + ey * ey;
      if (d < best) best = d;
      ax = bx; ay = by;
    }
    start += n * 2;
  }
  return Math.sqrt(best);
}

/**
 * How far ink sticks out of the other shape, whichever way round. Points
 * hidden inside ink on both sides do not count: they cannot be seen. Points
 * that are less than `floor` from their partner are not looked at.
 */
export function visibleGap(a: ArrayLike<number>, b: ArrayLike<number>, sizes: number[], floor = 0): number {
  let gap = 0;
  const n = sizes.reduce((s, v) => s + v, 0);
  for (let i = 0; i < n; i++) {
    const ax = a[i * 2], ay = a[i * 2 + 1], bx = b[i * 2], by = b[i * 2 + 1];
    if (Math.hypot(ax - bx, ay - by) <= Math.max(floor, gap)) continue;
    if (!inInk(ax, ay, b, sizes)) gap = Math.max(gap, edgeDistance(ax, ay, b, sizes));
    if (!inInk(bx, by, a, sizes)) gap = Math.max(gap, edgeDistance(bx, by, a, sizes));
  }
  return gap;
}

export interface AxisIssue { ch: string; gap: number; user: Record<string, number> }

/** Visible difference from which a letter is reported: it stays off even with its extra stored shapes. */
export const REPORT_GAP = 10;

const hasShape = (g: Glyph) => (g.strokes?.length ?? 0) + (g.contours?.length ?? 0) > 0;
/** let the page breathe between letters */
const breathe = () => new Promise<void>((r) => setTimeout(r, 0));

/** Run `fn` over the letters without freezing the page. Resolves early (false) when `stop()` says so. */
export async function eachLetter(glyphs: Glyph[], fn: (g: Glyph, i: number) => void, opts: { onProgress?: (done: number, total: number) => void; stop?: () => boolean } = {}): Promise<boolean> {
  let t = performance.now();
  for (let i = 0; i < glyphs.length; i++) {
    fn(glyphs[i], i);
    if (performance.now() - t < 30) continue;
    opts.onProgress?.(i + 1, glyphs.length);
    await breathe();
    if (opts.stop?.()) return false;
    t = performance.now();
  }
  return !opts.stop?.();
}

/** Letters whose shape in the variable font still differs visibly from FontLab's drawing somewhere, worst first. */
export async function auditLetters(design: VarDesign, glyphs: Glyph[], opts: Parameters<typeof eachLetter>[2] = {}): Promise<AxisIssue[] | null> {
  const out: AxisIssue[] = [];
  const done = await eachLetter(glyphs.filter(hasShape), (g) => {
    const w = design.worstGap(design.plan(g));
    if (w.gap > REPORT_GAP) out.push({ ch: g.char, gap: w.gap, user: design.toUser(w.loc) });
  }, opts);
  return done ? out.sort((a, b) => b.gap - a.gap) : null;
}

export const AXIS_TAGS = Object.keys(AXIS_DEFS) as VarAxisTag[];
