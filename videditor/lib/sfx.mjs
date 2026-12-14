// ChopChop's built-in sound effects. Each one is made here from sine waves and noise (no recordings, nothing to
// license), written as a small mono WAV into a project's assets/sfx/ folder, and used like any other sound:
//   <audio id="pop-1" src="assets/sfx/pop.wav" data-start="3.2" data-volume="0.5"></audio>
import fs from 'node:fs';
import path from 'node:path';

export const SFX_VERSION = 1; // bump when a sound changes, so projects get the new files
export const SFX_DIR = 'assets/sfx';
const SR = 44100;

// ---- a very small synth
const buf = (sec) => new Float32Array(Math.round(sec * SR));
const noise = (seed) => () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2147483648 - 1; }; // the same noise every time
const TAU = Math.PI * 2;
/** A tone whose pitch can move: freq(t) in Hz, amp(t) 0..1. Phase is integrated, so sweeps do not click. */
function tone(out, { from = 0, freq, amp, shape = Math.sin }) {
  let ph = 0; const f = typeof freq === 'function' ? freq : () => freq;
  for (let i = Math.round(from * SR); i < out.length; i++) { const t = i / SR - from; ph += (TAU * f(t)) / SR; out[i] += shape(ph) * amp(t); }
  return out;
}
/** Noise through a filter whose centre can move (band / low / high pass), shaped by amp(t). */
function air(out, { from = 0, cutoff, q = 0.6, mode = 'band', amp, seed = 7 }) {
  const rnd = noise(seed); let low = 0, band = 0; const c = typeof cutoff === 'function' ? cutoff : () => cutoff;
  for (let i = Math.round(from * SR); i < out.length; i++) {
    const t = i / SR - from; const f = 2 * Math.sin((Math.PI * Math.min(c(t), SR / 6.5)) / SR);
    low += f * band; const high = rnd() - low - q * band; band += f * high;
    out[i] += (mode === 'low' ? low : mode === 'high' ? high : band) * amp(t);
  }
  return out;
}
const hit = (attack, decay) => (t) => (t < 0 ? 0 : Math.min(1, t / attack) * Math.exp(-t / decay)); // quick rise, natural fall
const lerp = (a, b, x) => a + (b - a) * Math.max(0, Math.min(1, x));
const glide = (a, b, sec) => (t) => a * Math.pow(b / a, Math.max(0, Math.min(1, t / sec))); // pitch moves evenly to the ear
const saw = (ph) => 2 * ((ph / TAU) % 1) - 1;
/** A struck bar or bell: a note with a few ringing overtones. */
function bell(out, { from = 0, note, level = 1, ring = 0.5, bright = 1 }) {
  for (const [mult, a, d] of [[1, 1, 1], [2.76, 0.35 * bright, 0.5], [5.4, 0.16 * bright, 0.25], [8.9, 0.06 * bright, 0.12]]) tone(out, { from, freq: note * mult, amp: (t) => level * a * hit(0.002, ring * d)(t) });
  return out;
}

