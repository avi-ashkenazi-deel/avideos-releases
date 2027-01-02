// A reference video, studied so that the agent can rebuild it as a composition one shot at a time (a "remake").
// The study is made once, on this computer: where the shots are, a few frames of each, and their main colours.
// It is kept in <project>/.analysis/reference/ (shots.json, the frames, one sheet of the whole film) and written
// out for the agent as REFERENCE.md. The prompts ChopChop sends for each shot are built here too.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { probeMedia, detectScenes, contactSheet, analyzeAudio } from './analyze.mjs';
import { videoInfo } from './proxy.mjs';

export const REF_MAX_SECONDS = 5 * 60; // every shot is one run of the agent: a longer film is hours of it
export const REF_DIR = '.analysis/reference';
const r2 = (n) => Math.round(n * 100) / 100;
/** 75.5 → "1:15.50" */
export const clock = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`;
/** The start of the id of every clip that belongs to shot n: "s03-". */
export const shotTag = (n) => `s${String(n).padStart(2, '0')}-`;

/**
 * Cut times → shots: [{ n, start, end, cut }]. cut says the shot starts at a cut (or at 0:00).
 * - a cut closer than `shortest` to the one before it, or to the end, is not a shot of its own (a flash, a glitch)
 * - a stretch with no cut that runs longer than `longest` is split into equal parts of at most `part` seconds, so
 *   that no step of the remake is large; those parts have cut: false
 * - more than `most` shots: the shortest joins its shorter neighbour until the list fits
 */
export function shotsFrom(cuts, duration, { shortest = 0.4, longest = 8, part = 6, most = 60 } = {}) {
  const edges = [0];
  for (const c of [...(cuts || [])].filter((c) => Number.isFinite(c)).sort((a, b) => a - b)) if (c - edges[edges.length - 1] >= shortest && duration - c >= shortest) edges.push(r2(c));
  edges.push(r2(duration));
  const shots = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const a = edges[i], len = edges[i + 1] - a; const k = len > longest ? Math.ceil(len / part) : 1;
    for (let j = 0; j < k; j++) shots.push({ start: r2(a + (len * j) / k), end: r2(a + (len * (j + 1)) / k), cut: j === 0 });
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
  if (info.duration > REF_MAX_SECONDS) return `This video is ${clock(info.duration)} long. A reference can be up to ${REF_MAX_SECONDS / 60} minutes, because the agent builds every shot in a run of its own. Cut out the part you want to remake and use that.`;
  return null;
}

/** The moments of a shot to look at: more of them the longer it runs, never on the cut itself. */
export function frameTimes(start, end) {
  const len = end - start; const edge = Math.min(0.12, len * 0.15);
  if (len < 0.6) return [r2(start + len / 2)];
  if (len < 1.5) return [r2(start + edge), r2(end - edge)];
  if (len <= 3) return [r2(start + edge), r2(start + len / 2), r2(end - edge)];
  return [r2(start + edge), r2(start + len / 4), r2(start + len / 2), r2(start + (len * 3) / 4), r2(end - edge)];
}

/** The main colours in raw RGB pixels: [{ hex, share }], the most common first. Near-equal colours count as one. */
export function mainColours(rgb, { most = 6, least = 0.005 } = {}) {
  const bins = new Map(); const n = Math.floor(rgb.length / 3); if (!n) return [];
  for (let i = 0; i < n; i++) {
    const R = rgb[i * 3], G = rgb[i * 3 + 1], B = rgb[i * 3 + 2]; const k = ((R >> 4) << 8) | ((G >> 4) << 4) | (B >> 4);
    const b = bins.get(k) || [0, 0, 0, 0]; b[0]++; b[1] += R; b[2] += G; b[3] += B; bins.set(k, b);
  }
  const groups = [];
  for (const [count, R, G, B] of [...bins.values()].sort((a, b) => b[0] - a[0])) {
    const c = [R / count, G / count, B / count];
    const near = groups.find((g) => Math.hypot(g.c[0] - c[0], g.c[1] - c[1], g.c[2] - c[2]) < 28);
    if (near) near.count += count; else groups.push({ c, count });
  }
  const hex = (v) => Math.round(v).toString(16).padStart(2, '0');
  return groups.sort((a, b) => b.count - a.count).filter((g) => g.count / n >= least).slice(0, most).map((g) => ({ hex: `#${hex(g.c[0])}${hex(g.c[1])}${hex(g.c[2])}`, share: r2(g.count / n) }));
}
/** The main colours of the picture at time t. Pixels are picked, not averaged, so a colour stays the colour it is. */
export function frameColours(file, t) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-ss', String(Math.max(0, t)), '-i', file, '-frames:v', '1', '-vf', 'scale=256:144:flags=neighbor,format=rgb24', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 22 });
  return r.status === 0 && r.stdout?.length ? mainColours(r.stdout) : [];
}
const grab = (file, t, out) => spawnSync('ffmpeg', ['-y', '-v', 'error', '-ss', String(Math.max(0, t)), '-i', file, '-frames:v', '1', '-vf', "scale='min(960,iw)':-2", '-q:v', '3', out]).status === 0 && fs.existsSync(out);

