// Timeline pictures: a filmstrip of small frames for each video and loudness peaks for each sound. Made once per file
// in the background and cached in <data>/visuals (by path, size and modification time), so a clip shows what is in it.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

export const VISUALS_VERSION = 1;
const TILE_H = 72;       // px; the timeline draws them smaller
const COLS = 20;         // frames per row of the sheet
const MAX_FRAMES = 300;  // a long file gets one frame every duration/300 seconds
const WAVE_SR = 4000;    // decode rate for peaks: plenty for a loudness outline
const MAX_PEAKS = 40000;

function keyFor(file) {
  let st; try { st = fs.statSync(file); } catch { return null; }
  return crypto.createHash('sha1').update(`${path.resolve(file)}|${st.size}|${Math.round(st.mtimeMs)}|v${VISUALS_VERSION}`).digest('hex').slice(0, 20);
}
/** Where a file's pictures live. name is the cache key (also the file name under /media/visuals/). */
export function visualPaths(dataDir, file) {
  const key = keyFor(file); if (!key) return null;
  const dir = path.join(dataDir, 'visuals');
  return { key, dir, strip: path.join(dir, `${key}.jpg`), stripMeta: path.join(dir, `${key}.strip.json`), wave: path.join(dir, `${key}.wave.json`) };
}
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
/** What is already made for a file: { key, strip: {interval,count,cols,rows,tw,th}|null, wave: boolean }. */
export function readVisuals(dataDir, file) {
  const p = visualPaths(dataDir, file); if (!p) return null;
  const strip = fs.existsSync(p.strip) ? readJson(p.stripMeta) : null;
  return { key: p.key, strip, wave: fs.existsSync(p.wave) };
}

function run(cmd, args, { onData, signal } = {}) {
  return new Promise((resolve, reject) => {
    let child; try { child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], signal }); } catch (e) { return reject(e); }
    let err = ''; const out = [];
    child.stdout.on('data', (d) => (onData ? onData(d) : out.push(d)));
    child.stderr.on('data', (d) => { if (err.length < 4000) err += d.toString(); });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(err.trim().split('\n').pop() || `${cmd} exited ${code}`))));
  });
}

/** How many frames a file of this length gets, and how far apart. */
export function stripPlan(duration) {
  const d = Math.max(0.1, Number(duration) || 0);
  const interval = Math.max(0.5, d / MAX_FRAMES);
  const count = Math.max(1, Math.min(MAX_FRAMES, Math.floor(d / interval)));
  const cols = Math.min(COLS, count);
  return { interval: Math.round(interval * 1000) / 1000, count, cols, rows: Math.ceil(count / cols) };
}

/** One sheet of small frames, left to right, top to bottom: frame k shows the video at k × interval seconds. */
export async function makeStrip(dataDir, file, { duration, signal } = {}) {
  const p = visualPaths(dataDir, file); if (!p) throw new Error('file not found');
  fs.mkdirSync(p.dir, { recursive: true });
  const plan = stripPlan(duration);
  const tmp = path.join(p.dir, `${p.key}.tmp.jpg`);
  // Long files: read only the keyframes (seconds instead of minutes); short ones are decoded fully so every frame is exact.
  const fast = duration > 180 ? ['-skip_frame', 'nokey'] : [];
  try {
    await run('ffmpeg', ['-v', 'error', '-y', ...fast, '-i', file, '-an', '-sn', '-vf', `fps=1/${plan.interval},scale=-2:${TILE_H},tile=${plan.cols}x${plan.rows}`, '-frames:v', '1', '-q:v', '6', tmp], { signal });
    const dim = (await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', tmp], { signal })).toString().trim().split(',').map(Number);
    if (!(dim[0] > 0 && dim[1] > 0)) throw new Error('no frames could be read');
    const meta = { ...plan, tw: dim[0] / plan.cols, th: dim[1] / plan.rows, duration: Math.round(duration * 1000) / 1000 };
    fs.renameSync(tmp, p.strip); fs.writeFileSync(p.stripMeta, JSON.stringify(meta));
    return meta;
  } finally { try { fs.unlinkSync(tmp); } catch {} }
}

/** Loudest sample per slice of time, 0–255, as base64: { rate (peaks per second), n, peaks }. */
export async function makeWave(dataDir, file, { duration, signal } = {}) {
  const p = visualPaths(dataDir, file); if (!p) throw new Error('file not found');
  fs.mkdirSync(p.dir, { recursive: true });
  const rate = Math.max(4, Math.min(50, Math.round(MAX_PEAKS / Math.max(1, Number(duration) || 1))));
  const peaks = []; let n = 0; let carry = null;
  await run('ffmpeg', ['-v', 'error', '-i', file, '-vn', '-sn', '-ac', '1', '-ar', String(WAVE_SR), '-f', 's16le', '-'], {
    signal,
    onData: (chunk) => {
      const buf = carry ? Buffer.concat([carry, chunk]) : chunk; const even = buf.length - (buf.length % 2);
      for (let i = 0; i < even; i += 2, n++) { const b = Math.floor((n * rate) / WAVE_SR); const a = Math.abs(buf.readInt16LE(i)); if (!(peaks[b] >= a)) peaks[b] = a; }
      carry = even < buf.length ? buf.subarray(even) : null;
    },
  });
  if (!peaks.length) throw new Error('no sound could be read');
  // Scale to the file's own loudest moment (with a floor, so near-silence stays flat instead of turning into noise).
  let top = 3000; for (const v of peaks) if (v > top) top = v;
  const bytes = Buffer.alloc(peaks.length); for (let i = 0; i < peaks.length; i++) bytes[i] = Math.round(255 * Math.min(1, (peaks[i] || 0) / top) ** 0.8);
  const data = { v: VISUALS_VERSION, rate, n: peaks.length, peaks: bytes.toString('base64') };
  fs.writeFileSync(p.wave, JSON.stringify(data));
  return data;
}
