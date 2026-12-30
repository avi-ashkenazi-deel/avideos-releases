import { beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import { parse } from 'opentype.js';
import { importFontFile } from '../../src/inputs/fontimport';
import { SpacingAudit, autoKern, autoWordSpace, wordSpace, autoSpaceProject, WORD } from '../../src/spacing';
import { buildAll, type BuiltGlyph } from '../../src/pipeline/build';
import { ufoFiles, ufoInputFromBuild } from '../../src/export/ufo';
import { parseProject } from '../../src/project/schema';
import { validateOp } from '../../src/collab/protocol';
import { layoutText } from '../../src/export/specimen/svg';
import { History } from '../../src/ui/history';
import { newProject, NO_KERN_LIMIT, type FontProject } from '../../src/core/glyph';

const TEXT = 'A good typeface disappears while you read. The letters keep an even beat, and nothing asks for attention. The quick brown fox jumps over the lazy dog.';
let p: FontProject, glyphs: Record<string, BuiltGlyph>, own: number;
beforeAll(async () => {
  // a professionally spaced font is the yardstick
  const b = fs.readFileSync('node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2');
  const imp = await importFontFile(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
  p = newProject('Yardstick'); p.fx.groups = [];
  p.metrics = { ...p.metrics, ...imp.metrics, upm: 1000 };
  for (const g of imp.glyphs) p.glyphs[g.char] = g;
  own = imp.space!;
  glyphs = buildAll(p, { otf: false }).glyphs;
});
const pairs = (g: Record<string, BuiltGlyph>, text: string, kerning: Record<string, number> = {}, o = {}) => new SpacingAudit(g, p.metrics).check(text, { kerning, ...o });
const shifted = (ch: string, d: number) => ({ ...glyphs, [ch]: { ...glyphs[ch], advance: glyphs[ch].advance + d } });

describe('uneven gaps', () => {
  it('stays silent on a well-spaced font, and on one from the auto spacer', () => {
    expect(pairs(glyphs, TEXT)).toEqual([]);
    const s = autoSpaceProject(p);
    // letters alone cannot fix every pair (f + a): one is fine
    expect(pairs(buildAll({ ...p, glyphs: { ...p.glyphs, ...s.glyphs } }, { otf: false }).glyphs, TEXT).length).toBeLessThanOrEqual(1);
  });
  it('finds the classic holes, and is happy once auto kerning has filled them', () => {
    const found = pairs(glyphs, 'AV To LT nn HH oo no');
    expect(found.map((i) => i.pair)).toEqual(['AV', 'To', 'LT']);
    expect(found.every((i) => i.kind === 'loose' && i.want < 0)).toBe(true);
    const kern = autoKern(glyphs, { metrics: p.metrics, tightness: 0.5 });
    expect(pairs(glyphs, 'AV To LT nn HH oo no', kern)).toEqual([]);
  });
  it('finds a letter pushed too far or too close, and its fix undoes about that much', () => {
    for (const d of [110, -90]) {
      const el = pairs(shifted('e', d), 'hello').find((i) => i.pair === 'el')!;
      expect(el.kind).toBe(d > 0 ? 'loose' : 'tight');
      expect(Math.abs(el.want + d)).toBeLessThanOrEqual(35);
      expect(pairs(shifted('e', d), 'hello', { el: el.want })).toEqual([]);
    }
  });
  it('leaves pairs set by hand alone, keeps to the limit, and lists a pair once', () => {
    expect(pairs(glyphs, 'AV AV', {}, { manual: { AV: 0 } })).toEqual([]);
    for (const limit of [70, 20]) {
      const lim = pairs(glyphs, 'AV AV', {}, { limit });
      expect(lim).toHaveLength(1);
      expect(lim[0].want).toBe(-limit);
      expect(pairs(glyphs, 'AV', { AV: -limit }, { limit })).toEqual([]); // moved as far as allowed
    }
  });
  it('says nothing without a rhythm, about missing letters or right-to-left text', () => {
    expect(pairs({ A: glyphs.A }, 'AV')).toEqual([]);
    expect(pairs(glyphs, 'שלום ✓✗ A V')).toEqual([]);
  });
});

describe('uneven gaps in Hebrew', () => {
  // square letters: a roof and a right stem (open to the left), a bare stem, and a closed box
  const letter = (parts: [number, number, number, number][], w: number): BuiltGlyph => ({ advance: w, contours: parts.map(([a, b, c, d]) => ({ points: [[a, b], [c, b], [c, d], [a, d]] })) }) as unknown as BuiltGlyph;
  const box = [[60, 0, 440, 560]] as [number, number, number, number][], stem = [[60, 0, 150, 560]] as typeof box;
  const he = () => ({ ס: letter(box, 500), ם: letter(box, 500), ה: letter(box, 500), ח: letter(box, 500), ו: letter(stem, 210), ן: letter(stem, 210), ת: letter(box, 500) } as Record<string, BuiltGlyph>);
  const check = (g: Record<string, BuiltGlyph>, text: string, kerning: Record<string, number> = {}) => new SpacingAudit(g, newProject('x').metrics).check(text, { kerning });
  it('is quiet when even, and names the pair whose gap is off, not its mirror', () => {
    expect(check(he(), 'סוםהן חת')).toEqual([]);
    // room added on the right of ה: the gap towards the letter read before it
    const g = he(); g['ה'] = { ...g['ה'], advance: 620 };
    const found = check(g, 'סהם');
    expect(found.map((i) => [i.pair, i.kind])).toEqual([['סה', 'loose']]);
    expect(Math.abs(found[0].want + 120)).toBeLessThanOrEqual(30);
    expect(check(g, 'סהם', { 'סה': found[0].want })).toEqual([]);
  });
  it('judges Hebrew by its own rhythm in a font that also has Latin letters', () => {
    expect(check({ ...glyphs, ...he() }, 'סוםהן חת')).toEqual([]);
    expect(pairs({ ...glyphs, ...he() }, TEXT)).toEqual([]);
  });
});

describe('kerning limit', () => {
  it('caps automatic pairs only', () => {
    const q = { ...p, kerning: { auto: true, strength: 1, limit: 50, pairs: { To: -140 } } };
    const k = buildAll(q, { otf: false }).kerning;
    expect(k.AV).toBe(-50); expect(k.To).toBe(-140);
    expect(Math.max(...Object.entries(k).filter(([x]) => x !== 'To').map(([, v]) => Math.abs(v)))).toBeLessThanOrEqual(50);
    expect(buildAll({ ...q, kerning: { ...q.kerning, limit: NO_KERN_LIMIT } }, { otf: false }).kerning.AV).toBeLessThan(-50);
  });
  it('older files keep the kerning they had', () => {
    expect(parseProject({ version: 1, kerning: { auto: true, strength: 1 } }).kerning.limit).toBe(NO_KERN_LIMIT);
    expect(parseProject({ version: 1, spacing: { tightness: 0.3 } }).spacing).toEqual({ tightness: 0.3, word: 1 });
    expect(parseProject({ version: 1, spacing: { word: 99 } }).spacing.word).toBe(2);
  });
});

describe('word space', () => {
  const box = (w: number, side: number): { advance: number; contours: { points: [number, number][] }[] } => ({ advance: w + 2 * side, contours: [{ points: [[side, 0], [side + w, 0], [side + w, 500], [side, 500]] }] });
  const font = (w: number, side: number) => Object.fromEntries([...'abcde'].map((c) => [c, box(w, side)]));
  it('is close to what a professional font uses', () => { expect(Math.abs(autoWordSpace(glyphs) / own - 1)).toBeLessThan(0.15); });
  it('follows the letters: narrower and tighter ones get a smaller space', () => {
    const normal = autoWordSpace(font(400, 60));
    expect(autoWordSpace(font(250, 60))).toBeLessThan(normal);
    expect(autoWordSpace(font(400, 25))).toBeLessThan(normal);
    expect(autoWordSpace(font(600, 60))).toBeGreaterThan(normal);
    expect(autoWordSpace({})).toBe(WORD.fallback);
    expect(wordSpace(200, 1.5)).toBe(300); expect(wordSpace(200, 99)).toBe(400); expect(wordSpace(200, NaN)).toBe(200);
  });
  it('reaches the OTF, the UFO, the variable font and drawn text', async () => {
    const q = { ...p, spacing: { ...p.spacing, word: 1.5 } };
    const r = buildAll(q);
    expect(r.space).toBe(Math.round(r.autoSpace * 1.5));
    expect(parse(r.otf!).charToGlyph(' ').advanceWidth).toBe(r.space);
    const files = ufoFiles(ufoInputFromBuild({ familyName: 'x', metrics: p.metrics, glyphs: r.glyphs, space: r.space }));
    expect(JSON.stringify(files instanceof Map ? [...files] : files)).toContain(`<advance width=\\"${r.space}\\"/>`);
    const w = (space: number) => layoutText('a a', (ch) => (ch === ' ' ? { advance: space, contours: [] } : glyphs[ch]), p.metrics).width;
    expect(w(300) - w(200)).toBe(100);
    expect(fs.readFileSync('src/export/variable/build_var.py', 'utf8')).toContain('spec.get("space")');
  });
  it('a build of a few letters keeps the space of the whole font', () => {
    const full = buildAll(p, { otf: false });
    expect(buildAll(p, { otf: false, chars: ['i', 'l'], autoSpace: full.autoSpace }).space).toBe(full.space);
  });
  it('is undone with everything else and survives a live session', () => {
    const q = newProject('u'), h = new History();
    h.record(q); q.spacing.word = 1.4;
    h.record(q); q.spacing.word = 1.6; h.step(); h.record(q); q.spacing.word = 2; h.undo(q); // a burst is one step, an action of its own is not
    expect(q.spacing.word).toBe(1.6); h.undo(q);
    expect(q.spacing.word).toBe(1); h.redo(q); expect(q.spacing.word).toBe(1.6);
    expect(validateOp({ k: 'set', key: 'spacing', v: { tightness: 0.5, word: 1.2 } })).toMatchObject({ v: { word: 1.2 } });
    expect(validateOp({ k: 'set', key: 'spacing', v: { tightness: 0.5, word: 'x' } })).toBeNull();
  });
});
