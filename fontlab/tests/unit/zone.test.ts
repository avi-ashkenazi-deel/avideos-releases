import { describe, it, expect } from 'vitest';
import { applyStack, advanceAfterStack, newLayer, newStack, stackToDna } from '../../src/fx/stack';
import { FX, FX_ORDER } from '../../src/fx/registry';
import { DEFAULT_ZONE, NO_ZONE, parseZone, zoneWeight } from '../../src/fx/zone';
import { blendStacks, cloneStack, sameLook } from '../../src/fx/blend';
import { waveform } from '../../src/fx/ops/edge';
import { zoneHit } from '../../src/inputs/draw/zone';
import { lookPosition } from '../../src/ui/panels/exportMore';
import { PRESETS } from '../../src/fx/presets';
import { parseProject } from '../../src/project/schema';
import { booleanContours } from '../../src/outline/union';
import { glyphToContours } from '../../src/outline';
import { inkArea } from '../../src/dna/util';
import { bboxContours } from '../../src/core/geometry';
import { DEFAULT_METRICS, newProject } from '../../src/core/glyph';
import type { Contour, Glyph } from '../../src/core/glyph';
import type { FxLayer, FxZone } from '../../src/fx/types';

// a square letter with a counter, and a stem drawn as a stroke
const box = (x0: number, y0: number, x1: number, y1: number, ccw = true): Contour => ({ points: ccw ? [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] : [[x0, y0], [x0, y1], [x1, y1], [x1, y0]] });
const O: Glyph = { char: 'O', unicode: 79, advance: 700, source: 'imported', kind: 'outline', contours: [box(50, 0, 650, 700), box(230, 180, 470, 520, false)] };
const stem: Glyph = { char: 'l', unicode: 108, advance: 300, source: 'drawn', kind: 'stroke', strokes: [{ id: 'a', cap: 'flat', points: [{ x: 150, y: 0, w: 40 }, { x: 150, y: 700, w: 40 }] }] };
const run = (g: Glyph, type: string, params: Record<string, number> = {}, zone?: FxZone) => { const s = newStack(5); s.groups[0].layers = [{ ...newLayer(type, params), id: 'L', ...(zone ? { zone } : {}) }]; return applyStack(g, s, DEFAULT_METRICS); };
const area = (cs: Contour[]) => Math.abs(inkArea(cs));
const changed = (a: Contour[], b: Contour[], where?: Contour) => { const d = booleanContours(a, b, 'xor'); return area(where ? booleanContours(d, [where], 'intersect') : d); };

