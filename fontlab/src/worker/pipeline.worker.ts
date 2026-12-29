/// <reference lib="webworker" />
import { buildAll } from '../pipeline/build';
import type { FontProject } from '../core/glyph';

export interface BuildRequest { id: number; type: 'build'; project: FontProject; otf: boolean; /** characters to build first (preview text) */ priority?: string[]; /** living mode: stop after the priority pass */ onlyPriority?: boolean }
export interface BuildResponse { id: number; type: 'result'; /** true for the quick first pass; a full result follows unless `final` */ partial?: boolean; final?: boolean; glyphs: Record<string, { char: string; unicode: number; advance: number; contours: { points: [number, number][] }[] }>; otf: ArrayBuffer | null; kerning?: Record<string, number>; space: number; autoSpace: number; ms: number }

let pending: BuildRequest | null = null;
let busy = false;
let lastSpace: number | undefined;

self.onmessage = (ev: MessageEvent<BuildRequest>) => {
  pending = ev.data; // latest request wins; older ones are dropped
  if (!busy) drain();
};

function drain() {
  busy = true;
  // yield so a burst of slider events collapses into one build
  setTimeout(() => {
    const req = pending; pending = null;
    if (!req) { busy = false; return; }
    try {
      const all = Object.keys(req.project.glyphs);
      const prio = (req.priority ?? []).filter((ch) => req.project.glyphs[ch]);
      if (prio.length && (prio.length < all.length || req.onlyPriority)) {
        // quick pass: just the preview text, so typing feels instant on big charsets
        const first = buildAll(req.project, { otf: req.otf, chars: prio, autoSpace: lastSpace });
        const msg1: BuildResponse = { id: req.id, type: 'result', partial: true, final: !!req.onlyPriority, glyphs: first.glyphs, otf: first.otf, kerning: first.kerning, space: first.space, autoSpace: first.autoSpace, ms: first.ms };
        (self as any).postMessage(msg1, first.otf ? [first.otf] : []);
        if (req.onlyPriority || pending) { if (pending) drain(); else busy = false; return; } // living mode, or a newer request arrived meanwhile
      }
      const res = buildAll(req.project, { otf: req.otf });
      lastSpace = res.autoSpace;
      const msg: BuildResponse = { id: req.id, type: 'result', glyphs: res.glyphs, otf: res.otf, kerning: res.kerning, space: res.space, autoSpace: res.autoSpace, ms: res.ms };
      (self as any).postMessage(msg, res.otf ? [res.otf] : []);
    } catch (e) {
      (self as any).postMessage({ id: req.id, type: 'error', message: String(e) });
    }
    if (pending) drain(); else busy = false;
  }, 0);
}
