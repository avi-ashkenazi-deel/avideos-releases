// Auto-ducking. A sound clip with data-duck lowers itself while other clips are heard and comes back after: what a
// sidechain compressor does for music under a voice, except that it reads ahead, so the music is already down when
// the first word comes. The loudness of the other clips is measured, and from it one volume curve is made for the
// ducked clip. The preview and the render both play that curve, so what is heard in Studio is what is exported.
import fs from 'node:fs';
import { spawn } from 'node:child_process';

export const DUCK = {
  level: 0.2,    // data-duck without a number: the clip falls to a fifth of its volume (−14 dB)
  rate: 20,      // loudness is measured 20 times a second
  floor: 0.01,   // −40 dB: anything quieter never counts as sound
  below: 0.125,  // nor does anything 18 dB under the clip's own loud moments (the room between two sentences)
  join: 0.25,    // sounds closer together than this are one phrase
  blip: 0.15,    // a phrase shorter than this (a click, a cough) is not worth lowering the music for
  gap: 2,        // the music comes back only when the others are quiet for at least this long
  attack: 0.3,   // it goes down over this long, and is down when the sound begins
  hold: 0.3,     // it stays down this long after the sound ends
  release: 0.9,  // and takes this long to come back
};

const r3 = (v) => Math.round(v * 1000) / 1000;

/** How long a clip sounds on the timeline: its data-duration, or to the end of its file, or of the video. */
export function soundLength(a, duration) {
  const left = duration - a.start; const inFile = a.seconds ? a.seconds - (a.mediaStart || 0) : null;
  return Math.max(0, a.duration ?? (inFile !== null ? Math.min(inFile, left) : left));
}

/** data-duck as written: the level to fall to (0 up to 1), the default for a bare or unreadable value, null for none. */
export function duckLevel(value) {
  if (value === undefined || value === null) return null;
  const n = Number(value); if (String(value).trim() === '' || !Number.isFinite(n)) return DUCK.level;
  return n >= 0 && n < 1 ? n : null; // 1 or more would not lower anything
}

