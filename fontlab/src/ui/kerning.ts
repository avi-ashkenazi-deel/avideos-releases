/** Changing spacing from the interface: one place for the Spacing dialog, the preview bar and the gap marks. */
import { store } from './state';
import { history } from './history';
import { scheduleBuild } from './buildClient';
import { kernLimit } from '../pipeline/build';
import { SpacingAudit, WORD, wordSpace, type PairIssue } from '../spacing';

const clamp = (v: number) => Math.max(-1000, Math.min(1000, Math.round(v)));

/** What a pair is kerned by: set by hand, else automatic. The last build may still hold a value that was just taken back. */
export const pairValue = (pair: string): number => store.project.kerning.pairs[pair] ?? (store.project.kerning.auto ? store.kerning[pair] : 0) ?? 0;

// every action is one undo step; only quick repeats of the same one (key held down, slider dragged) share a step
let lastKey = '';
const begin = (key: string) => { if (!key || key !== lastKey) history.step(); lastKey = key; };

/** Set pairs by hand (null = back to automatic). One undo step; false when nothing changes. */
export function setPairs(values: Record<string, number | null>, repeat = ''): boolean {
  const cur = store.project.kerning.pairs;
  const todo = Object.entries(values).filter(([p, v]) => (v === null ? p in cur : cur[p] !== clamp(v)));
  if (!todo.length) return false;
  begin(repeat);
  store.update((p) => { for (const [pair, v] of todo) if (v === null) delete p.kerning.pairs[pair]; else p.kerning.pairs[pair] = clamp(v); }, 'glyph');
  scheduleBuild(60);
  return true;
}

/** Word space as a factor of the automatic width. */
export function setWordFactor(f: number): boolean {
  const v = Math.round(Math.max(WORD.lo, Math.min(WORD.hi, f)) * 100) / 100;
  if (v === store.project.spacing.word) return false;
  begin('word');
  store.update((p) => { p.spacing.word = v; }, 'project');
  scheduleBuild(60);
  return true;
}
/** Width of the space with the current setting, in font units. */
export const spaceNow = (): number => wordSpace(store.autoSpace, store.project.spacing.word);

export function stepHistory(redo: boolean): boolean {
  if (!(redo ? history.redo(store.project) : history.undo(store.project))) return false;
  store.emit('glyph'); scheduleBuild(0);
  return true;
}

let audit: SpacingAudit | null = null, auditFor: unknown = null, auditMetrics = '';
/** Uneven pairs of letters in a text, for the font as it was last built. */
export function unevenPairs(text: string): PairIssue[] {
  const m = JSON.stringify(store.project.metrics);
  if (!audit || auditFor !== store.built || auditMetrics !== m) { audit = new SpacingAudit(store.built, store.project.metrics); auditFor = store.built; auditMetrics = m; }
  return audit.check(text, { kerning: store.kerning, manual: store.project.kerning.pairs, limit: kernLimit(store.project) });
}
