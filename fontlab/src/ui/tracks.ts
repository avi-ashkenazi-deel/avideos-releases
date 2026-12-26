/**
 * Tracks: the paths the selected points follow in the exported variable font,
 * one colour per axis, drawn over the letter in Edit points. The solid line is
 * what the font does; where FontLab would draw the point somewhere else, a
 * dashed line shows that path. Dots mark the places where a shape is stored.
 *
 * On a drawn stroke the points of the outline move, not the centreline, so a
 * centreline point shows two tracks: one for each edge of the stroke.
 */
import { halo } from './theme';
import type { Glyph } from '../core/glyph';
import type { View } from './render';
import type { Selection } from '../inputs/draw/editor';
import { store } from './state';
import { stackToDna } from '../fx/stack';
import { AXIS_DEFS, edgePoints, type VarAxisTag } from '../export/variable/masters';
import { VarDesign, SHAPE_TOLERANCE, AXIS_TAGS, type GlyphPlan } from '../export/variable/design';

export const AXIS_COLORS: Record<VarAxisTag, string> = { wght: '#ff9f45', slnt: '#5cb3ff', WOBL: '#35d6a4', MELT: '#ff6fae', BNCE: '#b79bff' };

const AXES_KEY = 'fontlab:varaxes', ON_KEY = 'fontlab:tracks';
const DEFAULT_AXES: VarAxisTag[] = ['wght', 'WOBL'];

/** The axes picked for the variable font: shared by the tracks, the export dialog and the check. */
export function varAxes(): VarAxisTag[] {
  try {
    const v = JSON.parse(localStorage.getItem(AXES_KEY) ?? 'null');
    if (Array.isArray(v)) return AXIS_TAGS.filter((t) => v.includes(t));
  } catch { /* private mode, or not ours */ }
  return DEFAULT_AXES;
}
export function setVarAxes(tags: VarAxisTag[]): void {
  try { localStorage.setItem(AXES_KEY, JSON.stringify(tags)); } catch { /* private mode */ }
  store.emit('varaxes');
}
export function tracksOn(): boolean { try { return localStorage.getItem(ON_KEY) === '1'; } catch { return false; } }
export function setTracksOn(on: boolean): void { try { localStorage.setItem(ON_KEY, on ? '1' : '0'); } catch { /* private mode */ } }

export interface Track {
  axis: VarAxisTag;
  /** path in the font, minimum → maximum (font units) */
  font: [number, number][];
  /** path FontLab would draw, when it differs by more than the tolerance */
  drawn: [number, number][] | null;
  /** positions where a shape is stored */
  stored: [number, number][];
  /** axis values at both ends */
  range: [number, number];
}

const STEPS = 12;
/** more selected points than this would only be a tangle */
const MAX_POINTS = 12;

/** Outline points (indices into a shape) that belong to a selected point of the editor. */
function outlinePoints(plan: GlyphPlan, sizes: number[], sel: Selection, g: Glyph): number[] {
  const st = plan.st, out: number[] = [];
  const starts = sizes.map((_, i) => sizes.slice(0, i).reduce((a, b) => a + b, 0));
  for (const n of sel.nodes.slice(0, MAX_POINTS)) {
    if (n.stroke !== undefined) {
      const si = st.strokes.findIndex((s) => s.src === n.stroke), p = g.strokes?.[n.stroke]?.points[n.point!];
      if (si < 0 || !p) continue;
      const pts = st.strokes[si].pts;
      let best = 0, bd = Infinity;
      pts.forEach((q, i) => { const d = Math.hypot(q.x - p.x, q.y - p.y); if (d < bd) { bd = d; best = i; } });
      const ring = starts[st.rings.length + si];
      out.push(...edgePoints(pts.length, best, st.flip).map((k) => ring + k));
    } else {
      const a = g.curves?.[n.contour!]?.segments[n.segment!]?.[0];
      if (!a) continue;
      let best = -1, bd = Infinity;
      st.rings.forEach((r, ri) => r.forEach((q, i) => { const d = Math.hypot(q[0] - a[0], q[1] - a[1]); if (d < bd) { bd = d; best = starts[ri] + i; } }));
      if (best >= 0) out.push(best);
    }
  }
  return out;
}

