/**
 * Style slider: save a few looks of the font (each one a set of effects) as
 * stops on a ruler and slide between them. Between two stops the effect
 * settings are blended, so the whole typeface morphs from one look to the
 * next. Wherever the slider stands is simply the font's current effects, so
 * the preview, the tester and every export show that position.
 */
import { h, toast, iconButton, help } from '../dom';
import { icon } from '../icons';
import { store } from '../state';
import { liveRequest, liveFinish } from '../liveBuild';
import { MAX_STOPS, alignIds, clampPos, sameLook, stackAt, stopAt, type StyleStop } from '../../fx/blend';

/** seconds the Play animation takes from one stop to the next */
const SECONDS_PER_STOP = 1.8;

export function styleSlider(): HTMLElement {
  const styles = () => store.project.styles;
  /** this component is changing the effects itself */
  let applying = false;
  /** the effects were changed by hand since the slider last set them */
  let modified = false;
  let raf = 0;
  let dragging = false;

  const read = h('div', { class: 'styleread', 'aria-hidden': 'true' });
  const range = h('input', { type: 'range', class: 'stylerange', min: 0, max: 1, step: 0.01, value: 0, 'aria-label': 'Style', 'data-testid': 'style-range' });
  const ticks = h('div', { class: 'styleticks' });
  const rule = h('div', { class: 'stylerule', 'data-testid': 'style-rule' }, read, h('div', { class: 'styletrack' }, range), ticks);
  const hint = h('div', { class: 'fxempty stylehint', 'data-testid': 'style-hint' });
  const actions = h('div', { class: 'row styleactions' });
  const playBtn = iconButton('play', 'Play', () => (raf ? stopPlay() : startPlay()), { title: 'Run the slider back and forth', testid: 'style-play' });
  const saveBtn = iconButton('plus', 'Save look', () => saveLook(), { title: 'Save the effects as they are now as a stop on the slider', testid: 'style-save' });

  /** Put the slider at `pos` and make the effects what that position means. */
  const setPos = (pos: number, live: boolean) => {
    const s = styles();
    const fx = stackAt(s.stops, pos);
    if (!fx) return;
    s.pos = clampPos(s.stops, pos);
    fx.time = store.project.fx.time;
    store.project.fx = fx;
    modified = false;
    if (store.bypassFx) { store.bypassFx = false; store.emit('bypass'); } // "Show original" would hide what the slider does
    syncRead();
    if (!live) return;
    liveRequest();
    // while it moves: no stop is "the current one", and the effect list follows a few times a second
    actions.style.display = 'none';
    hint.style.display = 'none';
    const now = performance.now();
    if (now - listed > 120) { listed = now; applying = true; store.emit('fx:external'); applying = false; }
  };
  let listed = 0;
  /** After a drag, a jump or Play: one full build, and tell the rest of the app. */
  const commit = () => {
    applying = true;
    liveFinish();
    store.emit('fx:external'); // the effect list shows the blended settings
    store.emit('fx');
    applying = false;
    sync();
  };
  const jump = (i: number) => { stopPlay(false); setPos(i, false); commit(); };

  const syncRead = () => {
    const s = styles(), n = s.stops.length;
    if (n < 2) return;
    const near = s.stops[Math.round(s.pos)];
    read.textContent = `${near?.name ?? ''} ${s.pos.toFixed(2)}`;
    // centred in the middle, flush with the slider's ends: never sticks out of the panel
    const at = (s.pos / (n - 1)) * 100;
    read.style.left = `${at}%`;
    read.style.transform = `translateX(-${at}%)`;
    range.value = String(s.pos);
    range.setAttribute('aria-valuetext', read.textContent);
    for (const [i, el] of [...ticks.children].entries()) el.classList.toggle('on', Math.round(s.pos) === i);
  };

  const sync = () => {
    const s = styles(), n = s.stops.length;
    rule.style.display = n >= 2 ? '' : 'none';
    playBtn.style.display = n >= 2 ? '' : 'none';
    playBtn.replaceChildren(icon(raf ? 'pause' : 'play'), h('span', {}, raf ? 'Stop' : 'Play'));
    playBtn.classList.toggle('primary', !!raf);
    playBtn.setAttribute('aria-pressed', String(!!raf));
    saveBtn.disabled = n >= MAX_STOPS;
    if (n >= 2) {
      range.max = String(n - 1);
      rule.style.setProperty('--minor', String((n - 1) * 10));
      ticks.replaceChildren(...s.stops.map((st, i) => h('button', { type: 'button', class: 'styletick', style: { left: `${(i / (n - 1)) * 100}%` }, 'data-edge': i === 0 ? 'start' : i === n - 1 ? 'end' : '', 'data-testid': `style-stop-${i}`, title: `Go to “${st.name}”`, onClick: () => jump(i) }, st.name)));
      syncRead();
    }
    const on = stopAt(s.stops, s.pos);
    hint.style.display = '';
    if (n === 0) hint.textContent = 'Set up the effects you like and save the look. Change them, save another: a slider appears that morphs the whole font from one look to the next.';
    else if (n === 1) hint.textContent = `“${s.stops[0].name}” is saved. Now change the effects and save a second look to get the slider.`;
    else if (modified) hint.textContent = on >= 0 ? `The effects changed since “${s.stops[on].name}”. Update it or save a new look; moving the slider replaces them.` : 'The effects changed. Save them as a new look, or move the slider to drop them.';
    else if (on < 0) hint.textContent = `Between “${s.stops[Math.floor(s.pos)].name}” and “${s.stops[Math.floor(s.pos) + 1].name}”. Exports use this position; Save look keeps it as a stop.`;
    else hint.style.display = 'none';
    const st = on >= 0 ? s.stops[on] : n === 1 ? s.stops[0] : null;
    actions.replaceChildren();
    if (st) {
      actions.append(h('small', { class: 'muted' }, `“${st.name}”`));
      if (modified || n === 1) actions.append(iconButton('save', 'Update', () => updateStop(st), { title: 'Replace this look with the effects as they are now', testid: 'style-update' }));
      actions.append(
        iconButton('pen', 'Rename', () => renameStop(st), { testid: 'style-rename' }),
        iconButton('trash', 'Delete', () => deleteStop(st), { title: 'Remove this stop. The effects on screen stay as they are.', testid: 'style-delete' }),
      );
    }
    actions.style.display = st ? '' : 'none';
  };

  /** the current effects as a stop, with the ids of the same effects in the other stops */
  const snapshot = (skip?: StyleStop) => {
    let fx = store.project.fx;
    for (const other of styles().stops) if (other !== skip) fx = alignIds(fx, other.fx);
    fx = alignIds(fx, undefined); // always a copy
    fx.time = 0;
    return fx;
  };
  const changed = () => { applying = true; store.emit('fx:external'); store.emit('fx'); applying = false; sync(); };
  const askName = (title: string, suggestion: string) => { const v = prompt(title, suggestion); return v === null ? null : (v.trim() || suggestion).slice(0, 24); };

  const saveLook = () => {
    const s = styles();
    if (s.stops.length >= MAX_STOPS) { toast(`A slider holds up to ${MAX_STOPS} looks. Delete one first.`); return; }
    stopPlay(false);
    const name = askName('Name this look', `Look ${s.stops.length + 1}`);
    if (name === null) return;
    // next to where the slider stands, so the ruler keeps the order you made them in
    const at = s.stops.length ? Math.min(s.stops.length, Math.floor(s.pos) + 1) : 0;
    s.stops.splice(at, 0, { id: `st${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`, name, fx: snapshot() });
    setPos(at, false);
    changed();
    toast(s.stops.length === 1 ? `Saved “${name}”. Change the effects and save a second look.` : `Saved “${name}”. Drag the slider to morph between your looks.`);
  };
  const updateStop = (st: StyleStop) => { st.fx = snapshot(st); modified = false; changed(); toast(`“${st.name}” updated`); };
  const renameStop = (st: StyleStop) => { const name = askName('Rename this look', st.name); if (name === null) return; st.name = name; changed(); };
  const deleteStop = (st: StyleStop) => {
    const s = styles();
    stopPlay(false);
    s.stops = s.stops.filter((x) => x !== st);
    s.pos = clampPos(s.stops, Math.round(s.pos));
    recheck();
    changed();
  };

  // ---- dragging: the whole ruler is the handle (a thin thumb is hard to catch with a finger)
  const track = rule.querySelector<HTMLElement>('.styletrack')!;
  const posAt = (e: PointerEvent) => {
    const r = track.getBoundingClientRect();
    return (Math.min(1, Math.max(0, (e.clientX - r.left) / Math.max(1, r.width)))) * (styles().stops.length - 1);
  };
  track.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || styles().stops.length < 2) return;
    stopPlay(false);
    dragging = true;
    track.setPointerCapture(e.pointerId);
    range.focus({ preventScroll: true });
    e.preventDefault();
    setPos(posAt(e), true);
  });
  track.addEventListener('pointermove', (e) => { if (dragging) setPos(posAt(e), true); });
  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    // a release next to a stop lands on it
    const s = styles(), near = Math.round(s.pos);
    if (Math.abs(s.pos - near) < 0.03) setPos(near, false);
    commit();
  };
  track.addEventListener('pointerup', endDrag);
  track.addEventListener('pointercancel', endDrag);
  // keyboard: the range input itself (arrow keys, Home, End)
  range.addEventListener('input', () => { stopPlay(false); setPos(parseFloat(range.value), true); });
  range.addEventListener('change', () => { if (!dragging) commit(); });

  // ---- Play: back and forth along the ruler
  const startPlay = () => {
    const s = styles();
    if (s.stops.length < 2) return;
    let dir = s.pos >= s.stops.length - 1 ? -1 : 1, last = performance.now();
    const tick = (now: number) => {
      const max = styles().stops.length - 1;
      if (max < 1) { stopPlay(); return; }
      let p = styles().pos + (dir * Math.min(0.1, (now - last) / 1000)) / SECONDS_PER_STOP;
      last = now;
      if (p >= max) { p = max; dir = -1; } else if (p <= 0) { p = 0; dir = 1; }
      setPos(p, true);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    sync();
  };
  const stopPlay = (finish = true) => {
    if (!raf) return;
    cancelAnimationFrame(raf);
    raf = 0;
    if (finish) commit(); else sync();
  };

  const recheck = () => {
    const s = styles();
    const want = stackAt(s.stops, s.pos);
    modified = !!want && !sameLook(store.project.fx, want);
  };
  store.subscribe((ev) => {
    if (applying) return;
    if (ev === 'project:loaded' || ev === 'fx:external') { stopPlay(false); recheck(); sync(); }
    else if (ev === 'fx') { if (raf) stopPlay(false); recheck(); sync(); } // a preset, a slider, Randomize…
  });

  recheck();
  sync();
  return h('div', { class: 'stylebox', 'data-testid': 'stylebox' },
    h('div', { class: 'row stylehead' }, h('button', { type: 'button', class: 'fxname stylefold', 'data-testid': 'style-fold', 'aria-expanded': 'true', title: 'Click to fold', onClick: (e: MouseEvent) => { const b = e.currentTarget as HTMLElement; const shut = b.closest('.stylebox')!.classList.toggle('folded'); b.setAttribute('aria-expanded', String(!shut)); } }, 'Style slider'), help('Save two or more looks of your font and slide between them: the whole alphabet morphs. The position you leave the slider at is what gets exported.'), h('span', { class: 'spacer' }), playBtn, saveBtn),
    rule, hint, actions);
}
