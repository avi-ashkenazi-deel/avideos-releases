/**
 * What is on the screen: everything, or only the parts for the job at hand.
 * The panes stay in the page; a `data-focus` on <html> hides the others.
 * A phone shows one thing at a time already, so this does nothing there.
 */
import { h } from './dom';
import { store } from './state';
import { zoneLayer } from './zoneEdit';
import { provideCommands } from './palette';

export type Focus = 'all' | 'draw' | 'effects' | 'preview';
const VIEWS: { id: Focus; label: string; hint: string }[] = [
  { id: 'all', label: 'All', hint: 'Letters, canvas, preview and effects' },
  { id: 'draw', label: 'Draw', hint: 'Only the letters and a big canvas' },
  { id: 'effects', label: 'Effects', hint: 'Only the effects and a big preview' },
  { id: 'preview', label: 'Preview', hint: 'Only your text in the font' },
];
const KEY = 'fontlab:focus';
const root = () => document.documentElement;

export const getFocus = (): Focus => (root().dataset.focus as Focus) ?? 'all';
const hasCanvas = (f: Focus) => f === 'all' || f === 'draw';

export function setFocus(f: Focus): void {
  root().dataset.focus = f;
  for (const b of document.querySelectorAll<HTMLElement>('.focusbar [data-view]')) { b.classList.toggle('active', b.dataset.view === f); b.setAttribute('aria-pressed', String(b.dataset.view === f)); }
  window.dispatchEvent(new Event('fontlab:focus'));
  try { localStorage.setItem(KEY, f); } catch { /* private mode */ }
}

/** Something needs the canvas (a letter was opened, a tool or a zone picked): bring it back if it is hidden. */
export function revealCanvas(): void { if (!hasCanvas(getFocus())) setFocus('all'); }

export function focusBar(): HTMLElement {
  const bar = h('div', { class: 'tabs focusbar', role: 'group', 'aria-label': 'What to show' },
    ...VIEWS.map((v, i) => h('button', { type: 'button', class: 'tab', 'data-view': v.id, 'data-testid': `focus-${v.id}`, title: `${v.hint} (${i + 1})`, onClick: () => setFocus(v.id) }, v.label)));
  let saved: string | null = null;
  try { saved = localStorage.getItem(KEY); } catch { /* private mode */ }
  queueMicrotask(() => setFocus(VIEWS.find((v) => v.id === saved)?.id ?? 'all'));
  // 1 2 3 4 switch views
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || root().classList.contains('phone')) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (document.querySelector('dialog[open], .start')) return;
    const v = VIEWS[Number(e.key) - 1];
    if (v && /^[1-4]$/.test(e.key)) { e.preventDefault(); setFocus(v.id); }
  });
  store.subscribe((ev) => { if (ev === 'select' || (ev === 'zone:edit' && zoneLayer())) revealCanvas(); });
  provideCommands(() => VIEWS.map((v, i) => ({ group: 'View', label: v.id === 'all' ? 'Show everything' : `Focus on ${v.label.toLowerCase()}`, icon: 'eye' as const, hint: String(i + 1), words: `focus hide panel ${v.hint}`, run: () => setFocus(v.id) })));
  return bar;
}
