/** Everything the Python builder needs for the variable font: axes, names, and the stored shapes per location. */
import type { FontProject } from '../../core/glyph';
import { stackToDna } from '../../fx/stack';
import { glyphName } from '../otf';
import { VarDesign, eachLetter, toRings } from './design';
import type { NormLoc } from './model';
import type { VarAxisTag } from './masters';
import type { VarMaster, VarPayload } from './index';

export async function buildVarPayload(project: FontProject, tags: VarAxisTag[], onProgress?: (done: number, total: number) => void): Promise<VarPayload> {
  const design = new VarDesign(stackToDna(project.fx), tags);
  const glyphs = Object.values(project.glyphs).filter((g) => (g.strokes?.length ?? 0) + (g.contours?.length ?? 0) > 0);
  const names = glyphs.map((g) => glyphName(g.char, g.unicode));
  const unicodes: Record<string, number> = {};
  glyphs.forEach((g, i) => { unicodes[names[i]] = g.unicode; });
  // every letter says where it needs a stored shape; shapes at the same place share a master
  const masters = new Map<string, VarMaster>();
  const master = (loc: NormLoc): VarMaster => {
    const location = design.toUser(loc), key = JSON.stringify(location);
    let m = masters.get(key);
    if (!m) masters.set(key, m = { location, glyphs: {} });
    return m;
  };
  for (const loc of [{}, ...design.sides]) master(loc);
  await eachLetter(glyphs, (g, i) => {
    const plan = design.plan(g), sizes = design.sizes(plan.st);
    plan.locs.forEach((loc, k) => {
      const shape = plan.shapes[k];
      master(loc).glyphs[names[i]] = { advance: Math.max(1, Math.round(shape[shape.length - 1])), contours: toRings(shape, sizes).map((r) => r.map(([x, y]) => [Math.round(x), Math.round(y)] as [number, number])) };
    });
  }, { onProgress });
  const m = project.metrics;
  return {
    familyName: project.name || 'FontLab Var', styleName: 'Regular',
    upm: 1000, ascender: m.ascender, descender: m.descender, xHeight: m.xHeight, capHeight: m.capHeight,
    axes: design.axes, glyphOrder: ['.notdef', 'space', ...names], unicodes, masters: [...masters.values()],
  };
}
