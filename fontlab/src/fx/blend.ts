/**
 * Style stops: saved looks (effect stacks) of one font, and the blend between
 * two neighbouring ones. A slider position `pos` runs from 0 (the first stop)
 * to stops.length - 1 (the last); 1.35 is 35 % of the way from the second
 * stop to the third.
 *
 * Everything here is pure: the result of a blend is an ordinary effect stack,
 * so the build, the preview and every export work on it unchanged.
 */
import type { FxGroup, FxLayer, FxStack, FxZone } from './types';
import { FX } from './registry';
import { mixZone } from './zone';

export interface StyleStop { id: string; name: string; fx: FxStack }
export interface StyleSettings { stops: StyleStop[]; pos: number }

export const MAX_STOPS = 8;
export const DEFAULT_STYLES: StyleSettings = { stops: [], pos: 0 };

/**
 * Settings at which an effect does nothing (or next to nothing). An effect
 * that exists in only one of two stops fades towards these instead of popping
 * in. Effects without an entry here or an `amount` that can be 0 switch on
 * and off halfway.
 */
const NEUTRAL: Record<string, Record<string, number>> = {
  stretch: { width: 1, height: 1 },
  xHeight: { scale: 1 },
  rotate: { degrees: 0 },
  twist: { degrees: 0 },
  curl: { degrees: 0 },
  slice: { shift: 0 },
  echo: { dx: 0, dy: 0 },
  chamfer: { size: 2 },
  roundVec: { radius: 2 },
  inkTrap: { depth: 2 },
  lowpoly: { tolerance: 4 },
};
/** Effects that still change the shape at amount 0 (they redraw it): these switch halfway. */
const NO_FADE = new Set<string>(['holes', 'spikes']);

/** The settings an effect fades towards, or null when it can only be on or off. */
export function neutralParams(type: string): Record<string, number> | null {
  if (NEUTRAL[type]) return NEUTRAL[type];
  const def = FX[type]?.def;
  if (!def || def.stage === 'raster' || NO_FADE.has(type)) return null;
  const amount = def.params.find((p) => p.key === 'amount');
  return amount && amount.min <= 0 && amount.max >= 0 ? { amount: 0 } : null;
}

const copyLayer = (l: FxLayer): FxLayer => ({ ...l, params: { ...l.params }, ...(l.zone ? { zone: { ...l.zone } } : {}) });

export function cloneStack(s: FxStack): FxStack {
  return { seed: s.seed, time: s.time, groups: s.groups.map((g) => ({ ...g, layers: g.layers.map((l) => copyLayer(l)) })) };
}

const live = (g: FxGroup): FxLayer[] => g.layers.filter((l) => l.enabled && FX[l.type]);

/** nth layer of each type, so "the second Wave" of one stack meets "the second Wave" of the other */
function keyed(layers: FxLayer[]): Map<string, FxLayer> {
  const seen = new Map<string, number>(), out = new Map<string, FxLayer>();
  for (const l of layers) { const n = seen.get(l.type) ?? 0; seen.set(l.type, n + 1); out.set(`${l.type}#${n}`, l); }
  return out;
}

/**
 * Give the effects of `stack` the ids of the same effects in `ref`. Random
 * effects are seeded by their id, so with shared ids their noise stays put
 * while the slider moves between the two looks.
 */
export function alignIds(stack: FxStack, ref: FxStack | undefined): FxStack {
  const out = cloneStack(stack);
  if (!ref) return out;
  out.groups.forEach((g, gi) => {
    const rg = ref.groups[gi];
    if (!rg) return;
    g.id = rg.id;
    const theirs = keyed(rg.layers);
    const used = new Set(g.layers.map((l) => l.id));
    for (const [k, l] of keyed(g.layers)) {
      const id = theirs.get(k)?.id;
      if (id && id !== l.id && !used.has(id)) { used.delete(l.id); l.id = id; used.add(id); }
    }
  });
  return out;
}

const isToggle = (p: { step: number; min: number; max: number }) => p.step >= 1 && p.max - p.min <= 1 && p.min === 0;
const round4 = (v: number) => Math.round(v * 1e4) / 1e4;

function mixParams(type: string, a: Record<string, number>, b: Record<string, number>, t: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of FX[type].def.params) {
    const va = a[p.key] ?? p.default, vb = b[p.key] ?? p.default;
    if (isToggle(p)) out[p.key] = t < 0.5 ? va : vb;
    else { const v = va + (vb - va) * t; out[p.key] = p.step >= 1 ? Math.round(v / p.step) * p.step : round4(v); }
  }
  return out;
}

/** Between a zone and the whole letter, the circle grows until it covers everything. */
function mixZones(a: FxZone | undefined, b: FxZone | undefined, t: number): FxZone | undefined {
  if (!a && !b) return undefined;
  const all = (z: FxZone): FxZone => ({ ...z, r: 1400 });
  return mixZone(a ?? all(b!), b ?? all(a!), t);
}

/** A layer that exists on one side only, at strength `w` (1 = as saved, 0 = gone). */
function faded(l: FxLayer, w: number): FxLayer | null {
  if (w <= 0) return null;
  if (w >= 1) return copyLayer(l);
  const neutral = neutralParams(l.type);
  if (!neutral) return w >= 0.5 ? copyLayer(l) : null;
  const full: Record<string, number> = {};
  for (const p of FX[l.type].def.params) full[p.key] = l.params[p.key] ?? p.default;
  return { ...l, params: mixParams(l.type, { ...full, ...neutral }, full, w) };
}