describe('zones', () => {
  const z: FxZone = { x: 0.9, y: 620, r: 200, soft: 0.5 }; // the top right corner
  const elsewhere = box(-400, -400, 400, 1100);
  const farAway = box(-400, -400, 250, 1100); // a bend may swing ink out of the circle, but not this far

  it('are full in the middle, nothing at the edge, smooth in between', () => {
    const w = zoneWeight({ x: 0.5, y: 300, r: 200, soft: 0.5 }, 600);
    expect([w(300, 300), w(400, 300), w(500, 300), w(300, 900)]).toEqual([1, 1, 0, 0]);
    expect(w(450, 300)).toBeCloseTo(0.5, 5);
    expect(zoneWeight({ x: 0.5, y: 300, r: 200, soft: 0 }, 600)(495, 300)).toBe(1);
  });

  it('every effect leaves the rest of the letter alone', () => {
    const plain = glyphToContours(O);
    for (const t of FX_ORDER) {
      if (NO_ZONE.has(t)) continue;
      expect(changed(run(O, t, {}, z), plain, FX[t].def.category === 'warp' ? farAway : elsewhere), t).toBeLessThan(250); // of 338,400 square units of ink
    }
  }, 30000);

  it('effects do work inside', () => {
    for (const [t, p] of [['edgeWave', { amount: 40 }], ['slice', { strips: 20, shift: 60 }], ['inflate', { amount: 0.8 }], ['rotate', { degrees: 40 }], ['pixel', { size: 20 }], ['stretch', { width: 1.6 }], ['crispWeight', { amount: 0.8 }]] as [string, Record<string, number>][])
      expect(changed(run(O, t, p, { ...z, y: 500, r: 300 }), glyphToContours(O)), t).toBeGreaterThan(1500);
  });

  it('a soft rim has no steps: the edge moves gradually from untouched to full', () => {
    const out = run({ ...O, contours: [box(50, 0, 650, 700)] }, 'crispWeight', { amount: 1 }, { x: 0.5, y: 700, r: 300, soft: 1 }), full = run({ ...O, contours: [box(50, 0, 650, 700)] }, 'crispWeight', { amount: 1 });
    const top = (x: number) => bboxContours(booleanContours(out, [box(x - 4, 0, x + 4, 1200)], 'intersect')).maxY;
    const h = [60, 120, 180, 240, 300, 350].map(top);
    expect(h[0]).toBeCloseTo(700, 0); expect(h[5]).toBeCloseTo(bboxContours(full).maxY, -1);
    for (let i = 1; i < h.length; i++) { expect(h[i]).toBeGreaterThanOrEqual(h[i - 1] - 1); expect(h[i] - h[i - 1]).toBeLessThan(18); }
  });

  it('work on part of a drawn stroke, however few points it has', () => {
    const out = run(stem, 'weight', { amount: 1 }, { x: 0.5, y: 650, r: 250, soft: 0.4 });
    const width = (y: number) => { const b = bboxContours(booleanContours(out, [box(-500, y - 3, 900, y + 3)], 'intersect')); return b.maxX - b.minX; };
    expect(width(100)).toBeCloseTo(80, 0); expect(width(640)).toBeGreaterThan(130);
  });

  it('leave spacing and variable axes alone', () => {
    const s = newStack(1); s.groups[0].layers = [{ ...newLayer('weight', { amount: 1 }), zone: z }];
    expect(advanceAfterStack(O, s)).toBe(700);
    expect(stackToDna(s).weight).toBe(0);
    s.groups[0].layers[0].zone = undefined;
    expect(advanceAfterStack(O, s)).toBe(760);
  });

  it('are saved, cleaned, copied and blended with the looks', () => {
    const p = newProject('z'); p.fx.groups[0].layers = [{ ...newLayer('edgeWave'), zone: { ...z } }, newLayer('wave')];
    const back = parseProject(JSON.parse(JSON.stringify(p)));
    expect(back.fx.groups[0].layers[0].zone).toEqual(z);
    expect('zone' in back.fx.groups[0].layers[1]).toBe(false);
    expect(parseZone({ x: 'no', y: 1e9, r: -4 })).toEqual({ x: DEFAULT_ZONE.x, y: 1400, r: 30, soft: DEFAULT_ZONE.soft });
    const copy = cloneStack(back.fx); copy.groups[0].layers[0].zone!.r = 50;
    expect(back.fx.groups[0].layers[0].zone!.r).toBe(200);
    expect(sameLook(copy, back.fx)).toBe(false);
    const L = (zone?: FxZone): FxLayer => ({ ...newLayer('edgeWave'), id: 'e', ...(zone ? { zone } : {}) }), S = (l: FxLayer) => { const s = newStack(1); s.groups[0].layers = [l]; return s; };
    expect(blendStacks(S(L({ x: 0, y: 0, r: 100, soft: 0 })), S(L({ x: 1, y: 400, r: 300, soft: 1 })), 0.5).groups[0].layers[0].zone).toEqual({ x: 0.5, y: 200, r: 200, soft: 0.5 });
    expect(blendStacks(S(L(z)), S(L()), 0.5).groups[0].layers[0].zone!.r).toBe(800); // grows towards the whole letter
  });

  it('the circle can be moved from inside and resized at its edge', () => {
    const v = { ox: 0, oy: 500, s: 0.5 }, c: FxZone = { x: 0.5, y: 400, r: 200, soft: 0.5 }; // centre at 150, 300 px, radius 100 px
    expect([zoneHit(c, 600, v, [150, 300], 10), zoneHit(c, 600, v, [245, 300], 10), zoneHit(c, 600, v, [256, 300], 10), zoneHit(c, 600, v, [280, 300], 10)]).toEqual(['move', 'size', 'size', null]);
    expect(zoneHit({ ...c, r: 30 }, 600, v, [150, 300], 24)).toBe('move'); // a tiny circle under a finger
  });
});

