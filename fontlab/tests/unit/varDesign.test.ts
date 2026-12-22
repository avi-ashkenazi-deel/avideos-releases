import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { VariationModel, type NormLoc } from '../../src/export/variable/model';
import { VarDesign, visibleGap, auditLetters, SHAPE_TOLERANCE } from '../../src/export/variable/design';
import { edgePoints, evaluate, structureOf, pin, type VarAxisTag } from '../../src/export/variable/masters';
import { computeTracks } from '../../src/ui/tracks';
import { axisIssue } from '../../src/check/axes';
import { generateGlyphs } from '../../src/generate/compose';
import { projectCharset } from '../../src/core/charsets';
import { DEFAULT_DNA, DEFAULT_STATS, newProject } from '../../src/core/glyph';
import type { Glyph } from '../../src/core/glyph';
import { signedArea } from '../../src/core/geometry';

const LETTERS = generateGlyphs({ seeds: [], stats: { ...DEFAULT_STATS }, mutation: 0.3, glyphs: {} }, 1, projectCharset(newProject('t')));
const some = [...'AEMnaowg'].map((c) => LETTERS[c]);
const design = (tags: VarAxisTag[], dna = {}) => new VarDesign({ ...DEFAULT_DNA, ...dna }, tags);

describe('variation model', () => {
  // values computed by fontTools, the library that builds the exported font
  const cases = JSON.parse(readFileSync('tests/fixtures/variation-model.json', 'utf8')) as { name: string; locations: NormLoc[]; values: number[][]; probes: { at: NormLoc; is: number[] }[] }[];
  for (const c of cases) it(`gives the same values as fontTools: ${c.name}`, () => {
    const m = new VariationModel(c.locations, ['a', 'b', 'c']), d = m.deltas(c.values);
    for (const p of c.probes) m.at(p.at, d).forEach((v, k) => expect(v).toBeCloseTo(p.is[k], 4));
    c.locations.forEach((l, i) => m.at(l, d).forEach((v, k) => expect(v).toBeCloseTo(c.values[i][k], 6))); // stored shapes come back exactly
  });
});

describe('where a letter gets stored shapes', () => {
  it('the default is what FontLab draws now, and axis values survive the round trip', () => {
    const d = design(['wght', 'slnt', 'WOBL'], { weight: 0.3, slant: 0.2 });
    for (const u of [{ wght: 100, slnt: -30, WOBL: 0 }, { wght: 620, slnt: -6, WOBL: 0 }, { wght: 777, slnt: 12.5, WOBL: 40 }]) {
      const back = d.toUser(d.toNorm(u));
      for (const t in u) expect(back[t]).toBeCloseTo(u[t as keyof typeof u], 6);
    }
    expect(d.toNorm(d.toUser({}))).toEqual({});
  });

  it('weight + wobble together land where FontLab draws them', () => {
    const d = design(['wght', 'WOBL']);
    let before = 0, after = 0;
    for (const g of some) {
      const p = d.plan(g), bare = d.plan(g, { extra: false }), sz = d.sizes(p.st);
      for (const loc of [{ wght: 1, WOBL: 1 }, { wght: -1, WOBL: 1 }]) {
        const want = d.drawn(p.st, loc);
        before = Math.max(before, visibleGap(want, d.shown(bare, loc), sz));
        after = Math.max(after, visibleGap(want, d.shown(p, loc), sz));
      }
    }
    expect(before).toBeGreaterThan(15); // the ends of the axes alone are visibly wrong
    expect(after).toBeLessThanOrEqual(SHAPE_TOLERANCE + 0.01);
  });

  it('axes that already add up get no extra shapes', () => {
    for (const tags of [['wght'], ['slnt'], ['MELT'], ['wght', 'MELT']] as VarAxisTag[][]) {
      const d = design(tags);
      for (const g of some) expect(d.plan(g).locs.length, `${tags} ${g.char}`).toBe(1 + d.sides.length);
    }
  });

  it('slant leans evenly: halfway along the axis values the angle is right', () => {
    const d = design(['slnt']), p = d.plan(LETTERS.l), n = d.toNorm({ slnt: -15 });
    expect(n.slnt).toBeCloseTo(-Math.tan(Math.PI / 12) / Math.tan(Math.PI / 6), 3);
    expect(visibleGap(d.drawn(p.st, n), d.shown(p, n), d.sizes(p.st))).toBeLessThan(0.5);
  });

  it('drips stay on the same points while the weight changes', () => {
    const d = design(['wght', 'MELT']), st = d.structure(LETTERS.o);
    const at = (wght: number, MELT: number) => d.drawn(st, { ...(wght ? { wght } : {}), ...(MELT ? { MELT } : {}) });
    const thin = at(-1, 1).map((v, i) => v - at(-1, 0)[i]), fat = at(1, 1).map((v, i) => v - at(1, 0)[i]);
    thin.forEach((v, i) => expect(v).toBeCloseTo(fat[i], 6));
  });
});

