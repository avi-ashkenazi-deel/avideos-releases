// Frame-exact renderer: Chrome steps through the composition one frame at a
// time (via the runtime's deterministic seek), each frame is screenshotted
// and piped into ffmpeg, and the composition's audio clips are mixed in.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { parseProject, resolveSrc } from './composition.mjs';
import { encoderArgs, availableFormats, DEFAULT_FORMAT } from './formats.mjs';
import { listEncoders } from './media.mjs';
import { duckPlan, duckExpr, soundLength } from './duck.mjs';

const require = createRequire(import.meta.url);

export function loadPlaywright() {
  for (const m of ['playwright-core', 'playwright']) { try { return require(m); } catch {} }
  return null;
}

export async function launchBrowser(pw) {
  // The Mac app ships its own headless Chrome (VIDEDITOR_CHROME); a developer checkout uses installed Chrome/Edge.
  const as = (kind) => (b) => { b.vdKind = kind; return b; }; // which browser it is, for the render log
  if (process.env.VIDEDITOR_CHROME) return pw.chromium.launch({ executablePath: process.env.VIDEDITOR_CHROME }).then(as('ChopChop\'s own Chrome'));
  try { return await pw.chromium.launch({ channel: 'chrome' }).then(as('Google Chrome')); } catch {}
  try { return await pw.chromium.launch({ channel: 'msedge' }).then(as('Microsoft Edge')); } catch {}
  return pw.chromium.launch().then(as('Playwright\'s Chromium (Google Chrome was not found)'));
}

// A frame is a screenshot of the page, and Chrome draws the page into a real (hidden) window. A window cannot be
// taller than the screen it is on, and Chrome's own toolbar takes part of it: on a MacBook a 1080-high composition
// does not fit, and the rows that do not fit come back black (a black band along the bottom of the whole video).
// fitCapture checks, on this machine, that a capture holds the whole composition. If it does not, it switches to a
// way that does and checks again: first pin the page size so it no longer follows the window, then also ask Chrome
// to capture beyond the window. Nothing changes on machines where frames are already whole.
// Returns how to capture: { clipScale, pinned, beyond, cut }. Pass the previous result to re-check cheaply.
// If the check itself fails, capturing carries on as before.
export const fitCapture = (page, cdp, size, prev = null) => checkFit(page, cdp, size, prev).catch(() => prev || { clipScale: size.scale || 1, pinned: false, beyond: false, cut: false });
async function checkFit(page, cdp, { width, height, scale = 1 }, prev) {
  const fit = prev ? { ...prev } : { clipScale: scale, pinned: false, beyond: false, cut: false };
  const shot = (clip) => cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: fit.clipScale }, ...(fit.beyond ? { captureBeyondViewport: true } : {}) }).then((r) => Buffer.from(r.data, 'base64'));
  const cover = (color) => page.evaluate(([c, w, h]) => {
    let el = document.getElementById('__vd_fit');
    if (!c) return void el?.remove();
    if (!el) { el = document.createElement('div'); el.id = '__vd_fit'; el.style.cssText = `position:absolute;left:0;top:0;width:${w}px;height:${h}px;z-index:2147483647;pointer-events:none`; document.documentElement.append(el); }
    el.style.background = c;
  }, [color, width, height]);
  // Is the bottom-right corner of the frame really drawn? Cover the frame white, then black: a corner Chrome did not draw looks the same both times.
  const corner = { x: width - 4, y: height - 4, width: 4, height: 4 };
  const whole = async () => { try { await cover('#fff'); const a = await shot(corner); await cover('#000'); const b = await shot(corner); return !a.equals(b); } finally { await cover(null).catch(() => {}); } };
  // The image must come out width × scale wide. Depending on how the page size was set, Chrome applies the device scale itself or leaves it to the clip.
  const calibrate = async () => {
    for (let i = 0; i < 2; i++) {
      const got = (await shot({ x: 0, y: 0, width, height: 2 })).readUInt32BE(16), want = Math.round(width * scale);
      if (!got || Math.abs(got - want) <= 1) return;
      fit.clipScale = Math.abs(got / want - scale) < 0.01 ? fit.clipScale / scale : fit.clipScale * want / got;
    }
  };
  if (await whole()) return { ...fit, cut: false };
  if (!fit.pinned) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { mobile: false, width, height, screenWidth: width, screenHeight: height, deviceScaleFactor: scale, screenOrientation: { angle: 0, type: 'landscapePrimary' }, dontSetVisibleSize: true });
    fit.pinned = true; await calibrate();
    if (await whole()) return { ...fit, cut: false };
  }
  if (!fit.beyond) {
    fit.beyond = true; await calibrate();
    if (await whole()) return { ...fit, cut: false };
    fit.beyond = false; await calibrate(); // it did not help: do not keep resizing the page for every frame
  }
  return { ...fit, cut: true };
}
const fitNote = (fit, w, h) => (fit.cut
  ? `⚠ Chrome could not draw the whole ${w}×${h} frame on this screen: the bottom or right edge of the video will be black. A larger display avoids it.`
  : fit.pinned ? `this screen is too small for Chrome to show a ${w}×${h} page, so frames are captured ${fit.beyond ? 'beyond the window' : 'at a fixed page size'} (they are complete)` : null);
// Test hook: VD_MAX_WINDOW_H=700 makes the browser's real window that short, the way a laptop screen does on a Mac.
async function squeezeWindow(page, cdp) {
  const max = Number(process.env.VD_MAX_WINDOW_H); if (!max) return;
  const { windowId, bounds } = await cdp.send('Browser.getWindowForTarget');
  if (bounds.height > max) { await cdp.send('Browser.setWindowBounds', { windowId, bounds: { width: bounds.width, height: max } }); await page.waitForTimeout(400); }
}

