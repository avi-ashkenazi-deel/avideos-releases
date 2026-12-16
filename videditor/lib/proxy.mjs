// Browser-safe proxies for footage. Chrome (above all headless Chrome, which renders) cannot decode
// every codec a Mac produces: HEVC often, ProRes / DNxHD / 10-bit or 4:2:2 H.264 never. Such clips
// rendered as silent black frames. Here they get a cached H.264 copy (originals untouched) that the
// preview and the renderer load instead. Short keyframe interval = fast, exact per-frame seeks.
// A clip with transparency (a transition or an overlay with see-through parts) gets a VP9 WebM copy instead:
// H.264 has no transparency, so its see-through parts would come out solid.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';

const VIDEO_EXT = /\.(mp4|m4v|mov|mkv|webm|avi|mts|m2ts|mxf|qt)$/i;
const SAFE = new Set(['h264', 'vp8', 'vp9', 'av1']);
const SAFE_PIX = new Set(['yuv420p', 'yuvj420p']);
// Picture formats that carry transparency. VP8 and VP9 keep theirs beside the picture: ffprobe then reports
// yuv420p and marks the stream alpha_mode=1.
const ALPHA_PIX = /^(yuva|gbrap|rgba|bgra|argb|abgr|ya8|ya16|ayuv|vuya)/;
const infoCache = new Map(); // key -> info
const inflight = new Map(); // proxy path -> promise

const keyOf = (file) => { try { const st = fs.statSync(file); return `${file}|${st.size}|${Math.round(st.mtimeMs)}`; } catch { return null; } };

export const isVideoFile = (file) => VIDEO_EXT.test(file || '');

/** { codec, pix, width, height, sideways, alpha } of the first video stream, or null. Cached per file version. */
export function videoInfo(file) {
  const key = keyOf(file); if (!key) return null;
  if (infoCache.has(key)) return infoCache.get(key);
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,pix_fmt,width,height:stream_side_data=rotation:stream_tags=rotate,alpha_mode', '-of', 'json', file], { encoding: 'utf8' });
  let info = null;
  try {
    const s = JSON.parse(r.stdout).streams?.[0];
    // A phone video filmed upright is stored lying down with a note to turn it: sideways says the picture is height × width.
    if (s) { const turn = Math.abs(Number((s.side_data_list || []).find((d) => d.rotation !== undefined)?.rotation ?? s.tags?.rotate ?? 0)) % 180; const marked = String(s.tags?.alpha_mode ?? s.tags?.ALPHA_MODE ?? '') === '1'; info = { codec: s.codec_name, pix: s.pix_fmt, width: s.width, height: s.height, sideways: turn === 90, alpha: marked || ALPHA_PIX.test(s.pix_fmt || '') }; }
  } catch {}
  infoCache.set(key, info);
  return info;
}

/** Why this file needs a proxy ('hevc', 'prores', 'h264 yuv422p10le', …), or null if the browser plays it as is. */
export function proxyReason(file) {
  if (!isVideoFile(file)) return null;
  const i = videoInfo(file); if (!i) return null;
  if (!SAFE.has(i.codec)) return i.codec;
  if (i.codec === 'h264' && i.pix && !SAFE_PIX.has(i.pix)) return `h264 ${i.pix}`;
  return null;
}