describe('strokes drawn on top of an imported outline', () => {
  const box = (ccw: boolean): Glyph => {
    const pts: [number, number][] = [[100, 0], [400, 0], [400, 500], [100, 500]];
    return { char: 'x', unicode: 120, advance: 500, source: 'imported', kind: 'outline', contours: [{ points: ccw ? pts : [...pts].reverse() }], strokes: [{ id: 's', cap: 'round', points: [{ x: 50, y: 250, w: 30 }, { x: 600, y: 250, w: 30 }] }] };
  };
  it('are part of the variable font, wound like the outline so that they do not cut into it', () => {
    for (const ccw of [true, false]) {
      const rings = evaluate(pin(structureOf(box(ccw)), DEFAULT_DNA), DEFAULT_DNA).rings;
      expect(rings.length).toBe(2);
      expect(Math.sign(signedArea(rings[0]))).toBe(ccw ? 1 : -1);
      expect(Math.sign(signedArea(rings[1]))).toBe(Math.sign(signedArea(rings[0])));
      expect(Math.max(...rings[1].map((p) => p[0]))).toBeGreaterThan(620);
    }
  });
});

describe('tracks', () => {
  const l: Glyph = { char: 'l', unicode: 108, advance: 300, source: 'drawn', kind: 'stroke', strokes: [{ id: 'a', cap: 'round', points: [{ x: 150, y: 0, w: 40 }, { x: 150, y: 350, w: 40 }, { x: 150, y: 700, w: 40 }] }] };
  it('edge points sit left and right of the stroke, level with the point', () => {
    const st = structureOf(l), ring = evaluate(st, DEFAULT_DNA).rings[0], n = st.strokes[0].pts.length;
    for (const flip of [false, true]) for (const i of [0, n >> 1, n - 1]) {
      const r = flip ? [...ring].reverse() : ring;
      const [a, b] = edgePoints(n, i, flip).map((k) => r[k]);
      expect([a[0], b[0]].sort((x, y) => x - y)).toEqual([expect.closeTo(110, 3), expect.closeTo(190, 3)]);
      expect(a[1]).toBeCloseTo(st.strokes[0].pts[i].y, 3); expect(b[1]).toBeCloseTo(a[1], 3);
    }
  });
  it('a point on a stem moves outwards with weight, and sideways with slant', () => {
    const t = computeTracks(l, { kind: 'stroke', nodes: [{ stroke: 0, point: 1 }] }, design(['wght', 'slnt']));
    expect(t.map((x) => x.axis)).toEqual(['wght', 'wght', 'slnt', 'slnt']); // both edges, per axis
    const [w] = t, first = w.font[0], last = w.font[w.font.length - 1];
    expect(Math.abs(last[0] - 150)).toBeGreaterThan(Math.abs(first[0] - 150)); // 100 → 900
    expect(last[1]).toBeCloseTo(first[1], 3);
    expect(w.drawn).toBeNull(); // the font follows it exactly
    expect(w.stored.length).toBe(3);
    expect(t[2].font[0][0]).toBeGreaterThan(t[2].font[24][0]); // -30° leans right, +30° left
  });
  it('nothing selected, no tracks', () => expect(computeTracks(l, { kind: 'stroke', nodes: [] }, design(['wght']))).toEqual([]));
});

describe('variable font check', () => {
  it('reports only letters that stay off, worst first, in words', async () => {
    expect(await auditLetters(design(['wght', 'MELT']), some)).toEqual([]);
    expect(axisIssue([], ['wght'])).toBeNull();
    const i = axisIssue([{ ch: 'w', gap: 20.4, user: { wght: 100, WOBL: 45 } }, { ch: 'M', gap: 12, user: { wght: 900, WOBL: 50 } }], ['wght', 'WOBL'])!;
    expect(i.severity).toBe('info'); // a note: it does not raise the count on the Check button
    expect(i.chars).toEqual(['w', 'M']);
    expect(i.detail).toContain('20 units (1000 = font size), in “w” at Weight 100, Wobble 45');
  });
  it('stops when told to', async () => { expect(await auditLetters(design(['wght']), some, { stop: () => true })).toBeNull(); });
});
