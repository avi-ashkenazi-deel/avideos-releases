import { h, slider, toast, iconButton, help } from '../dom';
import { icon } from '../icons';
import { store } from '../state';
import { scheduleBuild } from '../buildClient';
import { FX, FX_ORDER } from '../../fx/registry';
import { newGroup, newLayer, mutateStack, newStack, randomStack } from '../../fx/stack';
import type { FxStack } from '../../fx/types';
import { xyPad } from './pad';
import { styleSlider } from './styleSlider';
import { provideCommands } from '../palette';
import { NO_ZONE, ZONE_RANGE } from '../../fx/zone';
import { editZone, zoneLayer } from '../zoneEdit';
import { PRESETS } from '../../fx/presets';
import type { FxGroup, FxLayer, GroupOp } from '../../fx/types';

const OPS: { op: GroupOp; label: string; hint: string }[] = [
  { op: 'union', label: 'add to', hint: 'merge this layer set with the result so far' },
  { op: 'subtract', label: 'cut from', hint: 'cut this layer set out of the result so far' },
  { op: 'intersect', label: 'keep only', hint: 'keep only where both overlap' },
  { op: 'xor', label: 'xor with', hint: 'keep where exactly one is inked' },
];
const STAGE_LABEL: Record<string, string> = { skeleton: 'strokes', outline: 'shape', raster: 'texture', warp: 'warp', wreck: 'destroyer' };
/** Menu categories: a playful name, then the plain one. */
const CATS: { id: string; label: string; match: (t: string) => boolean }[] = [
  { id: 'skeleton', label: 'Limber up · strokes', match: (t) => FX[t].def.stage === 'skeleton' },
  { id: 'crisp', label: 'Clean cuts · sharp edits', match: (t) => FX[t].def.stage === 'outline' && !!FX[t].def.crisp && !FX[t].def.category },
  { id: 'warp', label: 'Bend it · warps', match: (t) => FX[t].def.category === 'warp' },
  { id: 'shape', label: 'Mess it up · shape', match: (t) => FX[t].def.stage === 'outline' && !FX[t].def.crisp && !FX[t].def.category },
  { id: 'wreck', label: 'Wreck it · destroyers', match: (t) => FX[t].def.category === 'wreck' },
  { id: 'raster', label: 'Grind it · texture', match: (t) => FX[t].def.stage === 'raster' },
];

