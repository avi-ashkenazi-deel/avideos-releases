import { h, svg, btn, avatar, getAuthor, setAuthor, modal, toast, md } from './ui.js';
import { renderLibrary } from './library.js';
import { renderReview } from './review.js';
import { renderCompare } from './compare.js';
import { renderStudio } from './studio.js';

const app = document.getElementById('app');
const bar = h('div.topbar');
const view = h('div', { style: { flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 } });
app.replaceChildren(bar, view); // replaces the "Loading ChopChop…" placeholder from index.html

const navigate = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };
// ---- the Mac app (window.videditorDesktop from desktop/preload.cjs): version, updates, videos folder.
// In a plain browser (developer copy) none of this shows.
const desk = window.videditorDesktop || null;
let appInfo = null; let upd = null;
const updateBtn = h('button.btn.sm.update-pill.hidden', { title: 'A new version of ChopChop' }, svg('download'), h('span.up-text', 'Update'));
updateBtn.addEventListener('click', () => showUpdate());
function paintUpdate(s) {
  upd = s; if (!s) return;
  const show = ['ready', 'downloading', 'available'].includes(s.status);
  updateBtn.classList.toggle('hidden', !show);
  updateBtn.classList.toggle('busy', s.status === 'downloading');
  updateBtn.querySelector('.up-text').textContent = s.status === 'ready' ? `Restart to update to ${s.ready?.version || s.version}` : s.status === 'downloading' ? `Downloading ${s.version} · ${Math.round((s.progress || 0) * 100)}%` : `Update to ${s.version}`;
}
if (desk) {
  desk.info().then((i) => { appInfo = i; }).catch(() => {});
  desk.update.get().then(paintUpdate).catch(() => {});
  desk.update.onState(paintUpdate);
} else fetch('/api/state').then((r) => r.json()).then((s) => { appInfo = { version: s.version, packaged: false }; }).catch(() => {});

// ---- hovering the name shows which copy this is: version, the build and when it was made, since when it has
// been running, and whether it is current.
const brandTip = h('span.brand-tip', { role: 'tooltip' });
const when = (iso) => { const d = new Date(iso); return iso && !isNaN(d) ? d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''; };
function paintBrandTip() {
  const version = build?.version || appInfo?.version;
  brandTip.replaceChildren(...[
    h('b', `ChopChop${version ? ' ' + version : ''}`),
    build?.commit ? h('span', `Build ${build.commit} · ${when(build.time)}`) : null,
    build?.started ? h('span', `Running since ${when(build.started)}`) : null,
    build?.state ? h('span.warn', BUILD_TEXT[build.state]) : build?.checked ? h('span.ok', 'Up to date') : null,
  ].filter(Boolean));
}
// ---- a copy run from a git checkout: say when it is out of date, instead of quietly showing old screens.
// restart = the folder was updated but the server still runs the old files; reload = this page is older than
// the folder; update = there is a newer ChopChop to pull.
let build = null; let pageCommit = null;
const BUILD_TEXT = { restart: 'Restart ChopChop to finish updating', reload: 'Reload to see the new version', update: 'Update available' };
async function checkBuild() {
  const b = await fetch('/api/build').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!b) return;
  if (!b.commit || desk) { build = b; return paintBrandTip(); } // the Mac app has its own updater: version and times only
  pageCommit ??= b.disk;
  build = { ...b, state: b.restart ? 'restart' : b.disk !== pageCommit ? 'reload' : b.update ? 'update' : null };
  updateBtn.classList.toggle('hidden', !build.state);
  if (build.state) updateBtn.querySelector('.up-text').textContent = BUILD_TEXT[build.state];
  paintBrandTip();
}
checkBuild();
if (!desk) { setInterval(checkBuild, 60000); window.addEventListener('focus', checkBuild); }
const steps = (...items) => h('ol.update-steps', ...items.map((it) => h('li', ...[it].flat())));
async function showBuild() {
  await checkBuild();
  if (!build?.commit) return toast('This copy cannot check for updates', 'err');
  if (build.state === 'reload') return location.reload();
  if (build.state === 'restart') return void modal('Restart ChopChop to finish updating', h('div', h('p', 'The files on this computer were updated, but ChopChop is still running the old ones.'), steps(['In the terminal where ChopChop runs, press ', h('span.kbd', 'Ctrl'), ' + ', h('span.kbd', 'C'), '.'], ['Start it again: ', h('code', 'node server.mjs'), ' (or ', h('code', 'chopchop'), ').'], 'Reload this page.')), { actions: [{ label: 'OK', cls: 'primary' }] });
  if (build.state === 'update') return void modal('A newer ChopChop is ready', h('div', steps(['In the terminal where ChopChop runs, press ', h('span.kbd', 'Ctrl'), ' + ', h('span.kbd', 'C'), '.'], ['Run ', h('code', 'git pull'), ' in ', h('code', build.dir), '.'], ['Start it again: ', h('code', 'node server.mjs'), '.'], 'Reload this page.'), h('p.small.muted', 'If you start it with the ', h('code', 'chopchop'), ' command, ', h('code', 'chopchop update'), ' does all of this. Your videos are not touched.')), { actions: [{ label: 'OK', cls: 'primary' }] });
  toast(`ChopChop is up to date (${build.commit}, ${build.date})`, 'ok');
}

