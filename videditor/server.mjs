#!/usr/bin/env node
// ChopChop server: static UI + JSON API + media. Zero dependencies.
//   node videditor/server.mjs            → http://localhost:8787
// Env: VIDEDITOR_PORT, VIDEDITOR_HOME (default ~/ChopChop; a checkout with data/ keeps using it), VIDEDITOR_DATA, VIDEDITOR_NO_DEMO=1
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './lib/store.mjs';
import { detectProject, parseProject, clipsAt, describeClip, listFiles, updateClip, splitClip, removeClip, shiftClips, updateRoot, createProject, safePath, resolveSrc, readBrand, writeBrand, insertClipHtml, listVariants, createVariant, renameVariant, snapshot, listHistory, restoreSnapshot } from './lib/composition.mjs';
import { scanMedia, analyzeFile, writeManifest, loadManifest, analysisDirFor, kindOf, probeMedia, contactSheet, ANALYSIS_VERSION } from './lib/analyze.mjs';
import { hasFfmpeg, probe, hasSound, poster, frameAt, listEncoders } from './lib/media.mjs';
import { availableFormats, DEFAULT_FORMAT } from './lib/formats.mjs';
import { buildPrompt } from './lib/prompt.mjs';
import { renderProject, loadPlaywright, captureFrame, soundPlan, silentReason, footageAsks, soundShape } from './lib/render.mjs';
import { duckPlan } from './lib/duck.mjs';
import { ensureProxy, proxyReason, isVideoFile, ensureRenderProxy } from './lib/proxy.mjs';
import { engineInfo, transcribeFile, readCached, writeCached, mapToComposition, fileMarkdown, compositionMarkdown } from './lib/transcribe.mjs';
import { readVisuals, makeStrip, makeWave } from './lib/visuals.mjs';
import { revealFile } from './lib/reveal.mjs';
import { ensureSfxKit, sfxCatalog, sfxNames, sfxRel } from './lib/sfx.mjs';
import { runAgent, AGENTS, isAgent, pickAgent, systemPrompt, diagnose, connectors } from './lib/agent.mjs';
import { trackBuild } from './lib/build.mjs';
import { writeReference, loadReference, writeRemake, lookPrompt, shotPrompt, finishPrompt, shotFile, shotIsBuilt, clock, referenceProblem, referenceCopy, REF_DIR, LOOK_FILE } from './lib/reference.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
// A failed background job must never take the whole app down: log it and keep serving.
process.on('unhandledRejection', (e) => console.error(`[videditor] unhandled error: ${e?.stack || e}`));
const PORT = Number(process.env.VIDEDITOR_PORT || process.env.PORT || 8787);
import { DATA, PROJECTS, HOME, PACKAGED, LOGS, appVersion } from './lib/paths.mjs';
import { sendStream, byteRange, PART } from './lib/send.mjs';
const store = new Store(DATA);
const FFMPEG = hasFfmpeg();
const PROXIES = path.join(DATA, 'proxies'); // browser-safe copies of footage Chrome cannot decode
// Serve a media file, swapping in its browser-safe proxy when the original's codec does not play in Chrome.
// The preview gets footage a part at a time (lib/send.mjs), so that its videos cannot hold every connection the
// browser has to this server. A render is answered as before: its pages are named ...&render=1, and the browser
// sends that address along with each request for their footage.
async function serveMedia(req, res, file, url = null) {
  if (FFMPEG && url?.searchParams.get('vdrender') === '1' && isVideoFile(file) && fs.existsSync(file)) {
    const q = url.searchParams; const px = await ensureRenderProxy(PROXIES, file, { fps: q.get('fps'), w: q.get('w'), h: q.get('h'), zoom: q.get('zoom'), keep: q.get('keep') === '1' }, { onLog: (t) => console.log(`[proxy] ${t}`) });
    if (px) return serveFile(req, res, px);
  }
  const part = url?.searchParams.get('vdrender') === '1' || /[?&]render=1(&|$)/.test(req.headers.referer || '') ? 0 : PART;
  if (FFMPEG && isVideoFile(file) && fs.existsSync(file) && proxyReason(file)) { const px = await ensureProxy(PROXIES, file, { onLog: (t) => console.log(`[proxy] ${t}`) }); if (px) return serveFile(req, res, px, { part }); }
  return serveFile(req, res, file, { part });
}
const jobs = new Map(); // id -> { id, kind, lines: [], done, ok, listeners:Set, versionId }
const agents = new Map(); // projectId -> running agent handle
const waiters = new Set(); // long-poll feedback waiters
// Older data files used dir; the field is now dir.
for (const p of store.db.projects) if (p['hyperframesDir'] !== undefined) { p.dir = p.dir ?? p['hyperframesDir']; delete p['hyperframesDir']; }

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.ico': 'image/x-icon' };