/**
 * Study a reference video into outDir: its shots, frames of each and their colours, one sheet of the whole film,
 * and the tempo of its sound. Synchronous and slow (an ffmpeg run per frame): call it on the worker.
 * Throws with a sentence for the person when the file cannot be a reference.
 */
export function analyzeReference(file, outDir, { onLog } = {}) {
  const info = probeMedia(file); const no = referenceProblem(info); if (no) throw new Error(no);
  fs.rmSync(outDir, { recursive: true, force: true }); fs.mkdirSync(outDir, { recursive: true });
  onLog?.('finding the shots…');
  const shots = shotsFrom(detectScenes(file, { maxSeconds: REF_MAX_SECONDS + 1, cap: 400 }), info.duration);
  const rel = (f) => `${REF_DIR}/${f}`;
  for (const s of shots) {
    onLog?.(`looking at shot ${s.n} of ${shots.length}…`);
    s.frames = [];
    frameTimes(s.start, s.end).forEach((t, i) => { const f = `shot-${String(s.n).padStart(2, '0')}-${i + 1}.jpg`; if (grab(file, t, path.join(outDir, f))) s.frames.push({ t, file: rel(f) }); });
    s.colours = frameColours(file, (s.start + s.end) / 2);
  }
  // One frame of every shot on one sheet: the whole film at a glance.
  const mids = shots.map((s) => s.frames[Math.floor(s.frames.length / 2)]).filter(Boolean).map((f) => path.join(outDir, path.basename(f.file)));
  const cols = Math.min(6, Math.max(2, Math.ceil(Math.sqrt(mids.length))));
  const sheet = mids.length && contactSheet(mids, path.join(outDir, 'sheet.jpg'), cols) ? { file: rel('sheet.jpg'), cols } : null;
  const sound = info.hasAudio ? analyzeAudio(file) : null;
  const turned = !!videoInfo(file)?.sideways; // a phone video filmed upright is stored lying down
  return {
    version: 1, duration: r2(info.duration), width: turned ? info.height : info.width, height: turned ? info.width : info.height, fps: info.fps, hasAudio: !!info.hasAudio,
    shots, sheet, tempo: sound && sound.confidence >= 0.15 ? { bpm: sound.bpm, firstBeat: sound.offset } : null,
  };
}

/** The size and frame rate of the composition that remakes a reference: its own, even, and at a rate a render can afford. */
export function compositionFor(ref) {
  const even = (n) => Math.max(2, Math.round(n) - (Math.round(n) % 2));
  const f = Math.round(ref.fps || 30);
  return { width: even(ref.width || 1280), height: even(ref.height || 720), fps: [24, 25, 30].includes(f) ? f : f === 50 ? 25 : 30, duration: ref.duration };
}

const colourLine = (s) => (s.colours?.length ? s.colours.map((c) => `${c.hex} ${Math.round(c.share * 100)}%`).join(', ') : 'not read');
const frameLine = (s) => s.frames.map((f) => `\`${f.file}\` (${clock(f.t)})`).join(', ');