/** name, what it is for (shown in Studio and told to the agent), and how it is made. */
export const SFX = [
  { name: 'whoosh', use: 'a soft sweep of air: a transition, or something large moving in or out', make: () => air(buf(0.7), { cutoff: (t) => (t < 0.38 ? lerp(280, 3200, t / 0.38) : lerp(3200, 500, (t - 0.38) / 0.32)), q: 0.5, amp: (t) => Math.sin((Math.PI * t) / 0.7) ** 2 }) },
  { name: 'swish', use: 'a quick light sweep: a fast move, a swipe, a small thing flying in', make: () => air(buf(0.3), { cutoff: (t) => lerp(900, 6500, t / 0.22), q: 0.7, amp: (t) => Math.sin((Math.PI * Math.min(t, 0.3)) / 0.3) ** 1.5, seed: 11 }) },
  { name: 'pop', use: 'a soft bubble pop: an element, a badge or a number appearing', make: () => tone(buf(0.14), { freq: glide(950, 320, 0.09), amp: hit(0.002, 0.03) }) },
  { name: 'click', use: 'a mouse click: a button pressed in a product demo', make: () => { const o = buf(0.06); tone(o, { freq: 2400, amp: hit(0.0005, 0.004) }); return air(o, { cutoff: 4200, q: 0.9, amp: (t) => 0.7 * hit(0.0005, 0.006)(t), seed: 3 }); } },
  { name: 'tap', use: 'a soft tap: a finger on a touch screen, a gentle select', make: () => { const o = buf(0.08); tone(o, { freq: glide(520, 300, 0.04), amp: hit(0.001, 0.014) }); return air(o, { cutoff: 1800, q: 1, amp: (t) => 0.25 * hit(0.0005, 0.005)(t), seed: 5 }); } },
  { name: 'key', use: 'one keyboard key: repeat it a few times, unevenly, for typing', make: () => { const o = buf(0.09); air(o, { cutoff: 3200, q: 0.8, amp: (t) => 0.9 * hit(0.0005, 0.005)(t), seed: 13 }); tone(o, { freq: 170, amp: (t) => 0.5 * hit(0.001, 0.012)(t) }); return air(o, { from: 0.045, cutoff: 2600, q: 0.8, amp: (t) => 0.35 * hit(0.0005, 0.004)(t), seed: 17 }); } },
  { name: 'shutter', use: 'a camera shutter: a screenshot or a snapshot being taken', make: () => { const o = buf(0.24); air(o, { cutoff: 3000, q: 0.7, amp: (t) => hit(0.0005, 0.012)(t), seed: 19 }); air(o, { from: 0.075, cutoff: 2200, q: 0.7, amp: (t) => 0.8 * hit(0.0005, 0.02)(t), seed: 23 }); return tone(o, { freq: 240, amp: (t) => 0.3 * hit(0.001, 0.02)(t) }); } },
  { name: 'ding', use: 'a clear bell: a highlight, a tick mark, one thing done', make: () => bell(buf(1.4), { note: 1318.5, ring: 0.5 }) },
  { name: 'chime', use: 'two rising notes: a notification, or a step completed', make: () => { const o = buf(1.3); bell(o, { note: 1318.5, ring: 0.32, bright: 0.6 }); return bell(o, { from: 0.14, note: 1760, ring: 0.42, bright: 0.6 }); } },
  { name: 'success', use: 'a short rising run of three notes: a win, a goal reached, the end of a flow', make: () => { const o = buf(1.1); [1046.5, 1318.5, 1568].forEach((note, k) => bell(o, { from: k * 0.085, note, ring: k === 2 ? 0.4 : 0.16, bright: 0.5 })); return o; } },
  { name: 'error', use: 'a low double buzz: something wrong, blocked or declined', make: () => { const o = buf(0.42); for (const [from, f] of [[0, 196], [0.17, 165]]) tone(o, { from, freq: f, shape: (ph) => 0.6 * saw(ph) + 0.4 * Math.sin(ph), amp: (t) => (t < 0.14 ? Math.min(1, t / 0.004) * Math.min(1, (0.14 - t) / 0.02) : 0) }); return o; } },
  { name: 'rise', use: 'tension that builds for a second and a half: place it so it ends on the reveal', make: () => { const o = buf(1.6); const up = (t) => Math.min(1, t / 1.55) ** 2 * (t > 1.57 ? Math.max(0, (1.6 - t) / 0.03) : 1); air(o, { cutoff: glide(250, 6000, 1.55), q: 0.45, amp: up }); return tone(o, { freq: glide(180, 1100, 1.55), amp: (t) => 0.25 * up(t) }); } },
  { name: 'impact', use: 'a deep hit: a big title, a number or a logo landing', make: () => { const o = buf(1.0); tone(o, { freq: glide(110, 42, 0.25), amp: hit(0.002, 0.28) }); return air(o, { cutoff: (t) => lerp(900, 120, t / 0.15), mode: 'low', q: 1.2, amp: (t) => 0.6 * hit(0.001, 0.07)(t), seed: 29 }); } },
];
export const sfxNames = SFX.map((s) => s.name);
export const sfxRel = (name) => `${SFX_DIR}/${name}.wav`;

/** The samples of one effect (Float32Array, mono, 44.1 kHz): level set so the loudest moment is the same for all, edges faded. */
export function sfxSamples(name) {
  const fx = SFX.find((s) => s.name === name); if (!fx) return null;
  const s = fx.make(); const head = Math.round(0.0005 * SR), tail = Math.min(Math.round(0.005 * SR), s.length >> 1); // no click at either end, without dulling a sharp start
  for (let i = 0; i < s.length; i++) s[i] *= Math.min(1, (i + 1) / head, (s.length - 1 - i) / tail);
  let peak = 0; for (const v of s) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < s.length; i++) s[i] = (s[i] / (peak || 1)) * 0.8;
  return s;
}
const made = new Map(); // name -> WAV file bytes
/** One effect as a WAV file (16-bit mono). */
export function sfxWav(name) {
  if (made.has(name)) return made.get(name);
  const s = sfxSamples(name); if (!s) return null;
  const b = Buffer.alloc(44 + s.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + s.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(s.length * 2, 40);
  for (let i = 0; i < s.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s[i])) * 32767), 44 + i * 2);
  made.set(name, b); return b;
}
/** The list Studio shows and the agent is told about: [{ name, rel, seconds, use }]. */
export const sfxCatalog = () => SFX.map(({ name, use }) => ({ name, rel: sfxRel(name), seconds: Math.round(((sfxWav(name).length - 44) / 2 / SR) * 100) / 100, use }));

/**
 * Put the effects into a project (assets/sfx/*.wav). Files already there are left alone, unless they came from an
 * older set. Returns how many files were written. Never throws: a project that cannot be written to just has none.
 */
export function ensureSfxKit(projectDir) {
  try {
    const dir = path.join(projectDir, SFX_DIR); const mark = path.join(dir, '.kit');
    let have = 0; try { have = Number(fs.readFileSync(mark, 'utf8')) || 0; } catch {}
    const stale = have !== SFX_VERSION; let n = 0;
    for (const name of sfxNames) { const f = path.join(dir, `${name}.wav`); if (!stale && fs.existsSync(f)) continue; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(f, sfxWav(name)); n++; }
    if (stale) fs.writeFileSync(mark, String(SFX_VERSION));
    return n;
  } catch { return 0; }
}
