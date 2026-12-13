/**
 * Search and filters for the Letters grid. Pure functions: the grid decides
 * which tiles to show from these.
 */
import type { Glyph } from '../core/glyph';

export type LetterFilter = 'all' | 'empty' | 'hand' | 'generated' | 'imported' | 'locked' | 'notes' | 'problems';

export const LETTER_FILTERS: { id: LetterFilter; label: string }[] = [
  { id: 'all', label: 'All letters' },
  { id: 'empty', label: 'Empty' },
  { id: 'hand', label: 'Drawn or traced' },
  { id: 'generated', label: 'Generated' },
  { id: 'imported', label: 'From a font file' },
  { id: 'locked', label: 'Locked' },
  { id: 'notes', label: 'With open notes' },
  { id: 'problems', label: 'With check problems' },
];

export interface LetterFacts { glyph: Glyph | undefined; hasInk: boolean; openNotes: number; problems: number }

export function passesFilter(f: LetterFilter, x: LetterFacts): boolean {
  switch (f) {
    case 'all': return true;
    case 'empty': return !x.hasInk;
    case 'hand': return x.hasInk && (x.glyph?.source === 'drawn' || x.glyph?.source === 'traced');
    case 'generated': return x.hasInk && x.glyph?.source === 'generated';
    case 'imported': return x.hasInk && x.glyph?.source === 'imported';
    case 'locked': return !!x.glyph?.locked;
    case 'notes': return x.openNotes > 0;
    case 'problems': return x.problems > 0;
  }
}

const isLower = (ch: string) => ch.toLowerCase() === ch && ch.toUpperCase() !== ch;
const isUpper = (ch: string) => ch.toUpperCase() === ch && ch.toLowerCase() !== ch;
const KINDS: { words: string[]; test: (ch: string) => boolean }[] = [
  { words: ['lowercase', 'small letters'], test: isLower },
  { words: ['uppercase', 'capitals', 'caps'], test: isUpper },
  { words: ['digits', 'numbers', 'figures'], test: (ch) => /^\p{Nd}$/u.test(ch) },
  { words: ['punctuation'], test: (ch) => /^\p{P}$/u.test(ch) },
  { words: ['symbols'], test: (ch) => /^\p{S}$/u.test(ch) },
  { words: ['accents', 'accented'], test: (ch) => ch.normalize('NFD').length > 1 },
];

/** the letter without its accents, lowercased: é → e, Ç → c */
const base = (ch: string) => ch.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * Does the letter match what was typed? Three ways to search:
 * - a code point: `U+00E9` or `0x00E9` (also a prefix: `U+04` finds the Cyrillic block);
 * - a word of three letters or more that starts a kind (`lowercase`, `caps`,
 *   `digits`, `punctuation`, `symbols`, `accents`) or the name of the letter's script;
 * - otherwise the letters themselves: `aeo` shows a, e and o in both cases,
 *   with their accented forms.
 */
export function matchesSearch(ch: string, query: string, blockName = ''): boolean {
  const q = query.trim();
  if (!q) return true;
  const code = (ch.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0');
  // a code needs its "U+" (or "0x"): bare "cafe" or "1234" are letters and digits to look for
  if (/^(u\+|0x)/i.test(q)) {
    const hex = /^(?:u\+|0x)([0-9a-f]{1,6})$/i.exec(q);
    return !!hex && code.startsWith(hex[1].toUpperCase());
  }
  const word = q.toLowerCase();
  if (word.length >= 3) {
    const kinds = KINDS.filter((k) => k.words.some((w) => w.startsWith(word)));
    const block = blockName.toLowerCase();
    const isBlockWord = block.split(/\s+/).some((w) => w.startsWith(word));
    if (kinds.length || isBlockWord) return kinds.some((k) => k.test(ch)) || isBlockWord;
  }
  const typed = new Set([...q].filter((c) => !/\s/.test(c)).flatMap((c) => [c, base(c)]));
  return typed.has(ch) || typed.has(base(ch));
}