/** REFERENCE.md: the study, for the agent and for the person. */
export function referenceText(ref) {
  const lines = [`# Reference video: ${ref.name || path.basename(ref.file || 'reference')}`, ''];
  lines.push(`This project remakes this video as a composition, shot by shot. The file is \`${ref.file}\`: ${clock(ref.duration)} long, ${ref.width}×${ref.height}, ${ref.fps || '?'} fps, ${ref.hasAudio ? 'with sound' : 'silent'}, ${ref.shots.length} shot${ref.shots.length === 1 ? '' : 's'}.`);
  if (ref.sound) lines.push(`Its sound is in the composition already, as the clip \`#ref-sound\` (\`${ref.sound}\`).`);
  if (ref.tempo) lines.push(`Tempo of the sound: ${ref.tempo.bpm} BPM, first beat at ${ref.tempo.firstBeat} s.`);
  lines.push(`Frames of every shot are in \`${REF_DIR}/\` (open them with Read to see the shot).${ref.sheet ? ` \`${ref.sheet.file}\` shows one frame of each shot, left to right and top to bottom, ${ref.sheet.cols} in a row.` : ''} Colours are read from the middle of the shot and are close, not exact.`);
  if (ref.notes) lines.push('', `What the person wants different from the reference: ${ref.notes}`);
  for (const s of ref.shots) {
    lines.push('', `## Shot ${s.n} · ${clock(s.start)} to ${clock(s.end)} (${r2(s.end - s.start)} s)`);
    lines.push(`- Starts ${s.n === 1 ? 'the film' : s.cut ? 'with a cut' : `without a cut: the scene of shot ${s.n - 1} goes on`}`);
    lines.push(`- In seconds: start ${s.start}, end ${s.end}. ${s.n > 1 && !s.cut ? `New clips of this part start with \`${shotTag(s.n)}\`` : `Clip ids start with \`${shotTag(s.n)}\``}`);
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

/** The composition a remake starts from: the reference's size and length, its sound as one clip, and nothing drawn yet. */
export function blankRemake({ title, id, width, height, fps, duration, sound = null }) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<link rel="stylesheet" href="brand.css">
<link rel="stylesheet" href="dugma-motion.css">
<style>
  html, body { margin: 0; background: #000; }
  #stage { position: relative; width: ${width}px; height: ${height}px; overflow: hidden; background: #000; }
  .clip { position: absolute; }
</style>
</head>
<body>
<div id="stage" data-composition-id="${esc(id)}" data-duration="${duration}" data-width="${width}" data-height="${height}" data-fps="${fps}">
${sound ? `  <audio id="ref-sound" src="${esc(sound)}" data-start="0" data-duration="${duration}"></audio>\n` : ''}</div>
</body>
</html>
`;
}

// ---- what ChopChop says to the agent. Every message stands alone: each shot is a conversation of its own, so a
// long film does not fill the agent's memory, and a remake that was stopped goes on from any shot.
const seeFrames = (kind) => (kind === 'codex' ? 'they are attached to this message, in order' : 'open each one with the Read tool, in order');
const wanted = (notes) => (notes ? `What the person wants different from the reference (apply it where this shot shows it): ${notes}` : null);
const join = (lines) => lines.filter((l) => l !== null).join('\n');

// A picture of the composition as it is now, for the agent to set next to a frame of the reference.
const lookAt = (kind) => (kind === 'codex' ? 'look at it' : 'open it with Read');
const snap = (frameUrl, t, out) => `curl -s -o ${out} "${frameUrl}?t=${t}&w=960"`;

/**
 * The message for one shot.
 * - again: clips of this shot are in the file already (a run that was cut short)
 * - frameUrl: where a picture of the composition at a time can be fetched (null: no renderer on this computer)
 */
