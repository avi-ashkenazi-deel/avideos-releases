import type { Contour, Stroke, FontMetrics } from '../core/glyph';

export interface View { ox: number; oy: number; s: number } // font (x,y) -> canvas (ox + x*s, oy - y*s)

/**
 * The view that shows the whole em (ascender to descender) in a canvas of this
 * size. With `advance`, a letter too wide for a narrow canvas (a phone held
 * upright) is scaled down to fit and centred vertically.
 */
export function fitView(width: number, height: number, metrics: FontMetrics, pad = 24, advance?: number): View {
  const top = metrics.ascender + 80, bottom = metrics.descender - 80;
  let s = (height - pad * 2) / (top - bottom);
  if (advance !== undefined && width > pad * 2) s = Math.min(s, (width - pad * 2) / (advance + 80));
  const spare = height - pad * 2 - (top - bottom) * s;
  // the letter sits in the middle, however wide the canvas is
  return { ox: advance === undefined ? pad + 40 * s : (width - advance * s) / 2, oy: pad + spare / 2 + top * s, s };
}

export function contourPath(contours: Contour[], v: View): Path2D {
  const p = new Path2D();
  for (const c of contours) {
    if (c.points.length < 3) continue;
    const [x0, y0] = c.points[0];
    p.moveTo(v.ox + x0 * v.s, v.oy - y0 * v.s);
    for (let i = 1; i < c.points.length; i++) p.lineTo(v.ox + c.points[i][0] * v.s, v.oy - c.points[i][1] * v.s);
    p.closePath();
  }
  return p;
}

export function drawContours(ctx: CanvasRenderingContext2D, contours: Contour[], v: View, fill: string): void {
  ctx.fillStyle = fill;
  ctx.fill(contourPath(contours, v), 'nonzero');
}

export function drawStrokeRaw(ctx: CanvasRenderingContext2D, s: Stroke, v: View, color: string): void {
  ctx.strokeStyle = color; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (let i = 0; i < s.points.length - 1; i++) {
    const a = s.points[i], b = s.points[i + 1];
    ctx.lineWidth = Math.max(1, (a.w + b.w) * v.s);
    ctx.beginPath();
    ctx.moveTo(v.ox + a.x * v.s, v.oy - a.y * v.s);
    ctx.lineTo(v.ox + b.x * v.s, v.oy - b.y * v.s);
    ctx.stroke();
  }
  if (s.points.length === 1) {
    const a = s.points[0];
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(v.ox + a.x * v.s, v.oy - a.y * v.s, a.w * v.s, 0, Math.PI * 2); ctx.fill();
  }
}

/** the interface font, for text drawn on a canvas */
export const UI_FONT = "'Inter UI', system-ui, sans-serif";

export function drawGuides(ctx: CanvasRenderingContext2D, v: View, m: FontMetrics, advance: number, width: number, opts: { values?: boolean } = {}): void {
  const label = 'rgba(255,255,255,.42)';
  const line = (y: number, name: string) => {
    const cy = v.oy - y * v.s, base = y === 0;
    ctx.strokeStyle = base ? 'rgba(255,255,255,.3)' : 'rgba(255,255,255,.12)'; ctx.lineWidth = 1; ctx.setLineDash(base ? [] : [3, 4]);
    ctx.beginPath(); ctx.moveTo(0, cy); ctx.lineTo(width, cy); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = label; ctx.font = `500 10px ${UI_FONT}`; ctx.fillText(name, 10, cy - 5);
    if (opts.values) { const t = String(Math.round(y)); ctx.fillText(t, width - 10 - ctx.measureText(t).width, cy - 5); }
  };
  line(m.ascender, 'Ascender');
  line(m.capHeight, 'Cap height');
  line(m.xHeight, 'x-height');
  line(0, 'Baseline');
  line(m.descender, 'Descender');
  // sidebearings
  ctx.strokeStyle = 'rgba(255,255,255,.16)'; ctx.setLineDash([3, 4]);
  for (const x of [0, advance]) { const cx = v.ox + x * v.s; ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, ctx.canvas.height); ctx.stroke(); }
  ctx.setLineDash([]);
  if (opts.values) {
    // advance width, centred between the sidebearing lines just under the descender
    const y = v.oy - m.descender * v.s + 14, x0 = v.ox, x1 = v.ox + advance * v.s;
    ctx.strokeStyle = 'rgba(255,255,255,.3)'; ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
    ctx.fillStyle = label;
    const t = `Width ${Math.round(advance)}`; ctx.fillText(t, (x0 + x1) / 2 - ctx.measureText(t).width / 2, y - 4);
  }
}

/** Render contours to a small thumbnail canvas (used by the glyph grid). */
export function renderThumb(canvas: HTMLCanvasElement, contours: Contour[], metrics: FontMetrics, advance: number, fill: string, color?: { layers: { contours: Contour[]; color: number }[]; palette: string[] }): void {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 72, h = canvas.clientHeight || 80;
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const top = metrics.ascender + 60, bottom = metrics.descender - 60;
  const s = Math.min((h - 8) / (top - bottom), (w - 8) / Math.max(400, advance + 80));
  const v: View = { ox: (w - advance * s) / 2, oy: 4 + top * s, s };
  ctx.strokeStyle = 'rgba(255,255,255,.12)'; ctx.beginPath(); ctx.moveTo(0, v.oy); ctx.lineTo(w, v.oy); ctx.stroke();
  if (color?.layers.length) { for (const l of color.layers) drawContours(ctx, l.contours, v, color.palette[l.color % color.palette.length] ?? fill); }
  else drawContours(ctx, contours, v, fill);
}
