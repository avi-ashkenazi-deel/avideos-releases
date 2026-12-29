import type { FontProject, Contour, Glyph } from '../core/glyph';
import { NO_KERN_LIMIT } from '../core/glyph';
import { applyStack, isIdentityStack, advanceAfterStack } from '../fx/stack';
import { glyphToContours } from '../outline';
import { buildFont, fontToArrayBuffer, glyphName, defaultLigatures, type OutlineGlyph, type FeatureGlyph, type FontFeatures } from '../export/otf';
import { hashString } from '../core/prng';
import { autoKern, autoWordSpace, mergeKerning, wordSpace } from '../spacing';
import { buildGposKern, kernToGlyphPairs } from '../export/gpos';
import { injectTables } from '../export/sfnt';
import { colorLayers, moveColorGlyph, type ColorGlyph, type ColorLayer } from '../color/layers';
import { planColorGlyphs, colorTables, type ColorBinding } from '../export/colr';

export interface BuiltGlyph {
  char: string; unicode: number; advance: number;
  /** the letter's shape; with colour on, the plain fallback (union of the layers) */
  contours: Contour[];
  /** colour layers, bottom first, when the colour font is on */
  layers?: ColorLayer[];
}
export interface BuildResult {
  /** keyed by char only (consumers iterate this assuming char keys) */
  glyphs: Record<string, BuiltGlyph>;
  /** built stylistic alternates, keyed `${char}#ss01` … `#ss03` (also written into the OTF as GSUB) */
  alternates: Record<string, BuiltGlyph>;
  otf: ArrayBuffer | null;
  /** kerning pairs in the font, keyed by the two characters ('AV': -55): automatic pairs merged with manual ones */
  kerning: Record<string, number>;
  /** width of the space, and what it would be without the user's factor (font units) */
  space: number; autoSpace: number;
  ms: number;
}

const cache = new Map<string, BuiltGlyph>();
const MAX_CACHE = 2000;

function keyFor(g: Glyph, p: FontProject): string {
  return hashString(JSON.stringify(g)) + ':' + hashString(JSON.stringify(p.fx) + JSON.stringify(p.metrics));
}

/** Build one glyph through the fx stack. `variant` (e.g. `a#ss01`) keeps alternates' cache
 *  entries apart from the base glyph's. */
export function buildGlyph(g: Glyph, p: FontProject, variant = ''): BuiltGlyph {
  const k = keyFor(g, p) + (variant ? '|' + variant : '');
  const hit = cache.get(k);
  if (hit) return hit;
  let contours: Contour[];
  let advance = g.advance;
  if (isIdentityStack(p.fx)) contours = glyphToContours(g);
  else { contours = applyStack(g, p.fx, p.metrics); advance = advanceAfterStack(g, p.fx); }
  const built: BuiltGlyph = { char: g.char, unicode: g.unicode, advance, contours };
  if (cache.size > MAX_CACHE) cache.clear();
  cache.set(k, built);
  return built;
}

const nameOf = (b: { char: string; unicode: number }) => glyphName(b.char, b.unicode);

const colorCache = new WeakMap<BuiltGlyph, Map<string, BuiltGlyph>>();
/** With the colour font on, split a built letter into layers; its contours become the fallback shape. */
function colorize(b: BuiltGlyph, src: Glyph | undefined, p: FontProject): BuiltGlyph {
  const c = p.color;
  if (!c?.enabled || (c.palette?.length ?? 0) < 2 || !b.contours.length) return b;
  const key = JSON.stringify(c) + '|' + JSON.stringify(p.metrics);
  let m = colorCache.get(b);
  if (!m) colorCache.set(b, (m = new Map()));
  const hit = m.get(key);
  if (hit) return hit;
  let out = b;
  try {
    const cg = colorLayers(src, b, c, p.metrics, b.unicode);
    if (cg && cg.layers.length) out = { ...b, contours: cg.fallback, advance: cg.advance, layers: cg.layers };
  } catch (e) { console.warn('colour layers failed', b.char, e); }
  if (m.size > 6) m.clear();
  m.set(key, out);
  return out;
}
const asColor = (b: BuiltGlyph): ColorGlyph => ({ layers: b.layers!, fallback: b.contours, advance: b.advance });

/** Collect GSUB features for the built set: ss01–ss03 + salt from project alternates, tnum from
 *  the digits, and the default arrow ligatures. */