// ---------- helpers
const send = (res, code, body, headers = {}) => {
  const isObj = body !== null && typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(code, { 'Content-Type': isObj ? 'application/json' : (headers['Content-Type'] || 'text/plain; charset=utf-8'), 'Access-Control-Allow-Origin': '*', ...headers });
  res.end(isObj ? JSON.stringify(body) : body);
};
const err = (res, code, message) => send(res, code, { error: message });
const readJson = (req, limit = 80 * 1024 * 1024) => new Promise((resolve, reject) => {
  let size = 0; const chunks = [];
  req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('Body too large')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(new Error('Invalid JSON')); } });
  req.on('error', reject);
});
const readToFile = (req, file) => new Promise((resolve, reject) => {
  const ws = fs.createWriteStream(file); let size = 0;
  req.on('data', (c) => { size += c.length; }); req.pipe(ws);
  ws.on('finish', () => resolve(size)); ws.on('error', reject); req.on('error', reject);
  // An upload that is cut off must not leave its half-written file open (or on disk).
  req.on('close', () => { if (req.complete) return; ws.destroy(); fs.rm(file, { force: true }, () => {}); reject(new Error('The upload was interrupted')); });
});
const safeName = (s) => String(s || 'file').replace(/[^\w.\-]+/g, '_').slice(0, 120);
// data:[<mime>][;param=value…][;base64],<data>, e.g. data:audio/webm;codecs=opus;base64,… from MediaRecorder.
const parseDataUrl = (dataUrl) => {
  const m = /^data:([^,]*),(.*)$/s.exec(dataUrl || ''); if (!m) return null;
  const meta = m[1].split(';'); const base64 = meta[meta.length - 1] === 'base64';
  return { mime: meta[0] || 'application/octet-stream', buffer: base64 ? Buffer.from(m[2], 'base64') : Buffer.from(decodeURIComponent(m[2])) };
};
const dataUrlToFile = (dataUrl, file) => {
  const d = parseDataUrl(dataUrl); if (!d) return null;
  fs.writeFileSync(file, d.buffer);
  return d.mime;
};
const extFor = (mime) => ({ 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'audio/webm': '.webm', 'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'video/webm': '.webm', 'video/mp4': '.mp4' }[String(mime).split(';')[0]] || '');
const baseUrl = (req) => `http://${req.headers.host || `localhost:${PORT}`}`;

function serveFile(req, res, file, { download = false, part = 0 } = {}) {
  let st; try { st = fs.statSync(file); } catch { return err(res, 404, 'Not found'); }
  if (!st.isFile()) return err(res, 404, 'Not found');
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': file.startsWith(DATA) ? 'public, max-age=31536000, immutable' : 'no-cache', 'Access-Control-Allow-Origin': '*' };
  if (download) headers['Content-Disposition'] = `attachment; filename="${path.basename(file)}"`;
  // Let the browser keep files it already has: unchanged files answer 304 with no body (one quick round trip).
  const etag = `W/"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`; headers.ETag = etag;
  if (!req.headers.range && req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
  const range = byteRange(req.headers.range, st.size, part);
  if (range === false) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
  if (range) {
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${range.start}-${range.end}/${st.size}`, 'Content-Length': range.end - range.start + 1 });
    return sendStream(res, fs.createReadStream(file, range));
  }
  res.writeHead(200, { ...headers, 'Content-Length': st.size });
  if (req.method === 'HEAD') return res.end();
  sendStream(res, fs.createReadStream(file));
}

// Versions made before hasAudio was recorded: check their file once, so Review can say "this file has no sound".
function knowSound(prj) {
  if (!FFMPEG) return; let changed = false;
  for (const v of store.versions(prj.id)) { if (v.hasAudio !== undefined || !v.filePath || !fs.existsSync(v.filePath)) continue; v.hasAudio = hasSound(v.filePath); changed = true; }
  if (changed) store.save();
}
function versionView(v) {
  const fb = store.feedback({ versionId: v.id });
  return { ...v, feedbackCount: fb.filter((f) => !f.replyTo).length, openCount: fb.filter((f) => !f.replyTo && f.status === 'open').length };
}
function projectView(p) {
  const versions = store.versions(p.id).map(versionView);
  const latest = versions[versions.length - 1] || null;
  const last = store.feedback({ projectId: p.id }).slice(-1)[0] || null;
  return { ...p, versions, latest, stats: store.stats(p.id), lastActivity: last ? { at: last.createdAt, author: last.author, body: (last.body || last.transcript || '').slice(0, 80) } : null, project: p.dir ? detectProject(p.dir) : null, revealOnRender: p.revealOnRender !== false, autoRender: p.autoRender !== false, composition: p.dir ? entryOf(p) : null, variants: p.dir && fs.existsSync(p.dir) ? listVariants(p.dir).length : 0, chat: p.chat || [], lastChat: (p.chat || []).slice(-1)[0] || null, agentRunning: agents.has(p.id), nextVersion: store.nextNumber(p.id) };
}

function registerVersion(project, srcFile, { notes = '', source = 'upload', postedByAgent = false, originalName = null, move = false, label = null, ...extra } = {}) {
  const id = store.id('ver');
  const ext = path.extname(originalName || srcFile).toLowerCase() || '.mp4';
  const fileName = `${id}${ext}`;
  const dest = path.join(DATA, 'media', fileName);
  if (move) fs.renameSync(srcFile, dest); else fs.copyFileSync(srcFile, dest);
  const info = FFMPEG ? { ...probe(dest), hasAudio: hasSound(dest) } : {};
  let posterUrl = null;
  if (FFMPEG && poster(dest, path.join(DATA, 'media', `${id}.jpg`), Math.min(0.5, (info.duration || 1) / 2))) posterUrl = `/media/media/${id}.jpg`;
  const composition = project.dir ? summarizeComposition(parseProject(project.dir, entryOf(project))) : null;
  const playable = ['.mp4', '.webm'].includes(ext);
  return store.addVersion(project.id, { id, fileName, filePath: dest, originalName: originalName || path.basename(srcFile), mediaUrl: `/media/media/${fileName}`, posterUrl, notes, source, postedByAgent, ...info, composition, playable, ...extra, ...(label ? { label } : {}) });
}
const summarizeComposition = (c) => (c ? { id: c.id, width: c.width, height: c.height, duration: c.duration, fps: c.fps, clipCount: c.clips.length } : null);

function notifyWaiters() { for (const w of [...waiters]) w(); }

// Jobs: long-running work (renders, agent runs) streamed to the UI as JSON events over SSE.
function newJob(kind) {
  const job = { id: store.id('job'), kind, lines: [], done: false, ok: null, listeners: new Set(), versionId: null, startedAt: Date.now(), result: null, cost: null, abort: new AbortController(), stopped: null };
  jobs.set(job.id, job);
  // Render logs also go to the server log, so `chopchop logs` shows what a render did (footage that failed to load, etc.).
  job.push = (ev) => { const e = typeof ev === 'string' ? { type: 'log', text: ev } : ev; job.lines.push(e); if (kind === 'render' && e.type === 'log') console.log(`[render] ${e.text}`); for (const l of job.listeners) l(e); };
  job.finish = (ok, extra = {}) => { if (kind === 'render') console.log(`[render] ${ok ? 'finished' : 'FAILED'}`); job.ok = ok; Object.assign(job, extra); job.done = true; for (const l of job.listeners) l(null); setTimeout(() => jobs.delete(job.id), 30 * 60 * 1000).unref(); };
  return job;
}
const entryOf = (prj) => (prj?.composition && safePath(prj.dir, prj.composition) && fs.existsSync(safePath(prj.dir, prj.composition)) ? prj.composition : 'index.html');
// The file behind a /project-files/<id>/… address (the project folder, or its linked footage folder under library/).
function projectFileFor(pathname) {
  const m = /^\/project-files\/([^/]+)\/(.+)$/.exec(pathname); const prj = m && store.project(m[1]); if (!prj?.dir) return null;
  let rel; try { rel = decodeURIComponent(m[2]); } catch { return null; }
  return /^library\//.test(rel) ? (prj.assetsDir ? safePath(prj.assetsDir, rel.slice('library/'.length)) : null) : safePath(prj.dir, rel);
}
const pageUrlFor = (projectId, entry = 'index.html') => `http://127.0.0.1:${PORT}/project-files/${projectId}/${entry}?runtime=1&render=1`;
const ENCODERS = FFMPEG ? listEncoders() : [];
// The files a composition is made of: itself, and the composition files it plays inside it (nested scenes, the
// shots of a remake with the look they share).
function compositionFiles(dir, entry) {
  const files = new Set([entry]);
  for (const c of parseProject(dir, entry)?.clips || []) if (c.compositionId && c.src && c.fileAbs) { const rel = path.relative(dir, path.resolve(path.dirname(c.fileAbs), c.src)); if (!rel.startsWith('..') && !path.isAbsolute(rel)) files.add(rel); }
  if ([...files].some((f) => f.startsWith(`${path.dirname(LOOK_FILE)}/`))) files.add(LOOK_FILE);
  return [...files];
}
// Fingerprint of every composition file, to know whether an agent run changed anything worth rendering.
function compositionsHash(dir) {
  const mark = (f) => { try { const st = fs.statSync(path.join(dir, f)); return `${f}:${st.size}:${Math.round(st.mtimeMs)}`; } catch { return `${f}:none`; } };
  try { return [...new Set(listVariants(dir).flatMap((v) => compositionFiles(dir, v.entry)))].map(mark).join('|') + '|' + ['render.json', 'videditor.json'].map((f) => (fs.existsSync(path.join(dir, f)) ? fs.statSync(path.join(dir, f)).mtimeMs : 0)).join(':'); } catch { return ''; }
}
const renderJobs = new Map(); // projectId -> job (the render currently running for that project)
function trackRender(prj, job, source) {
  renderJobs.set(prj.id, job); job.source = source;
  const l = (e) => { if (e !== null) return; job.listeners.delete(l); if (renderJobs.get(prj.id) === job) renderJobs.delete(prj.id);
    const p = store.project(prj.id); if (!p) return;
    const vs = store.versions(p.id); const made = job.batch ? job.batch.filter((x) => typeof x === 'string' && x.startsWith('ver_')).map((id) => vs.find((v) => v.id === id)?.label).filter(Boolean) : (job.versionId ? [vs.find((v) => v.id === job.versionId)?.label].filter(Boolean) : []);
    if (job.ok && p.revealOnRender !== false) { const ids = job.batch ? job.batch.filter((x) => typeof x === 'string' && x.startsWith('ver_')) : (job.versionId ? [job.versionId] : []); const v = ids.length ? vs.find((x) => x.id === ids[ids.length - 1]) : null; revealFile(v ? (v.renderPath && fs.existsSync(v.renderPath) ? v.renderPath : v.filePath) : job.folder); }
    p.chat = p.chat || []; p.chat.push({ role: 'agent', system: true, text: job.stopped ? `⏹ ${source === 'auto' ? 'Auto-render' : 'Render'} stopped: ${job.stopped}` : job.ok ? `✅ ${source === 'auto' ? 'Auto-rendered' : 'Rendered'} ${made.length ? made.join(', ') : (job.folder ? 'PNG sequence' : 'nothing new')}${(() => { const w = job.lines.filter((x) => x.type === 'log' && x.text.startsWith('⚠')); return w.length ? ` · ⚠ ${w.map((x) => x.text.slice(2, 320)).join(' · ')}` : ''; })()}${(() => { const o = job.lines.find((x) => x.type === 'log' && x.text.startsWith('the render copy of ')); return o ? ` · ℹ️ ${o.text.slice(0, 320)}` : ''; })()}${(() => { const q = job.lines.filter((x) => x.type === 'log' && x.text.startsWith('no sound: ')).map((x) => x.text)[0]; return q && !job.lines.some((x) => x.type === 'log' && x.text.startsWith('⚠') && x.text.includes(q.slice(10, 50))) ? ` · 🔇 ${q.slice(0, 220)}` : ''; })()}` : `⚠️ ${source === 'auto' ? 'Auto-render' : 'Render'} failed: ${(job.lines.filter((x) => x.type === 'log').slice(-1)[0]?.text || 'see the log').replace(/^failed: /, '').slice(0, 400)}`, at: new Date().toISOString(), renderJobId: job.id, versionId: job.versionId || null }); store.save();
  };
  job.listeners.add(l);
  if (job.done) l(null);
}
// After the agent changed something: render in the background (render.json outputs if present, else the active composition with the last manual settings).
// Render settings the agent (or the person) wrote into the project's videditor.json: { "render": { "audio": false, "scale": 1.5, ... } }
function projectRenderConfig(dir) { try { const j = JSON.parse(fs.readFileSync(path.join(dir, 'videditor.json'), 'utf8')); return j && typeof j.render === 'object' && j.render ? j.render : {}; } catch { return {}; } }
function stopRender(job, why) { if (!job || job.done) return false; job.stopped = why; job.abort.abort(); job.push({ type: 'log', text: `stopping: ${why}` }); return true; }
// Length of a composition in seconds: the root's data-duration, else where its last clip ends.
function compositionSeconds(prj) { const c = prj.dir ? parseProject(prj.dir, entryOf(prj)) : null; if (!c) return 0; return c.duration || Math.max(0, ...c.clips.filter((k) => k.start !== null && k.duration !== null).map((k) => k.start + k.duration)); }
const AUTO_RENDER_MAX_SECONDS = 5 * 60; // longer videos take too long to re-render after every edit
function autoRenderIfChanged(prj, before, versionsBefore, reason = '') {
  const p = store.project(prj.id); if (!p || p.autoRender === false) return null;
  if (compositionsHash(p.dir) === before) return null; // nothing changed
  if (store.versions(p.id).length > versionsBefore) return null; // the agent already rendered (MCP)
  const running = renderJobs.get(p.id);
  if (running && !running.done && running.source !== 'auto') return null; // your own render is running; leave it alone
  const plan = readRenderPlan(p);
  const secs = plan.length ? 0 : compositionSeconds(p);
  if (secs > AUTO_RENDER_MAX_SECONDS) {
    p.chat = p.chat || []; p.chat.push({ role: 'agent', system: true, text: `Auto-render skipped: this video is ${Math.round(secs / 60)} min long, and re-rendering it after every edit would keep your computer busy. Press Render when you're ready.`, at: new Date().toISOString() }); store.save();
    return null;
  }
  // An auto-render of an older state is out of date now: replace it.
  if (running && !running.done) stopRender(running, 'a newer edit came in');
  const defaults = { quality: 'looks', ...(p.renderDefaults || {}), audio: true, ...projectRenderConfig(p.dir), notes: `Auto-rendered after: ${String(reason).replace(/\s+/g, ' ').slice(0, 160) || 'agent edit'}`, label: null };
  const { job } = plan.length ? startBatch(p, plan) : startRender(p, defaults);
  p.chat = p.chat || []; p.chat.push({ role: 'agent', system: true, text: plan.length ? `⏳ Auto-rendering ${plan.length} output${plan.length > 1 ? 's' : ''} from render.json…` : `⏳ Auto-rendering v${store.nextNumber(p.id)}…`, at: new Date().toISOString(), renderJobId: job.id }); store.save();
  trackRender(p, job, 'auto');
  return job;
}

// What sound a render of the active composition would have, for the Render dialog: { tracks, problems, silent }.
function soundPreview(prj) {
  if (!FFMPEG || !prj.dir) return null;
  try {
    const comp = parseProject(prj.dir, entryOf(prj)); if (!comp) return null;
    const plan = soundPlan(comp.clips, (c) => resolveSrc(prj.dir, prj.assetsDir || null, c.src, c.fileAbs), { loose: comp.loose });
    return { tracks: [...new Set(plan.use.map((c) => path.basename(c.file)))], problems: plan.lost, silent: silentReason(plan) };
  } catch { return null; }
}
// The volume curves of a composition's ducked clips (data-duck), as the preview plays them and the timeline draws
// them: { clips: { id: { level, points: [[time, gain], …] } } }. The render works out the same curves for its mix.
async function duckCurves(prj, entry) {
  const comp = parseProject(prj.dir, entry); const clips = comp?.clips || [];
  if (!FFMPEG || !clips.some((c) => typeof c.duck === 'number' && c.hasAudio)) return { clips: {} };
  const heard = soundPlan(clips, (c) => resolveSrc(prj.dir, prj.assetsDir || null, c.src, c.fileAbs)).use.map((c) => ({ ...c, ...(soundShape(c.file) || {}) }));
  const plan = await duckPlan(heard, { duration: comp.duration });
  return { clips: Object.fromEntries(plan.curves.filter((c) => c.clip.id).map((c) => [c.clip.id, { level: c.level, points: c.points }])) };
}
// One render item: the active composition (or a given entry), optionally a time range, in a format/size.
async function renderItem(prj, job, { quality = 'looks', fps, notes, scale = 1, label = null, format = DEFAULT_FORMAT, crf, maxBitrate, audio = true, alpha = false, entry = null, range = null, name = null, workers = 'auto' } = {}) {
  const fmts = availableFormats(ENCODERS); const fmt = fmts[format]?.available ? format : DEFAULT_FORMAT;
  const useEntry = entry && safePath(prj.dir, entry) && fs.existsSync(safePath(prj.dir, entry)) ? entry : entryOf(prj);
  const n = store.nextNumber(prj.id);
  const slug = (v) => String(v || '').replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  const tag = [name ? slug(name) : null, label ? slug(label) : null].filter(Boolean).join('-');
  const rel = `renders/v${n}${tag ? '-' + tag : ''}${fmt === 'png-seq' ? '-frames' : fmts[fmt].ext}`; const out = path.join(prj.dir, rel);
  if (FFMPEG) {
    const comp = parseProject(prj.dir, useEntry);
    const vids = [...new Set((comp?.clips || []).filter((c) => c.tag === 'video' && c.src).map((c) => resolveSrc(prj.dir, prj.assetsDir || null, c.src, c.fileAbs)).filter((f) => f && fs.existsSync(f)))];
    const sc = Math.max(0.25, Math.min(4, Number(scale) || 1));
    const dims = { fps: comp?.fps || 30, w: Math.round((comp?.width || 1920) * sc), h: Math.round((comp?.height || 1080) * sc) };
    const onLog = (text) => job.push({ type: 'log', text });
    // The render copies are made before the render browsers open, two at a time. Which ones: the page itself says
    // (a clip it enlarges needs a larger copy, a clip at its own size the file's size). A file the page did not
    // name gets the copy of a clip that fills the frame.
    const todo = new Map(); const add = (file, o) => todo.set(`${file}|${o.w}|${o.h}|${o.zoom || 1}|${o.keep ? 1 : 0}`, [file, o]);
    if (vids.length) for (const ask of await footageAsks({ pageUrl: pageUrlFor(prj.id, useEntry), scale: sc })) {
      try { const u = new URL(ask); const file = projectFileFor(u.pathname); const q = u.searchParams; if (file && fs.existsSync(file) && isVideoFile(file)) add(file, { fps: q.get('fps'), w: q.get('w'), h: q.get('h'), zoom: q.get('zoom'), keep: q.get('keep') === '1' }); } catch {}
    }
    const named = new Set([...todo.values()].map(([f]) => f)); for (const f of vids) if (!named.has(f)) add(f, dims);
    const list = [...todo.values()];
    for (let i = 0; i < list.length; i += 2) { if (job.abort.signal.aborted) break; await Promise.all(list.slice(i, i + 2).map(([f, o]) => ensureRenderProxy(PROXIES, f, o, { onLog }))); }
  }
  if (job.abort.signal.aborted) throw new Error('stopped');
  const soundOn = audio !== false && audio !== 'false';
  const audioOffWhy = soundOn ? null : projectRenderConfig(prj.dir).audio === false ? 'sound is turned off for this project in videditor.json ("render": { "audio": false })' : 'sound was turned off in the render options';
  const r = await renderProject({ audioOffWhy, workers, signal: job.abort.signal, pageUrl: pageUrlFor(prj.id, useEntry), dir: prj.dir, assetsDir: prj.assetsDir || null, out, quality, scale, fps: fps ? Number(fps) : undefined, format: fmt, crf: crf !== undefined && crf !== null && crf !== '' ? Number(crf) : undefined, maxBitrate: maxBitrate ? Number(maxBitrate) : undefined, audio: soundOn, alpha: !!alpha, range: range && (range.start !== undefined || range.end !== undefined) ? range : null, onLog: (text) => job.push({ type: 'log', text }), onProgress: (p) => job.push({ type: 'progress', ...p, item: name || label || null }) });
  if (r.folder) { job.push({ type: 'log', text: `PNG sequence written to ${out}` }); return { folder: out }; }
  const where = [useEntry !== 'index.html' ? `Variant: ${useEntry}` : null, r.range ? `Range: ${r.range.start}–${r.range.end}s` : null].filter(Boolean).join('\n');
  const v = registerVersion(prj, out, { notes: notes || `${name ? name + '\n' : ''}Rendered from Studio: ${r.label}, ${r.width}×${r.height}, ${r.frames} frames @ ${r.fps} fps${where ? '\n' + where : ''}${r.silent ? `\nNo sound: ${r.silent}` : ''}`, source: 'render', silent: r.silent || null, originalName: path.basename(out), label: name || label ? `v${n} ${[name, label].filter(Boolean).join(' ')}` : null, renderPath: out, format: fmt, formatLabel: r.label, alpha: !!alpha, entry: useEntry, range: r.range });
  job.push({ type: 'log', text: `registered ${v.label}` }); notifyWaiters();
  return { versionId: v.id, version: v };
}
function startRender(prj, opts = {}) {
  const job = newJob('render');
  (async () => {
    try { const r = await renderItem(prj, job, opts); job.finish(true, r.folder ? { folder: r.folder } : { versionId: r.versionId }); }
    catch (e) { if (!job.stopped) job.push({ type: 'log', text: `failed: ${e.message}` }); job.finish(false); }
  })();
  return { job, out: null };
}
/** A queue of render items (several variants, several ranges, several formats) in one job. */
function startBatch(prj, items) {
  const job = newJob('render');
  (async () => {
    const done = [];
    for (const [i, it] of items.entries()) {
      if (job.abort.signal.aborted) break;
      job.push({ type: 'log', text: `— ${i + 1}/${items.length}: ${it.name || it.label || it.entry || 'render'}` });
      job.push({ type: 'batch', index: i + 1, total: items.length, name: it.name || it.label || it.entry || null });
      try { const r = await renderItem(prj, job, it); done.push(r.versionId || r.folder); } catch (e) { if (!job.stopped) job.push({ type: 'log', text: `failed: ${e.message}` }); }
    }
    job.finish(done.length === items.length, { versionId: done.filter((d) => typeof d === 'string' && d.startsWith('ver_')).slice(-1)[0] || null, batch: done });
  })();
  return { job };
}
/** render.json in the project: outputs the agent (or you) defined. */
function readRenderPlan(prj) {
  try { const j = JSON.parse(fs.readFileSync(path.join(prj.dir, 'render.json'), 'utf8')); const outs = Array.isArray(j) ? j : j.outputs || []; return outs.filter((o) => o && typeof o === 'object').map((o, i) => ({ name: o.name || `output ${i + 1}`, entry: o.entry || o.file || null, range: o.start !== undefined || o.end !== undefined ? { start: o.start ?? 0, end: o.end } : (o.range || null), format: o.format || DEFAULT_FORMAT, scale: o.scale || 1, quality: o.quality || 'looks', crf: o.crf, fps: o.fps, alpha: !!o.alpha, audio: o.audio !== false, notes: o.notes || '' })); } catch { return []; }
}
// ---------- asset library: scan project assets/ + linked folder, analyze new files, watch for drops
const KIT_FILES = new Set(sfxNames.map(sfxRel)); // the built-in sound effects: listed on their own, never analyzed
function listAssets(prj) {
  const items = [...scanMedia(path.join(prj.dir, 'assets'), { prefix: 'assets' }), ...(prj.assetsDir && fs.existsSync(prj.assetsDir) ? scanMedia(prj.assetsDir, { prefix: 'library' }) : [])].filter((it) => !KIT_FILES.has(it.rel));
  const manifest = loadManifest(prj.dir);
  return items.map((it) => { const a = manifest.find((m) => m.rel === it.rel); const fresh = a && a.size === it.size && Math.abs(a.mtime - it.mtime) < 1 && a.version === ANALYSIS_VERSION; return { ...it, analyzed: !!fresh, analysis: fresh ? { duration: a.duration, width: a.width, height: a.height, fps: a.fps, hasAudio: a.hasAudio, scenes: a.scenes?.length || 0, sheet: a.sheet, frames: a.frames, audio: a.audio ? { bpm: a.audio.bpm, offset: a.audio.offset, confidence: a.audio.confidence, beats: a.audio.beats.slice(0, 64), peaks: a.audio.peaks } : null } : null }; });
}
const analyzing = new Map(); // projectId -> job
// One background worker does all media analysis, so the server keeps answering while clips are analysed.
let analysisWorker = null; let analysisSeq = 0; const analysisWaits = new Map();
const analyzeInWorker = (entry, outDir, onLog) => inWorker({ entry, outDir }, onLog);
const studyInWorker = (reference, outDir, onLog) => inWorker({ reference, outDir }, onLog); // a video to remake (lib/reference.mjs)
function inWorker(task, onLog) {
  if (!analysisWorker) {
    analysisWorker = new Worker(new URL('./lib/analyze-worker.mjs', import.meta.url));
    analysisWorker.on('message', ({ id, log, rec, error }) => { const w = analysisWaits.get(id); if (!w) return; if (log) return w.onLog?.(log); analysisWaits.delete(id); error ? w.reject(new Error(error)) : w.resolve(rec); });
    const fail = (e) => { for (const w of analysisWaits.values()) w.reject(e instanceof Error ? e : new Error(`analysis worker stopped (${e})`)); analysisWaits.clear(); analysisWorker = null; };
    analysisWorker.on('error', fail); analysisWorker.on('exit', (code) => { if (code !== 0) fail(code); else analysisWorker = null; });
    analysisWorker.unref();
  }
  const id = ++analysisSeq;
  return new Promise((resolve, reject) => { analysisWaits.set(id, { resolve, reject, onLog }); analysisWorker.postMessage({ id, ...task }); });
}
function startAnalyze(prj, { force = false } = {}) {
  if (analyzing.has(prj.id)) return analyzing.get(prj.id);
  const job = newJob('analyze'); analyzing.set(prj.id, job);
  (async () => {
    try {
      const items = listAssets(prj); const todo = items.filter((it) => force || !it.analyzed);
      const manifest = loadManifest(prj.dir).filter((m) => items.some((it) => it.rel === m.rel));
      job.push({ type: 'log', text: `${todo.length} file(s) to analyze` });
      for (const [i, it] of todo.entries()) {
        job.push({ type: 'progress', frame: i + 1, frames: todo.length, name: it.name });
        const rec = await analyzeInWorker(it, analysisDirFor(prj.dir, it), (t) => job.push({ type: 'log', text: t }));
        const idx = manifest.findIndex((m) => m.rel === rec.rel); if (idx >= 0) manifest[idx] = rec; else manifest.push(rec);
        writeManifest(prj.dir, manifest, { libraryDir: prj.assetsDir });
      }
      writeManifest(prj.dir, manifest, { libraryDir: prj.assetsDir });
      job.push({ type: 'log', text: 'MEDIA.md updated' }); job.finish(true);
      startTranscripts(prj);
    } catch (e) { job.push({ type: 'log', text: `failed: ${e.message}` }); job.finish(false); }
    finally { analyzing.delete(prj.id); }
  })();
  return job;
}
// ---------- transcripts: what is said in the footage, for the agent (TRANSCRIPT.md, transcripts/) and the Transcript tab
const txStates = new Map(); // projectId -> { current: { file, rel, name, progress } | null, errors: { rel: message } }
const txQueue = []; let txBusy = false;
const audioProbe = new Map(); // "path|mtime" -> { ok, dur }
const txState = (prj) => { if (!txStates.has(prj.id)) txStates.set(prj.id, { current: null, errors: {} }); return txStates.get(prj.id); };
function probeAudio(file, mtime) {
  const k = `${file}|${mtime}`;
  if (!audioProbe.has(k)) { const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', file], { encoding: 'utf8' }); let ok = false, dur = 0; try { const j = JSON.parse(r.stdout); ok = (j.streams || []).length > 0; dur = Number(j.format?.duration) || 0; } catch {} audioProbe.set(k, { ok, dur }); }
  return audioProbe.get(k);
}
// Footage with sound: the asset folders plus every file the compositions use (at least 2 s long).
function speechFiles(prj) {
  if (!prj?.dir || !fs.existsSync(prj.dir)) return [];
  const seen = new Map();
  for (const it of listAssets(prj)) if (it.kind === 'video' || it.kind === 'audio') seen.set(path.resolve(it.path), { file: path.resolve(it.path), rel: it.rel, name: it.name });
  for (const v of listVariants(prj.dir)) for (const c of parseProject(prj.dir, v.entry)?.clips || []) {
    if ((c.tag !== 'video' && c.tag !== 'audio') || !c.src) continue;
    const f = resolveSrc(prj.dir, prj.assetsDir || null, c.src, c.fileAbs); if (!f || !fs.existsSync(f) || seen.has(path.resolve(f))) continue;
    seen.set(path.resolve(f), { file: path.resolve(f), rel: path.relative(prj.dir, f), name: path.basename(f) });
  }
  return [...seen.values()].filter((x) => { let st; try { st = fs.statSync(x.file); } catch { return false; } const a = probeAudio(x.file, st.mtimeMs); x.duration = a.dur; return a.ok && a.dur >= 2; });
}
function startTranscripts(prj, { force = false, rel = null } = {}) {
  if (!prj?.dir || !FFMPEG || !engineInfo(DATA).ready) return;
  const st = txState(prj);
  for (const f of speechFiles(prj)) {
    if (rel && f.rel !== rel) continue;
    if (force) delete st.errors[f.rel];
    if ((!force && readCached(DATA, f.file)) || st.errors[f.rel]) continue; // failed before: wait for "Try again"
    if (st.current?.file === f.file || txQueue.some((q) => q.prjId === prj.id && q.file === f.file)) continue;
    txQueue.push({ prjId: prj.id, ...f });
  }
  pumpTranscripts();
}
async function pumpTranscripts() {
  if (txBusy) return; txBusy = true;
  try {
    while (txQueue.length) {
      const it = txQueue.shift(); const prj = store.project(it.prjId); if (!prj) continue;
      const st = txState(prj); st.current = { file: it.file, rel: it.rel, name: it.name, progress: 0 };
      const t0 = Date.now(); console.log(`[transcribe] ${it.name} (${Math.round(it.duration || 0)}s)…`);
      try {
        const tr = await transcribeFile(it.file, { dataDir: DATA, locale: prj.transcriptLocale || null, onProgress: (p) => { if (st.current) st.current.progress = p; }, onLog: (t) => console.log(`[transcribe] ${t}`) });
        writeCached(DATA, it.file, { ...tr, file: it.file, at: new Date().toISOString() });
        console.log(`[transcribe] ${it.name}: ${tr.segments.length} lines in ${((Date.now() - t0) / 1000).toFixed(0)}s (${tr.engine}${tr.locale ? ', ' + tr.locale : ''})`);
      } catch (e) { st.errors[it.rel] = e.message; console.log(`[transcribe] ${it.name} failed: ${e.message}`); }
      st.current = null;
      writeTranscriptFiles(prj);
    }
  } finally { txBusy = false; }
}
// ---- timeline pictures: a filmstrip per video and loudness peaks per sound, made in the background, one file at a time.
const visQueue = []; let visBusy = false;
const visErrors = new Map(); // cache key -> { strip?: message, wave?: message }: not retried until the file changes
const visProbe = new Map();  // cache key -> probeMedia() result
function clipVisuals(prj) {
  const out = {}; const comp = prj?.dir ? parseProject(prj.dir, entryOf(prj)) : null; if (!comp || !FFMPEG) return out;
  let manifest = null;
  const urlFor = (file) => { const inPrj = path.relative(prj.dir, file); if (!inPrj.startsWith('..') && !path.isAbsolute(inPrj)) return `/project-files/${prj.id}/${inPrj.split(path.sep).map(encodeURIComponent).join('/')}`; if (prj.assetsDir) { const inLib = path.relative(prj.assetsDir, file); if (!inLib.startsWith('..') && !path.isAbsolute(inLib)) return `/project-files/${prj.id}/library/${inLib.split(path.sep).map(encodeURIComponent).join('/')}`; } return null; };
  for (const c of comp.clips) {
    if (c.depth !== 0 || !c.src || out[c.src] || !['video', 'audio', 'img'].includes(c.tag)) continue;
    const file = resolveSrc(prj.dir, prj.assetsDir || null, c.src, c.fileAbs); if (!file || !fs.existsSync(file)) continue;
    if (c.tag === 'img') {
      // The small analysis thumbnail when there is one, else the picture itself.
      manifest ||= loadManifest(prj.dir); const rec = manifest.find((r) => r.path && path.resolve(r.path) === path.resolve(file));
      const thumb = rec?.sheet && fs.existsSync(path.join(prj.dir, rec.sheet)) ? `/project-files/${prj.id}/${rec.sheet.split(path.sep).map(encodeURIComponent).join('/')}` : urlFor(file);
      if (thumb) out[c.src] = { kind: 'image', thumb };
      continue;
    }
    const v = readVisuals(DATA, file); if (!v) continue;
    if (!visProbe.has(v.key)) visProbe.set(v.key, probeMedia(file) || {});
    const info = visProbe.get(v.key); const errs = visErrors.get(v.key) || {};
    const needStrip = c.tag === 'video' && info.hasVideo && info.duration > 0 && !v.strip && !errs.strip;
    const needWave = info.hasAudio && info.duration > 0 && !v.wave && !errs.wave;
    if ((needStrip || needWave) && !visQueue.some((q) => q.key === v.key)) { visQueue.push({ key: v.key, file, name: path.basename(file), duration: info.duration, strip: needStrip, wave: needWave }); pumpVisuals(); }
    out[c.src] = { kind: c.tag, duration: info.duration || null, strip: v.strip ? { url: `/media/visuals/${v.key}.jpg`, ...v.strip } : null, wave: v.wave ? `/media/visuals/${v.key}.wave.json` : null, pending: needStrip || needWave };
  }
  return out;
}
async function pumpVisuals() {
  if (visBusy) return; visBusy = true;
  try {
    while (visQueue.length) {
      const it = visQueue[0]; const errs = {};
      if (it.strip) try { await makeStrip(DATA, it.file, { duration: it.duration }); } catch (e) { errs.strip = e.message; console.log(`[timeline] no filmstrip for ${it.name}: ${e.message}`); }
      if (it.wave) try { await makeWave(DATA, it.file, { duration: it.duration }); } catch (e) { errs.wave = e.message; console.log(`[timeline] no waveform for ${it.name}: ${e.message}`); }
      if (errs.strip || errs.wave) visErrors.set(it.key, { ...(visErrors.get(it.key) || {}), ...errs });
      visQueue.shift();
    }
  } finally { visBusy = false; }
}
function compositionLines(prj, entry = entryOf(prj)) {
  const comp = prj.dir ? parseProject(prj.dir, entry) : null; if (!comp) return [];
  return mapToComposition(comp.clips, (c) => resolveSrc(prj.dir, prj.assetsDir || null, c.src, c.fileAbs), (f) => readCached(DATA, f));
}
const writeIfChanged = (file, text) => { try { if (fs.readFileSync(file, 'utf8') === text) return; } catch {} fs.writeFileSync(file, text); };
// transcripts/<file>.md (source times) and TRANSCRIPT.md (the active composition, composition times) for the agent.
function writeTranscriptFiles(prj) {
  try {
    const files = speechFiles(prj).map((f) => ({ ...f, tr: readCached(DATA, f.file) })).filter((f) => f.tr);
    if (!files.length) return;
    const dir = path.join(prj.dir, 'transcripts'); fs.mkdirSync(dir, { recursive: true });
    const want = new Set();
    for (const f of files) { const name = f.rel.replace(/^(\.\.\/)+/, '').replace(/[\/\\]+/g, '__') + '.md'; want.add(name); writeIfChanged(path.join(dir, name), fileMarkdown(f.rel, f.tr)); }
    for (const old of fs.readdirSync(dir)) if (old.endsWith('.md') && !want.has(old)) fs.rmSync(path.join(dir, old), { force: true });
    const entry = entryOf(prj);
    writeIfChanged(path.join(prj.dir, 'TRANSCRIPT.md'), compositionMarkdown(entry, compositionLines(prj, entry)));
  } catch (e) { console.log(`[transcribe] could not write transcript files: ${e.message}`); }
}

const watchers = new Map(); // projectId -> fs.FSWatcher[]
function watchAssets(prj) {
  for (const w of watchers.get(prj.id) || []) w.close();
  const list = [];
  for (const d of [path.join(prj.dir, 'assets'), prj.assetsDir].filter((d) => d && fs.existsSync(d))) {
    let timer = null;
    try { const w = fs.watch(d, { recursive: true }, (ev, name) => { if (!name || !kindOf(String(name))) return; clearTimeout(timer); timer = setTimeout(() => { const p = store.project(prj.id); if (p) startAnalyze(p); }, 1500); }); list.push(w); } catch {}
  }
  watchers.set(prj.id, list);
}

// Paths pasted from Finder or a shell often carry quotes, a trailing slash or escaped spaces.
const cleanDir = (v) => path.resolve(String(v).trim().replace(/^['"]|['"]$/g, '').replace(/\\ /g, ' ').replace(/^~(?=$|\/)/, process.env.HOME || '~').replace(/\/+$/, ''));
// Projects made before a guideline file existed get the current defaults (never overwrites).
function ensureProjectFiles(prj) {
  if (!prj.dir || !fs.existsSync(prj.dir)) return;
  for (const f of ['MOTION.md', 'dugma-motion.css']) { const dest = path.join(prj.dir, f); if (!fs.existsSync(dest)) { try { fs.copyFileSync(path.join(ROOT, 'templates', 'blank', f), dest); } catch {} } }
  if (!fs.existsSync(path.join(prj.dir, 'brand.json'))) { try { writeBrand(prj.dir, {}); } catch {} }
  ensureSfxKit(prj.dir); // assets/sfx/*.wav, so the sound effects are files in the project like any other sound
}
function findBin(name) { if (name.includes('/')) return fs.existsSync(name); return (process.env.PATH || '').split(path.delimiter).some((d) => fs.existsSync(path.join(d, name)) || fs.existsSync(path.join(d, name + '.cmd'))); }
const CLAUDE_BIN = process.env.VIDEDITOR_CLAUDE_BIN || 'claude';
// The agent a project's chat uses: the one picked for it, else the first one installed on this computer.
const hasAgent = (kind) => findBin(AGENTS[kind].bin());
const agentOf = (prj) => pickAgent(prj?.agent, hasAgent);

function seedDemo() {
  if (process.env.VIDEDITOR_NO_DEMO || store.db.projects.length) return;
  const dir = path.join(PROJECTS, 'launch-demo');
  if (!fs.existsSync(dir)) fs.cpSync(path.join(ROOT, 'examples', 'launch'), dir, { recursive: true });
  const project = store.addProject({ name: 'Launch day (demo)', dir, tags: ['demo'], chat: [{ role: 'agent', text: 'This is the demo project. Ask me to change the video ("make the title warmer and bring it in at 1s"), drag clips on the timeline, or press Render.', at: new Date().toISOString() }] });
  console.log('[videditor] seeded demo project');
  if (loadPlaywright() && FFMPEG && !process.env.VIDEDITOR_NO_DEMO_RENDER) {
    const { job } = startRender(project, { quality: 'draft', notes: 'First render of the demo composition.' });
    const l = (e) => {
      if (e !== null) return; job.listeners.delete(l);
      if (!job.ok) return console.log('[videditor] demo render failed; open Studio and press Render once Chrome is available');
      const v = store.version(job.versionId);
      store.addFeedback({ projectId: project.id, versionId: v.id, author: 'Avi', kind: 'voice', time: 2.4, timeEnd: 4.1, body: 'Title comes in too late and feels small. Bring it in by second one and make it bigger.', transcript: "so the title here comes in way too late, I'd bring this in around one second and make this bigger, it feels tiny on the frame", visualReferences: [{ phrase: 'here', time: 2.6 }, { phrase: 'this', time: 3.3 }], drawing: { color: '#ff4d4d', strokes: [{ tool: 'ellipse', color: '#ff4d4d', width: 4, points: [[0.3, 0.38, 2.4], [0.7, 0.62, 2.4]] }] }, tags: ['timing', 'type'] });
      store.addFeedback({ projectId: project.id, versionId: v.id, author: 'Dana', kind: 'text', time: 0.2, body: 'Background gradient is nice but the blue reads cold for a launch. Try warmer.', tags: ['color'] });
      console.log('[videditor] demo v1 rendered');
    };
    job.listeners.add(l);
  } else console.log('[videditor] demo not rendered yet: open Studio and press Render');
}

// ---------- API router
async function api(req, res, url) {
  const p = url.pathname.replace(/\/+$/, '');
  const q = Object.fromEntries(url.searchParams);
  const m = (re) => re.exec(p);
  let x;

  if (p === '/api/detect' || p === '/api/projects/detect' || p === '/api/hyperframes/detect') return send(res, 200, detectProject(q.path ? cleanDir(q.path) : q.path));
  if (p === '/api/state' && req.method === 'GET') {
    return send(res, 200, { projects: store.projects().map(projectView), ffmpeg: FFMPEG, dataDir: DATA, home: HOME, port: PORT, version: appVersion(), packaged: PACKAGED });
  }
  if (p === '/api/remake' && req.method === 'POST') {
    // A new project that remakes a video: the file is the body, with x-filename, x-name, x-notes and x-rights: 1.
    if (!FFMPEG) return err(res, 501, 'Remaking a video needs ffmpeg on PATH');
    const head = (k) => { try { return decodeURIComponent(req.headers[k] || ''); } catch { return ''; } };
    const fileName = safeName(head('x-filename') || 'reference.mp4');
    const src = path.join(DATA, `upload-${Date.now()}-${fileName}`); await readToFile(req, src);
    const drop = () => { try { fs.unlinkSync(src); } catch {} };
    // A remake copies how someone's video looks: the person says it is theirs to copy before anything is made.
    if (req.headers['x-rights'] !== '1') { drop(); return err(res, 400, 'Confirm that this is your video, or that you have the right to use it.'); }
    try { return send(res, 201, projectView(await createRemake({ src, fileName, name: head('x-name'), notes: head('x-notes') }))); }
    catch (e) { drop(); return err(res, 400, e.message); }
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/remake$/)) && req.method === 'POST') {
    // { action: 'start' } builds what is left and goes on to the end; { action: 'stop' } stops after what is built.
    const prj = store.project(x[1]); if (!prj) return err(res, 404, 'Project not found');
    const rm = prj.remake; if (!rm) return err(res, 400, 'This project does not remake a reference video');
    const b = await readJson(req);
    if (b.action === 'stop') {
      if (rm.state === 'running') { rm.state = 'stopped'; rm.why = 'Stopped by you.'; store.save(); const hnd = agents.get(prj.id); if (hnd?.remake) { hnd.cancelled = true; try { hnd.kill?.('Stopped by you.'); } catch {} } }
      return send(res, 200, { ok: true, remake: rm });
    }
    if (rm.state === 'done') return err(res, 400, 'This remake is built. Ask for changes in the chat.');
    if (isAgent(b.agent) && b.agent !== prj.agent) { prj.agent = b.agent; prj.agentSessionId = null; }
    const kind = agentOf(prj);
    if (!hasAgent(kind)) return err(res, 501, `${AGENTS[kind].label} was not found on PATH (looked for "${AGENTS[kind].bin()}"). Install it with: ${AGENTS[kind].install}   then sign in: ${AGENTS[kind].signIn}`);
    if (!loadReference(prj.dir)) return err(res, 400, 'The study of the reference video is missing from this project (.analysis/reference/shots.json)');
    Object.assign(rm, { state: 'running', why: null }); store.save();
    remakeNext(prj.id); // when the agent is busy with a message, the remake starts after it
    return send(res, 202, { ok: true, remake: rm, running: agents.get(prj.id)?.jobId || null });
  }
  if (p === '/api/projects' && req.method === 'POST') {
    const b = await readJson(req);
    if (b.create) {
      b.dir = createProject(b.name || 'Untitled', { base: PROJECTS, template: String(b.template || 'blank').replace(/[^\w-]/g, ''), width: Number(b.width) || 1280, height: Number(b.height) || 720, fps: Number(b.fps) || 30, brand: b.brand || null });
      if (b.brief) fs.writeFileSync(path.join(b.dir, 'BRIEF.md'), `# ${b.name || 'Untitled'}\n\n${String(b.brief).trim()}\n`);
    } else if (b.dir) { const d = detectProject(cleanDir(b.dir)); if (!d.ok) return err(res, 400, `Not a composition folder: ${d.reason}`); b.dir = d.dir; }
    if (b.assetsDir) { const a = cleanDir(b.assetsDir); if (!fs.existsSync(a) || !fs.statSync(a).isDirectory()) return err(res, 400, `Asset folder does not exist: ${a}`); b.assetsDir = a; }
    const prj = store.addProject({ name: (b.name || 'Untitled').slice(0, 120), dir: b.dir || null, assetsDir: b.assetsDir || null, tags: b.tags || [], chat: [] });
    if (prj.dir) { watchAssets(prj); startAnalyze(prj); }
    // Adopt existing renders as versions when linking a folder.
    if (prj.dir && b.importRenders !== false) {
      const d = detectProject(prj.dir);
      for (const rel of d.renderFiles.sort()) registerVersion(prj, path.join(d.dir, rel), { notes: `Imported from ${rel}`, source: 'render', originalName: path.basename(rel) });
    }
    return send(res, 201, projectView(store.project(prj.id)));
  }
  if ((x = m(/^\/api\/projects\/([^/]+)$/))) {
    const prj = store.project(x[1]); if (!prj) return err(res, 404, 'Project not found');
    if (req.method === 'GET') { ensureProjectFiles(prj); knowSound(prj); return send(res, 200, projectView(prj)); }
    if (req.method === 'PATCH') {
      const b = await readJson(req); const patch = {};
      if (b.name) patch.name = String(b.name).slice(0, 120);
      if (b.tags) patch.tags = b.tags;
      if (isAgent(b.agent) && b.agent !== prj.agent) { patch.agent = b.agent; patch.agentSessionId = null; }
      if ('autoRender' in b) patch.autoRender = !!b.autoRender;
      if ('revealOnRender' in b) patch.revealOnRender = !!b.revealOnRender;
      if ('dir' in b) { if (b.dir) { const d = detectProject(b.dir); if (!d.ok) return err(res, 400, d.reason); patch.dir = d.dir; } else patch.dir = null; }
      if ('assetsDir' in b) { if (b.assetsDir) { const a = cleanDir(b.assetsDir); if (!fs.existsSync(a) || !fs.statSync(a).isDirectory()) return err(res, 400, `Folder does not exist: ${a}`); patch.assetsDir = a; } else patch.assetsDir = null; }
      const out = store.updateProject(prj.id, patch);
      if (('assetsDir' in b || 'dir' in b) && out.dir) { watchAssets(out); startAnalyze(out); }
      return send(res, 200, projectView(out));
    }
    if (req.method === 'DELETE') {
      for (const w of watchers.get(prj.id) || []) w.close(); watchers.delete(prj.id);
      try { agents.get(prj.id)?.kill?.('Project deleted.'); } catch {}
      for (const v of store.versions(prj.id)) { try { fs.unlinkSync(v.filePath); } catch {} try { if (v.posterUrl) fs.unlinkSync(path.join(DATA, v.posterUrl.replace(/^\/media\//, ''))); } catch {} }
      for (const f of store.feedback({ projectId: prj.id })) for (const u of [...(f.frames || []).map((x) => x.url), f.audioUrl, ...(f.refs || [])].filter(Boolean)) { try { fs.unlinkSync(path.join(DATA, u.replace(/^\/media\//, ''))); } catch {} }
      // The composition folder is removed only when asked and only when it lives in ChopChop's own projects folder.
      let folderDeleted = false;
      const own = prj.dir && path.resolve(prj.dir).startsWith(PROJECTS + path.sep);
      if (q.deleteFolder === '1' && own) { try { fs.rmSync(prj.dir, { recursive: true, force: true }); folderDeleted = true; } catch {} }
      store.removeProject(prj.id);
      return send(res, 200, { ok: true, folderDeleted, ownFolder: !!own });
    }
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/versions$/)) && req.method === 'POST') {
    const prj = store.project(x[1]); if (!prj) return err(res, 404, 'Project not found');
    const ct = req.headers['content-type'] || '';
    if (ct.includes('application/json')) {
      // {path, notes, label, postedByAgent} — a file on disk (e.g. renders/v3.mp4), relative to the project folder.
      const b = await readJson(req);
      if (!b.path) return err(res, 400, 'path is required');
      const abs = path.isAbsolute(b.path) ? b.path : path.resolve(prj.dir || process.cwd(), b.path);
      if (!fs.existsSync(abs)) return err(res, 400, `File not found: ${abs}`);
      const v = registerVersion(prj, abs, { notes: b.notes || '', source: b.source || 'agent', postedByAgent: b.postedByAgent !== false, originalName: path.basename(abs), label: b.label });
      notifyWaiters();
      return send(res, 201, versionView(v));
    }
    // raw upload: body is the file; metadata in headers
    const name = safeName(decodeURIComponent(req.headers['x-filename'] || 'upload.mp4'));
    const tmp = path.join(DATA, `upload-${Date.now()}-${name}`);
    await readToFile(req, tmp);
    const v = registerVersion(prj, tmp, { notes: decodeURIComponent(req.headers['x-notes'] || ''), source: 'upload', originalName: name, move: true });
    notifyWaiters();
    return send(res, 201, versionView(v));
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/render$/)) && req.method === 'POST') {
    const prj = store.project(x[1]); if (!prj) return err(res, 404, 'Project not found');
    if (!prj.dir) return err(res, 400, 'Project has no composition folder');
    if (!loadPlaywright()) return err(res, 501, 'Rendering needs Playwright: run `npm install` inside the videditor folder (it uses your installed Chrome).');
    if (!FFMPEG) return err(res, 501, 'Rendering needs ffmpeg on PATH');
    const b = await readJson(req);
    { const running = renderJobs.get(prj.id); if (running && !running.done && running.source === 'auto') stopRender(running, 'you started a render'); }
    let items = null;
    if (b.mode === 'plan') { items = readRenderPlan(prj); if (!items.length) return err(res, 400, 'No outputs in render.json'); items = items.map((it) => ({ ...it, format: b.format && !it.formatExplicit ? it.format : it.format })); }
    else if (b.mode === 'variants') items = listVariants(prj.dir).map((v) => ({ ...b, entry: v.entry, name: v.entry === 'index.html' ? 'main' : (v.title || v.name) }));
    else if (Array.isArray(b.items)) items = b.items;
    if (!b.mode && !items) { const { format, quality, scale, crf, maxBitrate, fps, alpha } = b; store.updateProject(prj.id, { renderDefaults: { format, quality, scale, crf, maxBitrate, fps, alpha } }); } // not audio: one silent render must not silence the next ones
    if (items) { const { job } = startBatch(prj, items); trackRender(prj, job, 'manual'); return send(res, 202, { jobId: job.id, count: items.length }); }
    const { job } = startRender(prj, b); trackRender(prj, job, 'manual');
    return send(res, 202, { jobId: job.id });
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/transcript$/))) {
    const prj = store.project(x[1]); if (!prj) return err(res, 404, 'Project not found');
    const entry = q.entry && prj.dir && safePath(prj.dir, q.entry) && fs.existsSync(safePath(prj.dir, q.entry)) ? q.entry : entryOf(prj);
    startTranscripts(prj);
    const st = txState(prj);
    const files = speechFiles(prj).map((f) => { const c = readCached(DATA, f.file); const running = st.current?.file === f.file; return { rel: f.rel, name: f.name, duration: Math.round(f.duration || 0), state: c ? 'done' : running ? 'running' : st.errors[f.rel] ? 'error' : txQueue.some((t) => t.prjId === prj.id && t.file === f.file) ? 'queued' : 'none', progress: running ? st.current.progress : null, error: st.errors[f.rel] || null, engine: c?.engine || null, locale: c?.locale || null, lines: c ? c.segments.length : null }; });
    return send(res, 200, { engine: engineInfo(DATA), files, entry, lines: compositionLines(prj, entry) });
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/transcribe$/)) && req.method === 'POST') {
    const prj = store.project(x[1]); if (!prj) return err(res, 404, 'Project not found');
    const b = await readJson(req); const eng = engineInfo(DATA); if (!eng.ready) return err(res, 501, eng.reason || 'No transcription engine');
    startTranscripts(prj, { force: true, rel: b.rel || null }); return send(res, 202, { ok: true });
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/render\/stop$/)) && req.method === 'POST') { const prj = store.project(x[1]); if (!prj) return err(res, 404, 'Project not found'); return send(res, 200, { stopped: stopRender(renderJobs.get(prj.id), 'you stopped it') }); }
  if ((x = m(/^\/api\/projects\/([^/]+)\/render-status$/))) { const prj = store.project(x[1]); if (!prj) return err(res, 404, 'Project not found'); const j = renderJobs.get(prj.id); return send(res, 200, { running: j && !j.done ? j.id : null, autoRender: prj.autoRender !== false, projectRender: projectRenderConfig(prj.dir), renderDefaults: prj.renderDefaults || null, ...(url.searchParams.get('sound') === '1' ? { sound: soundPreview(prj) } : {}) }); }
  if ((x = m(/^\/api\/projects\/([^/]+)\/render-plan$/))) {
    const prj = store.project(x[1]); if (!prj?.dir) return err(res, 404, 'Project not found');
    return send(res, 200, { outputs: readRenderPlan(prj), exists: fs.existsSync(path.join(prj.dir, 'render.json')) });
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/clips\/([^/]+)$/)) && req.method === 'PATCH') {
    const prj = store.project(x[1]); if (!prj?.dir) return err(res, 404, 'Project not found');
    const b = await readJson(req);
    const patch = {}; for (const k of ['start', 'duration', 'track', 'mediaStart', 'volume', 'fadeIn', 'fadeOut']) if (k in b && b[k] !== null && b[k] !== '' && Number.isFinite(Number(b[k]))) patch[k] = Number(b[k]);
    if ('duck' in b) patch.duck = b.duck === null || b.duck === '' || b.duck === false || !Number.isFinite(Number(b.duck)) ? null : Number(b.duck); // a level turns ducking on, null turns it off
    const entry = entryOf(prj);
    const moved = ['start', 'duration', 'track', 'mediaStart'].some((k) => k in patch); // else only its sound changed
    const was = snapshot(prj.dir, entry, `before ${moved ? 'moving' : 'changing the sound of'} #${decodeURIComponent(x[2])}`, 'you');
    const attrs = updateClip(prj.dir, decodeURIComponent(x[2]), patch, entry);
    if (!attrs) return err(res, 404, `No clip with id ${x[2]} in ${entry}`);
    // A clip dragged past the end extends the composition so it stays visible.
    let comp = parseProject(prj.dir, entry);
    const end = Number(attrs['data-start']) + Number(attrs['data-duration'] || 0);
    if (comp && Number.isFinite(end) && comp.duration !== null && end > comp.duration + 1e-6) { updateRoot(prj.dir, { 'data-duration': end }, entry); comp = parseProject(prj.dir, entry); }
    snapshot(prj.dir, entry, `${moved ? 'moved' : 'changed the sound of'} #${decodeURIComponent(x[2])}`, 'you');
    store.touch(prj.id); store.save();
    return send(res, 200, { ok: true, attrs, composition: comp, undo: was?.file || null });
  }
  // The scissors: cut a clip of footage, sound or a picture in two at a composition time.
  if ((x = m(/^\/api\/projects\/([^/]+)\/clips\/([^/]+)\/split$/)) && req.method === 'POST') {
    const prj = store.project(x[1]); if (!prj?.dir) return err(res, 404, 'Project not found');
    const b = await readJson(req); const id = decodeURIComponent(x[2]); const entry = entryOf(prj);
    if (!Number.isFinite(Number(b.at))) return err(res, 400, 'Need "at": the composition time of the cut, in seconds');
    // A clip without data-duration ends with its file, so a cut past that would leave an empty piece.
    const clip = parseProject(prj.dir, entry)?.clips.find((c) => c.depth === 0 && c.id === id);
    const file = clip && clip.duration === null && clip.tag !== 'img' && clip.src ? resolveSrc(prj.dir, prj.assetsDir || null, clip.src, clip.fileAbs) : null;
    const was = snapshot(prj.dir, entry, `before cutting #${id}`, 'you');
    const r = splitClip(prj.dir, id, Number(b.at), entry, { seconds: file && fs.existsSync(file) ? probe(file).duration : null });
    if (r.error) return err(res, /^No clip/.test(r.error) ? 404 : 400, r.error);
    snapshot(prj.dir, entry, `cut #${id} at ${r.at}s`, 'you');
    store.touch(prj.id); store.save();
    return send(res, 200, { ok: true, ...r, composition: parseProject(prj.dir, entry), undo: was?.file || null });
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/clips\/([^/]+)$/)) && req.method === 'DELETE') {
    const prj = store.project(x[1]); if (!prj?.dir) return err(res, 404, 'Project not found');
    const id = decodeURIComponent(x[2]); const entry = entryOf(prj);
    const was = snapshot(prj.dir, entry, `before removing #${id}`, 'you');
    const r = removeClip(prj.dir, id, entry);
    if (r.error) return err(res, /^No clip/.test(r.error) ? 404 : 400, r.error);
    snapshot(prj.dir, entry, `removed #${id}`, 'you');
    store.touch(prj.id); store.save();
    return send(res, 200, { ok: true, ...r, composition: parseProject(prj.dir, entry), undo: was?.file || null });
  }
  // Closing a gap on the timeline: the clips after it all move earlier by its length, as one step.
  if ((x = m(/^\/api\/projects\/([^/]+)\/ripple$/)) && req.method === 'POST') {
    const prj = store.project(x[1]); if (!prj?.dir) return err(res, 404, 'Project not found');
    const b = await readJson(req); const entry = entryOf(prj);
    const ids = Array.isArray(b.ids) ? [...new Set(b.ids.filter((v) => typeof v === 'string' && v))] : []; const by = Number(b.by);
    if (!ids.length || !Number.isFinite(by) || by >= 0) return err(res, 400, 'Need "ids": the clips after the gap, and "by": minus the length of the gap in seconds');
    const was = snapshot(prj.dir, entry, 'before closing a gap', 'you');
    const r = shiftClips(prj.dir, ids, by, entry);
    if (r.error) return err(res, /^No clip/.test(r.error) ? 404 : 400, r.error);
    snapshot(prj.dir, entry, `closed a gap of ${Math.round(-by * 1000) / 1000}s`, 'you');
    store.touch(prj.id); store.save();
    return send(res, 200, { ok: true, ...r, composition: parseProject(prj.dir, entry), undo: was?.file || null });
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/visuals$/)) && req.method === 'GET') {
    const prj = store.project(x[1]); if (!prj?.dir) return err(res, 404, 'Project not found');
    return send(res, 200, { files: clipVisuals(prj) });
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/assets$/)) && req.method === 'GET') {
    const prj = store.project(x[1]); if (!prj?.dir) return err(res, 404, 'Project not found');
    ensureSfxKit(prj.dir);
    return send(res, 200, { assetsDir: prj.assetsDir || null, items: listAssets(prj), sfx: sfxCatalog(), analyzing: analyzing.get(prj.id)?.id || null });
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/assets\/analyze$/)) && req.method === 'POST') {
    const prj = store.project(x[1]); if (!prj?.dir) return err(res, 404, 'Project not found');
    if (!FFMPEG) return err(res, 501, 'Media analysis needs ffmpeg on PATH');
    const b = await readJson(req);
    const job = startAnalyze(prj, { force: !!b.force });
    return send(res, 202, { jobId: job.id });
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/clips$/)) && req.method === 'POST') {
    // Insert a media clip from the asset library (or a text/box element) into index.html.
    const prj = store.project(x[1]); if (!prj?.dir) return err(res, 404, 'Project not found');
    const b = await readJson(req);
    const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const start = Math.max(0, Number(b.start) || 0); const track = Number.isFinite(Number(b.track)) ? Number(b.track) : 1;
    const comp = parseProject(prj.dir, entryOf(prj)); const ids = new Set((comp?.clips || []).map((c) => c.id).filter(Boolean));
    let base = String(b.id || (b.src ? path.basename(b.src).replace(/\.[^.]+$/, '') : b.kind || 'clip')).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$|^(\d)/g, (mm, d) => (d ? 'c' + d : '')) || 'clip';
    let id = base, n = 2; while (ids.has(id)) id = `${base}-${n++}`;
    const dur = b.duration !== undefined && b.duration !== null ? ` data-duration="${Math.max(0.04, Number(b.duration))}"` : '';
    let html;
    if (b.src && kindOf(b.src) === 'video') html = `<video id="${id}" class="clip" src="${esc(b.src)}" data-start="${start}"${dur} data-track-index="${track}"${b.mediaStart ? ` data-media-start="${Number(b.mediaStart)}"` : ''}${b.muted ? ' muted' : ''} style="inset:0;width:100%;height:100%;object-fit:cover" playsinline></video>`;
    else if (b.src && kindOf(b.src) === 'audio') html = `<audio id="${id}" src="${esc(b.src)}" data-start="${start}"${dur} data-track-index="${track}" data-volume="${Number(b.volume ?? 0.8)}"${b.mediaStart ? ` data-media-start="${Number(b.mediaStart)}"` : ''}></audio>`;
    else if (b.src && kindOf(b.src) === 'image') html = `<img id="${id}" class="clip" src="${esc(b.src)}" data-start="${start}"${dur || ' data-duration="3"'} data-track-index="${track}" style="inset:0;width:100%;height:100%;object-fit:cover">`;
    else if (b.kind === 'text') html = `<p id="${id}" class="clip" data-start="${start}"${dur || ' data-duration="3"'} data-track-index="${track}" style="left:8%;right:8%;top:40%;margin:0;font-size:64px;font-weight:800;color:var(--brand-text,#fff)">${esc(b.text || 'Text')}</p>`;
    else return err(res, 400, 'Need a media src or kind "text"');
    const entry = entryOf(prj); const was = snapshot(prj.dir, entry, `before inserting ${id}`, 'you');
    if (!insertClipHtml(prj.dir, html, entry)) return err(res, 400, `No composition root in ${entry}`);
    const after = parseProject(prj.dir, entry); const end = start + (Number(b.duration) || 3);
    if (after && after.duration !== null && end > after.duration + 1e-6) updateRoot(prj.dir, { 'data-duration': end }, entry);
    snapshot(prj.dir, entry, `inserted ${id}`, 'you');
    store.touch(prj.id); store.save();
    return send(res, 201, { ok: true, id, composition: parseProject(prj.dir, entryOf(prj)), undo: was?.file || null });
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/frame$/))) {
    // A frame of the live composition (not a rendered version), for Live review notes and agents.
    const prj = store.project(x[1]); if (!prj?.dir) return err(res, 404, 'Project not found');
    // entry: another composition file of the project than the active one (one shot of a remake, a nested scene).
    let entry = entryOf(prj);
    if (q.entry) { const abs = safePath(prj.dir, q.entry); if (!abs || !/\.html?$/i.test(abs) || !fs.existsSync(abs)) return err(res, 404, 'No such composition file in this project'); entry = path.relative(prj.dir, abs).split(path.sep).join('/'); }
    try { const { buf } = await captureFrame({ pageUrl: pageUrlFor(prj.id, entry), t: Number(q.t || 0), width: Number(q.w || 1280) }); return send(res, 200, buf, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' }); }
    catch (e) { return err(res, 501, e.message); }
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/variants$/))) {
    const prj = store.project(x[1]); if (!prj?.dir) return err(res, 404, 'Project not found');
    if (req.method === 'GET') return send(res, 200, { active: entryOf(prj), variants: listVariants(prj.dir) });
    if (req.method === 'POST') {
      const b = await readJson(req);
      if (b.rename !== undefined) { const entry = b.entry || entryOf(prj); const name = renameVariant(prj.dir, entry, b.rename); if (!name) return err(res, 400, 'Could not rename (give a name)'); return send(res, 200, { active: entryOf(prj), variants: listVariants(prj.dir), name }); }
      if (b.activate) { if (!safePath(prj.dir, b.activate) || !fs.existsSync(safePath(prj.dir, b.activate))) return err(res, 404, 'No such composition'); store.updateProject(prj.id, { composition: b.activate === 'index.html' ? null : b.activate }); return send(res, 200, { active: entryOf(store.project(prj.id)), variants: listVariants(prj.dir) }); }
      const entry = createVariant(prj.dir, b.name || 'variant', b.from || entryOf(prj)); if (!entry) return err(res, 400, 'Could not create the variant');
      store.updateProject(prj.id, { composition: entry });
      return send(res, 201, { active: entry, variants: listVariants(prj.dir) });
    }
    if (req.method === 'DELETE') { const q2 = q.entry; if (!q2 || q2 === 'index.html') return err(res, 400, 'The main composition cannot be deleted'); const abs = safePath(prj.dir, q2); if (!abs || !/^variants\//.test(q2)) return err(res, 400, 'Not a variant'); try { fs.unlinkSync(abs); } catch {} if (entryOf(prj) === q2 || prj.composition === q2) store.updateProject(prj.id, { composition: null }); return send(res, 200, { active: entryOf(store.project(prj.id)), variants: listVariants(prj.dir) }); }
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/history$/))) {
    const prj = store.project(x[1]); if (!prj?.dir) return err(res, 404, 'Project not found');
    if (req.method === 'GET') return send(res, 200, { entry: entryOf(prj), items: listHistory(prj.dir, q.all ? null : entryOf(prj)).slice(0, 200) });
    if (req.method === 'POST') { const b = await readJson(req); if (!restoreSnapshot(prj.dir, b.file, entryOf(prj))) return err(res, 400, 'Could not restore'); store.touch(prj.id); store.save(); return send(res, 200, { ok: true, composition: parseProject(prj.dir, entryOf(prj)) }); }
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/brand$/))) {
    const prj = store.project(x[1]); if (!prj?.dir) return err(res, 404, 'Project not found');
    if (req.method === 'GET') return send(res, 200, readBrand(prj.dir) || writeBrand(prj.dir, {}));
    if (req.method === 'PUT') { const b = await readJson(req); const out = writeBrand(prj.dir, b); store.touch(prj.id); store.save(); return send(res, 200, out); }
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/chat$/)) && req.method === 'GET') {
    const prj = store.project(x[1]); if (!prj) return err(res, 404, 'Project not found');
    // A remake that has a shot left counts as waiting work: Studio follows the run that starts next.
    return send(res, 200, { chat: prj.chat || [], running: agents.get(prj.id)?.jobId || null, queued: (agentQueues.get(prj.id) || []).length + (prj.remake?.state === 'running' && !agents.has(prj.id) ? 1 : 0), sessionId: prj.agentSessionId || null, claude: findBin(CLAUDE_BIN), agent: agentOf(prj), remake: prj.remake || null });
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/agent$/)) && req.method === 'POST') {
    // The Studio chat: hands the message to the agent (Claude Code, or ChatGPT through Codex) running in the project folder.
    const prj = store.project(x[1]); if (!prj) return err(res, 404, 'Project not found');
    if (!prj.dir) return err(res, 400, 'Project has no composition folder');
    const b = await readJson(req);
    // A conversation belongs to the agent it started with: another agent starts its own.
    if (isAgent(b.agent) && b.agent !== prj.agent) { if (prj.agent || b.agent !== agentOf(prj)) prj.agentSessionId = null; prj.agent = b.agent; store.save(); }
    const kind = agentOf(prj);
    if (!hasAgent(kind)) return err(res, 501, `${AGENTS[kind].label} was not found on PATH (looked for "${AGENTS[kind].bin()}"). Install it with: ${AGENTS[kind].install}   then sign in: ${AGENTS[kind].signIn}`);
    let message = String(b.message || '').trim().slice(0, 20000);
    let noteIds = [];
    if (b.fromFeedback || b.fromNotes) {
      // Review → Studio: the open notes on a version (or specific live notes from the Studio stage) become the agent's
      // instruction, with annotated frames as local files it can open.
      let version = null, notes = [];
      if (b.fromNotes) { notes = (Array.isArray(b.fromNotes) ? b.fromNotes : [b.fromNotes]).map((id) => store.feedbackItem(id)).filter(Boolean); if (!notes.length) return err(res, 400, 'Notes not found'); }
      else { version = store.version(b.fromFeedback) || store.latestVersion(prj.id); if (!version) return err(res, 400, 'No version to take feedback from'); notes = store.feedback({ versionId: version.id }); if (!notes.some((f) => !f.replyTo && f.status !== 'done')) return err(res, 400, 'No open notes on this version'); }
      noteIds = notes.filter((f) => !f.replyTo && f.status !== 'done').map((f) => f.id);
      const brief = buildPrompt({ project: prj, version, feedback: notes, composition: parseProject(prj.dir, entryOf(prj)), baseUrl: baseUrl(req), dataDir: DATA });
      message = `Apply the review feedback below to the composition in this folder. Open the annotated frames (${kind === 'codex' ? 'they are image files: look at each one' : 'Read the image files'}) to see what each note points at. Change only what the notes ask for, keep everything else as it is, and follow MOTION.md. Do not render. When done, list what you changed per note (clip id, attribute, from → to).${b.message ? `\n\nExtra instruction from the reviewer: ${String(b.message).trim()}` : ''}\n\n${brief}`.slice(0, 60000);
    }
    // Images pasted, dropped or picked in the chat: saved into the project so the agent can open them and use them.
    let images = [];
    try { images = saveChatImages(prj, b.images); } catch (e) { return err(res, 400, e.message); }
    const typed = message;
    if (images.length) message = `${message || `Look at the attached image${images.length > 1 ? 's' : ''}.`}\n\n${chatImagesNote(images, kind)}`;
    if (!message) return err(res, 400, 'message is required');
    // The chat shows a short line for note handoffs; the full brief goes only to the agent.
    let shown = images.length ? typed : message;
    if (b.fromNotes) { const ns = (Array.isArray(b.fromNotes) ? b.fromNotes : [b.fromNotes]).map((id) => store.feedbackItem(id)).filter(Boolean); shown = `🎙 ${ns.map((n) => n.body || n.transcript || 'drawing').join(' · ').slice(0, 400)}${b.message ? ` — ${String(b.message).trim()}` : ''}`; }
    else if (b.fromFeedback) { const v = store.version(b.fromFeedback); const k = store.feedback({ versionId: v?.id }).filter((f) => !f.replyTo && f.status !== 'done').length; shown = `📝 Review notes on ${v?.label || 'the latest version'} (${k} open)${b.message ? ` — ${String(b.message).trim()}` : ''}`; }
    prj.chat = prj.chat || [];
    const userLine = { role: 'user', text: shown, at: new Date().toISOString(), author: b.author || null, ...(images.length ? { images } : {}) };
    // Busy? Queue it: it shows in the chat as queued and starts by itself when the current run finishes.
    if (agents.has(prj.id)) {
      const q = agentQueues.get(prj.id) || []; agentQueues.set(prj.id, q);
      userLine.queued = true; userLine.queueId = store.id('q');
      q.push({ queueId: userLine.queueId, message, shown, fresh: !!b.fresh, kind, noteIds, images });
      prj.chat.push(userLine); store.save();
      return send(res, 202, { queued: true, queueId: userLine.queueId, position: q.length, running: agents.get(prj.id)?.jobId || null, images });
    }
    prj.chat.push(userLine); store.save();
    const job = startAgentRun(prj, { message, shown, fresh: !!b.fresh, kind, noteIds, images });
    return send(res, 202, { jobId: job.id, images });
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/agent\/queue\/([^/]+)$/)) && req.method === 'DELETE') {
    const prj = store.project(x[1]); if (!prj) return err(res, 404, 'Project not found');
    const q = agentQueues.get(prj.id) || []; const i = q.findIndex((it) => it.queueId === x[2]);
    if (i < 0) return err(res, 404, 'That message already started or was removed');
    q.splice(i, 1); prj.chat = (prj.chat || []).filter((c) => c.queueId !== x[2]); store.save();
    return send(res, 200, { ok: true, queue: q.length });
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/agent\/cancel$/)) && req.method === 'POST') {
    const hnd = agents.get(x[1]); if (!hnd) return send(res, 200, { ok: false, running: false });
    hnd.cancelled = true; try { hnd.kill?.('Stopped by you.'); } catch {}
    return send(res, 200, { ok: true });
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/agent\/reset$/)) && req.method === 'POST') { const prj = store.project(x[1]); if (!prj) return err(res, 404, 'Project not found'); store.updateProject(prj.id, { agentSessionId: null, chat: [] }); return send(res, 200, { ok: true }); }
  if ((x = m(/^\/api\/jobs\/([^/]+)\/events$/))) {
    const job = jobs.get(x[1]); if (!job) return err(res, 404, 'Job not found');
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'Access-Control-Allow-Origin': '*' });
    const write = (line) => { if (line === null) { res.write(`event: done\ndata: ${JSON.stringify({ ok: job.ok, versionId: job.versionId, result: job.result, cost: job.cost, folder: job.folder || null, batch: job.batch || null, renderJobId: job.renderJobId || null, stopped: job.stopped || null, remake: job.remake || null })}\n\n`); res.end(); } else res.write(`data: ${JSON.stringify(line)}\n\n`); };
    for (const l of job.lines) write(l);
    if (job.done) return write(null);
    job.listeners.add(write); req.on('close', () => job.listeners.delete(write));
    return;
  }
  if ((x = m(/^\/api\/jobs\/([^/]+)$/))) { const job = jobs.get(x[1]); if (!job) return err(res, 404, 'Job not found'); return send(res, 200, { id: job.id, done: job.done, ok: job.ok, versionId: job.versionId, lines: job.lines }); }

  if ((x = m(/^\/api\/projects\/([^/]+)\/prompt$/))) {
    const prj = store.project(x[1]); if (!prj) return err(res, 404, 'Project not found');
    const version = q.versionId ? store.version(q.versionId) : store.latestVersion(prj.id);
    if (!version) return err(res, 404, 'No version to review');
    const composition = prj.dir ? parseProject(prj.dir, entryOf(prj)) : null;
    const text = buildPrompt({ project: prj, version, feedback: store.feedback({ versionId: version.id }), composition, baseUrl: baseUrl(req), dataDir: q.paths === 'local' ? path.join(DATA) : null });
    return send(res, 200, text, { 'Content-Type': 'text/markdown; charset=utf-8' });
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/composition$/))) {
    const prj = store.project(x[1]); if (!prj) return err(res, 404, 'Project not found');
    if (!prj.dir) return send(res, 200, null);
    const comp = parseProject(prj.dir, entryOf(prj));
    if (comp && q.t !== undefined) return send(res, 200, { at: Number(q.t), clips: clipsAt(comp, Number(q.t)).map((c) => ({ ...c, label: describeClip(c) })) });
    return send(res, 200, comp);
  }
  if ((x = m(/^\/api\/projects\/([^/]+)\/files$/))) {
    const prj = store.project(x[1]); if (!prj) return err(res, 404, 'Project not found');
    if (!prj.dir) return send(res, 200, { dir: null, files: [] });
    if (q.path !== undefined && req.method === 'PUT') {
      // Save a text file from the Studio editor (index.html, BRIEF.md, css…).
      const abs = safePath(prj.dir, q.path); if (!abs) return err(res, 403, 'Outside project');
      if (!/\.(html?|css|js|mjs|json|md|txt|svg|csv)$/i.test(abs)) return err(res, 400, 'Only text files can be saved here');
      const chunks = []; let size = 0; for await (const c of req) { size += c.length; if (size > 5 * 1024 * 1024) return err(res, 413, 'File too large'); chunks.push(c); }
      const relSaved = path.relative(prj.dir, abs);
      if (/\.html?$/i.test(abs) && fs.existsSync(abs)) snapshot(prj.dir, relSaved, 'before editing in Files', 'you');
      fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, Buffer.concat(chunks)); store.touch(prj.id); store.save();
      if (/\.html?$/i.test(abs)) snapshot(prj.dir, relSaved, 'edited in Files', 'you');
      return send(res, 200, { ok: true, composition: /\.html?$/i.test(abs) ? parseProject(prj.dir, entryOf(prj)) : undefined });
    }
    if (q.path !== undefined) {
      const abs = safePath(prj.dir, q.path); if (!abs) return err(res, 403, 'Outside project');
      let st; try { st = fs.statSync(abs); } catch { return err(res, 404, 'File not found'); }
      if (st.size > 2 * 1024 * 1024) return err(res, 413, 'File too large to show');
      return send(res, 200, fs.readFileSync(abs, 'utf8'), { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    return send(res, 200, { dir: prj.dir, files: listFiles(prj.dir) });
  }
  if ((x = m(/^\/api\/versions\/([^/]+)$/))) {
    const v = store.version(x[1]); if (!v) return err(res, 404, 'Version not found');
    if (req.method === 'GET') return send(res, 200, versionView(v));
    if (req.method === 'PATCH') { const b = await readJson(req); const patch = {}; if ('notes' in b) patch.notes = String(b.notes); if (b.label) patch.label = String(b.label).slice(0, 40); return send(res, 200, versionView(store.updateVersion(v.id, patch))); }
    if (req.method === 'DELETE') { try { fs.unlinkSync(v.filePath); } catch {} try { if (v.posterUrl) fs.unlinkSync(path.join(DATA, v.posterUrl.replace(/^\/media\//, ''))); } catch {} store.removeVersion(v.id); return send(res, 200, { ok: true }); }
  }
  if ((x = m(/^\/api\/versions\/([^/]+)\/frame$/))) {
    const v = store.version(x[1]); if (!v) return err(res, 404, 'Version not found');
    if (!FFMPEG) return err(res, 501, 'ffmpeg not available');
    const buf = frameAt(v.filePath, Number(q.t || 0), { width: Number(q.w || 1280) });
    if (!buf) return err(res, 500, 'Could not extract frame');
    return send(res, 200, buf, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=3600' });
  }
  if ((x = m(/^\/api\/versions\/([^/]+)\/reveal$/)) && req.method === 'POST') { const v = store.version(x[1]); if (!v) return err(res, 404, 'Version not found'); const f = v.renderPath && fs.existsSync(v.renderPath) ? v.renderPath : v.filePath; return send(res, 200, { ok: revealFile(f), path: f }); }
  if ((x = m(/^\/api\/versions\/([^/]+)\/download$/))) { const v = store.version(x[1]); if (!v) return err(res, 404, 'Version not found'); return serveFile(req, res, v.filePath, { download: true }); }

  if (p === '/api/feedback' && req.method === 'GET') return send(res, 200, store.feedback({ projectId: q.projectId, versionId: q.versionId, since: q.since, status: q.status }));
  if (p === '/api/feedback/wait' && req.method === 'GET') {
    const since = q.since || new Date().toISOString();
    const timeout = Math.min(45000, Math.max(1000, Number(q.timeout || 30000)));
    const check = () => store.feedback({ projectId: q.projectId, versionId: q.versionId, since }).filter((f) => !q.humanOnly || !f.postedByAgent);
    const now = check(); if (now.length) return send(res, 200, { items: now, timedOut: false });
    await new Promise((resolve) => {
      const timer = setTimeout(() => { waiters.delete(w); resolve(); }, timeout);
      const w = () => { if (check().length) { clearTimeout(timer); waiters.delete(w); resolve(); } };
      waiters.add(w); req.on('close', () => { clearTimeout(timer); waiters.delete(w); resolve(); });
    });
    const items = check();
    return send(res, 200, { items, timedOut: !items.length });
  }
  if (p === '/api/feedback' && req.method === 'POST') {
    const b = await readJson(req);
    // A note belongs to a rendered version, or (from Studio) to the live composition of a project.
    const version = b.versionId ? store.version(b.versionId) : null;
    const prj = version ? store.project(version.projectId) : store.project(b.projectId);
    if (!prj) return err(res, 400, 'versionId or projectId is required');
    const id = store.id('fb');
    const frames = [];
    for (const [i, fr] of (b.frames || []).entries()) {
      const file = path.join(DATA, 'frames', `${id}-${i}`); const mime = dataUrlToFile(fr.dataUrl, file); if (!mime) continue;
      const ext = extFor(mime) || '.png'; fs.renameSync(file, file + ext); frames.push({ time: fr.time ?? null, label: fr.label || null, url: `/media/frames/${id}-${i}${ext}` });
    }
    let audioUrl = null;
    if (b.audio) { const file = path.join(DATA, 'audio', id); const mime = dataUrlToFile(b.audio, file); if (mime) { const ext = extFor(mime) || '.webm'; fs.renameSync(file, file + ext); audioUrl = `/media/audio/${id}${ext}`; } }
    const refs = [];
    for (const [i, r] of (b.refs || []).entries()) { const file = path.join(DATA, 'refs', `${id}-${i}`); const mime = dataUrlToFile(r, file); if (!mime) continue; const ext = extFor(mime) || '.png'; fs.renameSync(file, file + ext); refs.push(`/media/refs/${id}-${i}${ext}`); }
    let clipContext = [];
    if (prj?.dir && typeof b.time === 'number') { const comp = parseProject(prj.dir, entryOf(prj)); clipContext = clipsAt(comp, b.time).map((c) => ({ id: c.id, tag: c.tag, start: c.start, duration: c.duration, track: c.track, label: describeClip(c) })); }
    const f = store.addFeedback({ id, projectId: prj.id, versionId: version ? version.id : null, live: !version, author: String(b.author || 'Anonymous').slice(0, 60), body: String(b.body || '').slice(0, 20000), time: typeof b.time === 'number' ? b.time : null, timeEnd: typeof b.timeEnd === 'number' ? b.timeEnd : null, kind: ['text', 'voice', 'drawing'].includes(b.kind) ? b.kind : 'text', tags: Array.isArray(b.tags) ? b.tags.slice(0, 10) : [], replyTo: typeof b.replyTo === 'string' && store.feedbackItem(b.replyTo) ? b.replyTo : null, postedByAgent: !!b.postedByAgent, transcript: b.transcript || null, visualReferences: Array.isArray(b.visualReferences) ? b.visualReferences : [], drawing: b.drawing || null, frames, audioUrl, refs, clipContext });
    notifyWaiters();
    return send(res, 201, f);
  }
  if ((x = m(/^\/api\/feedback\/([^/]+)$/))) {
    const f = store.feedbackItem(x[1]); if (!f) return err(res, 404, 'Feedback not found');
    if (req.method === 'GET') return send(res, 200, { ...f, replies: store.feedback({}).filter((r) => r.replyTo === f.id) });
    if (req.method === 'PATCH') { const b = await readJson(req); const patch = {}; if ('body' in b) patch.body = String(b.body).slice(0, 20000); if ('status' in b) patch.status = b.status === 'done' ? 'done' : 'open'; if ('tags' in b) patch.tags = Array.isArray(b.tags) ? b.tags.slice(0, 10) : []; if ('time' in b) patch.time = typeof b.time === 'number' ? b.time : null; if ('timeEnd' in b) patch.timeEnd = typeof b.timeEnd === 'number' ? b.timeEnd : null; const out = store.updateFeedback(f.id, patch); notifyWaiters(); return send(res, 200, out); }
    if (req.method === 'DELETE') { store.removeFeedback(f.id); return send(res, 200, { ok: true }); }
  }
  if (p === '/api/projects/detect' || p === '/api/hyperframes/detect') return send(res, 200, detectProject(q.path));
  if (p === '/api/agent/diagnose') { const prj = q.projectId ? store.project(q.projectId) : null; return send(res, 200, diagnose(isAgent(q.agent) ? q.agent : agentOf(prj), prj?.dir || ROOT)); }
  // Local speech-to-text for voice notes (the Mac app bundles whisper; voice never leaves the machine).
  if (p === '/api/transcribe' && req.method === 'POST') {
    const b = await readJson(req, 60 * 1024 * 1024);
    if (!canTranscribe()) return err(res, 501, 'Transcription is not available here (no whisper).');
    try { return send(res, 200, await transcribe(b.audio)); } catch (e) { return err(res, 500, e.message); }
  }
  if (p === '/api/capabilities') return send(res, 200, { transcribe: canTranscribe(), ffmpeg: FFMPEG, playwright: !!loadPlaywright(), claude: findBin(CLAUDE_BIN), encoders: ENCODERS, formats: availableFormats(ENCODERS), defaultFormat: DEFAULT_FORMAT, defaultAgent: agentOf(null), agents: Object.fromEntries(Object.entries(AGENTS).map(([k, v]) => [k, { label: v.label, account: v.account, available: findBin(v.bin()), install: v.install, signIn: v.signIn }])) });
  if (p === '/api/build') return send(res, 200, { version: appVersion(), started: STARTED, ...buildInfo() });
  if (p === '/api/guide') return send(res, 200, GUIDE, { 'Content-Type': 'text/markdown; charset=utf-8' });
  return err(res, 404, `No route ${req.method} ${p}`);
}

export const GUIDE = `# ChopChop agent playbook
ChopChop is a video studio and review workspace. A video is a project folder whose index.html is the composition (see videditor/skills/videditor/SKILL.md for the format). Humans leave timestamped notes (text, voice with pointing phrases, drawings over frames) on a rendered version. You read them, change the composition, render, and reply.

Loop:
1. feedback_list(project_id, status="open") → read every item. Use get_annotated_frame / get_frame when a note points at something ("this", "here") or has a drawing.
2. Timing lives in data-start / data-duration attributes in index.html. Each note lists which clips are on screen at its timestamp (composition_at gives the full list for any time).
3. Edit index.html in the project folder. Then render_version(project_id, notes="## Changes ...") renders it and registers the next version. (version_add is for an MP4 you produced some other way.)
5. For each note: feedback_post(reply_to=<id>, body="what changed") then feedback_update(id, status="done"). If you did not change it, reply why and leave it open.
6. wait_for_feedback(project_id) blocks until a human posts again, so you can keep iterating.
Never mark a note done without replying. Keep replies short and concrete (what, where, by how much).`;

// ---------- server
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (req.method === 'OPTIONS') return send(res, 204, '', { 'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS', 'Access-Control-Allow-Headers': '*' });
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (url.pathname.startsWith('/media/')) {
      const rel = decodeURIComponent(url.pathname.slice('/media/'.length));
      const abs = path.resolve(DATA, rel); if (!abs.startsWith(DATA)) return err(res, 403, 'Forbidden');
      return serveFile(req, res, abs);
    }
    const pf = /^\/project-files\/([^/]+)\/(.*)$/.exec(url.pathname);
    if (pf) {
      const prj = store.project(pf[1]); if (!prj?.dir) return err(res, 404, 'Not found');
      const relPath = decodeURIComponent(pf[2] || 'index.html');
      if (/^library\//.test(relPath)) { if (!prj.assetsDir) return err(res, 404, 'No asset folder linked'); const la = safePath(prj.assetsDir, relPath.slice('library/'.length)); if (!la) return err(res, 403, 'Forbidden'); return await serveMedia(req, res, la, url); }
      const abs = safePath(prj.dir, relPath); if (!abs) return err(res, 403, 'Forbidden');
      if (url.searchParams.get('duck') === '1' && /\.html?$/i.test(abs)) return send(res, 200, await duckCurves(prj, relPath), { 'Cache-Control': 'no-store' });
      if (url.searchParams.get('runtime') === '1' && /\.html?$/i.test(abs)) {
        // Serve the composition with the seekable runtime injected (Studio preview and renderer).
        let html; try { html = fs.readFileSync(abs, 'utf8'); } catch { return err(res, 404, 'Not found'); }
        const tag = '<script src="/engine/runtime.js"></script>';
        html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, tag + '</body>') : html + tag;
        if (!/data-real-time\b/.test(html)) { const clock = '<script src="/engine/clock.js"></script>'; html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + clock) : clock + html; }
        return send(res, 200, html, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      }
      return await serveMedia(req, res, abs, url); // awaited: a failure must answer 500, not leave the <video> waiting
    }
    if (url.pathname === '/favicon.ico') return serveFile(req, res, path.join(ROOT, 'img', 'icon.png')); // pages without their own icon link (a composition) ask for this one
    let rel = decodeURIComponent(url.pathname); if (rel === '/' || rel === '') rel = '/index.html';
    const abs = path.resolve(ROOT, '.' + rel);
    if (!abs.startsWith(ROOT) || abs.startsWith(DATA) || /\/(server|mcp|cli)\.mjs$|\/lib\/|\/tests\/|\/projects\/|\/node_modules\//.test(abs)) return err(res, 404, 'Not found');
    return serveFile(req, res, abs);
  } catch (e) {
    console.error(e); if (res.headersSent) return res.destroy(); // part of a file already went out: cut it, the browser reports a broken load
    return err(res, 500, e.message || 'Server error');
  }
});

seedDemo();
for (const p of store.db.projects) if (p.dir && fs.existsSync(p.dir)) { watchAssets(p); if (FFMPEG) startAnalyze(p); }
// A remake that was building when ChopChop was closed: its agent is gone. The shots it built are kept; Continue goes on.
for (const p of store.db.projects) if (p.remake) { if (p.remake.state === 'running') { p.remake.state = 'stopped'; p.remake.why = 'ChopChop was closed while it was building.'; } if (p.remake.building?.length) p.remake.building = []; }
// ---- images in the chat. Saved under assets/chat/ (they show in Assets and can go into the video); the agent gets their paths.
const CHAT_IMAGE_TYPES = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' };
const CHAT_IMAGE_MAX = 20 * 1024 * 1024;
function saveChatImages(prj, list) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw new Error('images must be a list');
  if (list.length > 8) throw new Error('Up to 8 images per message');
  // Check every image before writing any, so a bad one leaves nothing behind.
  const parsed = list.map((it) => {
    const d = parseDataUrl(typeof it === 'string' ? it : it?.data); const ext = d && CHAT_IMAGE_TYPES[d.mime];
    if (!ext) throw new Error('Only PNG, JPEG, WebP or GIF images can go in the chat');
    if (d.buffer.length > CHAT_IMAGE_MAX) throw new Error('Each image must be under 20 MB');
    return { d, ext, base: safeName(String(it?.name || '').replace(/\.[^.]*$/, '')).slice(0, 60) || 'image' };
  });
  if (!parsed.length) return [];
  const dir = path.join(prj.dir, 'assets', 'chat'); fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 13);
  return parsed.map(({ d, ext, base }) => {
    let name = `${stamp}-${base}${ext}`; for (let n = 2; fs.existsSync(path.join(dir, name)); n++) name = `${stamp}-${base}-${n}${ext}`;
    fs.writeFileSync(path.join(dir, name), d.buffer);
    return `assets/chat/${name}`;
  });
}
// The Mac app has its own updater; a git checkout is watched so the page can say when it is out of date.
const buildInfo = PACKAGED ? () => ({}) : trackBuild(ROOT);
const STARTED = new Date().toISOString();
// Claude Code opens the files itself; Codex is handed the pictures with the message (runCodex) and gets the paths to use them.
const chatImagesNote = (images, kind = 'claude') => `Images attached to this message (${kind === 'codex' ? 'you can see them; they are also saved in the project folder' : 'saved in the project folder; open each one with the Read tool before you answer'}):\n${images.map((p) => `- ${p}`).join('\n')}\nThey may be a reference or feedback (for example a screenshot of what to change), or something to put in the video: the message says which. To put one in the video, use its path as the src.`;
// ---- remake: a project that rebuilds a reference video (lib/reference.mjs). The agent builds one shot per run, each
// run a conversation of its own, and after the last shot one more run looks over the whole film. How far it got is
// kept on the project after every run, so that a stop, a usage limit or a restart loses nothing: it goes on with the
// next shot. prj.remake = { reference, name, shots, done, state: ready | running | stopped | done, why, versionId, notes }.
const runFfmpeg = (args) => new Promise((resolve) => { try { const c = spawn('ffmpeg', args, { stdio: 'ignore' }); c.on('error', () => resolve(false)); c.on('close', (code) => resolve(code === 0)); } catch { resolve(false); } });
async function createRemake({ src, fileName, name = '', notes = '' }) {
  const info = probeMedia(src); const no = referenceProblem(info); if (no) throw new Error(no);
  const title = String(name || '').trim().slice(0, 120) || fileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Remake';
  notes = String(notes || '').trim().slice(0, 2000);
  const dir = createProject(title, { base: PROJECTS, template: 'blank' });
  const refRel = `assets/reference${(path.extname(fileName) || '.mp4').toLowerCase()}`; const refAbs = path.join(dir, refRel);
  let prj = null; let copy = null; let shown = Promise.resolve(false);
  try {
    try { fs.renameSync(src, refAbs); } catch { fs.copyFileSync(src, refAbs); fs.unlinkSync(src); } // the upload becomes the project's file
    // Review plays the reference next to the renders, so it is shown written the way a render is (referenceCopy says
    // why): made while the video is studied. The project keeps the file as it came.
    copy = path.join(DATA, `reference-${Date.now()}.mp4`);
    shown = referenceCopy(refAbs, copy, { fps: info.fps, acodec: info.acodec, onLog: (t) => console.log(`[remake] ${title}: ${t}`) });
    const ref = await studyInWorker(refAbs, path.join(dir, REF_DIR), (t) => console.log(`[remake] ${title}: ${t}`));
    // The reference's sound becomes a file of its own: one clip in the composition, easy to swap for another.
    const soundRel = 'assets/reference-sound.m4a';
    const sound = ref.hasAudio && (await runFfmpeg(['-y', '-v', 'error', '-i', refAbs, '-vn', '-c:a', 'aac', '-b:a', '192k', path.join(dir, soundRel)])) ? soundRel : null;
    Object.assign(ref, { file: refRel, name: fileName, sound, notes });
    writeReference(dir, ref);
    writeRemake(dir, ref, { title, id: path.basename(dir) }); // index.html, an empty file per shot, an empty look
    fs.writeFileSync(path.join(dir, 'BRIEF.md'), `# ${title}\n\nA remake of the video ${fileName}: the same film, rebuilt as a composition that can be edited. REFERENCE.md lists its shots.\n${notes ? `\nWhat should be different from the reference: ${notes}\n` : ''}`);
    prj = store.addProject({ name: title, dir, assetsDir: null, tags: [], chat: [] });
    // Should that copy fail, the file itself is shown; one the browser cannot read (a .mov, ProRes, HEVC) as a plain
    // H.264 copy.
    let show = refAbs; let showName = fileName; const asMp4 = fileName.replace(/\.[^.]+$/, '') + '.mp4';
    if (await shown) { show = copy; showName = asMp4; }
    else if (!['.mp4', '.webm'].includes(path.extname(refAbs).toLowerCase()) || proxyReason(refAbs)) {
      if (await runFfmpeg(['-y', '-v', 'error', '-i', refAbs, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', copy])) { show = copy; showName = asMp4; }
      else fs.rmSync(copy, { force: true });
    }
    const v = registerVersion(prj, show, { notes: 'The video this project remakes.', source: 'reference', originalName: showName, label: 'Reference', number: 0, move: show !== refAbs });
    prj.remake = { reference: refRel, name: fileName, shots: ref.shots.length, look: false, built: [], building: [], checked: false, done: 0, state: 'ready', why: null, versionId: v.id, notes, createdAt: new Date().toISOString() };
    store.save();
    watchAssets(prj); startAnalyze(prj);
    return prj;
  } catch (e) { shown.stop?.(); if (copy) fs.rmSync(copy, { force: true }); if (prj) store.removeProject(prj.id); fs.rmSync(dir, { recursive: true, force: true }); throw e; }
}
// How far a remake is, as one number: the look, every shot that is built, and the last check.
const remakeCount = (rm) => { rm.done = (rm.look ? 1 : 0) + (rm.built || []).length + (rm.checked ? 1 : 0); rm.updatedAt = new Date().toISOString(); };
const remakeStop = (rm, why) => { if (rm.state === 'running') { rm.state = 'stopped'; rm.why = String(why).split('\n')[0].slice(0, 300); } };
// The look or the last check of a remake ended (each is one run of the agent): go on, or stop with the reason.
function remakeStepEnded(p, step, error) {
  const rm = p.remake; if (!rm) return;
  if (error) remakeStop(rm, error);
  else if (step === 'look') rm.look = true;
  else if (step === 'check') { rm.checked = true; rm.state = 'done'; rm.why = null; }
  remakeCount(rm);
}
// Start what a running remake does next, when the agent is free: the look, then the shots, then the last check.
// It is called when a run has ended, with nobody waiting for an answer: whatever goes wrong here stops the remake
// with the reason, and never the server.
function remakeNext(projectId) {
  try { return remakeStep(projectId); }
  catch (e) { console.error(`[remake] ${e?.stack || e}`); const rm = store.project(projectId)?.remake; if (rm?.state === 'running') { rm.state = 'stopped'; rm.why = `ChopChop could not go on with the remake: ${e.message}`; store.save(); } return false; }
}
function remakeStep(projectId) {
  const prj = store.project(projectId); const rm = prj?.remake;
  if (!rm || rm.state !== 'running' || agents.has(projectId) || (agentQueues.get(projectId) || []).length) return false;
  const halt = (why) => { rm.state = 'stopped'; rm.why = why; store.save(); return false; };
  if (!Array.isArray(rm.built)) return halt('This remake was started with an earlier ChopChop, which built it in another way. Make it again: New video, then Remake a video.');
  const ref = prj.dir ? loadReference(prj.dir) : null; if (!ref) return halt('The study of the reference video is missing from this project.');
  const kind = agentOf(prj); if (!hasAgent(kind)) return halt(`${AGENTS[kind].label} was not found on this computer.`);
  const total = ref.shots.length; rm.shots = total; rm.built = rm.built.filter((n) => n >= 1 && n <= total);
  const there = (files) => files.filter((f) => f && fs.existsSync(path.join(prj.dir, f)));
  const step = (name, shown, pics, message) => {
    prj.chat = prj.chat || []; prj.chat.push({ role: 'user', text: shown, at: new Date().toISOString(), author: 'ChopChop', remake: name, ...(pics.length ? { images: pics } : {}) }); store.save();
    // Claude Code opens the pictures itself; Codex is handed them with the message.
    startAgentRun(prj, { message, shown, fresh: true, kind, images: kind === 'codex' ? pics : [], remake: name });
    return true;
  };
  if (!rm.look) return step('look', '🎬 Remake: the look of the film', there([ref.sheet?.file]), lookPrompt(ref, { notes: rm.notes, kind }));
  if (rm.built.length < total) { remakeShots(prj, ref, kind); return true; }
  if (rm.checked) { rm.state = 'done'; remakeCount(rm); store.save(); return false; }
  const sheet = there([rm.sheet])[0] || null;
  return step('check', `🎬 Remake: all ${total} shots are built. Checking the whole film`, there([ref.sheet?.file, sheet]),
    finishPrompt(ref, { notes: rm.notes, kind, empty: ref.shots.map((s) => s.n).filter((n) => !shotIsBuilt(prj.dir, n)), frameUrl: frameUrlOf(prj), sheet }));
}
// Where an agent fetches a picture of this project's composition (null: no renderer on this computer).
const frameUrlOf = (prj) => (loadPlaywright() ? `http://127.0.0.1:${PORT}/api/projects/${prj.id}/frame` : null);
// The shots of a remake, several at a time: every shot is a file of its own, and an agent of its own builds it in a
// conversation of its own. This is one job for Studio to follow. While it runs, the project's agent is taken:
// messages wait until the shots are built.
const REMAKE_AGENTS = Math.max(1, Math.min(8, Math.round(Number(process.env.VIDEDITOR_REMAKE_AGENTS)) || 4));
function remakeShots(prj, ref, kind) {
  const rm = prj.remake; const total = ref.shots.length; const job = newJob('agent');
  const waiting = ref.shots.map((s) => s.n).filter((n) => !rm.built.includes(n));
  const side = Math.min(REMAKE_AGENTS, waiting.length);
  const runs = new Map(); // shot -> the agent that is building it
  const handle = { jobId: job.id, remake: 'shots', cancelled: false, kill: (why) => { for (const r of runs.values()) { try { r.kill?.(why); } catch {} } } };
  agents.set(prj.id, handle);
  const entry = entryOf(prj);
  for (const f of compositionFiles(prj.dir, entry)) snapshot(prj.dir, f, 'before the shots', 'you');
  const system = systemPrompt({ dir: prj.dir, composition: parseProject(prj.dir, entry), files: listFiles(prj.dir).filter((f) => !KIT_FILES.has(f.path)), assetsDir: prj.assetsDir || null, entry, variants: listVariants(prj.dir).map((v) => v.entry), connected: kind === 'codex' ? null : connectors() });
  const frameUrl = frameUrlOf(prj);
  let failed = null;
  const note = (ev = {}) => { rm.building = [...runs.keys()].sort((a, b) => a - b); remakeCount(rm); store.save(); job.push({ type: 'shot', ...ev, remake: { ...rm } }); };
  const build = async (n) => {
    const s = ref.shots[n - 1]; const pics = s.frames.map((f) => f.file).filter((f) => fs.existsSync(path.join(prj.dir, f)));
    const reply = { role: 'agent', text: '', tools: [], at: new Date().toISOString() };
    const run = runAgent(kind, {
      dir: prj.dir, system, sessionId: null, images: kind === 'codex' ? pics : [],
      prompt: shotPrompt(ref, n, { notes: rm.notes, kind, again: shotIsBuilt(prj.dir, n), frameUrl, alone: side === 1 }),
      onEvent: (ev) => {
        if (ev.type === 'text') { reply.tools.push({ note: ev.text }); reply.text = ev.text; }
        if (ev.type === 'tool') { reply.tools.push({ name: ev.name, detail: ev.detail }); job.push({ type: 'tool', name: `Shot ${n} · ${ev.name}`, detail: ev.detail }); }
      },
    });
    runs.set(n, run); note();
    const out = await run; runs.delete(n);
    if (!reply.text && out.result) reply.text = out.result;
    if (reply.tools.length && reply.tools[reply.tools.length - 1].note === reply.text) reply.tools.pop(); // the final reply is shown as the body, not as a step
    const why = out.error ? (handle.cancelled ? 'Stopped by you.' : out.error) : shotIsBuilt(prj.dir, n) ? null : `The agent ended shot ${n} without putting anything into ${shotFile(n)}.`;
    if (out.error) reply.error = out.error;
    if (why) { failed = failed || why; if (!handle.cancelled) console.error(`[remake] ${prj.name}: shot ${n}: ${why}`); }
    else { rm.built = [...new Set([...rm.built, n])].sort((a, b) => a - b); snapshot(prj.dir, shotFile(n), `shot ${n}`, 'agent'); }
    // A shot's line and its answer go into the chat together, when the shot ends: side by side they would mix.
    const p = store.project(prj.id);
    if (p) { p.chat = p.chat || []; p.chat.push({ role: 'user', text: `🎬 Remake: shot ${n} of ${total} (${clock(s.start)} to ${clock(s.end)})`, at: reply.at, author: 'ChopChop', remake: n, ...(pics.length ? { images: pics } : {}) }, reply); }
    note({ n, ok: !why });
  };
  // After an error no further shot is started; the ones that are being built are left to end.
  const worker = async () => { while (waiting.length && !failed && !handle.cancelled && rm.state === 'running') await build(waiting.shift()); };
  const end = (error = null) => {
    if (error || failed) remakeStop(rm, error || failed);
    rm.building = []; remakeCount(rm); store.save(); agents.delete(prj.id);
    if (error) job.push({ type: 'error', message: error });
    job.finish(!(error || failed), { result: '', remake: { ...rm } });
    setImmediate(() => { runNextQueued(prj.id); remakeNext(prj.id); });
  };
  (async () => {
    job.push({ type: 'status', message: `building ${waiting.length === 1 ? 'the last shot' : `${waiting.length} shots, ${side} at a time`}` });
    await Promise.all(Array.from({ length: side }, worker));
    // The film as it is now, laid out like the sheet of the reference: the last check sets the two side by side.
    if (!failed && rm.state === 'running' && rm.built.length === total) { job.push({ type: 'status', message: 'taking pictures of the film for the last check' }); rm.sheet = await remakeSheet(prj, ref); }
    end();
  })().catch((e) => { console.error(`[remake] ${e?.stack || e}`); end(e.message); });
  return job;
}
// One picture of the remake for every picture on the reference's sheet, at the same moments and in the same places.
async function remakeSheet(prj, ref) {
  const times = ref.sheet?.times; if (!times?.length || !loadPlaywright() || !FFMPEG) return null;
  const dir = path.join(prj.dir, REF_DIR); const files = [];
  try {
    for (const [i, t] of times.entries()) {
      const { buf } = await captureFrame({ pageUrl: pageUrlFor(prj.id, entryOf(prj)), t, reload: i === 0 });
      const f = path.join(dir, `remake-${String(i + 1).padStart(2, '0')}.jpg`); fs.writeFileSync(f, buf); files.push(f);
    }
    return contactSheet(files, path.join(dir, 'remake-sheet.jpg'), ref.sheet.cols) ? `${REF_DIR}/remake-sheet.jpg` : null;
  } catch (e) { console.error(`[remake] ${prj.name}: no picture of the film for the last check: ${e.message}`); return null; }
  finally { for (const f of files) fs.rmSync(f, { force: true }); }
}
// ---- agent runs. One at a time per project; messages sent meanwhile wait in agentQueues and start in order.
const agentQueues = new Map(); // projectId -> [{ queueId, message, shown, fresh, kind }]
function startAgentRun(prj, { message, shown, fresh = false, kind = 'claude', noteIds = [], images = [], remake = 0 }) {
    const b = { fresh };
    const job = newJob('agent');
    const entry = { role: 'agent', text: '', tools: [], at: new Date().toISOString() };
    const activeEntry = entryOf(prj);
    const hashBefore = compositionsHash(prj.dir); const versionsBefore = store.versions(prj.id).length;
    ensureSfxKit(prj.dir); // the agent works inside the project folder, so the sound effects must be there
    for (const f of compositionFiles(prj.dir, activeEntry)) snapshot(prj.dir, f, 'before agent run', 'you');
    writeTranscriptFiles(prj); // the composition may have changed since the last run
    const system = systemPrompt({ dir: prj.dir, composition: parseProject(prj.dir, activeEntry), files: listFiles(prj.dir).filter((f) => !KIT_FILES.has(f.path)) /* the agent's instructions already list the sound effects */, assetsDir: prj.assetsDir || null, entry: activeEntry, variants: listVariants(prj.dir).map((v) => v.entry), connected: kind === 'codex' ? null : connectors() });
    // Codex keeps the instructions a conversation started with, so a later message says what may be different by now.
    const resumeNote = `(From ChopChop: since your last turn the person may have changed the composition by hand, and files may have been added or removed. The active composition file is ${activeEntry}: read it again before you change it.)`;
    const handle = { jobId: job.id, kill: null, remake }; // remake: the step of a remake this run is ('look' or 'check'; 0: an ordinary message)
    agents.set(prj.id, handle);
    const onEvent = (ev) => {
      if (ev.type === 'text') { entry.tools.push({ note: ev.text }); entry.text = ev.text; }
      if (ev.type === 'tool') entry.tools.push({ name: ev.name, detail: ev.detail });
      if (ev.type === 'done') return; // emitted below, once
      job.push(ev);
    };
    (async () => {
      const resumeId = b.fresh ? null : prj.agentSessionId || null;
      let run = runAgent(kind, { dir: prj.dir, prompt: message, system, sessionId: resumeId, images, resumeNote, onEvent }); handle.kill = run.kill;
      let out = await run;
      if (out.error && resumeId && !handle.cancelled) {
        // The stored conversation could not be resumed (or died): start a fresh one instead of failing forever.
        job.push({ type: 'status', message: 'Previous conversation could not be resumed; starting a fresh one' });
        entry.text = ''; entry.tools = [];
        run = runAgent(kind, { dir: prj.dir, prompt: message, system, sessionId: null, images, onEvent }); handle.kill = run.kill;
        out = await run;
      }
      const p = store.project(prj.id);
      if (p) {
        if (!entry.text && out.result) entry.text = out.result;
        if (entry.tools.length && entry.tools[entry.tools.length - 1].note === entry.text) entry.tools.pop(); // the final reply is shown as the body, not as a step
        if (out.error) entry.error = out.error;
        p.chat.push(entry);
        // Keep the session only when the run succeeded, so a broken session never blocks the chat.
        p.agentSessionId = out.error ? null : (out.sessionId || p.agentSessionId || null);
        if (remake) remakeStepEnded(p, remake, out.error ? (handle.cancelled ? 'Stopped by you.' : out.error) : null);
        store.save();
      }
      if (out.error) console.error(`[agent] ${prj.name}: ${out.error}`);
      // Notes the agent has acted on leave the Studio timeline (they stay open in Review until someone marks them done).
      else for (const id of noteIds) store.updateFeedback(id, { handledAt: new Date().toISOString() });
      for (const f of new Set(listVariants(prj.dir).flatMap((v) => compositionFiles(prj.dir, v.entry)))) snapshot(prj.dir, f, (message.startsWith('Apply the review feedback') ? 'review notes' : remake ? `remake: ${remake}` : message.replace(/^🎙 /, '')).slice(0, 40), 'agent');
      agents.delete(prj.id);
      // A remake renders once, when its last check is done.
      const rj = out.error ? null : remake ? (p?.remake?.state === 'done' ? autoRenderIfChanged(prj, null, versionsBefore, 'the remake') : null) : autoRenderIfChanged(prj, hashBefore, versionsBefore, shown);
      const rm = remake && p?.remake ? { ...p.remake } : null;
      job.push({ type: 'done', result: out.result, cost: out.cost, sessionId: out.sessionId, renderJobId: rj?.id || null });
      job.finish(!out.error, { result: out.result, cost: out.cost, renderJobId: rj?.id || null, remake: rm });
      setImmediate(() => { runNextQueued(prj.id); remakeNext(prj.id); });
    })().catch((e) => { agents.delete(prj.id); const p = store.project(prj.id); if (remake && p) { remakeStepEnded(p, remake, e.message); store.save(); } job.push({ type: 'error', message: e.message }); job.finish(false); setImmediate(() => { runNextQueued(prj.id); remakeNext(prj.id); }); });
    return job;
}
function runNextQueued(projectId) {
  if (agents.has(projectId)) return;
  const q = agentQueues.get(projectId); const next = q?.shift(); if (!next) return;
  const prj = store.project(projectId); if (!prj?.dir) return;
  // Move the message down to where it actually starts, so each question sits right above its answer.
  const i = (prj.chat || []).findIndex((c) => c.queueId === next.queueId);
  if (i >= 0) { const [line] = prj.chat.splice(i, 1); delete line.queued; line.at = new Date().toISOString(); prj.chat.push(line); }
  store.save();
  startAgentRun(prj, next);
}
const canTranscribe = () => !!(FFMPEG && process.env.VIDEDITOR_WHISPER && process.env.VIDEDITOR_WHISPER_MODEL && fs.existsSync(process.env.VIDEDITOR_WHISPER) && fs.existsSync(process.env.VIDEDITOR_WHISPER_MODEL));
// audio: a data: URL (webm/opus, mp4, wav…). Returns { text, segments: [{ start, end, text }] } in seconds of audio.
async function transcribe(audio) {
  const d = parseDataUrl(audio); if (!d) throw new Error('send the recording as a data: URL');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-tr-'));
  try {
    const src = path.join(dir, 'in'); fs.writeFileSync(src, d.buffer);
    const wav = path.join(dir, 'in.wav');
    const conv = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', src, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav]);
    if (conv.status !== 0) throw new Error(`could not read the recording: ${String(conv.stderr).trim().split('\n').pop()}`);
    const base = path.join(dir, 'out');
    const r = await new Promise((resolve) => { const p = spawn(process.env.VIDEDITOR_WHISPER, ['-m', process.env.VIDEDITOR_WHISPER_MODEL, '-f', wav, '-oj', '-of', base, '-np', '-t', String(Math.max(2, Math.min(8, os.cpus().length - 1)))]); let e = ''; p.stderr.on('data', (d) => { e = (e + d).slice(-2000); }); p.on('error', (x) => resolve({ code: -1, e: x.message })); p.on('close', (code) => resolve({ code, e })); });
    if (r.code !== 0) throw new Error(`transcription failed: ${r.e.trim().split('\n').pop()}`);
    const j = JSON.parse(fs.readFileSync(`${base}.json`, 'utf8'));
    const segments = (j.transcription || []).map((x) => ({ start: (x.offsets?.from ?? 0) / 1000, end: (x.offsets?.to ?? 0) / 1000, text: String(x.text || '').replace(/\[[^\]]*\]|\([^)]*\)/g, '').trim() })).filter((x) => x.text);
    return { text: segments.map((x) => x.text).join(' '), segments };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
let listenTries = 0;
server.on('error', (e) => { if (e.code === 'EADDRINUSE' && ++listenTries < 40) { setTimeout(() => server.listen(PORT), 250); return; } console.error(`[videditor] could not listen on port ${PORT}: ${e.message}`); process.exit(1); });
server.listen(PORT, () => {
  console.log(`[videditor] v${appVersion()} http://localhost:${PORT}  home: ${HOME}`);
  console.log(`[videditor] ffmpeg: ${FFMPEG ? 'yes' : 'NO (install ffmpeg)'}  renderer: ${loadPlaywright() ? 'yes' : 'NO (run npm install in videditor/)'}  agent: ${Object.keys(AGENTS).filter(hasAgent).map((k) => AGENTS[k].label).join(', ') || 'NO (install Claude Code, or Codex for ChatGPT, for the Studio chat)'}`);
});