describe('outline wave', () => {
  it('runs from a sine to a saw that climbs and drops', () => {
    expect(waveform(0.25, 0)).toBeCloseTo(1); expect(waveform(0, 1)).toBe(-1); expect(waveform(0.999, 1)).toBeCloseTo(1, 1); expect(waveform(1.25, 1)).toBeCloseTo(-0.5);
  });
  it('pushes the edge both ways by its height, on the counter too, and keeps the counter open', () => {
    const out = run(O, 'edgeWave', { amount: 30, waves: 20 }), b = bboxContours(out);
    expect(out.length).toBe(2);
    for (const [v, w] of [[b.minX, 20], [b.minY, -30], [b.maxX, 680], [b.maxY, 730]]) expect(Math.abs(v - w)).toBeLessThan(4);
    expect(area(out)).toBeGreaterThan(area(glyphToContours(O)) * 0.9); expect(area(out)).toBeLessThan(area(glyphToContours(O)) * 1.1);
  });
  it('moving it by a whole wave changes nothing, by half a wave it does', () => {
    const at = (phase: number) => run(O, 'edgeWave', { amount: 30, waves: 20, phase });
    expect(changed(at(0), at(1))).toBeLessThan(300); expect(changed(at(0), at(0.5))).toBeGreaterThan(20000);
  });
});

describe('slice and grid snap', () => {
  it('slices keep counters open, at any angle and with many strips', () => {
    for (const p of [{ strips: 6, shift: 0.0001 }, { strips: 40, shift: 0.0001, angle: 45 }, { strips: 120, shift: 0.0001, angle: -30 }] as Record<string, number>[])
      expect(changed(run(O, 'slice', p), glyphToContours(O)), JSON.stringify(p)).toBeLessThan(400);
  });
  it('scatter moves strips by no more than the shift, and the seed decides how', () => {
    const b = bboxContours(run(O, 'slice', { strips: 50, shift: 80, scatter: 1 }));
    expect(b.minX).toBeGreaterThanOrEqual(-31); expect(b.maxX).toBeLessThanOrEqual(731); expect(b.maxX - b.minX).toBeGreaterThan(660);
    expect([b.minY, b.maxY]).toEqual([expect.closeTo(0, 0), expect.closeTo(700, 0)]);
  });
  it('a gap takes ink away between the strips', () => {
    const out = run(O, 'slice', { strips: 10, shift: 0, gap: 10 });
    expect(out.length).toBeGreaterThanOrEqual(10);
    expect(area(out) / area(glyphToContours(O))).toBeCloseTo(1 - 9.5 * 10 / 700, 1);
  });
  it('steps can be wider than tall, and rounding keeps them on the grid', () => {
    const tri: Glyph = { ...O, contours: [{ points: [[0, 0], [600, 0], [300, 700]] }] };
    const steps = run(tri, 'gridSnap', { cell: 60, tall: 100, steps: 1 });
    for (const c of steps) c.points.forEach((p, i) => { const q = c.points[(i + 1) % c.points.length]; expect(p[0] % 60).toBeCloseTo(0, 6); expect(p[1] % 100).toBeCloseTo(0, 6); expect(p[0] === q[0] || p[1] === q[1]).toBe(true); });
    const round = run(tri, 'gridSnap', { cell: 60, tall: 100, steps: 1, round: 60 }), a = bboxContours(steps), b = bboxContours(round);
    expect(b.maxY).toBeCloseTo(a.maxY, 0); expect(round[0].points.length).toBeGreaterThan(steps[0].points.length * 3);
    expect(changed(round, steps)).toBeLessThan(area(steps) * 0.12);
  });
});

describe('clipper', () => {
  it('never throws on nearly touching shapes', () => {
    const a = run(O, 'edgeWave', { amount: 60, waves: 37, teeth: 1 });
    for (let i = 0; i < 25; i++) { const b = a.map((c) => ({ points: c.points.map((p) => [p[0] + i * 1e-7, p[1] - i * 1e-9] as [number, number]) })); expect(() => booleanContours(a, b, 'xor')).not.toThrow(); }
  });
});

describe('animating the looks', () => {
  it('goes through every look and back, and rests on each', () => {
    expect([0, 0.25, 0.5, 0.75].map((t) => lookPosition(t, 3))).toEqual([0, 1, 2, 1]);
    expect(lookPosition(0.02, 3)).toBeLessThan(0.02); // slow to leave
    expect(lookPosition(0.5, 1)).toBeLessThanOrEqual(1);
  });
});

it('the new presets build', () => {
  for (const n of ['Half wild', 'Seasick', 'Brushed', 'Blob stairs']) { const s = PRESETS[n](3); expect(s.groups[0].layers.every((l) => FX[l.type])).toBe(true); expect(changed(applyStack(O, s, DEFAULT_METRICS), glyphToContours(O)), n).toBeGreaterThan(3000); }
});
