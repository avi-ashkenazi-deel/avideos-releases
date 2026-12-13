/**
 * Start screen: the ways into a font. New, the sample, a file from this
 * computer (picked or dropped), or one of the fonts saved in this browser.
 * It opens by itself when there is nothing on the canvas yet (first visit, or
 * an empty font while saved fonts exist) and from Font → Start screen.
 */
import { h, toast, fileInput, iconButton } from '../dom';
import { icon, type IconName } from '../icons';
import { store } from '../state';
import { scheduleBuild } from '../buildClient';
import { newProject } from '../../core/glyph';
import { PRESETS } from '../../fx/presets';
import { flag, setFlag, listFonts, loadFont, getCurrentId, setCurrentId, type FontMeta } from '../../project/library';
import { fontActions, fileKind } from '../actions';
import { hasInk, runGenerate } from './seeds';
import { timeAgo } from './libraryDialog';
import { inSession } from '../collab';

const SEEN = 'fontlab:welcomed';
const RECENT = 6;

const STEPS: { n: string; title: string; body: string; icon: IconName }[] = [
  { n: '01', title: 'Add letters', body: 'Draw a few, trace a photo or a video frame, or drop in a font file. Five or six letters are enough.', icon: 'pen' },
  { n: '02', title: 'Generate the rest', body: 'FontLab measures your letters and builds the missing alphabet in the same style. Re-roll what you do not like, lock what you do.', icon: 'sparkle' },
  { n: '03', title: 'Bend and break', body: 'Pick a preset, add effects, drag the sliders, or hit Randomize. Save looks and slide between them.', icon: 'sliders' },
  { n: '04', title: 'Test and export', body: 'Type with your font in the tester, then export .otf, .ttf, SVG glyphs, a variable font or an animation.', icon: 'download' },
];

const svgUrl = (thumb: string) => (thumb.startsWith('data:') ? thumb : 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(thumb));
const fontIsEmpty = () => !Object.values(store.project.glyphs).some(hasInk);