// true / false, or a sentence when the file could not be checked (so "could not look" never reads as "no sound").
// What ffprobe said about a file, kept until the file changes: the preview asks about every sound clip on each reload.
const probes = new Map();
const probed = (kind, file, look) => { let st; try { st = fs.statSync(file); } catch { return look(); } const key = `${kind}|${file}|${st.size}|${Math.round(st.mtimeMs)}`; if (probes.has(key)) return probes.get(key); const v = look(); if (v !== null && typeof v !== 'string') { probes.set(key, v); if (probes.size > 2000) probes.delete(probes.keys().next().value); } return v; };
function hasAudioStream(file) { return probed('sound', file, () => readAudioStream(file)); }
function readAudioStream(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  if (r.error) return r.error.code === 'ENOENT' ? 'ffprobe is not installed' : `ffprobe did not start: ${r.error.message}`;
  if (r.status !== 0) return `ffprobe could not read it: ${(r.stderr || '').trim().split('\n').pop() || `exit ${r.status}`}`;
  return /audio/.test(r.stdout);
}

/**
 * Which clips put sound into the render, and why the others do not, so a silent render explains itself.
 * use: clips to mix (with .file). lost: sound that should be heard but cannot be mixed, as readable reasons.
 * muted: videos that have sound but carry the muted attribute (silent on purpose, in the preview too).
 * quiet: how many footage clips have no sound in their file (normal for screen recordings).
 * loose: <audio> elements without data-start (comp.loose): they are not on the timeline.
 */
export function soundPlan(clips, resolve, { exists = fs.existsSync, hasSound = hasAudioStream, loose = [] } = {}) {
  const use = [], lost = [], muted = []; const probed = new Map(); let quiet = 0;
  const sounds = (f) => { if (!probed.has(f)) probed.set(f, hasSound(f)); return probed.get(f); };
  for (const c of clips || []) {
    if (!c.src || (c.tag !== 'audio' && c.tag !== 'video')) continue;
    const name = `${c.id ? '#' + c.id + ' ' : ''}(${c.src})`; const isAudio = c.tag === 'audio';
    const file = resolve(c);
    if (!file) { if (isAudio) lost.push(`${name}: it is not a file in the project folder, and only those can be mixed in`); continue; }
    if (!exists(file)) { if (isAudio) lost.push(`${name}: the file was not found`); continue; } // a missing video is reported as black footage
    const has = sounds(file);
    if (typeof has === 'string') { if (isAudio || c.hasAudio) lost.push(`${name}: could not check the file for sound (${has})`); continue; }
    if (!has) { if (isAudio) lost.push(`${name}: the file has no sound in it`); else quiet++; continue; } // footage without sound is normal
    if (!c.hasAudio) { muted.push(name); continue; }
    if (c.start === null || c.start === undefined) { lost.push(`${name}: its start is not a plain number of seconds`); continue; }
    use.push({ ...c, file });
  }
  for (const l of loose || []) lost.push(`${l.id ? '#' + l.id + ' ' : ''}(${l.src}): this <audio> has no data-start, so it is not on the timeline (add data-start="0")`);
  return { use, lost, muted, quiet };
}

/**
 * The ffmpeg filter that makes frames fit a pixel format, or null when any size will do. pix: the encoder's pixel
 * format (yuv420p, yuv422p10le, yuva444p10le, …). GIF and PNG frames keep every pixel.
 */
export function evenCrop(pix, format) {
  if (format === 'gif' || !pix) return null;
  return /4[12]0p/.test(pix) ? 'crop=trunc(iw/2)*2:trunc(ih/2)*2:0:0' : /422p/.test(pix) ? 'crop=trunc(iw/2)*2:ih:0:0' : null;
}
/** [width, height] of a video file, or null. */
function videoSize(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  const m = /^(\d+),(\d+)/.exec(r.stdout || ''); return m ? [Number(m[1]), Number(m[2])] : null;
}

/** What ffmpeg needs to know about a sound file to mix it right: { channels, seconds }, or null when it cannot be read. */
export function soundShape(file) { return probed('shape', file, () => readSoundShape(file)); }
function readSoundShape(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=channels:format=duration', '-of', 'json', file], { encoding: 'utf8' });
  try { const j = JSON.parse(r.stdout); const channels = Number(j.streams?.[0]?.channels) || null; const seconds = Number(j.format?.duration) || null; return channels || seconds ? { channels, seconds } : null; } catch { return null; }
}

/**
 * The ffmpeg filter graph that mixes the sound clips of a composition into [aout].
 * Each clip: its part of the file, made stereo, its volume, its fades (data-fade-in / data-fade-out, straight
 * lines like the preview), then moved to its place on the timeline. duration is the composition's; start/end cut
 * a range out. A clip may carry what soundShape() found (channels, seconds):
 * - one channel is copied to both sides at full level, as a browser plays it. Without this the mix takes the
 *   layout of its first clip, so one mono sound effect ahead of the music made the whole video mono.
 * - a clip without data-duration lasts to the end of its file, so that is where its fade-out ends.
 * - duckPoints ([[time on the timeline, gain], …] from duckPlan) lowers the clip under the others.
 */