/** Effects: preset dropdown + an ordered list of effects; mask groups behind Advanced. */
export function effectsPanel(): HTMLElement {
  const list = h('div', { class: 'fxgroups' });
  const changed = (delay = 60) => { store.emit('fx'); scheduleBuild(delay); };
  let dragging: { gi: number; li: number } | null = null;
  let advanced = store.project.fx.groups.length > 1;

  const render = () => {
    const fx = store.project.fx;
    if (fx.groups.length > 1) advanced = true;
    advToggle.checked = advanced;
    list.replaceChildren(...fx.groups.map((g, gi) => groupCard(g, gi)));
    syncZone(); syncFold();
    addGroupBtn.style.display = advanced ? '' : 'none';
  };

  // fold or open all effects at once
  const allLayers = () => store.project.fx.groups.flatMap((g) => g.layers);
  const foldAll = h('button', { type: 'button', class: 'foldall', 'data-testid': 'fx-fold-all', onClick: () => { const shut = allLayers().some((l) => !folded.has(l.id)); folded.clear(); if (shut) for (const l of allLayers()) folded.add(l.id); render(); } });
  const syncFold = () => { const ls = allLayers(); foldAll.style.display = ls.length > 1 ? '' : 'none'; foldAll.textContent = ls.some((l) => !folded.has(l.id)) ? 'Fold all' : 'Open all'; };

  const moveLayer = (from: { gi: number; li: number }, to: { gi: number; li: number }) => {
    const fx = store.project.fx;
    const [l] = fx.groups[from.gi].layers.splice(from.li, 1);
    if (!l) return;
    let li = to.li;
    if (from.gi === to.gi && from.li < li) li--;
    fx.groups[to.gi].layers.splice(Math.max(0, Math.min(li, fx.groups[to.gi].layers.length)), 0, l);
    dragging = null;
    render(); changed(0);
  };

  const addSelect = (g: FxGroup) => {
    const sel = h('select', { class: 'addsel', 'aria-label': 'Add effect' }, h('option', { value: '' }, 'Add effect…'),
      ...CATS.map((c) => h('optgroup', { label: c.label }, ...FX_ORDER.filter(c.match).map((t) => h('option', { value: t, title: FX[t].def.hint }, FX[t].def.label + (FX[t].def.slow ? ' (slow)' : ''))))).filter((og) => og.childElementCount > 0));
    sel.addEventListener('change', () => { if (!sel.value) return; g.layers.push(newLayer(sel.value)); sel.value = ''; render(); changed(0); });
    return sel;
  };

  const groupCard = (g: FxGroup, gi: number): HTMLElement => {
    const fx = store.project.fx;
    const rows = h('div', { class: 'fxlayers' }, ...g.layers.map((l, li) => layerRow(g, gi, l, li)));
    if (!g.layers.length) rows.append(h('div', { class: 'fxempty' }, gi === 0 ? 'No effects yet. Pick a preset above or add one below.' : 'Empty: this set is the original letter.'));
    const head = h('div', { class: 'fxhead' });
    if (advanced) {
      const enable = h('input', { type: 'checkbox', checked: g.enabled, title: 'enable this set' });
      enable.addEventListener('change', () => { g.enabled = enable.checked; changed(0); });
      head.append(enable, h('strong', {}, gi === 0 ? 'Base' : `Set ${gi + 1}`));
      if (gi > 0) {
        const opSel = h('select', { class: 'opsel', 'aria-label': 'how this set combines' }, ...OPS.map((o) => h('option', { value: o.op, selected: o.op === g.op, title: o.hint }, o.label)));
        opSel.addEventListener('change', () => { g.op = opSel.value as GroupOp; changed(0); });
        head.append(opSel, h('small', { class: 'muted' }, 'the result so far'), help('A set starts again from the original letter, runs its own effects, then combines with everything above it. Example: Inflate in the base, an empty set that “cuts from” = a hollow halo.'));
        head.append(h('span', { class: 'spacer' }), iconButton('x', 'Remove set', () => { fx.groups.splice(gi, 1); render(); changed(0); }, { iconOnly: true }));
      } else head.append(h('span', { class: 'spacer' }));
    }
    const card = h('div', { class: 'fxgroup' + (g.enabled ? '' : ' off') + (advanced ? ' adv' : ''), 'data-gi': gi }, head, rows, h('div', { class: 'row' }, addSelect(g)));
    card.addEventListener('dragover', (e) => e.preventDefault());
    card.addEventListener('drop', (e) => { e.preventDefault(); if (dragging) moveLayer(dragging, { gi, li: g.layers.length }); });
    return card;
  };

  /** effects folded down to their name */
  const folded = new Set<string>();
  const layerRow = (g: FxGroup, gi: number, l: FxLayer, li: number): HTMLElement => {
    const impl = FX[l.type];
    const enable = h('input', { type: 'checkbox', checked: l.enabled, title: 'enable' });
    enable.addEventListener('change', () => { l.enabled = enable.checked; row.classList.toggle('off', !l.enabled); changed(0); });
    const up = iconButton('up', 'Move up', () => { if (li > 0) moveLayer({ gi, li }, { gi, li: li - 1 }); }, { iconOnly: true, cls: 'icon quiet' });
    const down = iconButton('down', 'Move down', () => { if (li < g.layers.length - 1) moveLayer({ gi, li }, { gi, li: li + 2 }); }, { iconOnly: true, cls: 'icon quiet' });
    const del = iconButton('x', 'Remove effect', () => { g.layers.splice(li, 1); render(); changed(0); }, { iconOnly: true, cls: 'icon quiet' });
    const handle = h('span', { class: 'handle', draggable: true, title: 'drag to reorder' }, icon('grip', 14));
    handle.addEventListener('dragstart', (e) => { dragging = { gi, li }; (e as DragEvent).dataTransfer?.setData('text/plain', l.id); });
    const params = h('div', { class: 'fxparams' }, ...impl.def.params.map((p) => {
      const isToggle = p.step >= 1 && p.max - p.min <= 1 && p.min === 0;
      if (isToggle) {
        const cb = h('input', { type: 'checkbox', checked: !!l.params[p.key] });
        cb.addEventListener('change', () => { l.params[p.key] = cb.checked ? 1 : 0; changed(0); });
        return h('label', { class: 'toggle' }, cb, ' ', p.label);
      }
      const r = slider(p.label, { min: p.min, max: p.max, step: p.step, value: l.params[p.key] ?? p.default, def: p.default, onInput: (v) => { l.params[p.key] = v; changed(impl.def.slow ? 250 : 60); }, format: (v) => (p.step < 0.01 ? v.toFixed(3) : p.step < 1 ? v.toFixed(2) : v.toFixed(0)) });
      r.dataset.key = p.key;
      if (p.hint) r.title = p.hint;
      return r;
    }));
    // zone: the effect only inside a circle on the letter
    const zoneBtn = NO_ZONE.has(l.type) ? null : iconButton('zone', l.zone ? 'Move the zone' : 'Only part of the letter', () => {
      if (zoneLayer()?.id === l.id) { editZone(null); return; }
      const had = !!l.zone;
      editZone(l);
      if (!had) { render(); changed(0); }
    }, { iconOnly: true, cls: 'icon zonebtn', title: 'Zone: let this effect work only inside a circle you place on the letter', testid: 'fx-zone' });
    let zoneBox: HTMLElement | null = null;
    if (l.zone) {
      const Z = (key: 'x' | 'y' | 'r' | 'soft', label: string, step: number, lo: number, hi: number, format: (v: number) => string) => {
        const s = slider(label, { min: lo, max: hi, step, value: l.zone![key], onInput: (v) => { l.zone = { ...l.zone!, [key]: v }; store.emit('zone:moved'); changed(impl.def.slow ? 250 : 60); }, format });
        s.dataset.zone = key;
        return s;
      };
      zoneBox = h('div', { class: 'zonebox', 'data-testid': 'zone-box' },
        Z('r', 'Zone size', 5, ZONE_RANGE.r[0], 800, (v) => v.toFixed(0)), Z('soft', 'Soft edge', 0.01, 0, 1, (v) => Math.round(v * 100) + '%'),
        Z('x', 'Across', 0.01, -0.5, 1.5, (v) => Math.round(v * 100) + '%'), Z('y', 'Up', 5, -300, 1000, (v) => v.toFixed(0)),
        h('button', { type: 'button', class: 'chip', 'data-testid': 'zone-remove', onClick: () => { delete l.zone; if (zoneLayer() === null) editZone(null); render(); changed(0); } }, 'Use on the whole letter'));
    }
    const name = h('button', { type: 'button', class: 'fxname', title: `${impl.def.hint ?? impl.def.label}. Click to fold.`, 'aria-expanded': String(!folded.has(l.id)), 'data-testid': 'fx-fold', onClick: () => {
      const shut = !folded.has(l.id);
      if (shut) folded.add(l.id); else folded.delete(l.id);
      row.classList.toggle('folded', shut); name.setAttribute('aria-expanded', String(!shut)); syncFold();
    } }, impl.def.label);
    const row = h('div', { class: 'fxlayer' + (l.enabled ? '' : ' off') + (folded.has(l.id) ? ' folded' : '') + ' stage-' + impl.def.stage, 'data-type': l.type, 'data-layer': l.id },
      h('div', { class: 'fxrow' }, handle, enable, name, h('span', { class: 'stage' }, STAGE_LABEL[impl.def.category ?? impl.def.stage]),
        impl.def.crisp ? h('span', { class: 'tag crisp', title: 'keeps corners sharp' }, 'crisp') : null,
        impl.def.slow ? h('span', { class: 'tag' }, 'slow') : null,
        impl.def.variable ? h('span', { class: 'tag var', title: 'can be a variable-font axis' }, 'VF') : null,
        h('span', { class: 'spacer' }), zoneBtn, up, down, del),
      params, zoneBox);
    row.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); row.classList.add('over'); });
    row.addEventListener('dragleave', () => row.classList.remove('over'));
    row.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); row.classList.remove('over'); if (dragging) moveLayer(dragging, { gi, li }); });
    return row;
  };

  // the circle on the canvas and the sliders here show the same zone
  const syncZone = () => {
    const on = zoneLayer();
    for (const el of list.querySelectorAll<HTMLElement>('.fxlayer')) {
      const active = !!on && el.dataset.layer === on.id;
      el.querySelector('.zonebtn')?.classList.toggle('primary', active);
      if (active) for (const s of el.querySelectorAll<HTMLElement>('[data-zone]')) (s as any).setValue(on!.zone![s.dataset.zone as 'x']);
    }
  };
  store.subscribe((ev) => { if (ev === 'zone:edit' || ev === 'zone:moved') syncZone(); });

  // preset dropdown
  const presetSel = h('select', { id: 'preset', 'aria-label': 'Preset' }, h('option', { value: '' }, 'Preset…'), ...Object.keys(PRESETS).map((n) => h('option', { value: n }, n)));
  presetSel.addEventListener('change', () => { if (!presetSel.value) return; applyPreset(presetSel.value); });
  store.subscribe((ev) => { if (ev === 'fx') presetSel.value = ''; });

  const seedInput = h('input', { type: 'number', value: store.project.fx.seed, min: 0, step: 1, class: 'seed', 'aria-label': 'Seed' });
  seedInput.addEventListener('change', () => { store.project.fx.seed = parseInt(seedInput.value) || 0; changed(0); });
  const bypass = h('input', { type: 'checkbox', checked: store.bypassFx, id: 'bypassfx' });
  bypass.addEventListener('change', () => { store.bypassFx = bypass.checked; store.emit('fx'); scheduleBuild(0); });
  store.subscribe((ev) => { if (ev === 'bypass') bypass.checked = store.bypassFx; });
  const advToggle = h('input', { type: 'checkbox', checked: advanced, id: 'fxadv' });
  advToggle.addEventListener('change', () => { advanced = advToggle.checked; if (!advanced && store.project.fx.groups.length > 1) { if (!confirm('Turning Advanced off removes the extra sets. Continue?')) { advToggle.checked = true; return; } store.project.fx.groups = store.project.fx.groups.slice(0, 1); changed(0); } render(); });
  let lastStack: FxStack | null = null;
  const backBtn = iconButton('undo', 'Back', () => { if (!lastStack) return; store.project.fx = lastStack; lastStack = null; backBtn.style.display = 'none'; seedInput.value = String(store.project.fx.seed); render(); changed(0); }, { iconOnly: true, title: 'Back to the effects you had before Randomize', testid: 'btn-fx-back' });
  backBtn.style.display = 'none';
  const randomBtn = iconButton('sparkle', 'Randomize', () => {
    lastStack = store.project.fx;
    const s = Math.floor(Math.random() * 1e6);
    const probeGlyph = store.project.glyphs[store.selected] ?? Object.values(store.project.glyphs)[0];
    store.project.fx = randomStack(s, undefined, Math.random, probeGlyph ? { glyph: probeGlyph, metrics: store.project.metrics } : undefined);
    seedInput.value = String(s);
    backBtn.style.display = '';
    render(); changed(0);
  }, { title: 'Throw the dice: 2 to 4 random effects with random settings. Back undoes it.', testid: 'btn-randomize' });
  const clearBtn = iconButton('reset', 'Clear effects', () => { store.project.fx = newStack(store.project.fx.seed); render(); changed(0); });
  const addGroupBtn = iconButton('layers', 'Add a set', () => { store.project.fx.groups.push(newGroup('subtract')); render(); changed(0); toast('New set: starts from the original letter and is cut from the result. Change “cut from” to combine differently.'); }, { testid: 'btn-add-group' });

  // two-axis drag pad
  const pad = xyPad((layerId, key, v) => {
    const r = list.querySelector<HTMLElement>(`.fxlayer[data-layer="${CSS.escape(layerId)}"] .slider[data-key="${CSS.escape(key)}"]`);
    (r as any)?.setValue?.(v);
  });
  pad.style.display = 'none';
  const padBtn = iconButton('sliders', 'XY pad', () => {
    const on = pad.style.display === 'none';
    pad.style.display = on ? '' : 'none';
    padBtn.classList.toggle('primary', on);
    padBtn.setAttribute('aria-pressed', String(on));
    if (on) (pad as any).refresh();
  }, { title: 'Drag on a pad to change two effect settings at once', testid: 'btn-pad' });
  // colour font (COLR/CPAL layers)
  const colorBox = h('div', { class: 'colorbox', 'data-testid': 'colorbox' });
  const MODES: { id: 'strokes' | 'stripes' | 'shadow' | 'outline'; label: string; amount?: string; hint: string }[] = [
    { id: 'strokes', label: 'Strokes', hint: 'Each stroke you drew gets its own colour; letters with one part take turns' },
    { id: 'stripes', label: 'Stripes', amount: 'Bands', hint: 'Horizontal bands that line up across all letters' },
    { id: 'shadow', label: 'Shadow', amount: 'Offset', hint: 'A shifted copy behind each letter in the second colour' },
    { id: 'outline', label: 'Outline', amount: 'Thickness', hint: 'A rim around each letter in the second colour' },
  ];
  const renderColor = () => {
    const c = store.project.color;
    const on = h('input', { type: 'checkbox', checked: c.enabled, id: 'coloron', 'data-testid': 'chk-color' });
    on.addEventListener('change', () => { c.enabled = on.checked; renderColor(); changed(0); });
    const head = h('div', { class: 'row' }, h('label', { class: 'toggle', for: 'coloron' }, on, ' Colour font'), help('Splits every letter into coloured layers and exports a real colour font (COLR). Apps without colour-font support show the plain letter. Variable fonts stay one colour.'));
    if (!c.enabled) { colorBox.replaceChildren(head); return; }
    const mode = h('select', { 'aria-label': 'Colour mode', 'data-testid': 'color-mode' }, ...MODES.map((m) => h('option', { value: m.id, title: m.hint, selected: m.id === c.mode }, m.label)));
    mode.addEventListener('change', () => { c.mode = mode.value as typeof c.mode; renderColor(); changed(0); });
    const swatches = h('div', { class: 'swatches' }, ...c.palette.map((hex, i) => {
      const inp = h('input', { type: 'color', value: hex, 'aria-label': `Colour ${i + 1}`, title: i === 0 ? 'Main colour' : `Colour ${i + 1}` });
      inp.addEventListener('input', () => { c.palette[i] = inp.value; changed(150); });
      return inp;
    }));
    if (c.palette.length < 8) swatches.append(iconButton('plus', 'Add colour', () => { c.palette.push(['#8e44ec', '#ff8a1f', '#00c2a8', '#ff2d92', '#a2845e', '#00b8d9'][c.palette.length % 6]); renderColor(); changed(0); }, { iconOnly: true, cls: 'icon' }));
    if (c.palette.length > 2) swatches.append(iconButton('x', 'Remove last colour', () => { c.palette.pop(); renderColor(); changed(0); }, { iconOnly: true, cls: 'icon' }));
    const def = MODES.find((m) => m.id === c.mode)!;
    const amount = def.amount ? slider(def.amount, { min: 0, max: 1, step: 0.01, value: c.amount, onInput: (v) => { c.amount = v; changed(150); }, format: (v) => Math.round(v * 100) + '%' }) : null;
    colorBox.replaceChildren(head, h('div', { class: 'row' }, h('label', {}, 'Mode ', mode), swatches), ...(amount ? [amount] : []), h('small', { class: 'muted' }, def.hint));
  };
  renderColor();
  store.subscribe((ev) => { if (ev === 'project:loaded' || ev === 'fx:external') renderColor(); });
  const applyPreset = (n: string) => { store.project.fx = PRESETS[n](store.project.fx.seed); render(); changed(0); };
  provideCommands(() => [
    { group: 'Effects', label: 'Randomize effects', icon: 'sparkle', words: 'dice surprise', run: () => randomBtn.click() },
    { group: 'Effects', label: 'Clear effects', icon: 'reset', words: 'remove none', run: () => clearBtn.click() },
    { group: 'Effects', label: store.bypassFx ? 'Show the effects' : 'Show the original letters', icon: 'eye', words: 'bypass before after', run: () => bypass.click() },
    ...Object.keys(PRESETS).map((n) => ({ group: 'Presets', label: n, icon: 'wand' as const, words: 'preset look', run: () => applyPreset(n) })),
    ...FX_ORDER.map((t) => ({ group: 'Add an effect', label: FX[t].def.label, icon: 'plus' as const, words: `effect ${FX[t].def.hint ?? ''}`, run: () => { store.project.fx.groups[0].layers.push(newLayer(t)); render(); changed(0); } })),
  ]);
  const panel = h('section', { class: 'panel effects' },
    h('div', { class: 'card' }, h('h2', {}, 'Effects', help('Effects run top to bottom on every letter. Reorder by dragging. Crisp effects keep corners sharp; textures go through a bitmap. Click an effect’s name to fold it. On a slider: drag anywhere, click the number to type one, double-click to reset.'), h('span', { class: 'spacer' }), foldAll),
    h('div', { class: 'row' }, presetSel, padBtn, h('label', { class: 'toggle', for: 'bypassfx' }, bypass, ' Show original', help('Preview and export the letters exactly as drawn or imported, ignoring every effect. Turns on by itself after a font import.'))),
    pad),
    styleSlider(),
    h('div', { class: 'card' }, list),
    h('div', { class: 'card' }, h('h2', {}, 'Variations', help('Same effects, different result: roll the random parts again, nudge every slider, or throw the dice for a new set.')), h('div', { class: 'row fxdice' },
      h('label', {}, 'Seed ', seedInput),
      iconButton('shuffle', 'Shuffle seed', () => { const s = Math.floor(Math.random() * 1e6); seedInput.value = String(s); store.project.fx.seed = s; changed(0); }, { title: 'Random effects get a new roll; same seed = same result' }),
      iconButton('dice', 'Mutate', () => { mutateStack(store.project.fx); render(); changed(0); }, { title: 'Nudge every slider a little' }),
      randomBtn, backBtn,
      clearBtn,
    )),
    h('div', { class: 'card' }, colorBox,
    h('div', { class: 'row advrow' }, h('label', { class: 'toggle', for: 'fxadv' }, advToggle, ' Advanced: sets', help('Sets let one stack of effects be cut from, added to, or intersected with another. Most looks do not need them.')), addGroupBtn)),
  );
  store.subscribe((ev) => { if (ev === 'project:loaded' || ev === 'fx:external') { seedInput.value = String(store.project.fx.seed); render(); } });
  render();
  return panel;
}
