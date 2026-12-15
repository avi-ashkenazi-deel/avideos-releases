// Composition projects: a folder whose index.html is the video. This module
// detects a project, parses the composition into clips/tracks, tells which
// clips are on screen at a time, edits clip timing in place, and creates
// projects from templates. Regex-based on purpose: zero dependencies, and
// the format is plain data attributes on ordinary HTML tags.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { duckLevel } from './duck.mjs';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const TAG_RE = /<([a-zA-Z][\w-]*)\b([^>]*?)\/?>/g;
const ATTR_RE = /([\w:.-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

export function parseAttrs(src) {
  const out = {};
  for (const m of src.matchAll(ATTR_RE)) out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  return out;
}

export function detectProject(dir) {
  if (!dir) return { ok: false, reason: 'No folder given' };
  const abs = path.resolve(dir);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) return { ok: false, reason: 'Folder does not exist', dir: abs };
  const index = path.join(abs, 'index.html');
  const settings = path.join(abs, 'videditor.json');
  const hasIndex = fs.existsSync(index);
  const hasSettings = fs.existsSync(settings);
  let isComposition = false;
  if (hasIndex) isComposition = /data-composition-id=/.test(fs.readFileSync(index, 'utf8'));
  const ok = hasSettings || isComposition;
  const renders = path.join(abs, 'renders');
  const renderFiles = fs.existsSync(renders) ? fs.readdirSync(renders).filter((f) => /\.(mp4|mov|webm)$/i.test(f)).map((f) => path.join('renders', f)) : [];
  return { ok, dir: abs, hasIndex, hasSettings, isComposition, renderFiles, reason: ok ? null : 'No index.html with a data-composition-id root found' };
}

const num = (v) => (v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));

function textAfter(html, idx) {
  // crude: the text between this tag's '>' and the next '<'
  const start = html.indexOf('>', idx) + 1;
  const end = html.indexOf('<', start);
  const t = html.slice(start, end > 0 ? end : start).replace(/\s+/g, ' ').trim();
  return t.length > 120 ? t.slice(0, 117) + '…' : t;
}

// The first <source src> inside a <video>/<audio> that has no src of its own (the one a browser tries first).
function sourceChild(html, from, tag) {
  const chunk = html.slice(from, from + 4000);
  const end = chunk.search(new RegExp(`</${tag}\\b`, 'i')); if (end < 0) return null;
  const m = /<source\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(chunk.slice(0, end));
  return m ? (m[1] ?? m[2] ?? m[3]) : null;
}