export function shotPrompt(ref, n, { notes = '', kind = 'claude', again = false, frameUrl = null } = {}) {
  const s = ref.shots[n - 1]; const total = ref.shots.length; const tag = shotTag(n); const len = r2(s.end - s.start);
  const before = n > 1 ? ref.shots[n - 2] : null; const goesOn = n > 1 && !s.cut;
  const mid = s.frames[Math.floor(s.frames.length / 2)];
  return join([
    `Remake: build shot ${n} of ${total}.`,
    '',
    `This project rebuilds the reference video \`${ref.file}\` as a composition, one shot at a time. Follow "Remaking a reference video" in your instructions. REFERENCE.md lists every shot. Build only this one now:`,
    '',
    `- Time: ${clock(s.start)} to ${clock(s.end)}. In seconds: data-start ${s.start}, length ${len}, so its clips end at ${s.end}.`,
    n === 1 ? '- It starts the film.' : s.cut ? `- It starts with a cut from shot ${n - 1}.`
      : `- It starts without a cut: the scene of shot ${n - 1} goes on. Do not draw the scene again. Lengthen the clips of that scene so that they end at ${s.end}, and add to them what happens in these frames.`,
    `- Frames of it (${seeFrames(kind)}): ${frameLine(s)}`,
    `- Colours in it, the most first (close, not exact): ${colourLine(s)}`,
    goesOn ? `- Clip ids: only something that is new in this part, and that a person would move on its own, gets a clip of its own. Its id starts with \`${tag}\`.` : `- Clip ids: every clip of this shot starts with \`${tag}\`.`,
    n === 1 ? `- This is the first shot: set the film's colours and fonts as CSS variables on #stage here, for the shots that follow.` : `- Read index.html first: use the colours, fonts and classes the ${n - 1 === 1 ? 'shot' : `${n - 1} shots`} before this one defined${before && !goesOn ? `, and look at how shot ${n - 1} ends (${clock(before.end)})` : ''}.`,
    again ? `- Clips that start with \`${tag}\` are in the file already, from a run that was cut short. Check them against the frames: finish or replace them. Do not add the shot a second time.` : null,
    frameUrl && mid ? `- Check once before you reply: \`${snap(frameUrl, mid.t, `${REF_DIR}/check-${String(n).padStart(2, '0')}.jpg`)}\` saves a picture of the composition at ${mid.t} s. ${lookAt(kind)[0].toUpperCase() + lookAt(kind).slice(1)} next to \`${mid.file}\` and correct what is clearly off: a place, a size, a colour, a missing piece. One check and one round of corrections; small differences stay.` : null,
    '',
    wanted(notes),
    notes ? '' : null,
    'Reply in one line: what the shot shows and the clips you made or lengthened. If you placed a part of the reference file as footage, say which clip.',
  ]);
}

/** The last step: one look over the whole film. missing: shots with nothing on screen for most of their time. */
export function finishPrompt(ref, { notes = '', kind = 'claude', missing = [], frameUrl = null } = {}) {
  const total = ref.shots.length; const one = missing.length === 1;
  return join([
    `Remake: all ${total} shots are built. Check the film as a whole.`,
    '',
    `1. Read index.html from top to bottom. Every shot's clips start and end at the times REFERENCE.md gives, nothing of one shot stays on screen over the next unless the reference does that, and the last clip ends at ${ref.duration} (the stage's data-duration stays ${ref.duration}).`,
    missing.length ? `2. Nothing is on screen during shot${one ? '' : 's'} ${one ? missing[0] : `${missing.slice(0, -1).join(', ')} and ${missing.at(-1)}`}. Build ${one ? 'it' : 'them'} now, from ${one ? 'its' : 'their'} frames in REFERENCE.md.` : '2. Every shot has something on screen. Do not rebuild a shot that is there. A scene that goes on without a cut is one clip over several shots: leave it as one.',
    ref.sheet ? `3. Look at \`${ref.sheet.file}\` (${kind === 'codex' ? 'attached' : 'open it with Read'}): one frame of each shot, in order. Where a shot in index.html clearly does not match its frame (the wrong text, a missing piece, the wrong colours), correct it.${frameUrl ? ` To see the composition at a time, \`${snap(frameUrl, '<seconds>', `${REF_DIR}/check.jpg`)}\` saves a picture of it: use it for the shots you are unsure of, not for all of them.` : ''}` : null,
    '4. The look is one film: the same thing has the same colour, font and size in every shot. Use the CSS variables on #stage.',
    '',
    wanted(notes),
    notes ? '' : null,
    'Change only what is wrong. Reply with what you corrected (or "nothing to correct"), then after a line that says exactly `Details:` list what could not be rebuilt: parts of the reference placed as footage (clip ids), fonts you had to guess, anything you left out.',
  ]);
}
