import { describe, it, expect } from 'vitest';
import { blendStacks, stackAt, stopAt, alignIds, sameLook, neutralParams, parseStyles, cloneStack, MAX_STOPS, type StyleStop } from '../../src/fx/blend';
import { newStack, newLayer, applyStack } from '../../src/fx/stack';
import { FX } from '../../src/fx/registry';
import { parseProject } from '../../src/project/schema';
import { newProject, DEFAULT_METRICS } from '../../src/core/glyph';
import { signedArea } from '../../src/core/geometry';
import { PRESETS } from '../../src/fx/presets';
import type { FxStack } from '../../src/fx/types';
import type { Glyph, Contour } from '../../src/core/glyph';

const stack = (...layers: [string, Record<string, number>?][]): FxStack => {
  const s = newStack(7);
  s.groups[0].layers = layers.map(([t, p]) => newLayer(t, p ?? {}));
  return s;
};
const types = (s: FxStack) => s.groups[0].layers.map((l) => l.type);
const param = (s: FxStack, type: string, key = 'amount') => s.groups[0].layers.find((l) => l.type === type)?.params[key];

// a square "o": an outline letter every effect can work on
const O: Glyph = { char: 'o', unicode: 111, advance: 600, source: 'imported', kind: 'outline', contours: [
  { points: [[100, 0], [500, 0], [500, 500], [100, 500]] },
  { points: [[200, 100], [200, 400], [400, 400], [400, 100]] },
] };
const area = (cs: Contour[]) => Math.abs(cs.reduce((a, c) => a + signedArea(c.points), 0));
const bbox = (cs: Contour[]) => { const xs = cs.flatMap((c) => c.points.map((p) => p[0])), ys = cs.flatMap((c) => c.points.map((p) => p[1])); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; };

describe('blending two looks', () => {
  it('the ends are the looks themselves', () => {
    const a = stack(['weight', { amount: -0.5 }]), b = stack(['weight', { amount: 0.8 }], ['slant', { amount: 0.3 }]);
    expect(blendStacks(a, b, 0)).toEqual(a);
    expect(blendStacks(a, b, 1)).toEqual(b);
    expect(blendStacks(a, b, 0)).not.toBe(a); // a copy: the stop is not handed out
  });

  it('settings both looks share are mixed', () => {
    const a = stack(['weight', { amount: -0.5 }]), b = stack(['weight', { amount: 0.5 }]);
    expect(param(blendStacks(a, b, 0.25), 'weight')).toBeCloseTo(-0.25, 6);
    expect(param(blendStacks(a, b, 0.5), 'weight')).toBeCloseTo(0, 6);
    // the mixed effect keeps the first look's id, so its random part does not jump
    expect(blendStacks(a, b, 0.5).groups[0].layers[0].id).toBe(a.groups[0].layers[0].id);
  });

  it('whole-number settings stay whole, switches flip halfway', () => {
    const a = stack(['chamfer', { size: 10, convexOnly: 0 }]), b = stack(['chamfer', { size: 21, convexOnly: 1 }]);
    const m = blendStacks(a, b, 0.4);
    expect(param(m, 'chamfer', 'size')).toBe(14);
    expect(param(m, 'chamfer', 'convexOnly')).toBe(0);
    expect(param(blendStacks(a, b, 0.6), 'chamfer', 'convexOnly')).toBe(1);
  });

  it('an effect only one look has fades in and out', () => {
    const a = stack(['weight', { amount: 0.4 }]), b = stack(['weight', { amount: 0.4 }], ['slant', { amount: 0.6 }]);
    expect(param(blendStacks(a, b, 0.25), 'slant')).toBeCloseTo(0.15, 6);
    expect(param(blendStacks(a, b, 0.75), 'slant')).toBeCloseTo(0.45, 6);
    expect(param(blendStacks(b, a, 0.75), 'slant')).toBeCloseTo(0.15, 6);
    // stretch fades towards 1, not 0
    const s = blendStacks(stack(), stack(['stretch', { width: 2, height: 0.6 }]), 0.5);
    expect(param(s, 'stretch', 'width')).toBeCloseTo(1.5, 6);
    expect(param(s, 'stretch', 'height')).toBeCloseTo(0.8, 6);
  });

  it('what cannot fade switches halfway', () => {
    const a = stack(), b = stack(['pixel', { size: 20 }]);
    expect(neutralParams('pixel')).toBeNull();
    expect(types(blendStacks(a, b, 0.49))).toEqual([]);
    expect(types(blendStacks(a, b, 0.5))).toEqual(['pixel']);
    expect(param(blendStacks(a, b, 0.5), 'pixel', 'size')).toBe(20);
  });

  it('keeps the order of both looks', () => {
    const a = stack(['weight'], ['wave'], ['slant']), b = stack(['inflate'], ['weight'], ['slant'], ['bulge']);
    expect(types(blendStacks(a, b, 0.5))).toEqual(['inflate', 'weight', 'wave', 'slant', 'bulge']);
  });

  it('two of the same effect pair up in order', () => {
    const a = stack(['wave', { amount: 10 }], ['wave', { amount: 100 }]), b = stack(['wave', { amount: 30 }], ['wave', { amount: 20 }]);
    expect(blendStacks(a, b, 0.5).groups[0].layers.map((l) => l.params.amount)).toEqual([20, 60]);
  });

  it('effects that are switched off count as absent', () => {
    const a = stack(['weight', { amount: 0.8 }]), b = stack(['weight', { amount: 0.8 }]);
    b.groups[0].layers[0].enabled = false;
    expect(param(blendStacks(a, b, 0.5), 'weight')).toBeCloseTo(0.4, 6);
  });

  it('fading an effect out really leaves the letter alone at the end', () => {
    // for every effect that fades: at its neutral settings the letter is (nearly) what it was
    const plain = applyStack(O, newStack(3), DEFAULT_METRICS);
    const a0 = area(plain), b0 = bbox(plain);
    const fading = Object.keys(FX).filter((t) => neutralParams(t));
    expect(fading.length).toBeGreaterThan(20);
    for (const t of fading) {
      const s = newStack(3);
      s.groups[0].layers.push(newLayer(t, neutralParams(t)!));
      const out = applyStack(O, s, DEFAULT_METRICS);
      const bb = bbox(out);
      expect(Math.abs(area(out) - a0) / a0, `${t}: area`).toBeLessThan(0.03);
      for (let i = 0; i < 4; i++) expect(Math.abs(bb[i] - b0[i]), `${t}: bounds`).toBeLessThan(12);
    }
  });
});

