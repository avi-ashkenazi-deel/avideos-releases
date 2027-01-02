// node --test videditor/tests/unit.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseProject, clipsAt, detectProject, describeClip, parseAttrs, updateClip, createProject } from '../lib/composition.mjs';
import { buildPrompt, describeDrawing } from '../lib/prompt.mjs';
import { fitCapture, launchBrowser, loadPlaywright, soundPlan, silentReason, checkFootage, whyNotLoaded, footageWarnings, mixFilters, soundShape } from '../lib/render.mjs';
import { SFX_DIR, sfxCatalog, sfxWav, ensureSfxKit } from '../lib/sfx.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const example = path.join(here, '..', 'examples', 'launch');

test('detects the example composition project', () => {
  const d = detectProject(example);
  assert.equal(d.ok, true); assert.equal(d.isComposition, true);
  assert.equal(detectProject(here).ok, false);
});

test('parses attributes with and without quotes', () => {
  assert.deepEqual(parseAttrs(`id="a" data-start='1.5' muted data-x=7`), { id: 'a', 'data-start': '1.5', muted: '', 'data-x': '7' });
});

test('parses root composition and clips', () => {
  const c = parseProject(example);
  assert.equal(c.id, 'launch'); assert.equal(c.width, 1280); assert.equal(c.duration, 6); assert.equal(c.fps, 30);
  const title = c.clips.find((x) => x.id === 'title');
  assert.equal(title.start, 2.2); assert.equal(title.duration, 3.8); assert.equal(title.track, 2); assert.equal(title.text, 'Launch day');
  const mark = c.clips.find((x) => x.id === 'mark'); assert.equal(mark.start, 0.2); assert.equal(mark.track, 1);
  const music = c.clips.find((x) => x.id === 'music'); assert.equal(music.volume, 0.5); assert.equal(music.hasAudio, true);
});

test('parses nested compositions with time offsets', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-'));
  fs.mkdirSync(path.join(dir, 'compositions'));
  fs.writeFileSync(path.join(dir, 'index.html'), `<div data-composition-id="root" data-duration="5" data-width="100" data-height="50"><div data-composition-id="sting" data-composition-src="compositions/sting.html" data-start="2" data-duration="2" data-track-index="1"></div></div>`);
  fs.writeFileSync(path.join(dir, 'compositions', 'sting.html'), `<div data-composition-id="sting" data-start="0"><div id="mark" data-start="0.5" data-duration="1"></div></div>`);
  const c = parseProject(dir);
  const mark = c.clips.find((x) => x.id === 'mark');
  assert.equal(mark.depth, 1); assert.equal(mark.start, 2.5); assert.equal(mark.parent, 'sting'); assert.equal(mark.track, 1);
  fs.rmSync(dir, { recursive: true });
});

test('updateClip rewrites timing attributes in place and keeps everything else', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-'));
  fs.cpSync(example, dir, { recursive: true });
  const attrs = updateClip(dir, 'title', { start: 1, duration: 4.5 });
  assert.equal(attrs['data-start'], '1'); assert.equal(attrs['data-duration'], '4.5'); assert.equal(attrs.class, 'clip');
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  assert.match(html, /<h1 id="title" class="clip" data-start="1" data-duration="4.5" data-track-index="2">Launch day<\/h1>/);
  assert.equal(updateClip(dir, 'nope', { start: 1 }), null);
  const added = updateClip(dir, 'music', { track: 5 }); assert.equal(added['data-track-index'], '5');
  fs.rmSync(dir, { recursive: true });
});

test('createProject copies the template and fills placeholders', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-'));
  const dir = createProject('My First Video!', { base, width: 1080, height: 1920, fps: 25 });
  assert.equal(path.basename(dir), 'my-first-video');
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  assert.match(html, /data-composition-id="my-first-video"/); assert.match(html, /data-width="1080" data-height="1920" data-fps="25"/); assert.match(html, />My First Video!</);
  assert.ok(fs.existsSync(path.join(dir, 'assets'))); assert.ok(fs.existsSync(path.join(dir, 'renders')));
  const dir2 = createProject('My First Video!', { base }); assert.equal(path.basename(dir2), 'my-first-video-2');
  fs.rmSync(base, { recursive: true });
});

test('clipsAt returns what is on screen, topmost track first', () => {
  const c = parseProject(example);
  const at3 = clipsAt(c, 3.5).map((x) => x.id || x.compositionId);
  assert.deepEqual(at3, ['music', 'title', 'tagline', 'bg']);
  const at1 = clipsAt(c, 1).map((x) => x.id || x.compositionId);
  assert.ok(at1.includes('mark') && !at1.includes('title'));
  assert.match(describeClip(c.clips.find((x) => x.id === 'title')), /#title \(h1, 0:02.20–0:06.00; “Launch day”, track 2\)/);
});

test('prompt lists open feedback with on-screen clips and the response loop', () => {
  const c = parseProject(example);
  const project = { id: 'prj_1', name: 'Launch', dir: example };
  const version = { id: 'ver_1', label: 'v1', number: 1, mediaUrl: '/media/media/ver_1.mp4', duration: 6, width: 1280, height: 720, notes: 'first' };
  const feedback = [
    { id: 'fb_1', author: 'Avi', kind: 'voice', status: 'open', time: 2.4, timeEnd: 4.1, body: 'Title too late', transcript: 'this comes in late', visualReferences: [{ phrase: 'this', time: 2.6 }], drawing: { color: '#ff4d4d', strokes: [{ tool: 'ellipse', points: [[0.3, 0.4, 0], [0.7, 0.6, 0]] }] }, frames: [{ url: '/media/frames/fb_1-0.jpg', time: 2.4, label: 'annotated frame' }], tags: ['timing'] },
    { id: 'fb_2', author: 'Dana', kind: 'text', status: 'done', time: 0.2, body: 'done item' },
    { id: 'fb_3', author: 'Agent', kind: 'text', status: 'open', time: null, body: 'Will do', replyTo: 'fb_1', postedByAgent: true },
  ];
  const text = buildPrompt({ project, version, feedback, composition: c, baseUrl: 'http://localhost:8787' });
  assert.match(text, /## Open feedback \(1\)/);
  assert.match(text, /\[0:02.40–0:04.10\] Title too late/);
  assert.match(text, /On screen at 0:02.40: .*#title/);
  assert.match(text, /Pointing phrases: "this" at 0:02.60/);
  assert.match(text, /Drawing: 1 ellipse in the center of frame/);
  assert.match(text, /Reply from Agent \(agent\): Will do/);
  assert.doesNotMatch(text, /done item/);
  assert.match(text, /render_version/);
  assert.match(text, /index.html/);
});

test('describeDrawing names the region', () => {
  assert.equal(describeDrawing({ color: 'red', strokes: [{ tool: 'arrow', points: [[0.05, 0.05, 0], [0.2, 0.1, 0]] }] }), '1 arrow in the top-left of frame (red)');
});

import { resolveSrc, insertClipHtml, brandCss, writeBrand, readBrand, updateRoot } from '../lib/composition.mjs';
import { scanMedia, probeMedia, detectScenes, analyzeAudio, analyzeFile, writeManifest, analysisDirFor, kindOf } from '../lib/analyze.mjs';
import { spawnSync } from 'node:child_process';

test('resolveSrc maps library/ to the linked folder and relative paths to the composition file', () => {
  assert.equal(resolveSrc('/p', '/lib', 'library/a.mp4'), path.resolve('/lib/a.mp4'));
  assert.equal(resolveSrc('/p', null, 'library/a.mp4'), null);
  assert.equal(resolveSrc('/p', null, 'assets/x.wav'), path.resolve('/p/assets/x.wav'));
  assert.equal(resolveSrc('/p', null, '../assets/x.wav', '/p/compositions/s.html'), path.resolve('/p/assets/x.wav'));
  assert.equal(resolveSrc('/p', null, 'https://cdn/x.mp4'), null);
});

test('insertClipHtml adds a clip after the root opening tag; updateRoot changes the duration', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-'));
  fs.cpSync(example, dir, { recursive: true });
  assert.ok(insertClipHtml(dir, '<img id="shot" class="clip" src="library/a.png" data-start="1" data-duration="2" data-track-index="1">'));
  const c = parseProject(dir); const shot = c.clips.find((x) => x.id === 'shot');
  assert.equal(shot.start, 1); assert.equal(shot.src, 'library/a.png');
  updateRoot(dir, { 'data-duration': 9 }); assert.equal(parseProject(dir).duration, 9);
  fs.rmSync(dir, { recursive: true });
});

test('brand.json round-trips to CSS variables', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-'));
  const b = writeBrand(dir, { colors: { primary: '#ff6a00' }, font: { family: 'Georgia' } });
  assert.equal(b.colors.primary, '#ff6a00'); assert.equal(b.colors.background, '#101218');
  const css = fs.readFileSync(path.join(dir, 'brand.css'), 'utf8');
  assert.match(css, /--brand-primary: #ff6a00;/); assert.match(css, /--brand-font: Georgia;/);
  assert.equal(readBrand(dir).font.family, 'Georgia'); assert.match(brandCss({}), /--brand-logo: none;/);
  fs.rmSync(dir, { recursive: true });
});

test('media analysis: scan, cuts, keyframes, tempo and manifest', { timeout: 120000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-media-'));
  const clip = path.join(dir, 'clip.mp4'); const music = path.join(dir, 'beat.wav');
  let r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=4', '-filter_complex', '[0:v]split=2[a][b];[a]trim=0:2,setpts=PTS-STARTPTS[a1];[b]trim=2:4,setpts=PTS-STARTPTS,negate[b1];[a1][b1]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-c:v', 'libx264', '-preset', 'veryfast', clip]);
  assert.equal(r.status, 0, 'test clip made');
  r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'anoisesrc=d=12:c=pink:a=0.5', '-af', "aeval='val(0)*gt(mod(t\\,0.5)\\,0.45)',volume=3", '-ar', '22050', music]);
  assert.equal(r.status, 0, 'test music made');
  const items = scanMedia(dir, { prefix: 'library' });
  assert.deepEqual(items.map((i) => [i.rel, i.kind]), [['library/beat.wav', 'audio'], ['library/clip.mp4', 'video']]);
  assert.equal(probeMedia(clip).width, 320);
  const cuts = detectScenes(clip); assert.ok(cuts.some((t) => Math.abs(t - 2) < 0.15), `cut found near 2s (${cuts})`);
  const a = analyzeAudio(music); assert.ok(Math.abs(a.bpm - 120) < 1.5, `120 BPM detected (${a.bpm})`); assert.ok(a.confidence > 0.15);
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-proj-'));
  const recs = items.map((it) => analyzeFile(it, analysisDirFor(projectDir, it)));
  const video = recs.find((x) => x.kind === 'video');
  assert.ok(video.frames.length >= 3 && video.sheet && fs.existsSync(path.join(projectDir, video.sheet)), 'keyframes and contact sheet written');
  writeManifest(projectDir, recs, { libraryDir: dir });
  const md = fs.readFileSync(path.join(projectDir, 'MEDIA.md'), 'utf8');
  assert.match(md, /## library\/clip.mp4/); assert.match(md, /Cuts at:/); assert.match(md, /Tempo: 1(19|20|21)/);
  assert.equal(kindOf('x.webp'), 'image');
  fs.rmSync(dir, { recursive: true }); fs.rmSync(projectDir, { recursive: true });
});

test('transcripts: words become sentences; source times map to composition time', async () => {
  const { toSentences, mapToComposition } = await import('../lib/transcribe.mjs');
  const w = (start, end, text) => ({ start, end, text });
  const segs = toSentences([{ start: 0, end: 20, text: 'x', words: [w(0, 0.5, 'Hello'), w(0.5, 1, 'there.'), w(1.1, 1.5, 'This'), w(1.5, 2, 'is'), w(2, 2.5, 'a'), w(3.6, 4, 'test,'), w(4, 4.5, 'ok?')] }]);
  assert.deepEqual(segs.map((s) => s.text), ['Hello there.', 'This is a', 'test, ok?']); // split at "." and at the 1.1 s pause
  const tr = { segments: segs };
  // The clip plays source 1.5–20 s from composition 10 s: the first sentence is gone, the second is cut mid-way.
  const lines = mapToComposition([{ id: 'a', tag: 'video', src: 'a.mp4', hasAudio: true, start: 10, duration: 18.5, mediaStart: 1.5 }, { id: 'm', tag: 'video', src: 'a.mp4', hasAudio: false, start: 0, duration: 5, mediaStart: 0 }], () => '/a.mp4', () => tr);
  assert.deepEqual(lines.map((l) => [l.text, l.t0, l.partial]), [['is a', 10, true], ['test, ok?', 12.1, false]]);
});

test('timeline filmstrip plan: short files get a frame every half second, long ones at most 300 frames', async () => {
  const { stripPlan } = await import('../lib/visuals.mjs');
  assert.deepEqual(stripPlan(32), { interval: 0.5, count: 64, cols: 20, rows: 4 });
  const long = stripPlan(1800); assert.equal(long.count, 300); assert.equal(long.interval, 6); assert.equal(long.rows, 15);
  assert.deepEqual(stripPlan(0.2), { interval: 0.5, count: 1, cols: 1, rows: 1 });
});

test('connectors: a Jam server in Claude Code opens read-only tools and a prompt section; nothing else does', async () => {
  const { connectors, systemPrompt } = await import('../lib/agent.mjs');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-home-'));
  assert.deepEqual(connectors([home]), [], 'no Claude Code config, no connectors');
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: {
    'dugma-jam': { type: 'http', url: 'https://jam.example.test/api/mcp', headers: { Authorization: 'Bearer secret-value' } },
    jam: { type: 'http', url: 'https://mcp.other.test/mcp' }, // another product that happens to be called Jam
    files: { command: 'node', args: ['server.js'] },
  } }));
  const found = connectors([undefined, home]);
  assert.equal(found.length, 1); assert.equal(found[0].server, 'dugma-jam');
  assert.ok(found[0].tools.includes('mcp__dugma-jam__get_board_files'));
  assert.ok(found[0].tools.every((t) => /^mcp__dugma-jam__(list_|get_|canvas_get_)/.test(t)), 'read-only tools only');
  assert.ok(!JSON.stringify(found).includes('secret-value'), 'credentials are never carried along');
  const base = { dir: home, composition: null, files: [] };
  const on = systemPrompt({ ...base, connected: found });
  assert.match(on, /## Jam\nJam is connected/); assert.match(on, /mcp__dugma-jam__…/); assert.match(on, /curl -fL -o "assets\//);
  assert.match(systemPrompt({ ...base, connected: [] }), /## Jam\nNo Jam connector is set up/);
  assert.doesNotMatch(systemPrompt(base), /## Jam/, 'agents without Claude Code connectors get no Jam section');
  fs.rmSync(home, { recursive: true });
});

test('build tracking: tells an update to pull, a server to restart, and local commits apart', async () => {
  const { buildState, trackBuild } = await import('../lib/build.mjs');
  assert.deepEqual(buildState({ loaded: 'a', disk: 'a', remote: 'a', hasRemote: true }), { restart: false, update: false });
  assert.deepEqual(buildState({ loaded: 'a', disk: 'b', remote: 'b', hasRemote: true }), { restart: true, update: false }, 'pulled, not restarted');
  assert.deepEqual(buildState({ loaded: 'a', disk: 'a', remote: 'b', hasRemote: false }), { restart: false, update: true }, 'remote is ahead');
  assert.deepEqual(buildState({ loaded: 'a', disk: 'a', remote: '', hasRemote: false }), { restart: false, update: false }, 'offline: no claim');
  assert.deepEqual(trackBuild(os.tmpdir())(), {}, 'not a git checkout: nothing to report');

  const { execFileSync } = await import('node:child_process');
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-build-')); const origin = path.join(top, 'origin'); const copy = path.join(top, 'copy');
  const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const commit = (dir, name) => { fs.writeFileSync(path.join(dir, name), name); git(dir, 'add', '.'); git(dir, 'commit', '-qm', name); };
  fs.mkdirSync(origin); git(origin, 'init', '-q', '-b', 'main'); commit(origin, 'one');
  execFileSync('git', ['clone', '-q', origin, copy]);
  const info = trackBuild(copy, { everyMs: 150 }); const settle = () => new Promise((r) => setTimeout(r, 700));
  await settle();
  assert.deepEqual([info().restart, info().update], [false, false], 'fresh clone is current');
  assert.match(info().commit, /^[0-9a-f]{7}$/);
  commit(origin, 'two'); await settle();
  assert.deepEqual([info().restart, info().update], [false, true], 'the remote moved on: update available');
  git(copy, 'pull', '-q', '--ff-only'); await settle();
  assert.deepEqual([info().restart, info().update], [true, false], 'pulled while running: restart to finish');
  commit(copy, 'local'); await settle();
  assert.equal(info().update, false, 'a local commit on top is not "behind"');
  fs.rmSync(top, { recursive: true });
});

test('a drawn line belongs to its moment: full while fresh, gone a second after, back when the video returns', async () => {
  const { strokeAlpha, HOLD } = await import('../js/draw.js');
  const pen = { tool: 'pen', points: [[0.1, 0.1, 4.0], [0.2, 0.2, 4.4], [0.3, 0.3, 4.8]] };
  assert.equal(strokeAlpha(pen, 4.2), 1, 'visible while it is being drawn');
  assert.equal(strokeAlpha(pen, 4.8), 1, 'visible when the pen lifts');
  assert.equal(strokeAlpha(pen, 5.3), 1, 'still there half a second later');
  assert.ok(strokeAlpha(pen, 5.7) > 0 && strokeAlpha(pen, 5.7) < 1, 'fading near the end');
  assert.equal(strokeAlpha(pen, 4.8 + HOLD), 0, 'gone one second after the pen lifted');
  assert.equal(strokeAlpha(pen, 30), 0, 'stays gone as the video continues');
  assert.equal(strokeAlpha(pen, 2), 0, 'not shown before its moment');
  const paused = { tool: 'rect', points: [[0.1, 0.1, 7], [0.5, 0.5, 7]] };
  assert.equal(strokeAlpha(paused, 7), 1, 'a line drawn on a paused frame stays while the video is paused there');
});

test('a frame is captured whole when the browser window is shorter than the composition (a Mac screen)', { skip: !loadPlaywright() && 'Playwright is not installed' }, async (t) => {
  const W = 640, H = 480;
  const browser = await launchBrowser(loadPlaywright());
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 240 }, deviceScaleFactor: 1 });
    await page.goto('data:text/html,' + encodeURIComponent(`<!doctype html><html><head><style>html,body{margin:0;background:#000;overflow:hidden}#stage{width:${W}px;height:${H}px;background:#fff}</style></head><body><div id="stage"></div></body></html>`));
    await page.setViewportSize({ width: W, height: H });
    const cdp = await page.context().newCDPSession(page);
    const paint = (c) => page.evaluate((c) => { document.getElementById('stage').style.background = c; }, c);
    const corner = async (fit) => { const one = async (c) => { await paint(c); return (await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: W - 4, y: H - 4, width: 4, height: 4, scale: fit.clipScale }, ...(fit.beyond ? { captureBeyondViewport: true } : {}) })).data; }; return (await one('#fff')) !== (await one('#000')); };
    const plain = { clipScale: 1, beyond: false };
    assert.equal(await corner(plain), true, 'with a window that fits, the bottom-right corner of the frame is drawn');
    assert.deepEqual(await fitCapture(page, cdp, { width: W, height: H, scale: 1 }), { clipScale: 1, pinned: false, beyond: false, cut: false }, 'nothing changes when frames are already whole');
    // Make the real window shorter than the page, as a laptop screen does on a Mac.
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { width: W, height: 300 } }); await page.waitForTimeout(500);
    if (await corner(plain)) return t.skip('this browser draws beyond its window, so the cut cannot be simulated here');
    const fit = await fitCapture(page, cdp, { width: W, height: H, scale: 1 });
    assert.equal(fit.cut, false, 'the frame is whole again'); assert.ok(fit.pinned, 'by pinning the page size');
    assert.equal(await corner(fit), true, 'the bottom-right corner is drawn');
    const full = Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: W, height: H, scale: fit.clipScale }, ...(fit.beyond ? { captureBeyondViewport: true } : {}) })).data, 'base64');
    assert.deepEqual([full.readUInt32BE(16), full.readUInt32BE(20)], [W, H], 'at the composition size');
    assert.deepEqual(await fitCapture(page, cdp, { width: W, height: H, scale: 1 }, fit), fit, 'checking again changes nothing');
    assert.equal(await page.$('#__vd_fit'), null, 'the probe leaves nothing on the page');
  } finally { await browser.close(); }
});

