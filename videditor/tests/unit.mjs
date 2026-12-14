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

