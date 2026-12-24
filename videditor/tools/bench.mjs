#!/usr/bin/env node
// Times a render on this computer with three small films (10 seconds each, 1080p30): interface motion, a picture
// drawn by script on every frame, and footage with titles over it.
//
//   chopchop bench                  ChopChop alone
//   chopchop bench --hyperframes    also HyperFrames, on the same films (installed into a temporary folder; the first
//                                   time it downloads its own browser, a few hundred MB)
//   chopchop bench --sweep          also ChopChop at several numbers of workers, to see what suits this computer
//   options:  --runs 3   --hyperframes=0.10.63 (a version)   --keep (leave the films and renders where they are)
//
// The films are written the way both tools read them: timed clips, and a GSAP timeline that the renderer seeks.
// Each render is timed from asking for it to the file being there, one render at a time, same quality setting
// (CRF 18, each tool's own encoder preset). Nothing is sent anywhere; HyperFrames' usage reporting is off for these runs.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { availableMemory } from '../lib/render.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => { const a = args.find((x) => x === `--${name}` || x.startsWith(`--${name}=`)); return !a ? null : a.includes('=') ? a.slice(a.indexOf('=') + 1) : true; };
const value = (name) => { const v = flag(name); if (typeof v === 'string') return v; const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null; };
if (flag('help') || args.includes('-h')) { process.stdout.write(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 13).map((l) => l.replace(/^\/\/ ?/, '')).join('\n') + '\n'); process.exit(0); }
const RUNS = Math.max(1, Math.min(9, Number(value('runs')) || 3));
const HF_ASKED = flag('hyperframes'); const HF_VERSION = typeof HF_ASKED === 'string' ? HF_ASKED : 'latest';
let HF = !!HF_ASKED; let hfMissing = ''; // HyperFrames is left out, with the reason, when it cannot be installed
const KEEP = !!flag('keep'); const SWEEP = !!flag('sweep');
const FILMS = { ui: ['ui.html', 'Interface motion'], script: ['script.html', 'Drawn by script'], footage: ['footage.html', 'Footage'] };
const GSAP = '3.15.1';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (s = '') => process.stdout.write(s + '\n');
const note = (s) => process.stderr.write(`  ${s}\n`);
const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
const first = (s) => String(s || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
const die = (msg) => { process.stderr.write(`\n${msg}\n`); cleanup(); process.exit(1); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chopchop-bench-'));
let server = null;
function cleanup() { try { server?.kill(); } catch {} if (!KEEP) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} } }
process.on('SIGINT', () => { cleanup(); process.exit(130); });

// ---- what both tools render: the three films, the animation library they use, and ten seconds of test footage
function prepare() {
  if (sh('ffmpeg', ['-version']).status !== 0) die('ffmpeg was not found. ChopChop needs it to render: brew install ffmpeg');
  note('fetching the animation library the films use (GSAP, from npm)…');
  const packed = sh('npm', ['pack', `gsap@${GSAP}`, '--pack-destination', tmp, '--silent'], { cwd: tmp });
  const tgz = path.join(tmp, `gsap-${GSAP}.tgz`);
  if (packed.status !== 0 || !fs.existsSync(tgz) || sh('tar', ['-xzf', tgz, '-C', tmp, 'package/dist/gsap.min.js']).status !== 0) die(`Could not fetch GSAP ${GSAP} from npm (this needs the internet once): ${first(packed.stderr) || 'npm pack failed'}`);
  const gsap = path.join(tmp, 'package', 'dist', 'gsap.min.js');
  note('making ten seconds of 1080p test footage…');
  const clip = path.join(tmp, 'clip.mp4');
  const made = sh('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30,format=yuv420p', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000', '-t', '10', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-g', '250', '-c:a', 'aac', '-b:a', '128k', clip]);
  if (made.status !== 0) die(`ffmpeg could not make the test footage: ${first(made.stderr)}`);
  for (const tool of ['chopchop', ...(HF ? ['hyperframes'] : [])]) for (const [key, [file]] of Object.entries(FILMS)) {
    const dir = path.join(tmp, tool, key); fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    fs.copyFileSync(path.join(APP, 'tools', 'bench', file), path.join(dir, 'index.html')); fs.copyFileSync(gsap, path.join(dir, 'gsap.min.js'));
    if (key === 'footage') fs.copyFileSync(clip, path.join(dir, 'assets', 'clip.mp4'));
  }
}
// ffprobe's line is "300" in one version and "300," in another: take the number. If it says nothing, count by copying.
const framesOf = (file) => {
  const probe = (sh('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', file]).stdout.match(/\d+/) || [])[0];
  if (Number(probe)) return Number(probe);
  const copy = sh('ffmpeg', ['-hide_banner', '-i', file, '-map', '0:v:0', '-c', 'copy', '-f', 'null', '-']).stderr.match(/frame=\s*(\d+)/g);
  return copy ? Number(copy[copy.length - 1].replace(/\D+/g, '')) : '?';
};

