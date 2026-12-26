import { ink } from '../theme';
import { h, toast, help, contextMenu, type MenuItem } from '../dom';
import { provideCommands } from '../palette';
import { icon } from '../icons';
import { store } from '../state';
import { projectCharset, groupCharset, blockOf, BLOCK_BY_ID } from '../../core/charsets';
import { renderThumb } from '../render';
import { hasInk, recomposeDependents } from './seeds';
import { regenerateOne } from '../../generate/compose';
import { downloadGlyphSvg } from './exportMore';
import { keepAlternate, useAlternate, clearAlternates } from '../alternates';
import { peersOn } from '../collab';
import { scheduleBuild } from '../buildClient';
import { LETTER_FILTERS, matchesSearch, passesFilter, type LetterFilter, type LetterFacts } from '../letterFilter';
import { openNoteCount } from '../../inputs/draw/notes';
import { currentIssues } from './checkPanel';

/** your letters are drawn stronger than the generated ones */
const inkOf = (g: { source: string } | undefined) => ink(!g ? .25 : g.source === 'generated' ? .62 : .97);

/** 62-cell grid of thumbnails. Click selects a glyph for the editor. */
export function gridPanel(onSelect: (ch: string) => void): HTMLElement {
  const cells = new Map<string, { root: HTMLElement; canvas: HTMLCanvasElement; badge: HTMLElement }>();
  const grid = h('div', { class: 'grid' });
  let current: string[] = [];
  /** tiles picked with Shift/Cmd-click (the editor's letter is store.selected) */
  const multi = new Set<string>();
  let anchor: string | null = null;
  const isLower = (ch: string) => ch.toLowerCase() === ch && ch.toUpperCase() !== ch;
  const isUpper = (ch: string) => ch.toUpperCase() === ch && ch.toLowerCase() !== ch;
  const isDigit = (ch: string) => /^[0-9]$/.test(ch);
  const targets = (ch: string) => (multi.size && multi.has(ch) ? [...multi] : [ch]);
  const removeChars = (chars: string[], what: string) => {
    const hit = chars.filter((c) => store.project.glyphs[c]);
    if (!hit.length) { toast(`Nothing to remove: ${what} is already empty.`); return; }
    store.update((p) => { for (const c of hit) delete p.glyphs[c]; }, 'glyph');
    multi.clear(); scheduleBuild(0);
    toast(hit.length === 1 ? `“${hit[0]}” removed. Undo brings it back.` : `${hit.length} letters removed. Undo brings them back.`);
    refresh();
  };
  const setLocked = (chars: string[], locked: boolean) => { store.update((p) => { for (const c of chars) { const g = p.glyphs[c]; if (g) g.locked = locked; } }, 'glyph'); refresh(); };
  const reroll = (chars: string[]) => {
    const input = { seeds: store.project.seeds, stats: store.project.stats, mutation: store.project.mutation, glyphs: store.project.glyphs };
    const gen = chars.filter((c) => store.project.glyphs[c]?.source === 'generated' && !store.project.glyphs[c]?.locked);
    if (!gen.length) { toast('Re-roll works on generated letters'); return; }
    store.update((p) => { for (const c of gen) { const ng = regenerateOne(c, input, Math.floor(Math.random() * 1e9)); if (ng) p.glyphs[c] = ng; } }, 'glyph');
    for (const c of gen) recomposeDependents(c);
    scheduleBuild(0);
  };
  const pick = (ch: string, e: MouseEvent) => {
    if (e.shiftKey && anchor) {
      const a = visual.indexOf(anchor), b = visual.indexOf(ch);
      if (a >= 0 && b >= 0) { if (!(e.metaKey || e.ctrlKey)) multi.clear(); for (let i = Math.min(a, b); i <= Math.max(a, b); i++) if (!cells.get(visual[i])!.root.hidden) multi.add(visual[i]); }
      refresh(); return;
    }
    if (e.metaKey || e.ctrlKey) { if (multi.has(ch)) multi.delete(ch); else multi.add(ch); anchor = ch; refresh(); return; }
    multi.clear(); anchor = ch; onSelect(ch);
  };
  const openMenu = (ch: string, x: number, y: number) => {
    if (!multi.has(ch)) { multi.clear(); anchor = ch; refresh(); }
    const sel = targets(ch);
    const g = store.project.glyphs[ch];
    const block = blockOf(ch);
    const inBlock = current.filter((c) => blockOf(c) === block);
    const many = sel.length > 1;
    const items: MenuItem[] = [
      { label: many ? `Remove ${sel.length} selected` : `Remove “${ch}”`, icon: 'trash', danger: true, onClick: () => removeChars(sel, many ? 'the selection' : `“${ch}”`), hint: 'Delete key does the same. Undo brings letters back.', testid: 'ctx-remove' },
      { label: g?.locked ? (many ? 'Unlock selected' : 'Unlock') : (many ? 'Lock selected' : 'Lock'), icon: g?.locked ? 'unlock' : 'lock', onClick: () => setLocked(sel, !g?.locked), hint: 'Locked letters are never regenerated' },
      { label: many ? 'Re-roll selected' : 'Re-roll', icon: 'dice', onClick: () => reroll(sel), hint: 'Generate again with a new seed (generated letters only)' },
      { label: 'Edit this letter', icon: 'pen', onClick: () => { multi.clear(); onSelect(ch); } },
      ...(many ? [] : [
        { label: 'Keep as alternate (stylistic set)', icon: 'copy' as const, onClick: () => keepAlternate(ch), hint: 'Save this version as ss01–ss03', testid: 'ctx-keep-alt' },
        ...(store.project.alternates?.[ch] ?? []).map((_, i) => ({ label: `Use ss0${i + 1} as main`, icon: 'shuffle' as const, onClick: () => useAlternate(ch, i) })),
        ...((store.project.alternates?.[ch]?.length ?? 0) ? [{ label: 'Remove alternates', icon: 'x' as const, onClick: () => clearAlternates(ch) }] : []),
      ]),
      { label: `Download “${ch}” as SVG`, icon: 'image', onClick: () => downloadGlyphSvg(ch), hint: 'This letter alone, as a vector file' },
      { label: 'Remove all lowercase', icon: 'trash', danger: true, separatorBefore: true, onClick: () => removeChars(current.filter(isLower), 'lowercase'), testid: 'ctx-remove-lower' },
      { label: 'Remove all uppercase', icon: 'trash', danger: true, onClick: () => removeChars(current.filter(isUpper), 'uppercase') },
      { label: 'Remove all digits', icon: 'trash', danger: true, onClick: () => removeChars(current.filter(isDigit), 'digits') },
      { label: `Remove whole block (${BLOCK_BY_ID[block]?.name ?? 'Custom'})`, icon: 'trash', danger: true, onClick: () => removeChars(inBlock, 'this block') },
    ];
    contextMenu(x, y, items);
  };
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Delete' && e.key !== 'Backspace') return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (document.querySelector('dialog[open]') || document.querySelector('canvas.editor.editing')) return;
    const sel = multi.size ? [...multi] : (t && t.closest && t.closest('.gridpanel') ? [store.selected] : []);
    if (!sel.length) return;
    e.preventDefault();
    removeChars(sel, sel.length === 1 ? `“${sel[0]}”` : 'the selection');
  });
  const cellFor = (ch: string, rtl: boolean) => {
    let c = cells.get(ch);
    if (c) return c;
    const canvas = h('canvas', { class: 'thumb' });
    const badge = h('span', { class: 'badge' });
    const del = h('span', { class: 'celldel', title: `Remove “${ch}” (it can be regenerated)`, role: 'button', tabindex: 0 }, icon('x', 12));
    del.addEventListener('click', (e) => { e.stopPropagation(); store.update((p) => { delete p.glyphs[ch]; }, 'glyph'); scheduleBuild(0); toast(`“${ch}” removed. Undo brings it back.`); });
    const root = h('button', { type: 'button', class: 'cell' + (rtl ? ' rtl' : ''), 'data-char': ch, onClick: (e: MouseEvent) => pick(ch, e), title: `Edit “${ch}”. Shift/Cmd-click selects several; right-click for more.` }, canvas, h('span', { class: 'ch' }, ch), badge, del);
    root.addEventListener('contextmenu', (e) => { e.preventDefault(); openMenu(ch, e.clientX, e.clientY); });
    c = { root, canvas, badge };
    cells.set(ch, c);
    return c;
  };
  // ---- search and filter: which tiles are shown
  let query = '';
  let filter: LetterFilter = 'all';
  const search = h('input', { type: 'search', class: 'gridsearch', placeholder: 'Search letters', 'aria-label': 'Search letters', 'data-testid': 'grid-search', title: 'Type letters (aeo), a code (U+00E9), or a word: lowercase, caps, digits, punctuation, accents, cyrillic…' });
  const filterSel = h('select', { class: 'gridfilter', 'aria-label': 'Show which letters', 'data-testid': 'grid-filter' });
  const shown = h('span', { class: 'gridshown muted', 'data-testid': 'grid-shown', 'aria-live': 'polite' });
  const clearBtn = h('button', { type: 'button', class: 'chip gridclear', 'data-testid': 'grid-clear', onClick: () => { query = ''; filter = 'all'; search.value = ''; applyFilter(); } }, 'Show all');
  const nothing = h('div', { class: 'fxempty gridnothing', style: { display: 'none' } }, 'No letters match. ');
  search.addEventListener('input', () => { query = search.value; applyFilter(); });
  filterSel.addEventListener('change', () => { filter = filterSel.value as LetterFilter; applyFilter(); });
  /** whose letters: the ones you made, the ones FontLab made from them, and the gaps */
  type SectionId = 'yours' | 'generated' | 'missing';
  const SECTIONS: { id: SectionId; label: string; hint: string }[] = [
    { id: 'yours', label: 'Yours', hint: 'Letters you drew, traced from a photo or took from a font file' },
    { id: 'generated', label: 'Generated', hint: 'Made to match yours. Draw over one and it moves up to Yours.' },
    { id: 'missing', label: 'Not made yet', hint: 'Draw these, or press Generate' },
  ];
  const sectionOf = (ch: string): SectionId => { const g = store.project.glyphs[ch]; return !hasInk(g) ? 'missing' : g!.source === 'generated' ? 'generated' : 'yours'; };
  const folded = new Set<SectionId>();
  const yoursHint = h('div', { class: 'gridhint', 'data-testid': 'yours-hint' }, 'Nothing here yet. Draw a letter, or bring in a photo or a font.');
  const heads = new Map(SECTIONS.map((s) => {
    const count = h('span', { class: 'n' });
    const root = h('button', { type: 'button', class: 'gridsec', title: s.hint, 'data-testid': `sec-${s.id}`, 'aria-expanded': 'true', onClick: () => { if (folded.has(s.id)) folded.delete(s.id); else folded.add(s.id); applyFilter(); } }, h('span', {}, s.label), count);
    return [s.id, { root, count }] as const;
  }));
  /** which section every letter was in when the tiles were last laid out */
  let placed = '';
  const placing = () => current.map((ch) => sectionOf(ch)[0]).join('');
  /** the letters in the order they are on screen (Shift-click ranges follow it) */
  let visual: string[] = [];
  const groups: { head: HTMLElement; section: SectionId; block: string; chars: string[] }[] = [];
  const factsOf = (ch: string, problems: Map<string, number>): LetterFacts => {
    const g = store.project.glyphs[ch];
    return { glyph: g, hasInk: hasInk(g), openNotes: openNoteCount(store.project, ch), problems: problems.get(ch) ?? 0 };
  };
  const applyFilter = () => {
    const problems = new Map<string, number>();
    for (const i of currentIssues()) for (const c of i.chars) for (const ch of [...c]) problems.set(ch, (problems.get(ch) ?? 0) + 1);
    const facts = new Map(current.map((ch) => [ch, factsOf(ch, problems)] as const));
    // the menu shows how many letters each filter holds
    const keep = filter;
    filterSel.replaceChildren(...LETTER_FILTERS.map((f) => {
      const n = f.id === 'all' ? current.length : current.filter((ch) => passesFilter(f.id, facts.get(ch)!)).length;
      return h('option', { value: f.id, selected: f.id === keep, disabled: n === 0 && f.id !== keep }, `${f.label} (${n})`);
    }));
    let total = 0;
    const active = filter !== 'all' || query.trim() !== '';
    const count: Record<SectionId, [number, number]> = { yours: [0, 0], generated: [0, 0], missing: [0, 0] };
    const scripts = new Set(groups.map((g) => g.block)).size;
    for (const grp of groups) {
      const name = BLOCK_BY_ID[grp.block]?.name ?? 'Custom';
      let n = 0;
      for (const ch of grp.chars) {
        const on = passesFilter(filter, facts.get(ch)!) && matchesSearch(ch, query, name);
        // a search looks inside folded sections too
        cells.get(ch)!.root.hidden = !on || (folded.has(grp.section) && !active);
        if (on) n++;
      }
      count[grp.section][0] += n; count[grp.section][1] += grp.chars.length;
      // the script's name only helps when the font has more than one
      grp.head.hidden = n === 0 || scripts < 2 || (folded.has(grp.section) && !active);
      grp.head.textContent = n === grp.chars.length ? `${name} · ${n}` : `${name} · ${n} of ${grp.chars.length}`;
      total += n;
    }
    for (const s of SECTIONS) {
      const [n, all] = count[s.id], head = heads.get(s.id)!, shut = folded.has(s.id) && !active;
      head.root.hidden = active ? n === 0 : all === 0 && s.id !== 'yours';
      head.root.setAttribute('aria-expanded', String(!shut));
      head.count.textContent = n === all ? String(all) : `${n} of ${all}`;
      if (s.id === 'yours') yoursHint.hidden = all > 0 || active || shut;
    }
    shown.textContent = active ? `${total} of ${current.length}` : '';
    clearBtn.style.display = active ? '' : 'none';
    nothing.style.display = total === 0 && current.length ? '' : 'none';
  };

  const layout = () => {
    current = projectCharset(store.project);
    const top = grid.scrollTop, focused = document.activeElement as HTMLElement | null, keepFocus = !!focused && grid.contains(focused);
    placed = placing();
    groups.length = 0; visual = [];
    const out: HTMLElement[] = [];
    for (const s of SECTIONS) {
      out.push(heads.get(s.id)!.root);
      if (s.id === 'yours') out.push(yoursHint);
      for (const [block, all] of groupCharset(current)) {
        const chars = all.filter((ch) => sectionOf(ch) === s.id);
        if (!chars.length) continue;
        const head = h('div', { class: 'grid-group' });
        groups.push({ head, section: s.id, block, chars });
        out.push(head, ...chars.map((ch) => cellFor(ch, !!BLOCK_BY_ID[block]?.rtl).root));
        visual.push(...chars);
      }
    }
    grid.replaceChildren(...out);
    grid.scrollTop = top;
    if (keepFocus) focused!.focus({ preventScroll: true });
    applyFilter();
  };
  layout();
  const refresh = () => {
    if (current.length !== projectCharset(store.project).length || placed !== placing()) {
      const was = placed[current.indexOf(store.selected)];
      layout();
      // the open letter changed section (it was generated, now it is yours): follow it there
      const now = placed[current.indexOf(store.selected)];
      if (now && was && now !== was) { folded.delete(sectionOf(store.selected)); cells.get(store.selected)?.root.scrollIntoView({ block: 'nearest' }); }
    }
    for (const ch of current) {
      const c = cells.get(ch)!;
      const g = store.project.glyphs[ch];
      const b = store.built[ch];
      c.root.classList.toggle('selected', ch === store.selected);
      c.root.classList.toggle('multi', multi.has(ch));
      const na = store.project.alternates?.[ch]?.length ?? 0;
      c.root.classList.toggle('hasalts', na > 0);
      if (na) c.root.dataset.alts = `ss×${na}`; else delete c.root.dataset.alts;
      c.root.classList.toggle('empty', !hasInk(g));
      const srcIcon = g ? (g.locked ? 'lock' : g.source === 'generated' ? 'sparkle' : g.source === 'drawn' ? 'pen' : g.source === 'traced' ? 'image' : 'upload') : null;
      c.badge.replaceChildren(...(srcIcon ? [icon(srcIcon as any, 11)] : []));
      c.badge.dataset.source = g ? (g.locked ? 'locked' : g.source) : '';
      c.badge.title = g ? ({ drawn: 'drawn by hand', traced: 'traced from a photo', imported: 'from a font file', generated: 'generated' } as const)[g.source] + (g.locked ? ' (locked)' : '') : 'empty';
      c.root.dataset.source = g ? g.source : '';
      renderThumb(c.canvas, b?.contours ?? [], store.project.metrics, b?.advance ?? g?.advance ?? 500, inkOf(g), b?.layers?.length ? { layers: b.layers, palette: store.project.color.palette } : undefined);
    }
    applyFilter();
  };
  const peerDots = () => {
    for (const ch of current) {
      const c = cells.get(ch); if (!c) continue;
      const on = peersOn(ch);
      c.root.classList.toggle('peer', on.length > 0);
      if (on.length) { c.root.style.setProperty('--peer', on[0].color); c.root.dataset.peers = on.map((p) => p.name).join(', '); c.root.title = `${on.map((p) => p.name).join(', ')} ${on.length > 1 ? 'are' : 'is'} on “${ch}”`; }
      else { c.root.style.removeProperty('--peer'); delete c.root.dataset.peers; }
    }
  };
  store.subscribe((ev) => { if (ev === 'collab' || ev === 'charset' || ev === 'project:loaded') peerDots(); });
  store.subscribe((ev) => { if (ev === 'checks' || ev === 'notes') applyFilter(); });
  store.subscribe((ev) => { if (ev === 'charset' || ev === 'project:loaded') layout(); if (ev === 'built' || ev === 'theme' || ev === 'select' || ev === 'project' || ev === 'project:loaded' || ev === 'glyph' || ev === 'charset') refresh(); });
  // stepping through the alphabet keeps the letter in sight
  store.subscribe((ev) => {
    if (ev !== 'select') return;
    if (current.includes(store.selected) && folded.delete(sectionOf(store.selected))) applyFilter();
    cells.get(store.selected)?.root.scrollIntoView({ block: 'nearest' });
  });
  provideCommands((q) => {
    const hit = [...q].length === 1 ? current.filter((c) => c === q || c.toLowerCase() === q.toLowerCase()) : [];
    return hit.map((ch) => ({ group: 'Letters', label: `Go to ${ch}`, words: `${ch} letter`, icon: 'type' as const, run: () => { multi.clear(); anchor = ch; onSelect(ch); } }));
  });
  requestAnimationFrame(refresh);
  return h('section', { class: 'panel gridpanel' }, h('h2', {}, 'Letters ', help('Yours are the letters you drew, traced or took from a font. Generated ones are made to match them: draw over one and it becomes yours. Click a heading to fold it. Click a tile to edit it. Shift-click or Cmd/Ctrl-click to select several. Delete removes the selection. Right-click a tile for Lock, Re-roll and "remove all lowercase / uppercase / digits".')),
    h('div', { class: 'gridtools' }, search, filterSel, shown, clearBtn), nothing, grid);
}
