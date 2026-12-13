import { describe, it, expect } from 'vitest';
import { matchesSearch, passesFilter, LETTER_FILTERS, type LetterFacts } from '../../src/ui/letterFilter';
import type { Glyph } from '../../src/core/glyph';

const found = (q: string, chars: string, block = 'Latin') => [...chars].filter((c) => matchesSearch(c, q, block)).join('');
const ALL = 'aAbBeEéÉçÇ019.,!+€';

describe('searching the letters grid', () => {
  it('nothing typed shows everything', () => {
    expect(found('', ALL)).toBe(ALL);
    expect(found('   ', ALL)).toBe(ALL);
  });
  it('typed letters show those letters, both cases, with their accents', () => {
    expect(found('e', ALL)).toBe('eEéÉ');
    expect(found('ab', ALL)).toBe('aAbB');
    expect(found('É', ALL)).toBe('eEéÉ');
    expect(found('c', ALL)).toBe('çÇ');
    expect(found('1!', ALL)).toBe('1!');
  });
  it('a code point finds its letter, and a prefix finds a range', () => {
    expect(found('U+00E9', ALL)).toBe('é');
    expect(found('u+0041', ALL)).toBe('A');
    expect(found('0x00C7', ALL)).toBe('Ç');
    expect(found('cafe', 'acefAz')).toBe('acefA'); // four hex digits, but meant as letters
    expect(found('U+04', 'aжЖ')).toBe('жЖ');
    expect(found('U+ZZ', ALL)).toBe(''); // not a code: nothing
  });
  it('words pick a kind of letter', () => {
    expect(found('lowercase', ALL)).toBe('abeéç');
    expect(found('low', ALL)).toBe('abeéç');
    expect(found('caps', ALL)).toBe('ABEÉÇ');
    expect(found('upper', ALL)).toBe('ABEÉÇ');
    expect(found('digits', ALL)).toBe('019');
    expect(found('num', ALL)).toBe('019');
    expect(found('punct', ALL)).toBe('.,!');
    expect(found('symbols', ALL)).toBe('+€');
    expect(found('accents', ALL)).toBe('éÉçÇ');
  });
  it('the name of a script shows its letters', () => {
    expect(matchesSearch('ж', 'cyr', 'Cyrillic')).toBe(true);
    expect(matchesSearch('a', 'cyr', 'Latin')).toBe(false);
    expect(matchesSearch('é', 'accents', 'Latin accents')).toBe(true);
  });
  it('short words are letters, not kinds', () => {
    expect(found('lo', 'lLoOwxyz')).toBe('lLoO');
    // "cab" starts no kind and no script: it is the letters c, a, b
    expect(found('cab', 'abcdABC')).toBe('abcABC');
  });
});

describe('filtering the letters grid', () => {
  const g = (source: Glyph['source'], locked = false): Glyph => ({ char: 'a', unicode: 97, advance: 500, source, kind: 'stroke', strokes: [], locked });
  const facts = (over: Partial<LetterFacts>): LetterFacts => ({ glyph: undefined, hasInk: false, openNotes: 0, problems: 0, ...over });
  it('each filter picks its letters', () => {
    const drawn = facts({ glyph: g('drawn'), hasInk: true }), traced = facts({ glyph: g('traced'), hasInk: true });
    const gen = facts({ glyph: g('generated', true), hasInk: true }), imp = facts({ glyph: g('imported'), hasInk: true, openNotes: 2, problems: 1 });
    const empty = facts({}), blank = facts({ glyph: g('drawn'), hasInk: false });
    const pick = (f: Parameters<typeof passesFilter>[0]) => [drawn, traced, gen, imp, empty, blank].map((x) => passesFilter(f, x));
    expect(pick('all')).toEqual([true, true, true, true, true, true]);
    expect(pick('empty')).toEqual([false, false, false, false, true, true]);
    expect(pick('hand')).toEqual([true, true, false, false, false, false]);
    expect(pick('generated')).toEqual([false, false, true, false, false, false]);
    expect(pick('imported')).toEqual([false, false, false, true, false, false]);
    expect(pick('locked')).toEqual([false, false, true, false, false, false]);
    expect(pick('notes')).toEqual([false, false, false, true, false, false]);
    expect(pick('problems')).toEqual([false, false, false, true, false, false]);
    expect(LETTER_FILTERS.map((f) => f.id)).toContain('problems');
  });
});