export function computeTracks(g: Glyph, sel: Selection, design: VarDesign): Track[] {
  const plan = design.plan(g, { corners: false }), sizes = design.sizes(plan.st);
  const points = outlinePoints(plan, sizes, sel, g);
  const tracks: Track[] = [];
  for (const a of design.axes) {
    const ts = [...(a.min < a.default ? Array.from({ length: STEPS }, (_, i) => -1 + i / STEPS) : []), 0, ...(a.max > a.default ? Array.from({ length: STEPS }, (_, i) => (i + 1) / STEPS) : [])];
    const font = ts.map((t) => design.shown(plan, t ? { [a.tag]: t } : {})), drawn = ts.map((t) => design.drawn(plan.st, t ? { [a.tag]: t } : {}));
    const stored = plan.locs.map((l, i) => ({ l, i })).filter(({ l }) => Object.keys(l).every((k) => k === a.tag)).map(({ i }) => plan.shapes[i]);
    const at = (s: Float64Array, k: number): [number, number] => [s[k * 2], s[k * 2 + 1]];
    for (const k of points) {
      const f = font.map((s) => at(s, k)), d = drawn.map((s) => at(s, k));
      const off = Math.max(...f.map((p, i) => Math.hypot(p[0] - d[i][0], p[1] - d[i][1])));
      tracks.push({ axis: a.tag as VarAxisTag, font: f, drawn: off > SHAPE_TOLERANCE ? d : null, stored: stored.map((s) => at(s, k)), range: [a.min, a.max] });
    }
  }
  return tracks;
}

let cache: { sig: string; tracks: Track[] } | null = null;

/** Tracks for the letter as it is in the editor right now (kept until the letter, the selection or a setting changes). */
export function tracksFor(g: Glyph, sel: Selection | null): Track[] {
  const tags = varAxes();
  if (!sel?.nodes.length || !tags.length) return [];
  const dna = stackToDna(store.project.fx);
  const sig = JSON.stringify([g.char, g.advance, g.strokes, g.curves, sel.nodes, tags, dna]);
  if (cache?.sig !== sig) cache = { sig, tracks: computeTracks(g, sel, new VarDesign(dna, tags)) };
  return cache.tracks;
}

export function drawTracks(ctx: CanvasRenderingContext2D, view: View, tracks: Track[]): void {
  const X = (p: [number, number]) => view.ox + p[0] * view.s, Y = (p: [number, number]) => view.oy - p[1] * view.s;
  const line = (pts: [number, number][]) => { ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(X(p), Y(p)) : ctx.moveTo(X(p), Y(p)))); ctx.stroke(); };
  const length = (t: Track) => Math.max(...t.font.map((p) => Math.hypot(p[0] - t.font[0][0], p[1] - t.font[0][1])));
  // a point an axis does not move has no track; long ones go underneath, so they do not hide the short ones
  const shown = tracks.map((t) => ({ t, len: length(t) })).filter((x) => x.len >= 1).sort((a, b) => b.len - a.len).map((x) => x.t);
  ctx.save();
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  for (const t of shown) {
    const color = AXIS_COLORS[t.axis];
    if (t.drawn) { ctx.strokeStyle = color; ctx.globalAlpha = 0.75; ctx.lineWidth = 1.25; ctx.setLineDash([4, 4]); line(t.drawn); ctx.setLineDash([]); ctx.globalAlpha = 1; }
    // a dark casing keeps the line readable on white ink
    ctx.strokeStyle = halo(.75); ctx.lineWidth = 4.5; line(t.font);
    ctx.strokeStyle = color; ctx.lineWidth = 2.25; line(t.font);
    ctx.fillStyle = color; ctx.strokeStyle = halo(.75); ctx.lineWidth = 1;
    for (const p of t.stored) { ctx.beginPath(); ctx.arc(X(p), Y(p), 2.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
  }
  // one label per axis at the high end of its longest track, moved down until it is free of the others
  const W = ctx.canvas.clientWidth || ctx.canvas.width, taken: { x: number; y: number; w: number }[] = [];
  ctx.font = '600 10px \'Geist Mono UI\', ui-monospace, monospace'; ctx.lineWidth = 3; ctx.strokeStyle = halo(.85);
  for (const axis of new Set(shown.map((t) => t.axis))) {
    const t = shown.find((x) => x.axis === axis)!, end = t.font[t.font.length - 1];
    const text = `${AXIS_DEFS[axis].name} ${Math.round(t.range[1])}`, w = ctx.measureText(text).width;
    const x = Math.min(Math.max(4, X(end) + 6), Math.max(4, W - w - 4));
    let y = Y(end) - 6;
    while (taken.some((r) => x < r.x + r.w + 4 && r.x < x + w + 4 && Math.abs(y - r.y) < 12)) y += 12;
    taken.push({ x, y, w });
    ctx.fillStyle = AXIS_COLORS[axis];
    ctx.strokeText(text, x, y); ctx.fillText(text, x, y);
  }
  ctx.restore();
}