test('a file name written the way HTML writes it (%20, &amp;) is found on disk, so its sound reaches the render', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-src-')); fs.mkdirSync(path.join(dir, 'assets'));
  try {
    for (const f of ['my music.wav', 'Tom & Jerry.mp4', '100%25.wav']) fs.writeFileSync(path.join(dir, 'assets', f), '');
    assert.equal(resolveSrc(dir, null, 'assets/my%20music.wav'), path.join(dir, 'assets', 'my music.wav'));
    assert.equal(resolveSrc(dir, null, 'assets/my music.wav?v=2'), path.join(dir, 'assets', 'my music.wav'));
    assert.equal(resolveSrc(dir, null, 'assets/Tom%20&amp;%20Jerry.mp4'), path.join(dir, 'assets', 'Tom & Jerry.mp4'));
    assert.equal(resolveSrc(dir, null, 'assets/100%25.wav'), path.join(dir, 'assets', '100%25.wav'), 'a name that really contains %25 keeps it');
    assert.equal(resolveSrc(dir, null, 'assets/not%20there.wav'), path.join(dir, 'assets', 'not%20there.wav'), 'a missing file keeps the path as written');
    assert.equal(resolveSrc(dir, null, 'assets/bad%zz.wav'), path.join(dir, 'assets', 'bad%zz.wav'), 'a broken escape does not throw');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a render says why sound is missing: file not found, empty file, muted footage', () => {
  const clips = [
    { id: 'music', tag: 'audio', src: 'assets/music.wav', start: 0, hasAudio: true },
    { id: 'gone', tag: 'audio', src: 'assets/gone.wav', start: 0, hasAudio: true },
    { id: 'web', tag: 'audio', src: 'https://cdn/x.mp3', start: 0, hasAudio: true },
    { id: 'flat', tag: 'audio', src: 'assets/flat.wav', start: 0, hasAudio: true },
    { id: 'talk', tag: 'video', src: 'assets/talk.mp4', start: 2, hasAudio: true },
    { id: 'broll', tag: 'video', src: 'assets/broll.mp4', start: 0, hasAudio: false, muted: true },
    { id: 'screen', tag: 'video', src: 'assets/screen.mp4', start: 0, hasAudio: true },
    { id: 'lost', tag: 'video', src: 'assets/lost.mp4', start: 0, hasAudio: true },
    { id: 'late', tag: 'audio', src: 'assets/music.wav', start: null, hasAudio: true },
    { id: 'title', tag: 'h1', src: null, start: 0, hasAudio: false },
  ];
  const withSound = new Set(['/p/assets/music.wav', '/p/assets/talk.mp4', '/p/assets/broll.mp4']);
  const onDisk = new Set([...withSound, '/p/assets/flat.wav', '/p/assets/screen.mp4']);
  const plan = soundPlan(clips, (c) => (/^https?:/.test(c.src) ? null : `/p/${c.src}`), { exists: (f) => onDisk.has(f), hasSound: (f) => withSound.has(f) });
  assert.deepEqual(plan.use.map((c) => [c.id, c.file]), [['music', '/p/assets/music.wav'], ['talk', '/p/assets/talk.mp4']]);
  assert.deepEqual(plan.muted, ['#broll (assets/broll.mp4)']);
  assert.equal(plan.lost.length, 4, plan.lost.join(' | '));
  assert.match(plan.lost[0], /#gone .*not found/); assert.match(plan.lost[1], /#web .*not a file in the project/); assert.match(plan.lost[2], /#flat .*no sound in it/); assert.match(plan.lost[3], /#late .*start/);
  assert.equal(plan.quiet, 1, 'the screen recording has no sound in its file');
  assert.deepEqual(soundPlan(null, () => null), { use: [], lost: [], muted: [], quiet: 0 });
});

test('a render without sound always says why', () => {
  const at = (c) => `/p/${c.src}`; const yes = { exists: () => true, hasSound: () => true };
  const footage = { id: 'talk', tag: 'video', src: 'talk.mp4', start: 0, hasAudio: true };
  const mutedFootage = { ...footage, id: 'broll', hasAudio: false, muted: true };
  const music = { id: 'music', tag: 'audio', src: 'music.wav', start: 0, hasAudio: true, volume: 0.5 };
  // It has sound: nothing to say.
  assert.equal(silentReason(soundPlan([footage, music], at, yes)), null);
  assert.equal(silentReason(soundPlan([mutedFootage, music], at, yes)), null, 'muted b-roll under music is a normal video');
  // Sound turned off, by the checkbox or by videditor.json (the caller says which).
  assert.match(silentReason(soundPlan([footage], at, yes), { audio: false }), /turned off/);
  assert.equal(silentReason(soundPlan([footage], at, yes), { audio: false, offWhy: 'off in videditor.json' }), 'off in videditor.json');
  // A format that never has sound is not worth a message.
  assert.equal(silentReason(soundPlan([], at, yes), { acodec: false }), null);
  // All the footage is muted and nothing else makes sound.
  assert.match(silentReason(soundPlan([mutedFootage], at, yes)), /muted in the composition: #broll \(talk\.mp4\).*Remove the muted attribute/);
  // Nothing on the timeline makes sound.
  assert.match(silentReason(soundPlan([{ id: 't', tag: 'h1', src: null, start: 0 }], at, yes)), /no sound clip/);
  assert.match(silentReason(soundPlan([footage], at, { exists: () => true, hasSound: () => false })), /footage has no sound in its files/);
  // The only sound clip is turned all the way down.
  assert.match(silentReason(soundPlan([{ ...music, volume: 0 }], at, yes)), /data-volume="0"/);
  // The sound is there but cannot be used: the first reason is given.
  assert.match(silentReason(soundPlan([music], at, { exists: () => false, hasSound: () => true })), /^#music .*not found/);
  // A file that could not be checked is a problem to report, never "this file has no sound".
  const blind = soundPlan([footage, music], at, { exists: () => true, hasSound: () => 'ffprobe is not installed' });
  assert.equal(blind.use.length, 0); assert.equal(blind.lost.length, 2); assert.match(blind.lost[0], /#talk .*could not check the file for sound \(ffprobe is not installed\)/);
  // An <audio> without data-start plays in the preview (autoplay) and never in a render.
  const loose = soundPlan([], at, { ...yes, loose: [{ tag: 'audio', id: 'bed', src: 'bed.mp3' }] });
  assert.match(loose.lost[0], /#bed \(bed\.mp3\).*no data-start/);
});

test('sound is found for <source> children, and an <audio> off the timeline is noticed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-source-'));
  fs.writeFileSync(path.join(dir, 'index.html'), `<div id="stage" data-composition-id="s" data-duration="5" data-width="640" data-height="360">
    <video id="talk" class="clip" data-start="0" data-duration="5" playsinline>
      <source src="assets/talk.webm" type="video/webm"><source src="assets/talk.mp4" type="video/mp4">
    </video>
    <video id="plain" class="clip" data-start="1" data-duration="2" src="assets/plain.mp4" muted></video>
    <audio id="voice" data-start="0"><source src='assets/voice.m4a'></audio>
    <audio id="bed" src="assets/bed.mp3" autoplay loop></audio>
    <video id="empty" class="clip" data-start="3" data-duration="1"></video>
    <audio id="next" data-start="4" src="assets/next.mp3"></audio>
  </div>`);
  const comp = parseProject(dir);
  const src = Object.fromEntries(comp.clips.map((c) => [c.id, c.src]));
  assert.deepEqual(src, { talk: 'assets/talk.webm', plain: 'assets/plain.mp4', voice: 'assets/voice.m4a', empty: null, next: 'assets/next.mp3' }, 'the first <source> is the file; a clip without one does not borrow the next clip\'s');
  assert.equal(comp.clips.find((c) => c.id === 'talk').hasAudio, true);
  assert.deepEqual(comp.loose, [{ tag: 'audio', id: 'bed', src: 'assets/bed.mp3' }]);
});

test('a dropped download closes its file (a video drops one on every seek)', async () => {
  const http = await import('node:http'); const { sendStream } = await import('../lib/send.mjs'); const { spawnError } = await import('../lib/agent.mjs');
  const file = path.join(os.tmpdir(), `vd-send-${process.pid}.bin`); fs.writeFileSync(file, Buffer.alloc(24 * 1024 * 1024, 7));
  const opened = [];
  const server = http.createServer((req, res) => { const s = fs.createReadStream(file); opened.push(s); res.writeHead(200, { 'Content-Length': fs.statSync(file).size }); sendStream(res, s); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    for (let i = 0; i < 12; i++) { const ac = new AbortController(); const r = await fetch(url, { signal: ac.signal }); await r.body.getReader().read(); ac.abort(); }
    for (let i = 0; i < 100 && !opened.every((s) => s.destroyed); i++) await new Promise((r) => setTimeout(r, 30));
    assert.equal(opened.length, 12);
    assert.equal(opened.filter((s) => !s.destroyed).length, 0, 'every dropped request closed its file');
    const whole = Buffer.from(await (await fetch(url)).arrayBuffer());
    assert.equal(whole.length, 24 * 1024 * 1024, 'a request that is not dropped still gets the whole file');
  } finally { server.closeAllConnections?.(); server.close(); fs.rmSync(file, { force: true }); }
  assert.match(spawnError(new Error('spawn EBADF')), /spawn EBADF.*too many files open.*start it again/);
  assert.equal(spawnError(new Error('spawn claude ENOENT')), 'spawn claude ENOENT');
});

test('a clip that does not load says why, in words: what the server answered, what the browser said', () => {
  assert.equal(whyNotLoaded({ status: 404, said: 'Not found', code: 4 }), 'the ChopChop server answered 404 (Not found)');
  assert.equal(whyNotLoaded({ status: 500, said: 'spawn EBADF', code: 4 }), 'the ChopChop server answered 500 (spawn EBADF)');
  assert.equal(whyNotLoaded({ net: 'Failed to fetch', code: 4 }), 'the ChopChop server did not answer for it (Failed to fetch)');
  assert.match(whyNotLoaded({ status: 206, type: 'video/mp4', code: 4, said: 'DEMUXER_ERROR_COULD_NOT_OPEN' }), /^the file arrives \(video\/mp4\), but the render browser cannot play it: DEMUXER_ERROR_COULD_NOT_OPEN$/);
  assert.match(whyNotLoaded({ status: 206, type: 'video/mp4', code: 4 }, false), /cannot play it \(error 4\)\. This browser cannot play H\.264 at all$/);
  assert.match(whyNotLoaded({ status: 206, code: 2, said: 'PIPELINE_ERROR_READ' }), /^the connection to the ChopChop server broke while it loaded: PIPELINE_ERROR_READ$/);
  assert.equal(whyNotLoaded({ status: 206, code: null, ready: 1 }), 'the file has no picture in it (sound only)');
  assert.equal(whyNotLoaded({ status: 206, code: null, ready: 0 }), 'it did not load in time');
  // 44 clips that fail the same way are one problem to read, not 44.
  const many = Array.from({ length: 44 }, (_, i) => ({ name: `#t${i + 1} (library/a${i}.mp4)`, why: 'the ChopChop server answered 404 (Not found)' }));
  assert.deepEqual(footageWarnings([...many, { name: '#x (assets/x.webm)', why: 'it did not load in time' }]), [
    '⚠ 44 video clips (#t1 (library/a0.mp4), #t2 (library/a1.mp4), #t3 (library/a2.mp4) and 41 more) will render as black: the ChopChop server answered 404 (Not found).',
    '⚠ video #x (assets/x.webm) will render as black: it did not load in time.',
  ]);
  assert.deepEqual(footageWarnings([]), []);
});

const canRenderTest = () => { if (!loadPlaywright()) return 'Playwright is not installed'; try { if (spawnSync('ffmpeg', ['-version']).status !== 0) return 'ffmpeg is not installed'; } catch { return 'ffmpeg is not installed'; } return false; };
test('footage that fails in the render browser is loaded again, then from its original file, and only then reported', { skip: canRenderTest(), timeout: 120000 }, async () => {
  const http = await import('node:http');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-foot-')); const mp4 = path.join(dir, 'ok.mp4');
  assert.equal(spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4]).status, 0);
  const ok = fs.readFileSync(mp4); const junk = Buffer.from('not a video '.repeat(400)); const hits = new Map(); let html = '';
  const give = (req, res, buf) => { const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || ''); const a = m ? Number(m[1] || 0) : 0; const b = m && m[2] ? Math.min(Number(m[2]), buf.length - 1) : buf.length - 1; res.writeHead(m ? 206 : 200, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': b - a + 1, ...(m ? { 'Content-Range': `bytes ${a}-${b}/${buf.length}` } : {}) }); res.end(buf.subarray(a, b + 1)); };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'); const copy = u.searchParams.get('vdrender') === '1'; const f = u.pathname.slice(1); const n = (hits.get(req.url) || 0) + 1; hits.set(req.url, n);
    if (f === '') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(html); }
    if (f === 'good.mp4') return give(req, res, ok);
    if (f === 'badcopy.mp4') return give(req, res, copy ? junk : ok);             // its render copy is unplayable, the original is fine
    if (f === 'copy500.mp4') { if (!copy) return give(req, res, ok); res.writeHead(500, { 'Content-Type': 'application/json' }); return res.end('{"error":"spawn EBADF"}'); }
    if (f === 'hiccup.mp4') return n <= 2 ? res.destroy() : give(req, res, ok);    // the first tries are cut, then it is fine
    res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"error":"Not found"}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const browser = await launchBrowser(loadPlaywright());
  try {
    const check = async (srcs) => { hits.clear(); html = `<body>${srcs.map((s, i) => `<video id="c${i + 1}" src="${s}?vdrender=1&fps=30&w=1920&h=1080" preload="auto" muted></video>`).join('')}</body>`; const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}/`); try { return await checkFootage(page, { wait: 8000, retryWait: 5000 }); } finally { await page.close(); } };
    let r = await check(['good.mp4', 'good.mp4']);
    assert.deepEqual([r.total, r.bad.length, r.plain.length], [2, 0, 0], 'footage that loads is left alone');
    r = await check(['hiccup.mp4', 'good.mp4']);
    assert.deepEqual([r.bad.length, r.plain.length], [0, 0], 'a cut connection is tried again, and nothing is reported');
    r = await check(['badcopy.mp4', 'copy500.mp4', 'good.mp4']);
    assert.equal(r.bad.length, 0, 'a clip whose render copy fails plays from its original file');
    assert.deepEqual(r.plain.map((p) => p.name), ['#c1 (badcopy.mp4)', '#c2 (copy500.mp4)']);
    assert.match(r.plain[0].why, /^the file arrives \(video\/mp4\), but the render browser cannot play it/);
    assert.equal(r.plain[1].why, 'the ChopChop server answered 500 (spawn EBADF)');
    r = await check(['gone.mp4', 'good.mp4', 'gone.mp4']);
    assert.deepEqual(r.bad.map((b) => b.blank), [false, false], 'a file that is not there is a failed load, not a clip without a picture');
    assert.deepEqual(footageWarnings(r.bad), ['⚠ 2 video clips (#c1 (gone.mp4), #c3 (gone.mp4)) will render as black: the ChopChop server answered 404 (Not found).']);
  } finally { await browser.close(); server.closeAllConnections?.(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a damaged render copy is made again instead of being served', { skip: canRenderTest(), timeout: 120000 }, async () => {
  const { ensureRenderProxy } = await import('../lib/proxy.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-copy-')); const src = path.join(dir, 'clip.mp4'); const cache = path.join(dir, 'proxies');
  try {
    assert.equal(spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src]).status, 0);
    const frames = (f) => spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', f], { encoding: 'utf8' }).stdout.trim();
    const copy = await ensureRenderProxy(cache, src, { fps: 10, w: 160, h: 90 });
    assert.ok(copy && fs.existsSync(copy)); assert.equal(frames(copy), '10');
    const said = [];
    fs.writeFileSync(copy, fs.readFileSync(copy).subarray(0, 300)); // cut short, the way a full disk or a crash leaves it
    const again = await ensureRenderProxy(cache, src, { fps: 10, w: 160, h: 90 }, { onLog: (t) => said.push(t) });
    assert.equal(again, copy); assert.equal(frames(again), '10', 'the copy was made again');
    assert.match(said[0], /render copy of clip\.mp4 was damaged; making it again/);
    fs.writeFileSync(copy, ''); // empty
    assert.equal(frames(await ensureRenderProxy(cache, src, { fps: 10, w: 160, h: 90 })), '10');
    said.length = 0; await ensureRenderProxy(cache, src, { fps: 10, w: 160, h: 90 }, { onLog: (t) => said.push(t) });
    assert.deepEqual(said, [], 'a good copy is used as it is');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

const canAlphaTest = () => { try { return /\blibvpx-vp9\b/.test(spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout || '') ? false : 'ffmpeg is not installed, or has no VP9 (libvpx)'; } catch { return 'ffmpeg is not installed'; } };
test('a see-through clip stays see-through in its render copy and in its browser-safe copy', { skip: canAlphaTest(), timeout: 120000 }, async () => {
  const { ensureRenderProxy, ensureProxy, videoInfo } = await import('../lib/proxy.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-alpha-')); const cache = path.join(dir, 'proxies');
  const webm = path.join(dir, 'wipe.webm'), vp8 = path.join(dir, 'wipe8.webm'), mov = path.join(dir, 'wipe.mov'), plain = path.join(dir, 'plain.mp4');
  try {
    const ff = (...a) => { const r = spawnSync('ffmpeg', ['-y', '-v', 'error', ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
    // The left half of the picture is see-through, the right half solid.
    const half = ['-f', 'lavfi', '-i', "color=white:s=160x90:r=10:d=1,format=yuva420p,geq=lum=235:cb=128:cr=128:a='255*gte(X,80)'"];
    ff(...half, '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', webm);
    ff(...half, '-c:v', 'libvpx', '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', vp8);
    ff(...half, '-f', 'lavfi', '-i', 'sine=frequency=330:duration=1:sample_rate=44100', '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-c:a', 'pcm_s16le', mov);
    ff('-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', plain);
    assert.deepEqual([webm, vp8, mov, plain].map((f) => videoInfo(f).alpha), [true, true, true, false]);
    // How solid the first frame of a copy is on the left and on the right: 0 is fully see-through, 255 solid.
    const solid = (f) => { const r = spawnSync('ffmpeg', ['-v', 'error', '-c:v', 'libvpx-vp9', '-i', f, '-frames:v', '1', '-vf', 'format=rgba', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 26 }); assert.equal(r.status, 0, String(r.stderr)); return [20, 140].map((x) => r.stdout[(45 * 160 + x) * 4 + 3]); };
    const kept = (f, what) => { assert.match(f || '', /\.webm$/, what); const [left, right] = solid(f); assert.ok(left <= 8 && right >= 247, `${what}: left ${left}, right ${right}`); };
    const size = { fps: 10, w: 160, h: 90 }; const said = []; const onLog = (t) => said.push(t);
    const copy = await ensureRenderProxy(cache, webm, size, { onLog });
    kept(copy, 'the render copy of a VP9 clip'); assert.match(said[0], /render copy of wipe\.webm ready in .* \(transparency kept\)/);
    kept(await ensureRenderProxy(cache, vp8, size), 'the render copy of a VP8 clip');
    kept(await ensureRenderProxy(cache, mov, size), 'the render copy of a ProRes 4444 clip');
    const safe = await ensureProxy(cache, mov);
    kept(safe, 'the copy of a ProRes 4444 clip that the preview plays');
    assert.match(spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', safe], { encoding: 'utf8' }).stdout, /^opus/, 'and it keeps its sound');
    assert.match(await ensureRenderProxy(cache, plain, size), /\.mp4$/, 'a clip without transparency gets the copy it always got');
    // A good copy is used as it is; one that was cut short is made again.
    said.length = 0; assert.equal(await ensureRenderProxy(cache, webm, size, { onLog }), copy); assert.deepEqual(said, []);
    fs.writeFileSync(copy, fs.readFileSync(copy).subarray(0, 300));
    kept(await ensureRenderProxy(cache, webm, size, { onLog }), 'the copy made again'); assert.match(said[0], /render copy of wipe\.webm was damaged; making it again/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('sound fades: read from the composition, set and removed by updateClip', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-fade-'));
  try {
    fs.writeFileSync(path.join(dir, 'index.html'), `<div data-composition-id="c" data-duration="10" data-width="100" data-height="50"><audio id="music" src="m.mp3" data-start="0" data-duration="10" data-volume="0.4" data-fade-in="1.5" data-fade-out="2"></audio><video id="v" src="v.mp4" data-start="0" data-fade-out="-3"></video></div>`);
    let c = parseProject(dir); const music = c.clips.find((x) => x.id === 'music');
    assert.equal(music.fadeIn, 1.5); assert.equal(music.fadeOut, 2);
    assert.deepEqual([c.clips.find((x) => x.id === 'v').fadeIn, c.clips.find((x) => x.id === 'v').fadeOut], [0, 0], 'no attribute, or a negative one, is no fade');
    updateClip(dir, 'music', { volume: 0.25, fadeIn: 0, fadeOut: 3.5 }); updateClip(dir, 'v', { fadeIn: 0.2, volume: 7 });
    const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    assert.match(html, /<audio id="music" src="m\.mp3" data-start="0" data-duration="10" data-volume="0\.25" data-fade-out="3\.5">/, 'a fade of 0 takes the attribute away');
    assert.match(html, /<video id="v" [^>]*data-volume="1" data-fade-in="0\.2">/, 'volume stays within 0..1');
    c = parseProject(dir); assert.deepEqual([c.clips[0].volume, c.clips[0].fadeIn, c.clips[0].fadeOut], [0.25, 0, 3.5]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

const hasFfmpegTest = () => { try { return spawnSync('ffmpeg', ['-version']).status === 0 ? false : 'ffmpeg is not installed'; } catch { return 'ffmpeg is not installed'; } };
test('the render mix: fades at both ends of a clip, and a mono sound does not make the video mono', { skip: hasFfmpegTest(), timeout: 60000 }, () => {
  // The words of the filter: fades are clamped to the clip, and end where the sound ends.
  assert.equal(mixFilters([{ start: 2, duration: 4, mediaStart: 1, volume: 0.5, fadeIn: 1, fadeOut: 9, channels: 2 }], { duration: 10 }),
    '[1:a]atrim=start=1:duration=4,asetpts=PTS-STARTPTS,aformat=channel_layouts=stereo,volume=0.5,afade=t=in:st=0:d=1,afade=t=out:st=0:d=4,adelay=2000|2000[a0];[a0]amix=inputs=1:normalize=0:duration=longest,apad=whole_dur=10[aout]');
  assert.match(mixFilters([{ start: 1, duration: null, mediaStart: 0.5, fadeOut: 2, seconds: 6.5 }], { duration: 20 }), /atrim=start=0\.5:duration=6,.*afade=t=out:st=4:d=2,/, 'without data-duration the clip lasts to the end of its file');
  assert.doesNotMatch(mixFilters([{ start: 0, duration: 3 }], { duration: 3 }), /afade/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-mix-'));
  try {
    const mono = path.join(dir, 'mono.wav'); const left = path.join(dir, 'left.wav');
    const ff = (...a) => { const r = spawnSync('ffmpeg', ['-y', '-v', 'error', ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
    ff('-f', 'lavfi', '-i', 'sine=f=440:d=6:r=44100', mono); ff('-f', 'lavfi', '-i', 'sine=f=880:d=6:r=48000', '-af', 'pan=stereo|c0=c0|c1=0*c0', left);
    assert.deepEqual(soundShape(mono), { channels: 1, seconds: 6 }); assert.equal(soundShape(left).channels, 2); assert.equal(soundShape(path.join(dir, 'none.wav')), null);
    const mix = (clips, out) => ff('-f', 'lavfi', '-i', 'color=c=black:s=16x16:d=6', ...clips.flatMap((c) => ['-i', c.file]), '-filter_complex', mixFilters(clips, { duration: 6 }), '-map', '[aout]', out);
    const peak = (f, at, extra = []) => Number(/max_volume: (-?[\d.]+) dB/.exec(spawnSync('ffmpeg', ['-v', 'info', '-ss', String(at), '-t', '0.1', '-i', f, '-af', [...extra, 'volumedetect'].join(','), '-f', 'null', '-'], { encoding: 'utf8' }).stderr)?.[1]);
    const a = path.join(dir, 'a.wav'); mix([{ file: mono, start: 0, duration: 6, volume: 1, fadeIn: 2, fadeOut: 2, ...soundShape(mono) }], a);
    assert.equal(soundShape(a).channels, 2);
    const full = peak(mono, 3); const near = (got, want, what) => assert.ok(Math.abs(got - want) < 1, `${what}: ${got} dB, expected about ${want} dB`);
    near(peak(a, 2.95), full, 'between the fades the sound is as loud as the file (one channel copied to both sides, not turned down)');
    near(peak(a, 0.95), full - 6, 'half way up the fade-in'); near(peak(a, 4.95), full - 6, 'half way down the fade-out');
    assert.ok(peak(a, 0) < full - 25 && peak(a, 5.9) < full - 25, 'silent at both ends');
    // A mono clip first, then stereo music: the mix keeps two different sides.
    const b = path.join(dir, 'b.wav'); mix([{ file: mono, start: 0, duration: 0.5, volume: 1, ...soundShape(mono) }, { file: left, start: 0, duration: 6, volume: 1, ...soundShape(left) }], b);
    assert.equal(soundShape(b).channels, 2);
    assert.ok(peak(b, 3, ['pan=mono|c0=c0']) > peak(b, 3, ['pan=mono|c0=c1']) + 30, 'the music is still on the left only');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the preview follows a fade while it plays', { skip: canRenderTest(), timeout: 120000 }, async () => {
  const http = await import('node:http');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-prev-')); const wav = path.join(dir, 'tone.wav');
  assert.equal(spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=f=440:d=4', wav]).status, 0);
  const html = `<!doctype html><body style="margin:0"><div data-composition-id="c" data-duration="3" data-width="160" data-height="90" style="position:relative;width:160px;height:90px"><audio id="tone" src="/tone.wav" data-start="0.4" data-duration="2.4" data-volume="0.8" data-fade-in="0.8" data-fade-out="0.8"></audio></div><script src="/runtime.js"></script></body>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(html); }
    if (req.url === '/runtime.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(fs.readFileSync(path.join(here, '..', 'engine', 'runtime.js'))); }
    if (req.url === '/tone.wav') { const buf = fs.readFileSync(wav); res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': buf.length }); return res.end(buf); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const browser = await launchBrowser(loadPlaywright());
  try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}/`); await page.waitForFunction(() => window.__videditor);
    // Time and volume are read in the same moment, every 50 ms, for the whole three seconds.
    const seen = await page.evaluate(() => new Promise((done) => { const out = []; const a = document.getElementById('tone'); window.__videditor.play(0); const iv = setInterval(() => { out.push([window.__videditor.time, a.volume]); if (!window.__videditor.playing) { clearInterval(iv); done(out); } }, 50); }));
    const want = (t) => 0.8 * Math.max(0, Math.min(1, (t - 0.4) / 0.8)) * Math.max(0, Math.min(1, (2.8 - t) / 0.8));
    const during = seen.filter(([t]) => t > 0.45 && t < 2.75);
    assert.ok(during.length > 20, `sampled ${during.length} moments of the clip`);
    for (const [t, v] of during) assert.ok(Math.abs(v - want(t)) < 0.03, `at ${t.toFixed(2)} s the volume is ${v.toFixed(3)}, expected ${want(t).toFixed(3)}`);
    assert.ok(during.some(([t, v]) => t < 1.1 && v < 0.5) && during.some(([, v]) => v > 0.79) && during.some(([t, v]) => t > 2.1 && v < 0.5), 'it rises, holds and falls');
  } finally { await browser.close(); server.closeAllConnections?.(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('sound effects: every project gets the set once, each is a short clean WAV, and the agent is told about each', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-sfx-'));
  try {
    const cat = sfxCatalog(); assert.ok(cat.length >= 10);
    assert.equal(ensureSfxKit(dir), cat.length); assert.equal(ensureSfxKit(dir), 0, 'a second time writes nothing');
    const mine = path.join(dir, SFX_DIR, 'pop.wav'); fs.writeFileSync(mine, 'my own pop'); fs.rmSync(path.join(dir, SFX_DIR, 'ding.wav'));
    assert.equal(ensureSfxKit(dir), 1, 'a missing one comes back'); assert.equal(fs.readFileSync(mine, 'utf8'), 'my own pop', 'a file that is there is left alone');
    fs.writeFileSync(path.join(dir, SFX_DIR, '.kit'), '0'); assert.equal(ensureSfxKit(dir), cat.length, 'a set from an older version is replaced');
    fs.writeFileSync(path.join(dir, 'a-file'), ''); assert.equal(ensureSfxKit(path.join(dir, 'a-file', 'x')), 0, 'a folder that cannot be written to is not an error');
    const skill = fs.readFileSync(path.join(here, '..', 'skills', 'videditor', 'SKILL.md'), 'utf8');
    for (const fx of cat) {
      const b = fs.readFileSync(path.join(dir, fx.rel)); assert.ok(b.equals(sfxWav(fx.name)));
      assert.equal(b.toString('latin1', 0, 4) + b.toString('latin1', 8, 12), 'RIFFWAVE'); assert.equal(b.readUInt16LE(22), 1); assert.equal(b.readUInt32LE(24), 44100); assert.equal(b.readUInt32LE(40), b.length - 44);
      const n = (b.length - 44) / 2; let peak = 0; for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(b.readInt16LE(44 + i * 2)));
      assert.ok(Math.abs(peak / 32767 - 0.8) < 0.01, `${fx.name}: loudest moment is ${(peak / 32767).toFixed(2)}, the same for every effect`);
      assert.ok(Math.abs(b.readInt16LE(44)) < 3000 && Math.abs(b.readInt16LE(b.length - 2)) < 100, `${fx.name} starts and ends near silence, so it does not click`);
      assert.ok(fx.seconds > 0.03 && fx.seconds <= 2, `${fx.name} is ${fx.seconds} s`); assert.equal(fx.rel, `assets/sfx/${fx.name}.wav`);
      assert.ok(skill.includes(`  - \`${fx.name}.wav\` (${fx.seconds} s): ${fx.use}\n`), `SKILL.md lists ${fx.name} with its length and use, as the app does`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});