function blendLayers(a: FxLayer[], b: FxLayer[], t: number): FxLayer[] {
  const ka = keyed(a), kb = keyed(b);
  const keyOfB = new Map<FxLayer, string>([...kb].map(([k, l]) => [l, k]));
  const out: FxLayer[] = [];
  let bi = 0;
  /** layers of B that come before B's layer `stop` and have no partner in A */
  const flushB = (stop: FxLayer | null) => {
    while (bi < b.length && b[bi] !== stop) {
      const l = b[bi++];
      if (!ka.has(keyOfB.get(l)!)) { const f = faded(l, t); if (f) out.push(f); }
    }
    if (stop && bi < b.length) bi++;
  };
  for (const [k, la] of ka) {
    const lb = kb.get(k);
    if (lb) {
      flushB(lb);
      const zone = mixZones(la.zone, lb.zone, t);
      out.push({ id: la.id, type: la.type, enabled: true, params: mixParams(la.type, la.params, lb.params, t), ...(zone ? { zone } : {}) });
    } else { const f = faded(la, 1 - t); if (f) out.push(f); }
  }
  flushB(null);
  return out;
}

/**
 * The stack `t` of the way from `a` to `b` (0..1). Effects both looks have
 * get their settings mixed; an effect only one look has fades in or out;
 * what cannot fade (textures, on/off switches, how sets combine) changes
 * halfway.
 */
export function blendStacks(a: FxStack, b: FxStack, t: number): FxStack {
  if (t <= 0) return cloneStack(a);
  if (t >= 1) return cloneStack(b);
  const near = t < 0.5 ? a : b;
  const groups: FxGroup[] = [];
  for (let i = 0; i < Math.max(a.groups.length, b.groups.length); i++) {
    const ga = a.groups[i], gb = b.groups[i];
    if (ga && gb) {
      const g = t < 0.5 ? ga : gb;
      // a set that is switched off counts as empty, so its effects fade instead of the whole set popping
      groups.push({ id: ga.id, enabled: ga.enabled || gb.enabled, op: g.op, layers: blendLayers(ga.enabled ? live(ga) : [], gb.enabled ? live(gb) : [], t) });
    } else if ((ga && t < 0.5) || (gb && t >= 0.5)) {
      const g = (ga ?? gb)!;
      groups.push({ ...g, layers: g.layers.map((l) => copyLayer(l)) });
    }
  }
  return { seed: near.seed, time: a.time, groups };
}

export function clampPos(stops: StyleStop[], pos: number): number {
  return Math.min(Math.max(0, stops.length - 1), Math.max(0, Number.isFinite(pos) ? pos : 0));
}

/** The effect stack at a slider position, or null when there are no stops. */
export function stackAt(stops: StyleStop[], pos: number): FxStack | null {
  if (!stops.length) return null;
  const p = clampPos(stops, pos);
  const i = Math.min(stops.length - 1, Math.floor(p));
  const t = p - i;
  return t < 1e-6 || i === stops.length - 1 ? cloneStack(stops[i].fx) : blendStacks(stops[i].fx, stops[i + 1].fx, t);
}

/** The stop a position sits on (within a hair), or -1 between stops. */
export function stopAt(stops: StyleStop[], pos: number): number {
  const i = Math.round(pos);
  return stops[i] && Math.abs(pos - i) < 0.005 ? i : -1;
}

/** Two stacks that build the same letters (ids and animation time aside). */
export function sameLook(a: FxStack, b: FxStack): boolean {
  const norm = (s: FxStack) => JSON.stringify([s.seed, s.groups.filter((g) => g.enabled).map((g) => [g.op, live(g).map((l) => [l.type, FX[l.type].def.params.map((p) => round4(l.params[p.key] ?? p.default)), l.zone ? [l.zone.x, l.zone.y, l.zone.r, l.zone.soft].map(round4) : 0])])]);
  return norm(a) === norm(b);
}

/** Read `styles` from a project file: anything malformed is dropped. */
export function parseStyles(raw: unknown, parseStack: (v: unknown) => FxStack | null): StyleSettings {
  const r = raw as { stops?: unknown; pos?: unknown } | null | undefined;
  const stops: StyleStop[] = [];
  if (r && Array.isArray(r.stops)) {
    for (const s of r.stops as { id?: unknown; name?: unknown; fx?: unknown }[]) {
      if (stops.length >= MAX_STOPS || !s || typeof s !== 'object') continue;
      const fx = parseStack(s.fx);
      if (!fx) continue;
      const id = typeof s.id === 'string' && s.id && !stops.some((x) => x.id === s.id) ? s.id.slice(0, 40) : `st${stops.length}${Math.floor(Math.random() * 1e6).toString(36)}`;
      stops.push({ id, name: (typeof s.name === 'string' && s.name.trim() ? s.name.trim() : `Look ${stops.length + 1}`).slice(0, 24), fx });
    }
  }
  return { stops, pos: clampPos(stops, typeof r?.pos === 'number' ? r.pos : 0) };
}
