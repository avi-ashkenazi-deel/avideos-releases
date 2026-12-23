/**
 * Photo of handwriting -> seed glyphs.
 *
 * Pipeline: gray -> Otsu threshold -> binarise -> despeckle -> connected
 * components -> letter cells + text lines -> per cell either a skeleton
 * (stroke glyph, width from the distance transform) or a potrace outline.
 *
 * Everything except `fileToImageData` and the potrace wasm works on plain
 * `{ width, height, data }` buffers so it runs in Node as well as the browser.
 * Output is in font units (1000/em, baseline y = 0, y up).
 */
import type { Contour, Glyph, Stroke, StrokePoint, Vec } from '../../core/glyph';
import { uid } from '../../core/glyph';
import { bboxContours, bboxStrokes, clamp, simplifyRDP, smoothResample } from '../../core/geometry';
import { cleanContours } from '../../outline/fitCurves';
import { unionContours } from '../../outline/union';
import {
  binarize, boxH, boxW, compositeMask, connectedComponents, despeckle, maskToRgba, otsuThreshold, toGray,
  type ImageLike,
} from './raster';
import { MIN_COLOR_CONTRAST, colorScore, refineEdges, separation, toRgb, type RGB } from './color';
import { type Cell } from './segment';
import { segmentSheet, type SheetInfo } from './sheet';
import { outlineToStrokes } from '../fontimport/toStrokes';
import { distanceTransform, sampleField, skeletonToPolylines, zhangSuen } from './thin';
import { traceOutline } from './potrace';

export type { ImageLike, Component, PixelBox } from './raster';
export type { Cell, LineInfo, Segmentation } from './segment';
export { toGray, otsuThreshold, binarize, despeckle, connectedComponents } from './raster';
export { segmentGlyphCells } from './segment';
export { segmentSheet, splitMask, removeFrame, opening } from './sheet';
export type { SheetInfo, SheetOptions } from './sheet';
export { zhangSuen, skeletonToPolylines, distanceTransform } from './thin';
export { traceOutline, parsePotraceSvg, parsePathD } from './potrace';

export type { RGB } from './color';

export interface TraceOptions {
  mode: 'strokes' | 'outline';
  /** how ink is told from paper; 'auto' (default) uses colour when it separates them clearly better than brightness */
  inkBy?: 'auto' | 'brightness' | 'color';
  /** the colour of the ink, when the user picked it from the picture (implies inkBy 'color') */
  inkColor?: RGB;
  /** 0..255; default: Otsu */
  threshold?: number;
  /** light ink on dark paper; 'auto' (default) detects it from the image. By colour: swap ink and paper. */
  invert?: boolean | 'auto';
  /** components smaller than this many pixels are dropped as noise (default 12) */
  minComponentPx?: number;
  /** font units the estimated cap height maps to (default 700) */
  targetCapHeight?: number;
  /** opening radius for halo / mesh removal; 'auto' (default) picks 0–2 px */
  cleanupPx?: number | 'auto';
  /** split blobs that contain several letters (default true) */
  split?: boolean;
}

