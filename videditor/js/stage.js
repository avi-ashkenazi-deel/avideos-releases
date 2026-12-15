// Studio-side controller for a composition iframe running engine/runtime.js.
import { h } from './ui.js';

export class Stage {
  constructor(container) {
    this.container = container; this.info = null; this.time = 0; this.playing = false; this.listeners = new Map(); this._seq = 0; this._pending = new Map();
    this.iframe = h('iframe', { class: 'stage-frame', title: 'Composition preview' });
    this.container.append(this.iframe);
    window.addEventListener('message', this._onMsg = (e) => { const m = e.data; if (!m || !m.__videditor || e.source !== this.iframe.contentWindow) return; this._handle(m); });
    this.ro = new ResizeObserver(() => this.fit()); this.ro.observe(container);
  }
  on(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(fn); return () => this.listeners.get(type).delete(fn); }
  emit(type, data) { for (const fn of this.listeners.get(type) || []) fn(data); }
  load(src) {
    // A fresh frame never starts playing: forget the old playing state so the play button cannot get stuck.
    if (this.playing) { this.playing = false; this.emit('pause'); }
    // Each load gets its own token: a newer load supersedes (and resolves) an older pending one, and an old
    // timeout can never clear a newer load's callback (that left reloads hanging when edits came in quick succession).
    const token = (this._loadSeq = (this._loadSeq || 0) + 1);
    this._loadResolve?.(null);
    return new Promise((resolve) => {
      this._loadResolve = resolve;
      this._onReady = (info) => {
        if (this._loadSeq !== token) return; this._onReady = null; this._loadResolve = null; resolve(info);
        // Play was pressed while the frame loaded: start now, after the caller has put the time back.
        if (this._playAsked) setTimeout(() => { if (this._playAsked && !this._onReady) this.play(); }, 0);
      };
      this._release();
      this.iframe.src = src;
      setTimeout(() => { if (this._loadSeq === token && this._onReady) { this._onReady = null; this._loadResolve = null; this._playAsked = false; resolve(null); } }, 10000);
    });
  }
  // Lets go of the footage the frame is fetching, before the frame is replaced. A browser opens six connections to this
  // server at most. A frame that is still fetching its videos holds all six, and the request for the next frame then
  // waits for one of them, while they wait for the frame to go away: the preview, and every edit after it, stood still
  // for half a minute. It happened when one reload followed another closely.
  _release() {
    const sweep = (doc) => {
      for (const m of doc.querySelectorAll('video, audio')) { try { m.pause(); m.removeAttribute('src'); for (const s of m.querySelectorAll('source')) s.remove(); m.load(); } catch {} }
      for (const f of doc.querySelectorAll('iframe')) { try { if (f.contentDocument) sweep(f.contentDocument); } catch {} }
    };
    try { const doc = this.iframe.contentDocument; if (doc) sweep(doc); } catch {}
  }
  // Reloads the frame and puts the time back: where it was, or where the playhead was moved to while the frame loaded.
  reload(keepTime = true) {
    const t = this.time; this._seekAsked = null;
    return this.load(this.iframe.src.replace(/([?&])_=\d+/, '$1_=' + Date.now()) + (/[?&]_=/.test(this.iframe.src) ? '' : '&_=' + Date.now())).then((info) => {
      const want = this._seekAsked ?? t; this._seekAsked = null;
      if (keepTime) this.seek(Math.min(want, info?.duration ?? want)); return info;
    });
  }
  post(msg) { this.iframe.contentWindow?.postMessage({ __videditor: true, ...msg }, '*'); }
  _handle(m) {
    switch (m.type) {
      case 'ready': this.info = m; this.fit(); this.time = 0; if (this.playing) { this.playing = false; this.emit('pause'); } this.emit('ready', m); this._onReady?.(m); break;
      case 'info': this.info = m; if (this._pending.has(m.id)) { this._pending.get(m.id)(m); this._pending.delete(m.id); } break;
      case 'seeked': this.time = m.t; if (this._pending.has(m.id)) { this._pending.get(m.id)(m.t); this._pending.delete(m.id); } this.emit('time', m.t); break;
      case 'timeupdate': this.time = m.t; this.emit('time', m.t); break;
      case 'play': this.playing = true; this.emit('play'); break;
      case 'pause': this.playing = false; this.time = m.t; this.emit('pause'); this.emit('time', m.t); break;
      case 'ended': this.playing = false; this.time = m.t; this.emit('pause'); this.emit('ended'); break;
      case 'select': this.emit('select', m); break;
    }
  }
  seek(t) { const id = ++this._seq; this.time = t; if (this._onReady) this._seekAsked = t; this.emit('time', t); return new Promise((resolve) => { this._pending.set(id, resolve); this.post({ type: 'seek', t, id }); setTimeout(() => { if (this._pending.has(id)) { this._pending.delete(id); resolve(t); } }, 3000); }); }
  refreshInfo() { const id = ++this._seq; return new Promise((resolve) => { this._pending.set(id, resolve); this.post({ type: 'info', id }); setTimeout(() => resolve(this.info), 2000); }); }
  // While the frame loads it cannot hear messages: a press on play is kept and acted on when the frame is ready.
  play() { if (this._onReady) { this._playAsked = true; return; } this._playAsked = false; const d = this.duration; const t = d && this.time >= d - 1 / this.fps ? 0 : this.time; this.post({ type: 'play', t }); }
  pause() { this._playAsked = false; this.post({ type: 'pause' }); }
  toggle() { this.playing || this._playAsked ? this.pause() : this.play(); }
  select(id) { this.post({ type: 'select', id }); }
  get duration() { return this.info?.duration || 0; }
  get fps() { return this.info?.fps || 30; }
  fit() {
    if (!this.info) return;
    const r = this.container.getBoundingClientRect();
    const { width, height } = this.info;
    const scale = Math.min((r.width - 24) / width, (r.height - 24) / height, 1.5);
    const left = (r.width - width * scale) / 2, top = (r.height - height * scale) / 2;
    Object.assign(this.iframe.style, { width: `${width}px`, height: `${height}px`, transform: `scale(${scale})`, left: `${left}px`, top: `${top}px` });
    this.scale = scale; this.rect = { left, top, width: width * scale, height: height * scale };
    this.emit('fit', this.rect);
  }
  destroy() { window.removeEventListener('message', this._onMsg); this.ro.disconnect(); this.iframe.remove(); }
}