// ---- exports: odd sizes, a failing encoder, the size of render copies

test('a video format with shared colour samples leaves out the odd last column or row; the others keep every pixel', async () => {
  const { evenCrop } = await import('../lib/render.mjs');
  assert.equal(evenCrop('yuv420p', 'mp4-h264'), 'crop=trunc(iw/2)*2:trunc(ih/2)*2:0:0');
  assert.equal(evenCrop('yuva420p', 'webm-vp9'), 'crop=trunc(iw/2)*2:trunc(ih/2)*2:0:0');
  assert.equal(evenCrop('yuv422p10le', 'mov-prores'), 'crop=trunc(iw/2)*2:ih:0:0', 'only the width is shared');
  assert.equal(evenCrop('yuva444p10le', 'mov-prores'), null);
  assert.equal(evenCrop('yuv420p', 'gif'), null, 'a GIF has its own colours');
  assert.equal(evenCrop(undefined, 'mp4-h264'), null);
});

test('a render copy is as large as the render draws the clip, never larger than the file, and always an even size', async () => {
  const { renderCopySize } = await import('../lib/proxy.mjs');
  const retina = { width: 2880, height: 1800 }, old43 = { width: 1600, height: 1200 }, hd = { width: 1920, height: 1080 };
  // It covers the frame (a clip that fills a 16:9 frame from 16:10 footage is drawn 1280 × 800, not 1152 × 720).
  assert.deepEqual(renderCopySize(retina, { w: 1280, h: 720 }), { w: 1280, h: 800, full: false });
  assert.deepEqual(renderCopySize(old43, { w: 1280, h: 720 }), { w: 1280, h: 960, full: false });
  // An export at 2× asks for twice the pixels; footage that has no more is used as it is.
  assert.deepEqual(renderCopySize(retina, { w: 2560, h: 1440 }), { w: 2560, h: 1600, full: false });
  assert.deepEqual(renderCopySize(hd, { w: 2560, h: 1440 }), { w: 1920, h: 1080, full: true });
  assert.deepEqual(renderCopySize(hd, { w: 1920, h: 1080 }), { w: 1920, h: 1080, full: true });
  // A clip the page enlarges (a crop, a scale) gets that many more pixels, up to 4× and up to the file's own.
  assert.deepEqual(renderCopySize(retina, { w: 1280, h: 720, zoom: 1.5 }), { w: 1920, h: 1200, full: false });
  assert.deepEqual(renderCopySize(retina, { w: 1280, h: 720, zoom: 3 }), { w: 2880, h: 1800, full: true });
  assert.deepEqual(renderCopySize({ width: 7680, height: 4320 }, { w: 640, h: 360, zoom: 99 }), { w: 2560, h: 1440, full: false }, 'zoom stops at 4');
  assert.deepEqual(renderCopySize(retina, { w: 1280, h: 720, zoom: 'x' }), { w: 1280, h: 800, full: false }, 'a zoom that is not a number is 1');
  // A clip laid out at the file's own size keeps it, whatever the frame.
  assert.deepEqual(renderCopySize(retina, { w: 1280, h: 720, keep: true }), { w: 2880, h: 1800, full: true });
  // Odd sizes lose their last column or row; a phone clip stored on its side is measured the way it plays.
  assert.deepEqual(renderCopySize({ width: 1601, height: 901 }, { w: 3840, h: 2160 }), { w: 1600, h: 900, full: true });
  assert.deepEqual(renderCopySize({ width: 1000, height: 562 }, { w: 333, h: 187 }), { w: 332, h: 186, full: false });
  assert.deepEqual(renderCopySize({ width: 1920, height: 1080, sideways: true }, { w: 540, h: 960 }), { w: 540, h: 960, full: false });
});

test('a render copy made for another size is a different file, and a larger frame than the footage shares one copy', { skip: hasFfmpegTest(), timeout: 60000 }, async () => {
  const { renderProxyPathFor } = await import('../lib/proxy.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-size-')); const src = path.join(dir, 'clip.mp4');
  try {
    assert.equal(spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=10', '-t', '0.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src]).status, 0);
    const at = (o) => renderProxyPathFor(dir, src, { fps: 10, ...o });
    assert.notEqual(at({ w: 320, h: 180 }), at({ w: 320, h: 180, zoom: 1.5 }));
    assert.notEqual(at({ w: 320, h: 180 }), at({ w: 320, h: 180, keep: true }));
    assert.equal(at({ w: 320, h: 180, zoom: 2 }), at({ w: 640, h: 360 }), 'the same pixels are the same copy');
    assert.equal(at({ w: 1280, h: 720 }), at({ w: 3840, h: 2160 }), 'the file as it is: one copy for every larger frame');
    assert.equal(at({ w: 1280, h: 720 }), at({ w: 320, h: 180, keep: true }));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('render copies after an update: one that already has the right size is kept, and copies unused for a month are removed', { skip: hasFfmpegTest(), timeout: 60000 }, async () => {
  const { ensureRenderProxy } = await import('../lib/proxy.mjs?after-an-update'); // its own instance: the clean-up runs once per run
  const crypto = await import('node:crypto');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-upd-')); const src = path.join(dir, 'clip.mp4'); const cache = path.join(dir, 'proxies'); const copies = path.join(cache, 'render');
  try {
    fs.mkdirSync(copies, { recursive: true });
    assert.equal(spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=10', '-t', '0.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src]).status, 0);
    const st = fs.statSync(src); const before = (w, h) => path.join(copies, crypto.createHash('sha1').update(`${src}|${st.size}|${Math.round(st.mtimeMs)}|10|${w}x${h}|v1`).digest('hex').slice(0, 20) + '.mp4');
    const make = (to, w, h) => assert.equal(spawnSync('ffmpeg', ['-y', '-v', 'error', '-i', src, '-vf', `scale=${w}:${h}`, '-c:v', 'libx264', '-g', '1', '-pix_fmt', 'yuv420p', to]).status, 0);
    make(before(320, 180), 320, 180);   // 16:9 footage in a 16:9 frame: the copy made before is the one wanted now
    make(before(320, 240), 320, 180);   // in a 4:3 frame it was made to fit inside (320 × 180); now it covers the frame (426 × 240)
    const aged = (name, days) => { const f = path.join(copies, name); fs.writeFileSync(f, 'x'); const t = new Date(Date.now() - days * 864e5); fs.utimesSync(f, t, t); return f; };
    const stale = aged('0123456789abcdef0123.mp4', 40), recent = aged('aaaaaaaaaaaaaaaaaaaa.mp4', 5), other = aged('notes.txt', 400);
    const said = [];
    const kept = await ensureRenderProxy(cache, src, { fps: 10, w: 320, h: 180 }, { onLog: (t) => said.push(t) });
    assert.ok(kept && fs.existsSync(kept) && !fs.existsSync(before(320, 180)), 'the older copy was taken over'); assert.deepEqual(said, [], 'nothing was made');
    const made = await ensureRenderProxy(cache, src, { fps: 10, w: 320, h: 240 }, { onLog: (t) => said.push(t) });
    assert.match(said.join('\n'), /render copy of clip\.mp4 ready/); assert.ok(made && made !== kept && fs.existsSync(before(320, 240)), 'a copy of another size is made anew, the old one left for the clean-up');
    assert.equal(spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', made], { encoding: 'utf8' }).stdout.trim(), '426,240');
    assert.deepEqual([fs.existsSync(stale), fs.existsSync(recent), fs.existsSync(other)], [false, true, true], 'only copies unused for a month go');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// A composition page served the way ChopChop serves it for a render: the runtime, in render mode.
const renderPage = async (body, { width, height, duration = 0.5, fps = 10, css = '' }) => {
  const http = await import('node:http'); const asked = [];
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}#stage{position:relative;width:${width}px;height:${height}px;overflow:hidden;background:#246}${css}</style></head><body><div id="stage" data-composition-id="c" data-duration="${duration}" data-width="${width}" data-height="${height}" data-fps="${fps}">${body}</div><script src="/runtime.js"></script></body></html>`;
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(html); }
    if (u.pathname === '/runtime.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(fs.readFileSync(path.join(here, '..', 'engine', 'runtime.js'))); }
    asked.push(req.url); res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"error":"Not found"}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { html, asked, url: `http://127.0.0.1:${server.address().port}/?runtime=1&render=1`, close: () => { server.closeAllConnections?.(); server.close(); } };
};

test('in a render, each clip asks for a copy the size the page draws it', { skip: canRenderTest(), timeout: 120000 }, async () => {
  const fill = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover';
  const site = await renderPage(`
    <video id="fill" src="a.mp4" data-start="0" muted style="${fill}"></video>
    <video id="unsized" src="a.mp4" data-start="0" muted style="position:absolute;left:0;top:0"></video>
    <video id="capped" src="a.mp4" data-start="0" muted style="position:absolute;left:0;top:0;min-width:500px;max-width:1400px"></video>
    <video id="oneside" src="a.mp4" data-start="0" muted style="position:absolute;left:0;top:0;width:640px"></video>
    <video id="attrs" src="a.mp4" data-start="0" muted width="640" height="360" style="position:absolute"></video>
    <video id="byclass" class="thumb" src="a.mp4" data-start="0" muted style="display:block"></video>
    <video id="none" src="a.mp4" data-start="0" muted style="${fill.replace('cover', 'none')}"></video>
    <video id="scaled" src="a.mp4?v=2" data-start="0" muted style="${fill};transform:scale(1.8);transform-origin:30% 40%"></video>
    <video id="wide" src="a.mp4" data-start="0" muted style="position:absolute;left:-50%;top:-50%;width:200%;height:200%;object-fit:cover"></video>
    <div style="position:absolute;inset:0;scale:1.3"><video id="inside" src="a.mp4" data-start="0" muted style="${fill}"></video></div>
    <video id="pushed" class="push" src="a.mp4" data-start="0" muted style="${fill}"></video>
    <video id="huge" src="a.mp4" data-start="0" muted style="${fill};transform:scale(9)"></video>
    <video id="small" src="a.mp4" data-start="0" muted style="position:absolute;left:0;top:0;width:320px;height:180px;transform:scale(0.5)"></video>`,
    { width: 1280, height: 720, css: '.thumb{width:320px;height:180px}@keyframes push{from{transform:scale(1)}to{transform:scale(1.2)}}.push{animation:push 0.5s linear both}' });
  const browser = await launchBrowser(loadPlaywright());
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5 }); // an export at 1.5×
    await page.goto(site.url); await page.waitForFunction(() => window.__videditor);
    const got = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('video')].map((v) => [v.id, [v.getAttribute('src').replace(/^a\.mp4\?(v=2&)?/, ''), v.style.display]])));
    const frame = 'vdrender=1&fps=10&w=1920&h=1080';
    assert.deepEqual(got, {
      fill: [frame, ''],                       // fills the frame: a copy the size of the exported frame
      unsized: [frame + '&keep=1', ''],        // no size given: the file's own pixels decide the layout
      capped: [frame + '&keep=1', ''],         // limits only: still the file's own size, between them
      oneside: [frame, ''],                    // one side given: only the proportions matter
      attrs: [frame, ''],
      byclass: [frame, 'block'],               // sized in the stylesheet; the element's own style is left as it was
      none: [frame + '&keep=1', ''],           // object-fit: none draws the file pixel for pixel
      scaled: [frame + '&zoom=2', ''],         // 1.8×, in quarter steps
      wide: [frame + '&zoom=2', ''],           // a box twice the frame
      inside: [frame + '&zoom=1.5', ''],       // enlarged by what it sits in
      pushed: [frame + '&zoom=1.25', ''],      // an animation that ends at 1.2×
      huge: [frame + '&zoom=4', ''],           // 4× at most
      small: [frame, ''],                      // drawn smaller than the frame: never less than the frame
    });
    for (const ask of [frame, frame + '&keep=1', 'v=2&' + frame + '&zoom=2']) assert.ok(site.asked.includes('/a.mp4?' + ask), `the server is asked for a.mp4?${ask}`);
    // Before a render, the same page only says what it will ask for, so those copies can be made first: each address once.
    const { footageAsks } = await import('../lib/render.mjs');
    const origin = new URL(site.url).origin; site.asked.length = 0;
    assert.deepEqual((await footageAsks({ pageUrl: site.url, scale: 1.5 })).sort(), [frame, frame + '&keep=1', frame + '&zoom=1.25', frame + '&zoom=1.5', frame + '&zoom=2', frame + '&zoom=4', 'v=2&' + frame + '&zoom=2'].map((a) => `${origin}/a.mp4?${a}`).sort());
    assert.ok(!site.asked.some((u) => /vdrender/.test(u)), 'measuring asks for no copy');
    assert.deepEqual(await footageAsks({ pageUrl: origin + '/nothing-here' }), [], 'a page that cannot be measured is an empty answer, not an error');
  } finally { await browser.close(); site.close(); }
});