export interface TracedCell {
  cellIndex: number;
  lineIndex: number;
  /** char '' / unicode 0 until labelled */
  glyph: Glyph;
  thumbnail: { width: number; height: number; mask: Uint8Array };
  /** cell bbox in image pixels (handy for UI overlays) */
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

export interface TraceResult {
  cells: TracedCell[];
  lines: number;
  /** font units */
  estimates: { capHeight: number; xHeight: number };
  /** image px -> font units factor used */
  scale: number;
  threshold: number;
  info: SheetInfo;
  /** how ink was found */
  inkBy: 'brightness' | 'color';
  /** whether the image was treated as light ink on dark (by colour: ink and paper swapped) */
  inverted: boolean;
  /** bold display letters: outline mode keeps them exact */
  heavy: boolean;
  /** median (thickest stroke / letter height); handwriting ≈ 0.05–0.15, bold display ≈ 0.2+ */
  strokeRatio: number;
}

const SIDEBEARING = 60;
/** above this (thickest stroke / letter height) letters count as a bold display face */
export const HEAVY_RATIO = 0.2;
const MIN_HALF_W = 6;
const MAX_HALF_W = 120;

export async function traceImage(img: ImageLike, opts: TraceOptions): Promise<TraceResult> {
  let { width: w, height: h } = img;
  const targetCap = opts.targetCapHeight ?? 700;
  const found = findInk(img, opts);
  const { threshold, inkBy, inverted } = found;
  let gray = found.gray;
  const cut = found.cut;
  let bin = binarize(gray, cut, inkBy === 'brightness' && inverted);
  bin = despeckle(bin, w, h, opts.minComponentPx ?? 12);
  let { seg, info } = segmentSheet(bin, w, h, { cleanupPx: opts.cleanupPx ?? 'auto', split: opts.split !== false });
  // small letters (video frames, phone photos of a page): trace at 2–3× so edges come out smooth and corners crisp
  let up = 1;
  if (seg.cells.length) {
    const capNow = seg.estimates.capHeight || Math.max(...seg.cells.map((c) => boxH(c.bbox)));
    up = Math.min(3, Math.max(1, Math.ceil(240 / Math.max(1, capNow))));
    if (up > 1 && w * up * h * up <= 16e6) {
      const big = upscaleGray(gray, w, h, up);
      gray = big.gray; w = big.w; h = big.h;
      bin = despeckle(binarize(gray, cut, inkBy === 'brightness' && inverted), w, h, (opts.minComponentPx ?? 12) * up * up);
      ({ seg, info } = segmentSheet(bin, w, h, { cleanupPx: opts.cleanupPx === undefined || opts.cleanupPx === 'auto' ? 'auto' : opts.cleanupPx * up, split: opts.split !== false }));
      info = { ...info, cleanupPx: Math.round(info.cleanupPx / up) };
    } else up = 1;
  }
  if (seg.cells.length === 0) return { cells: [], lines: 0, estimates: { capHeight: 0, xHeight: 0 }, scale: 1, threshold, info, inkBy, inverted, heavy: false, strokeRatio: 0 };
  // heaviness: thickest stroke (2 × max inscribed radius) relative to the letter height,
  // median over cells. Handwriting ≈ 0.05–0.12, bold display faces ≈ 0.18+.
  const ratios: number[] = [];
  for (const c of seg.cells) {
    const cm = compositeMask(c.components, c.bbox, 1);
    const dt = distanceTransform(cm.mask, cm.width, cm.height);
    let mx = 0; for (let i = 0; i < dt.length; i++) if (dt[i] > mx) mx = dt[i];
    ratios.push((2 * mx) / Math.max(1, boxH(c.bbox)));
  }
  ratios.sort((a, b) => a - b);
  const strokeRatio = ratios.length ? ratios[ratios.length >> 1] : 0;
  const heavy = strokeRatio > HEAVY_RATIO;

  let capPx = seg.estimates.capHeight;
  if (!(capPx > 0)) capPx = Math.max(...seg.cells.map((c) => boxH(c.bbox)));
  const scale = targetCap / capPx;

  const cells: TracedCell[] = [];
  for (let ci = 0; ci < seg.cells.length; ci++) {
    const cell = seg.cells[ci];
    const line = seg.lines[cell.lineIndex];
    const pad = 1;
    const cm = compositeMask(cell.components, cell.bbox, pad);
    const toFont = (px: number, py: number): Vec => [
      SIDEBEARING + (cm.originX + px - cell.bbox.x0) * scale,
      (line.baseline - (cm.originY + py)) * scale,
    ];
    let glyph: Glyph;
    if (opts.mode === 'strokes') {
      // exact outline first, then the font-import skeletoniser (spur pruning, end extension, cap detection)
      const outline = await outlineGlyph(cm, toFont);
      glyph = outline.contours?.length ? outlineToStrokes(outline) : strokeGlyph(cm, toFont, scale);
      if (glyph.kind !== 'stroke' || !glyph.strokes?.length) glyph = strokeGlyph(cm, toFont, scale);
      glyph.source = 'traced';
    } else {
      glyph = await outlineGlyph(cm, toFont);
    }
    glyph.advance = Math.round(inkWidth(glyph) + 2 * SIDEBEARING);
    cells.push({
      cellIndex: ci,
      lineIndex: cell.lineIndex,
      glyph,
      thumbnail: thumbnailOf(cell),
      bbox: { x0: Math.round(cell.bbox.x0 / up), y0: Math.round(cell.bbox.y0 / up), x1: Math.round(cell.bbox.x1 / up), y1: Math.round(cell.bbox.y1 / up) },
    });
  }
  return {
    cells,
    lines: seg.lines.length,
    estimates: { capHeight: capPx * scale, xHeight: seg.estimates.xHeight * scale },
    scale: scale * up, // font units per SOURCE pixel
    threshold,
    info,
    inkBy,
    inverted,
    heavy,
    strokeRatio,
  };
}

/**
 * Turn the picture into a grey image in which ink is below `cut`. By
 * brightness that is the picture itself; by colour it is made from how much
 * each pixel differs from the paper. `threshold` is what the user's slider
 * stands for in either case.
 */
export function findInk(img: ImageLike, opts: Pick<TraceOptions, 'inkBy' | 'inkColor' | 'threshold' | 'invert'>): { gray: Float32Array; cut: number; threshold: number; inkBy: 'brightness' | 'color'; inverted: boolean } {
  const { width: w, height: h } = img;
  const gray = toGray(img), otsu = otsuThreshold(gray);
  const want = opts.inkColor ? 'color' : opts.inkBy ?? 'auto';
  const rgb = want === 'brightness' ? null : toRgb(img);
  if (rgb) {
    const { score, range } = colorScore(rgb, w, h, opts.inkColor);
    const auto = opts.inkColor ? 127.5 : otsuThreshold(score);
    if (want === 'color' || colorIsClearer(gray, otsu, score, auto, range)) {
      const threshold = opts.threshold ?? auto, inverted = opts.invert === true;
      const mask = binarize(score, threshold, inverted);
      return { gray: refineEdges(rgb, mask, w, h), cut: 127.5, threshold, inkBy: 'color', inverted };
    }
  }
  const threshold = opts.threshold ?? otsu;
  const inverted = opts.invert === undefined || opts.invert === 'auto' ? detectLightOnDark(gray, w, h, threshold) : opts.invert;
  return { gray, cut: threshold, threshold, inkBy: 'brightness', inverted };
}

/** Does colour tell ink from paper clearly better than brightness? Brightness keeps the finer detail, so it wins a tie. */
function colorIsClearer(gray: Float32Array, grayThr: number, score: Float32Array, scoreThr: number, range: number): boolean {
  const c = separation(score, scoreThr);
  if ((c.contrast / 255) * range < MIN_COLOR_CONTRAST || c.quality < 0.75) return false;
  return c.quality > separation(gray, grayThr).quality + 0.05;
}

/** Bilinear upscale of a grayscale image by an integer factor. */
export function upscaleGray(gray: Float32Array, w: number, h: number, f: number): { gray: Float32Array; w: number; h: number } {
  const W = w * f, H = h * f;
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const sy = Math.min(h - 1, Math.max(0, (y + 0.5) / f - 0.5)), y0 = Math.floor(sy), y1 = Math.min(h - 1, y0 + 1), ty = sy - y0;
    for (let x = 0; x < W; x++) {
      const sx = Math.min(w - 1, Math.max(0, (x + 0.5) / f - 0.5)), x0 = Math.floor(sx), x1 = Math.min(w - 1, x0 + 1), tx = sx - x0;
      const a = gray[y0 * w + x0], b = gray[y0 * w + x1], c = gray[y1 * w + x0], d = gray[y1 * w + x1];
      out[y * W + x] = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
    }
  }
  return { gray: out, w: W, h: H };
}

