// A reference video, studied so that agents can rebuild it as a composition (a "remake").
// The study is made once, on this computer: where the shots are, frames of each (more of them where more happens),
// and their main colours. It is kept in <project>/.analysis/reference/ (shots.json, the frames, one sheet of the
// whole film) and written out for the agents as REFERENCE.md.
// Every shot is a composition file of its own (shots/s03.html) that index.html plays in its place, so several agents
// build shots at the same time without touching each other's work. What ChopChop says to them is built here too.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { probeMedia, detectScenes, contactSheet, analyzeAudio, AS_SEEN } from './analyze.mjs';
import { encoderArgs } from './formats.mjs';
import { videoInfo } from './proxy.mjs';

export const REF_MAX_SECONDS = 5 * 60; // every shot is one run of an agent: a longer film is hours of it
export const REF_DIR = '.analysis/reference';
export const SHOTS_DIR = 'shots';
export const LOOK_FILE = `${SHOTS_DIR}/look.css`; // the colours, fonts and classes the shots share
const r2 = (n) => Math.round(n * 100) / 100;
const r3 = (n) => Math.round(n * 1000) / 1000;
const two = (n) => String(n).padStart(2, '0');
/** 75.5 → "1:15.50" */
export const clock = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`;
/** Shot 3 is "s03": the id of the clip that plays it in the film, and the name of its file. */
export const shotId = (n) => `s${two(n)}`;
/** The composition file of shot n: "shots/s03.html". */
export const shotFile = (n) => `${SHOTS_DIR}/${shotId(n)}.html`;

/**
 * How much the picture changes, `fps` times a second: [{ t, d }], where d is the mean difference (0 to 255) between
 * the picture at t and the one a sample before. 0: nothing moved. Type coming on is near 0.3, a hard cut is over 50.
 */
export function activity(file, { fps = 4, maxSeconds = REF_MAX_SECONDS + 1 } = {}) {
  const w = 160, h = 90, size = w * h;
  const r = spawnSync('ffmpeg', ['-v', 'error', '-t', String(maxSeconds), '-i', file, '-an', '-vf', `fps=${fps},scale=${w}:${h},format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 1 << 27 });
  const b = r.status === 0 ? r.stdout : null; const out = [];
  for (let i = 0; b && (i + 1) * size <= b.length; i++) {
    let sum = 0; if (i) for (let p = 0; p < size; p++) sum += Math.abs(b[i * size + p] - b[(i - 1) * size + p]);
    out.push({ t: r2(i / fps), d: r2(sum / size) });
  }
  return out;
}
// How much of a sample counts as "something happens": small changes count in part, and a flash counts as one change.
const busy = (d) => Math.min(1, d / 0.5);
// The stillest moment within `reach` seconds of t, or null when nothing is known about the picture there.
function stillNear(moves, t, reach) {
  let best = null;
  for (let i = 0; i < moves.length; i++) {
    const far = Math.abs(moves[i].t - t); if (far > reach) continue;
    const score = busy(moves[i].d) + busy(moves[i + 1]?.d ?? 0) + (0.1 * far) / (reach || 1); // still before and after, and near t
    if (!best || score < best.score) best = { t: moves[i].t, score };
  }
  return best ? best.t : null;
}

/**
 * Cut times → shots: [{ n, start, end, cut }]. cut says the shot starts at a cut (or at 0:00).
 * - a cut closer than `shortest` to the one before it, or to the end, is not a shot of its own (a flash, a glitch)
 * - a stretch with no cut that runs longer than `longest` is split into parts of about `part` seconds at most, so
 *   that no shot is a large piece of work; those parts have cut: false. With `moves` (from activity()) each split
 *   lands on the stillest moment near its place, where two agents can most easily draw the same picture
 * - more than `most` shots: the shortest joins its shorter neighbour until the list fits
 * - with `fps` (the frame rate of the remake) a shot starts on a frame: at the nearest one, written in thousandths
 *   of a second and rounded down, so that this frame is the first of the shot and not the last of the one before.
 *   Inside a shot, whose clock starts at 0, frame n is then at n / fps. A split between two frames would put every
 *   frame of the later shot half a frame off
 */
