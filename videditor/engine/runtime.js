/* ChopChop composition runtime.
 * Injected into a composition page by the server (?runtime=1). It makes the
 * page a deterministic, seekable video: given a time t, every clip's
 * visibility, every CSS/Web animation and every <video>/<audio> element is
 * set to exactly where it should be. The Studio player and the renderer both
 * drive the page through window.__videditor and postMessage.
 *
 * Composition format (plain HTML):
 *   <div id="stage" data-composition-id="launch" data-duration="6" data-width="1280" data-height="720" data-fps="30">
 *     <h1 id="title" class="clip" data-start="1" data-duration="4" data-track-index="2">Hello</h1>
 *   </div>
 * Clips: any element with data-start (seconds). data-duration (seconds, images default 3,
 * media default to source length). data-track-index = timeline lane. Media may set
 * data-media-start (offset into the file), data-volume (0..1), and data-fade-in /
 * data-fade-out (seconds the sound takes to rise at the clip's start / fall at its end). Animations: CSS
 * keyframes / Web Animations on or inside a clip run on the clip's local time.
 * Optional hooks: window.__seek = (t, local) => {} for custom JS scenes,
 * window.__timelines[id] with .seek()/.pause() for GSAP-style timelines.
 */
(() => {
  if (window.__videditor) return;
  // The runtime itself runs on the real clock; the composition's clock (engine/clock.js) follows the playhead.
  const RT = window.__vdClock?.native || { now: () => performance.now(), raf: (f) => requestAnimationFrame(f), caf: (id) => cancelAnimationFrame(id), setTimeout: (f, d) => setTimeout(f, d) };
  const num = (v, d = null) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? d : Number(v));
  const root = document.querySelector('[data-composition-id]') || document.body;
  const inRender = /[?&]render=1/.test(location.search);
  const measuring = inRender && /[?&]measure=1/.test(location.search); // only say which render copies this page would ask for (window.__vdFootage)
  // Transparent renders (WebM/ProRes with alpha): the page background goes away; the stage keeps whatever it declares.
  if (/[?&]alpha=1/.test(location.search)) { document.documentElement.style.background = 'transparent'; if (document.body) document.body.style.background = 'transparent'; else window.addEventListener('DOMContentLoaded', () => { document.body.style.background = 'transparent'; }); }
  const state = { t: 0, playing: false, clock0: 0, t0: 0, raf: null, selected: null, pending: 0 };

  // Pieces cut from one sound file that still sit end to end (the scissors in Studio) play as one in the preview: the
  // first piece's element keeps playing through the cut, at the next piece's volume, so the cut itself is not heard.
  // c.voice is the clip whose element sounds for c.
  const fileOf = (el) => el.currentSrc || el.src || (el.querySelector('source') || {}).src || '';
  const linkPieces = (list) => {
    const sounds = list.filter((c) => c.tag === 'audio' && fileOf(c.el)).sort((a, b) => a.start - b.start);
    for (const c of sounds) { const p = sounds.find((x) => x !== c && x.duration !== null && Math.abs(x.start + x.duration - c.start) < 0.002 && Math.abs(x.mediaStart + x.duration - c.mediaStart) < 0.002 && fileOf(x.el) === fileOf(c.el)); c.voice = p ? p.voice || p : c; }
    return list;
  };
  const collectClips = () => linkPieces(Array.from(document.querySelectorAll('[data-start]')).filter((el) => el !== root).map((el) => {
    const start = num(el.dataset.start, 0);
    const isMedia = el.tagName === 'VIDEO' || el.tagName === 'AUDIO';
    let duration = num(el.dataset.duration, null);
    if (duration === null) duration = isMedia && Number.isFinite(el.duration) && el.duration > 0 ? el.duration - num(el.dataset.mediaStart, 0) : (el.tagName === 'IMG' ? 3 : null);
    return { el, id: el.id || null, tag: el.tagName.toLowerCase(), start, duration, track: num(el.dataset.trackIndex, 0), isMedia, mediaStart: num(el.dataset.mediaStart, 0), volume: num(el.dataset.volume, 1), fadeIn: Math.max(0, num(el.dataset.fadeIn, 0)), fadeOut: Math.max(0, num(el.dataset.fadeOut, 0)), text: /^(H[1-6]|P|SPAN|DIV|LI|BUTTON)$/.test(el.tagName) ? (el.textContent || '').trim().slice(0, 80) : '' };
  }));
  // Nested compositions: a clip with data-composition-src hosts an iframe running this same runtime.
  const nested = new Map(); // el -> { iframe, ready, pendingSeek }
  const settleWaits = new Map(); // id -> resolve
  let nseq = 0;
  function ensureNested(c) {
    const src = c.el.dataset.compositionSrc; if (!src || nested.has(c.el)) return;
    const url = new URL(src, location.href); url.searchParams.set('runtime', '1'); if (inRender) url.searchParams.set('render', '1'); if (measuring) url.searchParams.set('measure', '1');
    const iframe = document.createElement('iframe');
    iframe.src = url.toString(); iframe.setAttribute('allowtransparency', 'true');
    Object.assign(iframe.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', border: '0', background: 'transparent', pointerEvents: inRender ? 'none' : 'auto' });
    iframe.setAttribute('data-vd-nested', ''); c.el.appendChild(iframe); nested.set(c.el, { iframe, ready: false });
  }
  const childSeek = (c, t) => new Promise((resolve) => { const nz = nested.get(c.el); if (!nz?.iframe.contentWindow) return resolve(); const id = 'n' + (++nseq); settleWaits.set(id, resolve); nz.iframe.contentWindow.postMessage({ __videditor: true, type: 'seek', t, id }, '*'); RT.setTimeout(() => { if (settleWaits.has(id)) { settleWaits.delete(id); resolve(); } }, 2000); });
  if (inRender) {
    // Footage is swapped for its render copy, which is made no larger than this render can draw it. The server is told:
    // w, h: the exported frame in pixels (this page's pixel ratio is the export scale);
    // zoom: how many times larger than the frame the page draws this video, when it does;
    // keep: the copy must have the file's own size.
    const fw = num(root.dataset.width, 1920), fh = num(root.dataset.height, 1080), px = window.devicePixelRatio || 1;
    const q = `vdrender=1&fps=${num(root.dataset.fps, 30)}&w=${Math.round(fw * px)}&h=${Math.round(fh * px)}`;
    // The largest scale() an element has: in its style now, or in any keyframe of its animations.
    const scaleIn = (text) => { let p = 1; for (const m of String(text || '').matchAll(/(scale(?:3d|X|Y)?|matrix(?:3d)?)\(([^)]*)\)/g)) { const n = m[2].split(',').map(Number); const v = m[1] === 'matrix' ? Math.max(Math.hypot(n[0], n[1]), Math.hypot(n[2], n[3])) : m[1] === 'matrix3d' ? Math.max(Math.hypot(n[0], n[1], n[2]), Math.hypot(n[4], n[5], n[6])) : Math.max(...n.slice(0, 2).map(Math.abs)); if (Number.isFinite(v) && v > 0) p *= v; } return p; };
    const scaleProp = (v) => (v && v !== 'none' ? Math.max(1e-6, ...String(v).split(/\s+/).slice(0, 2).map(Number).filter(Number.isFinite)) : 1);
    const grown = (el) => { const cs = getComputedStyle(el); let s = scaleIn(cs.transform) * scaleProp(cs.scale); try { for (const a of el.getAnimations()) for (const k of a.effect?.getKeyframes?.() || []) s = Math.max(s, scaleIn(k.transform) * scaleProp(k.scale)); } catch {} return s; };
    // A box wider or taller than the stage, or a scale() on the video or on anything it sits in: one crop of the footage
    // enlarged to fill the frame. In quarter steps (so a nudge to the layout reuses the same copy), 4 at most.
    const zoomOf = (v) => { let s = 1; for (let n = v; n && n !== document.documentElement; n = n.parentElement) s *= Math.max(1, grown(n)); const z = Math.max(1, (v.offsetWidth * s) / fw, (v.offsetHeight * s) / fh); return Math.min(4, Math.ceil(z * 4 - 1e-6) / 4); };
    // A video the page gives no width and no height is laid out at the file's own pixel size, and object-fit: none /
    // scale-down draw it at that size. A smaller copy would shrink the picture, so those ask for a copy that keeps the
    // file's size. (With one side set, only the file's proportions matter, and a copy keeps those.)
    // "auto" can only be read while the element is out of the layout; in it, the browser answers in pixels.
    const leftToFile = (v) => { const was = [v.style.getPropertyValue('display'), v.style.getPropertyPriority('display')]; v.style.setProperty('display', 'none', 'important'); const cs = getComputedStyle(v); const own = (x) => /^(auto|min-content|max-content|fit-content)/.test(x); const both = own(cs.width) && own(cs.height); if (was[0]) v.style.setProperty('display', was[0], was[1]); else v.style.removeProperty('display'); return both; };
    const ownSize = (v) => { const fit = getComputedStyle(v).objectFit; return fit === 'none' || fit === 'scale-down' || leftToFile(v); };
    // Before a render the server asks this page what it will need (measure=1) and makes those copies first, so that
    // no clip waits on its copy while the render browser is loading it.
    const footage = [];
    for (const v of document.querySelectorAll('video')) {
      const s = v.getAttribute('src'); if (!s || /^(data|blob):/.test(s) || /vdrender=1/.test(s)) continue;
      let ask = q; try { if (ownSize(v)) ask += '&keep=1'; else { const z = zoomOf(v); if (z > 1) ask += `&zoom=${z}`; } } catch {}
      if (measuring) { try { footage.push(new URL(s + (s.includes('?') ? '&' : '?') + ask, document.baseURI).href); } catch {} continue; }
      v.setAttribute('src', s + (s.includes('?') ? '&' : '?') + ask); v.preload = 'auto'; try { v.load(); } catch {}
    }
    if (measuring) window.__vdFootage = footage;
  }
  let clips = collectClips();
  for (const c of clips) { if (c.el.dataset.trackIndex !== undefined && !c.el.style.zIndex) c.el.style.zIndex = String(c.track); ensureNested(c); }
  const info = () => {
    clips = collectClips();
    const ends = clips.filter((c) => c.duration !== null).map((c) => c.start + c.duration);
    const duration = num(root.dataset.duration, null) ?? (ends.length ? Math.max(...ends) : 5);
    return { id: root.dataset.compositionId || 'composition', duration, width: num(root.dataset.width, root.clientWidth || 1280), height: num(root.dataset.height, root.clientHeight || 720), fps: num(root.dataset.fps, 30), clips: clips.map(({ el, voice, ...c }) => c) };
  };
  const endOf = (c) => (c.duration === null ? Infinity : c.start + c.duration);
  // Ducking (data-duck): the server works out one volume curve per ducked clip from the loudness of the other clips,
  // and the render mixes with that same curve. It is asked for once the page is up; a render is silent and skips it.
  let ducks = {};
  if (!inRender && document.querySelector('[data-duck]')) fetch(location.pathname + '?duck=1').then((r) => (r.ok ? r.json() : null)).then((j) => { if (j && j.clips) ducks = j.clips; }).catch(() => {});
  const duckAt = (c, t) => {
    const p = c.id && ducks[c.id] && ducks[c.id].points; if (!p || !p.length || t <= p[0][0]) return 1;
    for (let i = 1; i < p.length; i++) if (t < p[i][0]) return p[i - 1][1] + ((p[i][1] - p[i - 1][1]) * (t - p[i - 1][0])) / (p[i][0] - p[i - 1][0] || 1);
    return p[p.length - 1][1];
  };
  // How loud a media clip is at composition time t: its data-volume, lowered under the other clips when it has
  // data-duck, rising over data-fade-in seconds from the clip's start and falling over data-fade-out seconds to its
  // end (straight lines, the same as the render's mix).
  const gainAt = (c, t) => {
    let g = Math.max(0, Math.min(1, c.volume)) * duckAt(c, t);
    if (c.fadeIn > 0) g *= Math.max(0, Math.min(1, (t - c.start) / c.fadeIn));
    if (c.fadeOut > 0 && c.duration !== null) g *= Math.max(0, Math.min(1, (c.start + c.duration - t) / c.fadeOut));
    return g;
  };
  const clipOf = (el) => { let n = el; while (n && n !== document.body) { if (n.dataset && n.dataset.start !== undefined && n !== root) return clips.find((c) => c.el === n) || null; n = n.parentElement; } return null; };

  // Deterministic seek: visibility, animations, media.
  // Register for the next presented video frame BEFORE moving the video (registered after, the new frame is
  // already out and the callback waits for one that never comes). settleWaits_ awaits it for visible clips.
  function armFrame(c) {
    c.framePending = true;
    c.framePromise = typeof c.el.requestVideoFrameCallback === 'function' ? new Promise((res) => { try { c.el.requestVideoFrameCallback(() => res(true)); } catch { res(false); } }) : null;
  }
  function seek(t) {
    state.t = t;
    window.__vdClock?.advance(t * 1000);
    for (const c of clips) {
      const on = t >= c.start - 1e-6 && t < endOf(c);
      if (c.el.style.visibility !== (on ? 'visible' : 'hidden')) c.el.style.visibility = on ? 'visible' : 'hidden';
      if (c.isMedia) {
        const want = on ? c.mediaStart + (t - c.start) : c.mediaStart;
        if (!state.playing) { if (Math.abs((c.el.currentTime || 0) - want) > 1 / 120) { armFrame(c); c.el.currentTime = want; } if (!c.el.paused) c.el.pause(); }
        else if (on) { const el = (c.voice || c).el; const g = gainAt(c, t); if (el.paused) { el.currentTime = want; el.volume = g; el.play().catch(() => {}); } else if (Math.abs(el.volume - g) > 0.003) el.volume = g; } // followed every frame, so fades are heard in the preview
        else if (!c.el.paused && !clips.some((x) => x !== c && x.voice === c && t >= x.start - 1e-6 && t < endOf(x))) c.el.pause(); // unless a later piece of it is sounding through this element
      }
    }
    if (!state.playing) {
      for (const a of document.getAnimations()) {
        const target = a.effect && a.effect.target; const c = target ? clipOf(target) : null;
        const local = c ? t - c.start : t;
        a.pause(); a.currentTime = Math.max(0, local) * 1000;
      }
    }
    for (const [el, nz] of nested) {
      const c = clips.find((x) => x.el === el); if (!c || !nz.iframe.contentWindow) continue;
      const local = Math.max(0, t - c.start + num(el.dataset.playbackStart, 0)); const on = t >= c.start - 1e-6 && t < endOf(c);
      // A scene that is not on screen is left where it is: a film of many scenes moves one of them per frame, not all.
      if (!state.playing) { if (on) nz.iframe.contentWindow.postMessage({ __videditor: true, type: 'seek', t: local, id: 'x' }, '*'); }
      else { if (on && !nz.playing) { nz.playing = true; nz.iframe.contentWindow.postMessage({ __videditor: true, type: 'play', t: local }, '*'); } else if (!on && nz.playing) { nz.playing = false; nz.iframe.contentWindow.postMessage({ __videditor: true, type: 'pause' }, '*'); } }
    }
    if (window.__timelines) for (const [id, tl] of Object.entries(window.__timelines)) { const c = clips.find((x) => x.id === id || (x.el.dataset.compositionId === id)); const local = c ? t - c.start : t; try { tl.pause?.(); tl.seek?.(Math.max(0, local)); } catch {} }
    if (typeof window.__seek === 'function') { try { window.__seek(t); } catch (e) { console.error(e); } }
  }
  // Resolves when the frame for t is actually painted (media seeked, fonts loaded, two frames).
  function seekAndSettle(t) {
    seek(t);
    const waits = [];
    for (const c of clips) if (c.isMedia && c.el.readyState >= 1 && c.el.seeking) waits.push(new Promise((r) => { const done = () => { c.el.removeEventListener('seeked', done); r(); }; c.el.addEventListener('seeked', done); RT.setTimeout(r, 1500); }));
    for (const c of clips) if (nested.has(c.el) && t >= c.start - 1e-6 && t < endOf(c)) waits.push(childSeek(c, Math.max(0, t - c.start + num(c.el.dataset.playbackStart, 0))));
    if (document.fonts && document.fonts.status !== 'loaded') waits.push(document.fonts.ready.catch(() => {}));
    for (const img of document.images) if (!img.complete) waits.push(new Promise((r) => { img.addEventListener('load', r, { once: true }); img.addEventListener('error', r, { once: true }); RT.setTimeout(r, 3000); }));
    return Promise.all(waits).then(() => new Promise((r) => RT.raf(() => RT.raf(() => r(t)))));
  }
  function settleWaits_(t) {
    const waits = [];
    // A visible video whose position changed: wait until the seek finished AND the new frame reached the
    // compositor (requestVideoFrameCallback), so the capture never shows the previous frame.
    for (const c of clips) {
      if (!c.isMedia) continue;
      const visible = c.tag === 'video' && t >= c.start - 1e-6 && t < endOf(c);
      if (visible && c.framePending && c.el.readyState >= 1) {
        const timeout = (ms) => new Promise((res) => RT.setTimeout(() => res(false), ms));
        waits.push((async () => {
          let ok = c.framePromise ? await Promise.race([c.framePromise, timeout(400)]) : (await new Promise((res) => RT.raf(() => RT.raf(res))), true);
          if (!ok) { // e.g. it was seeked while hidden: nudge it once so the current frame is presented again
            const want = c.el.currentTime; armFrame(c); c.el.currentTime = want + 1e-4;
            ok = c.framePromise ? await Promise.race([c.framePromise, timeout(1200)]) : true;
          }
          c.framePending = false;
        })());
      } else if (c.el.readyState >= 1 && c.el.seeking) waits.push(new Promise((r) => { const done = () => { c.el.removeEventListener('seeked', done); r(); }; c.el.addEventListener('seeked', done); RT.setTimeout(r, 3000); }));
    }
    for (const c of clips) if (nested.has(c.el) && t >= c.start - 1e-6 && t < endOf(c)) waits.push(childSeek(c, Math.max(0, t - c.start + num(c.el.dataset.playbackStart, 0))));
    if (document.fonts && document.fonts.status !== 'loaded') waits.push(document.fonts.ready.catch(() => {}));
    for (const img of document.images) if (!img.complete) waits.push(new Promise((r) => { img.addEventListener('load', r, { once: true }); img.addEventListener('error', r, { once: true }); RT.setTimeout(r, 3000); }));
    return Promise.all(waits);
  }
  // Static-frame detection for the renderer: a frame can reuse the previous capture when nothing that paints
  // changed since then: no DOM mutation, no animation in its active phase, no visible video or nested
  // composition, no frame callback or timer ran, and nothing was still loading.
  let domDirty = true; // set by the observer (changes are delivered to it, not left for takeRecords)
  const mo = new MutationObserver(() => { domDirty = true; }); mo.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  const lastProgress = new WeakMap(); // animation -> progress key at the previous call
  function frameIsStatic() {
    let changed = domDirty || mo.takeRecords().length > 0; domDirty = false;
    if (window.__vdClock && window.__vdClock.takeActivity() > 0) changed = true;
    // Compare every animation with where it was at the previous frame (always update, so the next call is right).
    for (const a of document.getAnimations()) {
      let key; try { const ct = a.effect ? a.effect.getComputedTiming() : null; key = ct ? `${ct.progress}|${ct.currentIteration}` : `${a.currentTime}`; } catch { key = Math.random(); }
      if (lastProgress.get(a) !== key) { changed = true; lastProgress.set(a, key); }
    }
    if (!changed) for (const c of clips) { if ((c.isMedia && c.tag === 'video' || nested.has(c.el)) && state.t >= c.start - 1e-6 && state.t < endOf(c)) { changed = true; break; } }
    if (!changed) for (const el of document.querySelectorAll('canvas, iframe:not([data-vd-nested])')) { if (el.getClientRects().length) { changed = true; break; } }
    return !changed;
  }
  /** Renderer path: seek, wait for media/fonts/images, report whether the frame can reuse the previous capture. */
  function seekForCapture(t) {
    seek(t);
    let loading = (document.fonts && document.fonts.status !== 'loaded') || [...document.images].some((i) => !i.complete);
    return settleWaits_(t).then(() => ({ t, same: !loading && frameIsStatic() }));
  }
  /** Render workers that start mid-film first walk the composition clock from 0, so stateful scripts match. */
  function warmup(t, fps) { if (window.__vdClock) window.__vdClock.warmup(t * 1000, fps || num(root.dataset.fps, 30)); seek(t); }
  function play(from) {
    if (state.playing) return;
    const dur = info().duration;
    if (from !== undefined) seek(from);
    if (state.t >= dur - 1e-3) seek(0); // play at the end starts over
    state.playing = true; state.clock0 = RT.now(); state.t0 = state.t;
    for (const a of document.getAnimations()) a.play();
    const tick = () => {
      if (!state.playing) return;
      const t = state.t0 + (RT.now() - state.clock0) / 1000;
      if (t >= dur) { pause(); seek(dur); post({ type: 'ended', t: dur }); return; }
      seek(t); post({ type: 'timeupdate', t });
      state.raf = RT.raf(tick);
    };
    state.raf = RT.raf(tick);
    post({ type: 'play', t: state.t });
  }
  function pause() {
    if (!state.playing) return;
    state.playing = false; RT.caf(state.raf);
    for (const c of clips) if (c.isMedia && !c.el.paused) c.el.pause();
    for (const nz of nested.values()) { nz.playing = false; nz.iframe.contentWindow?.postMessage({ __videditor: true, type: 'pause' }, '*'); }
    seek(state.t); post({ type: 'pause', t: state.t });
  }
  function select(id) {
    state.selected = id;
    for (const c of clips) c.el.classList.toggle('__vd-selected', !!id && c.id === id);
  }
  const post = (msg) => { try { window.parent !== window && window.parent.postMessage({ __videditor: true, ...msg }, '*'); } catch {} };

  // Styles for selection + baseline. Never ship these in a render.
  if (!inRender) {
    const st = document.createElement('style');
    st.textContent = '.__vd-selected{outline:2px solid #ffd166 !important;outline-offset:2px;} .__vd-hover{outline:1px dashed rgba(255,209,102,.7) !important;}';
    document.head.appendChild(st);
    document.addEventListener('click', (e) => { const c = clipOf(e.target); if (c && c.id) { e.preventDefault(); select(c.id); post({ type: 'select', id: c.id, clip: { id: c.id, tag: c.tag, start: c.start, duration: c.duration, track: c.track, text: c.text } }); } }, true);
    let hov = null;
    document.addEventListener('mousemove', (e) => { const c = clipOf(e.target); const el = c ? c.el : null; if (el !== hov) { hov?.classList.remove('__vd-hover'); hov = el; hov?.classList.add('__vd-hover'); } });
  }
  window.addEventListener('message', async (e) => {
    const m = e.data; if (!m || !m.__videditor) return;
    const fromChild = [...nested.values()].some((nz) => nz.iframe.contentWindow === e.source);
    if (fromChild) { if (m.type === 'seeked' && settleWaits.has(m.id)) { settleWaits.get(m.id)(); settleWaits.delete(m.id); } if (m.type === 'ready') { for (const nz of nested.values()) if (nz.iframe.contentWindow === e.source) nz.ready = true; if (!state.playing) seek(state.t); } return; }
    if (e.source !== window.parent) return;
    switch (m.type) {
      case 'info': post({ type: 'info', id: m.id, ...info() }); break;
      case 'seek': await seekAndSettle(m.t); post({ type: 'seeked', id: m.id, t: m.t }); break;
      case 'play': play(m.t); break;
      case 'pause': pause(); break;
      case 'select': select(m.id || null); break;
      case 'reload': location.reload(); break;
    }
  });
  window.__videditor = { info, seek, seekAndSettle, seekForCapture, warmup, play, pause, select, get time() { return state.t; }, get playing() { return state.playing; } };
  const ready = () => { clips = collectClips(); seek(0); post({ type: 'ready', ...info() }); };
  if (document.readyState === 'complete') ready(); else window.addEventListener('load', ready);
  // Media metadata can arrive after load: refresh durations.
  document.addEventListener('loadedmetadata', () => { clips = collectClips(); if (!state.playing) seek(state.t); }, true);
  // Expose clip rect lookup for the Studio (comments pinned to elements).
  window.__videditor.rectOf = (id) => { const c = clips.find((x) => x.id === id); if (!c) return null; const r = c.el.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; };
})();