/**
 * Light ink on dark paper? Three signals, any one wins:
 *  - the corner patches are dark (paper shows in the corners even on tight crops),
 *  - most of the image is dark,
 *  - the largest dark component is a solid slab covering most of the image
 *    (white letters punched out of a black background), as opposed to a thin
 *    frame or halo mesh (large bbox, tiny fill) which must NOT invert.
 */
export function detectLightOnDark(gray: Float32Array, w: number, h: number, threshold: number): boolean {
  const patch = Math.max(2, Math.floor(Math.min(w, h) * 0.03));
  let darkCorners = 0;
  for (const [cx, cy] of [[0, 0], [w - patch, 0], [0, h - patch], [w - patch, h - patch]] as [number, number][]) {
    let d = 0;
    for (let y = cy; y < cy + patch; y++) for (let x = cx; x < cx + patch; x++) if (gray[y * w + x] < threshold) d++;
    if (d / (patch * patch) > 0.7) darkCorners++;
  }
  if (darkCorners >= 3) return true;
  let dark = 0;
  for (let i = 0; i < gray.length; i += 7) if (gray[i] < threshold) dark++;
  if (dark / Math.ceil(gray.length / 7) > 0.55) return true;
  // slab test on a downsampled mask (cheap even for big photos)
  const f = Math.max(1, Math.ceil(Math.max(w, h) / 300));
  const sw = Math.floor(w / f), sh = Math.floor(h / f);
  const small = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) small[y * sw + x] = gray[(y * f) * w + x * f] < threshold ? 1 : 0;
  let best = 0;
  for (const c of connectedComponents(small, sw, sh)) {
    const area = boxW(c.bbox) * boxH(c.bbox);
    const fill = c.pixels / Math.max(1, area);
    if (area > 0.45 * sw * sh && fill > 0.5) best = Math.max(best, fill);
  }
  return best > 0;
}
function thumbnailOf(cell: Cell): TracedCell['thumbnail'] {
  const cm = compositeMask(cell.components, cell.bbox, 0);
  return { width: cm.width, height: cm.height, mask: cm.mask };
}