export function mixFilters(clips, { duration, start = 0, end = duration } = {}) {
  const n = (v) => String(Math.round(v * 1000) / 1000);
  const one = clips.map((a, i) => {
    const d = soundLength(a, duration); const ms = Math.round(a.start * 1000);
    const fi = Math.min(Math.max(0, a.fadeIn || 0), d); const fo = Math.min(Math.max(0, a.fadeOut || 0), d);
    const fades = `${fi > 0 ? `,afade=t=in:st=0:d=${n(fi)}` : ''}${fo > 0 ? `,afade=t=out:st=${n(d - fo)}:d=${n(fo)}` : ''}`;
    const stereo = a.channels === 1 ? 'pan=stereo|c0=c0|c1=c0' : 'aformat=channel_layouts=stereo';
    // Ducking: the clip's volume curve, in steps of 256 samples (5 ms) so that a ramp is smooth, not a staircase.
    const duck = a.duckPoints?.length ? `,asetnsamples=n=256:p=0,volume=eval=frame:volume='${duckExpr(a.duckPoints, a.start)}'` : '';
    return `[${i + 1}:a]atrim=start=${a.mediaStart || 0}:duration=${n(d)},asetpts=PTS-STARTPTS,${stereo},volume=${a.volume ?? 1}${duck}${fades},adelay=${ms}|${ms}[a${i}]`;
  });
  const cut = start || end !== duration ? `,atrim=start=${start}:end=${end},asetpts=PTS-STARTPTS` : '';
  return [...one, `${clips.map((_, i) => `[a${i}]`).join('')}amix=inputs=${clips.length}:normalize=0:duration=longest,apad=whole_dur=${duration}${cut}[aout]`].join(';');
}