// ---- ChopChop: its own server with a temporary home, so the person's videos are not touched
const cc = { base: '', projects: {}, said: {} };
const api = (method, p, body) => fetch(cc.base + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => { const t = await r.text(); try { return JSON.parse(t); } catch { return t; } });
async function startChopChop() {
  const port = await new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  cc.base = `http://localhost:${port}`;
  server = spawn(process.execPath, [path.join(APP, 'server.mjs')], { env: { ...process.env, VIDEDITOR_HOME: path.join(tmp, 'home'), VIDEDITOR_PORT: String(port), VIDEDITOR_NO_DEMO: '1', VD_PROFILE: '1' }, stdio: 'ignore' });
  for (let i = 0; i < 120; i++) { try { if ((await fetch(cc.base + '/api/state')).ok) return; } catch {} await sleep(250); }
  die('ChopChop\'s server did not start. Try: chopchop logs');
}
async function renderChopChop(key, workers = 'auto') {
  if (!cc.projects[key]) {
    const prj = await api('POST', '/api/projects', { dir: path.join(tmp, 'chopchop', key), name: `bench ${key}`, importRenders: false });
    if (!prj.id) die(`ChopChop could not open the ${key} film: ${JSON.stringify(prj).slice(0, 200)}`);
    cc.projects[key] = prj.id;
    // Opening a folder looks at its media once (cut times, contact sheet). That is not part of a render: wait it out.
    for (let i = 0; i < 240; i++) { const a = await api('GET', `/api/projects/${prj.id}/assets`); if (a && !a.analyzing && (a.items || []).every((x) => x.analyzed)) break; await sleep(500); }
  }
  const t0 = Date.now();
  const started = await api('POST', `/api/projects/${cc.projects[key]}/render`, { quality: 'looks', crf: 18, format: 'mp4-h264', workers, audio: true, notes: 'bench' });
  if (!started.jobId) return { ok: false, why: JSON.stringify(started).slice(0, 200) };
  // The render log is read ten times a second, and each line keeps the moment it was first seen: that is how the
  // time before the first frame and after the last one is told apart from the frames themselves.
  let job; const lines = []; const at = [];
  for (;;) {
    await sleep(100); job = await api('GET', `/api/jobs/${started.jobId}`);
    const logs = (job.lines || []).filter((l) => l.type === 'log').map((l) => l.text);
    for (let i = lines.length; i < logs.length; i++) { lines.push(logs[i]); at.push((Date.now() - t0) / 1000); }
    if (job.done || Date.now() - t0 > 30 * 60 * 1000) break;
  }
  const seconds = (Date.now() - t0) / 1000;
  const when = (re) => { const i = lines.findIndex((l) => re.test(l)); return i < 0 ? null : at[i]; };
  const began = when(/^profile, before the first frame/) ?? when(/^format:/); const ended = when(/^done in/);
  const said = { lines, workers: Number((lines.find((l) => / frames on \d+ worker/.test(l)) || '').match(/on (\d+) worker/)?.[1]) || null, before: began, frames: began !== null && ended !== null ? ended - began : null, after: ended !== null ? seconds - ended : null };
  if (workers === 'auto') cc.said[key] = said;
  const file = (lines.find((l) => /^done in/.test(l)) || '').split('→ ')[1]?.trim();
  return { ok: !!job.ok, seconds, file, said, why: job.ok ? '' : lines.slice(-2).join(' | ') };
}

