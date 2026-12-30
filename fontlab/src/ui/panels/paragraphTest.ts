/**
 * The paragraph test: real text in your font, in a column you can drag.
 * Uneven letters show up here first. "Even edge" sets the lines with Good Rag
 * (Jean Chen, MIT), loaded only when it is switched on.
 */
import { h, button, slider, toast } from '../dom';
import { store } from '../state';
import { PREVIEW_FAMILY } from '../preview';
import { gapMarks } from '../gapMarks';
import { setPairs, unevenPairs } from '../kerning';
import { featureCss } from '../alternates';

const TEXT = 'A good typeface disappears while you read. The letters keep an even beat, the spaces between words stay quiet, and nothing asks for attention. If one pair sits too far apart, or a letter is darker than its neighbours, a paragraph like this will show it long before a single word does.';
const HEBREW = 'גופן טוב נעלם בזמן הקריאה. האותיות שומרות על קצב אחיד, הרווחים בין המילים שקטים, ושום דבר אינו מבקש תשומת לב. אם זוג אחד רחוק מדי, או שאות אחת כהה משכנותיה, פסקה כזאת תגלה זאת הרבה לפני מילה בודדת.';
const has = (chars: string) => [...chars].some((c) => store.built[c]?.contours.length);
const lowercaseMissing = () => !has('aeinort');

/** Width of every line of an element, top to bottom. */
export function lineWidths(el: HTMLElement): number[] {
  const r = document.createRange(); r.selectNodeContents(el);
  const lines: { mid: number; h: number; l: number; r: number }[] = [];
  for (const q of r.getClientRects()) {
    if (q.width < 0.5) continue;
    const mid = (q.top + q.bottom) / 2, hit = lines.find((x) => Math.abs(x.mid - mid) < Math.min(x.h, q.height) / 2);
    if (hit) { hit.l = Math.min(hit.l, q.left); hit.r = Math.max(hit.r, q.right); } else lines.push({ mid, h: q.height, l: q.left, r: q.right });
  }
  return lines.sort((a, b) => a.mid - b.mid).map((x) => x.r - x.l);
}
/** How far apart the lines end, as a share of the column; the last line does not count. */
export const edgeSpread = (widths: number[], column: number): number => {
  const body = widths.slice(0, -1);
  return body.length > 1 && column > 0 ? (Math.max(...body) - Math.min(...body)) / column : 0;
};

