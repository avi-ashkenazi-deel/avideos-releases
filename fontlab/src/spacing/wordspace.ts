/**
 * The width of the space between words, taken from the letters themselves:
 * wide letters and loose spacing ask for a wider space, narrow and tight ones
 * for a smaller one. Pure TypeScript, no DOM.
 */
import type { Contour } from '../core/glyph';
import { charCase } from './profile';

export const WORD = {
  /** share of a typical letter's width, and of the white between two letters */
  letter: 0.37, white: 0.65,
  /** the space never leaves this range, whatever the letters or the slider say (font units) */
  min: 80, max: 900,
  /** what a font without letters gets */
  fallback: 280,
  /** range of the slider (× the automatic width) */
  lo: 0.5, hi: 2,
};

const median = (v: number[]): number => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** The automatic width, in font units, from built glyphs. Lowercase decides when there is any, then capitals, then the rest. */
export function autoWordSpace(glyphs: Record<string, { advance: number; contours: Contour[] }>): number {
  const inked = Object.entries(glyphs).filter(([, g]) => g?.contours?.some((c) => c.points.length));
  const of = (kind: string) => inked.filter(([ch]) => charCase(ch) === kind);
  const lower = of('lower'), upper = of('upper');
  const use = lower.length >= 3 ? lower : upper.length >= 3 ? upper : inked;
  if (!use.length) return WORD.fallback;
  const widths: number[] = [], whites: number[] = [];
  for (const [, g] of use) {
    let lo = Infinity, hi = -Infinity;
    for (const c of g.contours) for (const p of c.points) { if (p[0] < lo) lo = p[0]; if (p[0] > hi) hi = p[0]; }
    widths.push(g.advance); whites.push(g.advance - (hi - lo));
  }
  return Math.round(Math.min(WORD.max, Math.max(WORD.min, WORD.letter * median(widths) + WORD.white * Math.max(0, median(whites)))));
}

/** The width that goes into the font: the automatic one times the user's factor. */
export const wordSpace = (auto: number, factor = 1): number =>
  Math.round(Math.min(WORD.max, Math.max(WORD.min, auto * Math.min(WORD.hi, Math.max(WORD.lo, Number.isFinite(factor) ? factor : 1)))));
