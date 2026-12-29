import { icon } from '../icons';
import { getTheme, setTheme } from '../theme';
import { h, toast, menu, iconButton, fileInput, type MenuItem } from '../dom';
import { focusBar } from '../focus';
import { openPalette, provideCommands, SHORTCUT } from '../palette';
import { store } from '../state';
import { downloadProject, readProjectFile, saveLocal } from '../../project/storage';
import { newProject } from '../../core/glyph';
import { openStart } from './start';
import { fontActions } from '../actions';
import { installApp } from '../pwa';
import { openCombineDialog } from './combineDialog';
import { scheduleBuild } from '../buildClient';
import { downloadOtf, downloadSvgSpecimen, downloadSpecimenSite, openTester, openAnimateDialog, openVariableDialog, downloadTtf, downloadSvgGlyphs, downloadUfo } from './exportMore';
import { checkButton, fixHandlers, checkExtras } from './checkPanel';
import { openSpacingDialog, autoSpaceAll } from './spacingDialog';
import { shareButton } from './shareDialog';
import { collabHooks, isGuest, ownFontId } from '../collab';
import { loadLocal } from '../../project/storage';
import { openLibrary, saveCurrent } from './libraryDialog';
import { fingerprint, getCurrentId, setCurrentId, loadFont, saveFont } from '../../project/library';
import { openVersions } from './versionsDialog';
import { autoVersion } from '../versions';
import { moveVersions, SCRATCH } from '../../project/versions';

let savedPrint = '';
export function markSaved(): void { savedPrint = fingerprint(store.project); store.emit('dirty'); }
export function isDirty(): boolean { return fingerprint(store.project) !== savedPrint; }