export function shotsFrom(cuts, duration, { shortest = 0.4, longest = 8, part = 6, most = 60, moves = [], fps = 0 } = {}) {
  const onFrame = (t) => (fps ? Math.floor((Math.round(t * fps) / fps) * 1000 + 1e-6) / 1000 : r2(t));
  const edges = [0];
  for (const c of [...(cuts || [])].filter((c) => Number.isFinite(c)).sort((a, b) => a - b)) if (c - edges[edges.length - 1] >= shortest && duration - c >= shortest) edges.push(onFrame(c));
  edges.push(r2(duration));
  const shots = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const a = edges[i], len = edges[i + 1] - a; const k = len > longest ? Math.ceil(len / part) : 1;
    const at = [a]; for (let j = 1; j < k; j++) { const even = a + (len * j) / k; at.push(onFrame(stillNear(moves, even, Math.min(1.5, len / k / 3)) ?? even)); }
    at.push(edges[i + 1]);
    for (let j = 0; j < k; j++) shots.push({ start: at[j], end: at[j + 1], cut: j === 0 });
  }
  const len = (s) => s.end - s.start;
  while (shots.length > most) {
    let i = 0; for (let j = 1; j < shots.length; j++) if (len(shots[j]) < len(shots[i])) i = j;
    const left = shots[i - 1], right = shots[i + 1];
    const a = !right || (left && len(left) <= len(right)) ? i - 1 : i;
    shots.splice(a, 2, { start: shots[a].start, end: shots[a + 1].end, cut: shots[a].cut });
  }
  return shots.map((s, i) => ({ n: i + 1, ...s }));
}

/** Why a file cannot be a reference, as a sentence for the person, or null. info: what probeMedia says about it. */
export function referenceProblem(info) {
  if (!info?.hasVideo || !info.duration) return 'This file has no picture ChopChop can read. A reference is a video: MP4, MOV or WebM.';
  if (info.duration > REF_MAX_SECONDS) return `This video is ${clock(info.duration)} long. A reference can be up to ${REF_MAX_SECONDS / 60} minutes, because an agent builds every shot in a run of its own. Cut out the part you want to remake and use that.`;
  return null;
}

/**
 * The moments of a shot to look at, never on a cut itself.
 * Without `moves`: a few, evenly spread. With `moves` (from activity()): more where more happens, `most` at most, so
 * that a shot full of motion is seen step by step and a still one is not looked at twelve times.
 * joinStart / joinEnd: the shot starts or ends without a cut. It then gets the frame of that very moment, which the
 * shot on the other side gets too: the picture both have to draw.
 */
export function frameTimes(start, end, { moves = [], most = 12, joinStart = false, joinEnd = false } = {}) {
  const len = end - start; const edge = Math.min(0.12, len * 0.15);
  const first = joinStart ? start : r2(start + edge), last = joinEnd ? end : r2(end - edge);
  if (len < 0.6) return [r2(start + len / 2)];
  const few = len < 1.5 ? [first, last] : len <= 3 ? [first, r2(start + len / 2), last] : [first, r2(start + len / 4), r2(start + len / 2), r2(start + (len * 3) / 4), last];
  // A sample says what happened in the `step` seconds up to its time. One that spans a cut at either end of the shot
  // is left out: a cut is not something that happens in the shot.
  const step = moves.length > 1 ? moves[1].t - moves[0].t : 0.25;
  const inside = moves.filter((m) => m.t > start + 1e-6 && m.t <= end + 1e-6 && (joinStart || m.t - step >= start - 1e-6) && (joinEnd || m.t < end - 1e-6));
  const count = Math.min(most, Math.floor(len / 0.3) + 1, 2 + Math.round(inside.reduce((a, m) => a + busy(m.d), 0)));
  if (count <= few.length) return few;
  // Equal shares of what happens (and a little of the time, so that a still stretch is not skipped altogether).
  const sums = []; let all = 0; for (const m of inside) { all += busy(m.d) + 0.15; sums.push(all); }
  const out = [first];
  for (let j = 1; j < count - 1; j++) {
    const want = (all * j) / (count - 1); const i = sums.findIndex((s) => s >= want - 1e-9);
    const from = i ? inside[i - 1].t : start, before = i ? sums[i - 1] : 0;
    const t = r2(from + ((inside[i].t - from) * (want - before)) / (sums[i] - before));
    if (t - out[out.length - 1] >= 0.1 && last - t >= 0.1) out.push(t);
  }
  out.push(last);
  return out;
}

/**
 * The main colours in raw RGB pixels: [{ hex, share }], the most common first. Near-equal colours count as one.
 * A colour under `least` of the picture is left out, unless it is a strong colour: an accent in a small mark (a dot,
 * a word, a logo) is part of the look, a speck of grey is not.
 * A group is named by the one colour most of its pixels have, not by their average: a white ground stays #ffffff
 * however many softened edges of text and shapes lie on it.
 */