/** One line for the render log about a ducked clip: how far it goes down, under what, how often. */
export function duckLine(c) {
  const who = c.clip.id ? `#${c.clip.id}` : path.basename(c.clip.file || c.clip.src || 'a clip'); const pct = `${Math.round(c.level * 100)}%`;
  if (!c.under.length) return `ducking: ${who} has data-duck, but there is no other sound for it to go under`;
  const names = c.under.map((u) => (u.id ? `#${u.id}` : path.basename(u.file || u.src || ''))); const under = `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;
  return c.spans.length ? `ducking: ${who} goes down to ${pct} under ${under}, ${c.spans.length === 1 ? 'once' : `${c.spans.length} times`}` : `ducking: ${who} stays up: ${under} ${names.length === 1 ? 'is' : 'are'} never loud enough while it plays`;
}

/**
 * Why a render has no sound at all, as a short phrase that completes "no sound: …"; null when it has sound
 * or the format never has any (GIF, PNG frames). offWhy: who turned the sound off, when someone did.
 */
export function silentReason(sound, { audio = true, acodec = true, offWhy = null } = {}) {
  if (!acodec) return null;
  if (!audio) return offWhy || 'sound was turned off for this render';
  if (sound.use.length) return sound.use.every((c) => (c.volume ?? 1) <= 0) ? 'every sound clip has data-volume="0"' : null;
  if (sound.lost.length) return `${sound.lost[0]}${sound.lost.length > 1 ? ` (and ${sound.lost.length - 1} more)` : ''}`; // the same words as its ⚠ line
  if (sound.muted.length) return `the footage has sound, but it is muted in the composition: ${sound.muted.slice(0, 3).join(', ')}${sound.muted.length > 3 ? ` and ${sound.muted.length - 3} more` : ''}. Remove the muted attribute from the <video> to hear it`;
  return sound.quiet ? 'the footage has no sound in its files, and the composition has no <audio> clip' : 'the composition has no sound clip (no <audio>, and no footage with sound)';
}

/**
 * Every <video> clip must load in the render browser, or it renders as black frames. checkFootage waits for each
 * one, and for a clip that failed it finds out why (what the server answered, what the browser said), loads it
 * again, and if its render copy still does not load, falls back to the file the preview plays.
 * Returns { total, bad: [{ id, src, name, why, blank }], plain: [{ name, why }], h264 }. bad is what is still black
 * after all that; blank marks a file that loads but has no picture (sound only), which is not a failed load.
 */
export async function checkFootage(page, { wait = 60000, retryWait = 20000 } = {}) {
  const r = await page.evaluate(async ([wait, retryWait]) => {
    const T = window.__vdClock?.native.setTimeout || setTimeout;
    const vids = [...document.querySelectorAll('video')];
    const settle = (v, ms) => (v.readyState >= 1 || v.error ? null : new Promise((res) => { v.addEventListener('loadedmetadata', res, { once: true }); v.addEventListener('error', res, { once: true }); T(res, ms); }));
    const isBad = (v) => !!v.error || !v.videoWidth;
    const name = (v) => `${v.id ? '#' + v.id + ' ' : ''}(${String(v.getAttribute('src') || v.currentSrc || '').replace(/[?&]vdrender=1.*$/, '')})`;
    // What the server answers for this clip, asked the way the <video> asks.
    const ask = async (v) => {
      const url = v.currentSrc || v.src; if (!url) return { none: true };
      const ac = new AbortController(); T(() => ac.abort(), 15000);
      try {
        const res = await fetch(url, { headers: { Range: 'bytes=0-255' }, cache: 'no-store', signal: ac.signal });
        const out = { status: res.status, type: (res.headers.get('content-type') || '').split(';')[0] };
        if (res.status >= 400) { const t = (await res.text()).slice(0, 300); try { out.said = JSON.parse(t).error || t; } catch { out.said = t.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160); } } else { await res.arrayBuffer(); }
        return out;
      } catch (e) { return { net: ac.signal.aborted ? 'no answer in 15 seconds' : String(e?.message || e) }; }
    };
    const state = async (v) => ({ code: v.error?.code || null, said: v.error?.message || '', ready: v.readyState, ...(await ask(v)) });
    await Promise.all(vids.map((v) => settle(v, wait)));
    let bad = vids.filter(isBad); const plain = [];
    const first = new Map(await Promise.all(bad.map(async (v) => [v, await state(v)])));
    if (bad.length) { // once more, in case it was a hiccup (a busy machine, a dropped connection)
      for (const v of bad) { try { v.load(); } catch {} }
      await Promise.all(bad.map((v) => settle(v, retryWait))); bad = bad.filter(isBad);
    }
    const copies = bad.filter((v) => /[?&]vdrender=1/.test(v.getAttribute('src') || ''));
    if (copies.length) { // the render copy does not load: use the file the preview plays (slower to seek, same picture)
      for (const v of copies) { v.setAttribute('src', v.getAttribute('src').replace(/[?&]vdrender=1(&(fps|w|h|zoom|keep)=[^&]*)*/, '')); v.preload = 'auto'; try { v.load(); } catch {} }
      await Promise.all(copies.map((v) => settle(v, retryWait)));
      for (const v of copies) if (!isBad(v)) plain.push({ name: name(v), first: first.get(v) });
      bad = bad.filter(isBad);
    }
    return { total: vids.length, plain, h264: document.createElement('video').canPlayType('video/mp4; codecs="avc1.42E01E"') !== '', bad: await Promise.all(bad.map(async (v) => ({ id: v.id || null, name: name(v), src: v.getAttribute('src'), ...(await state(v)) }))) };
  }, [wait, retryWait]);
  return { total: r.total, h264: r.h264, plain: r.plain.map((p) => ({ name: p.name, why: whyNotLoaded(p.first || {}, r.h264) })), bad: r.bad.map((b) => ({ id: b.id, src: b.src, name: b.name, why: whyNotLoaded(b, r.h264), blank: !b.code && !b.net && !b.none && !(b.status >= 400) && b.ready >= 1 })) };
}
/** One clause on why a clip did not load, from what the server answered and what the browser reported. */
export function whyNotLoaded(s, h264 = true) {
  if (s.none) return 'it has no file (no src)';
  if (s.net) return `the ChopChop server did not answer for it (${s.net})`;
  if (s.status >= 400) return `the ChopChop server answered ${s.status}${s.said ? ` (${s.said})` : ''}`;
  if (!s.code) return s.ready >= 1 ? 'the file has no picture in it (sound only)' : 'it did not load in time';
  const said = s.said ? `: ${s.said}` : ` (error ${s.code})`;
  if (s.code === 2) return `the connection to the ChopChop server broke while it loaded${said}`;
  return `the file arrives${s.type ? ` (${s.type})` : ''}, but the render browser cannot play it${said}${h264 ? '' : '. This browser cannot play H.264 at all'}`;
}
/** The ⚠ lines for clips that stay black, clips with the same reason on one line. */
export function footageWarnings(bad, { stopped = false } = {}) {
  const by = new Map(); for (const b of bad) by.set(b.why, [...(by.get(b.why) || []), b.name]);
  return [...by].map(([why, names]) => `⚠ ${names.length === 1 ? `video ${names[0]}` : `${names.length} video clips (${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''})`} ${stopped ? 'did not load' : 'will render as black'}: ${why}.`);
}

/**
 * The render copies a composition will ask for, as the addresses its page requests in a render (…?vdrender=1&fps=&w=&h=
 * and zoom= or keep= for clips drawn larger than the frame or at their own size). Measured in a real page, opened the
 * way a render worker opens it, because the answer depends on the layout. [] when it cannot be measured.
 */
export async function footageAsks({ pageUrl, scale = 1 }) {
  const pw = loadPlaywright(); if (!pw) return [];
  let browser = null;
  try {
    browser = await launchBrowser(pw);
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: Math.max(0.25, Math.min(4, Number(scale) || 1)) });
    const got = await page.goto(pageUrl + (pageUrl.includes('?') ? '&' : '?') + 'measure=1', { waitUntil: 'domcontentloaded', timeout: 20000 }); if (!got?.ok()) return [];
    await page.waitForFunction(() => Array.isArray(window.__vdFootage), null, { timeout: 15000 });
    // Compositions inside this one answer for themselves, once their own page is up.
    await page.waitForFunction(() => [...document.querySelectorAll('iframe[data-vd-nested]')].every((f) => { try { return Array.isArray(f.contentWindow.__vdFootage); } catch { return true; } }), null, { timeout: 5000 }).catch(() => {});
    const asks = []; for (const f of page.frames()) { try { asks.push(...(await f.evaluate(() => window.__vdFootage || []))); } catch {} }
    return [...new Set(asks)];
  } catch { return []; } finally { await browser?.close().catch(() => {}); }
}

/**
 * Memory that programs can still take, in bytes. macOS keeps spare memory busy as a file cache and calls only
 * the rest "free": os.freemem() says a few hundred MB on a Mac with 15 GB to spare, which made every render
 * there run on one worker. On a Mac the pages that are free, inactive or speculative are counted instead (what
 * the system gives back when a program asks). Elsewhere os.freemem() already means this.
 */
export const parseVmStat = (text) => {
  const page = Number((/page size of (\d+) bytes/.exec(text || '') || [])[1]);
  const pages = ['free', 'inactive', 'speculative'].map((k) => Number((new RegExp(`^Pages ${k}:\\s+(\\d+)`, 'm').exec(text || '') || [])[1]));
  return page > 0 && pages.every(Number.isFinite) ? pages.reduce((a, b) => a + b, 0) * page : null;
};
export function availableMemory() {
  if (process.platform !== 'darwin') return os.freemem();
  for (const cmd of ['/usr/bin/vm_stat', 'vm_stat']) { try { const n = parseVmStat(spawnSync(cmd, [], { encoding: 'utf8', timeout: 3000 }).stdout); if (n) return Math.max(n, os.freemem()); } catch {} }
  return Math.max(os.freemem(), os.totalmem() / 4); // vm_stat did not answer: a quarter of the Mac's memory, a careful guess
}
// How many workers: leave a core for ffmpeg and the system, ~600 MB per Chrome (twice that above 1440p, and at
// most 3 there), at least ~40 frames each. frames is left out before the page has said how long the video is.
export const autoWorkers = ({ cpus, memory, big = false, frames = Infinity }) => Math.max(1, Math.min(cpus - 1, Math.floor(memory / (big ? 1.2e9 : 6e8)), big ? 3 : 6, Math.ceil(frames / 40)));

// How many frames go into one chunk. Each chunk starts with a keyframe, so fewer, longer chunks keep files small:
// two per worker (so busy and static stretches even out), at least a second each. A video too short for two a
// worker gets one each: with a number of chunks that is not a multiple of the workers, some of them stand idle in
// the last round (10 seconds on 6 workers was 10 chunks: six at work, then four, each round as long as the other).
export const chunkLength = (frames, fps, nWorkers) => {
  if (nWorkers <= 1) return frames;
  const each = Math.max(1, Math.min(2, Math.floor(frames / (nWorkers * Math.round(fps)))));
  return Math.max(Math.round(fps), Math.ceil(frames / (nWorkers * each)));
};

/**
 * How Chrome is asked for one frame: { format, ... } for Page.captureScreenshot. type: 'jpeg' | 'png' (lossless).
 * A lossless frame that only ffmpeg reads is packed for speed, not for size: the same pixels, taken about 2.5× faster
 * (129 → 51 ms a 1080p frame, measured). The files of a PNG sequence are what the person keeps, so those stay small.
 */
export const captureFormat = (type, format) => type === 'jpeg' ? { format: 'jpeg', quality: 90 } : format === 'png-seq' ? { format: 'png' } : { format: 'png', optimizeForSpeed: true };

/**
 * renderProject({ pageUrl, dir, out, fps, quality, workers, onProgress, onLog })
 * pageUrl: the composition served with the clock + runtime injected (…/index.html?runtime=1&render=1)
 *
 * Parallel: the frames are cut into short chunks taken from a shared queue. Each worker is its own Chrome
 * (separate GPU/raster process: contexts in one browser share it and barely scale), walks the video clock
 * forward to each chunk, captures it through CDP and encodes it with its own ffmpeg. The chunks are
 * joined without re-encoding and the composition's audio is mixed in at the end.
 */
export async function renderProject({ pageUrl, dir, assetsDir = null, out, fps: fpsOpt, quality = 'looks', scale = 1, format = DEFAULT_FORMAT, crf, maxBitrate, audio = true, audioOffWhy = null, alpha = false, range = null, workers: workersOpt = 'auto', signal = null, onProgress, onLog } = {}) {
  const log = (m) => onLog?.(m);
  const pw = loadPlaywright();
  if (!pw) throw new Error('Playwright is not installed. Run: npm install   (inside the videditor folder)');
  scale = Math.max(0.25, Math.min(4, Number(scale) || 1));
  const encoders = listEncoders();
  const fmtInfo = availableFormats(encoders)[format] || availableFormats(encoders)[DEFAULT_FORMAT];
  if (!fmtInfo.available) throw new Error(`${fmtInfo.label} needs the ${fmtInfo.vcodec} encoder, which this ffmpeg build does not have.`);
  const enc = encoderArgs(format, { quality, crf, maxBitrate, alpha, audio }, encoders);
  if (enc.alpha) pageUrl += (pageUrl.includes('?') ? '&' : '?') + 'alpha=1';
  const type = quality === 'high' || enc.alpha || format === 'gif' || format === 'mov-prores' || format === 'png-seq' ? 'png' : 'jpeg';

  const opened = []; const ffs = []; const parts = []; let shut = false;
  const openWorker = async (first) => {
    const took = {}; let lap = Date.now(); const mark = (k) => { took[k] = Date.now() - lap; lap = Date.now(); };
    const browser = await launchBrowser(pw); opened.push(browser); mark('launch');
    if (shut) { await browser.close().catch(() => {}); throw new Error('stopped'); } // the render ended while this browser was starting
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: scale });
    // The first page's errors go to the render log, each kind once (44 clips that fail the same way are one line, with the first address).
    if (first) { const seen = new Set(); page.on('pageerror', (e) => log(`page error: ${e.message}`)); page.on('console', (m) => { if (m.type() !== 'error') return; const text = m.text().slice(0, 200); if (seen.has(text)) return; seen.add(text); const at = (() => { try { return decodeURIComponent(new URL(m.location().url).pathname.replace(/^\/project-files\/[^/]+\//, '')); } catch { return ''; } })(); log(`console: ${text}${at ? ` (${at})` : ''}`); }); }
    await page.goto(pageUrl, { waitUntil: 'load' });
    await page.waitForFunction(() => !!window.__videditor, null, { timeout: 15000 });
    const info = await page.evaluate(() => window.__videditor.info());
    await page.setViewportSize({ width: info.width, height: info.height });
    mark('load');
    const cdp = await page.context().newCDPSession(page);
    if (enc.alpha) await cdp.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    // Every <video> clip must load, or it renders as black frames: retried, then reported with the reason.
    const footage = await checkFootage(page); mark('footage');
    if (first) {
      if (footage.plain.length) log(`the render copy of ${footage.plain.length === 1 ? footage.plain[0].name : `${footage.plain.length} clips`} did not load (${footage.plain[0].why}), so the original file${footage.plain.length === 1 ? ' is' : 's are'} used: same picture, a slower render`);
      // Every clip black is never the video anyone wants: stop now and say why, instead of minutes of black frames.
      const none = footage.total > 1 && footage.bad.filter((b) => !b.blank).length === footage.total;
      for (const line of footageWarnings(footage.bad, { stopped: none })) log(line);
      if (none) throw new Error(`none of the ${footage.total} video clips load in the render browser (${browser.vdKind || 'Chrome'} ${browser.version()}), so the render was stopped instead of making a black video. Why: ${footage.bad[0].why}.`);
    }
    await squeezeWindow(page, cdp);
    const fit = await fitCapture(page, cdp, { width: info.width, height: info.height, scale }); mark('fit');
    if (first && fitNote(fit, info.width, info.height)) log(fitNote(fit, info.width, info.height));
    return { browser, page, cdp, info, fit, black: footage.bad.length, took };
  };
  const shotFormat = captureFormat(type, format);
  // CDP ignores the page's device scale unless the clip says so: pass it explicitly (1.5× → 1080p from 720p, 3× → 4K).
  const capture = async (w) => { const clip = { x: 0, y: 0, width: w.info.width, height: w.info.height, scale: w.fit.clipScale }; const { data } = await w.cdp.send('Page.captureScreenshot', { ...shotFormat, clip, ...(w.fit.beyond ? { captureBeyondViewport: true } : {}) }); return Buffer.from(data, 'base64'); };
  // Checked again before each chunk: a window can shrink mid-render (a display unplugged, the lid closed).
  const refit = async (w) => { const was = w.fit; w.fit = await fitCapture(w.page, w.cdp, { width: w.info.width, height: w.info.height, scale }, was); if ((w.fit.cut && !was.cut) || (w.fit.pinned && !was.pinned)) log(fitNote(w.fit, w.info.width, w.info.height)); };

  try {
    // Start the likely number of workers right away (they load in parallel); extras are closed once we know the frame count.
    const memory = availableMemory(); const tStart = Date.now();
    const guess = format === 'gif' ? 1 : Math.max(1, Math.min(16, workersOpt === 'auto' || !workersOpt ? autoWorkers({ cpus: os.cpus().length, memory }) : Number(workersOpt) || 1));
    const early = [openWorker(true), ...Array.from({ length: guess - 1 }, () => openWorker(false).catch(() => null))];
    const w0 = await early[0];
    log(`browser: ${w0.browser.vdKind || w0.browser.browserType().name()} ${w0.browser.version()}`);
    const info = w0.info;
    let fps = fpsOpt || info.fps || 30; if (format === 'gif') fps = Math.min(fps, 15);
    const width = info.width, height = info.height;
    const r0 = range && Number.isFinite(Number(range.start)) ? Math.max(0, Number(range.start)) : 0;
    const r1 = range && Number.isFinite(Number(range.end)) ? Math.min(info.duration, Number(range.end)) : info.duration;
    if (r1 <= r0) throw new Error(`Empty range ${r0}–${r1}s`);
    const outDur = r1 - r0;
    const frames = Math.max(1, Math.round(outDur * fps));

    const big = width * height * scale * scale > 2560 * 1440;
    const auto = autoWorkers({ cpus: os.cpus().length, memory, big, frames });
    const nWorkers = format === 'gif' ? 1 : Math.max(1, Math.min(16, workersOpt === 'auto' || !workersOpt ? auto : Number(workersOpt) || 1, frames));
    log(`composition ${info.id}: ${width}×${height}${scale !== 1 ? ` × ${scale} = ${Math.round(width * scale)}×${Math.round(height * scale)}` : ''}, ${r0 || r1 !== info.duration ? `${r0}–${r1}s of ${info.duration}s` : `${info.duration}s`} @ ${fps}fps → ${frames} frames on ${nWorkers} worker${nWorkers > 1 ? 's' : ''}`);
    log(`format: ${enc.format.label}${enc.crf !== null ? ` · crf ${enc.crf}` : ''}${enc.alpha ? ' · transparent' : ''}${audio && enc.format.acodec ? '' : ' · no audio'}`);

    const ready = (await Promise.all(early.slice(1))).filter(Boolean);
    // Browsers that turned out not to be needed close in the background; the first frame does not wait for them.
    for (const extra of ready.splice(nWorkers - 1)) extra.browser.close().catch(() => {});
    let ws = [w0, ...ready, ...(await Promise.all(Array.from({ length: Math.max(0, nWorkers - 1 - ready.length) }, () => openWorker(false))))];
    // A browser that loaded less footage than the first one would put black stretches into the video: leave it out.
    const lame = ws.filter((w) => w.black > w0.black);
    if (lame.length) { ws = ws.filter((w) => w.black <= w0.black); for (const w of lame) await w.browser.close().catch(() => {}); log(`${lame.length} of the ${ws.length + lame.length} render browsers could not load all the footage and ${lame.length === 1 ? 'was' : 'were'} left out, so this render is slower`); }
    // Work queue: short chunks in film order; each worker takes the next free one, so busy and static
    // stretches even out. A worker's chunks only move forward in time, so its clock never runs backwards.
    const chunk = chunkLength(frames, fps, nWorkers);
    const chunks = []; for (let a = 0, k = 0; a < frames; a += chunk, k++) chunks.push({ k, a, b: Math.min(frames, a + chunk) });
    let nextChunk = 0; const take = () => (nextChunk < chunks.length ? chunks[nextChunk++] : null);
    if (process.env.VD_PROFILE) log(`profile, before the first frame (ms): ${JSON.stringify({ ...w0.took, allBrowsersReady: Date.now() - tStart, memoryGB: Math.round(memory / 1e8) / 10, freememGB: Math.round(os.freemem() / 1e8) / 10 })}`);
    const t0 = Date.now(); let done = 0; let reused = 0; const prof = { seek: 0, capture: 0, write: 0, encodeTail: 0 };
    const tick = (t) => { if (signal?.aborted) throw new Error('stopped'); done++; if (done % Math.max(1, Math.round(fps / 2)) === 0 || done === frames) onProgress?.({ frame: done, frames, t, elapsed: (Date.now() - t0) / 1000 }); };

    if (format === 'png-seq') {
      fs.mkdirSync(out, { recursive: true });
      await Promise.all(ws.map(async (w) => {
        for (let c = take(); c; c = take()) {
          await refit(w);
          if (r0 + c.a / fps > 0) await w.page.evaluate(([tt, f]) => window.__videditor.warmup(tt, f), [r0 + c.a / fps, fps]);
          for (let i = c.a; i < c.b; i++) { const t = r0 + i / fps; await w.page.evaluate((tt) => window.__videditor.seekForCapture(tt), t); fs.writeFileSync(path.join(out, `frame-${String(i + 1).padStart(5, '0')}.png`), await capture(w)); tick(t); }
        }
      }));
      log(`done in ${((Date.now() - t0) / 1000).toFixed(1)}s → ${frames} PNGs in ${out}`);
      return { out, frames, fps, width: Math.round(width * scale), height: Math.round(height * scale), duration: info.duration, format, folder: true };
    }

    fs.mkdirSync(path.dirname(out), { recursive: true });
    const ext = path.extname(out) || '.mp4';
    // Video with shared colour samples (4:2:0, 4:2:2) cannot have an odd width or height: H.264 refuses it outright.
    // The odd last column or row is left out. Nothing is resized, so the rest of the picture stays pixel for pixel.
    const vf = evenCrop(enc.pix, format);
    const sliceArgs = (part) => {
      // The frame format is named. Left to guess it from the first bytes, ffmpeg finds no video at all when there is
      // little to read: a few small or plain frames (a 640 × 360 title card, half a second) come to under 10 KB.
      const a = ['-y', '-v', 'error', '-f', 'image2pipe', '-c:v', type === 'png' ? 'png' : 'mjpeg', '-framerate', String(fps), '-i', 'pipe:0'];
      if (enc.gifFilter) a.push('-filter_complex', `[0:v]${vf ? vf + ',' : ''}${enc.gifFilter}`); else if (vf) a.push('-vf', vf);
      a.push('-an', ...enc.args, part);
      return a;
    };
    const encodeChunk = async (w, { k, a, b }) => {
      const part = format === 'gif' ? out : `${out}.part${k}${ext}`; if (part !== out) parts.push(part);
      const ff = spawn('ffmpeg', sliceArgs(part)); ffs.push(ff);
      let ffErr = ''; ff.stderr.on('data', (d) => { ffErr = (ffErr + d).slice(-8000); });
      const ffDone = new Promise((resolve, reject) => { ff.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${ffErr.trim().split('\n').slice(-3).join(' | ')}`)))); ff.on('error', reject); });
      ffDone.catch(() => {}); // awaited later; a chunk cut short (stop, page error) must not become an unhandled rejection
      // When ffmpeg stops before the last frame (it refused the input, the disk is full), writing to it fails. That
      // must end this render with ffmpeg's own words, not stop the whole server (an unheard 'error' on the pipe did).
      const early = () => new Error('ffmpeg closed early: ' + (ffErr.trim().split('\n').slice(-2).join(' | ') || 'it gave no reason'));
      const gone = new Promise((_, reject) => { ff.on('close', () => reject(early())); ff.on('error', () => reject(early())); }); gone.catch(() => {});
      ff.stdin.on('error', () => {});
      const write = (buf) => { if (!ff.stdin.writable) return Promise.reject(early()); return ff.stdin.write(buf) ? Promise.resolve() : Promise.race([new Promise((resolve) => ff.stdin.once('drain', resolve)), gone]); };
      await refit(w);
      if (r0 + a / fps > 0) await w.page.evaluate(([tt, f]) => window.__videditor.warmup(tt, f), [r0 + a / fps, fps]);
      let prev = null;
      for (let i = a; i < b; i++) {
        const t = r0 + i / fps; let q0 = Date.now(); const st = await w.page.evaluate((tt) => window.__videditor.seekForCapture(tt), t); prof.seek += Date.now() - q0;
        if (prev && st && st.same && !process.env.VD_NO_REUSE) { reused++; q0 = Date.now(); await write(prev); prof.write += Date.now() - q0; } else { q0 = Date.now(); prev = await capture(w); prof.capture += Date.now() - q0; q0 = Date.now(); await write(prev); prof.write += Date.now() - q0; }
        tick(t);
      }
      ff.stdin.end(); return { encoded: ffDone }; // the encoder finishes in the background while this worker captures the next chunk
    };
    const encoding = [];
    await Promise.all(ws.map(async (w) => { for (let c = take(); c; c = take()) { const { encoded } = await encodeChunk(w, c); encoded.catch(() => {}); encoding.push(encoded); } }));
    const q1 = Date.now(); await Promise.all(encoding); prof.encodeTail += Date.now() - q1;
    const tCapture = (Date.now() - t0) / 1000;
    if (process.env.VD_PROFILE) log(`profile (summed over workers, ms): ${JSON.stringify(prof)}`);
    await Promise.all(opened.splice(0).map((b) => b.close().catch(() => {})));

    // Audio inputs from the parsed composition (needs src paths, which the runtime doesn't expose).
    const entry = (() => { try { const u = new URL(pageUrl); const mm = /\/project-files\/[^/]+\/(.+)$/.exec(u.pathname); return mm ? decodeURIComponent(mm[1]) : 'index.html'; } catch { return 'index.html'; } })();
    const comp = parseProject(dir, entry);
    const sound = soundPlan(comp?.clips, (c) => resolveSrc(dir, assetsDir, c.src, c.fileAbs), { loose: comp?.loose });
    const shapes = new Map(); // file -> { channels, seconds }
    const audioClips = sound.use.map((a) => { if (!shapes.has(a.file)) shapes.set(a.file, soundShape(a.file)); return { ...a, ...(shapes.get(a.file) || {}) }; });
    const wantAudio = audio && !!enc.format.acodec && audioClips.length > 0;
    // Clips with data-duck get their volume curve, the one the preview plays.
    if (wantAudio) {
      const duck = await duckPlan(audioClips, { duration: info.duration });
      for (const c of duck.curves) { c.clip.duckPoints = c.points; log(duckLine(c)); }
      for (const note of duck.notes) log(`⚠ ${note}`);
    }
    log(`audio tracks: ${wantAudio ? audioClips.map((a) => path.basename(a.file)).join(', ') : audioClips.length ? 'muted' : 'none'}`);
    if (audio && enc.format.acodec) for (const l of sound.lost) log(`⚠ no sound from ${l}`);
    // A silent file always says why, in words the Studio toast, the chat and the version can show.
    const silent = silentReason(sound, { audio, acodec: !!enc.format.acodec, offWhy: audioOffWhy });
    if (silent) log(`no sound: ${silent}`);
    if (format !== 'gif') {
      // Join the chunks without re-encoding, mixing the audio in.
      const list = `${out}.parts.txt`; parts.push(list);
      fs.writeFileSync(list, chunks.map(({ k }) => `file '${`${out}.part${k}${ext}`.replace(/'/g, "'\\''")}'`).join('\n') + '\n');
      const args = ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list];
      if (wantAudio) for (const a of audioClips) args.push('-i', a.file);
      if (wantAudio) {
        args.push('-filter_complex', mixFilters(audioClips, { duration: info.duration, start: r0, end: r1 }), '-map', '0:v', '-map', '[aout]', ...enc.audioArgs);
      } else args.push('-map', '0:v', '-an');
      args.push('-c:v', 'copy');
      if (/\.(mp4|mov)$/i.test(ext)) args.push('-movflags', '+faststart');
      args.push('-t', String(outDur), out);
      const mux = spawnSync('ffmpeg', args, { encoding: 'utf8' });
      if (mux.status !== 0) throw new Error(`joining the chunks failed: ${(mux.stderr || '').trim().split('\n').slice(-3).join(' | ')}`);
    }
    // The size of the file itself: an odd composition size loses its last column or row (see evenCrop).
    const asked = [Math.round(width * scale), Math.round(height * scale)]; const made = videoSize(out) || asked;
    if (made[0] < asked[0] || made[1] < asked[1]) log(`the video is ${made[0]}×${made[1]}, not ${asked[0]}×${asked[1]}: ${enc.format.label} needs an even ${made[0] < asked[0] && made[1] < asked[1] ? 'width and height' : made[0] < asked[0] ? 'width' : 'height'}, so the last ${made[0] < asked[0] && made[1] < asked[1] ? 'column and row' : made[0] < asked[0] ? 'column' : 'row'} of pixels is left out`);
    log(`done in ${((Date.now() - t0) / 1000).toFixed(1)}s (capture ${tCapture.toFixed(1)}s${reused ? `, ${reused} unchanged frames reused` : ''}) → ${out}`);
    return { out, frames, fps, width: made[0], height: made[1], duration: outDur, range: r0 || r1 !== info.duration ? { start: r0, end: r1 } : null, format, label: enc.format.label, workers: ws.length, silent };
  } finally {
    shut = true;
    for (const ff of ffs) { try { ff.stdin?.destroy(); } catch {} try { if (ff.exitCode === null) ff.kill('SIGKILL'); } catch {} }
    for (const p of parts) { try { fs.unlinkSync(p); } catch {} }
    await Promise.all(opened.map((b) => b.close().catch(() => {})));
  }
}

