/**
 * How an OpenType variable font works out a shape between its masters, as
 * described in the OpenType spec ("Font variations overview", interpolation
 * algorithm). fontTools builds the exported font by the same rules, so this
 * predicts exactly what the font will show at any axis setting (see
 * tests/unit/varModel.test.ts, which compares the two).
 *
 * Locations are normalized: every axis runs -1 (minimum) … 0 (default) … 1
 * (maximum), and axes standing at 0 are left out.
 */
export type NormLoc = Record<string, number>;
export type Support = Record<string, [lower: number, peak: number, upper: number]>;

/** The order masters are taken in: fewer axes first, then the ones that sit on another master's axis value. */
function sortedIndices(locs: NormLoc[], axisOrder: string[]): number[] {
  const points = new Map<string, Set<number>>();
  for (const l of locs) {
    const ks = Object.keys(l);
    if (ks.length === 1) (points.get(ks[0]) ?? points.set(ks[0], new Set([0])).get(ks[0])!).add(l[ks[0]]);
  }
  const key = (l: NormLoc): number[] => {
    const axes = axisOrder.filter((a) => a in l);
    return [axes.length, -axes.filter((a) => points.get(a)?.has(l[a])).length, ...axes.map((a) => axisOrder.indexOf(a)), ...axes.map((a) => Math.sign(l[a])), ...axes.map((a) => Math.abs(l[a]))];
  };
  const keys = locs.map(key);
  return locs.map((_, i) => i).sort((i, j) => {
    const a = keys[i], b = keys[j];
    for (let k = 0; k < Math.min(a.length, b.length); k++) if (a[k] !== b[k]) return a[k] - b[k];
    return a.length - b.length;
  });
}

/** How strongly a master's change counts at a location, 0..1. */
export function supportScalar(loc: NormLoc, support: Support): number {
  let s = 1;
  for (const axis in support) {
    const [lower, peak, upper] = support[axis], v = loc[axis] ?? 0;
    if (v === peak) continue;
    if (v <= lower || v >= upper) return 0;
    s *= v < peak ? (v - lower) / (peak - lower) : (v - upper) / (peak - upper);
  }
  return s;
}

export class VariationModel {
  /** indices into the locations given, in the order the deltas are computed */
  readonly order: number[];
  /** the region each (ordered) master acts in */
  readonly supports: Support[];
  private weights: number[][];

  constructor(locations: NormLoc[], axisOrder: string[]) {
    this.order = sortedIndices(locations, axisOrder);
    const locs = this.order.map((i) => locations[i]);
    const lo: NormLoc = {}, hi: NormLoc = {};
    for (const l of locs) for (const a in l) { lo[a] = Math.min(lo[a] ?? l[a], l[a]); hi[a] = Math.max(hi[a] ?? l[a], l[a]); }
    const regions: Support[] = locs.map((l) => {
      const r: Support = {};
      for (const a of axisOrder) if (a in l) r[a] = l[a] > 0 ? [0, l[a], hi[a]] : [lo[a], l[a], 0];
      return r;
    });
    regions.forEach((region, i) => {
      const axes = Object.keys(region);
      for (const prev of regions.slice(0, i)) {
        // only masters that move the same axes, and that lie inside this region, narrow it
        if (Object.keys(prev).length !== axes.length || !axes.every((a) => a in prev)) continue;
        if (!axes.every((a) => prev[a][1] === region[a][1] || (region[a][0] < prev[a][1] && prev[a][1] < region[a][2]))) continue;
        let best: Support = {}, bestRatio = -1;
        for (const a of axes) {
          const v = prev[a][1], [lower, peak, upper] = region[a];
          if (v === peak) continue;
          const ratio = v < peak ? (v - peak) / (lower - peak) : (v - peak) / (upper - peak);
          if (ratio > bestRatio) { best = {}; bestRatio = ratio; }
          if (ratio === bestRatio) best[a] = v < peak ? [v, peak, upper] : [lower, peak, v];
        }
        Object.assign(region, best);
      }
    });
    this.supports = regions;
    this.weights = locs.map((l, i) => regions.slice(0, i).map((r) => supportScalar(l, r)));
  }

  /** One array of numbers per master (in the order the locations were given) → one array of changes per region. */
  deltas(masters: ArrayLike<number>[]): Float64Array[] {
    const out: Float64Array[] = [];
    this.order.forEach((mi, i) => {
      const d = Float64Array.from(masters[mi]);
      this.weights[i].forEach((w, j) => { if (w) { const o = out[j]; for (let k = 0; k < d.length; k++) d[k] -= w * o[k]; } });
      out.push(d);
    });
    return out;
  }

  /** The values at a location. */
  at(loc: NormLoc, deltas: Float64Array[]): Float64Array {
    const out = new Float64Array(deltas[0]?.length ?? 0);
    this.supports.forEach((s, i) => { const w = supportScalar(loc, s); if (w) { const d = deltas[i]; for (let k = 0; k < out.length; k++) out[k] += w * d[k]; } });
    return out;
  }
}