/** Open the start screen (once: a second call while it is open does nothing). */
export function openStart(): HTMLElement | null {
  if (document.querySelector('.start')) return null;
  if (inSession()) { toast('You are in a shared session. Leave it (Share) to open another font.'); return null; }
  const touch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

  const close = () => {
    setFlag(SEEN);
    overlay.remove();
    window.removeEventListener('keydown', onKey, true);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
    e.preventDefault(); e.stopPropagation();
    close();
  };

  /** every way in first lets the open font be saved */
  const leave = async (why: string) => (fontActions.leaveCurrent ? fontActions.leaveCurrent(why) : true);

  const newFont = async () => {
    if (fontIsEmpty() && !getCurrentId()) { close(); return; } // already a blank font
    if (!(await leave('Before a new font'))) return;
    fontActions.openUnsaved?.(newProject('Untitled'));
    close();
  };
  const sample = async () => {
    if (!(await leave('Before the sample font'))) return;
    const p = newProject('Sample');
    p.fx = PRESETS.Chonky(p.fx.seed);
    fontActions.openUnsaved?.(p);
    runGenerate(); // the default alphabet: nothing drawn yet
    store.emit('fx:external');
    close();
    toast('Sample font opened. Draw over any letter, change the effects, make it yours.', 4200);
  };
  const openFile = async (f: File) => {
    const kind = fileKind(f.name, f.type);
    if (kind === 'project') { if (await fontActions.openJsonFile?.(f)) close(); return; }
    if (kind === 'font') { close(); await fontActions.importFontFile?.(f); return; }
    if (kind === 'image') { close(); fontActions.importImage?.(f); return; }
    toast('That file is not a font, a FontLab .json or a picture of letters.');
  };
  const openSaved = async (m: FontMeta) => {
    if (m.id === getCurrentId()) { close(); return; }
    try {
      const p = await loadFont(m.id);
      if (!p) { toast('That font is no longer saved in this browser'); void fillRecent(); return; }
      if (!(await leave('Before opening another font'))) return;
      setCurrentId(m.id);
      fontActions.openProject?.(p);
      scheduleBuild(0);
      close();
    } catch (e) { toast('Could not open: ' + (e as Error).message); }
  };

  const picker = fileInput('.json,.ttf,.otf,.woff,.woff2,image/*,video/*', (f) => void openFile(f));
  const big = (name: IconName, title: string, sub: string, fn: () => void, testid: string) =>
    h('button', { type: 'button', class: 'start-act', 'data-testid': testid, onClick: fn }, icon(name, 22), h('span', { class: 'start-act-text' }, h('strong', {}, title), h('small', {}, sub)));
  // dropping files is a mouse thing: on a touch screen the button above is the way in
  const drop = touch ? null : h('div', { class: 'start-drop', 'data-testid': 'start-drop' }, icon('upload', 20),
    h('span', {}, 'Drop a font file, a FontLab .json or a photo of letters anywhere on this screen.'));

  const recentHead = h('h2', { class: 'start-h' }, 'Recent fonts');
  const recent = h('div', { class: 'start-recent', 'data-testid': 'start-recent' });
  const allBtn = iconButton('folder', 'All my fonts', () => { close(); fontActions.openLibrary?.(); }, { testid: 'start-all' });
  const fillRecent = async () => {
    let fonts: FontMeta[] = [];
    try { fonts = await listFonts(); } catch { /* no storage: no recents */ }
    const current = getCurrentId();
    recentHead.style.display = recent.style.display = fonts.length ? '' : 'none';
    allBtn.style.display = fonts.length > RECENT ? '' : 'none';
    recent.replaceChildren(...fonts.slice(0, RECENT).map((m) => h('button', { type: 'button', class: 'start-font' + (m.id === current ? ' current' : ''), 'data-id': m.id, title: m.id === current ? 'This font is open: back to it' : `Open “${m.name}”`, onClick: () => void openSaved(m) },
      m.thumb ? h('img', { class: 'start-thumb', src: svgUrl(m.thumb), alt: '' }) : h('span', { class: 'start-thumb start-nothumb' }, m.name.slice(0, 2)),
      h('span', { class: 'start-fontname' }, m.name),
      h('small', {}, `${m.glyphCount} letter${m.glyphCount === 1 ? '' : 's'} · ${m.id === current ? 'open now' : timeAgo(m.updatedAt)}`))));
  };

  const working = !fontIsEmpty();
  const overlay = h('div', { class: 'start', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Start', 'data-testid': 'start' },
    h('div', { class: 'start-inner' },
      h('div', { class: 'start-head' },
        h('div', {}, h('h1', {}, 'FontLab'), h('p', {}, 'Make a typeface from a few letters, then bend it out of shape.')),
        iconButton('x', working ? `Back to “${store.project.name}”` : 'Close', close, { iconOnly: !working, testid: 'start-close' })),
      h('div', { class: 'start-acts' },
        big('plus', 'New font', 'Start from a blank canvas', () => void newFont(), 'start-new'),
        big('sparkle', 'Open sample font', 'A ready alphabet to play with', () => void sample(), 'start-sample'),
        big('upload', 'Open a file', 'Font, FontLab .json, or a photo', () => picker.click(), 'start-open')),
      picker, drop,
      recentHead, recent, h('div', { class: 'row' }, allBtn),
      h('h2', { class: 'start-h' }, 'How it works'),
      h('div', { class: 'welcome-steps' }, ...STEPS.map((s) => h('div', { class: 'wstep' }, h('div', { class: 'wnum' }, s.n), icon(s.icon, 22), h('h3', {}, s.title), h('p', {}, s.body)))),
      h('p', { class: 'welcome-foot' }, touch ? 'One finger draws and drags points · two fingers zoom and move the view' : 'Arrow keys move between letters · Delete removes a letter · Ctrl/Cmd+Z undoes · right-click a tile for more'),
    ),
  );
  // a file dropped anywhere on the screen
  let depth = 0;
  overlay.addEventListener('dragenter', (e) => { e.preventDefault(); depth++; overlay.classList.add('dropping'); });
  overlay.addEventListener('dragover', (e) => e.preventDefault());
  overlay.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; overlay.classList.remove('dropping'); } });
  overlay.addEventListener('drop', (e) => {
    e.preventDefault(); depth = 0; overlay.classList.remove('dropping');
    const f = e.dataTransfer?.files?.[0];
    if (f) void openFile(f);
  });
  window.addEventListener('keydown', onKey, true);
  document.body.append(overlay);
  void fillRecent();
  return overlay;
}

/**
 * At launch: show the start screen when there is nothing to work on yet. A
 * first visit always gets it; later, an empty font gets it when there are
 * saved fonts to choose from. A font in progress opens straight away.
 */
export async function maybeShowStart(): Promise<void> {
  if (!fontIsEmpty() || inSession()) return;
  if (!flag(SEEN)) { openStart(); return; }
  try { if ((await listFonts()).length) openStart(); } catch { /* no storage */ }
}