export function paragraphTest(): { el: HTMLElement; show(): void; stop(): void } {
  let size = 26, lh = 1.4, width = 460, even = false, marksOn = true;
  /** Good Rag, once it is loaded */
  let rag: typeof import('good-rag/engine') | null = null;
  const p = h('p', { class: 'para', contenteditable: 'true', spellcheck: false, role: 'textbox', 'aria-label': 'Paragraph (editable)', 'data-testid': 'para' });
  const handle = h('div', { class: 'parahandle', role: 'slider', tabindex: 0, 'aria-label': 'Column width', 'aria-orientation': 'horizontal', title: 'Drag to change the column', 'data-testid': 'para-handle' });
  const col = h('div', { class: 'paracol' }, p, handle);
  let rtl = false;
  const setText = (hebrew: boolean) => {
    if (rag) rag.restore(p);
    rtl = hebrew; p.lang = hebrew ? 'he' : 'en'; p.dir = hebrew ? 'rtl' : 'ltr';
    p.textContent = hebrew ? HEBREW : lowercaseMissing() ? TEXT.toUpperCase() : TEXT;
    col.classList.toggle('rtl', hebrew); // the column then hangs from the right and is dragged by its left edge
    for (const b of langs.children) { const on = ((b as HTMLElement).dataset.lang === 'he') === hebrew; b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on)); }
  };
  const langs = h('div', { class: 'tabs', role: 'group', 'aria-label': 'Sample text' });
  for (const [id, label] of [['en', 'English'], ['he', 'Hebrew']]) langs.append(h('button', { type: 'button', class: 'tab', 'data-lang': id, 'data-testid': 'para-' + id, onClick: () => { setText(id === 'he'); lay(); } }, label));
  const sheet = h('div', { class: 'parasheet' }, col);
  const marks = gapMarks(p, col);
  const info = h('div', { class: 'status', 'data-testid': 'para-info' });
  const fix = button('Fix all', () => { const is = unevenPairs(p.textContent ?? ''); if (setPairs(Object.fromEntries(is.map((i) => [i.pair, i.want])))) toast(`Evened out ${is.length} pair${is.length === 1 ? '' : 's'} in the font. Undo brings them back.`); lay(); });
  fix.dataset.testid = 'para-fix';

  const room = () => Math.max(160, sheet.clientWidth - 60);
  const pct = (v: number) => Math.round(v * 100) + '%';
  const lay = () => {
    if (!p.isConnected || !sheet.clientWidth) return;
    const typing = document.activeElement === p;
    if (rag) rag.restore(p);
    p.style.fontFamily = `'${PREVIEW_FAMILY}', monospace`; p.style.fontSize = size + 'px'; p.style.lineHeight = String(lh); p.style.fontFeatureSettings = featureCss();
    const w = Math.min(width, room());
    col.style.width = w + 'px'; handle.setAttribute('aria-valuenow', String(Math.round(w))); handle.setAttribute('aria-valuemin', '160'); handle.setAttribute('aria-valuemax', String(Math.round(room())));
    const column = p.clientWidth;
    const plain = lineWidths(p);
    let text = `${plain.length} line${plain.length === 1 ? '' : 's'}`;
    const before = edgeSpread(plain, column);
    // it rebuilds the inside of the paragraph, so never under someone's caret
    const done = even && rag && !typing ? rag.apply(p, { track: 15, space: 15 }) : null;
    if (plain.length > 2) text += done ? `, line ends vary by ${pct(edgeSpread(lineWidths(p), column))} of the column instead of ${pct(before)}` : `, line ends vary by ${pct(before)} of the column`;
    const issues = unevenPairs(p.textContent ?? '');
    text += `. ${issues.length ? `${issues.length} uneven gap${issues.length === 1 ? '' : 's'}` : 'No uneven gaps'}.`;
    info.textContent = text;
    fix.disabled = !issues.length;
    if (marksOn && !typing) marks.draw(issues); else marks.clear();
  };
  p.addEventListener('focus', lay);
  p.addEventListener('blur', lay);
  p.addEventListener('input', lay);
  // pasted text comes in plain
  p.addEventListener('paste', (e) => { e.preventDefault(); document.execCommand('insertText', false, (e.clipboardData?.getData('text/plain') ?? '').replace(/\s+/g, ' ')); });

  const colSlider = slider('Column', { min: 160, max: 1000, step: 1, value: width, onInput: (v) => { width = v; lay(); }, format: (v) => Math.round(v) + 'px' });
  const setWidth = (v: number) => { width = Math.max(160, Math.min(room(), Math.round(v))); (colSlider as unknown as { setValue(v: number): void }).setValue(width); lay(); };
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault(); handle.setPointerCapture(e.pointerId); handle.focus();
    const x0 = e.clientX, w0 = col.offsetWidth;
    const move = (m: PointerEvent) => setWidth(w0 + (m.clientX - x0) * (rtl ? -1 : 1));
    const up = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up); };
    handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
  });
  handle.addEventListener('keydown', (e) => { const d = e.key === 'ArrowLeft' ? -10 : e.key === 'ArrowRight' ? 10 : 0; if (d) { e.preventDefault(); setWidth(col.offsetWidth + (rtl ? -d : d)); } });

  const toggle = (label: string, on: boolean, testid: string, title: string, change: (on: boolean) => void) => {
    const cb = h('input', { type: 'checkbox', checked: on, 'data-testid': testid }) as HTMLInputElement;
    cb.addEventListener('change', () => change(cb.checked));
    return h('label', { class: 'toggle', title }, cb, ' ' + label);
  };
  const evenToggle = toggle('Even edge', even, 'para-even', 'Move line breaks and change letter and word spacing a little, so the lines end at similar points. Only here, not in the font', (on) => {
    even = on;
    if (!on || rag) { lay(); return; }
    void import('good-rag/engine').then((m) => { rag = m; lay(); }).catch(() => { even = false; evenToggle.querySelector('input')!.checked = false; toast('Even edge could not be loaded. Check your connection and try again.'); });
  });
  const el = h('div', { class: 'paratest', 'data-testid': 'paragraph-test' },
    h('div', { class: 'row tcontrols' },
      langs,
      slider('Size', { min: 12, max: 72, step: 1, value: size, onInput: (v) => { size = v; lay(); }, format: (v) => v.toFixed(0) + 'px' }),
      slider('Line', { min: 1, max: 2.2, step: 0.01, value: lh, onInput: (v) => { lh = v; lay(); } }),
      colSlider,
      toggle('Mark uneven gaps', marksOn, 'para-marks', 'Red marks under pairs that sit too far apart or too close', (on) => { marksOn = on; lay(); }),
      evenToggle, fix),
    sheet, h('div', { class: 'row parafoot' }, info, h('span', { class: 'spacer' }), h('small', { class: 'muted' }, 'Even edge uses ', h('a', { href: 'https://goodrag.design', target: '_blank', rel: 'noopener noreferrer' }, 'Good Rag'), ' by Jean Chen')));
  const ro = new ResizeObserver(() => lay());
  const off = store.subscribe((ev) => { if (ev === 'font') lay(); });
  setText(has('אבגדהלמש') && !has('aeinortAEINORT'));
  return { el, show() { langs.hidden = !has('אבגדהלמש'); ro.observe(sheet); lay(); }, stop() { ro.disconnect(); off(); } };
}