// ---- live frame capture (Review "Live" mode, MCP get_frame on the composition). One warm page per URL.
const livePages = new Map(); // pageUrl -> { browser, page, timer, info }
const liveWaits = new Map(); // pageUrl -> the capture under way: a page draws one moment at a time
/** reload: false keeps the page as the capture before left it (several moments of the same composition in a row). */
export function captureFrame(opts) {
  const turn = (liveWaits.get(opts.pageUrl) || Promise.resolve()).then(() => captureNow(opts));
  const held = turn.catch(() => {}); liveWaits.set(opts.pageUrl, held); held.then(() => { if (liveWaits.get(opts.pageUrl) === held) liveWaits.delete(opts.pageUrl); });
  return turn;
}
async function captureNow({ pageUrl, t, width = 1280, reload = true }) {
  const pw = loadPlaywright(); if (!pw) throw new Error('Playwright is not installed (npm install in videditor/)');
  let lp = livePages.get(pageUrl);
  if (!lp) {
    const browser = await launchBrowser(pw);
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    await page.goto(pageUrl, { waitUntil: 'load' });
    await page.waitForFunction(() => !!window.__videditor, null, { timeout: 15000 });
    const info = await page.evaluate(() => window.__videditor.info());
    await page.setViewportSize({ width: info.width, height: info.height });
    const cdp = await page.context().newCDPSession(page); await squeezeWindow(page, cdp);
    lp = { browser, page, cdp, info, fit: null, timer: null }; livePages.set(pageUrl, lp);
  } else if (reload) {
    await lp.page.reload({ waitUntil: 'load' }).catch(() => {}); await lp.page.waitForFunction(() => !!window.__videditor, null, { timeout: 15000 });
    const info = await lp.page.evaluate(() => window.__videditor.info());
    if (info.width !== lp.info.width || info.height !== lp.info.height) { await lp.page.setViewportSize({ width: info.width, height: info.height }); lp.fit = null; }
    lp.info = info;
  }
  clearTimeout(lp.timer); lp.timer = setTimeout(async () => { livePages.delete(pageUrl); await lp.browser.close().catch(() => {}); }, 90 * 1000); lp.timer.unref?.();
  lp.fit = await fitCapture(lp.page, lp.cdp, { width: lp.info.width, height: lp.info.height, scale: 1 }, lp.fit);
  await lp.page.evaluate((tt) => window.__videditor.seekAndSettle(tt), Math.max(0, Math.min(lp.info.duration, t)));
  const scale = Math.min(1, width / lp.info.width);
  const { data } = await lp.cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 90, clip: { x: 0, y: 0, width: lp.info.width, height: lp.info.height, scale: lp.fit.clipScale }, ...(lp.fit.beyond ? { captureBeyondViewport: true } : {}) });
  return { buf: Buffer.from(data, 'base64'), info: lp.info, scale };
}