async function showUpdate() {
  if (!desk) return showBuild();
  const s = upd || await desk.update.get();
  if (s.status === 'downloading') return toast(`Downloading ${s.version}… it will be ready in a moment`, 'ok');
  const notes = s.notes ? h('div.update-notes', md(String(s.notes).replace(/^•\s*/gm, '- '))) : null;
  if (s.status === 'ready') {
    if (await modal("What's new", h('div', h('p', `${s.current} → `, h('b', s.ready?.version || s.version)), notes, h('p.small.muted', 'ChopChop quits, updates and opens again. Your videos are not touched. If you keep working, it updates the next time you quit.')), { actions: [{ label: 'Later', value: false }, { label: 'Restart now', cls: 'primary', value: true }] })) desk.update.install();
    return;
  }
  if (s.status === 'available') {
    if (await modal(`ChopChop ${s.version} is available`, h('div', notes, h('p.small.muted', 'It downloads in the background; you can keep working.')), { actions: [{ label: 'Download', cls: 'primary', value: true }] })) { await desk.update.check(); toast('Downloading the update…', 'ok'); }
    return;
  }
  const r = await desk.update.check();
  if (!['available', 'downloading', 'ready'].includes(r.status)) toast(r.error ? `Could not check: ${r.error}` : `ChopChop ${r.current} is the newest version`, r.error ? 'err' : 'ok');
}

