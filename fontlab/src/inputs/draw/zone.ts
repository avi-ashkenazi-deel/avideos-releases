/**
 * Zone tool: the circle an effect works in, on the draw canvas. Drag inside it
 * to move it, drag its edge or the knob to change its size.
 */
import { halo } from '../../ui/theme';
import type { Vec } from '../../core/glyph';
import type { FxZone } from '../../fx/types';
import { ZONE_RANGE } from '../../fx/zone';
import type { View } from '../../ui/render';
import { cssAccent } from './shapes';

export interface ZoneToolOptions {
  zone: () => FxZone | null;
  /** advance width of the letter on the canvas: the zone's x is a share of it */
  advance: () => number;
  /** the zone moved (called during the drag, with a new object) */
  onChange: (z: FxZone) => void;
  /** the drag ended */
  onDone: () => void;
  redraw: () => void;
}

const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, v));
/** where the size knob sits on the circle */
const KNOB = -Math.PI / 4;

/** What a press at `p` (canvas pixels) takes hold of. */
export function zoneHit(z: FxZone, advance: number, view: View, p: Vec, tol: number): 'move' | 'size' | null {
  const cx = view.ox + z.x * advance * view.s, cy = view.oy - z.y * view.s, r = z.r * view.s, d = Math.hypot(p[0] - cx, p[1] - cy);
  // a small circle keeps a middle that can be moved
  if (Math.abs(d - r) <= Math.min(tol, Math.max(4, r * 0.4)) || (d > r && d - r <= tol)) return 'size';
  return d < r ? 'move' : null;
}

export class ZoneTool {
  private on = false;
  private drag: { id: number; kind: 'move' | 'size'; from: Vec; start: FxZone } | null = null;
  constructor(private canvas: HTMLCanvasElement, private getView: () => View, private opts: ZoneToolOptions) {}
  get dragging(): boolean { return this.drag !== null; }

  enable(): void {
    if (this.on) return;
    this.on = true;
    this.canvas.addEventListener('pointerdown', this.onDown);
    this.canvas.addEventListener('pointermove', this.onMove);
    this.canvas.addEventListener('pointerup', this.onUp);
    this.canvas.addEventListener('pointercancel', this.onCancel);
    this.opts.redraw();
  }
  disable(): void {
    if (!this.on) return;
    this.cancel();
    this.on = false;
    this.canvas.removeEventListener('pointerdown', this.onDown);
    this.canvas.removeEventListener('pointermove', this.onMove);
    this.canvas.removeEventListener('pointerup', this.onUp);
    this.canvas.removeEventListener('pointercancel', this.onCancel);
    this.canvas.style.cursor = '';
    this.opts.redraw();
  }
  /** Put the circle back where the drag began. */
  cancel(): void {
    const d = this.drag;
    if (!d) return;
    this.release();
    this.opts.onChange(d.start);
    this.opts.onDone();
  }
  private release(): void { const d = this.drag; this.drag = null; if (d) { try { this.canvas.releasePointerCapture(d.id); } catch { /* not captured */ } } }
  private px(e: PointerEvent): Vec { const r = this.canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  private hit(e: PointerEvent): 'move' | 'size' | null { const z = this.opts.zone(); return z ? zoneHit(z, this.opts.advance(), this.getView(), this.px(e), e.pointerType === 'touch' ? 24 : 10) : null; }

  private onDown = (e: PointerEvent) => {
    const z = this.opts.zone(), kind = this.hit(e);
    if (!z || !kind || e.button !== 0 || this.drag) return;
    this.drag = { id: e.pointerId, kind, from: this.px(e), start: { ...z } };
    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    e.preventDefault();
  };
  private onMove = (e: PointerEvent) => {
    const d = this.drag;
    if (!d) { const h = this.hit(e); this.canvas.style.cursor = h === 'move' ? 'move' : h === 'size' ? 'nwse-resize' : 'default'; return; }
    if (e.pointerId !== d.id) return;
    const v = this.getView(), p = this.px(e), adv = Math.max(1, this.opts.advance()), z = { ...d.start };
    if (d.kind === 'move') {
      z.x = Math.round(clamp(z.x + (p[0] - d.from[0]) / v.s / adv, ZONE_RANGE.x) * 1000) / 1000;
      z.y = Math.round(clamp(z.y - (p[1] - d.from[1]) / v.s, ZONE_RANGE.y));
    } else z.r = Math.round(clamp(Math.hypot(p[0] - v.ox - z.x * adv * v.s, v.oy - z.y * v.s - p[1]) / v.s, ZONE_RANGE.r));
    this.opts.onChange(z);
  };
  private onUp = (e: PointerEvent) => { if (!this.drag || e.pointerId !== this.drag.id) return; this.release(); this.opts.onDone(); };
  private onCancel = () => this.cancel();

  draw(ctx: CanvasRenderingContext2D, view: View): void {
    const z = this.opts.zone();
    if (!this.on || !z) return;
    const x = view.ox + z.x * this.opts.advance() * view.s, y = view.oy - z.y * view.s, r = z.r * view.s, accent = cssAccent();
    const ring = (radius: number, dash: number[], width: number, alpha: number) => {
      if (radius < 2) return;
      ctx.setLineDash(dash); ctx.globalAlpha = alpha;
      for (const [color, w] of [[halo(.8), width + 2], [accent, width]] as const) { ctx.strokeStyle = color; ctx.lineWidth = w; ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.stroke(); }
    };
    ctx.save();
    ring(r, [8, 6], 1.75, 1);
    if (z.soft > 0.02) ring(r * (1 - z.soft), [2, 5], 1, 0.6);
    ctx.setLineDash([]); ctx.globalAlpha = 1;
    ctx.fillStyle = accent; ctx.strokeStyle = halo(.8); ctx.lineWidth = 1.5;
    for (const [px, py, s] of [[x, y, 3.5], [x + Math.cos(KNOB) * r, y + Math.sin(KNOB) * r, 6]]) { ctx.beginPath(); ctx.arc(px, py, s, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
    ctx.restore();
  }
}
