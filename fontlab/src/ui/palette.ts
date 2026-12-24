/**
 * Command menu (Ctrl/Cmd+K): every action, effect, preset and letter by name.
 * Panels register what they offer with `provideCommands`; the list is read
 * again each time the menu opens, so it always fits the open font.
 */
import { h } from './dom';
import { icon, type IconName } from './icons';

export interface Command { group: string; label: string; icon: IconName; run: () => void; hint?: string; /** other words that find it */ words?: string }

const providers: ((query: string) => Command[])[] = [];
/** Add commands to the menu. The function gets what is typed, for commands that depend on it. */
export function provideCommands(fn: (query: string) => Command[]): void { providers.push(fn); }

/** How well a command fits what is typed: 0 = not at all. Every typed word must be found. */
export function scoreCommand(c: Pick<Command, 'group' | 'label' | 'words'>, query: string): number {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  const label = c.label.toLowerCase(), all = `${label} ${c.group.toLowerCase()} ${(c.words ?? '').toLowerCase()}`;
  let score = 0;
  for (const w of words) {
    if (label.startsWith(w)) score += 4;
    else if (new RegExp(`(^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u').test(label)) score += 3;
    else if (label.includes(w)) score += 2;
    else if (all.includes(w)) score += 1;
    else return 0;
  }
  return score / words.length;
}

export const SHORTCUT = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K';

export function openPalette(): void {
  if (document.querySelector('dialog[open], .start')) return;
  let shown: Command[] = [], at = 0;
  const input = h('input', { type: 'text', class: 'cmdk-input', placeholder: 'Type a command, an effect or a letter…', autocomplete: 'off', spellcheck: false, role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'cmdk-list', 'aria-label': 'Command', 'data-testid': 'cmdk-input' });
  const list = h('div', { class: 'cmdk-list', id: 'cmdk-list', role: 'listbox' });
  const dlg = h('dialog', { class: 'cmdk', 'data-testid': 'cmdk', 'aria-label': 'Command menu' }, input, list);
  const run = (c: Command | undefined) => { if (!c) return; dlg.close(); c.run(); };
  const mark = (i: number, scroll = true) => {
    at = i;
    const items = list.querySelectorAll<HTMLElement>('.cmdk-item');
    items.forEach((el, k) => el.setAttribute('aria-selected', String(k === at)));
    if (items[at]) { input.setAttribute('aria-activedescendant', items[at].id); if (scroll) items[at].scrollIntoView({ block: 'nearest' }); }
  };
  const render = () => {
    const q = input.value.trim();
    const hits = providers.flatMap((p) => p(q)).map((c) => ({ c, s: scoreCommand(c, q) })).filter((x) => x.s > 0);
    // best group first, and inside a group the best match first
    const groups = new Map<string, { c: Command; s: number }[]>();
    for (const x of hits) groups.set(x.c.group, [...(groups.get(x.c.group) ?? []), x]);
    const order = [...groups].map(([name, xs]) => ({ name, xs: xs.sort((a, b) => b.s - a.s) })).sort((a, b) => b.xs[0].s - a.xs[0].s);
    shown = [];
    const rows: HTMLElement[] = [];
    for (const g of order) {
      rows.push(h('div', { class: 'cmdk-group', role: 'presentation' }, g.name));
      for (const { c } of g.xs) {
        const i = shown.push(c) - 1;
        rows.push(h('div', { class: 'cmdk-item', id: `cmdk-${i}`, role: 'option', onClick: () => run(c), onPointermove: () => { if (at !== i) mark(i, false); } }, icon(c.icon), h('span', {}, c.label), c.hint ? h('small', {}, c.hint) : null));
      }
    }
    list.replaceChildren(...(rows.length ? rows : [h('div', { class: 'cmdk-none' }, 'Nothing found')]));
    list.scrollTop = 0;
    mark(0, false);
  };
  input.addEventListener('input', render);
  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (shown.length) mark((at + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length); }
    else if (e.key === 'Enter') { e.preventDefault(); run(shown[at]); }
  });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  render();
  input.focus();
}

if (typeof window !== 'undefined') window.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'k') return;
  e.preventDefault();
  const open = document.querySelector<HTMLDialogElement>('dialog.cmdk[open]');
  if (open) open.close(); else openPalette();
});