// Account: just the initials; the name and 'Change name' show when it opens.
function accountMenu(who) {
  const changeName = async () => { close(); const i = h('input.text', { value: who, maxlength: 60, placeholder: 'Your name' }); if (await modal('Your name', i, { actions: [{ label: 'Save', cls: 'primary' }] }) && i.value.trim()) { setAuthor(i.value.trim()); route(); } };
  const trigger = h('button.account', { title: who || 'Set your name', 'aria-label': 'Account', 'aria-haspopup': 'menu' }, avatar(who || '?'));
  const pop = h('div.menu.account-menu.hidden', { role: 'menu' });
  // Built on every open, so the version and update state are current.
  const fill = () => pop.replaceChildren(...[
    h('div.account-head', avatar(who || '?'), h('div', h('div.account-name', who || 'No name yet'), h('div.mi-hint', 'Shown on your notes and messages'))),
    h('div.menu-sep'),
    h('button.menu-item', { on: { click: changeName } }, svg('pen'), h('span.mi-text', h('span', who ? 'Change name' : 'Set your name'))),
    h('div.menu-sep'),
    h('button.menu-item', { on: { click: () => { close(); showUpdate(); } } }, svg('download'), h('span.mi-text', h('span', !desk ? (BUILD_TEXT[build?.state] || 'Check for updates') : upd?.status === 'ready' ? `Restart to update to ${upd.ready?.version}` : 'Check for updates'), h('span.mi-hint', `ChopChop ${appInfo?.version ? 'v' + appInfo.version : ''}${desk ? '' : build?.commit ? ` · ${build.commit} · ${build.date}` : ' · developer copy (git pull to update)'}`))),
    desk ? h('label.menu-item.check', h('input', { type: 'checkbox', checked: upd?.auto !== false, on: { change: async (e) => { try { paintUpdate(await desk.update.setAuto(e.target.checked)); toast(e.target.checked ? 'Updates download by themselves and install when you restart' : 'Auto-update off: you will see a notice instead', 'ok'); } catch (err) { toast(err.message, 'err'); } } } }), h('span.mi-text', h('span', 'Update automatically'), h('span.mi-hint', 'Downloads in the background'))) : null,
    desk ? h('button.menu-item', { on: { click: () => { close(); desk.openHome(); } } }, svg('folder'), h('span.mi-text', h('span', 'Open videos folder'), h('span.mi-hint', appInfo?.home || '~/ChopChop'))) : null,
  ].flat().filter(Boolean));
  const wrap = h('div.menuwrap.accountwrap', trigger, pop);
  const onDoc = (e) => { if (!wrap.contains(e.target)) close(); };
  function close() { pop.classList.add('hidden'); document.removeEventListener('pointerdown', onDoc); window.removeEventListener('blur', close); }
  trigger.addEventListener('click', () => { if (pop.classList.contains('hidden')) { fill(); pop.classList.remove('hidden'); setTimeout(() => document.addEventListener('pointerdown', onDoc), 0); window.addEventListener('blur', close); } else close(); });
  pop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); trigger.focus(); } });
  return wrap;
}
// Three zones: left = (back) + the icon + the file; centre = the Studio | Review switch; right = actions and account.
// The name "ChopChop" is written out only on the screen with all the videos; everywhere else the icon stands for it.
function topbar({ back = null, left = [], center = null, right = [] } = {}) {
  const who = getAuthor();
  bar.classList.toggle('home', !back);
  bar.replaceChildren(
    h('div.tb-left', [
      back ? btn('', { icon: 'back', cls: 'ghost icon tb-back', title: back.title, onClick: back.onClick }) : null,
      h('a.brand', { href: '#/', 'aria-label': 'ChopChop, all videos' }, h('img', { src: 'img/icon.png', alt: '', width: 28, height: 28, draggable: false }), back ? null : h('span.brand-name', 'ChopChop'), brandTip),
      left,
    ]),
    h('div.tb-center', center),
    h('div.tb-right', right, updateBtn, accountMenu(who)),
  );
}

// Remember project names from the list, so "Opening <name>…" shows the moment you click.
export const projectNames = new Map();
function loading(text) { view.replaceChildren(h('div.loading-screen', h('span.spinner'), h('span', text))); }
async function route() {
  view._cleanup?.(); view._cleanup = null;
  const [path, qs] = (location.hash || '#/').slice(1).split('?');
  const pid = (/^\/(?:studio|p)\/([^/]+)/.exec(path) || [])[1];
  loading(pid ? `Opening ${projectNames.get(pid) ? `“${projectNames.get(pid)}”` : 'video'}…` : 'Loading…');
  const q = new URLSearchParams(qs || '');
  const opening = { back: { title: 'All videos', onClick: () => navigate('#/') }, left: [h('span.muted', 'Loading…')] };
  try {
    let m;
    if ((m = /^\/studio\/([^/]+)$/.exec(path))) { topbar(opening); await renderStudio(view, { projectId: m[1], prompt: q.get('prompt'), navigate, topbar }); }
    else if ((m = /^\/p\/([^/]+)\/compare$/.exec(path))) await renderCompare(view, { projectId: m[1], a: q.get('a'), b: q.get('b'), navigate, topbar });
    else if ((m = /^\/p\/([^/]+)$/.exec(path))) { topbar(opening); await renderReview(view, { projectId: m[1], versionId: q.get('v'), navigate, topbar }); }
    else { topbar(); await renderLibrary(view, { navigate }); }
  } catch (e) {
    console.error(e); topbar();
    view.replaceChildren(h('div.empty', h('h2', 'Something went wrong'), h('p.muted', e.message), h('a', { href: '#/' }, 'Back to projects')));
  }
}
window.addEventListener('hashchange', route);
route();