// What ChopChop's browser draws with: a graphics card or software. This is what differs most between computers.
async function graphics() {
  let browser;
  try {
    const { launchBrowser, loadPlaywright } = await import('../lib/render.mjs');
    browser = await launchBrowser(loadPlaywright());
    const { gpu = {} } = await (await browser.newBrowserCDPSession()).send('SystemInfo.getInfo');
    const f = gpu.featureStatus || {}; const short = (v) => String(v || 'unknown').replace(/_/g, ' ');
    return `${gpu.auxAttributes?.glRenderer || gpu.devices?.[0]?.deviceString || 'unknown'} · compositing ${short(f.gpu_compositing)} · rasterization ${short(f.rasterization)} · video decode ${short(f.video_decode)}`;
  } catch (e) { return `unknown (${first(e.message).slice(0, 120)})`; } finally { await browser?.close().catch(() => {}); }
}

// ---- HyperFrames: installed into the temporary folder, run the way its own documentation says
// It is fastest with its own browser (a headless shell). A setting that points every tool at ordinary Chrome would
// slow only HyperFrames down, so those are left out for it; if it then cannot get its browser, they are given back.
const QUIET = { HYPERFRAMES_NO_TELEMETRY: '1', DO_NOT_TRACK: '1', HYPERFRAMES_NO_UPDATE_CHECK: '1', CI: '1' };
const ownBrowser = Object.fromEntries(Object.entries(process.env).filter(([k]) => !['PUPPETEER_EXECUTABLE_PATH', 'CHROME_PATH', 'CHROME_BIN'].includes(k)));
const hf = { bin: '', version: '', browser: '', said: {}, env: { ...ownBrowser, ...QUIET } };
// When it cannot be installed (no network, a registry that does not have that version yet), the benchmark goes on
// with ChopChop alone and says why, in npm's words.
function installHyperFrames() {
  note(`installing HyperFrames (${HF_VERSION}) into a temporary folder…`);
  const dir = path.join(tmp, 'hf'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"bench","private":true}');
  hf.bin = path.join(dir, 'node_modules', 'hyperframes', 'bin', 'hyperframes.mjs');
  const install = () => sh('npm', ['install', `hyperframes@${HF_VERSION}`, '--no-audit', '--no-fund', '--loglevel=error'], { cwd: dir, timeout: 10 * 60 * 1000 });
  let r = install();
  if (r.status !== 0 || !fs.existsSync(hf.bin)) { note('npm could not install it; trying once more…'); r = install(); }
  if (r.status !== 0 || !fs.existsSync(hf.bin)) {
    const why = `${r.stderr || ''}\n${r.error?.message || ''}`.split('\n').map((l) => l.replace(/^npm (error|ERR!)\s*/i, '').trim()).filter((l) => l && !/^A complete log of this run|debug-\d+\.log$|_logs\//.test(l)).slice(0, 4).join(' | ').replace(os.homedir(), '~').slice(0, 400);
    hfMissing = `HyperFrames (${HF_VERSION}) could not be installed, so only ChopChop was measured. npm said: ${why || 'nothing'}`;
    note(hfMissing); HF = false; return;
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', 'hyperframes', 'package.json'), 'utf8')); hf.version = pkg.version;
  const need = String(pkg.engines?.node || '').match(/>=\s*(\d+)(?:\.(\d+))?/); const [major, minor] = process.versions.node.split('.').map(Number);
  if (need && (major < Number(need[1]) || (major === Number(need[1]) && minor < Number(need[2] || 0)))) die(`HyperFrames ${hf.version} needs Node ${need[1]}.${need[2] || 0} or newer, and this is Node ${process.versions.node}. Update Node (brew upgrade node), or run the benchmark without --hyperframes.`);
  note('making sure HyperFrames has its browser (a download the first time)…');
  const ensure = () => sh(process.execPath, [hf.bin, 'browser', 'ensure'], { cwd: dir, env: hf.env, timeout: 15 * 60 * 1000 });
  let b = ensure();
  if (b.status !== 0) { note('HyperFrames could not get its own browser; it will use the one this computer points it at'); hf.env = { ...process.env, ...QUIET }; b = ensure(); }
  if (b.status !== 0) note(`HyperFrames found no browser (${first(b.stderr) || first(b.stdout)}); its renders will say why they fail`);
  hf.browser = first(sh(process.execPath, [hf.bin, 'browser', 'path'], { cwd: dir, env: hf.env, timeout: 60000 }).stdout.replace(/\x1b\[[0-9;]*m/g, '')).replace(os.homedir(), '~');
}
function renderHyperFrames(key, run) {
  const out = path.join(tmp, 'hyperframes', `${key}-${run}.mp4`);
  const t0 = Date.now();
  const r = sh(process.execPath, [hf.bin, 'render', path.join(tmp, 'hyperframes', key), '-o', out, '--crf', '18', '--workers', 'auto'], { cwd: path.join(tmp, 'hf'), env: hf.env, timeout: 30 * 60 * 1000 });
  const seconds = (Date.now() - t0) / 1000;
  const lines = `${r.stdout || ''}\n${r.stderr || ''}`.replace(/\x1b\[[0-9;]*m/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
  // Which way it took the frames is what differs between computers: keep its own summary of the render (the capture
  // route, the graphics it drew with, its stages), how many workers it chose, and any route it had to give up.
  const workers = (lines.map((l) => (l.match(/\((\d+) workers?\)/) || l.match(/"workerCount":(\d+)/) || [])[1]).find(Boolean));
  const summary = lines.find((l) => / capture · /.test(l) && /\bgpu\b/i.test(l)) || lines.find((l) => /rendered in [\d.]+s/.test(l));
  const gaveUp = [...new Set(lines.filter((l) => /falling back|fallback|probe failed|not supported|unsupported capture/i.test(l) && !/^@hf-/.test(l)).map((l) => l.replace(/\(\d+ ?ms\)| after \d+ ?ms/g, '').replace(/\s+/g, ' ').slice(0, 160)))].slice(0, 2);
  hf.said[key] = [workers && `${workers} workers`, summary, ...gaveUp].filter(Boolean);
  return { ok: r.status === 0 && fs.existsSync(out), seconds, file: out, why: r.status === 0 ? '' : lines.slice(-2).join(' | ').slice(0, 300) };
}

// ---- run, then say it in a form that can be pasted into a message
prepare();
const drawsWith = await graphics();
await startChopChop();
if (HF) installHyperFrames();
const tools = ['ChopChop', ...(HF ? ['HyperFrames'] : [])];
const times = {}; const frames = {}; const failed = [];
for (let run = 1; run <= RUNS; run++) for (const key of Object.keys(FILMS)) for (const tool of tools) {
  const r = tool === 'ChopChop' ? await renderChopChop(key) : renderHyperFrames(key, run);
  const id = `${tool}/${key}`;
  if (r.ok) { (times[id] ||= []).push(r.seconds); if (run === RUNS && r.file) frames[id] = framesOf(r.file); } else failed.push(`${tool}, ${FILMS[key][1]}, render ${run}: ${r.why}`);
  note(`${tool.padEnd(11)} ${FILMS[key][1].padEnd(17)} render ${run} of ${RUNS}: ${r.ok ? r.seconds.toFixed(1) + ' s' : 'FAILED'}`);
  await sleep(1500); // let the computer settle between renders
}

// ChopChop at several numbers of workers, one render each: what this computer's cores and graphics make of them.
const sweepCounts = (os.cpus().length <= 4 ? [1, 2, 3, 4] : os.cpus().length <= 8 ? [1, 2, 4, 6, 8] : [1, 2, 4, 6, 8, 10, 12]).filter((n) => n <= os.cpus().length);
const sweep = {};
if (SWEEP) for (const key of Object.keys(FILMS)) for (const n of sweepCounts) {
  const r = await renderChopChop(key, n);
  (sweep[key] ||= {})[n] = r.ok ? { seconds: r.seconds, frames: r.said.frames } : null;
  if (!r.ok) failed.push(`ChopChop, ${FILMS[key][1]}, ${n} workers: ${r.why}`);
  note(`ChopChop    ${FILMS[key][1].padEnd(17)} ${String(n).padStart(2)} workers: ${r.ok ? r.seconds.toFixed(1) + ' s' : 'FAILED'}`);
  await sleep(1500);
}

const mac = os.platform() === 'darwin' ? `macOS ${first(sh('sw_vers', ['-productVersion']).stdout)}` : `${os.type()} ${os.release()}`;
const chrome = (Object.values(cc.said).flatMap((x) => x.lines).find((l) => /^browser:/.test(l)) || '').replace(/^browser:\s*/, '');
const version = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')).version;
say(); say('---------------- ChopChop render benchmark ----------------');
say(`${mac} (${os.arch()}) · ${os.cpus()[0]?.model?.trim() || 'CPU'} · ${os.cpus().length} cores · ${Math.round(os.totalmem() / 2 ** 30)} GB`);
say(`ChopChop ${version}${HF ? ` · HyperFrames ${hf.version}` : ''} · ${chrome || 'browser unknown'} · ${first(sh('ffmpeg', ['-version']).stdout).split(' Copyright')[0]}`);
say(`ChopChop's browser draws with: ${drawsWith}`);
say(`Memory ChopChop counts on: ${(availableMemory() / 2 ** 30).toFixed(1)} GB (the system calls ${(os.freemem() / 2 ** 30).toFixed(1)} GB free)`);
say(`10-second films, 1920×1080 at 30 fps, MP4 at CRF 18. Seconds per render; ${RUNS} render${RUNS > 1 ? 's' : ''} each.`);
say();
say(`${'Film'.padEnd(18)}${'Renderer'.padEnd(13)}${Array.from({ length: RUNS }, (_, i) => `Run ${i + 1}`.padStart(7)).join('')}${'Median'.padStart(8)}  Frames`);
for (const [key, [, label]] of Object.entries(FILMS)) for (const tool of tools) {
  const t = times[`${tool}/${key}`] || [];
  say(`${(tool === tools[0] ? label : '').padEnd(18)}${tool.padEnd(13)}${Array.from({ length: RUNS }, (_, i) => (t[i]?.toFixed(1) ?? '-').padStart(7)).join('')}${(t.length ? median(t).toFixed(1) : '-').padStart(8)}  ${frames[`${tool}/${key}`] ?? '-'}`);
}
if (HF) { say(); for (const [key, [, label]] of Object.entries(FILMS)) { const a = times[`ChopChop/${key}`], b = times[`HyperFrames/${key}`]; if (a?.length && b?.length) { const x = median(a), y = median(b); say(`${label}: ${x <= y ? `HyperFrames takes ${Math.round((y / x - 1) * 100)}% longer than ChopChop` : `ChopChop takes ${Math.round((x / y - 1) * 100)}% longer than HyperFrames`}`); } } }
const sec = (v) => (v === null || v === undefined ? '?' : v.toFixed(1)) + ' s';
say(); say('Where ChopChop\'s time went in the last render of each film:');
for (const [key, [, label]] of Object.entries(FILMS)) {
  const x = cc.said[key]; if (!x) { say(`  ${label}: no report`); continue; }
  const json = (re) => x.lines.find((l) => re.test(l))?.replace(/^[^{]*/, '') || '?';
  say(`  ${label}: ${x.workers ?? '?'} worker${x.workers === 1 ? '' : 's'} · before the first frame ${sec(x.before)} · the frames ${sec(x.frames)} · after ${sec(x.after)}`);
  say(`      start-up, ms (first browser): ${json(/^profile, before the first frame/)}`);
  say(`      frames, ms (added up over the workers): ${json(/^profile \(summed/)}`);
}
if (SWEEP) {
  for (const [title, pick] of [['ChopChop by number of workers: seconds for the whole render (one render each)', (v) => v.seconds], ['The same renders: seconds for the frames alone', (v) => v.frames]]) {
    say(); say(title);
    say(`${'Workers'.padEnd(18)}${sweepCounts.map((n) => String(n).padStart(7)).join('')}`);
    for (const [key, [, label]] of Object.entries(FILMS)) say(`${label.padEnd(18)}${sweepCounts.map((n) => { const v = sweep[key]?.[n]; const x = v ? pick(v) : null; return (x === null || x === undefined ? '-' : x.toFixed(1)).padStart(7); }).join('')}`);
  }
}
if (HF) { say(); say(`HyperFrames' browser: ${hf.browser || 'unknown'}`); say('What HyperFrames said about its last render of each film:'); for (const [key, [, label]] of Object.entries(FILMS)) say(`  ${label}: ${(hf.said[key] || []).join(' · ') || 'nothing'}`); }
if (hfMissing) { say(); say(hfMissing); say('A version that installed before can be named: --hyperframes=0.10.62'); }
if (failed.length) { say(); say('Failed:'); for (const f of failed) say(`  ${f}`); }
say('------------------------------------------------------------');
if (KEEP) say(`The films and the renders are in ${tmp}`);
cleanup();
process.exit(failed.length ? 1 : 0);