export function mainColours(rgb, { most = 8, least = 0.005 } = {}) {
  const bins = new Map(); const n = Math.floor(rgb.length / 3); if (!n) return [];
  for (let i = 0; i < n; i++) {
    const R = rgb[i * 3], G = rgb[i * 3 + 1], B = rgb[i * 3 + 2]; const k = ((R >> 4) << 8) | ((G >> 4) << 4) | (B >> 4);
    let b = bins.get(k); if (!b) bins.set(k, (b = { count: 0, exact: new Map() }));
    const v = (R << 16) | (G << 8) | B; b.count++; b.exact.set(v, (b.exact.get(v) || 0) + 1);
  }
  const groups = [];
  for (const { count, exact } of [...bins.values()].sort((a, b) => b.count - a.count)) {
    let v = 0, top = 0; for (const [colour, times] of exact) if (times > top) { top = times; v = colour; }
    const c = [v >> 16, (v >> 8) & 255, v & 255];
    const near = groups.find((g) => Math.hypot(g.c[0] - c[0], g.c[1] - c[1], g.c[2] - c[2]) < 28);
    if (near) near.count += count; else groups.push({ c, count });
  }
  const hex = (v) => Math.round(v).toString(16).padStart(2, '0');
  const strong = (c) => Math.max(...c) - Math.min(...c) >= 80;
  return groups.sort((a, b) => b.count - a.count).filter((g) => g.count / n >= (strong(g.c) ? least / 10 : least)).slice(0, most).map((g) => ({ hex: `#${hex(g.c[0])}${hex(g.c[1])}${hex(g.c[2])}`, share: Math.round((g.count / n) * 1000) / 1000 }));
}
/**
 * The main colours of the picture at these times, taken together: a colour that is there for a part of a shot counts
 * too. Pixels are picked, not averaged, so a colour stays the colour it is. The picture is turned into RGB before it
 * is made small: ffmpeg's one-step "smaller and RGB" rounds roughly, and white came out as #fdfdfd.
 */
export function frameColours(file, times) {
  const parts = [];
  for (const t of [].concat(times)) {
    const r = spawnSync('ffmpeg', ['-v', 'error', '-ss', String(Math.max(0, t)), '-i', file, '-frames:v', '1', '-vf', 'format=rgb24,scale=256:144:flags=neighbor', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 22 });
    if (r.status === 0 && r.stdout?.length) parts.push(r.stdout);
  }
  return parts.length ? mainColours(Buffer.concat(parts)) : [];
}
const grab = (file, t, out) => spawnSync('ffmpeg', ['-y', '-v', 'error', '-ss', String(Math.max(0, t)), '-i', file, '-frames:v', '1', '-vf', `${AS_SEEN},scale='min(960,iw)':-2`, '-q:v', '3', out]).status === 0 && fs.existsSync(out);
// A few of a list, evenly picked: the first, the last and what lies between.
const spread = (list, n) => (list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.round((i * (list.length - 1)) / (n - 1))]));

/**
 * Study a reference video into outDir: its shots, frames of each and their colours, one sheet of the whole film,
 * and the tempo of its sound. Synchronous and slow (an ffmpeg run per frame): call it on the worker.
 * Throws with a sentence for the person when the file cannot be a reference.
 */
export function analyzeReference(file, outDir, { onLog } = {}) {
  const info = probeMedia(file); const no = referenceProblem(info); if (no) throw new Error(no);
  fs.rmSync(outDir, { recursive: true, force: true }); fs.mkdirSync(outDir, { recursive: true });
  onLog?.('finding the shots…');
  const moves = activity(file);
  const shots = shotsFrom(detectScenes(file, { maxSeconds: REF_MAX_SECONDS + 1, cap: 400 }), info.duration, { moves, fps: compositionFor(info).fps });
  const rel = (f) => `${REF_DIR}/${f}`; const name = (n, k) => `shot-${two(n)}-${k}.jpg`;
  for (const [i, s] of shots.entries()) {
    onLog?.(`looking at shot ${s.n} of ${shots.length}…`);
    const next = shots[i + 1]; const joinEnd = !!next && !next.cut;
    const times = frameTimes(s.start, s.end, { moves, joinStart: !s.cut && s.n > 1, joinEnd });
    s.frames = [];
    times.forEach((t, k) => {
      // The frame of a join is one file, listed by both shots: the first frame of the later one.
      const f = joinEnd && k === times.length - 1 ? name(next.n, 1) : name(s.n, k + 1);
      if (grab(file, t, path.join(outDir, f))) s.frames.push({ t, file: rel(f) });
    });
    s.colours = frameColours(file, spread(times, 4));
  }
  // One frame of every shot on one sheet: the whole film at a glance.
  const mids = shots.map((s) => s.frames[Math.floor(s.frames.length / 2)]).filter(Boolean);
  const cols = Math.min(6, Math.max(2, Math.ceil(Math.sqrt(mids.length))));
  const sheet = mids.length && contactSheet(mids.map((f) => path.join(outDir, path.basename(f.file))), path.join(outDir, 'sheet.jpg'), cols) ? { file: rel('sheet.jpg'), cols, times: mids.map((f) => f.t) } : null;
  const sound = info.hasAudio ? analyzeAudio(file) : null;
  const turned = !!videoInfo(file)?.sideways; // a phone video filmed upright is stored lying down
  return {
    version: 2, duration: r2(info.duration), width: turned ? info.height : info.width, height: turned ? info.width : info.height, fps: info.fps, hasAudio: !!info.hasAudio,
    shots, sheet, tempo: sound && sound.confidence >= 0.15 ? { bpm: sound.bpm, firstBeat: sound.offset } : null,
  };
}

