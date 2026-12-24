import { store } from './state';
import { loadLocal } from '../project/storage';
import { headerBar, markSaved } from './panels/exportPanel';
import { seedsPanel, drawUi } from './panels/seeds';
import { mountMobile } from './mobile';
import { gridPanel } from './panels/grid';
import { effectsPanel } from './panels/effects';
import { previewPanel } from './panels/preview';
import { scheduleBuild } from './buildClient';
import { h } from './dom';
import { migrateLegacyAutosave, getCurrentId, setCurrentId } from '../project/library';
import { maybeShowStart } from './panels/start';
import { moveVersions, SCRATCH } from '../project/versions';
import { openJoinDialog } from './panels/shareDialog';
import { loadConfig } from './config';
import { resumeSession } from './collab';

export async function mountApp(root: HTMLElement): Promise<void> {
  void loadConfig(); // optional fontlab.config.json next to index.html
  (window as unknown as { __fontlab: typeof store }).__fontlab = store; // debugging / e2e handle
  // one-time: move the old single autosave into the library
  try {
    const legacy = await migrateLegacyAutosave();
    if (legacy && !getCurrentId()) setCurrentId(legacy.id);
    // the unsaved font just became a library font: its versions follow it
    if (legacy) await moveVersions(SCRATCH, legacy.id).catch(() => undefined);
  } catch { /* ignore */ }
  if (!getCurrentId()) { const saved = loadLocal(); if (saved) store.project = saved; }
  const header = headerBar(), seeds = seedsPanel(), grid = gridPanel((ch) => { store.selected = ch; store.emit('select'); });
  const effects = effectsPanel(), preview = previewPanel();
  // letters on the left, the canvas with the live preview in the middle, effects on the right
  root.replaceChildren(header, h('main', { class: 'layout' },
    h('div', { class: 'left' }, grid, drawUi?.letterTools), h('div', { class: 'center' }, seeds, preview), h('div', { class: 'right' }, effects)));
  // on a phone the same pieces are laid out as one screen with sheets
  if (drawUi) mountMobile(root, { header, seeds, grid, effects, preview }, drawUi);
  store.emit('project:loaded');
  markSaved();
  scheduleBuild(0);
  // nothing on the canvas yet: the start screen (new, sample, open a file, recent fonts)
  const params = new URLSearchParams(location.search);
  const room = params.get('join');
  if (room && /^[A-Za-z0-9_-]{4,40}$/.test(room)) { setTimeout(() => openJoinDialog(room, params.get('via') === 'local' ? 'local' : 'peer'), 500); return; }
  // a reload keeps the session of this tab going (the host keeps the same link)
  const resumed = await loadConfig().then(() => resumeSession()).catch(() => null);
  if (resumed) return;
  setTimeout(() => void maybeShowStart(), 400);
}