function strokeGlyph(cm: { width: number; height: number; mask: Uint8Array }, toFont: (x: number, y: number) => Vec, scale: number): Glyph {
  const { width: W, height: H, mask } = cm;
  const skel = zhangSuen(mask, W, H);
  const polys = skeletonToPolylines(skel, W, H, { minSpur: 6 });
  const dt = distanceTransform(mask, W, H);
  const strokes: Stroke[] = [];
  for (const poly of polys) {
    if (poly.length === 0) continue;
    let pts: Vec[] = poly.length >= 3 ? simplifyRDP(poly, 1.5) : poly.slice();
    if (pts.length >= 3) pts = smoothResample(pts, 4);
    const points: StrokePoint[] = pts.map(([px, py]) => {
      const hw = Math.max(0.5, sampleField(dt, W, H, px, py) - 0.5);
      const [x, y] = toFont(px, py);
      return { x, y, w: clamp(hw * scale, MIN_HALF_W, MAX_HALF_W) };
    });
    strokes.push({ id: uid('s'), points, cap: 'round' });
  }
  return { char: '', unicode: 0, advance: 0, source: 'traced', kind: 'stroke', strokes };
}

async function outlineGlyph(cm: { width: number; height: number; mask: Uint8Array }, toFont: (x: number, y: number) => Vec): Promise<Glyph> {
  const rgba = maskToRgba(cm.mask, cm.width, cm.height);
  // alphamax < 1 keeps geometric corners crisp; curves still get optimised
  const raw = await traceOutline(rgba, { turdsize: 2, alphamax: 0.6, opttolerance: 0.2 });
  const mapped: Contour[] = raw.map((c) => ({ points: c.points.map(([x, y]) => toFont(x, y)) }));
  // the y flip reverses winding; union normalises outer = CCW, holes = CW
  const contours = cleanContours(unionContours(mapped), 40, 0.6);
  return { char: '', unicode: 0, advance: 0, source: 'traced', kind: 'outline', contours };
}

function inkWidth(g: Glyph): number {
  if (g.kind === 'stroke' && g.strokes?.length) {
    const b = bboxStrokes(g.strokes);
    return Math.max(0, b.maxX - b.minX);
  }
  if (g.kind === 'outline' && g.contours?.length) {
    const b = bboxContours(g.contours);
    return Math.max(0, b.maxX - b.minX);
  }
  return 0;
}

export interface Labelling {
  glyphs: Glyph[];
  /** per cell (by cellIndex order): the char it receives, or null */
  assigned: (string | null)[];
  /** cells left without a letter */
  missing: number;
  /** typed letters with no cell */
  extra: number;
}

/**
 * Assign characters to traced cells in reading order, skipping whitespace in
 * `text` and any cell index in `skipped`. Reports the mismatch either way.
 */
export function labelCellsDetailed(cells: TracedCell[], text: string, skipped: ReadonlySet<number> = new Set(), overrides: ReadonlyMap<number, string> = new Map()): Labelling {
  const chars = Array.from(text).filter((c) => !/\s/u.test(c));
  const sorted = cells.slice().sort((a, b) => a.cellIndex - b.cellIndex);
  const glyphs: Glyph[] = [];
  const assigned: (string | null)[] = [];
  let ci = 0;
  for (const cell of sorted) {
    if (skipped.has(cell.cellIndex)) { assigned.push(null); continue; }
    const over = overrides.get(cell.cellIndex);
    if (!over && ci >= chars.length) { assigned.push(null); continue; }
    const ch = over ?? chars[ci++];
    const g = cell.glyph;
    g.char = ch;
    g.unicode = ch.codePointAt(0) ?? 0;
    g.advance = Math.round(inkWidth(g) + 2 * SIDEBEARING);
    glyphs.push(g);
    assigned.push(ch);
  }
  const usable = sorted.filter((c) => !skipped.has(c.cellIndex) && !overrides.has(c.cellIndex)).length;
  return { glyphs, assigned, missing: Math.max(0, usable - chars.length), extra: Math.max(0, chars.length - usable) };
}

/** Back-compat: just the labelled glyphs. */
export function labelCells(cells: TracedCell[], text: string, skipped?: ReadonlySet<number>, overrides?: ReadonlyMap<number, string>): Glyph[] {
  return labelCellsDetailed(cells, text, skipped, overrides).glyphs;
}

/** Browser only: decode an image Blob/File into an RGBA buffer. */
export async function fileToImageData(file: Blob): Promise<{ width: number; height: number; data: Uint8ClampedArray }> {
  const bmp = await createImageBitmap(file);
  const w = bmp.width, h = bmp.height;
  let ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
  if (typeof OffscreenCanvas !== 'undefined') {
    ctx = new OffscreenCanvas(w, h).getContext('2d');
  } else {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    ctx = c.getContext('2d');
  }
  if (!ctx) throw new Error('2D canvas not available');
  ctx.drawImage(bmp, 0, 0);
  const id = ctx.getImageData(0, 0, w, h);
  bmp.close?.();
  return { width: w, height: h, data: id.data };
}