function collectFeatures(glyphs: Record<string, BuiltGlyph>, alternates: Record<string, BuiltGlyph>): { features: FontFeatures; colorBindings: ColorBinding[] } {
  const extraGlyphs: FeatureGlyph[] = [];
  const colored: { name: string; advance: number; color: ColorGlyph }[] = [];
  for (const b of Object.values(glyphs)) if (b.layers?.length && b.contours.length) colored.push({ name: nameOf(b), advance: b.advance, color: asColor(b) });
  const singles: Record<string, [string, string][]> = {};
  const alts: Record<string, string[]> = {};
  const addSingle = (tag: string, a: string, b: string) => (singles[tag] ??= []).push([a, b]);

  for (const [key, alt] of Object.entries(alternates)) {
    const [ch, tag] = key.split('#');
    const base = glyphs[ch];
    if (!base || !base.contours.length || !alt.contours.length) continue;
    const baseName = nameOf(base);
    const altName = `${baseName}.${tag}`;
    extraGlyphs.push({ name: altName, advance: alt.advance, contours: alt.contours });
    if (alt.layers?.length) colored.push({ name: altName, advance: alt.advance, color: asColor(alt) });
    addSingle(tag, baseName, altName);
    (alts[baseName] ??= []).push(altName);
  }

  const digits = '0123456789'.split('').map((d) => glyphs[d]).filter((b) => b && b.contours.length);
  if (digits.length) {
    const W = Math.max(...digits.map((b) => b.advance));
    for (const b of digits) {
      const dx = (W - b.advance) / 2;
      const name = nameOf(b);
      extraGlyphs.push({
        name: `${name}.tnum`,
        advance: W,
        contours: dx ? b.contours.map((c) => ({ ...c, points: c.points.map(([x, y]) => [x + dx, y] as [number, number]) })) : b.contours,
      });
      addSingle('tnum', name, `${name}.tnum`);
      if (b.layers?.length) colored.push({ name: `${name}.tnum`, advance: W, color: moveColorGlyph(asColor(b), dx, 0, W) });
    }
  }
  // colour layers ride along as extra unencoded glyphs; COLR/CPAL bind them to their base glyphs
  const plan = colored.length ? planColorGlyphs(colored) : { extraGlyphs: [], bindings: [] };
  extraGlyphs.push(...plan.extraGlyphs);
  return { features: { extraGlyphs, singles, alternates: alts, ligatures: defaultLigatures() }, colorBindings: plan.bindings };
}

export function buildAll(p: FontProject, opts: { otf?: boolean; chars?: string[]; /** automatic word space of the last full build: a build of a few letters cannot judge it */ autoSpace?: number } = {}): BuildResult {
  const t0 = performance.now();
  const chars = opts.chars ?? Object.keys(p.glyphs);
  const glyphs: Record<string, BuiltGlyph> = {};
  for (const ch of chars) {
    const g = p.glyphs[ch];
    if (!g) continue;
    try { glyphs[ch] = colorize(buildGlyph(g, p), g, p); } catch (e) { console.warn('glyph build failed', ch, e); }
  }
  const alternates: Record<string, BuiltGlyph> = {};
  for (const [ch, list] of Object.entries(p.alternates ?? {})) {
    if (!glyphs[ch] || !Array.isArray(list)) continue;
    list.slice(0, 3).forEach((g, i) => {
      if (!g) return;
      const key = `${ch}#ss0${i + 1}`;
      try { alternates[key] = colorize(buildGlyph(g, p, key), g, p); } catch (e) { console.warn('alternate build failed', key, e); }
    });
  }
  const kerning = computeKerning(p, glyphs);
  const autoSpace = opts.autoSpace ?? autoWordSpace(glyphs), space = wordSpace(autoSpace, p.spacing?.word);
  let otf: ArrayBuffer | null = null;
  if (opts.otf !== false) {
    const list: OutlineGlyph[] = Object.values(glyphs).filter((g) => g.contours.length);
    if (list.length) {
      const { features, colorBindings } = collectFeatures(glyphs, alternates);
      const font = buildFont(list, { familyName: p.name || 'FontLab', metrics: p.metrics, features, space });
      otf = fontToArrayBuffer(font);
      // kerning (GPOS) and colour (COLR/CPAL) go in as binary tables: opentype.js cannot write pair positioning
      const tables: Record<string, Uint8Array> = {};
      try {
        const gpos = buildGposKern(kernToGlyphPairs(kerning, (ch) => font.charToGlyphIndex(ch)));
        if (gpos) tables.GPOS = gpos;
      } catch (e) { console.warn('kerning table skipped', e); }
      try {
        const ct = colorBindings.length ? colorTables(font, colorBindings, p.color.palette) : null;
        if (ct) { tables.COLR = ct.COLR; tables.CPAL = ct.CPAL; }
      } catch (e) { console.warn('colour tables skipped', e); }
      if (otf && Object.keys(tables).length) otf = injectTables(otf, tables);
    }
  }
  return { glyphs, alternates, otf, kerning, space, autoSpace, ms: performance.now() - t0 };
}

/** How far a pair may be moved automatically, in font units. */
export const kernLimit = (p: FontProject): number => ((p.kerning?.limit ?? NO_KERN_LIMIT) >= NO_KERN_LIMIT ? Infinity : p.kerning.limit);

/** Automatic pairs (when switched on) measured on the built shapes, with manual pairs on top. Pairs for letters that are not built are dropped. */
export function computeKerning(p: FontProject, glyphs: Record<string, BuiltGlyph>): Record<string, number> {
  const k = p.kerning;
  if (!k) return {};
  let auto: Record<string, number> = {};
  try {
    if (k.auto) auto = autoKern(glyphs, { metrics: p.metrics, tightness: p.spacing?.tightness ?? 0.5, strength: k.strength ?? 1, limit: kernLimit(p) });
  } catch (e) { console.warn('auto kerning failed', e); }
  const merged = mergeKerning(auto, k.pairs ?? {});
  const out: Record<string, number> = {};
  for (const [pair, v] of Object.entries(merged)) {
    const [a, b] = [...pair];
    if (v && glyphs[a]?.contours.length && glyphs[b]?.contours.length) out[pair] = v;
  }
  return out;
}