/** The size and frame rate of the composition that remakes a reference: its own, even, and at a rate a render can afford. */
export function compositionFor(ref) {
  const even = (n) => Math.max(2, Math.round(n) - (Math.round(n) % 2));
  const f = Math.round(ref.fps || 30);
  return { width: even(ref.width || 1280), height: even(ref.height || 720), fps: [24, 25, 30].includes(f) ? f : f === 50 ? 25 : 30, duration: ref.duration };
}

const colourLine = (s) => (s.colours?.length ? s.colours.map((c) => `${c.hex} ${c.share < 0.005 ? 'under 1' : Math.round(c.share * 100)}%`).join(', ') : 'not read');
const frameLine = (s) => s.frames.map((f) => `\`${f.file}\` (${clock(f.t)})`).join(', ');
const goesOn = (ref, n) => n > 1 && !ref.shots[n - 1].cut; // shot n starts without a cut
const list = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`);

/**
 * The reference as Review plays it, next to the renders: its frames, put through the encoder a render goes through.
 *
 * A video file says how its numbers are to be read: with which matrix, in which range, on which curve. A player
 * follows that, and not every player the same way. A Mac shows a file labelled BT.709 (most videos are) lighter
 * than the same numbers in a file that does not say, which is what a render is. So a remake with exactly the colours
 * of its reference looked darker than the reference beside it: #152233 against #14263e on the same screen. Written
 * the way a render is written, from the same kind of frames by the same encoder, the two files say the same and are
 * read alike, whatever the computer and whatever ffmpeg is installed. The reference then shows the numbers the agents
 * were given, which are the ones the remake is built from.
 *
 * The frames are JPEGs, as a render's are, at a steady rate (a phone's video is not), and the sound is the file's
 * own: as it is where an MP4 can hold it (acodec 'aac'), else as AAC. fps: the rate of the reference. Resolves to
 * true when `out` is written; .stop() gives it up.
 */
export function referenceCopy(file, out, { fps = 30, acodec = null, onLog } = {}) {
  const rate = String(fps > 0 && fps <= 60 ? fps : 30);
  const enc = encoderArgs('mp4-h264', { quality: 'looks', preset: 'veryfast', crf: 16 });
  let stop = () => {};
  const done = new Promise((resolve) => {
    let from; let to; let ended = false; let errText = '';
    const end = (ok, quiet = false) => { if (ended) return; ended = true; if (!ok) { for (const p of [from, to]) { try { p?.kill('SIGKILL'); } catch {} } fs.rmSync(out, { force: true }); if (!quiet) onLog?.(`the copy of the reference for Review was not made${errText.trim() ? `: ${errText.trim().split('\n').at(-1)}` : ''}`); } resolve(ok); };
    stop = () => end(false, true);
    try {
      from = spawn('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:v:0', '-an', '-vf', `fps=${rate}:start_time=0,crop=trunc(iw/2)*2:trunc(ih/2)*2:0:0,${AS_SEEN},format=yuvj420p`, '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '2', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] });
      to = spawn('ffmpeg', ['-y', '-v', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', rate, '-i', 'pipe:0', '-i', file, '-map', '0:v:0', '-map', '1:a:0?', ...enc.args, ...(acodec === 'aac' ? ['-c:a', 'copy'] : enc.audioArgs), out], { stdio: ['pipe', 'ignore', 'pipe'] });
    } catch (e) { errText = e.message; return end(false); }
    // One of the two stopping early breaks the pipe between them: that must end this copy, not the server.
    from.stdout.on('error', () => {}); to.stdin.on('error', () => {});
    for (const p of [from, to]) { p.stderr.on('data', (d) => { errText = (errText + d).slice(-2000); }); p.on('error', (e) => { errText = e.message; end(false); }); }
    from.stdout.pipe(to.stdin);
    // Both have to end well: the one that reads the reference can fail halfway, and the other would still write a file.
    const codes = {}; const closed = (who) => (code) => { codes[who] = code; if (code !== 0) return end(false); if (codes.from === 0 && codes.to === 0) end(fs.existsSync(out) && fs.statSync(out).size > 0); };
    from.on('close', closed('from')); to.on('close', closed('to'));
  });
  done.stop = stop;
  return done;
}

/** REFERENCE.md: the study, for the agents and for the person. */
export function referenceText(ref) {
  const lines = [`# Reference video: ${ref.name || path.basename(ref.file || 'reference')}`, ''];
  lines.push(`This project remakes this video as a composition. The file is \`${ref.file}\`: ${clock(ref.duration)} long, ${ref.width}×${ref.height}, ${ref.fps || '?'} fps, ${ref.hasAudio ? 'with sound' : 'silent'}, ${ref.shots.length} shot${ref.shots.length === 1 ? '' : 's'}.`);
  lines.push(`Every shot is a composition file of its own in \`${SHOTS_DIR}/\`, and \`index.html\` plays them one after another. They share \`${LOOK_FILE}\`: the film's colours, fonts and classes.`);
  if (ref.sound) lines.push(`Its sound is in index.html already, as the clip \`#ref-sound\` (\`${ref.sound}\`).`);
  if (ref.tempo) lines.push(`Tempo of the sound: ${ref.tempo.bpm} BPM, first beat at ${ref.tempo.firstBeat} s.`);
  lines.push(`Frames of every shot are in \`${REF_DIR}/\` (open them with Read to see the shot), more of them where more happens.${ref.sheet ? ` \`${ref.sheet.file}\` shows one frame of each shot, left to right and top to bottom, ${ref.sheet.cols} in a row.` : ''} Times here are times in the film. Colours are read from a few moments of the shot and are close, not exact.`);
  if (ref.notes) lines.push('', `What the person wants different from the reference: ${ref.notes}`);
  for (const s of ref.shots) {
    lines.push('', `## Shot ${s.n} · ${clock(s.start)} to ${clock(s.end)} (${r2(s.end - s.start)} s)`);
    lines.push(`- File: \`${shotFile(s.n)}\`, played in index.html by the clip \`#${shotId(s.n)}\` from ${s.start} s to ${s.end} s`);
    lines.push(`- Starts ${s.n === 1 ? 'the film' : s.cut ? 'with a cut' : `without a cut: the picture of shot ${s.n - 1} goes on`}`);
    lines.push(`- Frames: ${frameLine(s)}`);
    lines.push(`- Colours, the most first: ${colourLine(s)}`);
  }
  return lines.join('\n') + '\n';
}
export function writeReference(projectDir, ref) {
  const dir = path.join(projectDir, REF_DIR); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'shots.json'), JSON.stringify(ref, null, 2));
  fs.writeFileSync(path.join(projectDir, 'REFERENCE.md'), referenceText(ref));
}
export function loadReference(projectDir) {
  try { const r = JSON.parse(fs.readFileSync(path.join(projectDir, REF_DIR, 'shots.json'), 'utf8')); return Array.isArray(r.shots) && r.shots.length ? r : null; } catch { return null; }
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
/**
 * The film of a remake: the reference's size and length, its sound as one clip, and one clip per shot that plays
 * the shot's own file. Nothing is drawn here.
 */
export function blankRemake({ title, id, width, height, fps, duration, sound = null, shots = [] }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<style>
  html, body { margin: 0; background: #000; }
  #stage { position: relative; width: ${width}px; height: ${height}px; overflow: hidden; background: #000; }
  .clip { position: absolute; }
  .shot { left: 0; top: 0; width: 100%; height: 100%; } /* a shot of the remake: its file is in ${SHOTS_DIR}/ */
</style>
</head>
<body>
<div id="stage" data-composition-id="${esc(id)}" data-duration="${duration}" data-width="${width}" data-height="${height}" data-fps="${fps}">
${sound ? `  <audio id="ref-sound" src="${esc(sound)}" data-start="0" data-duration="${duration}" data-track-index="0"></audio>\n` : ''}${shots.map((s) => `  <div id="${shotId(s.n)}" class="clip shot" data-composition-id="${shotId(s.n)}" data-composition-src="${shotFile(s.n)}" data-start="${s.start}" data-duration="${r3(s.end - s.start)}" data-track-index="1"></div>\n`).join('')}</div>
</body>
</html>
`;
}
/** The file of one shot before anyone has built it: a stage of the film's size and the shot's length, with nothing on it. */
export function blankShot({ n, width, height, fps, duration }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Shot ${n}</title>
<link rel="stylesheet" href="${path.basename(LOOK_FILE)}">
<style>
  html, body { margin: 0; background: transparent; }
  #stage { position: relative; width: ${width}px; height: ${height}px; overflow: hidden; }
  .clip { position: absolute; }
</style>
</head>
<body>
<div id="stage" data-composition-id="${shotId(n)}" data-duration="${duration}" data-width="${width}" data-height="${height}" data-fps="${fps}">
</div>
</body>
</html>
`;
}
export const BLANK_LOOK = `/* The look the shots of this remake share: colours, fonts, and classes for what comes back in several shots. */\n:root {\n}\n`;
/** Has an agent put something on the stage of this shot's file? */
export function shotIsBuilt(projectDir, n) {
  try { return /\sdata-start\s*=/.test(fs.readFileSync(path.join(projectDir, shotFile(n)), 'utf8')); } catch { return false; }
}
/** Write what a remake starts from into the project: index.html, an empty file per shot, and an empty look. */
export function writeRemake(projectDir, ref, { title, id }) {
  const c = compositionFor(ref);
  fs.mkdirSync(path.join(projectDir, SHOTS_DIR), { recursive: true });
  fs.writeFileSync(path.join(projectDir, LOOK_FILE), BLANK_LOOK);
  for (const s of ref.shots) fs.writeFileSync(path.join(projectDir, shotFile(s.n)), blankShot({ n: s.n, ...c, duration: r3(s.end - s.start) }));
  fs.writeFileSync(path.join(projectDir, 'index.html'), blankRemake({ title, id, ...c, sound: ref.sound || null, shots: ref.shots }));
}

// ---- what ChopChop says to the agents. Every message stands alone: each step is a conversation of its own, so a
// long film does not fill an agent's memory, shots can be built side by side, and a remake that was stopped goes on
// with whatever is left.
const wanted = (notes, where = 'where this shot shows it') => (notes ? `What the person wants different from the reference (apply it ${where}): ${notes}` : null);
const join = (lines) => lines.filter((l) => l !== null).join('\n');
const see = (kind, one = true) => (kind === 'codex' ? (one ? 'attached' : 'they are attached to this message, in order') : one ? 'open it with Read' : 'open each one with the Read tool, in order');
// A picture of a composition as it is now, to set next to a frame of the reference. entry: a shot's file, or none
// for the whole film.
const snap = (frameUrl, t, out, entry = null) => `curl -s -o ${out} "${frameUrl}?${entry ? `entry=${entry}&` : ''}t=${t}&w=960"`;

/** The first step: the look every shot shares, written before the shots are built side by side. */
export function lookPrompt(ref, { notes = '', kind = 'claude' } = {}) {
  const total = ref.shots.length; const c = compositionFor(ref);
  return join([
    'Remake: set the look of the film.',
    '',
    `This project rebuilds the reference video \`${ref.file}\` as a composition. Follow "Remaking a reference video" in your instructions. ${total === 1 ? `Its one shot is a file of its own (\`${shotFile(1)}\`), built in the next step.` : `Each of its ${total} shots is a file of its own (\`${shotFile(1)}\` to \`${shotFile(total)}\`). Several agents build them at the same time, and each sees only its own shot.`} Before that, write down what the shots share, so that the film comes out as one:`,
    '',
    ref.sheet ? `1. Look at \`${ref.sheet.file}\` (${see(kind)}): one frame of each shot, in order. REFERENCE.md lists more frames of every shot: open those where the sheet is too small to read a colour, a font or a size.` : '1. REFERENCE.md lists frames of every shot: open a few from the start, the middle and the end of the film.',
    `2. Write \`${LOOK_FILE}\`. Every shot loads it. Put in it:`,
    '   - the colours of the film as variables on `:root` (`--ref-bg`, `--ref-ink`, `--ref-accent`, and a named one for every further colour that comes back), read from the frames;',
    '   - its fonts as `--ref-font` (and `--ref-font-2` when there are two): the Google Font or system font closest to what the frames show. A font that is not on every computer is loaded from a file: download it into `assets/` (names that start with `font-`) and load it with `@font-face` and `url("../assets/font-….woff2")`, not with a link to a website. Then every shot, the preview and the render show the same letters, with or without a connection. If the download fails, choose a system font and say so;',
    `   - a class for each thing that comes back in several shots and has to look the same in all of them (a caption, a label in a corner, a title, a logo), with sizes and places in pixels for a stage of ${c.width}×${c.height}.`,
    `3. Build no shot: leave index.html and the files \`${SHOTS_DIR}/s….html\` as they are.`,
    '',
    wanted(notes, 'where it is about the look'),
    notes ? '' : null,
    'Reply in a few lines: the colours, the fonts you chose and the classes, so that the person can read what the look is.',
  ]);
}

/**
 * The message for one shot.
 * - again: the shot's file has something in it already (a run that was cut short)
 * - frameUrl: where a picture of a composition at a time can be fetched (null: no renderer on this computer)
 * - alone: no other agent is working at the same time
 */
export function shotPrompt(ref, n, { notes = '', kind = 'claude', again = false, frameUrl = null, alone = false } = {}) {
  const s = ref.shots[n - 1]; const total = ref.shots.length; const file = shotFile(n); const len = r3(s.end - s.start);
  const c = compositionFor(ref); const local = (t) => r2(Math.max(0, Math.min(len, t - s.start)));
  const next = ref.shots[n]; const mid = s.frames[Math.floor(s.frames.length / 2)];
  const firstFrame = s.frames[0], lastFrame = s.frames.at(-1);
  return join([
    `Remake: build shot ${n} of ${total}.`,
    '',
    `This project rebuilds the reference video \`${ref.file}\` as a composition. Follow "Remaking a reference video" in your instructions. Every shot is a composition file of its own${alone || total === 1 ? '' : ', and other agents are building the other shots right now'}. Yours is \`${file}\`: change that file and nothing else${total === 1 ? '' : ' (files you make for it go in `assets/`, with names that start with `' + shotId(n) + '-`)'}.`,
    '',
    `- The file is there with an empty stage, ${c.width}×${c.height} and ${len} s long. Time in it starts at 0, and the film has ${c.fps} frames a second: frame k of the shot is at k/${c.fps} s. In the film the shot runs from ${clock(s.start)} to ${clock(s.end)} (second ${s.start} to ${s.end}); index.html plays it there already.`,
    n === 1 ? '- It starts the film.' : s.cut ? '- It starts with a cut.'
      : `- It starts without a cut: the picture of shot ${n - 1} goes on. Another agent builds that shot from the same frame${firstFrame ? ` (\`${firstFrame.file}\`)` : ''}, so at 0 s draw exactly that frame: every piece in it, at its place and size. Nothing fades or pops in at 0 that is in the frame already.`,
    !next ? '- It ends the film.' : next.cut ? '- It ends with a cut.'
      : `- It ends without a cut: at ${len} s shot ${n + 1} takes over${lastFrame ? ` with the picture in \`${lastFrame.file}\`` : ''}, built by another agent from that same frame. Arrive at exactly that picture: every piece at the place and size it has there, so that nothing jumps when the next shot takes over.`,
    `- Frames of it, with their time in the shot (${see(kind, false)}): ${s.frames.map((f) => `\`${f.file}\` (${local(f.t)} s)`).join(', ')}`,
    `- Every frame of the shot, numbered the way the shot counts them (file 012 is frame 12, at 12/${c.fps} s): \`ffmpeg -v error -y -ss ${s.start} -t ${len} -i ${ref.file} -vf fps=${c.fps},${AS_SEEN} -q:v 2 -start_number 0 ${REF_DIR}/${shotId(n)}-f%03d.jpg\` (\`${AS_SEEN}\` keeps the colours right). Use it wherever the frames above leave you guessing how something moved, and time what you build by these numbers.`,
    `- One moment at full size, or a part of it: \`ffmpeg -v error -y -ss <second in the film> -i ${ref.file} -frames:v 1 ${REF_DIR}/${shotId(n)}-look.png\` (second in the film = ${s.start} + time in the shot; \`-vf crop=w:h:x:y\` cuts out a part).`,
    `- Colours in it, the most first (close, not exact): ${colourLine(s)}`,
    `- The look: the file loads \`${LOOK_FILE}\`, which holds the film's colours, fonts and shared classes. Read it first and use what it has; what only this shot needs goes in the shot's own \`<style>\`. Do not change look.css.`,
    again ? `- \`${file}\` has clips in it already, from a run that was cut short. Check them against the frames: finish or replace them.` : null,
    frameUrl && mid ? `- Check before you reply: \`${snap(frameUrl, local(mid.t), `${REF_DIR}/check-${two(n)}.jpg`, file)}\` saves a picture of your shot at ${local(mid.t)} s (any \`t\` works). ${kind === 'codex' ? 'Look at it' : 'Open it with Read'} next to \`${mid.file}\`, and do the same for ${!next || next.cut ? 'one more moment' : 'the last frame'}${goesOn(ref, n) ? ' and for 0 s' : ''}. Correct what is clearly off: a place, a size, a colour, a missing piece. One round of corrections; small differences stay.` : null,
    '',
    wanted(notes),
    notes ? '' : null,
    'Reply in one line: what the shot shows and how you built it. If you placed a part of the reference file as footage, say so.',
  ]);
}

/**
 * The last step: one look over the whole film.
 * - empty: shots whose file has nothing on its stage
 * - sheet: a picture of the remake laid out like the reference's sheet (null: none could be made)
 */
export function finishPrompt(ref, { notes = '', kind = 'claude', empty = [], frameUrl = null, sheet = null } = {}) {
  const total = ref.shots.length; const joins = ref.shots.filter((s) => goesOn(ref, s.n));
  const steps = [
    ref.sheet && sheet ? `Compare \`${sheet}\` (the remake) with \`${ref.sheet.file}\` (the reference)${kind === 'codex' ? ', both attached' : ': open both with Read'}. Each shows one frame of every shot at the same moment, in order, ${ref.sheet.cols} in a row. Where a shot clearly does not match (other text, a missing piece, other colours, another size or place), open its frames from REFERENCE.md and correct its file.`
      : ref.sheet ? `Look at \`${ref.sheet.file}\` (${see(kind)}): one frame of each shot, in order. Where a shot's file clearly does not match its frame (other text, a missing piece, other colours), correct it.` : null,
    empty.length ? `Nothing is on the stage of shot${empty.length === 1 ? '' : 's'} ${list(empty)} (${list(empty.map((n) => `\`${shotFile(n)}\``))}). Build ${empty.length === 1 ? 'it' : 'them'} now, from ${empty.length === 1 ? 'its' : 'their'} frames in REFERENCE.md.` : null,
    joins.length ? `Shot${joins.length === 1 ? '' : 's'} ${list(joins.map((s) => s.n))} start${joins.length === 1 ? 's' : ''} without a cut (at second ${list(joins.map((s) => s.start))} of the film), and the shot before was built by someone else. Nothing may jump there.${frameUrl ? ` Take a picture of the film one frame before each of those moments (${r3(1 / compositionFor(ref).fps)} s earlier) and one at the moment itself, and compare the two: no more may change between them than in any other frame of that motion.` : ` Read how the shot before ends and how this one starts.`} Where something jumps, correct the start of the later shot so that it begins on the picture the earlier one ends on.` : null,
    `The look is one film: the same thing has the same colour, font and size in every shot. Where a shot has its own copy of something \`${LOOK_FILE}\` defines, make it use the shared one.`,
    `Leave index.html as it is: the shots sit at the times REFERENCE.md gives, and the stage's data-duration stays ${ref.duration}.`,
  ].filter(Boolean);
  return join([
    `Remake: all ${total} shots are built. Check the film as a whole.`,
    '',
    `index.html plays the shots one after another. Each is a file of its own (\`${shotFile(1)}\`${total > 1 ? ` to \`${shotFile(total)}\`` : ''})${total > 1 ? ', built by an agent that saw only its own shot' : ''}. Make them one film, and change only what is wrong:`,
    '',
    ...steps.map((s, i) => `${i + 1}. ${s}`),
    frameUrl ? `\nA picture of the film at a second: \`${snap(frameUrl, '<second in the film>', `${REF_DIR}/check.jpg`)}\`. Of one shot alone: add \`entry=${SHOTS_DIR}/sNN.html&\` before \`t=\`, and count the seconds from the start of that shot.` : null,
    '',
    wanted(notes, 'wherever the film shows it'),
    notes ? '' : null,
    'Reply with what you corrected (or "nothing to correct"), then after a line that says exactly `Details:` list what could not be rebuilt: parts of the reference placed as footage (which shots), fonts you had to guess, anything you left out.',
  ]);
}