/** Header: font name, Test, Export menu, Font menu. */
export function headerBar(): HTMLElement {
  const name = h('input', { type: 'text', class: 'fontname', value: store.project.name, placeholder: 'Font name', 'aria-label': 'Font name' });
  name.addEventListener('change', () => { store.project.name = name.value || 'Untitled'; store.emit('project'); scheduleBuild(0); });
  const dirtyDot = h('span', { class: 'dirty', title: 'Unsaved changes' });

  const save = async (asNew = false) => {
    try {
      if (asNew || !store.project.name || store.project.name === 'Untitled') {
        const n = prompt('Save font as', store.project.name === 'Untitled' ? '' : store.project.name);
        if (n === null) return null;
        store.project.name = n.trim() || 'Untitled'; name.value = store.project.name;
      }
      const hadId = !!getCurrentId();
      const meta = await saveCurrent(store, { asNew });
      if (!hadId && !asNew) await moveVersions(SCRATCH, meta.id).catch(() => undefined);
      markSaved();
      toast(`Saved “${meta.name}”`);
      return meta;
    } catch (e) { toast((e as Error).message); return null; }
  };
  // shared sessions: a guest sees the host's font without touching their own saved fonts
  collabHooks.openProject = (p) => { setCurrentId(null); openProject(p); };
  collabHooks.restoreOwnFont = async () => {
    const ownId = ownAtJoin;
    const p = ownId ? await loadFont(ownId).catch(() => null) : loadLocal();
    setCurrentId(p && ownId ? ownId : null);
    openProject(p ?? newProject('Untitled'));
  };
  // remember which font was mine before a session replaced it (the session record keeps it across reloads)
  let ownAtJoin: string | null = ownFontId();
  store.subscribe((ev) => { if (ev === 'collab' && isGuest()) ownAtJoin = ownFontId(); });
  collabHooks.saveCopy = async (p) => { const meta = await saveFont(p); setCurrentId(meta.id); markSaved(); toast(`Saved a copy as “${meta.name}” in My fonts`); };
  fixHandlers['auto-space'] = async () => { await autoSpaceAll(); };
  checkExtras.kerning = () => store.kerning;
  fixHandlers['name-font'] = () => { const n = prompt('Name your font', store.project.name === 'Untitled' ? '' : store.project.name); if (n && n.trim()) { store.project.name = n.trim(); name.value = store.project.name; store.emit('project'); scheduleBuild(0); } };
  const openProject = (p: typeof store.project) => {
    store.project = p; store.built = {}; store.otf = null; store.bypassFx = false;
    store.emit('project:loaded'); store.emit('bypass'); name.value = p.name; markSaved(); scheduleBuild(0);
  };
  /**
   * Show a font that is not in My fonts (blank, the sample, one from a file).
   * It also takes over the slot for unsaved work, so a reload shows this font
   * and not whatever unsaved font was there before.
   */
  const openUnsaved = (p: typeof store.project) => { setCurrentId(null); openProject(p); saveLocal(p); };
  const reset = async () => {
    if (isDirty()) {
      const choice = confirm('Save the current font before resetting? Press OK to save, Cancel to discard.');
      if (choice) { const m = await save(); if (!m) return; }
    }
    await autoVersion('Before reset');
    openUnsaved(newProject('Untitled'));
    toast('Reset. Your saved fonts are in Font → My fonts.');
  };
  /** before the open font is replaced: unsaved work can be saved, and a version is kept either way */
  const leaveCurrent = async (why: string) => {
    if (isDirty() && Object.keys(store.project.glyphs).length) {
      if (confirm('Save the current font first? Press OK to save, Cancel to discard its changes.')) { const m = await save(); if (!m) return false; }
    }
    await autoVersion(why);
    return true;
  };
  /** a .json file becomes the open font, as a new unsaved one: the font that was open keeps its place in My fonts */
  const openJsonFile = async (f: File) => {
    let p: typeof store.project;
    try { p = await readProjectFile(f); } catch (e) { toast('Not a FontLab file: ' + (e as Error).message); return false; }
    if (!(await leaveCurrent('Before opening a file'))) return false;
    openUnsaved(p);
    toast(`Opened “${p.name}”. Font → Save keeps it in My fonts.`);
    return true;
  };
  const importJson = fileInput('.json,application/json', (f) => void openJsonFile(f));
  const showLibrary = () => openLibrary({ onOpen: (p) => openProject(p), onSaveCurrent: () => save(true) });
  Object.assign(fontActions, { openProject, openUnsaved, leaveCurrent, openJsonFile, openLibrary: showLibrary });

  // a reviewer sends back their copy of the .json: take only their notes, leave the letters alone
  const importNotes = fileInput('.json,application/json', async (f) => {
    try {
      const theirs = (await readProjectFile(f)).notes ?? [];
      const have = new Set((store.project.notes ?? []).map((n) => n.id));
      const fresh = theirs.filter((n) => !have.has(n.id));
      if (!theirs.length) { toast('That file has no review notes.'); return; }
      if (!fresh.length) { toast('You already have all the notes from that file.'); return; }
      store.update((p) => { p.notes = [...(p.notes ?? []), ...fresh]; }, 'glyph');
      store.emit('notes');
      toast(`Added ${fresh.length} review note${fresh.length === 1 ? '' : 's'}. See Check → Review notes.`, 4000);
    } catch (e) { toast('Not a FontLab file: ' + (e as Error).message); }
  });

  const fontItems: MenuItem[] = [
    { label: 'Save', icon: 'save', onClick: () => void save(false), hint: 'Save to this browser (Ctrl/Cmd+S)', testid: 'menu-save' },
    { label: 'Save as new…', icon: 'copy', onClick: () => void save(true) },
    { label: 'Start screen…', icon: 'grid', onClick: () => openStart(), hint: 'New font, sample font, open a file, recent fonts', testid: 'menu-start' },
    { label: 'My fonts…', icon: 'folder', onClick: showLibrary, testid: 'menu-library' },
    { label: 'Versions…', icon: 'layers', onClick: () => openVersions({
      onRestore: async (p) => { openProject(p); if (getCurrentId()) { await saveCurrent(store); markSaved(); } else saveLocal(store.project); },
      onBranch: async (p) => { const meta = await saveFont(p); setCurrentId(meta.id); openProject(p); toast(`Opened as new font “${meta.name}”`); },
    }), hint: 'Named snapshots: compare, go back, or branch off', testid: 'menu-versions' },
    { label: 'Export .json file', icon: 'download', onClick: () => downloadProject(store.project), hint: 'Move the font to another machine', separatorBefore: true, testid: 'menu-export-json' },
    { label: 'Import .json file', icon: 'upload', onClick: () => importJson.click(), testid: 'menu-import-json' },
    { label: 'Import review notes…', icon: 'upload', onClick: () => importNotes.click(), hint: 'Take only the pinned notes from a reviewer’s copy of this font', testid: 'menu-import-notes' },
    { label: 'Install FontLab…', icon: 'download', onClick: () => void installApp(), hint: 'Its own window and icon, works offline, updates itself', separatorBefore: true, testid: 'menu-install' },
    { label: 'Reset', icon: 'reset', onClick: () => void reset(), hint: 'Start a blank font (asks to save first)', danger: true, separatorBefore: true, testid: 'menu-reset' },
  ];
  const fontMenu = menu('Font', fontItems, { icon: 'type', testid: 'menu-font' });

  const exportItems: MenuItem[] = [
    { label: 'Font file (.otf)', icon: 'download', onClick: downloadOtf, hint: 'Install it anywhere', testid: 'menu-otf' },
    { label: 'TrueType font (.ttf)', icon: 'download', onClick: () => void downloadTtf(), hint: 'For apps that reject CFF fonts. The first use downloads a 12 MB converter.', testid: 'menu-ttf' },
    { label: 'Variable font…', icon: 'sliders', onClick: openVariableDialog, hint: 'Real axes you can animate in CSS', testid: 'menu-variable' },
    { label: 'Combine weights into a variable font…', icon: 'layers', onClick: openCombineDialog, hint: 'Turn Thin, Regular and Bold files of any family into one variable font', testid: 'menu-combine' },
    { label: 'Animation (GIF / video)…', icon: 'film', onClick: openAnimateDialog, testid: 'menu-animate' },
    { label: 'UFO source (.ufo.zip)', icon: 'folder', onClick: () => void downloadUfo(), hint: 'An editable source for Glyphs, FontLab 8, RoboFont or Fontra', separatorBefore: true, testid: 'menu-ufo' },
    { label: 'SVG glyphs (one group per letter)', icon: 'image', onClick: downloadSvgGlyphs, hint: 'Every letter as a separate vector group, for Illustrator or Figma', testid: 'menu-svg-glyphs' },
    { label: 'SVG specimen', icon: 'image', onClick: downloadSvgSpecimen, hint: 'A poster of your text as vector shapes', testid: 'menu-svg' },
    { label: 'Specimen site (.html)', icon: 'code', onClick: downloadSpecimenSite, hint: 'A one-page site for your font: hero, features, type tester, every glyph and a download button', testid: 'menu-html' },
  ];
  const exportMenu = menu('Export', exportItems, { icon: 'download', cls: 'cta', testid: 'menu-export' });

  // light or dark
  const themeBtn = iconButton('sun', 'Light or dark', () => { setTheme(getTheme() === 'dark' ? 'light' : 'dark'); }, { iconOnly: true, title: 'Switch between light and dark', testid: 'btn-theme' });
  const syncTheme = () => themeBtn.querySelector('.icon')!.replaceWith(icon(getTheme() === 'dark' ? 'sun' : 'moon'));
  syncTheme();
  store.subscribe((ev) => { if (ev === 'theme') syncTheme(); });

  const testerItem = { group: 'Font', label: 'Test: type with your font', icon: 'flask' as const, words: 'tester waterfall try', run: () => openTester() };
  provideCommands(() => [
    testerItem,
    { group: 'View', label: getTheme() === 'dark' ? 'Light theme' : 'Dark theme', icon: getTheme() === 'dark' ? 'sun' : 'moon', words: 'appearance colour mode', run: () => themeBtn.click() },
    { group: 'Font', label: 'Spacing and kerning', icon: 'text', words: 'space kern pairs', run: () => openSpacingDialog() },
    { group: 'Font', label: 'Mark uneven gaps', icon: 'gap', words: 'spacing kerning red pairs', run: () => window.dispatchEvent(new Event('fontlab:gaps')) },
    { group: 'Font', label: 'Paragraph test', icon: 'text', words: 'rag column text reading', run: () => openTester('paragraph') },
    { group: 'Font', label: 'Check the font', icon: 'check', words: 'problems issues errors', run: () => check.click() },
    ...[...fontItems.map((it) => ({ it, group: 'Font' })), ...exportItems.map((it) => ({ it, group: 'Export' }))].map(({ it, group }) => ({ group, label: it.label, icon: it.icon ?? 'type', words: it.hint, run: it.onClick })),
  ]);
  const check = checkButton();

  const bar = h('header', { class: 'topbar' },
    h('div', { class: 'namewrap' }, name, dirtyDot),
    focusBar(),
    h('div', { class: 'actions' },
      iconButton('search', 'Search', () => openPalette(), { cls: 'cmdkbtn', title: `Find any action, effect or letter (${SHORTCUT})`, testid: 'btn-cmdk' }),
      shareButton(),
      iconButton('text', 'Spacing', () => openSpacingDialog(), { title: 'Letter spacing and kerning: auto space, auto kern, edit pairs', testid: 'btn-spacing' }),
      check,
      iconButton('info', 'Intro', () => openStart(), { iconOnly: true, title: 'Start screen: how FontLab works, new font, recent fonts', testid: 'btn-intro' }),
      iconButton('flask', 'Test', () => openTester(), { title: 'Type with your font, waterfall, dark mode', testid: 'btn-test' }),
      fontMenu, themeBtn, exportMenu, importJson, importNotes),
  );
  bar.querySelector('.cmdkbtn')?.append(h('kbd', {}, SHORTCUT));
  store.subscribe((ev) => {
    if ((ev === 'project:loaded' || ev === 'project') && name.value !== store.project.name && document.activeElement !== name) name.value = store.project.name;
    if (ev === 'dirty' || ev === 'project' || ev === 'glyph' || ev === 'fx' || ev === 'charset') dirtyDot.classList.toggle('on', isDirty());
  });
  // autosave into the library slot that is open (debounced), plus Ctrl/Cmd+S
  let t: number | null = null;
  store.subscribe((ev) => {
    if (!(ev === 'project' || ev === 'glyph' || ev === 'fx' || ev === 'charset')) return;
    if (t) clearTimeout(t);
    t = window.setTimeout(async () => {
      if (isGuest()) return; // a shared font is the host's: guests keep a copy only if they ask
      if (getCurrentId()) { try { await saveCurrent(store); markSaved(); } catch { /* quota: user will see it on explicit save */ } }
      else saveLocal(store.project); // scratch slot so an unsaved font survives a reload
    }, 700);
  });
  window.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void save(false); } });
  // reopen the last font at start
  const cur = getCurrentId();
  const fontReady: Promise<void> = cur ? loadFont(cur).then((p) => { if (p) openProject(p); }).catch(() => undefined) : Promise.resolve();
  collabHooks.ready = () => fontReady;
  return bar;
}
