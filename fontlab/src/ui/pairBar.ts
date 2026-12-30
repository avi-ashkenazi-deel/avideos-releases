/**
 * Spacing where you see it: select two letters (or one space) in the preview
 * and a small bar with − and + appears over them. Alt + arrow keys do the same
 * for the pair around the caret.
 */
import { h, iconButton } from './dom';
import { store } from './state';
import { history } from './history';
import { pairValue, setPairs, setWordFactor, spaceNow, stepHistory } from './kerning';
import { lettersIn } from './gapMarks';
import { canKern, isRtlPair } from '../spacing';

type Target = { kind: 'pair'; pair: string } | { kind: 'word' };
const isSpace = (c: string) => c === ' ' || c === '\u00a0';
const RTL = /[\u0590-\u08ff\ufb1d-\ufefc]/;
/** right-to-left letters: only pairs that really stand side by side (not a letter and a number, and no Arabic) */
const apart = (a: string, b: string) => RTL.test(a + b) && !(isRtlPair(a + b) && canKern(a, b));

export function pairBar(el: HTMLElement): { hide(): void } {
  let target: Target | null = null, nudges = 0; // nudges: undo steps made here since the last typing
  const counted = (fn: () => void) => { const n = history.made; fn(); nudges += history.made - n; };
  const name = h('span', { class: 'gb-name' }), val = h('input', { type: 'text', inputmode: 'numeric', class: 'gb-val', 'aria-label': 'Value', 'data-testid': 'gap-value' }) as HTMLInputElement;
  const keep = (b: HTMLButtonElement) => { for (const ev of ['pointerdown', 'mousedown']) b.addEventListener(ev, (e) => e.preventDefault()); return b; }; // the selection stays where it is
  const minus = keep(h('button', { type: 'button', 'aria-label': 'Closer', title: 'Closer (Alt+←)', 'data-testid': 'gap-minus', onClick: () => nudge(-1) }, '−'));
  const plus = keep(h('button', { type: 'button', 'aria-label': 'Wider', title: 'Wider (Alt+→)', 'data-testid': 'gap-plus', onClick: () => nudge(1) }, '+'));
  const auto = keep(iconButton('reset', 'Back to automatic', () => { const t = target; if (!t) return; counted(() => { if (t.kind === 'pair') setPairs({ [t.pair]: null }); else setWordFactor(1); }); show(); }, { iconOnly: true, testid: 'gap-auto' }));
  const bar = h('div', { class: 'gapbar', role: 'toolbar', 'aria-label': 'Spacing of the selected letters', 'data-testid': 'gap-bar', hidden: true }, name, minus, val, plus, auto);
  document.body.append(bar);

  const inside = (n: Node | null) => !!n && el.contains(n);
  /** what the selection asks for; `caret`: also the pair around a plain caret */
  const read = (caret = false): { t: Target; r: Range } | null => {
    const sel = getSelection();
    if (!sel?.rangeCount || !inside(sel.anchorNode) || !inside(sel.focusNode)) return null;
    const r = sel.getRangeAt(0);
    let cs = [...r.toString()];
    if (!cs.length && caret) {
      const L = lettersIn(el), i = L.findIndex((l) => l.node === r.startContainer && l.at === r.startOffset);
      if (i < 1) return null;
      cs = [L[i - 1].ch, L[i].ch];
      if (cs.some(isSpace)) cs = [' '];
    }
    if (cs.length === 1 && isSpace(cs[0])) return { t: { kind: 'word' }, r };
    if (cs.length !== 2 || cs.some((c) => /\s/.test(c) || !store.built[c]?.contours.length) || apart(cs[0], cs[1])) return null;
    return { t: { kind: 'pair', pair: cs.join('') }, r };
  };
  const hide = () => { bar.hidden = true; target = null; };
  const show = () => {
    const at = read();
    if (!at) { hide(); return; }
    target = at.t;
    const word = target.kind === 'word';
    name.textContent = target.kind === 'pair' ? target.pair : 'Word space';
    name.style.fontFamily = word ? '' : getComputedStyle(el).fontFamily;
    if (document.activeElement !== val) val.value = target.kind === 'pair' ? String(pairValue(target.pair)) : Math.round(store.project.spacing.word * 100) + '%';
    val.title = word ? `${spaceNow()} units wide. Automatic: ${store.autoSpace}` : 'Kerning in thousandths of the font size';
    auto.disabled = target.kind === 'pair' ? !(target.pair in store.project.kerning.pairs) : store.project.spacing.word === 1;
    bar.hidden = false;
    const b = at.r.getBoundingClientRect(), w = bar.offsetWidth, hh = bar.offsetHeight, top = b.top - hh - 6;
    bar.style.left = Math.max(8, Math.min(innerWidth - w - 8, b.left + b.width / 2 - w / 2)) + 'px';
    const below = Math.min(innerHeight - hh - 8, b.bottom + 6);
    // a phone puts its own copy menu above the selection
    bar.style.top = (document.documentElement.classList.contains('phone') ? below + 14 : top > 8 ? top : below) + 'px';
  };
  const apply = (t: Target, dir: number, big = false) => {
    counted(() => {
      if (t.kind === 'pair') setPairs({ [t.pair]: pairValue(t.pair) + dir * (big ? 20 : 5) }, 'pair ' + t.pair);
      else setWordFactor(store.project.spacing.word + dir * (big ? 0.2 : 0.05));
    });
    if (!bar.hidden) show();
  };
  const nudge = (dir: number) => { if (target) apply(target, dir); };

  val.addEventListener('change', () => {
    const v = parseFloat(val.value.replace('−', '-'));
    if (!target || !Number.isFinite(v)) return;
    const t = target;
    counted(() => { if (t.kind === 'pair') setPairs({ [t.pair]: v }); else setWordFactor(v / 100); });
  });
  val.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); /* else Enter lands in the text as a line break */ val.blur(); el.focus(); } });
  val.addEventListener('blur', () => { if (!read()) hide(); });
  el.addEventListener('keydown', (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      const at = read(true);
      if (at) { e.preventDefault(); apply(at.t, e.key === 'ArrowLeft' ? -1 : 1, e.shiftKey); }
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && nudges > 0) {
      // right after a spacing change, Undo means that change and not the typing before it
      e.preventDefault(); e.stopPropagation();
      if (stepHistory(e.shiftKey)) nudges += e.shiftKey ? 1 : -1; else nudges = 0;
      if (!bar.hidden) show();
    } else if (e.key === 'Escape') hide();
  });
  el.addEventListener('input', () => { nudges = 0; hide(); });
  document.addEventListener('selectionchange', () => { if (document.activeElement !== val) show(); });
  el.addEventListener('scroll', () => { if (!bar.hidden) show(); }, { passive: true });
  window.addEventListener('resize', () => { if (!bar.hidden) show(); });
  store.subscribe((ev) => { if (ev === 'project:loaded') hide(); else if (ev === 'font' && !bar.hidden) show(); });
  return { hide };
}