export function proxyPathFor(cacheDir, file) {
  const key = keyOf(file); if (!key) return null;
  return path.join(cacheDir, crypto.createHash('sha1').update(key).digest('hex').slice(0, 16) + (keepsAlpha(videoInfo(file)) ? '.webm' : '.mp4'));
}
// An ffmpeg built without libvpx cannot write VP9: copies are then H.264 as before, except that a see-through
// clip the browser plays itself (VP8, VP9) is rendered from its own file, which is slower and keeps it see-through.
let vp9;
const canVp9 = () => (vp9 ??= /\blibvpx-vp9\b/.test(spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout || ''));
const keepsAlpha = (info) => !!info?.alpha && canVp9();
// ffmpeg's own VP8 and VP9 decoders leave the transparency out; libvpx's read it. Goes before -i.
const alphaDecoder = (info) => (info.codec === 'vp9' ? ['-c:v', 'libvpx-vp9'] : info.codec === 'vp8' ? ['-c:v', 'libvpx'] : []);
// VP9 with transparency. -auto-alt-ref 0: libvpx cannot combine its look-ahead frames with transparency.
const ALPHA_OUT = ['-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '8', '-row-mt', '1', '-auto-alt-ref', '0'];
const partOf = (out) => out.replace(/\.(mp4|webm)$/, `.part-${process.pid}.$1`);

/** Path of a ready proxy, creating it if needed (deduplicated). Resolves to null when no proxy is needed or ffmpeg failed. */
export function ensureProxy(cacheDir, file, { onLog } = {}) {
  const reason = proxyReason(file); if (!reason) return Promise.resolve(null);
  const out = proxyPathFor(cacheDir, file); if (!out) return Promise.resolve(null);
  if (fs.existsSync(out)) return Promise.resolve(out);
  if (inflight.has(out)) return inflight.get(out);
  fs.mkdirSync(cacheDir, { recursive: true });
  const tmp = partOf(out); const alpha = keepsAlpha(videoInfo(file));
  onLog?.(`making a browser-safe copy of ${path.basename(file)} (${reason} → ${alpha ? 'VP9, transparency kept' : 'H.264'})…`);
  const p = new Promise((resolve) => {
    const args = alpha
      ? ['-y', '-v', 'error', '-i', file, '-map', '0:v:0', '-map', '0:a:0?', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuva420p', ...ALPHA_OUT, '-crf', '18', '-g', '15', '-c:a', 'libopus', '-b:a', '160k', tmp]
      : ['-y', '-v', 'error', '-i', file, '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p', '-g', '15', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', tmp];
    let ff; try { ff = spawn('ffmpeg', args); } catch (e) { onLog?.(`could not convert ${path.basename(file)}: ${e.message}`); return resolve(null); } // some spawn failures throw instead of emitting 'error'
    let errText = ''; ff.stderr.on('data', (d) => { errText = (errText + d).slice(-2000); });
    ff.on('error', () => resolve(null));
    ff.on('close', (code) => {
      if (code === 0) { try { fs.renameSync(tmp, out); onLog?.(`browser-safe copy ready: ${path.basename(file)}`); return resolve(out); } catch {} }
      try { fs.unlinkSync(tmp); } catch {}
      onLog?.(`could not convert ${path.basename(file)}: ${errText.trim().split('\n').pop() || 'ffmpeg failed'}`);
      resolve(null);
    });
  }).finally(() => inflight.delete(out));
  inflight.set(out, p);
  return p;
}

// Render copies: every frame a keyframe, at the composition's frame rate, and no larger than a render can show.
// Chrome seeks these in ~30 ms instead of up to half a second per frame for long-GOP camera or screen
// recordings. Used only while rendering; cached, so later renders of the same footage start at once.
/**
 * The size of a file's render copy. The picture is only ever made smaller, and never smaller than the render draws it:
 * - w, h: the exported frame in pixels (composition size × export scale). The copy still covers it, because a clip
 *   that fills the frame with object-fit: cover is drawn larger than "fits inside".
 * - zoom: how many times larger than the frame the page draws the clip (a crop of the footage, a scale()). 1 to 4.
 * - keep: the page lays the video out at the file's own pixel size, so the copy must have exactly that size.
 * full: the copy has the file's own size, whatever the frame.
 */
export function renderCopySize(info, { w = 1920, h = 1080, zoom = 1, keep = false } = {}) {
  const sw = info.sideways ? info.height : info.width, sh = info.sideways ? info.width : info.height;
  const z = Math.max(1, Math.min(4, Number(zoom) || 1));
  const k = keep ? 1 : Math.max((w * z) / sw, (h * z) / sh);
  const even = (n) => Math.max(2, n - (n % 2)); // 4:2:0 video cannot be an odd size: the odd last column or row is left out
  return k >= 1 ? { w: even(sw), h: even(sh), full: true } : { w: even(Math.round(sw * k)), h: even(Math.round(sh * k)), full: false };
}
const renderInflight = new Map();
// A cached copy that is cut short or empty (a full disk, a crash) would be black in every later render: look at
// each one once per run. "Could not look" (ffprobe did not start) counts as fine, so good copies are never thrown away.
const wholeCopies = new Set();
function copyIsWhole(out) {
  const key = keyOf(out); if (!key) return false; if (wholeCopies.has(key)) return true;
  // An .mp4 says how many frames it holds. A WebM does not; one that was cut short has no length either.
  const webm = /\.webm$/.test(out);
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', webm ? 'stream=codec_name:format=duration' : 'stream=codec_name,nb_frames', '-of', 'csv=p=0', out], { encoding: 'utf8' });
  const fine = !!r.error || (r.status === 0 && (webm ? /^vp9\b/m.test(r.stdout || '') && Number(/^(\d+(?:\.\d+)?)/m.exec(r.stdout || '')?.[1]) > 0 : /^h264,(?!0\b)/m.test(r.stdout || '')));
  if (fine) wholeCopies.add(key);
  return fine;
}
export function renderProxyPathFor(cacheDir, file, { fps = 30, w = 1920, h = 1080, zoom = 1, keep = false } = {}) {
  const key = keyOf(file); const info = videoInfo(file); if (!key || !info) return null;
  const size = renderCopySize(info, { w, h, zoom, keep }); // a copy at the file's own size serves every composition and export size
  return path.join(cacheDir, 'render', crypto.createHash('sha1').update(`${key}|${fps}|${size.full ? 'full' : `${size.w}x${size.h}`}|v2${keepsAlpha(info) ? '|alpha' : ''}`).digest('hex').slice(0, 20) + (keepsAlpha(info) ? '.webm' : '.mp4'));
}
// Copies nothing has used for a month are deleted, once per run: a changed file, frame rate or size leaves its old copy behind.
let swept = false;
function sweepRenderCopies(cacheDir) {
  if (swept) return; swept = true;
  try { const dir = path.join(cacheDir, 'render'); const old = Date.now() - 30 * 864e5; for (const f of fs.readdirSync(dir)) { if (!/^[0-9a-f]{20}(\.part-\d+)?\.(mp4|webm)$/.test(f)) continue; const p = path.join(dir, f); try { if (fs.statSync(p).mtimeMs < old) fs.unlinkSync(p); } catch {} } } catch {}
}
// A copy from before sizes were worked out this way was named after the frame, not after its own size. It is taken
// over when it already has the size wanted now (footage with the frame's proportions, or smaller than the frame),
// so that updating ChopChop does not make every copy again.
function adoptOlderCopy(cacheDir, file, { fps, w, h }, size, out) {
  try {
    const was = path.join(cacheDir, 'render', crypto.createHash('sha1').update(`${keyOf(file)}|${fps}|${w}x${h}|v1`).digest('hex').slice(0, 20) + '.mp4');
    if (!fs.existsSync(was)) return; const i = videoInfo(was);
    if (i && i.width === size.w && i.height === size.h) fs.renameSync(was, out);
  } catch {}
}
export function ensureRenderProxy(cacheDir, file, opts = {}, { onLog } = {}) {
  const info = isVideoFile(file) ? videoInfo(file) : null; if (!info) return Promise.resolve(null);
  const alpha = keepsAlpha(info); if (info.alpha && !alpha && SAFE.has(info.codec)) return Promise.resolve(null);
  const fps = Math.max(1, Math.min(120, Number(opts.fps) || 30)); const w = Math.max(16, Number(opts.w) || 1920); const h = Math.max(16, Number(opts.h) || 1080); const keep = !!opts.keep; const zoom = opts.zoom;
  const out = renderProxyPathFor(cacheDir, file, { fps, w, h, zoom, keep }); if (!out) return Promise.resolve(null);
  const size = renderCopySize(info, { w, h, zoom, keep });
  sweepRenderCopies(cacheDir);
  if (!fs.existsSync(out) && !alpha) adoptOlderCopy(cacheDir, file, { fps, w, h }, size, out); // an older copy of a see-through clip is solid
  if (fs.existsSync(out)) { if (copyIsWhole(out)) { try { const now = new Date(); fs.utimesSync(out, now, now); } catch {} return Promise.resolve(out); } try { fs.unlinkSync(out); } catch {} onLog?.(`the render copy of ${path.basename(file)} was damaged; making it again`); }
  if (renderInflight.has(out)) return renderInflight.get(out);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = partOf(out);
  const t0 = Date.now();
  const p = new Promise((resolve) => {
    // Constant frame rate, all-intra; smaller only when the file is larger than the render draws it (renderCopySize).
    const vf = `fps=${fps}${size.full ? '' : `,scale=${size.w}:${size.h}`},crop=trunc(iw/2)*2:trunc(ih/2)*2:0:0`;
    // A see-through clip keeps its transparency (VP9).
    const args = alpha
      ? ['-y', '-v', 'error', ...alphaDecoder(info), '-i', file, '-map', '0:v:0', '-an', '-vf', `${vf},format=yuva420p`, ...ALPHA_OUT, '-crf', '12', '-g', '1', tmp]
      : ['-y', '-v', 'error', '-i', file, '-map', '0:v:0', '-an', '-vf', vf, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '12', '-g', '1', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', tmp];
    let ff; try { ff = spawn('ffmpeg', args); } catch (e) { onLog?.(`could not make a render copy of ${path.basename(file)}: ${e.message}`); return resolve(null); }
    let errText = ''; ff.stderr.on('data', (d) => { errText = (errText + d).slice(-2000); });
    ff.on('error', () => resolve(null));
    ff.on('close', (code) => {
      if (code === 0) { try { fs.renameSync(tmp, out); onLog?.(`render copy of ${path.basename(file)} ready in ${((Date.now() - t0) / 1000).toFixed(1)}s${alpha ? ' (transparency kept)' : ''}`); return resolve(out); } catch {} }
      try { fs.unlinkSync(tmp); } catch {}
      onLog?.(`could not make a render copy of ${path.basename(file)}: ${errText.trim().split('\n').pop() || 'ffmpeg failed'}`);
      resolve(null);
    });
  }).finally(() => renderInflight.delete(out));
  renderInflight.set(out, p);
  return p;
}