/** Parse one composition HTML file. Returns { id, width, height, duration, fps, clips[] }. */
export function parseComposition(file, { offset = 0, depth = 0, maxDepth = 3, hostTrack = null } = {}) {
  const html = fs.readFileSync(file, 'utf8');
  const dir = path.dirname(file);
  const comp = { file, id: null, width: null, height: null, duration: null, fps: null, clips: [], loose: [] };
  for (const m of html.matchAll(TAG_RE)) {
    const tag = m[1].toLowerCase();
    if (tag === 'script' || tag === 'style') continue;
    const a = parseAttrs(m[2]);
    const isRoot = a['data-composition-id'] && !a['data-composition-src'];
    if (isRoot && comp.id === null) {
      comp.id = a['data-composition-id'];
      comp.width = num(a['data-width']); comp.height = num(a['data-height']);
      comp.duration = num(a['data-duration']); comp.fps = num(a['data-fps']);
      continue;
    }
    const isMedia = tag === 'video' || tag === 'audio';
    // <video data-start…><source src="a.mp4"></video> plays in the browser, so its file must be found here too.
    const src = a.src || (isMedia ? sourceChild(html, m.index + m[0].length, tag) : null);
    if (a['data-start'] === undefined) {
      // An <audio> without data-start is not on the timeline: it can play in the preview (autoplay), never in a render.
      if (tag === 'audio' && src && depth === 0) comp.loose.push({ tag, id: a.id || null, src });
      continue;
    }
    const start = num(a['data-start']);
    const clip = {
      id: a.id || null, tag, start: start === null ? null : start + offset, startExpr: start === null ? a['data-start'] : null,
      duration: num(a['data-duration']), track: hostTrack ?? num(a['data-track-index']),
      src: src || a['data-composition-src'] || null, text: /^(h[1-6]|p|span|div|li|button)$/.test(tag) ? textAfter(html, m.index) : '',
      compositionId: a['data-composition-id'] || null, depth, file: path.relative(process.cwd(), file), fileAbs: file,
      mediaStart: num(a['data-media-start'] ?? a['data-playback-start']) ?? 0, volume: num(a['data-volume']) ?? 1, fadeIn: Math.max(0, num(a['data-fade-in']) ?? 0), fadeOut: Math.max(0, num(a['data-fade-out']) ?? 0),
      muted: 'muted' in a, hasAudio: tag === 'audio' || (tag === 'video' && !('muted' in a)),
      // Auto-ducking: the level this clip falls to while other clips are heard (lib/duck.mjs), and the ids it listens to.
      duck: isMedia ? duckLevel(a['data-duck']) : null, duckUnder: isMedia && a['data-duck-under'] ? a['data-duck-under'].split(/[\s,]+/).map((x) => x.replace(/^#/, '')).filter(Boolean) : null,
    };
    if (clip.duration === null && (tag === 'img')) clip.duration = 3;
    comp.clips.push(clip);
    if (a['data-composition-src'] && depth < maxDepth && clip.start !== null) {
      const nested = path.resolve(dir, a['data-composition-src']);
      if (fs.existsSync(nested)) {
        try {
          const child = parseComposition(nested, { offset: clip.start, depth: depth + 1, maxDepth, hostTrack: clip.track });
          for (const c of child.clips) { c.parent = clip.compositionId; comp.clips.push(c); }
        } catch {}
      }
    }
  }
  if (comp.duration === null) {
    const ends = comp.clips.filter((c) => c.start !== null && c.duration !== null).map((c) => c.start + c.duration);
    if (ends.length) comp.duration = Math.max(...ends);
  }
  return comp;
}

export function parseProject(dir, entry = 'index.html') {
  const d = detectProject(dir);
  if (!d.ok) return null;
  const file = safePath(d.dir, entry || 'index.html'); if (!file || !fs.existsSync(file)) return null;
  const comp = parseComposition(file);
  comp.dir = d.dir; comp.entry = path.relative(d.dir, file);
  return comp;
}

/** Compositions in a project: index.html plus variants/*.html (each a full composition). */
export function listVariants(dir) {
  const out = [{ entry: 'index.html', name: 'Main' }];
  const vd = path.join(dir, 'variants');
  if (fs.existsSync(vd)) for (const f of fs.readdirSync(vd).filter((f) => /\.html?$/i.test(f)).sort()) out.push({ entry: `variants/${f}`, name: f.replace(/\.html?$/i, '').replace(/[-_]+/g, ' ') });
  return out.map((v) => { let title = null; try { const m = /<title>([^<]*)<\/title>/i.exec(fs.readFileSync(path.join(dir, v.entry), 'utf8')); title = m ? m[1].trim() : null; } catch {} return { ...v, title }; });
}
// Rename a composition: the name lives in its <title> (added if missing). The main composition can be named too.
export function renameVariant(dir, entry, name) {
  const abs = safePath(dir, entry); if (!abs || !fs.existsSync(abs)) return null;
  const clean = String(name || '').replace(/[<>]/g, '').trim().slice(0, 80); if (!clean) return null;
  let html = fs.readFileSync(abs, 'utf8');
  if (/<title>[^<]*<\/title>/i.test(html)) html = html.replace(/<title>[^<]*<\/title>/i, `<title>${clean}</title>`);
  else if (/<head[^>]*>/i.test(html)) html = html.replace(/<head[^>]*>/i, (m) => `${m}\n  <title>${clean}</title>`);
  else html = `<title>${clean}</title>\n` + html;
  fs.writeFileSync(abs, html);
  return clean;
}
export function createVariant(dir, name, from = 'index.html') {
  const src = safePath(dir, from); if (!src || !fs.existsSync(src)) return null;
  const slug = String(name || 'variant').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'variant';
  fs.mkdirSync(path.join(dir, 'variants'), { recursive: true });
  let file = path.join(dir, 'variants', `${slug}.html`); let n = 2; while (fs.existsSync(file)) file = path.join(dir, 'variants', `${slug}-${n++}.html`);
  let html = fs.readFileSync(src, 'utf8');
  // variants live one folder down: make root-relative references work from there
  if (path.dirname(src) === dir) html = html.replace(/(href|src)=(["'])(?!https?:|\/|data:|#|\.\.\/)([^"']+)\2/g, '$1=$2../$3$2');
  // the variant's display name lives in its <title>
  const title = String(name || slug).replace(/[<>&]/g, '');
  html = /<title>[^<]*<\/title>/i.test(html) ? html.replace(/<title>[^<]*<\/title>/i, `<title>${title}</title>`) : html.replace(/<head[^>]*>/i, (m) => `${m}\n<title>${title}</title>`);
  fs.writeFileSync(file, html);
  return path.relative(dir, file);
}

/** History: snapshots of a composition file under .history/, newest first. */
export function snapshot(dir, entry, label = '', by = 'you') {
  const src = safePath(dir, entry); if (!src || !fs.existsSync(src)) return null;
  const hd = path.join(dir, '.history'); fs.mkdirSync(hd, { recursive: true });
  const content = fs.readFileSync(src);
  const last = listHistory(dir, entry)[0];
  if (last && fs.existsSync(path.join(dir, last.file)) && fs.readFileSync(path.join(dir, last.file)).equals(content)) return last; // unchanged: no duplicate
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = `${stamp}__${entry.replace(/[\/\\]/g, '~')}__${by}__${String(label).replace(/[^\w .#-]+/g, '').slice(0, 40)}.html`;
  fs.writeFileSync(path.join(hd, name), content);
  const all = listHistory(dir, entry); for (const h of all.slice(120)) { try { fs.unlinkSync(path.join(dir, h.file)); } catch {} }
  return { file: `.history/${name}`, at: new Date().toISOString(), entry, by, label };
}
export function listHistory(dir, entry = null) {
  const hd = path.join(dir, '.history'); if (!fs.existsSync(hd)) return [];
  return fs.readdirSync(hd).filter((f) => f.endsWith('.html')).map((f) => {
    const m = /^(.+?)__(.+?)__(.+?)__(.*)\.html$/.exec(f); if (!m) return null;
    const at = m[1].replace(/^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, '$1T$2:$3:$4.$5Z');
    return { file: `.history/${f}`, at, entry: m[2].replace(/~/g, '/'), by: m[3], label: m[4], size: fs.statSync(path.join(hd, f)).size };
  }).filter(Boolean).filter((h) => !entry || h.entry === entry).sort((a, b) => b.at.localeCompare(a.at));
}
export function restoreSnapshot(dir, file, entry) {
  const src = safePath(dir, file); const dest = safePath(dir, entry); if (!src || !dest || !fs.existsSync(src)) return false;
  snapshot(dir, entry, 'before restore', 'you');
  fs.copyFileSync(src, dest); return true;
}

/** Clips visible at time t (seconds), topmost track first. */
export function clipsAt(comp, t) {
  if (!comp) return [];
  return comp.clips
    .filter((c) => c.start !== null && t >= c.start - 1e-6 && (c.duration === null || t < c.start + c.duration + 1e-6))
    .sort((a, b) => (b.track ?? 0) - (a.track ?? 0) || a.depth - b.depth);
}

export function describeClip(c) {
  const name = c.id ? `#${c.id}` : c.compositionId ? `composition "${c.compositionId}"` : `<${c.tag}>`;
  const range = c.start === null ? `start ${c.startExpr}` : `${fmt(c.start)}–${c.duration === null ? '?' : fmt(c.start + c.duration)}`;
  const extra = [c.text ? `“${c.text}”` : null, c.src ? c.src : null, c.track !== null && c.track !== undefined ? `track ${c.track}` : null, c.depth ? `in ${c.parent}` : null].filter(Boolean).join(', ');
  return `${name} (${c.tag}, ${range}${extra ? '; ' + extra : ''})`;
}

export function fmt(s) {
  if (s === null || s === undefined || !Number.isFinite(s)) return '–';
  const m = Math.floor(s / 60); const sec = s - m * 60;
  return `${m}:${sec.toFixed(2).padStart(5, '0')}`;
}

/** List project files (text-ish, small) for the Context panel. */
export function listFiles(dir, { max = 400 } = {}) {
  const out = [];
  const skip = new Set(['node_modules', '.git', 'renders', '.cache', '.history', '.analysis']);
  const walk = (d, rel) => {
    if (out.length >= max) return;
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.')) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!skip.has(e.name)) walk(path.join(d, e.name), r); continue; }
      let size = 0; try { size = fs.statSync(path.join(d, e.name)).size; } catch {}
      out.push({ path: r, size, text: /\.(html?|css|js|mjs|ts|json|md|txt|svg|csv|yml|yaml)$/i.test(e.name) });
      if (out.length >= max) return;
    }
  };
  walk(dir, '');
  return out;
}

/** Edit a clip's timing/track attributes in index.html by element id. Returns the new attrs or null. */
export function updateClip(dir, id, patch, entry = 'index.html') {
  const file = safePath(dir, entry); if (!file || !fs.existsSync(file)) return null;
  let html = fs.readFileSync(file, 'utf8');
  const re = new RegExp(`<([a-zA-Z][\\w-]*)\\b([^>]*?\\bid=["']${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^>]*?)(/?)>`);
  const m = re.exec(html);
  if (!m) return null;
  let attrs = m[2];
  const set = (name, value) => {
    if (value === null || value === undefined) return;
    const v = typeof value === 'number' ? String(Math.round(value * 1000) / 1000) : String(value);
    const ar = new RegExp(`(\\s${name}=)(["'])[^"']*\\2`);
    attrs = ar.test(attrs) ? attrs.replace(ar, `$1"${v}"`) : `${attrs} ${name}="${v}"`;
  };
  if ('start' in patch) set('data-start', Math.max(0, patch.start));
  if ('duration' in patch) set('data-duration', Math.max(0.04, patch.duration));
  if ('track' in patch) set('data-track-index', patch.track);
  if ('mediaStart' in patch) set('data-media-start', Math.max(0, patch.mediaStart)); // trimming the front of footage keeps what is left in place
  if ('volume' in patch) set('data-volume', Math.max(0, Math.min(1, patch.volume)));
  // A fade of 0 seconds is no fade: the attribute goes away instead of staying as data-fade-in="0".
  for (const [key, name] of [['fadeIn', 'data-fade-in'], ['fadeOut', 'data-fade-out']]) if (key in patch) { if (patch[key] > 0) set(name, patch[key]); else attrs = attrs.replace(new RegExp(`\\s${name}=(["'])[^"']*\\1`), ''); }
  // Ducking: a level from 0 up to 1 sets data-duck; anything else (null, 1) takes it away, written with a value or bare.
  if ('duck' in patch) { attrs = attrs.replace(/\sdata-duck(=(["'])[^"']*\2)?(?=[\s/]|$)/, ''); if (typeof patch.duck === 'number' && patch.duck >= 0 && patch.duck < 1) set('data-duck', patch.duck); }
  html = html.slice(0, m.index) + `<${m[1]}${attrs}${m[3]}>` + html.slice(m.index + m[0].length);
  fs.writeFileSync(file, html);
  return parseAttrs(attrs);
}

/** Set attributes on the root composition element (e.g. data-duration). */
export function updateRoot(dir, patch, entry = 'index.html') {
  const file = safePath(dir, entry); if (!file || !fs.existsSync(file)) return null;
  let html = fs.readFileSync(file, 'utf8');
  const m = /<([a-zA-Z][\w-]*)\b([^>]*?\bdata-composition-id=["'][^"']*["'][^>]*?)(\/?)>/.exec(html);
  if (!m) return null;
  let attrs = m[2];
  for (const [name, value] of Object.entries(patch)) {
    if (value === null || value === undefined) continue;
    const v = typeof value === 'number' ? String(Math.round(value * 1000) / 1000) : String(value);
    const ar = new RegExp(`(\\s${name}=)(["'])[^"']*\\2`);
    attrs = ar.test(attrs) ? attrs.replace(ar, `$1"${v}"`) : `${attrs} ${name}="${v}"`;
  }
  html = html.slice(0, m.index) + `<${m[1]}${attrs}${m[3]}>` + html.slice(m.index + m[0].length);
  fs.writeFileSync(file, html);
  return parseAttrs(attrs);
}

/** Create a new project folder from a template. Returns the absolute dir. */
export function createProject(name, { template = 'blank', base = path.join(ROOT, 'projects'), width = 1280, height = 720, fps = 30, brand = null } = {}) {
  const slug = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'video';
  fs.mkdirSync(base, { recursive: true });
  let dir = path.join(base, slug); let n = 2;
  while (fs.existsSync(dir)) dir = path.join(base, `${slug}-${n++}`);
  const tpl = path.join(ROOT, 'templates', fs.existsSync(path.join(ROOT, 'templates', template)) ? template : 'blank');
  fs.cpSync(tpl, dir, { recursive: true });
  writeBrand(dir, brand || readBrand(dir) || {});
  for (const sub of ['assets', 'renders']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  const index = path.join(dir, 'index.html');
  if (fs.existsSync(index)) {
    let html = fs.readFileSync(index, 'utf8');
    html = html.replace(/\{\{title\}\}/g, name).replace(/\{\{id\}\}/g, slug).replace(/\{\{width\}\}/g, String(width)).replace(/\{\{height\}\}/g, String(height)).replace(/\{\{fps\}\}/g, String(fps));
    fs.writeFileSync(index, html);
  }
  const brief = path.join(dir, 'BRIEF.md');
  if (fs.existsSync(brief)) fs.writeFileSync(brief, fs.readFileSync(brief, 'utf8').replace(/\{\{title\}\}/g, name));
  return dir;
}

/** Resolve a media src used in a composition to an absolute path. `library/…` points into the linked asset folder. */
export function resolveSrc(projectDir, assetsDir, src, fromFile = null) {
  if (!src || /^(https?:|data:|blob:)/i.test(src)) return null;
  const at = (clean) => {
    if (/^\/?library\//.test(clean)) return assetsDir ? path.resolve(assetsDir, clean.replace(/^\/?library\//, '')) : null;
    if (clean.startsWith('/')) return path.resolve(projectDir, '.' + clean);
    return path.resolve(fromFile ? path.dirname(fromFile) : projectDir, clean);
  };
  const clean = src.replace(/[?#].*$/, '');
  const file = at(clean);
  if (!file || fs.existsSync(file)) return file;
  // A src is a web address as written in HTML: "my%20clip.mp4" and "Tom &amp; Jerry.mp4" are the files
  // "my clip.mp4" and "Tom & Jerry.mp4". The browser plays those, so the render must find them too.
  const plain = src.replace(/&amp;/g, '&').replace(/&#0*39;|&apos;/g, "'").replace(/[?#].*$/, '');
  for (const name of [plain, (() => { try { return decodeURIComponent(plain); } catch { return null; } })()]) {
    if (!name || name === clean) continue;
    const f = at(name); if (f && fs.existsSync(f)) return f;
  }
  return file;
}

export const DEFAULT_BRAND = { name: '', colors: { primary: '#ffd166', background: '#101218', text: '#ffffff', muted: '#aeb4c2', accent: '#7cc4ff' }, font: { family: '-apple-system, Inter, Helvetica, Arial, sans-serif', url: '' }, logo: '', notes: '' };
export function brandCss(brand) {
  const b = { ...DEFAULT_BRAND, ...brand, colors: { ...DEFAULT_BRAND.colors, ...(brand?.colors || {}) }, font: { ...DEFAULT_BRAND.font, ...(brand?.font || {}) } };
  return `/* generated from brand.json; edit brand.json or the Brand panel, not this file */\n${b.font.url ? `@import url("${b.font.url}");\n` : ''}:root {\n  --brand-primary: ${b.colors.primary};\n  --brand-background: ${b.colors.background};\n  --brand-text: ${b.colors.text};\n  --brand-muted: ${b.colors.muted};\n  --brand-accent: ${b.colors.accent};\n  --brand-font: ${b.font.family};\n  --brand-logo: ${b.logo ? `url("${b.logo}")` : 'none'};\n}\n`;
}
export function writeBrand(dir, brand) {
  const b = { ...DEFAULT_BRAND, ...brand, colors: { ...DEFAULT_BRAND.colors, ...(brand?.colors || {}) }, font: { ...DEFAULT_BRAND.font, ...(brand?.font || {}) } };
  fs.writeFileSync(path.join(dir, 'brand.json'), JSON.stringify(b, null, 2));
  fs.writeFileSync(path.join(dir, 'brand.css'), brandCss(b));
  return b;
}
export function readBrand(dir) { try { return { ...DEFAULT_BRAND, ...JSON.parse(fs.readFileSync(path.join(dir, 'brand.json'), 'utf8')) }; } catch { return null; } }

/** Insert a clip element into index.html right after the root composition's opening tag. */
export function insertClipHtml(dir, html, entry = 'index.html') {
  const file = safePath(dir, entry); if (!file || !fs.existsSync(file)) return false;
  let src = fs.readFileSync(file, 'utf8');
  const m = /<([a-zA-Z][\w-]*)\b[^>]*?\bdata-composition-id=["'][^"']*["'][^>]*>/.exec(src);
  if (!m) return false;
  const at = m.index + m[0].length;
  src = src.slice(0, at) + '\n  ' + html.trim() + src.slice(at);
  fs.writeFileSync(file, src);
  return true;
}

// ---------- cutting and removing clips by hand (the scissors in Studio)
const VOID_TAGS = new Set(['img', 'source', 'br', 'hr', 'input', 'meta', 'link', 'track', 'wbr', 'area', 'base', 'col', 'embed', 'param']);
const escRe = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const attrRe = (name) => new RegExp(`\\s${name}(\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s"'>]+))?(?=[\\s/]|$)`);
const withAttr = (attrs, name, value) => { const v = typeof value === 'number' ? String(Math.round(value * 1000) / 1000) : String(value); const re = attrRe(name); return re.test(attrs) ? attrs.replace(re, ` ${name}="${v}"`) : `${attrs} ${name}="${v}"`; };
const withoutAttr = (attrs, name) => attrs.replace(attrRe(name), '');

/** Where the element with this id sits in the file: its opening tag, and the whole element up to its closing tag. */
function findElement(html, id) {
  const m = new RegExp(`<([a-zA-Z][\\w-]*)\\b([^>]*?(?<![\\w-])id\\s*=\\s*(["'])${escRe(id)}\\3[^>]*?)(/?)>`).exec(html);
  if (!m) return null;
  const tag = m[1].toLowerCase(); const openEnd = m.index + m[0].length;
  const el = { tag, name: m[1], attrs: m[2], slash: m[4], index: m.index, openEnd, end: openEnd };
  if (VOID_TAGS.has(tag)) return el;
  const re = new RegExp(`<(/?)${escRe(m[1])}\\b[^>]*>`, 'gi'); re.lastIndex = openEnd; let depth = 1, t;
  while ((t = re.exec(html))) { if (t[1]) { if (--depth === 0) return { ...el, end: t.index + t[0].length }; } else if (!t[0].endsWith('/>')) depth++; }
  return m[4] ? el : null; // written as <audio … />: nothing to close
}

// A piece cut from a clip looks like the clip: every CSS rule written for #id names the new piece too.
function shareStyles(html, id, newId) {
  const hit = new RegExp(`#${escRe(id)}(?![\\w-])`); const all = new RegExp(hit.source, 'g');
  const bare = (sel) => sel.replace(/\/\*[\s\S]*?\*\//g, ''); // without comments
  const positive = (sel) => bare(sel).replace(/:not\((?:[^()]|\([^()]*\))*\)/g, ''); // without what it leaves out
  const both = (prelude) => {
    // A rule that leaves the clip out (:not(#id)) leaves the new piece out as well.
    prelude = prelude.replace(new RegExp(`:not\\(\\s*#${escRe(id)}\\s*\\)`, 'g'), (m) => `${m}:not(#${newId})`);
    const parts = []; let depth = 0, from = 0;
    for (let i = 0; i < prelude.length; i++) { const ch = prelude[i]; if (ch === '(' || ch === '[') depth++; else if (ch === ')' || ch === ']') depth--; else if (ch === ',' && depth === 0) { parts.push(prelude.slice(from, i)); from = i + 1; } }
    parts.push(prelude.slice(from));
    return parts.map((p, i) => (hit.test(positive(p)) ? `${p.replace(/\s+$/, '')}, ${bare(p).trim().replace(all, '#' + newId)}${i === parts.length - 1 ? ' ' : ''}` : p)).join(',');
  };
  return html.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (whole, open, css, close) => {
    if (!hit.test(css)) return whole;
    let out = '', last = 0; // last: where the text since the previous { } or ; begins (a rule's selectors, when a { follows)
    for (let i = 0; i < css.length; i++) {
      const ch = css[i];
      if (ch === '/' && css[i + 1] === '*') { const e = css.indexOf('*/', i + 2); i = e < 0 ? css.length : e + 1; continue; }
      if (ch === '"' || ch === "'") { let j = i + 1; while (j < css.length && css[j] !== ch) j += css[j] === '\\' ? 2 : 1; i = j; continue; }
      if (ch === '{') { const prelude = css.slice(last, i); out += /^\s*@/.test(bare(prelude)) || !hit.test(bare(prelude)) ? prelude : both(prelude); out += '{'; last = i + 1; }
      else if (ch === '}' || ch === ';') { out += css.slice(last, i + 1); last = i + 1; }
    }
    return open + out + css.slice(last) + close;
  });
}
// Other places that name the clip by id and are not changed by a cut: scripts in the page, and style sheets beside it.
function idNotes(html, dir, id, newId) {
  const notes = []; const named = new RegExp(`(?:#|["'\\x60])${escRe(id)}(?![\\w-])`);
  if ([...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].some((m) => named.test(m[1]))) notes.push(`A script in the page names #${id}. If it moves or changes that clip, #${newId} is not covered: ask the agent to include it.`);
  for (const m of html.matchAll(/<link\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/gi)) {
    const href = m[1] ?? m[2]; if (!/\.css(\?|$)/i.test(href) || /^([a-z]+:)?\/\//i.test(href)) continue;
    const abs = safePath(dir, href.split('?')[0]); try { if (abs && new RegExp(`#${escRe(id)}(?![\\w-])`).test(fs.readFileSync(abs, 'utf8'))) notes.push(`${href} styles #${id}. Those rules do not cover #${newId}: ask the agent to include it.`); } catch {}
  }
  return notes;
}
const duckUnderRe = /(\sdata-duck-under\s*=\s*)(["'])([^"']*)\2/g;

/**
 * Cut a clip of footage, sound or a picture in two at composition time `at`. The first piece keeps the id and ends
 * at the cut; the second is a copy right after it in the file, with a new id, that starts at the cut and plays the
 * file from where the first piece stops. Nothing is heard or seen differently until a piece is moved.
 * Returns { id, newId, at, notes } or { error }.
 */
export function splitClip(dir, id, at, entry = 'index.html', { seconds = null } = {}) {
  const file = safePath(dir, entry); if (!file || !fs.existsSync(file)) return { error: `No ${entry} in this project` };
  const comp = parseComposition(file, { maxDepth: 0 });
  const c = comp.clips.find((x) => x.id === id);
  if (!c) return { error: `No clip with id ${id} in ${entry}` };
  if (!['video', 'audio', 'img'].includes(c.tag)) return { error: `#${id} is a <${c.tag}>. The scissors cut footage, sound and pictures. Ask the agent to split a graphic.` };
  if (c.start === null) return { error: `#${id} has no fixed start time, so it cannot be cut by hand` };
  let html = fs.readFileSync(file, 'utf8'); const el = findElement(html, id);
  if (!el) return { error: `Could not find where #${id} ends in ${entry}` };
  const frame = 1 / (comp.fps || 30); const t = Math.round(Number(at) * 1000) / 1000;
  // A clip without data-duration runs to the end of its file or of the video, whichever comes first.
  const inFile = seconds ? c.start + seconds - c.mediaStart : Infinity;
  const end = c.duration !== null ? c.start + c.duration : Math.min(comp.duration ?? Infinity, inFile);
  // The timeline draws such a clip to the end of the video, so a click can land after its file is over.
  if (c.duration === null && Number.isFinite(inFile) && inFile < (comp.duration ?? Infinity) && t > inFile - frame + 1e-6) return { error: `Nothing to cut there: #${id} is over at ${fmt(inFile)}, where its file ends` };
  if (!Number.isFinite(t) || t < c.start + frame - 1e-6 || t > end - frame + 1e-6) return { error: `The cut has to be inside #${id}, at least one frame from each end` };
  const ids = new Set([...html.matchAll(/(?<![\w-])id\s*=\s*(["'])([^"']*)\1/g)].map((m) => m[2]));
  // music → music-2; a piece of an earlier cut (music-2, with music still there) → music-3.
  const piece = /^(.+)-(\d+)$/.exec(id); const base = piece && ids.has(piece[1]) ? piece[1] : id;
  let n = 2; while (ids.has(`${base}-${n}`)) n++; const newId = `${base}-${n}`;
  const media = c.tag !== 'img';
  // The fade-in stays at the start of the first piece and the fade-out goes with the end of the second.
  const first = withoutAttr(withAttr(el.attrs, 'data-duration', t - c.start), 'data-fade-out');
  let second = withAttr(el.attrs.replace(new RegExp(`((?<![\\w-])id\\s*=\\s*)(["'])${escRe(id)}\\2`), `$1"${newId}"`), 'data-start', t);
  second = c.duration !== null ? withAttr(second, 'data-duration', end - t) : withoutAttr(second, 'data-duration');
  if (media) second = withoutAttr(withAttr(withoutAttr(second, 'data-playback-start'), 'data-media-start', c.mediaStart + (t - c.start)), 'data-fade-in');
  const indent = /(?:^|\n)([ \t]*)$/.exec(html.slice(0, el.index))?.[1] ?? '';
  const copy = `<${el.name}${second}${el.slash}>` + html.slice(el.openEnd, el.end);
  html = html.slice(0, el.index) + `<${el.name}${first}${el.slash}>` + html.slice(el.openEnd, el.end) + '\n' + indent + copy + html.slice(el.end);
  // Clips that go down under this one (data-duck-under) go down under the new piece as well.
  html = html.replace(duckUnderRe, (whole, pre, q, list) => { const names = list.split(/[\s,]+/).filter(Boolean); return names.some((x) => x.replace(/^#/, '') === id) && !names.some((x) => x.replace(/^#/, '') === newId) ? `${pre}${q}${names.join(' ')} ${newId}${q}` : whole; });
  html = shareStyles(html, id, newId);
  fs.writeFileSync(file, html);
  return { id, newId, at: t, notes: idNotes(html, dir, id, newId) };
}

/** Take a clip out of the composition file: the whole element with this id. Returns { id, tag } or { error }. */
/**
 * Moves several clips by the same amount, in one write: `by` seconds, negative for earlier. This is what closing a gap
 * does to the clips after it. Nothing is written unless every clip can move.
 */
export function shiftClips(dir, ids, by, entry = 'index.html') {
  const file = safePath(dir, entry); if (!file || !fs.existsSync(file)) return { error: `No ${entry} in this project` };
  const clips = parseComposition(file, { maxDepth: 0 }).clips; const moved = [];
  for (const id of [...new Set(ids)]) {
    const c = clips.find((x) => x.id === id); if (!c || c.start === null) return { error: `No clip with id ${id} in ${entry}` };
    const start = Math.round((c.start + by) * 1000) / 1000;
    if (start < 0) return { error: `#${id} would start before 0:00` };
    moved.push({ id, start });
  }
  let html = fs.readFileSync(file, 'utf8');
  for (const mv of moved) {
    const el = findElement(html, mv.id); if (!el) return { error: `Could not find #${mv.id} in ${entry}` };
    html = html.slice(0, el.index) + `<${el.name}${withAttr(el.attrs, 'data-start', mv.start)}${el.slash}>` + html.slice(el.openEnd);
  }
  fs.writeFileSync(file, html);
  return { moved, by };
}
export function removeClip(dir, id, entry = 'index.html') {
  const file = safePath(dir, entry); if (!file || !fs.existsSync(file)) return { error: `No ${entry} in this project` };
  const c = parseComposition(file, { maxDepth: 0 }).clips.find((x) => x.id === id);
  if (!c) return { error: `No clip with id ${id} in ${entry}` };
  let html = fs.readFileSync(file, 'utf8'); const el = findElement(html, id);
  if (!el) return { error: `Could not find where #${id} ends in ${entry}. Remove it in Files, or ask the agent.` };
  let a = el.index, b = el.end; // a clip alone on its lines takes those lines with it
  const before = /(?:^|\n)([ \t]*)$/.exec(html.slice(0, a)); const after = /^[ \t]*(\r?\n|$)/.exec(html.slice(b));
  if (before && after) { a -= before[1].length; b += after[0].length; }
  html = html.slice(0, a) + html.slice(b);
  // Lists of clips to go down under lose this id, unless it is the only one (an empty list would mean "every clip").
  html = html.replace(duckUnderRe, (whole, pre, q, list) => { const names = list.split(/[\s,]+/).filter(Boolean); const left = names.filter((x) => x.replace(/^#/, '') !== id); return left.length && left.length < names.length ? `${pre}${q}${left.join(' ')}${q}` : whole; });
  fs.writeFileSync(file, html);
  return { id, tag: c.tag };
}

/** Resolve a project-relative path safely. Returns null when it escapes the project. */
export function safePath(dir, rel) {
  const abs = path.resolve(dir, rel || '');
  return abs === dir || abs.startsWith(dir + path.sep) ? abs : null;
}