describe('stops and the slider position', () => {
  const stops: StyleStop[] = [
    { id: 'a', name: 'Thin', fx: stack(['weight', { amount: -0.6 }]) },
    { id: 'b', name: 'Fat', fx: stack(['weight', { amount: 0.6 }]) },
    { id: 'c', name: 'Wavy', fx: stack(['weight', { amount: 0.6 }], ['wave', { amount: 40 }]) },
  ];
  it('whole positions are the stops, the rest is between two neighbours', () => {
    expect(stackAt([], 0)).toBeNull();
    expect(stackAt(stops, 1)).toEqual(stops[1].fx);
    expect(param(stackAt(stops, 0.5)!, 'weight')).toBeCloseTo(0, 6);
    expect(param(stackAt(stops, 1.5)!, 'wave')).toBe(20);
    expect(stackAt(stops, 99)).toEqual(stops[2].fx);
    expect(stackAt(stops, -3)).toEqual(stops[0].fx);
    expect(stopAt(stops, 1.002)).toBe(1);
    expect(stopAt(stops, 1.3)).toBe(-1);
  });

  it('a new stop takes over the ids of the same effects', () => {
    const preset = Object.values(PRESETS).map((make) => make(5)).find((s) => s.groups[0].layers.length >= 2)!;
    const mine = stack(...preset.groups[0].layers.map((l) => [l.type, l.params] as [string, Record<string, number>]));
    const aligned = alignIds(mine, preset);
    expect(aligned.groups[0].layers.map((l) => l.id)).toEqual(preset.groups[0].layers.map((l) => l.id));
    expect(mine.groups[0].layers[0].id).not.toBe(preset.groups[0].layers[0].id); // the input is left alone
    expect(sameLook(aligned, mine)).toBe(true);
  });

  it('sameLook ignores ids and time, not settings', () => {
    const a = stack(['weight', { amount: 0.3 }]), b = stack(['weight', { amount: 0.3 }]);
    b.time = 4;
    expect(sameLook(a, b)).toBe(true);
    b.groups[0].layers[0].params.amount = 0.31;
    expect(sameLook(a, b)).toBe(false);
  });

  it('survives a save and reload, and bad data is dropped', () => {
    const p = newProject('x');
    p.styles = { stops: stops.map((s) => ({ ...s, fx: cloneStack(s.fx) })), pos: 1.25 };
    const back = parseProject(JSON.parse(JSON.stringify(p)));
    expect(back.styles.pos).toBe(1.25);
    expect(back.styles.stops.map((s) => s.name)).toEqual(['Thin', 'Fat', 'Wavy']);
    expect(param(back.styles.stops[2].fx, 'wave')).toBe(40);
    expect(parseProject({ version: 1 }).styles).toEqual({ stops: [], pos: 0 });
    const junk = parseStyles({ stops: [null, 5, { name: 'ok', fx: stops[0].fx }, { name: '', fx: 'nope' }, ...Array.from({ length: 20 }, () => ({ fx: stops[0].fx }))], pos: 1e9 }, (v) => (v && typeof v === 'object' ? (v as FxStack) : null));
    expect(junk.stops.length).toBe(MAX_STOPS);
    expect(junk.stops[0].name).toBe('ok');
    expect(new Set(junk.stops.map((s) => s.id)).size).toBe(MAX_STOPS);
    expect(junk.pos).toBe(MAX_STOPS - 1);
  });
});
