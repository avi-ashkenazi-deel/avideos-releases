/**
 * Which pairs of letters stand out: measured with the kerner's own two numbers
 * (white and clearance, see kern.ts), but judged against the rhythm the font
 * actually has, so an evenly loose or evenly tight font is never marked.
 */
import type { FontMetrics } from '../core/glyph';
import { KERN, dilateInto, ellipseOffsets, kernClass, kernable, profileOf, createProfileCache, type KernGlyph, type ProfileCache } from './kern';
import { charCase, depthLimit, zoneBands, zoneFor } from './profile';

export interface PairIssue {
  pair: string;
  kind: 'loose' | 'tight';
  /** kerning the pair has now, and the value that would even it out (font units) */
  now: number;
  want: number;
}
export interface AuditOptions {
  metrics: FontMetrics;
  /** pairs in the font now */
  kerning: Record<string, number>;
  /** pairs set by hand: a decision, never marked */
  manual?: Record<string, number>;
  /** a fix never moves a pair further than this (font units) */
  limit?: number;
}

export const AUDIT = {
  /** a gap is uneven when it is off by this share of the font's rhythm, within these bounds (font units) */
  tolerance: 0.38, min: 28, max: 75,
  /** how close two shapes may come, × rhythm. Open shapes (A V T L r) follow the kerner's own rule (1) first; closed
   *  ones only the second, because a round letter normally sits closer than two stems do */
  clearance: [1, 0.7],
  /** a side is open when it carries this share of the deepest white the spacer counts */
  open: 0.4,
  /** letters the rhythm is read from; fewer pairs than this is no rhythm */
  minPairs: 6,
};

interface Side { rm: Float64Array; lm: Float64Array; i0: number; i1: number; adv: number; cls: number; openL: boolean; openR: boolean }

export class SpacingAudit {
  /** white between two typical letters of this font, or 0 when there are too few to tell */
  readonly rhythm: number;
  /** smallest difference that counts as uneven, font units */
  readonly tolerance: number;
  private sides = new Map<string, Side | null>();
  private grown = new Map<string, { r: Float64Array; l: Float64Array }[]>();
  private cache: ProfileCache = createProfileCache();
  private n = 0; private h = 1;
  private offsets: Float64Array[];
  private overhangs = false;

  constructor(private glyphs: Record<string, KernGlyph>, private metrics: FontMetrics) {
    // the rhythm: the middle white of all pairs within one case, unkerned
    const whites: number[] = [];
    let over = 0, sides = 0;
    for (const kase of ['lower', 'upper']) {
      const chars = Object.keys(glyphs).filter((c) => charCase(c) === kase && this.side(c)).slice(0, 40);
      for (const a of chars) {
        const s = this.side(a)!;
        for (const m of [s.rm, s.lm]) { sides++; if (m.some((v) => v < 0)) over++; }
        for (const b of chars) { const w = this.white(s, this.side(b)!); if (w) whites.push(w.white); }
      }
      if (whites.length >= AUDIT.minPairs) break; // lowercase sets the rhythm when there is any
    }
    whites.sort((x, y) => x - y);
    this.rhythm = whites.length >= AUDIT.minPairs ? Math.max(1, whites[whites.length >> 1]) : 0;
    this.overhangs = over > sides * 0.25; // connected scripts mean to touch
    this.tolerance = Math.min(AUDIT.max, Math.max(AUDIT.min, AUDIT.tolerance * this.rhythm));
    const reach = (KERN.reach * (metrics.xHeight > 0 ? metrics.xHeight : 500)) / 2;
    this.offsets = AUDIT.clearance.map((c) => { const rx = (c * this.rhythm) / 2; return ellipseOffsets(rx, Math.max(1, Math.min(rx, reach)), this.h); });
  }

  private side(ch: string): Side | null {
    const hit = this.sides.get(ch);
    if (hit !== undefined) return hit;
    const g = this.glyphs[ch];
    let out: Side | null = null;
    if (g?.contours?.length && kernClass(ch)) {
      const p = profileOf(g.contours, this.metrics, this.cache), n = (this.n = p.ys.length);
      this.h = p.ys[1] - p.ys[0];
      const rm = new Float64Array(n), lm = new Float64Array(n);
      let ink = false;
      for (let i = 0; i < n; i++) {
        const l = p.left[i];
        if (l !== l) { rm[i] = lm[i] = Infinity; } else { rm[i] = g.advance - p.right[i]; lm[i] = l; ink = true; }
      }
      const [i0, i1] = zoneBands(p.ys, zoneFor(ch, this.metrics, p));
      const open = (m: Float64Array) => {
        const depth = depthLimit(this.metrics);
        let near = Infinity, sum = 0;
        for (let i = i0; i < i1; i++) near = Math.min(near, m[i]);
        for (let i = i0; i < i1; i++) sum += Math.min(m[i] - near, depth);
        return near !== Infinity && sum / (i1 - i0) > AUDIT.open * depth;
      };
      if (ink) out = { rm, lm, i0, i1, adv: g.advance, cls: kernClass(ch), openL: open(lm), openR: open(rm) };
    }
    this.sides.set(ch, out);
    return out;
  }