// ---- loudness of a part of a file: one RMS value per 1/rate seconds, 0..1. Kept for the run (re-measured when the file changes).
const heard = new Map(); // "file|size|mtime|from|seconds" -> Promise<Float32Array|null>
export function loudnessOf(file, from = 0, seconds = null) {
  let st; try { st = fs.statSync(file); } catch { return Promise.resolve(null); }
  const key = `${file}|${st.size}|${Math.round(st.mtimeMs)}|${r3(from)}|${seconds === null ? '' : r3(seconds)}`;
  if (heard.has(key)) return heard.get(key);
  const p = new Promise((resolve) => {
    const sr = 8000, win = sr / DUCK.rate;
    let ff; try { ff = spawn('ffmpeg', ['-v', 'error', '-ss', String(r3(from)), ...(seconds === null ? [] : ['-t', String(r3(seconds))]), '-i', file, '-vn', '-sn', '-ac', '1', '-ar', String(sr), '-f', 's16le', '-'], { stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return resolve(null); }
    const out = []; let sum = 0, n = 0, carry = null;
    ff.stdout.on('data', (chunk) => {
      const buf = carry ? Buffer.concat([carry, chunk]) : chunk; const even = buf.length - (buf.length % 2);
      for (let i = 0; i < even; i += 2) { const v = buf.readInt16LE(i) / 32768; sum += v * v; if (++n === win) { out.push(Math.sqrt(sum / win)); sum = 0; n = 0; } }
      carry = even < buf.length ? buf.subarray(even) : null;
    });
    ff.on('error', () => resolve(null));
    ff.on('close', () => { if (n > win / 4) out.push(Math.sqrt(sum / n)); resolve(out.length ? Float32Array.from(out) : null); });
  });
  heard.set(key, p); if (heard.size > 400) heard.delete(heard.keys().next().value);
  p.then((v) => { if (!v && heard.get(key) === p) heard.delete(key); }); // a file that could not be read is tried again next time
  return p;
}

/**
 * When a clip is heard: one 0/1 per 1/rate seconds of the clip. level: its loudness (already at its volume and fades).
 * Sound counts when it is above the floor and within 18 dB of the clip's own loud moments, so the hiss between two
 * sentences of a noisy recording is a pause, and a clip that is quiet all the way through is never "sound".
 */
export function heardMask(level, { floor = DUCK.floor, below = DUCK.below } = {}) {
  const sorted = Float32Array.from(level).sort(); const loud = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] : 0;
  const thr = Math.max(floor, loud * below);
  return Uint8Array.from(level, (v) => (v > thr ? 1 : 0));
}

/**
 * The stretches the ducked clip stays down for, from a 0/1 timeline (one value per 1/rate seconds): [[from, to], …].
 * Sounds close together are one phrase, a phrase that is only a blip is dropped, and phrases are joined across every
 * pause too short for the music to come back in.
 */
export function duckSpans(mask, { rate = DUCK.rate, join = DUCK.join, blip = DUCK.blip, gap = DUCK.gap } = {}) {
  const runs = []; let a = -1;
  for (let i = 0; i <= mask.length; i++) { const on = i < mask.length && mask[i]; if (on && a < 0) a = i; else if (!on && a >= 0) { runs.push([a / rate, i / rate]); a = -1; } }
  const joined = (list, within) => list.reduce((out, s) => { const last = out[out.length - 1]; if (last && s[0] - last[1] < within) last[1] = s[1]; else out.push([...s]); return out; }, []);
  return joined(joined(runs, join).filter(([s, e]) => e - s >= blip - 1e-9), gap).map(([s, e]) => [r3(s), r3(e)]);
}

/** The volume curve for those stretches: [[time, gain], …], straight lines between the points, 1 outside them. */
export function duckPoints(spans, level, { attack = DUCK.attack, hold = DUCK.hold, release = DUCK.release } = {}) {
  const pts = []; for (const [a, b] of spans) pts.push([r3(a - attack), 1], [r3(a), level], [r3(b + hold), level], [r3(b + hold + release), 1]);
  return pts;
}

/** The gain of a curve at time t. The runtime (preview) and Studio (timeline) do the same sum in the browser. */
export function gainAt(points, t) {
  if (!points?.length || t <= points[0][0]) return 1;
  for (let i = 1; i < points.length; i++) if (t < points[i][0]) { const [t0, g0] = points[i - 1], [t1, g1] = points[i]; return g0 + ((g1 - g0) * (t - t0)) / (t1 - t0 || 1); }
  return points[points.length - 1][1];
}

/**
 * The same curve as an ffmpeg expression of t, the seconds since the clip began (offset: where the clip starts on the
 * timeline). A curve of straight lines is its first value plus one bend per point, so the expression stays flat
 * however many dips there are: g0 + c1·max(t−t1,0) + c2·max(t−t2,0) + …
 */
export function duckExpr(points, offset = 0) {
  if (!points?.length) return '1';
  const slope = points.map((p, i) => (i + 1 < points.length && points[i + 1][0] > p[0] ? Math.round(((points[i + 1][1] - p[1]) / (points[i + 1][0] - p[0])) * 1e6) / 1e6 : 0));
  let expr = String(points[0][1]);
  points.forEach((p, i) => { const bend = Math.round((slope[i] - (i ? slope[i - 1] : 0)) * 1e6) / 1e6; if (!bend) return; const at = r3(p[0] - offset); expr += `${bend < 0 ? '-' : '+'}${Math.abs(bend)}*max(t${at < 0 ? '+' : '-'}${Math.abs(at)},0)`; });
  return `clip(${expr},0,1)`;
}

const isEffect = (c) => /(^|\/)assets\/sfx\//.test(String(c.src || '').replace(/\\/g, '/')); // the built-in sound effects
const nameOf = (c) => (c.id ? `#${c.id}` : `<${c.tag}> (${c.src})`);

/**
 * The volume curves of a composition's ducked clips.
 * clips: the clips that are heard (soundPlan().use: each with .file, and .seconds when known). duration: the composition's.
 * A ducked clip listens to the clips named in data-duck-under, or else to every other clip that is not ducked itself
 * and is not a built-in sound effect (a whoosh should not move the music).
 * Returns { curves: [{ clip, level, under: [clip…], spans, points }], notes: [string] }.
 */
export async function duckPlan(clips, { duration, loudness = loudnessOf } = {}) {
  const curves = [], notes = []; const rate = DUCK.rate;
  const ducked = (clips || []).filter((c) => typeof c.duck === 'number');
  if (!ducked.length) return { curves, notes };
  const n = Math.max(1, Math.ceil((Number(duration) || 0) * rate));
  const masks = new Map(); // clip -> Promise<{ at, on } | null>: where on the timeline it is heard
  const maskOf = (c) => {
    if (!masks.has(c)) masks.set(c, (async () => {
      const len = soundLength(c, duration); const vol = Math.max(0, Math.min(1, c.volume ?? 1)); if (!(len > 0) || !vol) return null;
      const lv = await loudness(c.file, c.mediaStart || 0, len); if (!lv) return null;
      const fi = Math.min(c.fadeIn || 0, len), fo = Math.min(c.fadeOut || 0, len);
      const level = Float32Array.from(lv, (v, i) => { const s = (i + 0.5) / rate; return v * vol * (fi > 0 ? Math.min(1, s / fi) : 1) * (fo > 0 ? Math.max(0, Math.min(1, (len - s) / fo)) : 1); });
      return { at: Math.round(c.start * rate), on: heardMask(level) };
    })());
    return masks.get(c);
  };
  for (const d of ducked) {
    const named = d.duckUnder?.length ? d.duckUnder : null;
    const under = clips.filter((c) => c !== d && (named ? c.id && named.includes(c.id) : typeof c.duck !== 'number' && !isEffect(c)));
    if (named) for (const id of named) if (!under.some((c) => c.id === id)) notes.push(`${nameOf(d)} is set to duck under #${id}, but no clip with sound has that id`);
    const line = new Uint8Array(n); const unread = [];
    for (const c of under) { const m = await maskOf(c); if (!m) { if (soundLength(c, duration) > 0 && (c.volume ?? 1) > 0) unread.push(nameOf(c)); continue; } for (let i = 0; i < m.on.length; i++) { const k = m.at + i; if (k >= 0 && k < n && m.on[i]) line[k] = 1; } }
    if (unread.length) notes.push(`${nameOf(d)} does not duck under ${unread.slice(0, 3).join(', ')}${unread.length > 3 ? ` and ${unread.length - 3} more` : ''}: the sound could not be measured`);
    // Only the dips that reach the clip itself are kept (a voice before the music starts moves nothing).
    const from = d.start - DUCK.release - DUCK.hold, to = d.start + soundLength(d, duration) + DUCK.attack;
    const spans = duckSpans(line).filter(([a, b]) => b > from && a < to);
    curves.push({ clip: d, level: d.duck, under, spans, points: duckPoints(spans, d.duck) });
  }
  return { curves, notes };
}
