import { describe, it, expect } from 'vitest';
import { scoreCommand } from '../../src/ui/palette';

const wave = { group: 'Add an effect', label: 'Outline wave', words: 'ripple saw teeth' };
describe('command menu search', () => {
  it('finds a command by its name, its group or related words, and needs every word', () => {
    for (const q of ['', 'outline', 'WAVE', 'wave outline', 'effect wave', 'teeth']) expect(scoreCommand(wave, q), q).toBeGreaterThan(0);
    for (const q of ['kerning', 'wave kerning']) expect(scoreCommand(wave, q), q).toBe(0);
  });
  it('ranks the start of the name first, then a word, the middle of a word, and related words last', () => {
    const s = ['out', 'wav', 'line', 'teeth'].map((q) => scoreCommand(wave, q));
    expect(s).toEqual([...s].sort((a, b) => b - a)); expect(new Set(s).size).toBe(4);
  });
  it('takes typed characters literally', () => { expect(scoreCommand({ group: 'Export', label: 'Font file (.otf)' }, '(.otf)')).toBeGreaterThan(0); expect(scoreCommand(wave, '.*')).toBe(0); });
});