  /** mean white where the two face each other, and how much of the height that is */
  private white(a: Side, b: Side): { white: number; facing: number } | null {
    const i0 = Math.max(a.i0, b.i0), i1 = Math.min(a.i1, b.i1);
    let nearest = Infinity;
    for (let i = i0; i < i1; i++) nearest = Math.min(nearest, a.rm[i] + b.lm[i]);
    if (nearest === Infinity) return null;
    const cap = nearest + KERN.depth * depthLimit(this.metrics);
    let sum = 0, facing = 0;
    for (let i = i0; i < i1; i++) { const g = a.rm[i] + b.lm[i]; sum += Math.min(g, cap); if (g !== Infinity) facing++; }
    return { white: sum / (i1 - i0), facing: facing / Math.max(a.i1 - a.i0, b.i1 - b.i0) };
  }
  private grow(ch: string, s: Side): { r: Float64Array; l: Float64Array }[] {
    let g = this.grown.get(ch);
    if (!g) {
      g = this.offsets.map((o) => {
        const out = { r: new Float64Array(this.n), l: new Float64Array(this.n) };
        dilateInto(s.rm, out.r, 0, this.n, o); dilateInto(s.lm, out.l, 0, this.n, o);
        return out;
      });
      this.grown.set(ch, g);
    }
    return g;
  }

  /** The kerning that would bring this pair to the font's rhythm; null when it cannot be measured. */
  ideal(a: string, b: string): number | null {
    const A = this.side(a), B = this.side(b);
    if (!this.rhythm || !A || !B || !kernable(A.cls, B.cls)) return null;
    const w = this.white(A, B);
    let gmin = Infinity;
    for (let i = 0; i < this.n; i++) gmin = Math.min(gmin, A.rm[i] + B.lm[i]);
    if (gmin === Infinity) return null;
    const want = w ? this.rhythm - w.white : 0;
    let k = 0;
    if (want < 0) {
      const ga = this.grow(a, A), gb = this.grow(b, B);
      for (let c = A.openR || B.openL ? 0 : 1; c < ga.length && -k < this.tolerance; c++) {
        let room = Infinity;
        for (let i = 0; i < this.n; i++) room = Math.min(room, ga[c].r[i] + gb[c].l[i]);
        if (room > 0) k = Math.max(want, -room, -KERN.maxTighten * A.adv) * (KERN.partial + (1 - KERN.partial) * w!.facing);
      }
    }
    // too close: open up, but only letters that really face each other (a dot under an arm is meant to tuck in)
    else if (want > 0 && w!.facing > 0.6) k = want;
    const minGap = Math.max(KERN.minGapLo, Math.min(KERN.minGapHi, KERN.minGap * this.rhythm));
    if (!this.overhangs && gmin + k < minGap) k = minGap - gmin;
    return Math.round(k / KERN.step) * KERN.step + 0;
  }

  /** Uneven pairs in a text, in reading order, each once. */
  check(text: string, o: Omit<AuditOptions, 'metrics'>): PairIssue[] {
    const out: PairIssue[] = [], seen = new Set<string>();
    const lim = o.limit ?? Infinity;
    const cs = [...text];
    for (let i = 1; i < cs.length; i++) {
      const pair = cs[i - 1] + cs[i];
      if (seen.has(pair)) continue;
      seen.add(pair);
      if (o.manual && pair in o.manual) continue;
      const ideal = this.ideal(cs[i - 1], cs[i]);
      if (ideal === null) continue;
      const want = Math.max(-lim, Math.min(lim, ideal)), now = o.kerning[pair] ?? 0;
      // the limit caps the fix, not what counts as uneven; a pair already moved as far as allowed is left in peace
      if (Math.abs(ideal - now) >= this.tolerance && Math.abs(want - now) >= 5 && Math.sign(want - now) === Math.sign(ideal - now)) out.push({ pair, kind: want < now ? 'loose' : 'tight', now, want });
    }
    return out;
  }
}
