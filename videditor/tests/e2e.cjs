// End-to-end: drives the real UI against a server on VIDEDITOR_URL (default :8787).
//   node videditor/server.mjs &  node videditor/tests/e2e.cjs
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const BASE = process.env.VIDEDITOR_URL || 'http://localhost:8787';

async function cleanup() {
  // Remove anything an E2E run created (also from earlier failed runs) so the demo stays tidy.
  const state = await (await fetch(BASE + '/api/state')).json();
  for (const p of state.projects.filter((p) => /^E2E /.test(p.name))) { await fetch(`${BASE}/api/projects/${p.id}`, { method: 'DELETE' }); if (p.dir && /\/projects\//.test(p.dir)) require('fs').rmSync(p.dir, { recursive: true, force: true }); }
  const demo = state.projects.find((p) => p.name.includes('demo')); if (!demo) return;
  // Agent runs (ours or the user's) may have changed the demo composition; the test needs the known one.
  if (demo.dir && /launch-demo$/.test(demo.dir)) { const fs = require('fs'), path = require('path'); fs.copyFileSync(path.resolve(__dirname, '..', 'examples', 'launch', 'index.html'), path.join(demo.dir, 'index.html')); }
  for (const v of demo.versions.filter((v) => v.notes === 'E2E agent version')) await fetch(`${BASE}/api/versions/${v.id}`, { method: 'DELETE' });
  const fb = await (await fetch(`${BASE}/api/feedback?projectId=${demo.id}`)).json();
  for (const f of fb.filter((f) => /^E2E/.test(f.body) && !f.replyTo)) await fetch(`${BASE}/api/feedback/${f.id}`, { method: 'DELETE' });
}

(async () => {
  await cleanup();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, permissions: [] });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(() => localStorage.setItem('videditor.author', 'E2E Bot'));

  // Library
  await page.goto(BASE + '/#/');
  await page.waitForSelector('.card:has-text("demo")');
  const name = await page.textContent('.card:has-text("demo") .name');
  // The name is written out only here; a file shows the icon, with the Studio | Review switch in the middle of the bar.
  assert.equal(await page.textContent('.topbar .brand-name'), 'ChopChop', 'the library names the app');
  console.log('library ok:', name.trim());
  // Review the first version (the one with the seeded notes), whatever else was rendered since.
  const demo0 = (await (await fetch(BASE + '/api/state')).json()).projects.find((p) => p.name.includes('demo'));
  await page.goto(`${BASE}/#/p/${demo0.id}?v=${demo0.versions[0].id}`);

  // Review loads, timeline lanes from the HyperFrames composition
  await page.waitForSelector('.review video');
  await page.waitForFunction(() => document.querySelector('.review video').readyState >= 1);
  assert.equal(await page.$('.topbar .brand-name'), null, 'a file shows the icon only');
  assert.ok(await page.$('.topbar .brand img'), 'the icon is there');
  { const off = await page.$eval('.tb-center .seg', (s) => { const r = s.getBoundingClientRect(); return Math.abs((r.left + r.right) / 2 - innerWidth / 2); }); assert.ok(off < 1, `Studio | Review is centred (off by ${off}px)`); }
  assert.ok((await page.textContent('.topbar .filetitle .ft-name')).includes('demo') && (await page.textContent('.topbar .filetitle .ct-name')).trim(), 'the file name and its version are one control');
  await page.waitForSelector('.lanes .clip');
  const laneClips = await page.$$eval('.lanes .clip', (els) => els.map((e) => e.textContent));
  assert.ok(laneClips.some((t) => t.includes('#title')), 'composition lane shows #title');
  console.log('lanes ok:', laneClips.length, 'clips');
  // Pause with a press as long as a person's: the icon must not be redrawn under the pointer while the video plays.
  { const bb = await (await page.$('button[title="Play / pause (space)"]')).boundingBox(); const press = async () => { await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await page.mouse.down(); await page.waitForTimeout(150); await page.mouse.up(); };
    await press(); await page.waitForFunction(() => !document.querySelector('.review video').paused, null, { timeout: 5000 }); await page.waitForTimeout(600); await press(); await page.waitForTimeout(300);
    assert.equal(await page.$eval('.review video', (v) => v.paused), true, 'the pause button in Review stops the video'); }

  // Seek by clicking a clip, step frames with keyboard
  await page.click('.lanes .clip:has-text("#title")');
  await page.waitForTimeout(300);
  let t = await page.$eval('video', (v) => v.currentTime);
  const titleStart = (await (await fetch(`${BASE}/api/projects/${demo0.id}/composition`)).json()).clips.find((c) => c.id === 'title').start;
  assert.ok(Math.abs(t - titleStart) < 0.2, `seeked to the title clip (got ${t}, clip starts ${titleStart})`);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(200);
  const t2 = await page.$eval('video', (v) => v.currentTime);
  assert.ok(t2 > t, 'frame step advanced');

  // Existing demo feedback shows, selecting one shows the drawing ghost
  const cards = await page.$$('.fb');
  console.log('feedback cards:', cards.length);
  await page.click('.fb:has-text("Avi")');
  await page.waitForTimeout(300);
  const hasGhost = await page.evaluate(() => { const c = document.querySelector('canvas.overlay'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true; return false; });
  assert.ok(hasGhost, 'selected note draws its annotation on the overlay');

  // Draw a rectangle and post a text note at the playhead
  await page.keyboard.press('Escape');
  await page.click('button[title="Draw (D)"]');
  const box = await page.$eval('canvas.overlay', (c) => { const r = c.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  await page.mouse.move(box.x + box.w * 0.2, box.y + box.h * 0.2); await page.mouse.down();
  await page.mouse.move(box.x + box.w * 0.6, box.y + box.h * 0.6, { steps: 5 }); await page.mouse.up();
  await page.fill('.composer textarea', 'E2E make this box bigger');
  await page.click('.composer .btn.primary');
  await page.waitForSelector('.fb:has-text("E2E make this box bigger")');
  const posted = await page.locator('.fb', { hasText: 'E2E make this box bigger' }).locator('.media img').count();
  assert.ok(posted > 0, 'annotated frame attached to the posted note');
  const onScreen = await page.locator('.fb', { hasText: 'E2E make this box bigger' }).locator('.ctx').textContent();
  assert.ok(onScreen.includes('On screen'), 'note has HyperFrames clip context');
  console.log('posted note with frame; context:', onScreen.trim());

  // Reply, mark done, filter
  console.log('step: reply');
  await page.click('.fb:has-text("E2E make this box bigger")');
  await page.fill('.fb.selected .replybox input', 'E2E reply');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.fb .reply:has-text("E2E reply")');
  const note = page.locator('.fb', { hasText: 'E2E make this box bigger' });
  await note.locator('button', { hasText: 'Done' }).click();
  await page.waitForSelector('.fb.done:has-text("E2E make this box bigger")');
  await page.click('.filters button:has-text("Open")');
  assert.equal(await note.count(), 0, 'done note hidden by Open filter');

  console.log('step: copy prompt');
  // Copy prompt modal contains the brief
  await page.click('.topbar .menuwrap > button.btn.primary');
  await page.click('.menu .menu-item:has-text("Copy prompt")');
  await page.waitForSelector('.modal pre');
  const brief = await page.textContent('.modal pre');
  assert.ok(brief.includes('# Video review brief'), 'brief rendered');
  assert.ok(brief.includes('On screen at'), 'brief includes clip context');
  await page.keyboard.press('Escape');

  console.log('step: agent api');
  // Agent-side API: register a version via the JSON endpoint and see it in the UI poll
  const state = await (await fetch(BASE + '/api/state')).json();
  const prj = state.projects.find((p) => p.name.includes('demo'));
  const r = await fetch(`${BASE}/api/projects/${prj.id}/versions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: prj.versions[0].filePath, notes: 'E2E agent version', postedByAgent: true }) });
  assert.equal(r.status, 201, 'agent version registered');
  const v3 = await r.json();
  await page.goto(`${BASE}/#/p/${prj.id}?v=${v3.id}`); await page.waitForTimeout(500);
  await page.waitForSelector('.topbar .filetitle .ct-name');
  const selected = await page.textContent('.topbar .filetitle .ct-name');
  assert.ok(selected.startsWith(v3.label) && selected.includes('agent'), `agent version selected (${selected})`);

  console.log('step: context');
  // Context tab shows the HyperFrames project and files; Versions tab lists versions
  await page.click('.tab:has-text("Context")');
  await page.waitForSelector('.cliplist .c');
  await page.waitForSelector('.files .f');
  await page.click('.tab:has-text("Versions")');
  const versions = await page.$$('.version-row');
  assert.ok(versions.length >= 2, 'demo + agent version listed');

  console.log('step: compare');
  // Compare view syncs playback
  await page.click('.topbar button:has-text("Compare")');
  await page.waitForSelector('.compare video.a');
  await page.waitForFunction(() => document.querySelectorAll('.compare video').length === 2 && [...document.querySelectorAll('.compare video')].every((v) => v.readyState >= 1));
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(300);
  const [ta, tb] = await page.$$eval('.compare video', (vs) => vs.map((v) => v.currentTime));
  assert.ok(Math.abs(ta - tb) < 0.1 && ta > 0, `compare videos synced (${ta} vs ${tb})`);
  console.log('compare ok');

  console.log('step: new project');
  // "Review an existing render" with a composition folder → opens Studio
  await page.goto(BASE + '/#/');
  await page.click('.card.new');
  await page.click('.modal .tab:has-text("Review an existing render")');
  await page.fill('.modal input[placeholder*="Product launch"]', 'E2E project');
  await page.fill('.modal input[placeholder*="/path/to"]', require('path').resolve(__dirname, '..', 'examples', 'launch'));
  await page.waitForSelector('.modal .hint:has-text("Composition found")');
  await page.click('.modal .actions button:has-text("Create")');
  await page.waitForSelector('.studio .tl .tclip', { timeout: 20000 });
  console.log('new project (review tab) → studio ok');

  // "Make a new video" → blank composition in Studio; timeline drag edits index.html
  await page.goto(BASE + '/#/'); await page.click('.card.new');
  await page.fill('.modal input[placeholder*="Product launch"]', 'E2E studio');
  await page.click('.modal .actions button:has-text("Create")');
  await page.waitForSelector('.studio .tl .tclip[data-id="title"]', { timeout: 20000 });
  const st = await (await fetch(BASE + '/api/state')).json(); const sp = st.projects.find((p) => p.name === 'E2E studio');
  const clip = await page.$('.tclip[data-id="title"]'); const cb = await clip.boundingBox();
  await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2); await page.mouse.down(); await page.mouse.move(cb.x + cb.width / 2 + 80, cb.y + cb.height / 2, { steps: 6 }); await page.mouse.up();
  await page.waitForTimeout(1500);
  const comp = await (await fetch(`${BASE}/api/projects/${sp.id}/composition`)).json();
  assert.ok(comp.clips.find((c) => c.id === 'title').start > 0.5, 'drag moved the clip start in index.html');
  await page.keyboard.press('Home'); await page.waitForTimeout(200); await page.keyboard.press('ArrowRight'); await page.waitForTimeout(400);
  assert.match(await page.textContent('.transport .time'), /0:00\.01/, 'frame step moved the stage time by one frame');
  // Pause with a press as long as a person's. The icon used to be redrawn on every frame, and the click was lost.
  const pb = await (await page.$('.transport .btn')).boundingBox(); const press = async () => { await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2); await page.mouse.down(); await page.waitForTimeout(150); await page.mouse.up(); };
  const clock = () => page.textContent('.transport .time');
  await press(); await page.waitForTimeout(700); const running = await clock(); await press(); await page.waitForTimeout(300);
  const stopped = await clock(); await page.waitForTimeout(500);
  assert.notEqual(running.split(' / ')[0], '0:00.01', 'the play button started the video'); assert.equal(await clock(), stopped, 'the pause button stopped it');
  console.log('studio ok');

  // The scissors: a sound on the timeline is cut in two where it is clicked; Delete removes the new piece; ⌘Z walks back.
  const kit = await (await fetch(`${BASE}/api/projects/${sp.id}/assets`)).json(); const fx = kit.sfx.find((x) => x.seconds >= 1) || kit.sfx[0];
  const added = await (await fetch(`${BASE}/api/projects/${sp.id}/clips`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ src: fx.rel, start: 1, duration: fx.seconds, track: 10 }) })).json();
  await page.click('.transport button:has-text("Reload")'); await page.waitForSelector(`.tclip[data-id="${added.id}"]`, { timeout: 20000 });
  const pieces = async () => (await (await fetch(`${BASE}/api/projects/${sp.id}/composition`)).json()).clips.filter((c) => c.tag === 'audio').map((c) => [c.id, c.start, c.duration, c.mediaStart]);
  await page.keyboard.press('b'); assert.ok(await page.$('.tl.cutting'), 'B turns the scissors on');
  const sb = await (await page.$(`.tclip[data-id="${added.id}"]`)).boundingBox();
  await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2); await page.waitForSelector('.tl .cutline:not(.hidden)', { timeout: 3000 });
  // What is under the pointer is told in the strip under the tracks; nothing is drawn over the clips themselves.
  assert.match(await page.textContent('.tl .tlinfo'), new RegExp(`^Cut #${added.id} at \\d+:\\d\\d\\.\\d\\d$`), 'the strip says where the scissors would cut');
  assert.equal(await page.$('.tl .tclip[title]'), null, 'no tooltip comes up over a clip'); assert.equal(await page.$('.tl .hint-tl'), null, 'no hint lies on the tracks');
  { const strip = await (await page.$('.tl .tlinfo')).boundingBox(); const area = await (await page.$('.tl .tlscroll')).boundingBox(); assert.ok(area.y + area.height <= strip.y + 0.5, 'the strip has its own room under the tracks'); }
  // The timeline shows the cut as soon as it is saved. It does not wait for the preview, which loads again later, by itself.
  let previewLoads = 0; const countLoad = (f) => { if (/project-files/.test(f.url())) previewLoads++; }; page.on('framenavigated', countLoad);
  await page.mouse.down(); await page.mouse.up();
  await page.waitForSelector(`.tclip.sel[data-id="${added.id}-2"]`, { timeout: 10000 });
  assert.equal(previewLoads, 0, 'the new piece is on the timeline before the preview has loaded again');
  { const inPreview = () => page.frames().find((f) => /project-files/.test(f.url()))?.evaluate((id) => !!document.getElementById(id), `${added.id}-2`).catch(() => false);
    for (let i = 0; i < 48 && !(await inPreview()); i++) await page.waitForTimeout(250);
    assert.ok(await inPreview(), 'the preview caught up with the cut by itself'); assert.equal(previewLoads, 1, 'with one reload'); }
  page.off('framenavigated', countLoad);
  let cut = await pieces(); assert.equal(cut.length, 2, 'the sound is two clips now');
  assert.ok(Math.abs(cut[0][1] + cut[0][2] - cut[1][1]) < 0.002 && Math.abs(cut[1][3] - cut[0][2]) < 0.002 && Math.abs(cut[0][2] + cut[1][2] - fx.seconds) < 0.002, `the second piece starts, in time and in the file, where the first ends: ${JSON.stringify(cut)}`);
  await page.keyboard.press('Escape'); assert.equal(await page.$('.tl.cutting'), null, 'Esc puts the scissors away');
  await page.keyboard.press('Delete'); await page.waitForFunction((id) => !document.querySelector(`.tclip[data-id="${id}-2"]`), added.id, { timeout: 10000 });
  assert.equal((await pieces()).length, 1, 'Delete removed the selected piece');
  assert.equal(await page.$('.ctx:not(.hidden)'), null, 'the chip in the chat box that named the removed piece is gone');
  await page.keyboard.press('Control+z'); await page.waitForSelector(`.tclip[data-id="${added.id}-2"]`, { timeout: 10000 }); assert.equal((await pieces()).length, 2, 'undo brought the piece back');
  await page.keyboard.press('Control+z'); await page.waitForFunction((id) => !document.querySelector(`.tclip[data-id="${id}-2"]`), added.id, { timeout: 10000 });
  cut = await pieces(); assert.ok(cut.length === 1 && Math.abs(cut[0][2] - fx.seconds) < 0.002, 'a second undo made it one clip again');
  console.log('scissors ok');
  // A gap: the empty space before a clip is selected with a click and closed with Delete; ⌘Z opens it again.
  const startOf = async () => (await (await fetch(`${BASE}/api/projects/${sp.id}/composition`)).json()).clips.find((c) => c.id === added.id).start;
  const gapBox = () => page.evaluate((id) => { const g = document.querySelector(`.tclip[data-id="${id}"]`).parentElement.querySelector('.tgap'); if (!g) return null; const r = g.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, added.id);
  assert.equal(await startOf(), 1); const gb = await gapBox(); assert.ok(gb, 'the row has a gap before the sound');
  await page.mouse.move(gb.x, gb.y); await page.mouse.down(); await page.waitForTimeout(120); await page.mouse.up();
  await page.waitForSelector('.tl .tgap.sel', { timeout: 3000 }); assert.equal(await page.$('.tl .tclip.sel'), null, 'a gap is selected, not a clip');
  assert.match(await page.textContent('.tl .tlinfo'), /^Gap 0:00\.00 – 0:01\.00 · 1\.00 s · Delete closes it$/, 'the strip says what is selected');
  await page.keyboard.press('Delete'); await page.waitForFunction((id) => document.querySelector(`.tclip[data-id="${id}"]`)?.dataset.start === '0', added.id, { timeout: 10000 });
  assert.equal(await startOf(), 0, 'the sound moved to where the gap began'); assert.equal(await gapBox(), null, 'the gap is gone'); assert.equal(await page.$('.tl .tgap.sel'), null);
  await page.keyboard.press('Control+z'); await page.waitForFunction((id) => document.querySelector(`.tclip[data-id="${id}"]`)?.dataset.start === '1', added.id, { timeout: 10000 }); assert.equal(await startOf(), 1, 'undo opened the gap again');
  console.log('gap ok');

  // Footage reaches the preview a part at a time: "the rest of the file" is answered with the next megabyte, and
  // the browser asks for more when it needs it. A render page is answered to the end of the file, as before.
  { const fs = require('fs'), path = require('path'); const { PART } = await import('../lib/send.mjs');
    fs.mkdirSync(path.join(sp.dir, 'assets'), { recursive: true }); fs.writeFileSync(path.join(sp.dir, 'assets', 'e2e-long.wav'), Buffer.alloc(3 * PART + 10, 1));
    const ask = async (range, referer) => { const r = await fetch(`${BASE}/project-files/${sp.id}/assets/e2e-long.wav`, { headers: { Range: range, ...(referer ? { Referer: referer } : {}) } }); return [r.status, r.headers.get('content-range'), (await r.arrayBuffer()).byteLength]; };
    const all = 3 * PART + 10; const page0 = `${BASE}/project-files/${sp.id}/index.html?runtime=1`;
    assert.deepEqual(await ask('bytes=0-', page0), [206, `bytes 0-${PART - 1}/${all}`, PART], 'the preview gets the first part');
    assert.deepEqual(await ask(`bytes=${PART}-`, page0), [206, `bytes ${PART}-${2 * PART - 1}/${all}`, PART], 'then the next');
    assert.deepEqual(await ask(`bytes=${3 * PART}-`), [206, `bytes ${3 * PART}-${all - 1}/${all}`, 10], 'and the end of the file');
    assert.deepEqual(await ask('bytes=100-355', page0), [206, `bytes 100-355/${all}`, 256], 'a request that says where it ends is answered in full');
    assert.deepEqual(await ask('bytes=0-', page0 + '&render=1'), [206, `bytes 0-${all - 1}/${all}`, all], 'a render page gets the whole file');
    assert.deepEqual(await ask('bytes=0-', `${BASE}/project-files/${sp.id}/index.html?render=1&runtime=1&alpha=1`), [206, `bytes 0-${all - 1}/${all}`, all], 'wherever render=1 stands in its address'); }
  // A file that several clips play, larger than a video reads at once: while the preview holds it, the browser's six
  // connections stay free, and an edit is on the timeline at once. (Each such file used to keep one connection for as
  // long as the preview was up; with six of them no request was answered any more, and an edit never showed.)
  if ((await (await fetch(BASE + '/api/capabilities')).json()).ffmpeg) {
    const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
    const fp = await (await fetch(BASE + '/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ create: true, name: 'E2E footage', width: 640, height: 360, fps: 30 }) })).json();
    fs.mkdirSync(path.join(fp.dir, 'assets'), { recursive: true });
    assert.equal(spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=40', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=40', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path.join(fp.dir, 'assets', 'long.mp4')]).status, 0, 'ffmpeg made the footage');
    for (const n of [2, 3]) fs.copyFileSync(path.join(fp.dir, 'assets', 'long.mp4'), path.join(fp.dir, 'assets', `long${n}.mp4`));
    const shots = Array.from({ length: 18 }, (_, i) => `  <video id="shot${i + 1}" class="clip" src="assets/long${i % 3 ? (i % 3) + 1 : ''}.mp4" data-start="${i * 2}" data-duration="2" data-media-start="${(i * 5) % 30}" data-track-index="1" muted playsinline></video>`).join('\n');
    fs.writeFileSync(path.join(fp.dir, 'index.html'), `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>E2E footage</title>\n<style>html,body{margin:0;background:#000}#stage{position:relative;width:640px;height:360px;overflow:hidden}.clip{position:absolute;inset:0;width:100%;height:100%}</style>\n</head><body>\n<div id="stage" data-composition-id="footage" data-duration="36" data-width="640" data-height="360" data-fps="30">\n${shots}\n  <audio id="music" class="clip" src="assets/long.mp4" data-start="1" data-duration="20" data-track-index="2"></audio>\n</div>\n</body></html>\n`);
    await page.goto(`${BASE}/#/studio/${fp.id}`); await page.waitForSelector('.tclip[data-id="music"]', { timeout: 20000 });
    // Asked from the app's page: the page of a composition runs on the composition's clock, where timers stand still.
    const previewUp = () => page.waitForFunction(() => { const f = document.querySelector('iframe.stage-frame'); try { const d = f.contentDocument; return d.readyState === 'complete' && !!f.contentWindow.__videditor && d.querySelectorAll('video').length === 18 && [...d.querySelectorAll('video')].every((v) => v.readyState >= 2 && !v.seeking); } catch { return false; } }, null, { timeout: 30000 });
    const loads = () => page.evaluate(() => window.__e2eReady || 0); await page.evaluate(() => { window.__e2eReady = 0; window.addEventListener('message', (e) => { if (e.data && e.data.__videditor && e.data.type === 'ready') window.__e2eReady++; }); });
    await previewUp(); await page.waitForTimeout(900);
    // Six requests that take a second each on the server: back together when each has a connection of its own.
    const side = await page.evaluate(async (id) => { const t0 = performance.now(); return Promise.all([1, 2, 3, 4, 5, 6].map(async (i) => { await (await fetch(`/api/feedback/wait?projectId=${id}&timeout=1000&since=2999-01-01&i=${i}`, { cache: 'no-store' })).text(); return Math.round(performance.now() - t0); })); }, fp.id);
    assert.ok(Math.max(...side) < 1900, `six requests are answered side by side while the preview holds its footage (back after ${side.join(', ')} ms)`);
    // The same by hand: move the music a frame, let the preview load again, move it back.
    const startOf = () => page.$eval('.tclip[data-id="music"]', (el) => Number(el.dataset.start));
    await page.click('.tclip[data-id="music"]'); await page.waitForTimeout(200);
    let n = await loads(); await page.keyboard.press('.');
    await page.waitForFunction(() => Math.abs(Number(document.querySelector('.tclip[data-id="music"]').dataset.start) - 1.033) < 1e-6, null, { timeout: 3000 });
    await page.waitForFunction((was) => window.__e2eReady > was, n, { timeout: 30000 }); await previewUp(); await page.waitForTimeout(900);
    const t0 = Date.now(); await page.keyboard.press(',');
    await page.waitForFunction(() => Math.abs(Number(document.querySelector('.tclip[data-id="music"]').dataset.start) - 1) < 1e-6, null, { timeout: 3000 });
    assert.equal(await startOf(), 1, 'the second edit is on the timeline'); console.log(`footage ok: the edit made while the preview held its footage showed after ${Date.now() - t0} ms`);
  } else console.log('footage in the preview skipped (no ffmpeg)');

  // Studio chat: send a message through the real UI and expect the agent's reply (needs Claude Code on PATH).
  const caps = await (await fetch(BASE + '/api/capabilities')).json();
  if (caps.claude) {
    await page.fill('.chat .compose textarea', 'Reply with exactly: e2e ok. Do not edit files.');
    await page.click('.chat .compose .roundbtn.btn.primary');
    await page.waitForSelector('.chat .msg.user', { timeout: 5000 });
    await page.waitForFunction(() => [...document.querySelectorAll('.chat .msg.agent .body')].some((b) => /e2e ok/i.test(b.textContent)), null, { timeout: 180000 });
    assert.ok(!(await page.$$eval('.chat .msg.agent', (els) => els.slice(-1)[0]?.querySelector('.errcard'))), 'no error on the agent reply');
    console.log('studio chat ok');
  } else console.log('studio chat skipped (no claude on PATH)');

  // Leave the Studio, and delete what this run made in it. The Studio used to go on asking the server about its
  // project after it was left (the agent's run was still being followed, and so was whatever else was under way),
  // which a deleted project answers with "not found". From here on this page must not name those projects again:
  // looked at when everything below is done, 10 seconds from now at the earliest.
  const made = (await (await fetch(BASE + '/api/state')).json()).projects.filter((p) => /^E2E /.test(p.name)).map((p) => p.id);
  await page.goto(BASE + '/#/'); await page.waitForSelector('.card.new');
  const stray = []; page.on('request', (r) => { if (made.some((id) => r.url().includes(id))) stray.push(`${r.method()} ${r.url().slice(BASE.length)}`); });
  await cleanup(); const cleanedAt = Date.now();

  // ChatGPT: the Studio chat through OpenAI's Codex program, on a computer that has no Claude Code. This part starts
  // its own server (own folder, own port) with tests/fake-codex.mjs in Codex's place: no install and no account needed.
  { const fs = require('fs'), os = require('os'), path = require('path'); const { spawn } = require('child_process');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-e2e-chatgpt-')); const port = 18900 + Math.floor(Math.random() * 900); const G = `http://localhost:${port}`;
    const server = spawn(process.execPath, [path.resolve(__dirname, '..', 'server.mjs')], { env: { ...process.env, VIDEDITOR_HOME: home, VIDEDITOR_PORT: String(port), VIDEDITOR_NO_DEMO: '1', VIDEDITOR_AGENT: '', VIDEDITOR_CODEX_BIN: path.resolve(__dirname, 'fake-codex.mjs'), VIDEDITOR_CLAUDE_BIN: path.join(home, 'no-claude'), FAKE_CODEX_DIR: path.join(home, 'codex'), FAKE_CODEX_LIMIT_SHOT: '2', FAKE_CODEX_SHOT_MS: '900' /* the remake below: the usage limit, once, at its second shot; a shot takes a moment, so that the shots are seen being built side by side */ }, stdio: 'ignore' });
    try {
      for (let i = 0; i < 100; i++) { try { await fetch(G + '/api/build'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
      const gp = await (await fetch(G + '/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ create: true, name: 'E2E ChatGPT', width: 640, height: 360, fps: 30 }) })).json();
      fs.writeFileSync(path.join(gp.dir, 'index.html'), '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>E2E ChatGPT</title>\n<style>html,body{margin:0;background:#101418;color:#fff;font-family:sans-serif}#stage{position:relative;width:640px;height:360px;overflow:hidden}.clip{position:absolute;inset:0;margin:0;display:grid;place-items:center}</style>\n</head><body>\n<div id="stage" data-composition-id="chatgpt" data-duration="5" data-width="640" data-height="360" data-fps="30">\n  <h1 id="title" class="clip" data-start="0" data-duration="5" data-track-index="1">Hello</h1>\n</div>\n</body></html>\n');
      await fetch(`${G}/api/projects/${gp.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ autoRender: false }) });
      const gpage = await ctx.newPage(); const gerrors = []; gpage.on('pageerror', (e) => gerrors.push(e.message));
      await gpage.addInitScript(() => localStorage.setItem('videditor.author', 'E2E Bot')); // another address: its own storage
      await gpage.goto(`${G}/#/studio/${gp.id}`);
      const title = () => gpage.evaluate(() => { try { return document.querySelector('iframe.stage-frame').contentDocument.querySelector('#title').textContent; } catch { return null; } });
      await gpage.waitForFunction(() => { try { return !!document.querySelector('iframe.stage-frame').contentWindow.__videditor; } catch { return false; } }, null, { timeout: 30000 });
      assert.equal(await title(), 'Hello');
      // The picker under the message box: ChatGPT is picked already, because it is the agent this computer has.
      assert.deepEqual(await gpage.$$eval('.chat select.pick option', (os) => os.map((o) => [o.textContent, o.selected])), [['Claude Code (not installed)', false], ['ChatGPT (Codex)', true]]);
      const send = async (text) => { await gpage.fill('.chat .compose textarea', text); await gpage.click('.chat .compose .roundbtn.btn.primary'); };
      const reply = (re) => gpage.waitForFunction((src) => { const last = [...document.querySelectorAll('.chat .msg.agent')].pop(); return !!last && !last.querySelector('.gen') && new RegExp(src).test(last.textContent); }, re.source, { timeout: 30000 });
      await send('[edit] make the title say "Hello ChatGPT"');
      await reply(/title text → Hello ChatGPT/);
      const steps = await gpage.$$eval('.chat .msg.agent', (els) => [...els.pop().querySelectorAll('.step:not(.note)')].map((el) => [el.querySelector('.verb')?.textContent, el.querySelector('.what')?.textContent]));
      assert.deepEqual(steps, [['Ran', 'cat index.html'], ['Edited', 'index.html']], 'what Codex did shows as steps, each once');
      await gpage.waitForFunction(() => { try { return document.querySelector('iframe.stage-frame').contentDocument.querySelector('#title').textContent === 'Hello ChatGPT'; } catch { return false; } }, null, { timeout: 15000 });
      assert.equal(await gpage.$$eval('.chat .msg.agent', (els) => !!els.pop().querySelector('.errcard')), false);
      await send('what did I ask before?');
      await reply(/ok \(1 earlier message in this conversation\)/); // the same conversation: Codex has the first message
      await send('[signin] hello');
      await gpage.waitForFunction(() => /ChatGPT is not signed in on this computer[\s\S]*codex login/.test([...document.querySelectorAll('.chat .msg.agent .errcard')].pop()?.textContent || ''), null, { timeout: 30000 });
      assert.doesNotMatch(await gpage.$$eval('.chat .msg.agent .errcard', (els) => els.pop().textContent), /Claude/, 'the error is about ChatGPT, not about the other agent');
      await gpage.click('.chat .msg.agent .errcard button:has-text("Run diagnostics")');
      await gpage.waitForFunction(() => /"agent": "ChatGPT \(Codex\)"/.test(document.querySelector('.modal pre')?.textContent || ''), null, { timeout: 30000 });
      assert.match(await gpage.textContent('.modal'), /ChatGPT \(Codex\) diagnostics/);
      assert.deepEqual(gerrors, [], 'no page errors');
      console.log('chatgpt ok: picked without a setting, edited the composition, kept the conversation, and said how to sign in');

      // Remake a video: New video → Remake a video. The agent (the stand-in) sets the look, then the shots are built
      // side by side, each in a file of its own. The usage limit is reached at the second shot: the others are left
      // to end, Continue builds what is missing, and the reference is in Review next to v1.
      if ((await (await fetch(G + '/api/capabilities')).json()).ffmpeg) {
        const { spawnSync } = require('child_process'); const ref = path.join(home, 'E2E film.mp4');
        const cards = ['0x101020', '0xffd400', '0x2060ff'];
        assert.equal(spawnSync('ffmpeg', ['-y', '-v', 'error', ...cards.flatMap((c) => ['-f', 'lavfi', '-i', `color=c=${c}:s=320x180:r=30:d=1.5`]), '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4.5', '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]', '-map', '[v]', '-map', '3:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', ref]).status, 0);
        const rpage = await ctx.newPage(); const rerrors = []; rpage.on('pageerror', (e) => rerrors.push(e.message)); // a page of its own: the next step goes on in the one above
        await rpage.goto(`${G}/#/`);
        await rpage.click('button:has-text("New video") >> nth=0');
        await rpage.click('.modal .tab:has-text("Remake a video")');
        const hint = () => rpage.textContent('.modal .hint >> nth=-1');
        await rpage.click('.modal .actions .btn.primary'); assert.equal(await hint(), 'Choose the video first.');
        await rpage.setInputFiles('.modal input[type=file] >> nth=0', ref);
        await rpage.click('.modal .actions .btn.primary'); assert.equal(await hint(), 'Tick the box to say the video is yours to remake.', 'nothing is sent before the person says the video is theirs');
        assert.equal((await (await fetch(G + '/api/state')).json()).projects.length, 1, 'no project yet');
        await rpage.check('.modal input[type=checkbox]');
        await rpage.click('.modal .actions .btn.primary');
        await rpage.waitForURL(/#\/studio\//, { timeout: 60000 });
        const bar = (re) => rpage.waitForFunction((src) => new RegExp(src).test(document.querySelector('.remakebar:not(.hidden)')?.innerText || ''), re.source, { timeout: 30000 });
        await bar(/Remake: building shots 1 and 3 · 0 of 3 built[\s\S]*Stop/); // shot 2 has run into the limit; the two others go on
        await bar(/Remake paused: 2 of 3 shots built[\s\S]*Continue[\s\S]*usage limit/);
        const steps = () => rpage.$$eval('.chat .msg.user .card', (els) => els.map((e) => [e.textContent, e.querySelectorAll('.pics img').length]));
        assert.deepEqual((await steps())[0], ['🎬 Remake: the look of the film', 1], 'first the look, from one frame of each shot');
        assert.deepEqual((await steps()).slice(1).sort(), [['🎬 Remake: shot 1 of 3 (0:00.00 to 0:01.50)', 3], ['🎬 Remake: shot 2 of 3 (0:01.50 to 0:03.00)', 3], ['🎬 Remake: shot 3 of 3 (0:03.00 to 0:04.50)', 3]], 'each shot shows its frames, in the order they ended');
        // What is built is on the stage already: the shots play inside the film, each from its own file.
        const inShots = () => rpage.evaluate(() => [...document.querySelector('iframe.stage-frame').contentDocument.querySelectorAll('#stage > .shot iframe')].map((f) => f.contentDocument?.querySelector('#stage > [data-start]')?.textContent || ''));
        const shown = async (want) => { await rpage.waitForFunction((w) => [...(document.querySelector('iframe.stage-frame')?.contentDocument?.querySelectorAll('#stage > .shot iframe') || [])].map((f) => f.contentDocument?.querySelector('#stage > [data-start]')?.textContent || '').join('|') === w, want.join('|'), { timeout: 15000 }).catch(() => {}); assert.deepEqual(await inShots(), want); };
        await shown(['Shot 1', '', 'Shot 3']); // both, though they ended in the same moment
        await rpage.click('.remakebar .btn:has-text("Continue")');
        await bar(/Remake: building shot 2 · 2 of 3 built/);
        await bar(/Remake built[\s\S]*Compare with the reference/); // built, checked, and v1 is rendered
        assert.equal((await steps()).at(-1)[0], '🎬 Remake: all 3 shots are built. Checking the whole film');
        const rp = (await (await fetch(G + '/api/state')).json()).projects.find((p) => p.name === 'E2E film');
        assert.deepEqual(rp.versions.map((v) => v.label), ['Reference', 'v1']); assert.equal(rp.remake.state, 'done');
        assert.deepEqual(await rpage.evaluate(() => { const d = document.querySelector('iframe.stage-frame').contentDocument; return [...d.querySelectorAll('#stage > [data-start]')].map((e) => e.id); }), ['ref-sound', 's01', 's02', 's03']);
        await shown(['Shot 1', 'Shot 2', 'Shot 3']);
        assert.deepEqual(await rpage.$$eval('.studio .tl .tclip', (els) => els.map((e) => e.dataset.id).sort()), ['ref-sound', 's01', 's02', 's03'], 'on the timeline a shot is one clip');
        await rpage.click('.remakebar a.btn');
        await rpage.waitForFunction(() => /compare\?a=/.test(location.hash) && document.querySelectorAll('video').length === 2, null, { timeout: 15000 });
        assert.deepEqual(await rpage.$$eval('select.text', (els) => els.map((e) => e.selectedOptions[0]?.textContent)), ['Reference', 'v1']);
        assert.deepEqual(rerrors, [], 'no page errors'); await rpage.close();
        console.log('remake ok: asked whose video it is, set the look, built the shots side by side, went on after the usage limit, and put the reference next to v1');
      } else console.log('remake skipped (no ffmpeg)');

      // What a Studio asks the server by itself ends when the view is left, and when its project is no longer there.
      // Two Studios with all of it under way: the timeline pictures, the Assets list and the Transcript are waiting for
      // work that is not finished (those three answers are made up here, so no footage is needed), and in the first
      // one the agent is at work. The first is left while each of the three is on its way, and its project is deleted:
      // nothing names the project after that. The second stays open while its project is deleted: each of its three
      // hears "not found" once at most. Both are watched for the same 10 seconds.
      const notYet = { visuals: { files: { 'assets/e2e.mp4': { kind: 'video', duration: 10, strip: null, wave: null, pending: true } } }, assets: { assetsDir: null, items: [], sfx: [], analyzing: true }, transcript: { engine: { kind: 'whisper', ready: true }, files: [{ name: 'e2e.mp4', rel: 'assets/e2e.mp4', state: 'running', progress: 0.3, duration: 90 }], lines: [] } };
      const polled = (id) => new RegExp(`/api/projects/${id}/(visuals|assets|transcript)(?:\\?|$)`); const deleted = new Set();
      const hold = (pg, id, ms) => pg.route(polled(id), async (route) => { if (deleted.has(id) || route.request().method() !== 'GET') return route.continue(); await new Promise((r) => setTimeout(r, ms)); await route.fulfill({ json: notYet[polled(id).exec(route.request().url())[1]] }).catch(() => {}); });
      const asks = (pg, id, what, act) => Promise.all([pg.waitForRequest((r) => polled(id).exec(r.url())?.[1] === what, { timeout: 15000 }), act()]);
      const tab = (pg, name) => () => pg.click(`.studio .side .tab[data-tab="${name}"]`);
      // The one that stays open: its three ask again and again, and are told "not yet" at once.
      const gp2 = await (await fetch(G + '/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ create: true, name: 'E2E ChatGPT open', width: 640, height: 360, fps: 30 }) })).json();
      const opage = await ctx.newPage(); opage.on('pageerror', (e) => gerrors.push(e.message));
      await hold(opage, gp2.id, 50);
      await asks(opage, gp2.id, 'visuals', () => opage.goto(`${G}/#/studio/${gp2.id}`));
      await asks(opage, gp2.id, 'assets', tab(opage, 'assets')); await opage.waitForSelector('.studio .side :text("Analyzing media")');
      await asks(opage, gp2.id, 'transcript', tab(opage, 'transcript')); await opage.waitForSelector('.studio .side .tx-file');
      // The one that is left: the agent hangs in a command, and each of the three is still waiting for its answer (3 s).
      await gpage.keyboard.press('Escape'); await gpage.waitForSelector('.modal', { state: 'detached' });
      await hold(gpage, gp.id, 3000);
      await send('[slow] take your time'); await gpage.waitForFunction(() => /sleep 60/.test([...document.querySelectorAll('.chat .msg.agent')].pop()?.textContent || ''), null, { timeout: 30000 });
      await asks(gpage, gp.id, 'visuals', () => gpage.click('.transport button:has-text("Reload")')); await asks(gpage, gp.id, 'assets', tab(gpage, 'assets')); await asks(gpage, gp.id, 'transcript', tab(gpage, 'transcript'));
      await gpage.goto(G + '/#/'); await gpage.waitForSelector('.card.new');
      const late = [], heard = []; deleted.add(gp.id); deleted.add(gp2.id);
      gpage.on('request', (r) => { if (r.url().includes(gp.id)) late.push(`${r.method()} ${r.url().slice(G.length)}`); });
      opage.on('request', (r) => { const m = polled(gp2.id).exec(r.url()); if (m) heard.push(m[1]); });
      for (const p of [gp, gp2]) assert.equal((await fetch(`${G}/api/projects/${p.id}`, { method: 'DELETE' })).status, 200, 'deleted through the API');
      await gpage.waitForTimeout(10000);
      assert.deepEqual(late, [], 'a Studio that was left asks nothing more about its project');
      assert.ok(heard.length >= 1 && heard.length === new Set(heard).size, `an open Studio whose project is gone stops asking: each of its three heard so once at most (asked: ${heard.join(', ') || 'none'})`);
      assert.deepEqual(gerrors, [], 'no page errors after a project is deleted');
      await opage.close(); await gpage.close();
      console.log(`leaving ok: a Studio that was left asked nothing in 10 s; an open one stopped at "not found" (${heard.join(', ')})`);
    } finally { server.kill('SIGKILL'); await new Promise((r) => server.on('close', r)); fs.rmSync(home, { recursive: true, force: true }); }
  }

  await page.waitForTimeout(Math.max(0, 10000 - (Date.now() - cleanedAt)));
  assert.deepEqual(stray, [], 'the Studio that was left asks nothing more about its project, which is deleted');
  assert.deepEqual(errors.filter((e) => !/favicon|ERR_|net::/.test(e)), [], 'no page errors');
  await browser.close();
  console.log('E2E PASSED');
})().catch((e) => { console.error('E2E FAILED:', e); process.exit(1); });