test('a composition with an odd size exports (one row or column short), and an encoder that fails ends the render with its reason', { skip: canRenderTest(), timeout: 180000 }, async () => {
  const { renderProject } = await import('../lib/render.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-odd-'));
  const site = await renderPage('<div id="edge" data-start="0" data-duration="0.5" style="position:absolute;inset:0;box-sizing:border-box;border:1px solid #0f0"></div>', { width: 161, height: 91 });
  fs.writeFileSync(path.join(dir, 'index.html'), site.html);
  const size = (f) => spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', f], { encoding: 'utf8' }).stdout.trim();
  try {
    const said = []; const run = (o) => renderProject({ pageUrl: site.url, dir, workers: 1, audio: false, onLog: (m) => said.push(m), ...o });
    let r = await run({ out: path.join(dir, 'odd.mp4') });
    assert.deepEqual([r.width, r.height, size(r.out)], [160, 90, '160,90'], 'the result reports the size of the file itself');
    assert.ok(said.includes('the video is 160×90, not 161×91: MP4 · H.264 needs an even width and height, so the last column and row of pixels is left out'), said.join('\n'));
    // Cropped, not resized: the green line at the left edge is still there, and the one at the right edge (the column
    // left out) is gone whole. Squeezing 161 columns into 160 would leave half of it in the last column.
    const grey = spawnSync('ffmpeg', ['-v', 'error', '-i', r.out, '-frames:v', '1', '-vf', 'format=gray', '-f', 'rawvideo', '-'], { encoding: 'buffer' }).stdout;
    const row = [...grey.subarray(45 * 160, 46 * 160)]; assert.equal(grey.length, 160 * 90);
    assert.ok(row[0] > 120 && row[80] < 90 && row[159] < 90, `brightness along the middle row: left edge ${row[0]}, middle ${row[80]}, right edge ${row[159]}`);
    said.length = 0; r = await run({ out: path.join(dir, 'scaled.mp4'), scale: 1.5 }); // 241.5 × 136.5
    assert.equal(size(r.out), `${r.width},${r.height}`); assert.ok(r.width % 2 === 0 && r.height % 2 === 0 && r.width >= 240 && r.height >= 136, `${r.width}×${r.height}`);
    r = await run({ out: path.join(dir, 'odd.gif'), format: 'gif' });
    assert.equal(size(r.out), '161,91', 'a GIF keeps every pixel');
    // ffmpeg cannot write this file type, so it stops before the first frame: one failed render, with ffmpeg's words.
    await assert.rejects(run({ out: path.join(dir, 'video.nope') }), (e) => /^ffmpeg (closed early|exited \d+): .*(output format|Invalid argument)/.test(e.message), 'the render fails with the reason');
    // An encoder that gives up after the first frames (it refuses the picture, the disk is full) leaves a closed pipe
    // behind, and the next frame written to it is an error nobody was listening for: that stopped the whole server.
    if (process.platform !== 'win32') {
      const real = spawnSync('sh', ['-c', 'command -v ffmpeg'], { encoding: 'utf8' }).stdout.trim(); const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
      fs.writeFileSync(path.join(bin, 'ffmpeg'), `#!/bin/sh\ncase "$*" in *image2pipe*) head -c 200 >/dev/null; echo "the encoder refused the picture" >&2; exit 1;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
      // Frames too large for the pipe to hold (noise, as PNG): one is still on its way when the encoder goes.
      const longer = await renderPage('<svg id="noise" data-start="0" data-duration="0.5" width="640" height="360" style="position:absolute;inset:0"><filter id="n"><feTurbulence baseFrequency="0.9" numOctaves="2"/></filter><rect width="100%" height="100%" filter="url(#n)"/></svg>', { width: 640, height: 360 });
      const PATH = process.env.PATH; process.env.PATH = bin + path.delimiter + PATH;
      try { await assert.rejects(run({ pageUrl: longer.url, out: path.join(dir, 'gone.mp4'), quality: 'high' }), (e) => /^ffmpeg (closed early|exited 1): the encoder refused the picture$/.test(e.message)); } finally { process.env.PATH = PATH; longer.close(); }
    }
    await new Promise((res) => setTimeout(res, 300)); // a late pipe error would arrive here and fail the test run
    assert.deepEqual(fs.readdirSync(dir).filter((f) => /\.part|parts\.txt/.test(f)), [], 'no half-made pieces are left behind');
  } finally { site.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the number of render workers follows the memory a Mac can give, not the little it calls free', async () => {
  const { parseVmStat, autoWorkers, availableMemory } = await import('../lib/render.mjs');
  // vm_stat on a 24 GB Mac in ordinary use: 92 MB "free", and 7 GB more that the system hands back when asked.
  const vmStat = ['Mach Virtual Memory Statistics: (page size of 16384 bytes)', 'Pages free:                                5621.', 'Pages active:                            456498.', 'Pages inactive:                          441721.', 'Pages speculative:                         2710.', 'Pages throttled:                              0.', 'Pages wired down:                        157513.', 'Pages purgeable:                          18563.', '"Translation faults":                1385843530.', 'File-backed pages:                       330157.', 'Anonymous pages:                         570772.', 'Pages stored in compressor:             1037330.'].join('\n');
  assert.equal(parseVmStat(vmStat), (5621 + 441721 + 2710) * 16384, 'free, inactive and speculative pages, in bytes');
  assert.equal(parseVmStat(''), null); assert.equal(parseVmStat('vm_stat: command not found'), null); assert.equal(parseVmStat(vmStat.replace(/^Pages inactive.*\n/m, '')), null, 'a line missing: no guess');
  // What that Mac did before (one worker on 14 cores) and does now.
  assert.equal(autoWorkers({ cpus: 14, memory: 5621 * 16384, frames: 300 }), 1);
  assert.equal(autoWorkers({ cpus: 14, memory: parseVmStat(vmStat), frames: 300 }), 6);
  // The other limits are as they were: a core left over, six at most, three above 1440p at twice the memory each,
  // about forty frames a worker, and never fewer than one.
  assert.equal(autoWorkers({ cpus: 4, memory: 16e9, frames: 300 }), 3);
  assert.equal(autoWorkers({ cpus: 14, memory: 2e9, frames: 300 }), 3, '600 MB a browser');
  assert.equal(autoWorkers({ cpus: 14, memory: 24e9, big: true, frames: 900 }), 3);
  assert.equal(autoWorkers({ cpus: 14, memory: 3e9, big: true, frames: 900 }), 2, '1.2 GB a browser above 1440p');
  assert.equal(autoWorkers({ cpus: 14, memory: 24e9, frames: 60 }), 2);
  assert.equal(autoWorkers({ cpus: 14, memory: 24e9 }), 6, 'before the length of the video is known');
  assert.equal(autoWorkers({ cpus: 1, memory: 0, frames: 1 }), 1);
  assert.ok(availableMemory() >= os.freemem() * 0.5 && availableMemory() > 0, 'on this computer: a real amount');
});

test('a video is cut into chunks that keep every worker busy: two each, or one each when it is short', async () => {
  const { chunkLength } = await import('../lib/render.mjs');
  const plan = (frames, fps, workers) => { const len = chunkLength(frames, fps, workers); return [len, Math.ceil(frames / len)]; };
  // Long enough for two chunks of a second or more per worker: as it always was.
  assert.deepEqual(plan(300, 30, 3), [50, 6]);
  assert.deepEqual(plan(300, 30, 4), [38, 8]);
  assert.deepEqual(plan(360, 30, 6), [30, 12]);
  assert.deepEqual(plan(1800, 30, 6), [150, 12]);
  assert.deepEqual(plan(900, 30, 8), [57, 16]);
  // Too short for that: one chunk each, where it used to be 10 chunks for 6 workers (six at work, then only four).
  assert.deepEqual(plan(300, 30, 6), [50, 6]);
  assert.deepEqual(plan(240, 30, 6), [40, 6]);
  assert.deepEqual(plan(600, 30, 16), [38, 16]);
  // Never shorter than a second, one worker takes the whole video, and every frame is in a chunk.
  assert.deepEqual(plan(100, 60, 3), [60, 2]);
  assert.deepEqual(plan(300, 30, 1), [300, 1]);
  for (const [frames, fps, workers] of [[1, 30, 1], [7, 30, 2], [299, 29.97, 6], [301, 30, 6], [5000, 24, 5], [450, 15, 6]]) { const [len, n] = plan(frames, fps, workers); assert.ok(len >= 1 && n * len >= frames && (n - 1) * len < frames, `${frames} frames at ${fps} on ${workers}: ${n} chunks of ${len}`); }
});

const canProResTest = () => { const no = canRenderTest(); if (no) return no; return /\bprores_ks\b/.test(spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout || '') ? false : 'ffmpeg has no ProRes encoder'; };

test('a lossless frame that only ffmpeg reads is taken the fast way and shows the same picture, see-through parts included; a PNG sequence keeps its small files', { skip: canProResTest(), timeout: 180000 }, async () => {
  const { renderProject, captureFormat } = await import('../lib/render.mjs');
  // Which frames are packed for speed: every lossless one, but for the files of a PNG sequence, which the person keeps.
  assert.deepEqual(captureFormat('jpeg', 'mp4-h264'), { format: 'jpeg', quality: 90 });
  for (const f of ['mp4-h264', 'webm-vp9', 'mov-prores', 'gif']) assert.deepEqual(captureFormat('png', f), { format: 'png', optimizeForSpeed: true }, f);
  assert.deepEqual(captureFormat('png', 'png-seq'), { format: 'png' });
  // One film twice: as a PNG sequence (frames packed the usual way) and as ProRes 4444 (frames packed for speed).
  // An opaque red-to-blue bar, a half see-through green box over part of it, and nothing behind them.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-fastpng-'));
  const site = await renderPage('<div id="bar" data-start="0" data-duration="0.5" style="position:absolute;left:20px;top:10px;width:80px;height:50px;background:linear-gradient(90deg,#f00,#00f)"></div><div id="glass" data-start="0" data-duration="0.5" style="position:absolute;left:60px;top:30px;width:80px;height:50px;background:rgba(0,255,0,.5)"></div>', { width: 160, height: 90, css: 'html,body,#stage{background:transparent}' });
  fs.writeFileSync(path.join(dir, 'index.html'), site.html);
  const rgba = (args) => spawnSync('ffmpeg', ['-v', 'error', ...args, '-frames:v', '1', '-pix_fmt', 'rgba', '-f', 'rawvideo', '-'], { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 }).stdout;
  const at = (buf, x, y) => [...buf.subarray((y * 160 + x) * 4, (y * 160 + x) * 4 + 4)];
  try {
    const run = (o) => renderProject({ pageUrl: site.url, dir, workers: 1, audio: false, alpha: true, ...o });
    const seq = await run({ format: 'png-seq', out: path.join(dir, 'seq') });
    const mov = await run({ format: 'mov-prores', out: path.join(dir, 'fast.mov') });
    const a = rgba(['-i', path.join(seq.out, 'frame-00003.png')]); const b = rgba(['-i', mov.out, '-vf', 'select=eq(n\\,2)']);
    assert.equal(a.length, 160 * 90 * 4); assert.equal(b.length, a.length, 'the same size of picture');
    // Empty where nothing is drawn, solid on the bar, half see-through on the glass: in both.
    for (const [name, buf] of [['PNG sequence', a], ['ProRes', b]]) {
      assert.equal(at(buf, 5, 5)[3], 0, `${name}: nothing in the corner`);
      assert.equal(at(buf, 30, 20)[3], 255, `${name}: the bar is solid`);
      assert.ok(Math.abs(at(buf, 130, 70)[3] - 128) <= 2, `${name}: the glass is half see-through (alpha ${at(buf, 130, 70)[3]})`);
    }
    // The same colours on the bar, left (red) to right (blue), within what ProRes costs.
    for (const x of [25, 45, 60, 95]) { const p = at(a, x, 20), q = at(b, x, 20); assert.ok(Math.max(...[0, 1, 2].map((i) => Math.abs(p[i] - q[i]))) <= 6, `the bar at x=${x}: ${p} in the sequence, ${q} in ProRes`); }
    assert.ok(at(a, 25, 20)[0] > 200 && at(a, 95, 20)[2] > 200, `the bar runs from red to blue (${at(a, 25, 20)} … ${at(a, 95, 20)})`);
  } finally { site.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- auto-ducking (data-duck): a clip that lowers itself under the others

test('ducking is read from the composition, and set and removed by updateClip', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-duck-'));
  try {
    fs.writeFileSync(path.join(dir, 'index.html'), `<div data-composition-id="c" data-duration="10" data-width="100" data-height="50"><audio id="music" src="m.mp3" data-start="0" data-duck="0.3" data-duck-under="#vo, interview"></audio><audio id="bed" src="b.mp3" data-start="0" data-duck></audio><audio id="off" src="o.mp3" data-start="0" data-duck="1"></audio><audio id="vo" src="v.mp3" data-start="1"></audio><h1 id="t" data-start="0" data-duck="0.5">x</h1></div>`);
    const duck = () => Object.fromEntries(parseProject(dir).clips.map((c) => [c.id, c.duck]));
    assert.deepEqual(duck(), { music: 0.3, bed: 0.2, off: null, vo: null, t: null }, 'a level, the default for a bare attribute, nothing for 1 or for a clip that is not sound');
    assert.deepEqual(parseProject(dir).clips.find((c) => c.id === 'music').duckUnder, ['vo', 'interview']);
    assert.equal(parseProject(dir).clips.find((c) => c.id === 'bed').duckUnder, null);
    const tag = (id) => new RegExp(`<audio id="${id}"[^>]*>`).exec(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'))[0];
    updateClip(dir, 'vo', { duck: 0.25 }); assert.equal(tag('vo'), '<audio id="vo" src="v.mp3" data-start="1" data-duck="0.25">');
    updateClip(dir, 'bed', { duck: 0.4 }); assert.equal(tag('bed'), '<audio id="bed" src="b.mp3" data-start="0" data-duck="0.4">', 'a bare attribute is replaced, not doubled');
    updateClip(dir, 'music', { duck: null }); assert.equal(tag('music'), '<audio id="music" src="m.mp3" data-start="0" data-duck-under="#vo, interview">', 'only data-duck goes');
    updateClip(dir, 'vo', { duck: 1 }); updateClip(dir, 'bed', { duck: 0 });
    assert.deepEqual(duck(), { music: null, bed: 0, off: null, vo: null, t: null }, '1 is no ducking; 0 is silence under the others');
    updateClip(dir, 'bed', { volume: 0.5 }); assert.equal(duck().bed, 0, 'another change leaves it alone');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('ducking: when the others are heard, how long the clip stays down, and the curve it follows', async () => {
  const { DUCK, heardMask, duckSpans, duckPoints, gainAt, duckExpr } = await import('../lib/duck.mjs');
  // Heard: above −40 dB and within 18 dB of the clip's own loud moments.
  const level = Float32Array.from([0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0.02, 0.03, 0.2, 0.004, 0, 0.2]);
  assert.deepEqual([...heardMask(level)], [1, 1, 1, 1, 1, 1, 0, 1, 1, 0, 0, 1], 'the hiss between two sentences (a tenth of the voice) is a pause');
  assert.deepEqual([...heardMask(Float32Array.from([0.004, 0.006, 0.009, 0.005]))], [0, 0, 0, 0], 'a clip that is quiet all the way through is never sound');
  assert.deepEqual([...heardMask(Float32Array.from([0.02, 0.03, 0.02, 0.002]))], [1, 1, 1, 0], 'a quiet voice still counts');
  // One value per 1/20 s. Phrases: 2–5 s and 5.15–6 s (a breath apart), 7.5–9.5 s, a click at 10 s, 15–17 s.
  const mask = new Uint8Array(400); const on = (a, b) => mask.fill(1, a * 20, b * 20);
  on(2, 5); on(5.15, 6); on(7.5, 9.5); on(10, 10.05); on(15, 17);
  const spans = duckSpans(mask);
  assert.deepEqual(spans, [[2, 9.5], [15, 17]], 'pauses shorter than two seconds keep it down, a click is ignored, a long pause lets it back');
  assert.deepEqual(duckSpans(new Uint8Array(100)), []); assert.deepEqual(duckSpans(new Uint8Array(100).fill(1)), [[0, 5]]);
  const pts = duckPoints(spans, 0.2);
  assert.deepEqual(pts, [[1.7, 1], [2, 0.2], [9.8, 0.2], [10.7, 1], [14.7, 1], [15, 0.2], [17.3, 0.2], [18.2, 1]], 'down just before the sound, held a moment after it, then back up slowly');
  assert.ok(DUCK.gap >= DUCK.attack + DUCK.hold + DUCK.release, 'a pause that lets the music back is long enough for it to get there');
  const near = (a, b) => Math.abs(a - b) < 1e-4;
  for (const [t, g] of [[0, 1], [1.7, 1], [1.85, 0.6], [2, 0.2], [6, 0.2], [9.8, 0.2], [10.25, 0.6], [10.7, 1], [12, 1], [16, 0.2], [30, 1]]) assert.ok(near(gainAt(pts, t), g), `at ${t} s the gain is ${gainAt(pts, t)}, expected ${g}`);
  assert.equal(gainAt([], 3), 1); assert.equal(gainAt(null, 3), 1);
  // The render's expression is the same curve, in the clip's own time (here the clip starts at 1 s).
  const expr = duckExpr(pts, 1);
  assert.equal(expr, 'clip(1-2.666667*max(t-0.7,0)+2.666667*max(t-1,0)+0.888889*max(t-8.8,0)-0.888889*max(t-9.7,0)-2.666667*max(t-13.7,0)+2.666667*max(t-14,0)+0.888889*max(t-16.3,0)-0.888889*max(t-17.2,0),0,1)');
  const asFfmpeg = new Function('t', 'max', 'clip', `return ${expr};`); const clip = (x, a, b) => Math.min(b, Math.max(a, x));
  for (let t = 0; t <= 25; t += 0.05) assert.ok(Math.abs(asFfmpeg(t - 1, Math.max, clip) - gainAt(pts, t)) < 1e-4, `the expression and the curve agree at ${t.toFixed(2)} s`);
  assert.equal(duckExpr([[-0.3, 1], [0, 0.5], [2, 0.5], [3, 1]], 0), 'clip(1-1.666667*max(t+0.3,0)+1.666667*max(t-0,0)+0.5*max(t-2,0)-0.5*max(t-3,0),0,1)', 'a dip that begins before the clip does');
  assert.equal(duckExpr([]), '1');
});

test('ducking: which clips move the music', async () => {
  const { duckPlan } = await import('../lib/duck.mjs');
  // Loudness per 1/20 s, made up: each clip is "on" for the given seconds of its own file.
  const sounds = { 'vo.wav': [[1, 3]], 'talk.mp4': [[0, 2]], 'pop.wav': [[0, 0.2]], 'pad.wav': [[0, 30]], 'quiet.wav': [[0, 30]] };
  const loudness = async (file, from, seconds) => { const name = path.basename(file); if (!sounds[name]) return null; return Float32Array.from({ length: Math.round(seconds * 20) }, (_, i) => { const s = from + (i + 0.5) / 20; return sounds[name].some(([a, b]) => s >= a && s < b) ? (name === 'quiet.wav' ? 0.003 : 0.2) : 0; }); };
  const clip = (id, src, start, more = {}) => ({ id, tag: 'audio', src, file: '/x/' + path.basename(src), start, duration: null, mediaStart: 0, volume: 1, fadeIn: 0, fadeOut: 0, duck: null, duckUnder: null, seconds: 30, ...more });
  const music = clip('music', 'assets/music.wav', 0, { duck: 0.25, duration: 30 });
  const all = [music, clip('vo', 'assets/vo.wav', 4), clip('talk', 'library/talk.mp4', 20, { tag: 'video', duration: 2 }), clip('pop', 'assets/sfx/pop.wav', 12), clip('pad', 'assets/pad.wav', 0, { duck: 0.5 }), clip('quiet', 'assets/quiet.wav', 0), clip('silenced', 'assets/vo.wav', 10, { volume: 0 })];
  let plan = await duckPlan(all, { duration: 30, loudness });
  const m = plan.curves.find((c) => c.clip === music);
  assert.deepEqual(m.spans, [[5, 7], [20, 22]], 'the voice-over and the footage with sound; not the sound effect, the other ducked clip, the clip too quiet to hear or the one at volume 0');
  assert.deepEqual(m.under.map((c) => c.id), ['vo', 'talk', 'quiet', 'silenced']); assert.deepEqual(plan.notes, []);
  assert.deepEqual(m.points, [[4.7, 1], [5, 0.25], [7.3, 0.25], [8.2, 1], [19.7, 1], [20, 0.25], [22.3, 0.25], [23.2, 1]]);
  assert.deepEqual(plan.curves.find((c) => c.clip.id === 'pad').spans, [[5, 7], [20, 22]], 'two ducked clips both go under the voice, not under each other');
  // Named clips only: the sound effect can be named, and an id that is not there is said.
  plan = await duckPlan(all.map((c) => (c === music ? { ...c, duckUnder: ['pop', 'talk', 'nobody'] } : c)), { duration: 30, loudness });
  assert.deepEqual(plan.curves[0].spans, [[12, 12.2], [20, 22]]); assert.deepEqual(plan.notes, ['#music is set to duck under #nobody, but no clip with sound has that id']);
  // A voice that fades in counts from where it can be heard; its data-media-start and data-duration are followed.
  plan = await duckPlan([music, clip('vo', 'assets/vo.wav', 10, { mediaStart: 2, duration: 0.5 })], { duration: 30, loudness });
  assert.deepEqual(plan.curves[0].spans, [[10, 10.5]]);
  plan = await duckPlan([music, clip('vo', 'assets/vo.wav', 4, { fadeIn: 26 })], { duration: 30, loudness }); // heard from 5 s; the slow fade passes −40 dB at 5.3 s
  assert.deepEqual(plan.curves[0].spans, [[5.3, 7]], 'the start of a slow fade is too quiet to duck under');
  // A voice before the music starts or after it ends moves nothing; one that cannot be measured is said.
  plan = await duckPlan([{ ...music, start: 10, duration: 5 }, clip('vo', 'assets/vo.wav', 0), clip('late', 'assets/vo.wav', 20), clip('odd', 'assets/odd.wav', 11)], { duration: 30, loudness });
  assert.deepEqual(plan.curves[0].spans, []); assert.deepEqual(plan.notes, ['#music does not duck under #odd: the sound could not be measured']);
  assert.deepEqual(await duckPlan([clip('vo', 'assets/vo.wav', 0)], { duration: 30, loudness }), { curves: [], notes: [] });
});

test('ducking in the render: the music is down under the voice and back in the pause, as the curve says', { skip: hasFfmpegTest(), timeout: 60000 }, async () => {
  const { duckPlan, loudnessOf } = await import('../lib/duck.mjs'); const { duckLine } = await import('../lib/render.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-duckmix-'));
  try {
    const ff = (...a) => { const r = spawnSync('ffmpeg', ['-y', '-v', 'error', ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
    const musicFile = path.join(dir, 'music.wav'), voiceFile = path.join(dir, 'voice.wav');
    ff('-f', 'lavfi', '-i', 'sine=f=220:d=16:r=44100', '-af', 'volume=4', '-ac', '2', musicFile);
    // The "voice": a 1 kHz tone from 2 to 5 s and 5.4 to 6 s of its file, a click at 9 s, and again from 11 to 12 s.
    ff('-f', 'lavfi', '-i', 'aevalsrc=0.3*sin(2*PI*1000*t)*(between(t\\,2\\,5)+between(t\\,5.4\\,6)+between(t\\,9\\,9.05)+between(t\\,11\\,12)):d=13:s=48000', voiceFile);
    const lv = await loudnessOf(voiceFile, 2, 1); assert.equal(lv.length, 20); assert.ok(lv.every((v) => Math.abs(v - 0.3 / Math.SQRT2) < 0.01), 'loudness is measured from where the clip starts in its file');
    assert.equal(await loudnessOf(path.join(dir, 'none.wav')), null);
    const clips = [
      { id: 'music', tag: 'audio', src: 'music.wav', file: musicFile, start: 0, duration: 16, mediaStart: 0, volume: 0.8, fadeIn: 0, fadeOut: 0, duck: 0.25, duckUnder: null, ...soundShape(musicFile) },
      { id: 'vo', tag: 'audio', src: 'voice.wav', file: voiceFile, start: 1, duration: null, mediaStart: 0, volume: 1, fadeIn: 0, fadeOut: 0, duck: null, duckUnder: null, ...soundShape(voiceFile) },
    ];
    const plan = await duckPlan(clips, { duration: 16 }); const curve = plan.curves[0];
    assert.deepEqual(curve.spans, [[3, 7], [12, 13]]); assert.equal(duckLine(curve), 'ducking: #music goes down to 25% under #vo, 2 times');
    clips[0].duckPoints = curve.points;
    const graph = mixFilters(clips, { duration: 16 });
    assert.match(graph, /volume=0\.8,asetnsamples=n=256:p=0,volume=eval=frame:volume='clip\(1-2\.5\*max\(t-2\.7,0\)\+2\.5\*max\(t-3,0\)/); assert.doesNotMatch(graph.split(';')[1], /asetnsamples/, 'only the ducked clip is touched');
    const out = path.join(dir, 'mix.wav'); ff('-f', 'lavfi', '-i', 'color=c=black:s=16x16:d=1', ...clips.flatMap((c) => ['-i', c.file]), '-filter_complex', graph, '-map', '[aout]', out);
    // How loud the music alone (220 Hz) is around a moment, against its level before the voice.
    const music = (at) => Number(/max_volume: (-?[\d.]+) dB/.exec(spawnSync('ffmpeg', ['-v', 'info', '-ss', String(at - 0.05), '-t', '0.1', '-i', out, '-af', 'bandpass=f=220:width_type=h:w=80,bandpass=f=220:width_type=h:w=80,volumedetect', '-f', 'null', '-'], { encoding: 'utf8' }).stderr)?.[1]);
    const full = music(1.5); const near = (at, want, what) => { const got = music(at) - full; assert.ok(Math.abs(got - want) < 1, `${what}: ${got.toFixed(1)} dB at ${at} s, expected about ${want} dB`); };
    const part = (at, what) => { const got = music(at) - full; assert.ok(got < -1.5 && got > -8, `${what}: ${got.toFixed(1)} dB at ${at} s, expected part of the way down`); };
    near(2.5, 0, 'full before the dip starts'); part(2.85, 'on its way down just before the voice');
    near(3.2, -12, 'down to a quarter when the voice starts'); near(5.2, -12, 'still down in the breath between two phrases'); near(7.2, -12, 'held a moment after the voice');
    part(7.75, 'on its way back'); near(8.5, 0, 'back up in the long pause'); near(10.02, 0, 'a click does not move it');
    near(12.5, -12, 'down again for the next phrase'); near(14.5, 0, 'and back at the end');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('ducking in the preview: the clip follows the curve the server gives it', { skip: canRenderTest(), timeout: 120000 }, async () => {
  const http = await import('node:http');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-duckprev-')); const wav = path.join(dir, 'tone.wav');
  assert.equal(spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=f=440:d=4', wav]).status, 0);
  const points = [[0.7, 1], [1, 0.25], [1.8, 0.25], [2.4, 1]]; const asked = [];
  const html = `<!doctype html><body style="margin:0"><div data-composition-id="c" data-duration="3" data-width="160" data-height="90" style="position:relative;width:160px;height:90px"><audio id="music" src="/tone.wav" data-start="0" data-duration="3" data-volume="0.8" data-duck="0.25"></audio><audio id="plain" src="/tone.wav" data-start="0" data-duration="3" data-volume="0.5"></audio></div><script src="/runtime.js"></script></body>`;
  const server = http.createServer((req, res) => {
    asked.push(req.url); const u = new URL(req.url, 'http://x');
    if (u.pathname === '/' && u.searchParams.get('duck') === '1') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ clips: { music: { level: 0.25, points } } })); }
    if (u.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(html); }
    if (u.pathname === '/runtime.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(fs.readFileSync(path.join(here, '..', 'engine', 'runtime.js'))); }
    if (u.pathname === '/tone.wav') { const buf = fs.readFileSync(wav); res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': buf.length }); return res.end(buf); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const browser = await launchBrowser(loadPlaywright()); const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const page = await browser.newPage(); await page.goto(base + '/'); await page.waitForFunction(() => window.__videditor); await page.waitForTimeout(300);
    assert.ok(asked.includes('/?duck=1'), 'the page asks for its curves');
    const seen = await page.evaluate(() => new Promise((done) => { const out = []; const a = document.getElementById('music'), b = document.getElementById('plain'); window.__videditor.play(0); const iv = setInterval(() => { out.push([window.__videditor.time, a.volume, b.volume]); if (!window.__videditor.playing) { clearInterval(iv); done(out); } }, 50); }));
    const want = (t) => 0.8 * (t <= 0.7 ? 1 : t < 1 ? 1 - (0.75 * (t - 0.7)) / 0.3 : t < 1.8 ? 0.25 : t < 2.4 ? 0.25 + (0.75 * (t - 1.8)) / 0.6 : 1);
    const during = seen.filter(([t]) => t > 0.1 && t < 2.9);
    assert.ok(during.length > 20, `sampled ${during.length} moments`);
    for (const [t, v, plain] of during) { assert.ok(Math.abs(v - want(t)) < 0.06, `at ${t.toFixed(2)} s the volume is ${v.toFixed(3)}, expected ${want(t).toFixed(3)}`); assert.ok(Math.abs(plain - 0.5) < 0.01, 'a clip without data-duck is left alone'); }
    assert.ok(during.some(([t, v]) => t < 0.6 && v > 0.79) && during.some(([, v]) => v < 0.21) && during.some(([t, v]) => t > 2.5 && v > 0.79), 'full, then down, then back');
    // A render is silent (ffmpeg mixes the sound), so its page does not ask.
    asked.length = 0; const quiet = await browser.newPage(); await quiet.goto(base + '/?runtime=1&render=1'); await quiet.waitForFunction(() => window.__videditor); await quiet.waitForTimeout(300);
    assert.ok(!asked.some((u) => /duck=1/.test(u)), 'the render page does not ask for curves');
  } finally { await browser.close(); server.closeAllConnections?.(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------- the scissors: cutting and removing clips by hand
const cutPage = `<!doctype html><html><head><style>
  /* #shot is the main shot */
  #shot, .x #title:hover { object-position: 50% 20%; color: #shot; }
  @media (min-width: 10px) { .wrap > .clip:not(#music) { inset: 0 } }
  #shotgun { color: red }
</style></head><body>
<div id="root" data-composition-id="main" data-width="1280" data-height="720" data-duration="20" data-fps="30">
  <video id="shot" class="clip" data-id="music" data-start="2" data-duration="8" data-media-start="1.5" data-track-index="1" data-fade-in="0.5" data-fade-out="1" playsinline>
    <source src="assets/a.mp4">
  </video>
  <audio id="music" src="assets/m.wav" data-start="0" data-track-index="0" data-volume="0.8" data-duck data-duck-under="shot" data-fade-out="2"></audio>
  <img id='pic' src="assets/p.png" data-start="10" data-duration="4" data-track-index="2">
  <div id="title" class="clip" data-start="1" data-duration="3"><div class="in"><div>Hi</div></div></div>
</div>
<script>document.getElementById("pic");</script>
</body></html>`;

test('the scissors cut a clip in two: the pieces play on from where the clip was, and keep its look and its ducking', async () => {
  const { splitClip } = await import('../lib/composition.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-cut-')); const file = path.join(dir, 'index.html');
  try {
    fs.writeFileSync(file, cutPage);
    const clip = (id) => parseProject(dir).clips.find((c) => c.id === id); const html = () => fs.readFileSync(file, 'utf8');
    // Footage: the first piece keeps the id, the fade-in and the place in the file; the second starts at the cut.
    assert.deepEqual(splitClip(dir, 'shot', 5), { id: 'shot', newId: 'shot-2', at: 5, notes: [] });
    let a = clip('shot'), b = clip('shot-2');
    assert.deepEqual([a.start, a.duration, a.mediaStart, a.fadeIn, a.fadeOut], [2, 3, 1.5, 0.5, 0]);
    assert.deepEqual([b.start, b.duration, b.mediaStart, b.fadeIn, b.fadeOut, b.track, b.src], [5, 5, 4.5, 0, 1, 1, 'assets/a.mp4']);
    assert.match(html(), /<video id="shot" [^>]*>\s*<source src="assets\/a\.mp4">\s*<\/video>\n  <video id="shot-2" [^>]*data-id="music"[^>]*>\s*<source src="assets\/a\.mp4">\s*<\/video>\n  <audio id="music"/, 'the copy is the whole element, right after the first piece');
    // A piece of a piece is numbered on; a cut lands on a millisecond.
    assert.deepEqual(splitClip(dir, 'shot-2', 7.33333), { id: 'shot-2', newId: 'shot-3', at: 7.333, notes: [] });
    assert.deepEqual(splitClip(dir, 'shot', 3).newId, 'shot-4');
    assert.deepEqual(['shot', 'shot-4', 'shot-2', 'shot-3'].map((id) => [clip(id).start, clip(id).duration, clip(id).mediaStart]), [[2, 1, 1.5], [3, 2, 2.5], [5, 2.333, 4.5], [7.333, 2.667, 6.833]]);
    assert.equal(clip('shot-3').fadeOut, 1); assert.equal(clip('shot-4').fadeOut, 0); assert.equal(clip('shot-4').fadeIn, 0);
    // Rules written for #shot name every piece; a comment, a colour and #shotgun are not selectors for it.
    assert.match(html(), /\/\* #shot is the main shot \*\/\n  #shot, #shot-4, #shot-2, #shot-3, \.x #title:hover \{ object-position: 50% 20%; color: #shot; \}/);
    assert.match(html(), /#shotgun \{ color: red \}/); assert.doesNotMatch(html(), /#shotgun-|#shot-\d is the/);
    // The music listens to #shot: it listens to the pieces as well.
    assert.deepEqual(clip('music').duckUnder, ['shot', 'shot-2', 'shot-3', 'shot-4']);
    // Sound without data-duration runs to the end of its file: the first piece gets a length, the second still runs to the end.
    assert.match(splitClip(dir, 'music', 15, 'index.html', { seconds: 12 }).error, /Nothing to cut there: #music is over at 0:12\.00, where its file ends/);
    assert.deepEqual(splitClip(dir, 'music', 12.5, 'index.html', { seconds: 30 }), { id: 'music', newId: 'music-2', at: 12.5, notes: [] });
    a = clip('music'); b = clip('music-2');
    assert.deepEqual([a.start, a.duration, a.mediaStart, a.fadeOut, a.duck], [0, 12.5, 0, 0, 0.2]);
    assert.deepEqual([b.start, b.duration, b.mediaStart, b.fadeOut, b.duck, b.volume], [12.5, null, 12.5, 2, 0.2, 0.8]);
    assert.deepEqual(b.duckUnder, a.duckUnder);
    assert.match(html(), /\.wrap > \.clip:not\(#music\):not\(#music-2\) \{ inset: 0 \}/, 'a rule that leaves the clip out leaves the piece out');
    // A picture has no place in a file to keep; a script that names the clip is pointed out.
    const pic = splitClip(dir, 'pic', 11); assert.equal(pic.newId, 'pic-2'); assert.match(pic.notes[0], /script in the page names #pic.*#pic-2 is not covered/);
    assert.match(html(), /<img id='pic' src="assets\/p\.png" data-start="10" data-duration="1" data-track-index="2">\n  <img id="pic-2" src="assets\/p\.png" data-start="11" data-duration="3" data-track-index="2">/);
    // What is refused leaves the file as it was.
    const before = html();
    assert.match(splitClip(dir, 'title', 2).error, /#title is a <div>\. The scissors cut footage, sound and pictures/);
    assert.match(splitClip(dir, 'shot', 2.01).error, /at least one frame from each end/); assert.match(splitClip(dir, 'shot', 9).error, /inside #shot/);
    assert.match(splitClip(dir, 'nope', 2).error, /No clip with id nope/); assert.match(splitClip(dir, 'root', 2).error, /No clip with id root/);
    assert.equal(html(), before);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('removing a clip takes its whole element out, and its id out of the lists of clips to duck under', async () => {
  const { splitClip, removeClip } = await import('../lib/composition.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-remove-')); const file = path.join(dir, 'index.html');
  try {
    fs.writeFileSync(file, cutPage); splitClip(dir, 'shot', 5);
    const ids = () => parseProject(dir).clips.map((c) => c.id); const html = () => fs.readFileSync(file, 'utf8');
    assert.deepEqual(removeClip(dir, 'shot-2'), { id: 'shot-2', tag: 'video' });
    assert.deepEqual(ids(), ['shot', 'music', 'pic', 'title']); assert.doesNotMatch(html(), /id="shot-2"/);
    assert.equal((html().match(/<source /g) || []).length, 1, 'what was inside the element went with it');
    assert.match(html(), /<\/video>\n  <audio id="music"/, 'no empty line is left behind');
    assert.deepEqual(parseProject(dir).clips.find((c) => c.id === 'music').duckUnder, ['shot']);
    // A graphic with elements inside it goes as a whole; the last id in a list stays (an empty list would mean every clip).
    assert.deepEqual(removeClip(dir, 'title'), { id: 'title', tag: 'div' }); assert.doesNotMatch(html(), /class="in"|Hi<\/div>/); assert.match(html(), /<img id='pic'[^>]*>\n<\/div>\n<script>/);
    assert.deepEqual(removeClip(dir, 'shot'), { id: 'shot', tag: 'video' }); assert.deepEqual(parseProject(dir).clips.find((c) => c.id === 'music').duckUnder, ['shot']);
    assert.deepEqual(ids(), ['music', 'pic']);
    const before = html(); assert.match(removeClip(dir, 'root').error, /No clip with id root/); assert.match(removeClip(dir, 'gone').error, /No clip with id gone/); assert.equal(html(), before);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('closing a gap moves the clips after it by the same amount, and writes nothing unless all of them can move', async () => {
  const { shiftClips } = await import('../lib/composition.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-gap-')); const file = path.join(dir, 'index.html');
  try {
    fs.writeFileSync(file, `<!doctype html><html><body><div id="root" data-composition-id="c" data-duration="30" data-width="1280" data-height="720">
  <audio id="vo1" src="a.wav" data-start="0" data-duration="4"></audio>
  <audio id='vo2' src="a.wav" data-duration="3" data-start='6.5' data-media-start="4"></audio>
  <audio id="vo3" src="a.wav" data-start="12" data-duration="2" data-fade-out="0.5" />
  <audio id="music" src="m.wav" data-start="1" data-duration="29"></audio>
</div></body></html>`);
    const starts = () => Object.fromEntries(parseProject(dir).clips.map((c) => [c.id, c.start])); const html = () => fs.readFileSync(file, 'utf8');
    // The gap from 4 to 6.5 on the voice row: the two clips after it move 2.5 s earlier; the gap between them stays as long as it was.
    assert.deepEqual(shiftClips(dir, ['vo2', 'vo3', 'vo2'], -2.5), { moved: [{ id: 'vo2', start: 4 }, { id: 'vo3', start: 9.5 }], by: -2.5 });
    assert.deepEqual(starts(), { vo1: 0, vo2: 4, vo3: 9.5, music: 1 });
    assert.match(html(), /<audio id='vo2' src="a.wav" data-duration="3" data-start="4" data-media-start="4"><\/audio>/, 'only the start changed');
    assert.match(html(), /<audio id="vo3" src="a.wav" data-start="9.5" data-duration="2" data-fade-out="0.5" \/>/);
    assert.equal(shiftClips(dir, ['vo3'], -1 / 3).moved[0].start, 9.167, 'to the millisecond');
    const before = html();
    assert.match(shiftClips(dir, ['vo3', 'gone'], -1).error, /No clip with id gone/); assert.match(shiftClips(dir, ['vo3', 'root'], -1).error, /No clip with id root/);
    assert.match(shiftClips(dir, ['vo3', 'music'], -2).error, /#music would start before 0:00/); assert.equal(html(), before, 'a move that one clip cannot make moves none');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a cut is not heard: the mix of the pieces is the mix of the clip, sample for sample', { skip: hasFfmpegTest(), timeout: 60000 }, async () => {
  const { splitClip } = await import('../lib/composition.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-cutmix-'));
  try {
    const ff = (...a) => { const r = spawnSync('ffmpeg', ['-y', '-v', 'error', ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
    ff('-f', 'lavfi', '-i', 'aevalsrc=0.3*sin(2*PI*220*t)*(0.6+0.4*sin(2*PI*0.7*t))+0.1*sin(2*PI*3301*t):d=12:s=48000', '-ac', '2', path.join(dir, 'm.wav'));
    fs.writeFileSync(path.join(dir, 'index.html'), `<div id="root" data-composition-id="x" data-duration="12" data-width="320" data-height="180" data-fps="30">\n  <audio id="m" src="m.wav" data-start="1" data-duration="9" data-media-start="0.5" data-volume="0.8" data-fade-in="1" data-fade-out="1.5"></audio>\n</div>`);
    const mix = (name) => {
      const clips = parseProject(dir).clips.map((c) => ({ ...c, file: path.join(dir, c.src), ...soundShape(path.join(dir, c.src)) })); const out = path.join(dir, name);
      ff('-f', 'lavfi', '-i', 'color=c=black:s=16x16:d=1', ...clips.flatMap((c) => ['-i', c.file]), '-filter_complex', mixFilters(clips, { duration: 12 }), '-map', '[aout]', '-f', 's16le', '-ar', '48000', '-ac', '2', out);
      const b = fs.readFileSync(out); return new Int16Array(b.buffer, b.byteOffset, b.length / 2);
    };
    const whole = mix('whole.pcm');
    assert.equal(splitClip(dir, 'm', 4.2).newId, 'm-2'); assert.equal(splitClip(dir, 'm-2', 7.033).newId, 'm-3'); // in the fade-in's hold, and off the frame grid
    const pieces = mix('pieces.pcm');
    assert.equal(pieces.length, whole.length); assert.ok(whole.some((v) => Math.abs(v) > 5000), 'there is sound to compare');
    let worst = 0, at = 0; for (let i = 0; i < whole.length; i++) { const d = Math.abs(whole[i] - pieces[i]); if (d > worst) { worst = d; at = i; } }
    assert.ok(worst <= 1, `the largest difference is ${worst} of 32768, at ${(at / 2 / 48000).toFixed(3)} s`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the preview plays through a cut: pieces that still sit end to end sound from one element', { skip: canRenderTest(), timeout: 120000 }, async () => {
  const http = await import('node:http');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-cutprev-')); const wav = path.join(dir, 'tone.wav');
  assert.equal(spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=f=440:d=6', wav]).status, 0);
  // a | a-2 are one sound cut at 1.2 s (a-2 quieter, so the hand-over shows); b-2 was moved away from b, so it is on its own.
  const html = `<!doctype html><body style="margin:0"><div data-composition-id="c" data-duration="3" data-width="160" data-height="90" style="position:relative;width:160px;height:90px">
    <audio id="a" src="/tone.wav" data-start="0.2" data-duration="1" data-media-start="0.5" data-volume="0.8"></audio><audio id="a-2" src="/tone.wav" data-start="1.2" data-duration="1.2" data-media-start="1.5" data-volume="0.4"></audio>
    <audio id="b" src="/tone.wav" data-start="0.2" data-duration="1" data-volume="0.3"></audio><audio id="b-2" src="/tone.wav" data-start="1.6" data-duration="1" data-media-start="1" data-volume="0.3"></audio>
  </div><script src="/runtime.js"></script></body>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(html); }
    if (req.url === '/runtime.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(fs.readFileSync(path.join(here, '..', 'engine', 'runtime.js'))); }
    if (req.url === '/tone.wav') { const buf = fs.readFileSync(wav); res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': buf.length }); return res.end(buf); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const browser = await launchBrowser(loadPlaywright());
  try {
    const page = await browser.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`); await page.waitForFunction(() => window.__videditor); await page.waitForTimeout(400);
    const seen = await page.evaluate(() => new Promise((done) => { const out = []; const el = (id) => document.getElementById(id); const st = (id) => (el(id).paused ? null : [el(id).currentTime, el(id).volume]); window.__videditor.play(0); const iv = setInterval(() => { out.push({ t: window.__videditor.time, a: st('a'), a2: st('a-2'), b: st('b'), b2: st('b-2') }); if (!window.__videditor.playing) { clearInterval(iv); done(out); } }, 50); }));
    const at = (from, to) => seen.filter((s) => s.t > from && s.t < to); assert.ok(seen.length > 40, `sampled ${seen.length} moments`);
    assert.ok(seen.every((s) => s.a2 === null), 'the second piece never starts its own element');
    for (const s of at(0.3, 1.15)) assert.ok(s.a && Math.abs(s.a[1] - 0.8) < 0.01, `first piece at its volume at ${s.t.toFixed(2)} s`);
    for (const s of at(1.3, 2.35)) assert.ok(s.a && Math.abs(s.a[1] - 0.4) < 0.01, `the same element at the second piece's volume at ${s.t.toFixed(2)} s`);
    const through = at(0.5, 2.3).map((s) => s.a[0] - s.t); assert.ok(Math.max(...through) - Math.min(...through) < 0.08, 'it plays straight on through the cut, without a jump');
    assert.ok(at(2.5, 3).every((s) => s.a === null), 'and stops where the second piece ends');
    assert.ok(at(1.3, 1.55).every((s) => s.b === null && s.b2 === null) && at(1.7, 2.5).every((s) => s.b === null && s.b2), 'a piece that was moved plays by itself');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); server.closeAllConnections?.(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a request for "the rest of the file" is answered with the next part, and every other request as before', async () => {
  const { byteRange, PART } = await import('../lib/send.mjs');
  const size = 8 * 1024 * 1024 + 300;
  // What a <video> sends. The answer says where it stops, and the browser asks for the next part when it needs it.
  assert.deepEqual(byteRange('bytes=0-', size, PART), { start: 0, end: PART - 1 });
  assert.deepEqual(byteRange(`bytes=${PART}-`, size, PART), { start: PART, end: 2 * PART - 1 }, 'the next request goes on where the last answer stopped');
  assert.deepEqual(byteRange('bytes=65536-', size, PART), { start: 65536, end: 65536 + PART - 1 }, 'a part starts where the request starts');
  assert.deepEqual(byteRange(`bytes=${8 * 1024 * 1024}-`, size, PART), { start: 8 * 1024 * 1024, end: size - 1 }, 'the last part ends with the file');
  assert.deepEqual(byteRange('bytes=0-', 5000, PART), { start: 0, end: 4999 }, 'a file smaller than a part goes out whole');
  // A request that says where it ends is answered in full, and so is everything when no part size is given (a render).
  assert.deepEqual(byteRange(`bytes=0-${size - 1}`, size, PART), { start: 0, end: size - 1 });
  assert.deepEqual(byteRange('bytes=0-255', size, PART), { start: 0, end: 255 });
  assert.deepEqual(byteRange('bytes=-1000', size, PART), { start: size - 1000, end: size - 1 }, 'the last 1000 bytes');
  assert.deepEqual(byteRange(`bytes=-${3 * PART}`, size, PART), { start: size - 3 * PART, end: size - 1 });
  assert.deepEqual(byteRange('bytes=0-', size), { start: 0, end: size - 1 });
  assert.deepEqual(byteRange('bytes=4096-', size, 0), { start: 4096, end: size - 1 });
  // No range, or one this server does not read: the whole file. A range outside the file: 416.
  for (const h of [undefined, '', 'bytes=0-1,5-9', 'items=0-5', 'bytes=a-b']) assert.equal(byteRange(h, size, PART), null, `"${h}" is answered with the whole file`);
  assert.equal(byteRange('bytes=0-', 0, PART), null, 'an empty file has no ranges');
  for (const h of [`bytes=${size}-`, `bytes=0-${size}`, 'bytes=9-3', 'bytes=-']) assert.equal(byteRange(h, size, PART), false, `"${h}" lies outside the file`);
});

test('footage that many clips play does not keep a connection: other requests are answered while the preview holds it', { skip: canRenderTest(), timeout: 120000 }, async () => {
  const http = await import('node:http'); const { byteRange, sendStream, PART } = await import('../lib/send.mjs');
  // One file of about 10 MB, played by twelve clips from three places in it. Each video stops reading when it has
  // a few seconds in hand. Answered to the end of the file, one request then stays open for as long as the page lives,
  // on one of the six connections a browser opens to a server; six such files took them all.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-parts-')); const mp4 = path.join(dir, 'footage.mp4');
  assert.equal(spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=40', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', mp4]).status, 0);
  const size = fs.statSync(mp4).size; assert.ok(size > 6 * PART, `the footage is several parts long (${size} bytes)`);
  const clips = Array.from({ length: 12 }, (_, i) => `<video id="c${i + 1}" src="/footage.mp4" data-start="${i * 2}" data-duration="2" data-media-start="${i % 3}" data-track-index="1" muted playsinline style="position:absolute;inset:0;width:100%;height:100%"></video>`).join('');
  const html = `<!doctype html><body style="margin:0"><div data-composition-id="c" data-duration="24" data-width="640" data-height="360" style="position:relative;width:640px;height:360px">${clips}</div><script src="/runtime.js"></script></body>`;
  const asked = []; // [range asked for, first byte sent, last byte sent]
  const server = http.createServer((req, res) => {
    if (req.url === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(html); }
    if (req.url === '/runtime.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(fs.readFileSync(path.join(here, '..', 'engine', 'runtime.js'))); }
    if (req.url.startsWith('/slow')) return setTimeout(() => res.end('ok'), 1000);
    if (req.url === '/footage.mp4') { // as the server sends a project's footage to the preview
      const headers = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' }; const r = byteRange(req.headers.range, size, PART);
      if (r === false) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
      if (!r) { res.writeHead(200, { ...headers, 'Content-Length': size }); return sendStream(res, fs.createReadStream(mp4)); }
      asked.push([req.headers.range, r.start, r.end]);
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${r.start}-${r.end}/${size}`, 'Content-Length': r.end - r.start + 1 }); return sendStream(res, fs.createReadStream(mp4, r));
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const browser = await launchBrowser(loadPlaywright());
  try {
    const page = await browser.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`); await page.waitForFunction(() => window.__videditor);
    await page.waitForFunction(() => [...document.querySelectorAll('video')].every((v) => v.readyState >= 2 && !v.seeking), null, { timeout: 30000 });
    await page.waitForTimeout(900); // the videos have what they want and have stopped reading
    // Six requests that take a second each on the server. With all six connections free they are back together, after
    // one second; with one connection taken, the sixth waits for another and is back after two. Timed from here: the
    // page of a composition runs on the composition's clock.
    const t0 = Date.now(); const back = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => page.evaluate(async (u) => { await (await fetch(u, { cache: 'no-store' })).text(); }, `/slow?${i}`).then(() => Date.now() - t0)));
    assert.ok(Math.max(...back) < 1800, `six requests are answered side by side while the preview holds its footage (back after ${back.join(', ')} ms)`);
    // The footage came in parts, and the browser asked for each next part by itself.
    assert.ok(asked.length > 3 && asked.every(([, a, b]) => b - a + 1 <= PART), `no answer is longer than a part (${asked.length} requests)`);
    // It plays, through the end of a part and into the next clip, and a clip far from the playhead shows its frame.
    const at = () => page.evaluate(() => { const v = [...document.querySelectorAll('video')].find((x) => x.style.visibility === 'visible'); return { t: window.__videditor.time, playing: window.__videditor.playing, id: v && v.id, time: v && v.currentTime, ready: v && v.readyState }; });
    await page.evaluate(() => window.__videditor.play(0.5)); await page.waitForTimeout(2600); const playing = await at(); await page.evaluate(() => window.__videditor.pause());
    assert.ok(playing.playing && playing.t > 2.6 && playing.id === 'c2', `it played into the second clip (${JSON.stringify(playing)})`);
    assert.ok(Math.abs(playing.time - (1 + playing.t - 2)) < 0.4, `and the footage is where the clip says (${JSON.stringify(playing)})`);
    await page.evaluate(() => window.__videditor.seekAndSettle(22.5)); await page.waitForFunction(() => { const v = document.getElementById('c12'); return v.style.visibility === 'visible' && v.readyState >= 2 && !v.seeking && Math.abs(v.currentTime - 2.5) < 0.05; }, null, { timeout: 10000 });
    assert.ok(asked.some(([h, a]) => /^bytes=\d+-$/.test(h) && asked.some(([, , end]) => end + 1 === a && end + 1 < size)), 'a request goes on where an earlier answer stopped');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); server.closeAllConnections?.(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- ChatGPT: the Studio chat through OpenAI's Codex program. tests/fake-codex.mjs stands in for it: it reads its
// command line the way the real one does and prints lines copied from it.
const fakeCodex = path.join(here, 'fake-codex.mjs');
async function withFakeCodex(fn, env = {}) {
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-codex-')); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-codexproj-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body><div id="stage" data-composition-id="t" data-duration="5" data-width="640" data-height="360"><h1 id="title" class="clip" data-start="0" data-duration="3" data-track-index="1">Hello</h1></div></body></html>\n');
  const set = { VIDEDITOR_CODEX_BIN: fakeCodex, FAKE_CODEX_DIR: store, FAKE_CODEX_VERSION: undefined, FAKE_CODEX_SIGNED_OUT: undefined, ...env }; const before = {};
  for (const [k, v] of Object.entries(set)) { before[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  const calls = () => { try { return fs.readFileSync(path.join(store, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };
  try { return await fn({ dir, calls }); }
  finally { for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } fs.rmSync(store, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true }); }
}

test('ChatGPT: a message runs Codex in the project folder, and the chat gets its steps, its edit and its reply', async () => {
  const { runCodex } = await import('../lib/agent.mjs');
  await withFakeCodex(async ({ dir, calls }) => {
    // Earlier versions wrote the instructions to AGENTS.md in the project. That copy goes; a file the person wrote stays.
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '<!-- generated by ChopChop for the Codex agent; edit MOTION.md, brand.json or BRIEF.md instead -->\nold instructions\n');
    const system = 'You are the video editor.\nLine two with "quotes", a \\backslash\\, `ticks`, $HOME, é 日本 😀, a tab\there, del \u007f and \'\'\'both\'\'\' """kinds""".\n' + 'x'.repeat(20000) + ' END';
    const events = []; const message = '- [edit] make the title say "Hello world" --json\nsecond line';
    const out = await runCodex({ dir, prompt: message, system, onEvent: (e) => events.push(e) });
    assert.equal(out.error, null); assert.equal(out.result, 'title text → Hello world'); assert.match(out.sessionId, /^01a29554-0001-/);
    assert.deepEqual(events, [
      { type: 'status', message: 'ChatGPT (Codex) started', sessionId: out.sessionId },
      { type: 'tool', name: 'Bash', detail: 'cat index.html' }, // once for a command, and as the person would type it
      { type: 'tool', name: 'Edit', detail: 'index.html' }, // the file as the project names it; the page reloads the preview on this
      { type: 'text', text: 'title text → Hello world' },
      { type: 'done', result: 'title text → Hello world', cost: null, sessionId: out.sessionId },
    ]);
    assert.match(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), />Hello world</, 'the file is edited');
    const [call] = calls(); assert.equal(calls().length, 1);
    assert.equal(call.message, message, 'the message arrives whole, though it starts with a dash and names an option');
    assert.equal(call.config.developer_instructions, system, 'the instructions arrive whole, every character');
    assert.equal(call.config.approval_policy, 'never'); assert.equal(call.config['sandbox_workspace_write.network_access'], true);
    assert.equal(call.sandbox, 'workspace-write', 'it may write in the project folder only'); assert.equal(call.dir, dir); assert.equal(call.cwd, fs.realpathSync(dir));
    assert.ok(call.argv.includes('--skip-git-repo-check'), 'a project folder is not a git folder');
    assert.ok(!fs.existsSync(path.join(dir, 'AGENTS.md')), 'the copy of the instructions an earlier version left is removed, and none is written');
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), 'my own notes\n');
    await runCodex({ dir, prompt: 'hello', system });
    assert.equal(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), 'my own notes\n', 'a file the person wrote is left alone');
    // Codex's sandbox can leave the names it was holding in the folder. They go; anything else that is new stays, and so does what was there.
    fs.mkdirSync(path.join(dir, '.agents'));
    await runCodex({ dir, prompt: '[leftovers] hello', system });
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('.')).sort(), ['.agents', '.keep']);
  });
});

test('ChatGPT: the next message continues the conversation, with what changed since and the attached images', async () => {
  const { runCodex } = await import('../lib/agent.mjs');
  await withFakeCodex(async ({ dir, calls }) => {
    fs.mkdirSync(path.join(dir, 'assets', 'chat'), { recursive: true }); for (const f of ['a.png', 'b 2.png']) fs.writeFileSync(path.join(dir, 'assets', 'chat', f), 'png');
    const first = await runCodex({ dir, prompt: 'remember apple', system: 'S1', resumeNote: 'NOTE' });
    assert.equal(first.result, 'ok (0 earlier messages in this conversation)'); assert.equal(calls()[0].message, 'remember apple', 'a new conversation has the state in its instructions: no note');
    const events = [];
    const second = await runCodex({ dir, prompt: 'what did I say?', system: 'S2', sessionId: first.sessionId, images: ['assets/chat/a.png', 'assets/chat/b 2.png'], resumeNote: 'NOTE: read index.html again', onEvent: (e) => events.push(e) });
    assert.equal(second.error, null); assert.equal(second.sessionId, first.sessionId, 'the same conversation');
    assert.equal(second.result, 'ok (1 earlier message in this conversation, 2 images attached)');
    const call = calls()[1];
    assert.equal(call.resume, first.sessionId); assert.deepEqual(call.images, ['assets/chat/a.png', 'assets/chat/b 2.png']);
    assert.equal(call.message, 'NOTE: read index.html again\n\nwhat did I say?', 'Codex keeps the instructions the conversation started with, so the message says what may have changed');
    assert.equal(call.sandbox, 'workspace-write', 'a continued conversation is held to the project folder too');
    assert.deepEqual(call.argv.slice(-7), ['resume', first.sessionId, '-', '-i', 'assets/chat/a.png', '-i', 'assets/chat/b 2.png'], 'images come after the message: -i takes every word that follows it');
    const gone = await runCodex({ dir, prompt: 'hello', system: 'S', sessionId: '01a29554-9999-7a51-ac87-b53a4edabc7c' });
    assert.match(gone.error, /no rollout found/, 'a conversation Codex no longer has is an error (the server then starts a new one)');
  });
});

test('ChatGPT: a failed run says what to do, in words about ChatGPT', async () => {
  const { runCodex, friendlyError, CODEX_MIN } = await import('../lib/agent.mjs');
  await withFakeCodex(async ({ dir, calls }) => {
    const run = async (prompt) => { const events = []; const out = await runCodex({ dir, prompt, system: 'S', onEvent: (e) => events.push(e) }); return { out, events }; };
    const limit = await run('[limit]');
    assert.match(limit.out.error, /^You’ve hit your usage limit\. Upgrade to Pro .* or try again later\.$/, 'the usage limit: Codex already says what to do');
    assert.deepEqual(limit.events.filter((e) => e.type === 'error').map((e) => e.message), [limit.out.error], 'said once');
    const signin = await run('[signin]');
    assert.match(signin.out.error, /^ChatGPT is not signed in on this computer \(Error: Not logged in\..*In a terminal run: codex login /s);
    assert.doesNotMatch(signin.out.error, /Claude|Reading additional input/, 'not the sign-in of the other agent, and not the lines Codex prints on every run');
    const again = await run('[reconnect] hello');
    assert.equal(again.out.error, null, 'a connection that came back is not a failure'); assert.equal(again.out.result, 'ok (0 earlier messages in this conversation)');
    assert.equal(again.events.filter((e) => e.type === 'status' && /Reconnecting to ChatGPT/.test(e.message)).length, 2);
    const failed = await run('[fail] probe it');
    assert.equal(failed.out.error, null); assert.deepEqual(failed.events.filter((e) => e.type === 'tool_result'), [{ type: 'tool_result', error: true, text: 'nothing.mp4: No such file or directory\n' }], 'a command that failed is a step, not the end of the run');
    const t0 = Date.now(); const slow = runCodex({ dir, prompt: '[slow]', system: 'S' }); setTimeout(() => slow.kill('Stopped by you.'), 700);
    assert.equal((await slow).error, 'Stopped by you.'); assert.ok(Date.now() - t0 < 6000, 'Stop ends it');
    // An install that is too old (its own path here: a version that was new enough is not asked for again).
    const before = calls().length; const installed = path.join(dir, 'codex'); fs.symlinkSync(fakeCodex, installed);
    process.env.VIDEDITOR_CODEX_BIN = installed; process.env.FAKE_CODEX_VERSION = '0.54.0';
    const old = await run('hello');
    assert.match(old.out.error, new RegExp(`^Codex 0\\.54\\.0 is too old for ChopChop, which needs ${CODEX_MIN.join('\\.')} or newer\\. Update it in a terminal: npm install -g @openai/codex@latest`));
    assert.equal(calls().length, before, 'an old Codex drops the instructions without a word, so it is not run at all');
    process.env.FAKE_CODEX_VERSION = CODEX_MIN.join('.');
    assert.equal((await run('hello')).out.error, null, 'after the update the next message works, without a restart');
    delete process.env.FAKE_CODEX_VERSION;
    process.env.VIDEDITOR_CODEX_BIN = path.join(dir, 'no-such-codex');
    assert.match((await run('hello')).out.error, /^ChatGPT \(Codex\) was not found .*npm install -g @openai\/codex .*codex login/);
  });
  assert.match(friendlyError('unexpected status 401 Unauthorized: Incorrect API key provided', 'codex'), /^ChatGPT is not signed in/);
  assert.match(friendlyError('Not logged in'), /^Claude Code could not authenticate/, 'Claude Code keeps its own words');
  assert.equal(friendlyError('stream error on port 40123', 'codex'), 'ChatGPT (Codex) stopped: stream error on port 40123');
});

test('which agent a project uses: the one picked, else the one that is installed', async () => {
  const { pickAgent, isAgent, AGENTS } = await import('../lib/agent.mjs');
  const only = (...kinds) => (k) => kinds.includes(k);
  assert.equal(pickAgent('codex', only('claude'), ''), 'codex', 'the one picked for the project, installed or not (the chat then says how to install it)');
  assert.equal(pickAgent(undefined, only('codex'), ''), 'codex', 'a computer with only ChatGPT works without a setting');
  assert.equal(pickAgent(undefined, only('claude', 'codex'), ''), 'claude', 'both installed: Claude Code, as before');
  assert.equal(pickAgent(undefined, only(), ''), 'claude');
  assert.equal(pickAgent(undefined, only('claude', 'codex'), 'ChatGPT'), 'codex', 'VIDEDITOR_AGENT decides when both are there');
  assert.equal(pickAgent(undefined, only('codex'), 'claude'), 'claude'); assert.equal(pickAgent(undefined, only('codex'), 'something else'), 'codex');
  assert.equal(pickAgent('constructor', only('codex'), ''), 'codex', 'a name that is not an agent is not taken for one'); assert.equal(isAgent('constructor'), false); assert.equal(isAgent('codex'), true);
  assert.equal(AGENTS.codex.label, 'ChatGPT (Codex)');
});

test('a computer with only ChatGPT: the Studio chat uses it without a setting, remembers the conversation, hands over images and says when a sign-in is needed', { timeout: 90000 }, async () => {
  const { spawn } = await import('node:child_process');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-home-')); const store = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-codex-')); const port = 18000 + Math.floor(Math.random() * 2000);
  const BASE = `http://127.0.0.1:${port}`; let log = '';
  const server = spawn(process.execPath, [path.join(here, '..', 'server.mjs')], { env: { ...process.env, VIDEDITOR_HOME: home, VIDEDITOR_PORT: String(port), VIDEDITOR_NO_DEMO: '1', VIDEDITOR_AGENT: '', VIDEDITOR_CODEX_BIN: fakeCodex, VIDEDITOR_CLAUDE_BIN: path.join(home, 'no-claude'), FAKE_CODEX_DIR: store }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => { log += d; }); server.stderr.on('data', (d) => { log += d; });
  const api = async (method, url, body) => { const r = await fetch(BASE + url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const calls = () => { try { return fs.readFileSync(path.join(store, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };
  try {
    for (let i = 0; i < 100; i++) { try { await fetch(BASE + '/api/build'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
    assert.match(log, /agent: ChatGPT \(Codex\)/, 'the start line names the agent that was found');
    const caps = (await api('GET', '/api/capabilities')).body;
    assert.equal(caps.defaultAgent, 'codex'); assert.equal(caps.agents.claude.available, false);
    assert.deepEqual(caps.agents.codex, { label: 'ChatGPT (Codex)', account: 'ChatGPT', available: true, install: 'npm install -g @openai/codex', signIn: 'codex login' });
    const prj = (await api('POST', '/api/projects', { create: true, name: 'Unit ChatGPT', width: 640, height: 360, fps: 30 })).body;
    fs.writeFileSync(path.join(prj.dir, 'index.html'), '<!doctype html><html><body><div id="stage" data-composition-id="t" data-duration="5" data-width="640" data-height="360"><h1 id="title" class="clip" data-start="0" data-duration="3" data-track-index="1">Hello</h1></div></body></html>\n');
    await api('PATCH', `/api/projects/${prj.id}`, { autoRender: false }); // this test is about the chat
    assert.equal((await api('GET', `/api/projects/${prj.id}/chat`)).body.agent, 'codex', 'a project where nothing was picked uses the agent that is installed');
    const say = async (body) => {
      const sent = await api('POST', `/api/projects/${prj.id}/agent`, body); assert.equal(sent.status, 202, JSON.stringify(sent.body));
      for (let i = 0; i < 300; i++) { const chat = (await api('GET', `/api/projects/${prj.id}/chat`)).body; if (!chat.running && chat.chat.at(-1)?.role === 'agent') return { ...chat, last: chat.chat.at(-1) }; await new Promise((r) => setTimeout(r, 50)); }
      throw new Error('the agent did not finish');
    };
    const first = await say({ message: '[edit] make the title say "Hello ChatGPT"' });
    assert.equal(first.last.error, undefined); assert.equal(first.last.text, 'title text → Hello ChatGPT');
    assert.deepEqual(first.last.tools, [{ name: 'Bash', detail: 'cat index.html' }, { name: 'Edit', detail: 'index.html' }]);
    assert.match(fs.readFileSync(path.join(prj.dir, 'index.html'), 'utf8'), />Hello ChatGPT</); assert.ok(first.sessionId);
    assert.match(calls()[0].config.developer_instructions, /^You are the video editor agent inside ChopChop\./); assert.match(calls()[0].config.developer_instructions, /Active composition file: index\.html/);
    assert.doesNotMatch(calls()[0].config.developer_instructions, /## Jam/, 'Jam is read through Claude Code: nothing about it for Codex');
    assert.ok(!fs.existsSync(path.join(prj.dir, 'AGENTS.md')), 'nothing is written into the project for Codex');
    const second = await say({ message: 'what did I say?', images: [{ name: 'shot.png', data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAE0lEQVR4nGP4f4LhPz7MMDIUAAClXbGBiRLfKgAAAABJRU5ErkJggg==' }] });
    assert.equal(second.last.text, 'ok (1 earlier message in this conversation, 1 image attached)'); assert.equal(second.sessionId, first.sessionId);
    const call = calls()[1];
    assert.equal(call.resume, first.sessionId); assert.equal(call.images.length, 1); assert.match(call.images[0], /^assets\/chat\/\S*shot\.png$/);
    assert.match(call.message, /^\(From ChopChop: since your last turn .* The active composition file is index\.html: read it again before you change it\.\)\n\nwhat did I say\?\n\nImages attached to this message \(you can see them; they are also saved in the project folder\):\n- assets\/chat\/\S*shot\.png\n/s);
    // Codex no longer has the conversation (its history was cleared): the message is answered in a new one.
    fs.rmSync(path.join(store, 'threads.json'));
    const third = await say({ message: 'hello again' });
    assert.equal(third.last.error, undefined); assert.equal(third.last.text, 'ok (0 earlier messages in this conversation)');
    assert.deepEqual(calls().slice(2).map((c) => c.resume), [first.sessionId, null], 'tried to continue, then started anew'); assert.equal(calls()[3].message, 'hello again');
    const signin = await say({ message: '[signin] hello', fresh: true });
    assert.match(signin.last.error, /^ChatGPT is not signed in on this computer .*codex login/s); assert.equal(signin.sessionId, null, 'a failed run is not continued');
    const diag = (await api('GET', `/api/agent/diagnose?projectId=${prj.id}`)).body;
    assert.equal(diag.agent, 'ChatGPT (Codex)'); assert.equal(diag.version.stdout, 'codex-cli 0.179.0'); assert.match(diag.signedIn.stderr, /Logged in using ChatGPT/);
    assert.deepEqual(diag.test.result, { is_error: false, result: 'ok (0 earlier messages in this conversation)' });
    // Claude Code picked for a project on this computer: the chat says how to get it.
    await api('PATCH', `/api/projects/${prj.id}`, { agent: 'claude' });
    const refused = await api('POST', `/api/projects/${prj.id}/agent`, { message: 'hello' });
    assert.equal(refused.status, 501); assert.match(refused.body.error, /^Claude Code was not found on PATH .*npm install -g @anthropic-ai\/claude-code .*then sign in: claude/);
  } finally { server.kill('SIGKILL'); await new Promise((r) => server.on('close', r)); fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(store, { recursive: true, force: true }); }
});

// ---- remake: a reference video, studied shot by shot, and rebuilt by the agent one shot per run (lib/reference.mjs).
test('a reference video is cut into shots: flashes are no shot, a long take is split where the picture rests, and a long film keeps to the most shots', async () => {
  const { shotsFrom, frameTimes, shotId, shotFile, clock } = await import('../lib/reference.mjs');
  assert.deepEqual(shotsFrom([2.5, 5.5], 7.5), [{ n: 1, start: 0, end: 2.5, cut: true }, { n: 2, start: 2.5, end: 5.5, cut: true }, { n: 3, start: 5.5, end: 7.5, cut: true }]);
  assert.deepEqual(shotsFrom([], 3).map((s) => [s.start, s.end]), [[0, 3]], 'no cut: the film is one shot');
  // A cut right after another one, or right before the end, is a flash and not a shot.
  assert.deepEqual(shotsFrom([2, 2.2, 5.8], 6).map((s) => [s.start, s.end]), [[0, 2], [2, 6]]);
  // 17 s without a cut: three parts, and only the first starts with a cut.
  assert.deepEqual(shotsFrom([3], 20).map((s) => [s.start, s.end, s.cut]), [[0, 3, true], [3, 8.67, true], [8.67, 14.33, false], [14.33, 20, false]]);
  assert.deepEqual(shotsFrom([4], 12).map((s) => [s.start, s.end]), [[0, 4], [4, 12]], '8 s is not a long take yet');
  // When it is known how the picture moves, a long take is split where it rests: there two agents can draw the same
  // picture. 20 s of motion that rests at 5.5 to 6 s and at 14 to 14.5 s; near 10 s nothing rests, so the split stays.
  const moves = Array.from({ length: 81 }, (_, i) => ({ t: i / 4, d: 2 })); for (const m of moves) if ((m.t >= 5.5 && m.t <= 6) || (m.t >= 14 && m.t <= 14.5)) m.d = 0;
  assert.deepEqual(shotsFrom([], 20, { moves }).map((s) => [s.start, s.end, s.cut]), [[0, 5.5, true], [5.5, 10, false], [10, 14.25, false], [14.25, 20, false]]);
  // For a film of 30 frames a second a shot starts on a frame, never between two. 14.25 s is frame 427.5: the shot
  // starts on frame 428 (14.2667 s), written so that this frame is its first. A cut found at frame 77 (2.5667 s) too.
  assert.deepEqual(shotsFrom([], 20, { moves, fps: 30 }).map((s) => s.start), [0, 5.5, 10, 14.266]);
  assert.deepEqual(shotsFrom([2.566667], 6, { fps: 30 }).map((s) => [s.start, s.end]), [[0, 2.566], [2.566, 6]]);
  for (const k of [1, 3, 77, 100, 428]) { const at = shotsFrom([k / 30], 20, { fps: 30, shortest: 0.01, longest: 99 })[1].start; assert.ok(k / 30 >= at && (k - 1) / 30 < at, `frame ${k} is the first of its shot (${at})`); }
  assert.deepEqual(shotsFrom([1.04], 3, { fps: 25 }).map((s) => s.start), [0, 1.04]); assert.deepEqual(shotsFrom([1 / 24], 3, { fps: 24, shortest: 0.01 }).map((s) => s.start), [0, 0.041]);
  // More cuts than shots allowed: the shortest join a neighbour, the film is still covered from start to end.
  const many = shotsFrom(Array.from({ length: 99 }, (_, i) => (i + 1) * 0.5 + (i % 3 === 0 ? 0.05 : 0)), 50, { most: 10 });
  assert.equal(many.length, 10); assert.equal(many[0].start, 0); assert.equal(many.at(-1).end, 50);
  for (let i = 1; i < many.length; i++) assert.equal(many[i].start, many[i - 1].end);
  assert.deepEqual(many.map((s) => s.n), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  // Frames: more the longer the shot runs, none on the cut itself.
  assert.deepEqual(frameTimes(2, 2.4), [2.2]); assert.deepEqual(frameTimes(0, 1), [0.12, 0.88]); assert.deepEqual(frameTimes(0, 2.5), [0.12, 1.25, 2.38]);
  assert.deepEqual(frameTimes(10, 16), [10.12, 11.5, 13, 14.5, 15.88]);
  // More of them where more happens: four seconds in which only the second second moves.
  const second = Array.from({ length: 17 }, (_, i) => ({ t: i / 4, d: i / 4 > 1 && i / 4 <= 2 ? 2 : 0 }));
  const seen = frameTimes(0, 4, { moves: second });
  assert.equal(seen.length, 6); assert.equal(seen[0], 0.12); assert.equal(seen.at(-1), 3.88); assert.equal(seen.filter((t) => t > 1 && t <= 2).length, 4, JSON.stringify(seen));
  assert.deepEqual(frameTimes(0, 4, { moves: second.map((m) => ({ ...m, d: 0 })) }), [0.12, 1, 2, 3, 3.88], 'a still shot is not looked at more often');
  assert.equal(frameTimes(0, 6, { moves: Array.from({ length: 25 }, (_, i) => ({ t: i / 4, d: 9 })) }).length, 12, 'twelve at most');
  // The cut a shot ends on is not something that happens in it.
  assert.deepEqual(frameTimes(0, 1.25, { moves: [0, 0.25, 0.5, 0.75, 1, 1.25].map((t) => ({ t, d: t === 1.25 ? 90 : 0 })) }), [0.12, 1.13]);
  // A shot that starts or ends without a cut gets the frame of that very moment: the picture both sides draw.
  assert.deepEqual(frameTimes(5, 10, { joinStart: true, joinEnd: true }), [5, 6.25, 7.5, 8.75, 10]);
  assert.equal(shotId(3), 's03'); assert.equal(shotFile(12), 'shots/s12.html'); assert.equal(clock(75.5), '1:15.50'); assert.equal(clock(2.5), '0:02.50');
});

test('the main colours of a picture: the most first, near-equal colours as one, a small accent kept and a grey speck left out', async () => {
  const { mainColours } = await import('../lib/reference.mjs');
  const px = []; const add = (n, r, g, b) => { for (let i = 0; i < n; i++) px.push(r, g, b); };
  add(700, 16, 16, 32); add(150, 255, 212, 0); add(100, 250, 209, 4); add(46, 255, 255, 255); add(2, 255, 0, 0); add(2, 128, 128, 128); // navy, two yellows, white, a mark in red, a speck of grey
  const c = mainColours(Buffer.from(px));
  assert.deepEqual(c.map((x) => x.share), [0.7, 0.25, 0.046, 0.002]); assert.equal(c[0].hex, '#101020'); assert.match(c[1].hex, /^#f[c-f]d[2-4]0[0-3]$/); assert.equal(c[2].hex, '#ffffff'); assert.equal(c[3].hex, '#ff0000');
  assert.deepEqual(mainColours(Buffer.alloc(0)), []);
  // A colour is the one most of its pixels have, not their average: black text on white has soft edges in every grey.
  const page = []; const put = (n, v) => { for (let i = 0; i < n; i++) page.push(v, v, v); };
  put(900, 255); put(60, 0); for (const grey of [250, 246, 243, 241, 12, 9, 5, 3]) put(5, grey);
  assert.deepEqual(mainColours(Buffer.from(page)).map((x) => x.hex), ['#ffffff', '#000000']);
});

const makeReference = (out, { cards = [['0x101020', 1.5], ['0xffd400', 1.5], ['0x2060ff', 1.5], ['0xf0f0f0', 1.5]], size = '320x180', codec = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p'] } = {}) => {
  const total = cards.reduce((a, [, d]) => a + d, 0); const args = ['-y', '-v', 'error'];
  for (const [c, d] of cards) args.push('-f', 'lavfi', '-i', `color=c=${c}:s=${size}:r=30:d=${d}`);
  args.push('-f', 'lavfi', '-i', `sine=frequency=440:duration=${total}`, '-filter_complex', `${cards.map((_, i) => `[${i}:v]`).join('')}concat=n=${cards.length}:v=1:a=0[v]`, '-map', '[v]', '-map', `${cards.length}:a`, ...codec, '-c:a', 'aac', '-shortest', out);
  const r = spawnSync('ffmpeg', args, { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr);
  return total;
};

// A video written the way nearly all HD video is: with the BT.709 numbers, and saying so. cards: [[colour, seconds], ...].
const BT709 = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'];
const make709 = (out, cards, size = '320x180') => {
  const args = ['-y', '-v', 'error']; for (const [c, d] of cards) args.push('-f', 'lavfi', '-i', `color=c=${c}:s=${size}:r=30:d=${d},format=rgb24`);
  args.push('-filter_complex', `${cards.map((_, i) => `[${i}:v]`).join('')}concat=n=${cards.length}:v=1:a=0,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[v]`, '-map', '[v]', '-c:v', 'libx264', '-crf', '10', ...BT709, out);
  const r = spawnSync('ffmpeg', args, { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr);
};
// The colour in the middle of a picture, or of a video at second t, as the numbers a screen is given.
const rgbOf = (file, t = 0) => [...spawnSync('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', 'format=rgb24,crop=8:8', '-f', 'rawvideo', '-'], { encoding: 'buffer' }).stdout.subarray(0, 3)];
const sameColour = (a, b, by = 6) => a.length === 3 && b.length === 3 && a.every((v, i) => Math.abs(v - b[i]) <= by);
// What a video file says about how its numbers are to be read: a player follows this.
const labels = (file) => spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,pix_fmt,color_range,color_space,color_transfer,color_primaries', '-of', 'default=nw=1', file], { encoding: 'utf8' }).stdout.trim();

test('studying a reference video: its shots, frames and colours, written out for the agents, and the files a remake starts from', { skip: hasFfmpegTest(), timeout: 60000 }, async () => {
  const { analyzeReference, activity, frameColours, writeReference, loadReference, writeRemake, shotIsBuilt, referenceProblem, compositionFor, REF_DIR } = await import('../lib/reference.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-ref-'));
  try {
    fs.mkdirSync(path.join(dir, 'assets'));
    const file = path.join(dir, 'assets', 'reference.mp4');
    makeReference(file, { cards: [['0x101020', 1.5], ['0xffd400', 2], ['0x2060ff', 10]] }); // the last one is a long take
    // How much the picture changes, four times a second: nothing, but for the two cuts.
    const moves = activity(file);
    assert.equal(moves.length, 54); assert.deepEqual(moves.slice(0, 3).map((m) => m.t), [0, 0.25, 0.5]);
    assert.deepEqual(moves.filter((m) => m.d > 20).map((m) => m.t), [1.5, 3.5]); assert.ok(moves.filter((m) => m.d <= 20).every((m) => m.d < 0.2), 'a card that stands still');
    const logs = []; const ref = analyzeReference(file, path.join(dir, REF_DIR), { onLog: (t) => logs.push(t) });
    assert.equal(ref.duration, 13.5); assert.equal(ref.width, 320); assert.equal(ref.height, 180); assert.equal(ref.fps, 30); assert.equal(ref.hasAudio, true);
    assert.deepEqual(ref.shots.map((s) => [s.n, s.start, s.end, s.cut]), [[1, 0, 1.5, true], [2, 1.5, 3.5, true], [3, 3.5, 8.5, true], [4, 8.5, 13.5, false]]);
    assert.deepEqual(ref.shots.map((s) => s.frames.length), [3, 3, 5, 5]);
    for (const s of ref.shots) for (const f of s.frames) { assert.ok(f.t >= s.start && f.t <= s.end, 'a frame is inside its shot'); assert.ok(fs.statSync(path.join(dir, f.file)).size > 300, f.file); }
    assert.equal(ref.shots[1].frames[0].file, '.analysis/reference/shot-02-1.jpg'); assert.equal(ref.shots[1].frames[0].t, 1.62, 'not on the cut');
    // Shots 3 and 4 join without a cut: the frame of that moment is one file, the last of shot 3 and the first of shot 4.
    assert.deepEqual(ref.shots[2].frames.at(-1), { t: 8.5, file: '.analysis/reference/shot-04-1.jpg' }); assert.deepEqual(ref.shots[3].frames[0], { t: 8.5, file: '.analysis/reference/shot-04-1.jpg' });
    assert.ok(!fs.existsSync(path.join(dir, REF_DIR, 'shot-03-5.jpg')));
    const near = (hex, r, g, b) => { const v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)); return Math.hypot(v[0] - r, v[1] - g, v[2] - b) < 24; };
    assert.ok(near(ref.shots[0].colours[0].hex, 16, 16, 32), ref.shots[0].colours[0].hex); assert.ok(near(ref.shots[1].colours[0].hex, 255, 212, 0), ref.shots[1].colours[0].hex); assert.ok(near(ref.shots[3].colours[0].hex, 32, 96, 255), ref.shots[3].colours[0].hex);
    assert.ok(ref.shots[0].colours[0].share > 0.9);
    // Read to the digit where the film is plain: white is #ffffff, not nearly white.
    const white = path.join(dir, 'white.mp4'); makeReference(white, { cards: [['white', 1], ['black', 1]] });
    assert.deepEqual(frameColours(white, [0.5]).map((c) => c.hex), ['#ffffff']); assert.deepEqual(frameColours(white, [0.5, 1.5]).map((c) => c.hex).sort(), ['#000000', '#ffffff']);
    // The pictures the agents are given have the colours of the video. Most HD video is written with other numbers
    // (BT.709) than a JPEG is: copied over as they are, this red came out as (208,28,49) and the green as (45,216,67).
    const { extractFrame } = await import('../lib/analyze.mjs');
    const strong = path.join(dir, 'strong.mp4'); make709(strong, [['0xe03030', 1], ['0x20c040', 1]]);
    assert.ok(sameColour(rgbOf(strong, 0.5), [224, 48, 48]) && sameColour(rgbOf(strong, 1.5), [32, 192, 64]), 'the video itself');
    const seen = analyzeReference(strong, path.join(dir, 'strong'), {});
    assert.deepEqual(seen.shots.map((s) => [s.start, s.end]), [[0, 1], [1, 2]]);
    const [red, green] = seen.shots.map((s) => rgbOf(path.join(dir, 'strong', path.basename(s.frames[0].file))));
    assert.ok(sameColour(red, [224, 48, 48]), `red in the picture: ${red}`); assert.ok(sameColour(green, [32, 192, 64]), `green in the picture: ${green}`);
    // So have the pictures of footage in any project.
    const thumb = path.join(dir, 'thumb.jpg'); assert.ok(extractFrame(strong, 1.5, thumb)); assert.ok(sameColour(rgbOf(thumb), [32, 192, 64]), `green in a picture of footage: ${rgbOf(thumb)}`);
    // One frame of each shot on one sheet, and the moments they were taken at (the remake is pictured at the same ones).
    assert.equal(ref.sheet.file, '.analysis/reference/sheet.jpg'); assert.ok(fs.existsSync(path.join(dir, ref.sheet.file))); assert.deepEqual(ref.sheet.times, [0.75, 2.5, 6, 11]);
    assert.match(logs[0], /finding the shots/); assert.match(logs.at(-1), /shot 4 of 4/);
    Object.assign(ref, { file: 'assets/reference.mp4', name: 'launch.mp4', sound: 'assets/reference-sound.m4a', notes: 'Our product is Acme' });
    writeReference(dir, ref);
    const md = fs.readFileSync(path.join(dir, 'REFERENCE.md'), 'utf8');
    assert.match(md, /^# Reference video: launch\.mp4\n/); assert.match(md, /`assets\/reference\.mp4`: 0:13\.50 long, 320×180, 30 fps, with sound, 4 shots\./);
    assert.match(md, /Every shot is a composition file of its own in `shots\/`, and `index\.html` plays them one after another\. They share `shots\/look\.css`/);
    assert.match(md, /Its sound is in index\.html already, as the clip `#ref-sound`/); assert.match(md, /What the person wants different from the reference: Our product is Acme/);
    assert.match(md, /## Shot 2 · 0:01\.50 to 0:03\.50 \(2 s\)\n- File: `shots\/s02\.html`, played in index\.html by the clip `#s02` from 1\.5 s to 3\.5 s\n- Starts with a cut\n- Frames: `\.analysis\/reference\/shot-02-1\.jpg` \(0:01\.62\)/);
    assert.match(md, /## Shot 4 · 0:08\.50 to 0:13\.50 \(5 s\)\n- File: `shots\/s04\.html`, [^\n]*\n- Starts without a cut: the picture of shot 3 goes on\n/);
    assert.deepEqual(loadReference(dir).shots.map((s) => s.n), [1, 2, 3, 4]); assert.equal(loadReference(os.tmpdir()), null);
    // What cannot be a reference, as a sentence for the person.
    assert.equal(referenceProblem({ hasVideo: true, duration: 300 }), null);
    assert.match(referenceProblem({ hasVideo: true, duration: 301 }), /^This video is 5:01\.00 long\. A reference can be up to 5 minutes/);
    assert.match(referenceProblem({ hasVideo: false, hasAudio: true, duration: 20 }), /no picture/); assert.match(referenceProblem(null), /no picture/);
    assert.throws(() => analyzeReference(path.join(dir, 'REFERENCE.md'), path.join(dir, 'x')), /no picture/);
    // The composition that remakes it: the reference's own size made even, at a frame rate a render can afford.
    assert.deepEqual(compositionFor(ref), { width: 320, height: 180, fps: 30, duration: 13.5 });
    assert.deepEqual(compositionFor({ width: 1081, height: 1919, fps: 59.94, duration: 8 }), { width: 1080, height: 1918, fps: 30, duration: 8 });
    assert.equal(compositionFor({ width: 1920, height: 1080, fps: 23.976, duration: 8 }).fps, 24); assert.equal(compositionFor({ width: 1920, height: 1080, fps: 50, duration: 8 }).fps, 25);
    // What a remake starts from: a film that plays one file per shot, with its sound; nothing is drawn yet.
    writeRemake(dir, ref, { title: 'Acme <launch>', id: 'acme' });
    const film = parseProject(dir);
    assert.equal(film.id, 'acme'); assert.equal(film.width, 320); assert.equal(film.height, 180); assert.equal(film.duration, 13.5); assert.equal(film.fps, 30);
    assert.deepEqual(film.clips.map((c) => [c.id, c.start, c.duration, c.track, c.src, c.depth]), [['ref-sound', 0, 13.5, 0, 'assets/reference-sound.m4a', 0], ['s01', 0, 1.5, 1, 'shots/s01.html', 0], ['s02', 1.5, 2, 1, 'shots/s02.html', 0], ['s03', 3.5, 5, 1, 'shots/s03.html', 0], ['s04', 8.5, 5, 1, 'shots/s04.html', 0]]);
    assert.match(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), /<title>Acme &lt;launch><\/title>/);
    const three = parseProject(dir, 'shots/s03.html');
    assert.deepEqual([three.id, three.width, three.height, three.duration, three.fps, three.clips.length], ['s03', 320, 180, 5, 30, 0], 'the file of a shot: the film\'s size, the shot\'s length, an empty stage');
    assert.match(fs.readFileSync(path.join(dir, 'shots/s03.html'), 'utf8'), /<link rel="stylesheet" href="look\.css">/); assert.match(fs.readFileSync(path.join(dir, 'shots/look.css'), 'utf8'), /:root \{\n\}/);
    assert.equal(shotIsBuilt(dir, 3), false); assert.equal(shotIsBuilt(dir, 9), false);
    fs.writeFileSync(path.join(dir, 'shots/s03.html'), fs.readFileSync(path.join(dir, 'shots/s03.html'), 'utf8').replace('</div>\n</body>', '  <div id="scene" class="clip" data-start="0" data-duration="5"></div>\n</div>\n</body>'));
    assert.equal(shotIsBuilt(dir, 3), true);
    assert.deepEqual(parseProject(dir).clips.filter((c) => c.depth === 1).map((c) => [c.id, c.start, c.duration, c.parent]), [['scene', 3.5, 5, 's03']], 'what is in a shot plays at the shot\'s place in the film');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('what the agents are asked in a remake: the look, each shot on its own, and the last check of the film', async () => {
  const { lookPrompt, shotPrompt, finishPrompt } = await import('../lib/reference.mjs');
  const frames = (n, at) => at.map((t, i) => ({ t, file: `.analysis/reference/shot-0${n}-${i + 1}.jpg` }));
  const join = { t: 6, file: '.analysis/reference/shot-03-1.jpg' }; // shots 2 and 3 join without a cut: one frame for both
  const ref = { file: 'assets/reference.mp4', duration: 9, width: 1920, height: 1080, fps: 30, sheet: { file: '.analysis/reference/sheet.jpg', cols: 2, times: [1.25, 4.25, 7.5] }, shots: [
    { n: 1, start: 0, end: 2.5, cut: true, frames: frames(1, [0.12, 1.25, 2.38]), colours: [{ hex: '#101020', share: 0.96 }, { hex: '#ffd400', share: 0.002 }] },
    { n: 2, start: 2.5, end: 6, cut: true, frames: [...frames(2, [2.62, 4.25]), join], colours: [] },
    { n: 3, start: 6, end: 9, cut: false, frames: [join, ...frames(3, [0, 7.5, 8.88]).slice(1)], colours: [{ hex: '#ffffff', share: 1 }] }] };
  // The look comes first: the shots are built side by side, and this is what keeps them one film.
  const look = lookPrompt(ref);
  assert.match(look, /^Remake: set the look of the film\.\n/); assert.match(look, /Each of its 3 shots is a file of its own \(`shots\/s01\.html` to `shots\/s03\.html`\)\. Several agents build them at the same time, and each sees only its own shot\./);
  assert.match(look, /1\. Look at `\.analysis\/reference\/sheet\.jpg` \(open it with Read\)/); assert.match(look, /2\. Write `shots\/look\.css`\. Every shot loads it\./); assert.match(look, /for a stage of 1920×1080/); assert.match(look, /3\. Build no shot/);
  assert.match(look, /A font that is not on every computer is loaded from a file: download it into `assets\/` \(names that start with `font-`\) and load it with `@font-face` and `url\("\.\.\/assets\/font-….woff2"\)`, not with a link to a website\./);
  assert.match(lookPrompt(ref, { kind: 'codex', notes: 'Use our green' }), /sheet\.jpg` \(attached\)[^]*\n\nWhat the person wants different from the reference \(apply it where it is about the look\): Use our green\n\nReply in a few lines/);
  // A shot: its own file, its own clock, and frames timed on that clock.
  const one = shotPrompt(ref, 1);
  assert.match(one, /^Remake: build shot 1 of 3\.\n/); assert.match(one, /and other agents are building the other shots right now\. Yours is `shots\/s01\.html`: change that file and nothing else \(files you make for it go in `assets\/`, with names that start with `s01-`\)\./);
  assert.match(one, /- The file is there with an empty stage, 1920×1080 and 2\.5 s long\. Time in it starts at 0, and the film has 30 frames a second: frame k of the shot is at k\/30 s\. In the film the shot runs from 0:00\.00 to 0:02\.50 \(second 0 to 2\.5\)/);
  assert.match(one, /- It starts the film\.\n- It ends with a cut\.\n/); assert.match(one, /open each one with the Read tool, in order\): `\.analysis\/reference\/shot-01-1\.jpg` \(0\.12 s\), `\.analysis\/reference\/shot-01-2\.jpg` \(1\.25 s\), /);
  assert.match(one, /- Every frame of the shot, numbered the way the shot counts them \(file 012 is frame 12, at 12\/30 s\): `ffmpeg -v error -y -ss 0 -t 2\.5 -i assets\/reference\.mp4 -vf fps=30,format=rgb24 -q:v 2 -start_number 0 \.analysis\/reference\/s01-f%03d\.jpg` \(`format=rgb24` keeps the colours right\)\./);
  assert.match(one, /- One moment at full size, or a part of it: `ffmpeg -v error -y -ss <second in the film> -i assets\/reference\.mp4 -frames:v 1 \.analysis\/reference\/s01-look\.png` \(second in the film = 0 \+ time in the shot;/);
  assert.match(one, /- Colours in it, the most first \(close, not exact\): #101020 96%, #ffd400 under 1%/); assert.match(one, /- The look: the file loads `shots\/look\.css`/);
  assert.doesNotMatch(one, /has clips in it already|wants different|curl/);
  const two = shotPrompt(ref, 2, { notes: 'Our product is Acme', kind: 'codex', again: true });
  assert.match(two, /second 2\.5 to 6\)/); assert.match(two, /- It starts with a cut\.\n- It ends without a cut: at 3\.5 s shot 3 takes over with the picture in `\.analysis\/reference\/shot-03-1\.jpg`, built by another agent from that same frame\. Arrive at exactly that picture: every piece at the place and size it has there/);
  assert.match(two, /they are attached to this message, in order\): `\.analysis\/reference\/shot-02-1\.jpg` \(0\.12 s\), `\.analysis\/reference\/shot-02-2\.jpg` \(1\.75 s\), `\.analysis\/reference\/shot-03-1\.jpg` \(3\.5 s\)/);
  assert.match(two, /Colours in it, the most first \(close, not exact\): not read/); assert.match(two, /second in the film = 2\.5 \+ time in the shot/); assert.match(two, /-ss 2\.5 -t 3\.5 -i assets\/reference\.mp4 -vf fps=30,format=rgb24 -q:v 2 -start_number 0 \.analysis\/reference\/s02-f%03d\.jpg/);
  assert.match(two, /- `shots\/s02\.html` has clips in it already, from a run that was cut short\. Check them against the frames: finish or replace them\./);
  assert.match(two, /\n\nWhat the person wants different from the reference \(apply it where this shot shows it\): Our product is Acme\n\nReply in one line/);
  // A long take is several shots that join without a cut: both sides are told which frame is the picture of the join.
  const three = shotPrompt(ref, 3);
  assert.match(three, /- It starts without a cut: the picture of shot 2 goes on\. Another agent builds that shot from the same frame \(`\.analysis\/reference\/shot-03-1\.jpg`\), so at 0 s draw exactly that frame: every piece in it, at its place and size\./);
  assert.match(three, /- It ends the film\./); assert.match(three, /`\.analysis\/reference\/shot-03-1\.jpg` \(0 s\), `\.analysis\/reference\/shot-03-2\.jpg` \(1\.5 s\)/);
  assert.match(shotPrompt(ref, 3, { alone: true }), /Every shot is a composition file of its own\. Yours is `shots\/s03\.html`/);
  // With a renderer on the computer an agent is told how to see its own shot next to the reference.
  const url = 'http://127.0.0.1:8787/api/projects/prj_1/frame';
  assert.match(shotPrompt(ref, 2, { frameUrl: url }), /- Check before you reply: `curl -s -o \.analysis\/reference\/check-02\.jpg "http:\/\/127\.0\.0\.1:8787\/api\/projects\/prj_1\/frame\?entry=shots\/s02\.html&t=1\.75&w=960"` saves a picture of your shot at 1\.75 s \(any `t` works\)\. Open it with Read next to `\.analysis\/reference\/shot-02-2\.jpg`, and do the same for the last frame\. Correct what is clearly off/);
  assert.match(shotPrompt(ref, 3, { frameUrl: url, kind: 'codex' }), /saves a picture of your shot at 1\.5 s \(any `t` works\)\. Look at it next to `\.analysis\/reference\/shot-03-2\.jpg`, and do the same for one more moment and for 0 s\./);
  // The last check: the film as a whole, the joins, the look.
  const end = finishPrompt(ref, { empty: [2] });
  assert.match(end, /^Remake: all 3 shots are built\. Check the film as a whole\.\n/); assert.match(end, /Each is a file of its own \(`shots\/s01\.html` to `shots\/s03\.html`\), built by an agent that saw only its own shot\./);
  assert.match(end, /1\. Look at `\.analysis\/reference\/sheet\.jpg` \(open it with Read\)/); assert.match(end, /2\. Nothing is on the stage of shot 2 \(`shots\/s02\.html`\)\. Build it now, from its frames in REFERENCE\.md\./);
  assert.match(end, /3\. Shot 3 starts without a cut \(at second 6 of the film\), and the shot before was built by someone else\. Nothing may jump there\. Read how the shot before ends and how this one starts\. Where something jumps, correct the start of the later shot/);
  assert.match(end, /4\. The look is one film/); assert.match(end, /5\. Leave index\.html as it is: the shots sit at the times REFERENCE\.md gives, and the stage's data-duration stays 9\./);
  assert.doesNotMatch(end, /curl/); assert.match(end, /after a line that says exactly `Details:` list what could not be rebuilt/);
  assert.match(finishPrompt(ref, { empty: [1, 2, 3] }), /2\. Nothing is on the stage of shots 1, 2 and 3 \(`shots\/s01\.html`, `shots\/s02\.html` and `shots\/s03\.html`\)\. Build them now, from their frames/);
  // With a picture of the remake laid out like the reference's sheet, the two are set side by side.
  const seen = finishPrompt(ref, { frameUrl: url, sheet: '.analysis/reference/remake-sheet.jpg', kind: 'codex' });
  assert.match(seen, /1\. Compare `\.analysis\/reference\/remake-sheet\.jpg` \(the remake\) with `\.analysis\/reference\/sheet\.jpg` \(the reference\), both attached\. Each shows one frame of every shot at the same moment, in order, 2 in a row\./);
  assert.match(seen, /2\. Shot 3 starts without a cut[^\n]* Take a picture of the film one frame before each of those moments \(0\.033 s earlier\) and one at the moment itself, and compare the two: no more may change between them than in any other frame of that motion\./);
  assert.match(seen, /\nA picture of the film at a second: `curl -s -o \.analysis\/reference\/check\.jpg "http:\/\/127\.0\.0\.1:8787\/api\/projects\/prj_1\/frame\?t=<second in the film>&w=960"`\. Of one shot alone: add `entry=shots\/sNN\.html&` before `t=`/);
  // A film of one shot has nobody working beside anybody.
  const solo = { ...ref, duration: 2.5, shots: ref.shots.slice(0, 1) };
  assert.match(lookPrompt(solo), /Its one shot is a file of its own \(`shots\/s01\.html`\), built in the next step\./);
  assert.match(shotPrompt(solo, 1), /Every shot is a composition file of its own\. Yours is `shots\/s01\.html`: change that file and nothing else\.\n/); assert.match(shotPrompt(solo, 1), /- It starts the film\.\n- It ends the film\./);
  assert.match(finishPrompt(solo), /Each is a file of its own \(`shots\/s01\.html`\)\. Make them one film/);
});

test('a remake from start to end: the look, the shots side by side, the last check; a limit, a stop and a restart in between, and nothing built twice', { skip: hasFfmpegTest(), timeout: 180000 }, async () => {
  const { spawn } = await import('node:child_process');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-home-')); const store = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-codex-')); const port = 18000 + Math.floor(Math.random() * 2000);
  const BASE = `http://127.0.0.1:${port}`; let server = null;
  const start = async () => {
    // Two agents at a time: shot 2 runs into the usage limit once; shots 3, 4 and 5 hang the first time they are asked for.
    server = spawn(process.execPath, [path.join(here, '..', 'server.mjs')], { env: { ...process.env, VIDEDITOR_HOME: home, VIDEDITOR_PORT: String(port), VIDEDITOR_NO_DEMO: '1', VIDEDITOR_AGENT: '', VIDEDITOR_CODEX_BIN: fakeCodex, VIDEDITOR_CLAUDE_BIN: path.join(home, 'no-claude'), VIDEDITOR_REMAKE_AGENTS: '2', FAKE_CODEX_DIR: store, FAKE_CODEX_LIMIT_SHOT: '2', FAKE_CODEX_SLOW_SHOT: '3,4,5', FAKE_CODEX_SHOT_MS: '150' }, stdio: 'ignore' });
    for (let i = 0; i < 100; i++) { try { await fetch(BASE + '/api/build'); return; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  };
  const stop = async () => { server.kill('SIGKILL'); await new Promise((r) => server.on('close', r)); };
  const api = async (method, url, body) => { const r = await fetch(BASE + url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const upload = async (file, name, headers = {}) => { const r = await fetch(BASE + '/api/remake', { method: 'POST', headers: { 'x-filename': encodeURIComponent(name), ...headers }, body: fs.readFileSync(file) }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const calls = () => { try { return fs.readFileSync(path.join(store, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };
  const uploadsLeft = () => fs.readdirSync(path.join(home, 'data')).filter((f) => /^(upload|reference)-/.test(f));
  try {
    await start();
    // A .mov (the browser does not play it as it is), and its last card is a long take: two shots that join without a cut.
    // It says BT.709 about its colours, as most videos do.
    const file = path.join(home, 'launch film.mov'); makeReference(file, { cards: [['0x101020', 1.5], ['0xffd400', 1.5], ['0x2060ff', 1.5], ['0xf0f0f0', 9]], codec: ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', ...BT709] });
    const sound = path.join(home, 'only sound.m4a'); assert.equal(spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:a', 'aac', sound]).status, 0);
    // Nothing is made before the person has said the video is theirs to remake, or from a file with no picture.
    const unsigned = await upload(file, 'launch film.mov'); assert.equal(unsigned.status, 400); assert.match(unsigned.body.error, /^Confirm that this is your video, or that you have the right to use it\.$/);
    const deaf = await upload(sound, 'only sound.m4a', { 'x-rights': '1' }); assert.equal(deaf.status, 400); assert.match(deaf.body.error, /no picture/);
    assert.deepEqual((await api('GET', '/api/state')).body.projects, []); assert.deepEqual(uploadsLeft(), [], 'a refused upload is not kept'); assert.ok(!fs.existsSync(path.join(home, 'projects')) || !fs.readdirSync(path.join(home, 'projects')).length, 'no project folder is left behind');

    const made = await upload(file, 'launch film.mov', { 'x-rights': '1', 'x-notes': encodeURIComponent('Our product is Acme') }); assert.equal(made.status, 201, JSON.stringify(made.body));
    const prj = made.body; const id = prj.id; const inProject = (f) => path.join(prj.dir, f);
    assert.equal(prj.name, 'launch film'); assert.deepEqual(uploadsLeft(), []);
    assert.deepEqual({ ...prj.remake, versionId: null, createdAt: null }, { reference: 'assets/reference.mov', name: 'launch_film.mov', shots: 5, look: false, built: [], building: [], checked: false, done: 0, state: 'ready', why: null, versionId: null, notes: 'Our product is Acme', createdAt: null });
    // The reference is the first thing in Review, before v1, as a file the browser plays.
    assert.deepEqual(prj.versions.map((v) => [v.number, v.label, v.source, v.playable, path.extname(v.fileName), v.id === prj.remake.versionId]), [[0, 'Reference', 'reference', true, '.mp4', true]]); assert.equal(prj.nextVersion, 1);
    // It is shown written the way a render is, not the way it came: a player reads the two files alike (a Mac shows a
    // file that says BT.709 lighter than one that does not). The picture, the length and the sound are the same.
    const shown = path.join(home, 'data', 'media', prj.versions[0].fileName);
    assert.match(labels(file), /color_space=bt709\ncolor_transfer=bt709\ncolor_primaries=bt709/); assert.doesNotMatch(labels(shown), /bt709/);
    for (const t of [0.75, 2.25, 3.75, 8]) assert.ok(sameColour(rgbOf(shown, t), rgbOf(file, t), 4), `at ${t} s: ${rgbOf(shown, t)} for ${rgbOf(file, t)}`);
    assert.ok(Math.abs(prj.versions[0].duration - 13.5) < 0.05, `${prj.versions[0].duration} s`); assert.equal(prj.versions[0].hasAudio, true); assert.equal(prj.versions[0].width, 320); assert.equal(prj.versions[0].height, 180);
    assert.match(labels(inProject('assets/reference.mov')), /color_transfer=bt709/, 'the project keeps the file as it came');
    // The film plays one file per shot, in the shots' places; nothing is drawn yet.
    const film = () => parseProject(prj.dir); const top = () => film().clips.filter((c) => c.depth === 0).map((c) => [c.id, c.start, c.duration, c.src]);
    const filmAsMade = [['ref-sound', 0, 13.5, 'assets/reference-sound.m4a'], ['s01', 0, 1.5, 'shots/s01.html'], ['s02', 1.5, 1.5, 'shots/s02.html'], ['s03', 3, 1.5, 'shots/s03.html'], ['s04', 4.5, 4.5, 'shots/s04.html'], ['s05', 9, 4.5, 'shots/s05.html']];
    assert.equal(film().width, 320); assert.equal(film().height, 180); assert.equal(film().duration, 13.5); assert.equal(film().fps, 30); assert.deepEqual(top(), filmAsMade);
    for (const f of ['assets/reference.mov', 'assets/reference-sound.m4a', 'REFERENCE.md', 'shots/look.css', 'shots/s05.html', '.analysis/reference/shots.json', '.analysis/reference/shot-01-1.jpg', '.analysis/reference/sheet.jpg']) assert.ok(fs.existsSync(inProject(f)), f);
    assert.match(fs.readFileSync(inProject('BRIEF.md'), 'utf8'), /A remake of the video launch_film\.mov.*\n\nWhat should be different from the reference: Our product is Acme/s);
    await api('PATCH', `/api/projects/${id}`, { autoRender: false }); // this test is about the building
    const chat = async () => (await api('GET', `/api/projects/${id}/chat`)).body;
    const until = async (test, what) => { for (let i = 0; i < 400; i++) { const c = await chat(); if (test(c)) return c; await new Promise((r) => setTimeout(r, 50)); } throw new Error(`waited in vain for ${what}: ${JSON.stringify((await chat()).remake)}`); };
    const go = async () => { const r = await api('POST', `/api/projects/${id}/remake`, { action: 'start' }); assert.equal(r.status, 202, JSON.stringify(r.body)); assert.equal(r.body.remake.state, 'running'); };
    const inShot = (n) => (parseProject(prj.dir, `shots/s0${n}.html`)?.clips || []).map((c) => c.id);

    // 1. The look, then shots 1 and 2 side by side. Shot 2 runs into the agent's usage limit: shot 1 is left to end,
    //    no further shot is started, and the remake stops and says why.
    await go();
    let st = await until((c) => c.remake.state === 'stopped' && !c.running, 'the limit');
    assert.equal(st.remake.look, true); assert.deepEqual(st.remake.built, [1]); assert.deepEqual(st.remake.building, []); assert.equal(st.remake.done, 2); assert.match(st.remake.why, /^You’ve hit your usage limit\./); assert.equal(st.queued, 0);
    assert.match(fs.readFileSync(inProject('shots/look.css'), 'utf8'), /--ref-bg: #123/); assert.deepEqual([1, 2, 3].map(inShot), [['card'], [], []]);
    // 2. Continue: the look is not asked for again. Shots 2 and 3 start, then 4: two agents at a time. 3 and 4 are
    //    under way, side by side, when the person presses Stop.
    await go();
    st = await until((c) => c.running && c.remake.building.join() === '3,4' && inShot(3).join() === 'half' && inShot(4).join() === 'half', 'shots 3 and 4 to be under way');
    assert.deepEqual(st.remake.built, [1, 2]); assert.equal(st.queued, 0, 'a job is going: nothing waits');
    const waiting = await api('POST', `/api/projects/${id}/agent`, { message: 'hello' }); assert.equal(waiting.status, 202); assert.ok(waiting.body.queued, 'while the shots are built, a message waits: the agents have the files');
    const stopped = await api('POST', `/api/projects/${id}/remake`, { action: 'stop' }); assert.equal(stopped.body.remake.state, 'stopped');
    st = await until((c) => !c.running && c.chat.at(-1)?.role === 'agent' && /^ok /.test(c.chat.at(-1).text), 'the stop, and then the message that waited');
    assert.equal(st.remake.state, 'stopped'); assert.equal(st.remake.why, 'Stopped by you.'); assert.deepEqual(st.remake.built, [1, 2]); assert.deepEqual(st.remake.building, []);
    // 3. Continue: shots 3 and 4 are finished, not built a second time; shot 5 is under way when ChopChop is closed.
    await go();
    await until((c) => c.running && c.remake.built.join() === '1,2,3,4' && inShot(5).join() === 'half', 'shot 5 to be under way');
    await stop(); await start();
    st = await chat(); assert.equal(st.remake.state, 'stopped'); assert.equal(st.remake.why, 'ChopChop was closed while it was building.'); assert.deepEqual(st.remake.built, [1, 2, 3, 4]); assert.deepEqual(st.remake.building, []); assert.equal(st.running, null);
    // 4. Continue: shot 5, then one check of the whole film. Then it is built.
    await go();
    st = await until((c) => c.remake.state === 'done' && !c.running, 'the end');
    assert.equal(st.remake.done, 7, 'the look, five shots and the last check'); assert.equal(st.remake.checked, true); assert.equal(st.remake.why, null); assert.equal(st.queued, 0);
    assert.deepEqual([1, 2, 3, 4, 5].map(inShot), [['card'], ['card'], ['card'], ['card'], ['card']], 'every shot once, each in its own file');
    assert.deepEqual(top(), filmAsMade, 'the film itself was not touched');
    assert.deepEqual(film().clips.filter((c) => c.depth === 1).map((c) => [c.parent, c.id, c.start, c.duration]), [['s01', 'card', 0, 1.5], ['s02', 'card', 1.5, 1.5], ['s03', 'card', 3, 1.5], ['s04', 'card', 4.5, 4.5], ['s05', 'card', 9, 4.5]]);
    // What the agents were given: every step in a conversation of its own; a shot that was cut short is named as such.
    const asked = calls().filter((c) => /^Remake: /.test(c.message)); const first = (c) => c.message.split('\n')[0] + (/has clips in it already/.test(c.message) ? ' (again)' : '');
    assert.equal(first(asked[0]), 'Remake: set the look of the film.'); assert.equal(first(asked.at(-1)), 'Remake: all 5 shots are built. Check the film as a whole.');
    assert.deepEqual(asked.slice(1, -1).map(first).sort(), ['Remake: build shot 1 of 5.', 'Remake: build shot 2 of 5.', 'Remake: build shot 2 of 5.', 'Remake: build shot 3 of 5.', 'Remake: build shot 3 of 5. (again)', 'Remake: build shot 4 of 5.', 'Remake: build shot 4 of 5. (again)', 'Remake: build shot 5 of 5.', 'Remake: build shot 5 of 5. (again)']);
    assert.ok(asked.every((c) => c.resume === null)); assert.deepEqual(asked[0].images, ['.analysis/reference/sheet.jpg']);
    const shot = (n) => asked.find((c) => c.message.startsWith(`Remake: build shot ${n} of 5.`));
    assert.deepEqual(shot(1).images, ['.analysis/reference/shot-01-1.jpg', '.analysis/reference/shot-01-2.jpg', '.analysis/reference/shot-01-3.jpg']);
    assert.match(shot(1).message, /other agents are building the other shots right now\. Yours is `shots\/s01\.html`/); assert.match(shot(1).message, /Our product is Acme/);
    // The long take: shots 4 and 5 join without a cut, and both are handed the frame of that moment.
    assert.equal(shot(4).images.at(-1), '.analysis/reference/shot-05-1.jpg'); assert.equal(shot(5).images[0], '.analysis/reference/shot-05-1.jpg');
    assert.match(shot(4).message, /- It ends without a cut: at 4\.5 s shot 5 takes over with the picture in `\.analysis\/reference\/shot-05-1\.jpg`/); assert.match(shot(5).message, /- It starts without a cut: the picture of shot 4 goes on\./);
    assert.match(asked[0].config.developer_instructions, /## Remaking a reference video\n/); assert.match(asked[0].config.developer_instructions, /## Reference video\nThis project remakes a reference video in 5 shots\.[^\n]* shot 3 is shots\/s03\.html, played in index\.html by the clip #s03\./);
    // With a renderer on this computer an agent is told how to see its own shot, and the last check gets a picture of
    // the remake laid out like the reference's sheet.
    const sees = !!loadPlaywright();
    assert.equal(new RegExp(`Check before you reply: \`curl -s -o \\.analysis/reference/check-01\\.jpg "http://127\\.0\\.0\\.1:${port}/api/projects/${id}/frame\\?entry=shots/s01\\.html&t=`).test(shot(1).message), sees);
    assert.deepEqual(asked.at(-1).images, sees ? ['.analysis/reference/sheet.jpg', '.analysis/reference/remake-sheet.jpg'] : ['.analysis/reference/sheet.jpg']);
    assert.equal(/1\. Compare `\.analysis\/reference\/remake-sheet\.jpg` \(the remake\) with/.test(asked.at(-1).message), sees); assert.equal(fs.existsSync(inProject('.analysis/reference/remake-sheet.jpg')), sees);
    assert.match(asked.at(-1).message, /Shot 5 starts without a cut \(at second 9 of the film\)/); assert.doesNotMatch(asked.at(-1).message, /Nothing is on the stage/);
    if (sees) {
      // A picture of one shot alone, and of the film; a file outside the project is not a composition of it.
      const one = await fetch(`${BASE}/api/projects/${id}/frame?entry=shots/s02.html&t=0.5&w=320`); assert.equal(one.status, 200); assert.equal(one.headers.get('content-type'), 'image/jpeg'); assert.ok((await one.arrayBuffer()).byteLength > 500);
      assert.equal((await fetch(`${BASE}/api/projects/${id}/frame?t=2`)).status, 200);
      for (const bad of ['shots/none.html', '../../etc/passwd', 'REFERENCE.md']) assert.equal((await fetch(`${BASE}/api/projects/${id}/frame?entry=${encodeURIComponent(bad)}&t=0`)).status, 404, bad);
    }
    // The chat: the look, then every shot as a line with its frames and the answer right under it, then the check.
    const steps = st.chat.filter((m) => m.role === 'user' && m.author === 'ChopChop');
    assert.equal(steps[0].text, '🎬 Remake: the look of the film'); assert.deepEqual(steps[0].images, ['.analysis/reference/sheet.jpg']); assert.equal(steps.at(-1).text, '🎬 Remake: all 5 shots are built. Checking the whole film');
    const line = st.chat.findIndex((m) => m.text === '🎬 Remake: shot 1 of 5 (0:00.00 to 0:01.50)'); assert.ok(line > 0); assert.deepEqual(st.chat[line].images, shot(1).images); assert.equal(st.chat[line].remake, 1);
    assert.equal(st.chat[line + 1].role, 'agent'); assert.equal(st.chat[line + 1].text, 'Shot 1: a plain card in shots/s01.html.');
    assert.equal(st.chat.filter((m) => /^🎬 Remake: shot 2 of 5/.test(m.text)).length, 2, 'the try that ran into the limit is in the chat too'); assert.match(st.chat[st.chat.findIndex((m) => /^🎬 Remake: shot 2 of 5/.test(m.text)) + 1].error, /usage limit/);
    assert.equal(st.chat.at(-1).text, 'nothing to correct\nDetails:\n- every shot is a plain card: the stand-in does not look at the frames');
    assert.equal(st.chat.filter((m) => m.system).length, 0, 'no render while it was building');
    // History: the file of a shot as the agent left it can be brought back.
    assert.ok(fs.readdirSync(inProject('.history')).some((f) => /__shots~s01\.html__agent__shot 1\.html$/.test(f)), fs.readdirSync(inProject('.history')).join(' '));
    const again = await api('POST', `/api/projects/${id}/remake`, { action: 'start' }); assert.equal(again.status, 400); assert.match(again.body.error, /This remake is built/);
    // Afterwards an ordinary message is an ordinary message, and a change to the file of a shot counts as a change
    // to the film: it is rendered.
    await api('PATCH', `/api/projects/${id}`, { autoRender: true });
    const versions = async () => (await api('GET', `/api/projects/${id}`)).body.versions.map((v) => v.label);
    assert.deepEqual(await versions(), ['Reference']);
    const said = await api('POST', `/api/projects/${id}/agent`, { message: 'a small change [touch shots/s02.html]' }); assert.equal(said.status, 202);
    st = await until((c) => !c.running && c.chat.some((m) => m.role === 'agent' && m.text === 'touched shots/s02.html'), 'the reply'); assert.equal(calls().at(-1).message.split('\n').at(-1), 'a small change [touch shots/s02.html]'); assert.equal(st.remake.state, 'done');
    assert.match(fs.readFileSync(inProject('shots/s02.html'), 'utf8'), /<!-- touched -->/);
    if (sees) {
      for (let i = 0; i < 600 && (await versions()).length < 2; i++) await new Promise((r) => setTimeout(r, 100)); assert.deepEqual(await versions(), ['Reference', 'v1']);
      // The render and the reference beside it say the same about their colours.
      const v1 = (await api('GET', `/api/projects/${id}`)).body.versions[1]; assert.equal(labels(path.join(home, 'data', 'media', v1.fileName)), labels(shown));
    }
    assert.ok(fs.readdirSync(inProject('.history')).some((f) => /__shots~s02\.html__agent__/.test(f) && !/shot 2\.html$/.test(f)), 'and it is in the history of that file');
    // A project that is not a remake has nothing to start.
    const plain = (await api('POST', '/api/projects', { create: true, name: 'Plain' })).body;
    const none = await api('POST', `/api/projects/${plain.id}/remake`, { action: 'start' }); assert.equal(none.status, 400); assert.match(none.body.error, /does not remake a reference video/);
  } finally { await stop().catch(() => {}); fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(store, { recursive: true, force: true }); }
});

test('version numbers go on from the highest: a reference is number 0, the first render v1, and a removed number is not given again', async () => {
  const { Store } = await import('../lib/store.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-store-'));
  try {
    const s = new Store(dir); const p = s.addProject({ name: 'Numbers' });
    assert.equal(s.nextNumber(p.id), 1);
    const ref = s.addVersion(p.id, { label: 'Reference', number: 0, source: 'reference' }); assert.equal(ref.number, 0); assert.equal(ref.label, 'Reference');
    const v1 = s.addVersion(p.id, {}); const v2 = s.addVersion(p.id, {});
    assert.deepEqual(s.versions(p.id).map((v) => v.label), ['Reference', 'v1', 'v2']);
    s.removeVersion(v1.id); assert.equal(s.nextNumber(p.id), 3); assert.equal(s.addVersion(p.id, {}).label, 'v3'); assert.equal(v2.label, 'v2');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
