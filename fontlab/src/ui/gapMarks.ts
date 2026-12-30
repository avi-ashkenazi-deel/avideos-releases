/** Red-pen marks for uneven gaps, drawn over live text set in the font. The text itself is never touched. */
import { store } from './state';
import { isRtlPair, type PairIssue } from '../spacing';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag: string, at: Record<string, string | number>): SVGElement => { const n = document.createElementNS(NS, tag); for (const k in at) n.setAttribute(k, String(at[k])); return n; };

/** Every letter of an element with where it lives, line breaks inside it left out. */
export function lettersIn(el: HTMLElement): { ch: string; node: Text; at: number }[] {
  const out: { ch: string; node: Text; at: number }[] = [];
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode() as Text | null; n && out.length < 3000; n = walk.nextNode() as Text | null) {
    let at = 0;
    for (const ch of n.data) { out.push({ ch, node: n, at }); at += ch.length; }
  }
  return out;
}

export interface GapMarks {
  /** draw these pairs; `current` gets a label */
  draw(issues: PairIssue[], current?: string): void;
  clear(): void;
}

/** `el` holds the text, `host` is a positioned element around it. */
export function gapMarks(el: HTMLElement, host: HTMLElement, onPick?: (pair: string, range: Range) => void): GapMarks {
  let layer: SVGElement | null = null, shown: PairIssue[] = [], cur: string | undefined, raf = 0;
  const inkX = (ch: string): [number, number] => {
    let lo = Infinity, hi = -Infinity;
    for (const c of store.built[ch]?.contours ?? []) for (const p of c.points) { if (p[0] < lo) lo = p[0]; if (p[0] > hi) hi = p[0]; }
    return [lo, hi];
  };
  const paint = () => {
    raf = 0;
    layer?.remove(); layer = null;
    if (!shown.length || !el.isConnected) return;
    const box = el.getBoundingClientRect(), base = host.getBoundingClientRect();
    if (!box.width) return;
    const g = (layer = svg('svg', { class: 'gapmarks', 'data-testid': 'gap-marks', 'aria-hidden': 'true', width: box.width, height: box.height }));
    (g as unknown as HTMLElement).style.cssText = `left:${box.left - base.left}px;top:${box.top - base.top}px`;
    const s = parseFloat(getComputedStyle(el).fontSize) / 1000, m = store.project.metrics;
    const by = new Map(shown.map((i) => [i.pair, i]));
    const L = lettersIn(el), ink = new Map<string, [number, number]>(), r = document.createRange();
    const rect = (l: (typeof L)[number]) => { r.setStart(l.node, l.at); r.setEnd(l.node, l.at + l.ch.length); return r.getBoundingClientRect(); };
    const ends = (ch: string) => { let v = ink.get(ch); if (!v) ink.set(ch, (v = inkX(ch))); return v; };
    let labelled = false;
    for (let i = 1; i < L.length; i++) {
      const is = by.get(L[i - 1].ch + L[i].ch);
      if (!is) continue;
      // a: the letter on the left, b: the one on the right. Hebrew is read the other way round
      const rtl = isRtlPair(is.pair), ai = rtl ? i : i - 1, bi = rtl ? i - 1 : i;
      const a = rect(L[ai]), b = rect(L[bi]);
      if (Math.abs(a.top - b.top) > 2 || b.left < a.left || (rtl && Math.abs(b.left - a.right) > 2)) continue; // split over two lines, or not side by side after all
      // right to left, kerning moves the letter inside its box
      const shift = (j: number) => (rtl && L[j + 1] ? (store.kerning[L[j].ch + L[j + 1].ch] ?? 0) * s : 0);
      if (b.bottom < box.top || b.top > box.bottom) continue;       // scrolled away
      let x0 = a.left + shift(ai) + ends(L[ai].ch)[1] * s - box.left, x1 = b.left + shift(bi) + ends(L[bi].ch)[0] * s - box.left;
      const mid = (x0 + x1) / 2, w = Math.max(6, x1 - x0); x0 = mid - w / 2; x1 = mid + w / 2;
      const line = a.top + a.height / 2 + ((m.ascender + m.descender) / 2) * s - box.top; // the baseline: the text box runs from ascender to descender
      const k = Math.max(0.55, Math.min(1, (s * 1000) / 44)), y = line + Math.max(5, 95 * s), on = is.pair === cur;
      const mark = svg('g', { class: 'gapmark ' + is.kind + (on ? ' on' : ''), 'data-pair': is.pair });
      mark.append(svg('rect', { class: 'band', x: x0, y: line - m.xHeight * s, width: w, height: m.xHeight * s, rx: 2 }));
      mark.append(svg('path', { class: 'pen', d: is.kind === 'loose'
        ? `M${x0 - 1} ${y - 3 * k}C${x0} ${y + 4 * k} ${x1} ${y + 4 * k} ${x1 + 1} ${y - 3 * k}`                                   // a cup under the hole
        : `M${mid - 7 * k} ${y - 4 * k}L${mid - 2 * k} ${y}L${mid - 7 * k} ${y + 4 * k}M${mid + 7 * k} ${y - 4 * k}L${mid + 2 * k} ${y}L${mid + 7 * k} ${y + 4 * k}` })); // squeezed from both sides
      if (on && !labelled) { labelled = true; const t = svg('text', { x: Math.min(box.width - 70, Math.max(2, mid - 24)), y: y + 17 }); t.textContent = is.kind === 'loose' ? 'too wide' : 'too close'; mark.append(t); }
      if (onPick) {
        const hit = svg('rect', { class: 'hit', x: mid - Math.max(9, w / 2), y: y - 9, width: Math.max(18, w), height: 18 });
        const from = L[i - 1], to = L[i];
        hit.addEventListener('pointerdown', (e) => { e.preventDefault(); const q = document.createRange(); q.setStart(from.node, from.at); q.setEnd(to.node, to.at + to.ch.length); onPick(is.pair, q); });
        mark.append(hit);
      }
      g.append(mark);
    }
    host.append(g);
  };
  const soon = () => { if (!raf) raf = requestAnimationFrame(paint); };
  el.addEventListener('scroll', soon, { passive: true });
  new ResizeObserver(() => { if (shown.length) soon(); }).observe(el);
  return {
    draw(issues, current) { shown = issues; cur = current; soon(); },
    clear() { shown = []; cancelAnimationFrame(raf); raf = 0; layer?.remove(); layer = null; },
  };
}
