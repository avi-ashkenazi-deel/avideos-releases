import type { Issue } from './checks';
import { AXIS_DEFS, type VarAxisTag } from '../export/variable/masters';
import type { AxisIssue } from '../export/variable/design';

/** "Weight 100, Wobble 45": axis values in words. */
export const axisValues = (user: Record<string, number>): string => Object.entries(user).map(([t, v]) => `${AXIS_DEFS[t as VarAxisTag].name} ${Math.round(v)}`).join(', ');

/** The check-panel entry for letters that a variable font cannot follow closely, or null when there are none. */
export function axisIssue(found: AxisIssue[], tags: VarAxisTag[]): Issue | null {
  if (!found.length) return null;
  const n = found.length, worst = found[0];
  return {
    id: 'variable-axes', severity: 'info',
    title: `${n} letter${n === 1 ? '' : 's'} will look a little different in the variable font`,
    detail: `With the axes ${tags.map((t) => AXIS_DEFS[t].name).join(', ')}, the font cannot follow ${n === 1 ? 'this letter' : 'these letters'} exactly at some in-between settings. The largest difference is ${Math.round(worst.gap)} units (1000 = font size), in “${worst.ch}” at ${axisValues(worst.user)}. Usually a sharp join is the cause: open the letter, switch on Tracks in Edit points and look for bent or dashed lines. Normal .otf and .ttf files are not affected.`,
    chars: found.map((f) => f.ch),
  };
}
