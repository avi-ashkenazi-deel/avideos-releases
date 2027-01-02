// Studio: chat with the agent on the left, live composition preview in the
// middle, timeline below, layers/files on the right. The preview is the real
// composition running in an iframe with the seekable runtime.
import { api } from './api.js';
import { h, btn, svg, modal, toast, fmtTime, relTime, md, modeToggle, fileTitle, getAuthor, ensureAuthor, copyText, confirmDeleteProject, shortcutsSheet } from './ui.js';
import { Stage } from './stage.js';
import { DrawLayer } from './draw.js';
import { VoiceRecorder, highlightPointing } from './voice.js';

export async function renderStudio(root, { projectId, prompt, navigate, topbar }) {
  // The view can be left at any moment, also while it is still opening: `gone` says that it was (more just below).
  let gone = false; root._cleanup = () => { gone = true; };
  // Everything Studio needs to draw, fetched together (one round trip instead of three).
  let [project, composition, caps] = await Promise.all([api.project(projectId), api.composition(projectId).catch(() => null), api.capabilities().catch(() => ({}))]);
  if (gone) return;
  if (!project.dir) { root.replaceChildren(h('div.empty', h('h2', 'This project has no composition'), h('p.muted', 'It was created for review only. Make a new video to use Studio.'), btn('Back', { onClick: () => navigate(`#/p/${project.id}`) }))); return; }
  let selected = null; let agentJob = null;
  // What the Studio asks the server by itself, with nobody pressing anything: the polls (timeline pictures, the Assets
  // list, the Transcript) and the streams of running jobs (agent, render). All of it ends when the view is left
  // (root._cleanup, near the end), and when the server says the project is no longer there (404): stopAsking().
  // `gone` is looked at after every wait, so that an answer that was on its way at that moment starts nothing new.
  const streams = new Set();
  const jobStream = (jobId) => { const es = new EventSource(`/api/jobs/${jobId}/events`); streams.add(es); return es; };
  const endStream = (es) => { es.close(); streams.delete(es); };
  const lost = (e) => { if (e?.status === 404) stopAsking(); return gone; }; // for a request that names the project
  // The project as the server has it now, after a job ended. False when there is nothing more to do here.
  const refreshProject = async () => { try { const p = await api.project(project.id); if (gone) return false; project = p; return true; } catch (e) { lost(e); return false; } };
  // The agent this project's chat uses: the one picked for it, else the one the server found installed (Claude Code or ChatGPT).
  const agentKind = () => project.agent || caps.defaultAgent || 'claude';

  // ---------- stage
  const stageWrap = h('div.stage-wrap');
  const overlayMsg = h('div.overlay-msg', h('span.spinner'), h('span', 'Loading preview…'));
  stageWrap.append(overlayMsg);
  const stage = new Stage(stageWrap);
  // Talk & draw on the preview: a drawing canvas sits exactly over the composition; a voice note records while you
  // play, pause, scrub and draw; when you stop, the note (transcript, strokes, frames) goes straight to the agent.
  const noteCanvas = h('canvas.overlay.stage-overlay'); stageWrap.append(noteCanvas);
  const noteLayer = new DrawLayer(noteCanvas, () => stage.time);
  stage.on('fit', (r) => { Object.assign(noteCanvas.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` }); noteLayer.resize(); });
  const liveTranscript = h('div.live-transcript.hidden');
  stageWrap.append(liveTranscript);
  const N = { recording: null, anchor: null, tool: null, autoSend: localStorage.getItem('videditor.autoSend') !== '0' };
  const snapshotLive = async (strokes, opts = {}) => {
    const img = new Image(); img.src = `/api/projects/${project.id}/frame?t=${opts.t ?? stage.time}&_=${Date.now()}`;
    await new Promise((r) => { img.onload = r; img.onerror = r; });
    return DrawLayer.snapshot(img.naturalWidth ? img : { width: stage.info?.width || 1280, height: stage.info?.height || 720 }, strokes, opts);
  };
  const src = () => `/project-files/${project.id}/${project.composition || 'index.html'}?runtime=1&_=${Date.now()}`;
  const activeEntry = () => project.composition || 'index.html';
  const timeEl = h('span.time');
  const playBtn = btn('', { icon: 'play', cls: 'icon', title: 'Play / pause (space)', onClick: () => stage.toggle() });
  const renderBtn = btn('Render', { icon: 'render', cls: 'primary', title: 'Render now (choose format, size, range)', onClick: renderNow });
  const autoRenderCb = h('input', { type: 'checkbox', checked: project.autoRender !== false, on: { change: async (e) => { try { project = await api.updateProject(project.id, { autoRender: e.target.checked }); toast(e.target.checked ? 'Auto-render on: every agent edit renders in the background' : 'Auto-render off', 'ok'); } catch (err) { toast(err.message, 'err'); } } } });
  const revealCb = h('input', { type: 'checkbox', checked: project.revealOnRender !== false, on: { change: async (e) => { try { project = await api.updateProject(project.id, { revealOnRender: e.target.checked }); toast(e.target.checked ? 'Finished renders open in Finder' : 'Finder stays closed after renders', 'ok'); } catch (err) { toast(err.message, 'err'); } } } });
  // Render lives in the top bar next to the account: the main action of the project. Its options sit in the caret menu.
  const renderOpts = h('div.menu.render-menu.hidden', { role: 'menu' },
    h('label.menu-item.check', autoRenderCb, h('span.mi-text', h('span', 'Auto-render after agent edits'), h('span.mi-hint', 'Renders in the background with your last settings'))),
    h('label.menu-item.check', revealCb, h('span.mi-text', h('span', 'Show in Finder when done'), h('span.mi-hint', 'Opens the folder with the new file selected'))));
  const renderCaret = h('button.btn.primary.split-caret', { title: 'Render options', 'aria-label': 'Render options', 'aria-haspopup': 'menu' }, svg('chevron'));
  const renderGroup = h('div.menuwrap.splitbtn', renderBtn, renderCaret, renderOpts);
  const onRoDoc = (e) => { if (!renderGroup.contains(e.target)) closeRo(); };
  function closeRo() { renderOpts.classList.add('hidden'); document.removeEventListener('pointerdown', onRoDoc); window.removeEventListener('blur', closeRo); }
  renderCaret.addEventListener('click', () => { if (renderOpts.classList.contains('hidden')) { renderOpts.classList.remove('hidden'); setTimeout(() => document.addEventListener('pointerdown', onRoDoc), 0); window.addEventListener('blur', closeRo); } else closeRo(); });
  renderOpts.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeRo(); renderCaret.focus(); } });
  // Background render status: a pill in the transport instead of a blocking dialog.
  const renderPill = h('button.btn.sm.renderpill.hidden', { title: 'Rendering in the background. Click for the log.' }, svg('render'), h('span.rp-text', 'Rendering…'), h('span.rp-bar', h('i')));
  let renderLog = ''; let renderLogEl = null;
  renderPill.addEventListener('click', () => { renderLogEl = h('pre.log', { style: { maxHeight: '50vh' } }, renderLog); modal('Rendering', renderLogEl, { wide: true, actions: [{ label: 'Stop render', value: 'stop' }, { label: 'Close', cls: 'primary', value: false }] }).then((r) => { renderLogEl = null; if (r === 'stop') api.renderStop(project.id).catch((e) => toast(e.message, 'err')); }); });
  const followingRenders = new Set();
  function followRender(jobId, { quiet = false } = {}) {
    if (gone || !jobId || followingRenders.has(jobId)) return; followingRenders.add(jobId);
    renderPill.classList.remove('hidden'); renderLog = ''; let batchTag = '';
    const es = jobStream(jobId);
    const setText = (t) => { renderPill.querySelector('.rp-text').textContent = t; };
    // Time left, once there is enough progress to judge (long renders: "38% · 25 min left").
    const eta = (d) => { const f = d.frame / d.frames; if (!d.elapsed || f < 0.02 || d.elapsed < 10) return ''; const s = (d.elapsed / f) * (1 - f); return s < 60 ? ' · <1 min left' : s < 3600 ? ` · ${Math.round(s / 60)} min left` : ` · ${(s / 3600).toFixed(1)} h left`; };
    es.onmessage = (e) => { const d = JSON.parse(e.data); if (d.type === 'batch') batchTag = `${d.index}/${d.total} `; else if (d.type === 'progress') { const f = d.frame / d.frames; renderPill.querySelector('.rp-bar i').style.width = `${f * 100}%`; setText(`${batchTag}${Math.round(f * 100)}%${eta(d)}`); } else { renderLog += (d.text || '') + '\n'; if (renderLogEl) renderLogEl.textContent = renderLog; } };
    es.addEventListener('done', async (e) => {
      endStream(es); followingRenders.delete(jobId); renderPill.classList.add('hidden'); renderPill.querySelector('.rp-bar i').style.width = '0';
      const d = JSON.parse(e.data); if (!(await refreshProject())) return; loadNotes(); if (!Array.isArray(project.chat)) project.chat = []; renderChat(project.chat); renderVariants();
      if (d.stopped) { toast(`Render stopped: ${d.stopped}`); return; }
      if (d.ok && d.folder) { toast('PNG sequence ready', 'ok'); if (!quiet) modal('PNG sequence ready', h('div', h('p', 'The frames are in:'), h('pre.log', d.folder))); }
      else if (d.ok) {
        const n = d.batch ? d.batch.length : 1; const name = n > 1 ? `${n} files` : project.versions.find((v) => v.id === d.versionId)?.label || `v${project.versions.length}`;
        const review = () => navigate(d.versionId ? `#/p/${project.id}?v=${d.versionId}` : `#/p/${project.id}`);
        // Warnings (footage that failed to load renders black) must not hide behind a green "ready".
        const warns = [...new Set(renderLog.split('\n').filter((l) => l.startsWith('⚠')).map((l) => l.replace(/^⚠\s*/, '')))];
        // A file without sound says so, and why (sound off, footage muted, no sound clip…): never a plain green "ready".
        const silent = [...new Set(renderLog.split('\n').filter((l) => l.startsWith('no sound: ')).map((l) => l.slice(10)))][0] || '';
        if (warns.length) { modal(`${name} rendered, with ${warns.length === 1 ? 'a problem' : `${warns.length} problems`}`, h('div', h('ul', ...warns.map((w) => h('li', w))), silent && !warns.some((w) => w.includes(silent.slice(0, 40))) ? h('p', `It has no sound: ${silent}.`) : null, h('p.hint', 'The file is there, but these parts may be black or silent. Fix them (or ask the agent to) and render again.')), { actions: [{ label: 'Close', value: false }, { label: 'Review anyway', cls: 'primary', value: true }] }).then((go) => { if (go) review(); }); }
        else { const t = h('div.toast.ok', { class: `toast ok${silent ? ' two' : ''}`, style: { cursor: 'pointer', pointerEvents: 'auto' }, title: silent ? `No sound: ${silent}` : '' }, h('div', `${name} ready${silent ? ', without sound' : ''} · click to review`), silent ? h('div.toast-sub', `No sound: ${silent.length > 150 ? silent.slice(0, 147) + '…' : silent}`) : null); t.addEventListener('click', review); document.getElementById('toasts').append(t); setTimeout(() => t.remove(), silent ? 16000 : 8000); }
      }
      else { toast('Render failed', 'err'); const why = renderLog.split('\n').filter((l) => l.startsWith('failed: ')).pop(); modal('Render failed', h('div', why ? h('p', why.slice(8).replace(/^./, (ch) => ch.toUpperCase())) : null, h('pre.log', renderLog))); }
    });
    es.onerror = () => { endStream(es); followingRenders.delete(jobId); renderPill.classList.add('hidden'); };
  }
  const toolBtns = {};
  const setNoteTool = (t) => { N.tool = t; noteLayer.tool = t || 'pen'; noteLayer.setEnabled(!!t); for (const [k, b] of Object.entries(toolBtns)) b.classList.toggle('active', k === t); };
  const toolBtn = (name, ic, title) => (toolBtns[name] = btn('', { icon: ic, cls: 'icon sm', title, onClick: () => setNoteTool(N.tool === name ? null : name) }));
  const recBtn = btn('Talk', { icon: 'mic', cls: 'sm', title: 'Record a voice note on the preview (R). Pause, play, scrub and draw while you talk; when you stop it goes to the agent.', onClick: () => toggleNoteRecord() });
  const runBtn = btn('Run-through', { icon: 'mic', cls: 'sm', title: 'Plays the video and listens: talk (and draw) as it runs. Every remark is pinned to the cut on screen; when the video ends it all goes to the agent. (R)', onClick: () => toggleRun() });
  const sendNoteBtn = btn('Send drawing', { icon: 'spark', cls: 'sm hidden', title: 'Send the drawing (and selected element) to the agent', onClick: () => finishNote() });
  const autoSend = h('label.autosend', { title: 'Send to the agent automatically when a voice note ends' }, h('input', { type: 'checkbox', checked: N.autoSend, on: { change: (e) => { N.autoSend = e.target.checked; localStorage.setItem('videditor.autoSend', N.autoSend ? '1' : '0'); } } }), 'auto-send');
  // Timeline zoom: a slider (log scale, 1× = whole video … 60×). −/+ keys and ⌘-scroll still work.
  const ZMAX = 60; const zToV = (z) => Math.round((Math.log(z) / Math.log(ZMAX)) * 1000); const vToZ = (v) => Math.pow(ZMAX, v / 1000);
  const zoomSlider = h('input.zoom-slider', { type: 'range', min: 0, max: 1000, step: 1, value: 0, title: 'Zoom the timeline (− / + keys, ⌘-scroll)', 'aria-label': 'Timeline zoom', on: { input: (e) => setZoom(vToZ(Number(e.target.value))), keydown: (e) => e.stopPropagation() } });
  const zoomCtl = h('div.zoomctl', svg('search'), zoomSlider);
  queueMicrotask(() => zoomCtl.append(zoomFitBtn));
  const zoomFitBtn = btn('Fit', { cls: 'ghost sm', title: 'Fit the whole video (0)', onClick: () => setZoom(1) });
  // Snapping (the magnet): on unless switched off; the drag code further down reads snapOn.
  let snapOn = localStorage.getItem('videditor.snap') !== '0';
  const snapBtn = btn('', { icon: 'magnet', cls: 'icon sm ghost', onClick: () => setSnap(!snapOn) });
  function setSnap(on, quiet) {
    snapOn = on; localStorage.setItem('videditor.snap', on ? '1' : '0');
    snapBtn.classList.toggle('active', on); snapBtn.setAttribute('aria-pressed', String(on));
    snapBtn.title = `Snapping is ${on ? 'on' : 'off'} (N). Dragged clips stick to other clips, the playhead, beats and notes. Hold Option while dragging to switch it for that drag.`;
    snapBtn.setAttribute('aria-label', `Snapping ${on ? 'on' : 'off'}`);
    if (!quiet) toast(`Snapping ${on ? 'on' : 'off'}`, 'ok');
  }
  setSnap(snapOn, true);
  // Timeline rows: grouped by kind (graphics packed into the fewest rows, then video, then sound), which stays short
  // however many layers the composition has; or one row per layer (T0, T1 …), front layer on top.
  let rowMode = localStorage.getItem('videditor.rows') === 'layers' ? 'layers' : 'kind';
  const rowsBtn = btn('', { icon: 'rows', cls: 'icon sm ghost', onClick: () => setRowMode(rowMode === 'kind' ? 'layers' : 'kind') });
  function setRowMode(mode, quiet) {
    rowMode = mode; localStorage.setItem('videditor.rows', mode);
    rowsBtn.classList.toggle('active', mode === 'layers'); rowsBtn.setAttribute('aria-pressed', String(mode === 'layers'));
    rowsBtn.title = mode === 'kind' ? 'Rows are grouped by kind: graphics, video, sound. Click to see one row per layer (T0, T1 …).' : 'One row per layer, front layer on top. Click to group rows by kind, which takes less room.';
    rowsBtn.setAttribute('aria-label', mode === 'kind' ? 'Rows grouped by kind' : 'One row per layer');
    if (!quiet) { renderTimeline(); toast(mode === 'kind' ? 'Rows grouped by kind' : 'One row per layer', 'ok'); }
  }
  setRowMode(rowMode, true);
  // One line in a strip under the tracks: the shortcuts, or what is under the pointer (which clip, from when to when,
  // or where the scissors would cut). Nothing is drawn over the tracks, where it would cover the sound it describes.
  const TL_HINT = 'drag = move · edge = trim · B = scissors · S = cut at playhead · click a gap, then Delete = close it · ? = all shortcuts';
  const tlInfo = h('span.tlinfo', TL_HINT);
  const sayInfo = (text) => { const t = text || TL_HINT; if (tlInfo.textContent !== t) tlInfo.textContent = t; tlInfo.classList.toggle('on', !!text); };
  const transport = h('div.transport', playBtn, btn('', { icon: 'stepBack', cls: 'icon ghost', title: 'Back one frame (←)', onClick: () => step(-1) }), btn('', { icon: 'stepFwd', cls: 'icon ghost', title: 'Forward one frame (→)', onClick: () => step(1) }), timeEl,
    h('span.sep'), runBtn, toolBtn('pen', 'pen', 'Draw on the preview (D)'), btn('', { icon: 'undo', cls: 'icon sm ghost', title: 'Undo stroke (Z)', onClick: () => noteLayer.undo() }), sendNoteBtn, autoSend,
    h('span.spacer'), zoomCtl, btn('Reload', { cls: 'ghost sm', title: 'Reload the composition from disk', onClick: () => reloadComp() }));
  stage.on('time', () => { if (noteLayer.strokes.length) noteLayer.render(); }); // lines fade as the video moves on
  noteLayer.onChange = (strokes) => { if (strokes.length && N.anchor === null) N.anchor = strokes[0].points[0][2]; sendNoteBtn.classList.toggle('hidden', !strokes.length || !!N.recording); };

  let recorder = null;
  async function toggleNoteRecord() {
    if (N.recording) return finishNote();
    if (!VoiceRecorder.supported()) return toast('This browser cannot record audio. Use Chrome.', 'err');
    try {
      recorder = new VoiceRecorder({ getTime: () => stage.time, snapshot: () => snapshotLive(noteLayer.shown(), { maxWidth: 960, quality: 0.8 }) });
      await recorder.start((r) => { liveTranscript.classList.remove('hidden'); liveTranscript.innerHTML = (r.transcript ? highlightPointing(r.transcript.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))) : '') + (r.interim ? ` <span class="muted">${r.interim.replace(/[&<>]/g, '')}</span>` : '') || '<span class="muted">Listening… talk, point with “this” / “here”, draw, play or scrub.</span>'; });
      N.recording = recorder; if (N.anchor === null) N.anchor = stage.time;
      recBtn.replaceChildren(svg('stop'), 'Stop'); recBtn.classList.add('danger'); stageWrap.classList.add('rec');
      if (!N.tool) setNoteTool('pen');
    } catch (e) { toast(`Microphone: ${e.message}`, 'err'); recorder = null; }
  }
  async function finishNote() {
    let voice = null;
    if (N.recording) { recBtn.disabled = true; voice = await N.recording.stop(); N.recording = null; recorder = null; recBtn.disabled = false; recBtn.replaceChildren(svg('mic'), 'Talk'); recBtn.classList.remove('danger'); stageWrap.classList.remove('rec'); }
    const strokes = noteLayer.strokes.slice(); const t = N.anchor ?? stage.time;
    if (!voice?.transcript && !voice?.audio && !strokes.length) { liveTranscript.classList.add('hidden'); return; }
    liveTranscript.innerHTML = '<span class="muted">Saving note…</span>';
    const frames = [];
    if (Math.abs(stage.time - t) > 0.05) await stage.seek(t);
    frames.push({ time: t, label: strokes.length ? 'annotated frame' : 'frame', dataUrl: await snapshotLive(strokes) });
    if (voice) for (const f of voice.frames) if (f.label !== 'start of note') frames.push(f);
    const author = await ensureAuthor();
    const body = voice?.transcript || (strokes.length ? `Drawing on the frame${selected ? ` around #${selected}` : ''}` : '');
    try {
      const note = await api.postFeedback({ projectId: project.id, versionId: null, author, body, time: t, timeEnd: voice && voice.endTime > voice.startTime + 0.3 ? voice.endTime : null, kind: voice ? 'voice' : 'drawing', drawing: strokes.length ? { color: noteLayer.color, strokes } : null, frames, transcript: voice?.transcript || null, visualReferences: voice?.visualReferences || [], audio: voice?.audio || null, tags: ['studio'] });
      noteLayer.clear(); N.anchor = null; setNoteTool(null); sendNoteBtn.classList.add('hidden'); liveTranscript.classList.add('hidden'); loadNotes();
      if (N.autoSend) { await sendNotesToAgent([note.id], body); } else { project.chat.push({ role: 'user', text: `[note saved] ${body}`, at: new Date().toISOString(), author }); renderChat(project.chat); toast('Note saved. Auto-send is off; send it from the chat.', 'ok'); }
    } catch (e) { toast(e.message, 'err'); liveTranscript.classList.add('hidden'); }
  }
  // Run-through: play the whole video and talk/draw as it runs. Each utterance becomes a note timed to the cut it was
  // said over (the brief also names the cut just before, for fast cuts); drawings attach to the remark they happened in.
  async function toggleRun() {
    if (N.run) return finishRun();
    if (N.recording) return toast('Stop the current voice note first', 'err');
    if (!VoiceRecorder.supported()) return toast('This browser cannot record audio. Use Chrome.', 'err');
    try {
      stage.pause(); noteLayer.clear(); N.anchor = null;
      await stage.seek(IO.in ?? 0);
      const rec = new VoiceRecorder({ getTime: () => stage.time, snapshot: () => null });
      await rec.start((r) => { liveTranscript.classList.remove('hidden'); liveTranscript.innerHTML = `<span class="runtag">● Run-through · ${r.segments.length} remark${r.segments.length === 1 ? '' : 's'}</span> ` + (r.interim ? `<span class="muted">${r.interim.replace(/[&<>]/g, '')}</span>` : (r.segments.length ? highlightPointing(r.segments[r.segments.length - 1].text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))) : ('<span class="muted">' + (r.serverMode ? 'Recording. Talk as it plays, draw if you like; your words are transcribed on this Mac when the video ends.' : 'Talk as it plays. Draw if you like. It stops by itself at the end.') + '</span>'))); });
      N.run = { rec, off: stage.on('ended', () => finishRun()) };
      runBtn.replaceChildren(svg('stop'), 'Stop run'); runBtn.classList.add('danger'); stageWrap.classList.add('rec'); recBtn.disabled = true;
      setNoteTool('pen');
      stage.play();
    } catch (e) { toast(`Microphone: ${e.message}`, 'err'); N.run = null; }
  }
  async function finishRun() {
    const run = N.run; if (!run) return; N.run = null; run.off();
    stage.pause();
    runBtn.replaceChildren(svg('mic'), 'Run-through'); runBtn.classList.remove('danger'); stageWrap.classList.remove('rec'); recBtn.disabled = false; runBtn.disabled = true;
    liveTranscript.classList.remove('hidden'); liveTranscript.innerHTML = '<span class="muted">Transcribing and building notes from your run…</span>';
    try {
      const voice = await run.rec.stop();
      if (voice.transcribeError) toast(`Could not transcribe: ${voice.transcribeError}. Your recording is kept with the notes.`, 'err');
      const segs = (voice.segments || []).filter((s) => s.text.trim()).map((s) => ({ ...s, strokes: [] }));
      const strokes = noteLayer.strokes.slice(); const strokeT = (s) => s.points[0]?.[2] ?? 0;
      const loose = [];
      for (const st of strokes) { let best = null, bd = Infinity; for (const it of segs) { const t = strokeT(st); const d = t < it.start ? it.start - t : t > it.end ? t - it.end : 0; if (d < bd) { bd = d; best = it; } } if (best && bd <= 0.8) best.strokes.push(st); else loose.push(st); }
      for (const st of loose) segs.push({ text: '', start: strokeT(st), end: strokeT(st), strokes: [st] });
      segs.sort((a, b) => a.start - b.start);
      if (!segs.length) { toast('Nothing was said or drawn during the run.', 'err'); noteLayer.clear(); setNoteTool(null); liveTranscript.classList.add('hidden'); return; }
      const author = await ensureAuthor(); const ids = [];
      for (const [i, it] of segs.entries()) {
        liveTranscript.innerHTML = `<span class="muted">Building notes from your run… ${i + 1}/${segs.length}</span>`;
        const frames = [{ time: it.start, label: it.strokes.length ? 'annotated frame' : 'frame', dataUrl: await snapshotLive(it.strokes, { t: it.start, maxWidth: 960, quality: 0.8 }) }];
        const note = await api.postFeedback({ projectId: project.id, versionId: null, author, body: it.text || 'Drawing on the frame', time: it.start, timeEnd: it.end > it.start + 0.3 ? it.end : null, kind: it.text ? 'voice' : 'drawing', drawing: it.strokes.length ? { color: noteLayer.color, strokes: it.strokes } : null, frames, transcript: it.text || null, visualReferences: (voice.visualReferences || []).filter((r) => r.time >= it.start - 0.5 && r.time <= it.end + 0.5), audio: i === 0 ? voice.audio : null, tags: ['studio', 'run-through'] });
        ids.push(note.id);
      }
      noteLayer.clear(); setNoteTool(null); liveTranscript.classList.add('hidden'); loadNotes();
      const summary = `Run-through: ${segs.length} remark${segs.length === 1 ? '' : 's'} at ${segs.map((s) => fmtTime(s.start)).join(', ')}`;
      if (N.autoSend) await sendNotesToAgent(ids, summary); else { project.chat.push({ role: 'user', text: `[notes saved] ${summary}`, at: new Date().toISOString(), author }); renderChat(project.chat); toast('Notes saved. Auto-send is off; send them from the chat.', 'ok'); }
    } catch (e) { toast(e.message, 'err'); liveTranscript.classList.add('hidden'); }
    finally { runBtn.disabled = false; }
  }
  async function sendNotesToAgent(ids, summary) {
    if (agentJob) { // busy: the server queues it and starts it when the current run finishes
      try { await api.agent(project.id, '', { author: getAuthor(), fromNotes: ids, agent: agentKind() }); await syncChat(); toast('Queued: the agent picks it up when it finishes', 'ok'); } catch (e) { toast(e.message, 'err'); }
      return;
    }
    const live = { role: 'agent', text: '', tools: [], at: new Date().toISOString(), live: true, status: 'reading your note' };
    project.chat.push({ role: 'user', text: `🎙 ${summary || 'Voice note'}`, at: new Date().toISOString(), author: getAuthor() });
    renderChat([...project.chat, live]); setBusy(true);
    try {
      const { jobId } = await api.agent(project.id, '', { author: getAuthor(), fromNotes: ids, agent: agentKind() });
      followJob(jobId, live);
    } catch (e) { setBusy(false); live.live = false; live.error = e.message; renderChat([...project.chat, live]); }
  }
  const step = (n) => { stage.pause(); stage.seek(Math.max(0, Math.min(stage.duration, stage.time + n / stage.fps))); };
  // The play / pause icon is swapped only when playing starts or stops. Swapped on every frame, the icon under a
  // pressed mouse was gone before the mouse came up, and the browser then drops the click: pause did not pause.
  let shownPlaying = null;
  function updateTime() { timeEl.innerHTML = `<b>${fmtTime(stage.time, { frames: true, fps: stage.fps })}</b> / ${fmtTime(stage.duration, { frames: true, fps: stage.fps })}`; if (shownPlaying !== stage.playing) { shownPlaying = stage.playing; playBtn.replaceChildren(svg(stage.playing ? 'pause' : 'play')); } drawPlayhead(); for (const el of tracksEl.querySelectorAll('.tclip')) el.classList.toggle('on', stage.time >= Number(el.dataset.start) && stage.time < Number(el.dataset.end)); if (sideTab === 'layers') renderLayers(false); }
  stage.on('time', updateTime); stage.on('play', updateTime); stage.on('pause', updateTime);
  stage.on('ready', () => { hideOverlay(); updateTime(); renderTimeline(); renderLayers(); loadVisuals(); });
  stage.on('select', (m) => selectClip(m.id, { fromStage: true }));
  let reloading = null; let reloadAgain = false;
  let stageDirty = false; let stageLazy = false; let stageTimer = 0; let stageJob = null; // the preview catching up with edits made by hand (refreshStage)
  async function reloadComp() {
    // Edits can arrive faster than a reload. Those that come while one is under way share one more reload right
    // after it: the one under way may have read the files before they changed (two shots of a remake that end
    // together), and the last edit has to show.
    if (reloading) { reloadAgain = true; return reloading; }
    const load = async () => {
      stageDirty = false; clearTimeout(stageTimer); // this loads everything again, so a reload that was waiting is not needed
      undoStack.length = 0; // what changed did not come from the timeline, so its undo steps no longer fit
      composition = await api.composition(project.id).catch((e) => { lost(e); return composition; });
      if (gone) return;
      const t = stage.time; const wasPlaying = stage.playing;
      const info = await stage.load(src());
      if (!info) { showOverlay('The composition did not load. Check index.html in Files, or ask the agent to fix it.', true); return; }
      hideOverlay();
      await stage.seek(Math.min(t, stage.duration || t));
      if (gone) return;
      renderTimeline(); renderLayers(); if (sideTab === 'history') renderHistory();
      if (wasPlaying) stage.play();
    };
    reloading = (async () => { do { reloadAgain = false; await load(); } while (reloadAgain && !gone); })().finally(() => { reloading = null; reloadAgain = false; });
    return reloading;
  }
  function showOverlay(text, withReload = false) { overlayMsg.replaceChildren(text, withReload ? btn('Reload', { cls: 'sm', icon: 'undo', onClick: () => reloadComp() }) : null); overlayMsg.style.pointerEvents = withReload ? 'auto' : ''; if (!overlayMsg.isConnected) stageWrap.append(overlayMsg); }
  function hideOverlay() { overlayMsg.remove(); }

  // ---------- timeline
  const ruler = h('div.ruler'); const tracksEl = h('div.tracks'); const phead = h('div.phead');
  // In / out points (I / O keys): a range for rendering, shown on the ruler.
  const IO = { in: null, out: null };
  const ioEl = h('div.iorange.hidden');
  const setIO = (k, v) => { IO[k] = v; if (IO.in !== null && IO.out !== null && IO.out <= IO.in) { if (k === 'in') IO.out = null; else IO.in = null; } drawIO(); };
  const clearIO = () => { IO.in = IO.out = null; drawIO(); toast('In/out points cleared', 'ok'); };
  function drawIO() { const dur = stage.duration || composition?.duration || 5; const pps = pxPerSec(); const a = IO.in ?? 0, b = IO.out ?? dur; const on = IO.in !== null || IO.out !== null; ioEl.classList.toggle('hidden', !on); if (on) { ioEl.style.left = `${a * pps}px`; ioEl.style.width = `${Math.max(2, (b - a) * pps)}px`; ioEl.title = `Render range ${fmtTime(a)} – ${fmtTime(b)} (I / O to set, Shift+I to clear)`; } }
  const noteLane = h('div.notelane.hidden'); const snapLine = h('div.snapline.hidden');
  // The scissors (B): while they are on, a click on a clip of footage, sound or a picture cuts it in two there.
  let cutOn = false; const cutLine = h('div.cutline.hidden');
  const cutBtn = btn('', { icon: 'scissors', cls: 'icon sm ghost', onClick: () => setCut(!cutOn) });
  function setCut(on, quiet) {
    cutOn = on; cutBtn.classList.toggle('active', on); cutBtn.setAttribute('aria-pressed', String(on)); cutBtn.setAttribute('aria-label', `Scissors ${on ? 'on' : 'off'}`);
    cutBtn.title = on ? 'Scissors are on (B). Click a clip where it should be cut. Esc puts them away.' : 'Scissors (B): click a clip to cut it in two. S cuts at the playhead without them.';
    tl.classList.toggle('cutting', on); if (!on) cutLine.classList.add('hidden');
    if (!quiet) toast(on ? 'Scissors on: click a clip where it should be cut' : 'Scissors off', 'ok');
  }
  const tlInner = h('div.tlinner', ruler, noteLane, tracksEl, phead, snapLine, cutLine);
  ruler.append(ioEl);
  const tlScroll = h('div.tlscroll', tlInner);
  tlScroll.addEventListener('scroll', () => schedulePaint(), { passive: true });
  const tlGrip = h('div.tlgrip', { title: 'Drag to resize the timeline' });
  const tl = h('div.tl', tlGrip, tlScroll, h('div.tlcorner', snapBtn, cutBtn, rowsBtn), tlInfo);
  setCut(false, true);
  tl.style.height = `${Math.min(Math.max(Number(localStorage.getItem('videditor.tlHeight')) || 240, 140), 700)}px`;
  tlGrip.addEventListener('pointerdown', (e) => { e.preventDefault(); const y0 = e.clientY, h0 = tl.offsetHeight; const mv = (ev) => { const hh = Math.min(Math.max(h0 - (ev.clientY - y0), 140), window.innerHeight * 0.75); tl.style.height = `${hh}px`; }; const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); localStorage.setItem('videditor.tlHeight', String(tl.offsetHeight)); renderTimeline(); }; window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); });
  const PAD = 70;
  let zoom = 1;
  const pxPerSec = () => ((tlScroll.clientWidth - PAD - 16) / Math.max(0.5, stage.duration || composition?.duration || 5)) * zoom;
  function setZoom(z, anchorX) {
    const old = pxPerSec(); zoom = Math.max(1, Math.min(ZMAX, z));
    renderTimeline();
    // keep the time under the cursor (or the playhead) where it was
    const now = pxPerSec(); const ax = anchorX ?? (PAD + stage.time * old - tlScroll.scrollLeft);
    const tAt = (ax + tlScroll.scrollLeft - PAD) / old; tlScroll.scrollLeft = Math.max(0, PAD + tAt * now - ax);
    zoomFitBtn.textContent = zoom === 1 ? 'Fit' : `${zoom.toFixed(1)}×`; zoomFitBtn.title = zoom === 1 ? 'Showing the whole video' : 'Back to the whole video (0)';
    if (document.activeElement !== zoomSlider) zoomSlider.value = String(zToV(zoom));
  }
  tlScroll.addEventListener('wheel', (e) => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); const r = tlScroll.getBoundingClientRect(); setZoom(zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX - r.left); } else if (Math.abs(e.deltaX) < Math.abs(e.deltaY) && zoom > 1 && e.shiftKey) { e.preventDefault(); tlScroll.scrollLeft += e.deltaY; } }, { passive: false });
  function drawPlayhead() {
    if (!stage.duration) return; const x = PAD + stage.time * pxPerSec(); phead.style.left = `${x}px`;
    if (stage.playing && zoom > 1) { const vis = x - tlScroll.scrollLeft; if (vis > tlScroll.clientWidth - 40 || vis < PAD) tlScroll.scrollLeft = Math.max(0, x - PAD - 20); }
  }
  ruler.addEventListener('pointerdown', (e) => { const seekAt = (ev) => { const r = ruler.getBoundingClientRect(); stage.pause(); stage.seek(Math.max(0, Math.min(stage.duration, (ev.clientX - r.left) / pxPerSec()))); }; seekAt(e); const mv = (ev) => seekAt(ev); const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); }; window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); });
  function renderTimeline() {
    if (dragState) return;
    loadDucks();
    const dur = stage.duration || composition?.duration || 5; const pps = pxPerSec();
    tlInner.style.width = `${PAD + dur * pps + 16}px`;
    ruler.replaceChildren(ioEl); drawIO(); const secPx = pps; const stepS = secPx > 400 ? 0.1 : secPx > 160 ? 0.25 : secPx > 70 ? 0.5 : secPx > 30 ? 1 : secPx > 12 ? 2 : secPx > 6 ? 5 : 10;
    for (let i = 0, t = 0; t <= dur + 1e-6; i++, t = Math.round(i * stepS * 1000) / 1000) ruler.append(h('div.tick', { style: { left: `${t * pps}px` } }, Math.abs(t - Math.round(t)) < 1e-6 ? `${Math.round(t)}s` : (stepS < 1 && secPx > 160 ? `${t.toFixed(stepS < 0.25 ? 1 : 2).replace(/0+$/, '').replace(/\.$/, '')}` : '')));
    if (beatGrid) for (const bt of beatGrid.beats) { if (bt > dur) break; ruler.append(h('div.beat', { style: { left: `${bt * pps}px` }, title: `beat ${fmtTime(bt)} · ${beatGrid.bpm} BPM` })); }
    const clips = (composition?.clips || []).filter((c) => c.start !== null && c.depth === 0);
    const tracks = new Map(); for (const c of clips) { const k = c.track ?? 0; if (!tracks.has(k)) tracks.set(k, []); tracks.get(k).push(c); }
    const keys = [...tracks.keys()].sort((a, b) => b - a); if (!keys.length) keys.push(0);
    // Clips that overlap in time cannot share a row: each goes to the first row that is free. Past `max` rows they
    // share the row that frees up first (the strip under the tracks names the one under the pointer).
    const endOf = (c) => c.start + (c.duration ?? (dur - c.start));
    const pack = (list, max) => { const rows = []; for (const c of [...list].sort((x, y) => x.start - y.start || (y.track ?? 0) - (x.track ?? 0))) { let row = rows.find((r) => r.end <= c.start + 1e-6); if (!row) { if (rows.length < max) { row = { end: 0, clips: [] }; rows.push(row); } else row = rows.reduce((x, y) => (x.end <= y.end ? x : y)); } row.end = Math.max(row.end, endOf(c)); row.clips.push(c); } return rows; };
    const isPic = (c) => c.tag === 'video' || c.tag === 'img'; const isSound = (c) => c.tag === 'audio';
    let layout;
    if (rowMode === 'layers') {
      layout = keys.flatMap((k) => { const rows = pack(tracks.get(k) || [], 3); if (!rows.length) rows.push({ clips: [] }); return rows.map((row, ri) => ({ ...row, name: ri ? `T${k} ·` : `T${k}`, sub: ri > 0 })); });
    } else {
      // Within a kind, rows holding front layers come first, so the order still reads front to back.
      const front = (row) => Math.max(...row.clips.map((c) => c.track ?? 0));
      const group = (list, name, max) => pack(list, max).sort((x, y) => front(y) - front(x)).map((row, i) => ({ ...row, name: i ? '' : name, sub: i > 0, slim: true }));
      layout = [...group(clips.filter((c) => !isPic(c) && !isSound(c)), 'Graphics', 10), ...group(clips.filter(isPic), 'Video', 4), ...group(clips.filter(isSound), 'Sound', 4)];
      if (!layout.length) layout.push({ clips: [], name: '' });
    }
    // The empty stretches of a row: before each clip that starts after everything earlier on the row has ended.
    // One can be selected with a click and closed with Delete, which moves the rest of the row earlier.
    const halfFrame = 0.5 / (stage.fps || 30); let gapAgain = null;
    tracksEl.replaceChildren(...layout.map((row) => {
      const area = h('div.tarea');
      let edge = 0; const inOrder = [...row.clips].sort((x, y) => x.start - y.start);
      inOrder.forEach((c, i) => {
        if (c.start > edge + halfFrame) {
          const g = { from: edge, to: c.start, next: c.id || '', ids: inOrder.slice(i).map((x) => x.id || '') };
          const on = !!selGap && selGap.next === g.next && Math.abs(selGap.from - g.from) < 1e-3 && Math.abs(selGap.to - g.to) < 1e-3; if (on) gapAgain = g;
          const ge = h('div.tgap', { class: `tgap ${on ? 'sel' : ''}`, style: { left: `${g.from * pps}px`, width: `${(g.to - g.from) * pps}px` } });
          gapOf.set(ge, g); ge.addEventListener('pointerdown', (e) => { if (e.button === 0) selectGap(g); });
          area.append(ge);
        }
        edge = Math.max(edge, endOf(c));
      });
      for (const c of row.clips) {
        const d = c.duration ?? (dur - c.start);
        const el = h('div.tclip', { class: `tclip ${c.tag === 'video' || c.tag === 'img' ? 'media' : c.tag === 'audio' ? 'audio' : ''} ${c.id && c.id === selected ? 'sel' : ''}`, 'data-id': c.id || '', 'data-start': c.start, 'data-end': c.start + d, style: { left: `${c.start * pps}px`, width: `${Math.max(14, d * pps)}px` } }, h('span.lh'), h('span.lbl', c.id ? `#${c.id}` : c.tag, c.text ? ` “${c.text}”` : ''), h('span.rh'));
        clipOf.set(el, c);
        attachDrag(el, c, d);
        area.append(el);
      }
      // Rows with footage are taller, so the pictures inside the clips can be read.
      const size = row.clips.some((c) => c.tag === 'video' || c.tag === 'img') ? 'tall' : row.clips.some((c) => c.tag === 'audio') ? 'mid' : '';
      return h('div.trow', { class: `trow ${row.sub ? 'sub' : ''} ${size || (row.slim ? 'slim' : '')}` }, h('div.tname', row.name), area);
    }));
    selGap = gapAgain; // a gap that is no longer there is no longer selected
    drawNotes(); drawPlayhead(); schedulePaint();
  }

  // ---------- pictures in clips: a filmstrip for video, loudness for sound (made by the server in the background)
  const clipOf = new WeakMap(); // timeline element -> clip
  const gapOf = new WeakMap(); let selGap = null; // timeline element -> gap; the gap that is selected
  let visuals = {}; let visTimer = null; const sprites = new Map(); const waves = new Map();
  async function loadVisuals() {
    clearTimeout(visTimer);
    let data; try { data = await api.visuals(project.id); } catch (e) { lost(e); return; }
    if (gone) return;
    visuals = data.files || {};
    for (const v of Object.values(visuals)) {
      const pic = v.strip?.url || v.thumb;
      if (pic && !sprites.has(pic)) { const img = new Image(); img.onload = schedulePaint; img.src = pic; sprites.set(pic, img); }
      if (v.wave && !waves.has(v.wave)) {
        waves.set(v.wave, null);
        fetch(v.wave).then((r) => r.json()).then((j) => { waves.set(v.wave, { rate: j.rate, peaks: Uint8Array.from(atob(j.peaks), (ch) => ch.charCodeAt(0)) }); schedulePaint(); }).catch(() => waves.delete(v.wave));
      }
    }
    schedulePaint();
    if (Object.values(visuals).some((v) => v.pending)) { clearTimeout(visTimer); visTimer = setTimeout(loadVisuals, 2500); }
  }
  // Ducking (data-duck): the volume curves the preview and the render play, drawn as dips in the waveform. Asked for
  // again whenever a sound clip changes, because one clip's curve depends on where the others are.
  let ducks = {}; let duckSig = '';
  function loadDucks() {
    const sounds = (composition?.clips || []).filter((c) => c.tag === 'audio' || c.tag === 'video');
    const sig = sounds.some((c) => typeof c.duck === 'number') ? JSON.stringify(sounds.map((c) => [c.id, c.src, c.start, c.duration, c.mediaStart, c.volume, c.fadeIn, c.fadeOut, c.duck, c.duckUnder, c.hasAudio])) : '';
    if (sig === duckSig) return; duckSig = sig;
    if (!sig) { ducks = {}; schedulePaint(); return; }
    api.duck(project.id, activeEntry()).then((r) => { if (duckSig === sig) { ducks = r.clips || {}; schedulePaint(); } }).catch(() => {});
  }
  const duckAt = (c, t) => { const p = c.id && ducks[c.id]?.points; if (!p?.length || t <= p[0][0]) return 1; for (let i = 1; i < p.length; i++) if (t < p[i][0]) return p[i - 1][1] + ((p[i][1] - p[i - 1][1]) * (t - p[i - 1][0])) / (p[i][0] - p[i - 1][0] || 1); return p[p.length - 1][1]; };
  let paintRaf = 0;
  function schedulePaint() { if (!paintRaf) paintRaf = requestAnimationFrame(() => { paintRaf = 0; paintClips(); }); }
  function paintClips() { for (const el of tracksEl.querySelectorAll('.tclip.media, .tclip.audio')) paintClip(el); }
  // Draws only the part of the clip that is on screen (plus a margin), so a long clip at high zoom stays cheap.
  function paintClip(el, mediaStart) {
    const c = clipOf.get(el); const v = c && visuals[c.src]; if (!v) return;
    if (v.kind === 'image') { const img = sprites.get(v.thumb); if (img?.complete && img.naturalWidth && !el.classList.contains('pic')) { el.style.backgroundImage = `url("${v.thumb}")`; el.classList.add('pic', 'still'); } return; }
    const view = tlScroll.getBoundingClientRect(); const r = el.getBoundingClientRect(); const hh = el.clientHeight; const pps = pxPerSec();
    const x0 = Math.max(0, Math.floor(view.left - r.left - 300)), x1 = Math.min(Math.ceil(r.width), Math.ceil(view.right - r.left + 300));
    let cv = el.querySelector('canvas.vis');
    if (x1 <= x0 || hh < 4) { cv?.remove(); return; }
    if (!cv) { cv = document.createElement('canvas'); cv.className = 'vis'; el.prepend(cv); }
    const dpr = Math.min(2, window.devicePixelRatio || 1); const cw = x1 - x0;
    cv.style.left = `${x0}px`; cv.style.width = `${cw}px`; cv.width = Math.round(cw * dpr); cv.height = Math.round(hh * dpr);
    const g = cv.getContext('2d'); g.scale(dpr, dpr);
    const ms = mediaStart ?? c.mediaStart ?? 0;
    let waveTop = 0, waveH = hh;
    if (c.tag === 'video') {
      const strip = v.strip; const img = strip && sprites.get(strip.url);
      if (img?.complete && img.naturalWidth) {
        const tileW = Math.max(8, hh * (strip.tw / strip.th)); // each frame keeps its shape; it shows the video at its left edge
        for (let k = Math.floor(x0 / tileW); k * tileW < x1; k++) {
          const i = Math.max(0, Math.min(strip.count - 1, Math.round((ms + (k * tileW) / pps) / strip.interval)));
          g.drawImage(img, (i % strip.cols) * strip.tw, Math.floor(i / strip.cols) * strip.th, strip.tw, strip.th, k * tileW - x0, 0, tileW + 0.5, hh);
        }
        el.classList.add('pic');
      }
      waveH = Math.max(8, Math.round(hh * 0.3)); waveTop = hh - waveH;
    }
    const wv = (c.tag === 'audio' || c.hasAudio) && v.wave ? waves.get(v.wave) : null;
    if (wv) {
      if (c.tag === 'video') { g.fillStyle = 'rgba(10,12,16,.6)'; g.fillRect(0, waveTop, cw, waveH); }
      g.fillStyle = c.tag === 'audio' ? 'rgba(95,211,141,.8)' : 'rgba(255,255,255,.85)';
      const mid = waveTop + waveH / 2; const amp = (waveH / 2 - 1) * Math.max(0.05, Math.min(1, c.volume ?? 1));
      // Fades (data-fade-in / data-fade-out) taper the waveform the way they taper the sound, and a ducked clip
      // (data-duck) narrows where it goes down under the others. s = seconds into the clip.
      const cd = c.duration ?? Infinity; const fadeAt = (s) => (c.fadeIn > 0 ? Math.max(0, Math.min(1, s / c.fadeIn)) : 1) * (c.fadeOut > 0 && Number.isFinite(cd) ? Math.max(0, Math.min(1, (cd - s) / c.fadeOut)) : 1);
      for (let x = 0; x < cw; x++) {
        const a = Math.floor((ms + (x0 + x) / pps) * wv.rate); const b = Math.max(a + 1, Math.floor((ms + (x0 + x + 1) / pps) * wv.rate));
        let pk = 0; for (let i = a; i < b && i < wv.peaks.length; i++) if (wv.peaks[i] > pk) pk = wv.peaks[i];
        const s = (x0 + x) / pps; const bar = Math.max(0.5, (pk / 255) * amp * fadeAt(s) * duckAt(c, c.start + s)); g.fillRect(x, mid - bar, 1, bar * 2);
      }
      el.classList.add(c.tag === 'audio' ? 'wav' : 'pic');
    }
  }

  // ---------- notes on the timeline: open notes on the latest render, and notes made here the agent has not handled yet
  let tlNotes = [];
  async function loadNotes() {
    let all; try { all = await api.feedback({ projectId: project.id }); } catch { return; }
    const latest = project.versions?.[project.versions.length - 1]?.id;
    tlNotes = all.filter((f) => !f.replyTo && f.status !== 'done' && !f.handledAt && typeof f.time === 'number' && (!f.versionId || f.versionId === latest)).sort((a, b) => a.time - b.time);
    drawNotes();
  }
  function drawNotes() {
    const pps = pxPerSec();
    noteLane.classList.toggle('hidden', !tlNotes.length); tl.classList.toggle('has-notes', !!tlNotes.length);
    // Notes that would overlap become one bubble with a count.
    const groups = []; for (const n of tlNotes) { const x = n.time * pps; const g = groups[groups.length - 1]; if (g && x - g.x1 < 18) { g.notes.push(n); g.x1 = x; } else groups.push({ x0: x, x1: x, notes: [n] }); }
    noteLane.replaceChildren(
      ...tlNotes.filter((n) => n.timeEnd > n.time).map((n) => h('div.nrange', { style: { left: `${n.time * pps}px`, width: `${Math.max(2, (n.timeEnd - n.time) * pps)}px` } })),
      ...groups.map((g) => { const one = g.notes.length === 1 ? g.notes[0] : null; const label = one ? `Note at ${fmtTime(one.time)}: ${(one.body || 'drawing').slice(0, 80)}` : `${g.notes.length} notes around ${fmtTime(g.notes[0].time)}`;
        return h('button.nmark', { class: `nmark ${one ? '' : 'many'} ${g.notes.every((n) => n.postedByAgent) ? 'agent' : ''}`, style: { left: `${(g.x0 + g.x1) / 2}px` }, title: label, 'aria-label': label, on: { pointerdown: (e) => e.stopPropagation(), click: (e) => { e.stopPropagation(); openNotes(g.notes, e.currentTarget); } } }, one ? null : String(g.notes.length)); }));
  }
  let notePop = null;
  const closeNotes = () => { if (!notePop) return; notePop.remove(); notePop = null; document.removeEventListener('pointerdown', outsideNotes, true); };
  const outsideNotes = (e) => { if (notePop && !notePop.contains(e.target) && !e.target.closest?.('.nmark')) closeNotes(); };
  function openNotes(notes, anchor) {
    const again = notePop?._for === notes[0].id; closeNotes(); if (again) return;
    stage.pause(); stage.seek(notes[0].time);
    const ver = (n) => (n.versionId ? project.versions?.find((x) => x.id === n.versionId) : null);
    notePop = h('div.notepop', { role: 'dialog', 'aria-label': 'Notes at this moment' }, notes.map((n) => h('div.np',
      n.frames?.[0]?.url ? h('img', { src: n.frames[0].url, alt: '', on: { click: () => modal(`Note at ${fmtTime(n.time)}`, h('img.zoom', { src: n.frames[0].url }), { wide: true }) } }) : null,
      h('div.npb',
        h('button.npt', { title: 'Go to this moment', on: { click: () => { stage.pause(); stage.seek(n.time); } } }, `${fmtTime(n.time)}${n.timeEnd > n.time ? `–${fmtTime(n.timeEnd)}` : ''}`),
        h('span.npm', [n.postedByAgent ? 'Agent' : n.author, ver(n) ? `on ${ver(n).label}` : 'made here', relTime(n.createdAt)].filter(Boolean).join(' · ')),
        h('div.npx', n.body || n.transcript || 'Drawing on the frame'),
        h('div.npa',
          btn('Send to the agent', { cls: 'sm', icon: 'spark', title: 'Ask the agent to act on this note', onClick: async () => { closeNotes(); await sendNotesToAgent([n.id], n.body || 'Note'); } }),
          btn('Done', { cls: 'sm ghost', icon: 'check', title: 'Mark as done: it leaves the timeline', onClick: async () => { try { await api.updateFeedback(n.id, { status: 'done' }); closeNotes(); await loadNotes(); } catch (e) { toast(e.message, 'err'); } } }),
          n.versionId ? h('a.small', { href: `#/p/${project.id}?v=${n.versionId}` }, 'Open in Review ↗') : null)))));
    notePop._for = notes[0].id; document.body.append(notePop);
    const r = anchor.getBoundingClientRect(); const w = notePop.offsetWidth;
    notePop.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - 28))}px`; notePop.style.bottom = `${window.innerHeight - r.top + 8}px`;
    document.addEventListener('pointerdown', outsideNotes, true);
  }

  // ---------- snapping: a dragged edge sticks to other clips, the playhead, beats, notes and the in/out points
  function snapTargets(moving) {
    const dur = stage.duration || composition?.duration || 5;
    const out = [{ t: 0 }, { t: dur }, { t: stage.time }];
    for (const o of composition?.clips || []) { if (o === moving || o.depth !== 0 || o.start === null) continue; out.push({ t: o.start }, { t: o.start + (o.duration ?? (dur - o.start)) }); }
    if (beatGrid) for (const t of beatGrid.beats) out.push({ t });
    for (const n of tlNotes) { out.push({ t: n.time }); if (n.timeEnd > n.time) out.push({ t: n.timeEnd }); }
    if (IO.in !== null) out.push({ t: IO.in }); if (IO.out !== null) out.push({ t: IO.out });
    return out;
  }
  const showSnap = (t) => { snapLine.classList.toggle('hidden', t === null); if (t !== null) snapLine.style.left = `${PAD + t * pxPerSec()}px`; };

  let dragState = null; // while set, renderTimeline() is paused so the dragged element survives
  function attachDrag(el, c, d) {
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return; e.preventDefault(); e.stopPropagation();
      if (cutOn) { cutLine.classList.add('hidden'); return cutClip(c, cutTimeAt(el, c, d, e)); }
      const mode = e.target.classList.contains('rh') ? 'end' : e.target.classList.contains('lh') ? 'start' : 'move';
      const pps = pxPerSec(); const x0 = e.clientX; const s0 = c.start, d0 = d; let moved = false;
      const snap = (v) => Math.round(v * stage.fps) / stage.fps; const frame = 1 / stage.fps; const ms3 = (v) => Math.round(v * 1000) / 1000;
      // Footage trimmed at the front keeps what is left where it was: the clip starts later in the file, not from its beginning again.
      const footage = c.tag === 'video' || c.tag === 'audio'; const ms0 = c.mediaStart || 0; const minStart = footage ? Math.max(0, s0 - ms0) : 0;
      const targets = snapTargets(c);
      // The nearest target within 8 px of any of the given edges (Option flips snapping for this drag).
      const nearest = (edges, ev) => { if (snapOn === ev.altKey) return null; const tol = 8 / pps; let best = null; for (const edge of edges) for (const tg of targets) { const dt = tg.t - edge; if (Math.abs(dt) <= tol && (!best || Math.abs(dt) < Math.abs(best.dt))) best = { dt, t: tg.t }; } return best; };
      dragState = { id: c.id, s: s0, dd: d0 };
      el.classList.add('dragging');
      let lastSeek = 0;
      const mv = (ev) => {
        const dx = (ev.clientX - x0) / pps; if (Math.abs(ev.clientX - x0) > 2) moved = true;
        let s = s0, dd = d0, hit = null;
        if (mode === 'move') { s = Math.max(0, snap(s0 + dx)); hit = moved ? nearest([s, s + d0], ev) : null; if (hit && s + hit.dt >= 0) s = ms3(s + hit.dt); else hit = null; }
        else if (mode === 'end') { dd = Math.max(frame, snap(d0 + dx)); hit = moved ? nearest([s0 + dd], ev) : null; if (hit && hit.t - s0 >= frame) dd = ms3(hit.t - s0); else hit = null; }
        else { s = Math.max(minStart, Math.min(s0 + d0 - frame, snap(s0 + dx))); hit = moved ? nearest([s], ev) : null; if (hit && hit.t >= minStart && hit.t <= s0 + d0 - frame) s = ms3(hit.t); else hit = null; dd = ms3(s0 + d0 - s); }
        showSnap(hit ? hit.t : null);
        el.style.left = `${s * pps}px`; el.style.width = `${Math.max(14, dd * pps)}px`; dragState.s = s; dragState.dd = dd;
        dragState.mediaStart = footage && mode === 'start' ? ms3(ms0 + (s - s0)) : null;
        sayInfo(`${c.id ? '#' + c.id : c.tag} ${tc(s)} – ${tc(s + dd)}`);
        paintClip(el, dragState.mediaStart ?? undefined);
        const now = performance.now(); if (now - lastSeek > 40) { lastSeek = now; stage.seek(mode === 'end' ? s + dd - 0.001 : s); }
      };
      const up = async () => {
        window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
        el.classList.remove('dragging'); showSnap(null);
        const { s, dd, mediaStart } = dragState; dragState = null;
        if (!moved) { renderTimeline(); selectClip(c.id); return; }
        if (!c.id) { toast('Give this element an id to edit it from the timeline', 'err'); renderTimeline(); return; }
        try { const r = await api.updateClip(project.id, c.id, { start: s, ...(c.duration !== null || mode !== 'move' ? { duration: dd } : {}), ...(mediaStart !== null && mediaStart !== undefined && s !== s0 ? { mediaStart } : {}) }); applied(r, mode === 'move' ? `moving #${c.id}` : `trimming #${c.id}`); selectClip(c.id); toast(`#${c.id}: ${fmtTime(s)} – ${fmtTime(s + dd)}`, 'ok'); }
        catch (err) { toast(err.message, 'err'); renderTimeline(); }
      };
      window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
    });
  }

  // ---------- editing by hand: cut, remove, nudge, undo
  const canCut = (c) => !!c && (c.tag === 'video' || c.tag === 'audio' || c.tag === 'img');
  // Every edit made by hand hands back the snapshot from just before it; ⌘Z walks back through them.
  const undoStack = [];
  // The timeline shows an edit as soon as the server has saved it. The preview follows: it loads the whole composition
  // again, which takes a second or more when there is a lot of footage, so nothing waits for it.
  function applied(r, label, { lazy = false } = {}) {
    if (r.undo) { undoStack.push({ file: r.undo, label, entry: activeEntry() }); if (undoStack.length > 40) undoStack.shift(); } // the server keeps the last 120 snapshots, two for each edit
    composition = r.composition; renderTimeline(); renderLayers(); refreshStage(lazy); dropStaleChip();
  }
  // The chip in the chat box names a clip. When that clip is gone (removed, or a cut undone), so is the chip.
  const dropStaleChip = () => { if (ctx._id && !(composition?.clips || []).some((c) => c.id === ctx._id)) { ctx.classList.add('hidden'); ctx._id = null; } };
  // One reload of the preview runs at a time; edits that arrive during it share the next one. A cut leaves the picture
  // and the sound as they were, so its reload is `lazy`: it waits for a quiet moment (nothing playing, no clip being
  // dragged, the mouse and the keys at rest for a moment), and several cuts in a row share one. A reload makes the
  // page slow to answer while it runs, so it should not land between two cuts.
  let lastInput = 0; const noteInput = () => { lastInput = performance.now(); };
  for (const type of ['pointermove', 'pointerdown', 'keydown', 'wheel']) window.addEventListener(type, noteInput, { capture: true, passive: true });
  const QUIET = 1500;
  function refreshStage(lazy = false) {
    stageLazy = stageDirty ? stageLazy && lazy : lazy; stageDirty = true;
    clearTimeout(stageTimer); stageTimer = setTimeout(stageTick, stageLazy ? 300 : 0);
  }
  function stageTick() {
    if (gone || !stageDirty || stageJob) return; // a reload that is running starts the next one when it ends
    if (reloading || (stageLazy && (stage.playing || dragState || performance.now() - lastInput < QUIET))) { stageTimer = setTimeout(stageTick, 300); return; }
    stageDirty = false;
    stageJob = stage.reload(true).then((info) => { if (info && selected) stage.select(selected); })
      .finally(() => { stageJob = null; if (stageDirty && !gone) { clearTimeout(stageTimer); stageTimer = setTimeout(stageTick, stageLazy ? 300 : 0); } });
  }
  let undoing = false;
  async function undoEdit() {
    if (undoing) return; const u = undoStack.pop(); undoToast?.remove(); undoToast = null;
    if (!u || u.entry !== activeEntry()) { undoStack.length = 0; return toast('Nothing to undo on the timeline. Older states are under History.'); }
    undoing = true;
    try { const r = await api.restore(project.id, u.file); composition = r.composition; if (selected && !composition.clips.some((c) => c.id === selected)) selectClip(null); renderTimeline(); renderLayers(); refreshStage(); dropStaleChip(); if (sideTab === 'history') renderHistory(); toast(`Undid ${u.label}`, 'ok'); }
    catch (err) { toast(err.message, 'err'); } finally { undoing = false; }
  }
  // One toast offers Undo at a time: the one for the latest edit, which is the edit ⌘Z would take back.
  let undoToast = null;
  const sayEdit = (msg) => { undoToast?.remove(); undoToast = toast(msg, 'ok', { action: { label: 'Undo', onClick: () => undoEdit() } }); };
  // Where a click with the scissors lands: on a frame, or on the playhead, a beat, a note or the edge of another clip
  // when one of those is within 8 px (Option switches snapping for that click, as it does for a drag).
  function cutTimeAt(el, c, d, ev) {
    const pps = pxPerSec(); const frame = 1 / stage.fps; const raw = (ev.clientX - el.parentElement.getBoundingClientRect().left) / pps;
    let t = Math.round(raw * stage.fps) / stage.fps;
    if (snapOn !== ev.altKey) { let best = null; for (const tg of snapTargets(c)) { const dt = Math.abs(tg.t - raw); if (dt <= 8 / pps && tg.t > c.start + frame - 1e-6 && tg.t < c.start + d - frame + 1e-6 && (!best || dt < best.dt)) best = { dt, t: tg.t }; } if (best) t = best.t; }
    return Math.round(Math.max(c.start + frame, Math.min(c.start + d - frame, t)) * 1000) / 1000;
  }
  const tc = (t) => fmtTime(t, { frames: true, fps: stage.fps });
  tracksEl.addEventListener('pointermove', (ev) => {
    if (dragState) return; // the drag writes its own line
    const el = ev.target.closest?.('.tclip'); const c = el && clipOf.get(el); const g = !c && gapOf.get(ev.target.closest?.('.tgap'));
    if (g) { cutLine.classList.add('hidden'); return sayInfo(`${gapLine(g)} · ${selGap === g ? 'Delete closes it' : 'click to select it, then Delete closes it'}`); }
    if (!c) { cutLine.classList.add('hidden'); return sayInfo(''); }
    const d = c.duration ?? ((stage.duration || composition?.duration || 5) - c.start); const name = c.id ? '#' + c.id : c.tag;
    if (!cutOn || !canCut(c) || !c.id) { cutLine.classList.add('hidden'); return sayInfo(`${name} ${tc(c.start)} – ${tc(c.start + d)} · layer ${c.track ?? 0}${c.text ? ` “${c.text}”` : ''}`); }
    const t = cutTimeAt(el, c, d, ev);
    cutLine.style.left = `${PAD + t * pxPerSec()}px`; cutLine.classList.remove('hidden'); sayInfo(`Cut ${name} at ${tc(t)}`);
  });
  tracksEl.addEventListener('pointerleave', () => { cutLine.classList.add('hidden'); if (!dragState) sayInfo(''); });
  let cutting = false;
  async function cutClip(c, t) {
    if (!c || cutting) return;
    if (!canCut(c)) return toast(`The scissors cut footage, sound and pictures. Ask the agent to split ${c.id ? '#' + c.id : 'a graphic'}.`, 'err');
    if (!c.id) return toast('Give this element an id to cut it from the timeline', 'err');
    cutting = true;
    try {
      const r = await api.splitClip(project.id, c.id, t);
      applied(r, `the cut of #${c.id}`, { lazy: true }); selectClip(r.newId);
      sayEdit(`Cut #${c.id} at ${fmtTime(r.at, { frames: true, fps: stage.fps })}. The new piece is #${r.newId}.`);
      for (const note of r.notes || []) toast(note, 'two', { ms: 9000 });
    } catch (err) { toast(err.message, 'err'); } finally { cutting = false; }
  }
  // S: cut the selected clip where the playhead is. With nothing selected, the one clip of footage or sound under it.
  function cutAtPlayhead() {
    const dur = stage.duration || composition?.duration || 5; const t = Math.round(stage.time * stage.fps) / stage.fps;
    const under = (c) => c.depth === 0 && c.start !== null && t > c.start + 1e-6 && t < c.start + (c.duration ?? (dur - c.start)) - 1e-6;
    const all = composition?.clips || []; const sel = all.find((c) => c.id === selected && c.depth === 0);
    if (sel) return under(sel) ? cutClip(sel, t) : toast(`The playhead is not inside #${sel.id}. Move it to where the cut should be.`, 'err');
    const hits = all.filter((c) => under(c) && canCut(c) && c.id);
    if (hits.length === 1) return cutClip(hits[0], t);
    toast(hits.length ? 'Several clips are under the playhead. Click the one to cut, then press S.' : 'No footage or sound under the playhead to cut.', 'err');
  }
  async function removeSelected() {
    const c = (composition?.clips || []).find((x) => x.id === selected && x.depth === 0); if (!c || cutting) return;
    cutting = true;
    try { const r = await api.removeClip(project.id, c.id); selectClip(null); applied(r, `removing #${c.id}`); sayEdit(`Removed #${c.id}`); }
    catch (err) { toast(err.message, 'err'); } finally { cutting = false; }
  }
  // The empty space between two clips: a click selects it, Delete closes it. Every clip after it on that row moves
  // earlier by its length, so the row keeps its order and its other gaps; the other rows stay where they are.
  const gapLine = (g) => `Gap ${tc(g.from)} – ${tc(g.to)} · ${(g.to - g.from).toFixed(2)} s`;
  function selectGap(g) {
    if (selected) selectClip(null);
    selGap = g; for (const el of tracksEl.querySelectorAll('.tgap')) el.classList.toggle('sel', gapOf.get(el) === g);
    sayInfo(`${gapLine(g)} · Delete closes it`);
  }
  async function closeGap() {
    const g = selGap; if (!g || cutting) return;
    if (g.ids.some((id) => !id)) return toast('A clip after this gap has no id. Give it one to move it from the timeline.', 'err');
    const length = Math.round((g.to - g.from) * 1000) / 1000;
    cutting = true;
    try { const r = await api.closeGap(project.id, g.ids, length); selGap = null; sayInfo(''); applied(r, 'closing the gap'); sayEdit(`Closed a gap of ${length.toFixed(2)} s. ${g.ids.length === 1 ? `#${g.ids[0]} moved` : `${g.ids.length} clips moved`} earlier.`); }
    catch (err) { toast(err.message, 'err'); } finally { cutting = false; }
  }
  // , and . move the selected clip by a frame (Shift: ten), for placing a sound exactly.
  async function nudge(frames) {
    const c = (composition?.clips || []).find((x) => x.id === selected && x.depth === 0); if (!c || c.start === null || cutting) return;
    const s = Math.max(0, Math.round((c.start + frames / stage.fps) * 1000) / 1000); if (s === c.start) return;
    cutting = true;
    try { const r = await api.updateClip(project.id, c.id, { start: s }); applied(r, `moving #${c.id}`); toast(`#${c.id} starts at ${fmtTime(s, { frames: true, fps: stage.fps })}`, 'ok'); }
    catch (err) { toast(err.message, 'err'); } finally { cutting = false; }
  }

  // ---------- side panel: layers / files
  const layersEl = h('div.layers'); const filesHost = h('div'); const assetsHost = h('div'); const brandHost = h('div'); const historyHost = h('div'); const transcriptHost = h('div.transcript');
  const inspector = h('div.inspector.hidden');
  let sideTab = 'layers';
  const hosts = { layers: () => [inspector, layersEl], files: () => [filesHost], assets: () => [assetsHost], brand: () => [brandHost], history: () => [historyHost], transcript: () => [transcriptHost] };
  const sideTabs = h('div.tabs', [['layers', 'Layers'], ['assets', 'Assets'], ['transcript', 'Transcript'], ['history', 'History'], ['files', 'Files'], ['brand', 'Brand']].map(([k, l]) => h('span.tab', { class: `tab ${k === sideTab ? 'active' : ''}`, 'data-tab': k, on: { click: (e) => { sideTab = k; sideTabs.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === e.currentTarget)); sideBody.replaceChildren(...hosts[k]()); if (k === 'files') renderFiles(); if (k === 'assets') renderAssets(); if (k === 'brand') renderBrand(); if (k === 'history') renderHistory(); if (k === 'transcript') renderTranscript(); } } }, l)));
  const sideBody = h('div.body', inspector, layersEl);
  const side = h('div.side', sideTabs, sideBody);
  // Layers = what is on screen at the playhead, front to back (like Figma's layers for the current frame).
  // The timeline owns the sequence; this panel owns the stacking. Everything else is folded away but findable.
  let layersKey = '';
  function renderLayers(force = true) {
    const all = (composition?.clips || []).filter((c) => c.depth === 0);
    const t = stage.time;
    const dur = stage.duration || composition?.duration || 5;
    const on = all.filter((c) => c.start !== null && t >= c.start - 1e-6 && t < c.start + (c.duration ?? (dur - c.start)) + 1e-6).sort((a, b) => (b.track ?? 0) - (a.track ?? 0) || b.start - a.start);
    const off = all.filter((c) => !on.includes(c)).sort((a, b) => a.start - b.start);
    const key = on.map((c) => c.id || c.tag).join('|') + '#' + selected + '#' + all.length + '#' + Math.round(t * 10);
    if (!force && key === layersKey) return; layersKey = key;
    const row = (c, dim) => h('div.layer', { class: `layer ${c.id && c.id === selected ? 'sel' : ''} ${dim ? 'dim' : ''}`, title: `${c.id ? '#' + c.id : c.tag} · ${fmtTime(c.start)}${c.duration !== null ? `–${fmtTime(c.start + c.duration)}` : ''} · track ${c.track ?? 0}`, on: { click: () => { selectClip(c.id); if (dim && c.start !== null) stage.seek(c.start + 0.01); } } },
      h('span.lz', c.tag === 'audio' ? '♪' : String(c.track ?? 0)), h('span.lid', c.id ? `#${c.id}` : `<${c.tag}>`), c.text ? h('span.ltxt', `“${c.text}”`) : c.src ? h('span.ltxt', c.src.split('/').pop()) : null, dim ? h('span.lt', fmtTime(c.start)) : null);
    const visible = on.filter((c) => c.tag !== 'audio'), audio = on.filter((c) => c.tag === 'audio');
    layersEl.replaceChildren(...[
      h('div.lhead', `On screen at ${fmtTime(t)}`, h('span.muted', ' · front to back')),
      ...(visible.length ? visible.map((c) => row(c, false)) : [h('div.small.muted', { style: { padding: '4px 8px' } }, all.length ? 'Nothing visible at this moment.' : 'No clips yet. Ask the agent to build the video, or edit index.html in Files.')]),
      audio.length ? h('div.lhead', 'Playing') : null, ...audio.map((c) => row(c, false)),
      off.length ? h('details.loff', { open: !visible.length }, h('summary', `Not on screen now (${off.length})`), ...off.map((c) => row(c, true))) : null,
    ].filter(Boolean));
    renderInspector(force);
  }
  // As the video plays this runs ten times a second (force is false then): the panel is built again only when the
  // selected clip is different, because a button replaced under the pointer loses its click and a field what is typed.
  let inspectorKey = '';
  function renderInspector(force = true) {
    const c = (composition?.clips || []).find((x) => x.id === selected);
    inspector.classList.toggle('hidden', !c); if (!c) { inspectorKey = ''; return; }
    const key = JSON.stringify([c.id, c.tag, c.start, c.duration, c.track, c.volume, c.fadeIn, c.fadeOut, c.duck, c.hasAudio, c.text]);
    if (!force && key === inspectorKey) return; inspectorKey = key;
    const num = (v, key, more = {}) => h('input.text', { type: 'number', step: '0.1', min: '0', ...more, value: v ?? '', on: { change: async (e) => { if (key === 'volume' && e.target.value === '') return; try { const r = await api.updateClip(project.id, c.id, { [key]: Number(e.target.value) }); applied(r, `the change to #${c.id}`); } catch (err) { toast(err.message, 'err'); } } } });
    const sound = c.tag === 'audio' || (c.tag === 'video' && c.hasAudio); // a muted video has no sound to set
    // Auto-duck: this clip goes down while other clips are heard (a voice over music) and comes back after.
    const setDuck = async (level) => { try { const r = await api.updateClip(project.id, c.id, { duck: level }); applied(r, `the change to #${c.id}`); } catch (err) { toast(err.message, 'err'); } };
    const ducking = typeof c.duck === 'number';
    const duckRow = () => h('div.irow', h('span', 'Auto-duck'), h('label.duck', { title: 'Lower this clip while other sound plays (a voice-over, footage with sound) and bring it back after. For music under a voice.' },
      h('input', { type: 'checkbox', checked: ducking, on: { change: (e) => setDuck(e.target.checked ? 0.2 : null) } }),
      ducking ? h('span', 'down to') : h('span', 'under other sound'),
      ducking ? h('input.text', { type: 'number', step: '0.05', min: '0', max: '0.95', value: c.duck, title: 'The share of its volume it falls to: 0.2 is a fifth (−14 dB), 0.5 is half', on: { change: (e) => { const v = Number(e.target.value); setDuck(e.target.value === '' || !(v >= 0 && v < 1) ? null : v); } } }) : null));
    inspector.replaceChildren(...[h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, h('b.mono', `#${c.id}`), h('span.muted.small', `<${c.tag}>`), h('span', { style: { flex: 1 } }), btn('Ask to edit', { cls: 'sm ghost', icon: 'chat', onClick: () => { ctxChip(c.id); ta.focus(); } })), h('div.irow', h('span', 'Start (s)'), num(c.start, 'start')), h('div.irow', h('span', 'Duration (s)'), num(c.duration, 'duration')), h('div.irow', h('span', 'Track'), num(c.track ?? 0, 'track')),
      ...(sound ? [h('div.irow', h('span', 'Volume'), num(c.volume ?? 1, 'volume', { step: '0.05', max: '1', title: '0 is silent, 1 is the file as it is' })), h('div.irow', h('span', 'Fade in (s)'), num(c.fadeIn || 0, 'fadeIn', { title: 'Seconds the sound takes to rise at the start of the clip' })), h('div.irow', h('span', 'Fade out (s)'), num(c.fadeOut || 0, 'fadeOut', { title: 'Seconds the sound takes to fall away at the end of the clip' })), duckRow()] : []),
      h('div.iacts', canCut(c) ? btn('Cut at playhead', { cls: 'sm ghost', icon: 'scissors', title: 'Cut this clip in two where the playhead is (S). The scissors (B) cut where you click.', onClick: () => cutAtPlayhead() }) : null, btn('Remove', { cls: 'sm ghost', icon: 'trash', title: 'Take this clip out of the video (Delete). ⌘Z brings it back.', onClick: () => removeSelected() })),
      c.text ? h('div.small.muted', `“${c.text}”`) : null].filter(Boolean)); // without the filter a clip with no text showed the word "null"
  }
  async function renderFiles() {
    filesHost.replaceChildren(h('div.section', h('div.muted.small', 'Loading…')));
    try {
      const { files } = await api.files(project.id);
      const list = h('div.files', ...files.map((f) => h('div.f', { class: `f ${f.text ? '' : 'dim'}`, on: { click: () => f.text && openFile(f.path) } }, h('span', f.path), h('span.muted', f.size > 1e6 ? `${(f.size / 1e6).toFixed(1)} MB` : f.size > 1e3 ? `${Math.round(f.size / 1e3)} KB` : `${f.size} B`))));
      filesHost.replaceChildren(h('div.section', h('h3', 'Project files', h('span.spacer'), h('span.small.muted.mono', { style: { cursor: 'pointer' }, title: 'Click to copy the folder path (open it in Finder or a terminal)', on: { click: async () => { await copyText(project.dir); toast('Folder path copied', 'ok'); } } }, project.dir)), list, h('p.hint', { style: { marginTop: '8px' } }, 'Drop images, video or audio into the assets/ folder on disk; the agent and index.html can reference them as assets/…')));
    } catch (e) { filesHost.replaceChildren(h('div.section', h('div.muted', e.message))); }
  }
  async function openFile(p) {
    let text; try { text = await api.file(project.id, p); } catch (e) { return toast(e.message, 'err'); }
    const ta2 = h('textarea.text', { value: text, spellcheck: false, style: { minHeight: '60vh', fontFamily: 'var(--mono)', fontSize: '12px' } });
    ta2.addEventListener('keydown', (e) => { if (e.key === 'Tab') { e.preventDefault(); const s = ta2.selectionStart; ta2.setRangeText('  ', s, ta2.selectionEnd, 'end'); } });
    await modal(p, ta2, { wide: true, actions: [{ label: 'Save', cls: 'primary', icon: 'check', onClick: async () => { try { const r = await api.saveFile(project.id, p, ta2.value); if (r.composition) composition = r.composition; toast('Saved', 'ok'); await stage.reload(true); renderTimeline(); renderLayers(); return false; } catch (e) { toast(e.message, 'err'); return false; } } }] });
  }

  // ---------- assets
  let assetsPoll = null;
  // ---------- Transcript: what is said, in composition time. Click a line to jump there; tick lines and
  // "Remove" asks the agent to cut them; Audit asks the agent to review it for a public post.
  let txPoll = null; let txLines = []; let txFilter = ''; let txAnchor = null; const txSel = new Set();
  const txKey = (l) => `${l.clip}|${l.s0}`;
  const txT = (s) => { const m = Math.floor(s / 60); return `${m}:${String(Math.floor(s - m * 60)).padStart(2, '0')}`; };
  const txT1 = (s) => { const m = Math.floor(s / 60); return `${String(m).padStart(2, '0')}:${(s - m * 60).toFixed(1).padStart(4, '0')}`; };
  // Times in the agent's replies ("[03:12]", "11:22.5") jump the playhead there. Not inside code.
  function linkTimes(frag) {
    const walk = document.createTreeWalker(frag, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement?.closest?.('code, pre, a') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
    const nodes = []; while (walk.nextNode()) nodes.push(walk.currentNode);
    const re = /(?<![\d:.])(\d{1,2}):([0-5]\d)(\.\d{1,2})?(?![\d:])/g;
    for (const n of nodes) {
      const s = n.textContent; if (!re.test(s)) continue; re.lastIndex = 0;
      const out = document.createDocumentFragment(); let last = 0;
      for (const m of s.matchAll(re)) {
        const t = Number(m[1]) * 60 + Number(m[2]) + (m[3] ? Number(m[3]) : 0);
        if (stage.duration && t > stage.duration + 0.5) continue;
        out.append(s.slice(last, m.index), h('a.tlink', { title: 'Jump to this moment', on: { click: (e) => { e.preventDefault(); stage.pause(); const near = txLines.find((l) => Math.abs(l.t0 - t) < 0.15); stage.seek(near ? near.t0 + 0.01 : t); } } }, m[0]));
        last = m.index + m[0].length;
      }
      if (!last) continue;
      out.append(s.slice(last)); n.replaceWith(out);
    }
    return frag;
  }
  async function sendText(text) { const draft = ta.value; ctx.classList.add('hidden'); ctx._id = null; ta.value = text; await send(); if (draft && draft !== text) { ta.value = draft; grow(); } }
  async function renderTranscript() {
    clearTimeout(txPoll); if (sideTab !== 'transcript') return;
    if (!transcriptHost.childNodes.length) transcriptHost.append(h('div.section', h('div.muted.small', 'Loading…')));
    let d; try { d = await api.transcript(project.id, activeEntry()); } catch (e) { lost(e); return transcriptHost.replaceChildren(h('div.section', h('div.muted', e.message))); }
    if (gone || sideTab !== 'transcript') return;
    txLines = d.lines || []; const keys = new Set(txLines.map(txKey)); for (const k of [...txSel]) if (!keys.has(k)) txSel.delete(k);
    const busy = d.files.some((f) => f.state === 'running' || f.state === 'queued');
    const status = h('div.tx-status');
    if (!d.engine.ready) status.append(h('p.small', d.engine.reason || 'Transcription is not available on this computer.'));
    else if (d.engine.note && busy) status.append(h('p.small.muted', d.engine.note));
    if (!d.files.length) status.append(h('p.small.muted', 'No footage with sound yet. Add a video with sound in Assets; it is transcribed automatically.'));
    for (const f of d.files) {
      if (f.state === 'running') status.append(h('div.tx-file', h('span.spin'), h('span', `Transcribing ${f.name}${f.duration > 60 ? ` (${Math.round(f.duration / 60)} min)` : ''}… ${f.progress ? Math.round(f.progress * 100) + '%' : ''}`)));
      else if (f.state === 'queued') status.append(h('div.tx-file.muted', `Waiting: ${f.name}`));
      else if (f.state === 'error') status.append(h('div.tx-file.err', h('span', `${f.name}: ${String(f.error).split('\n')[0]}`), btn('Try again', { cls: 'sm', onClick: async () => { try { await api.transcribeAgain(project.id, f.rel); renderTranscript(); } catch (e) { toast(e.message, 'err'); } } }), String(f.error).includes('\n') ? h('pre.log', f.error) : null));
    }
    const filter = h('input.text.sm', { type: 'search', placeholder: 'Find words…', value: txFilter, on: { input: (e) => { txFilter = e.target.value; drawLines(); }, keydown: (e) => e.stopPropagation() } });
    const removeBtn = btn('Remove', { cls: 'sm', icon: 'trash', title: 'Ask the agent to cut the ticked lines out of the video and close the gaps', onClick: () => {
      const chosen = txLines.filter((l) => txSel.has(txKey(l))).sort((a, b) => a.t0 - b.t0); if (!chosen.length) return;
      txSel.clear(); drawLines();
      sendText(`Remove these spoken parts from the video: cut each one out and close the gap (TRANSCRIPT.md has the clip and source times):\n${chosen.map((l) => `- [${txT1(l.t0)}–${txT1(l.t1)}] ${l.clip ? '#' + l.clip + ' ' : ''}(${l.src.split('/').pop()} ${l.s0.toFixed(2)}–${l.s1.toFixed(2)}) "${l.text}"`).join('\n')}`);
    } });
    const auditBtn = btn('Audit', { cls: 'sm', icon: 'spark', title: 'Ask the agent to review what is said (and shown) for a public post: NDA, confidential, legal, personal data. It changes nothing.', onClick: () => sendText('Audit this video before it is posted publicly (LinkedIn, social). Read TRANSCRIPT.md, and look at the frames for on-screen text. Flag anything confidential or under NDA (customer names, deals, numbers, unreleased features, internal tools or data), personal data, legal or compliance claims, and anything off-brand. For each one: the time as [mm:ss], the quote, why it is a risk, and cut or keep. Change nothing.') });
    const tools = h('div.tx-tools', filter, removeBtn, auditBtn);
    const list = h('div.tx-lines');
    function drawLines() {
      removeBtn.disabled = !txSel.size; removeBtn.lastChild.textContent = txSel.size ? `Remove ${txSel.size}` : 'Remove';
      auditBtn.disabled = !txLines.length;
      const words = txFilter.trim().toLowerCase();
      const shown = words ? txLines.filter((l) => l.text.toLowerCase().includes(words)) : txLines;
      list.replaceChildren(...shown.map((l) => {
        const k = txKey(l);
        const cb = h('input', { type: 'checkbox', checked: txSel.has(k), title: 'Tick to remove (shift: a range)', on: { click: (e) => {
          e.stopPropagation(); const on = e.target.checked;
          if (e.shiftKey && txAnchor) { const a = txLines.findIndex((x) => txKey(x) === txAnchor), b = txLines.indexOf(l); for (let i = Math.min(a, b); i <= Math.max(a, b); i++) on ? txSel.add(txKey(txLines[i])) : txSel.delete(txKey(txLines[i])); }
          else on ? txSel.add(k) : txSel.delete(k);
          txAnchor = k; drawLines();
        } } });
        return h('div.tx-line', { class: `tx-line${txSel.has(k) ? ' sel' : ''}`, 'data-t0': l.t0, 'data-t1': l.t1, title: `${txT1(l.t0)}–${txT1(l.t1)} · ${l.clip ? '#' + l.clip + ' · ' : ''}${l.src.split('/').pop()} ${l.s0.toFixed(1)}s`, on: { click: () => { stage.pause(); stage.seek(Math.min(stage.duration, l.t0 + 0.01)); } } },
          cb, h('span.tx-t', txT(l.t0)), h('span.tx-text', l.text), l.partial ? h('span.tx-cut', { title: 'Cut mid-sentence by the clip edge' }, '✂') : null);
      }));
      if (words && !shown.length) list.append(h('div.muted.small', { style: { padding: '8px 12px' } }, 'No line has those words.'));
      markNowLine(true);
    }
    const foot = d.files.some((f) => f.state === 'done') ? h('p.hint.tx-foot', `Transcribed on this computer (${d.engine.kind === 'whisper' ? 'Whisper' : 'Apple speech recognition'}); nothing is uploaded. The agent reads it from TRANSCRIPT.md.`) : null;
    const keep = sideBody.scrollTop;
    transcriptHost.replaceChildren(status, txLines.length || d.files.length ? tools : '', list, foot || '');
    drawLines(); sideBody.scrollTop = keep;
    if (busy) { clearTimeout(txPoll); txPoll = setTimeout(renderTranscript, 2000); }
  }
  // Follow the playhead: highlight the line being spoken (and keep it in view while playing).
  let txNow = null;
  function markNowLine(force = false) {
    if (sideTab !== 'transcript') return;
    const t = stage.time; const el = [...transcriptHost.querySelectorAll('.tx-line')].filter((x) => t >= Number(x.dataset.t0) - 0.1 && t < Number(x.dataset.t1) + 0.05).pop() || null; // overlap: the later line
    if (el === txNow && !force) return;
    txNow?.classList.remove('now'); txNow = el; el?.classList.add('now');
    if (el && stage.playing) el.scrollIntoView({ block: 'nearest' });
  }
  stage.on('time', () => markNowLine()); stage.on('ready', () => { if (sideTab === 'transcript') renderTranscript(); });
  async function renderAssets() {
    clearInterval(assetsPoll);
    assetsHost.replaceChildren(h('div.section', h('div.muted.small', 'Loading…')));
    let data; try { data = await api.assets(project.id); } catch (e) { lost(e); return assetsHost.replaceChildren(h('div.section', h('div.muted', e.message))); }
    if (gone) return;
    const dirIn = h('input.text', { value: data.assetsDir || '', placeholder: '/Users/you/Movies/my-footage' });
    const link = h('div.section', h('h3', 'Asset folder'), h('p.small.muted', 'Point ChopChop at a folder on this computer. New files dropped there are picked up and analyzed automatically (cuts, keyframes, tempo), and the agent can use them as library/<name>.'), dirIn, h('div', { style: { display: 'flex', gap: '6px', marginTop: '8px' } }, btn(data.assetsDir ? 'Update' : 'Link folder', { cls: 'sm primary', onClick: async () => { try { project = await api.updateProject(project.id, { assetsDir: dirIn.value.trim() || null }); toast(dirIn.value.trim() ? 'Folder linked, analyzing…' : 'Unlinked', 'ok'); renderAssets(); } catch (e) { toast(e.message, 'err'); } } }), data.assetsDir ? btn('Unlink', { cls: 'sm ghost', onClick: async () => { project = await api.updateProject(project.id, { assetsDir: null }); renderAssets(); } }) : null, h('span', { style: { flex: 1 } }), btn('Re-analyze all', { cls: 'sm ghost', onClick: async () => { await api.analyze(project.id, true); toast('Analyzing…'); renderAssets(); } })));
    const list = h('div', { style: { display: 'grid', gap: '8px', padding: '10px 12px' } });
    if (!data.items.length) list.append(h('div.empty', h('p', 'No media yet.'), h('p.small', 'Drop video, audio or images into the project\'s assets/ folder or link a folder above.')));
    for (const it of data.items) {
      const a = it.analysis; const src = it.rel;
      const thumb = a?.sheet || a?.frames?.[0]?.file;
      const beat = a?.audio && a.audio.confidence >= 0.15 ? a.audio : null;
      const meta = a ? [a.duration ? fmtTime(a.duration) : null, a.width && it.kind !== 'audio' ? `${a.width}×${a.height}` : null, a.scenes ? `${a.scenes} cuts` : null, beat ? `${beat.bpm} BPM` : (a.audio ? 'no clear beat' : null)].filter(Boolean).join(' · ') : (it.analyzed ? '' : 'analyzing…');
      list.append(h('div.version-row', { style: { cursor: 'default' } },
        thumb ? h('img', { src: `/project-files/${project.id}/${thumb}`, style: { width: '96px', cursor: 'zoom-in' }, on: { click: () => modal(src, h('img.zoom', { src: `/project-files/${project.id}/${thumb}` }), { wide: true }) } }) : h('div.noimg', { style: { width: '96px', display: 'grid', placeItems: 'center', color: 'var(--fg-2)', fontSize: '11px' } }, it.kind),
        h('div.vb', h('div.l', h('span.mono.small', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, src)), h('div.n', meta || ' '),
          h('div', { style: { display: 'flex', gap: '4px', marginTop: '6px', flexWrap: 'wrap' } },
            btn('Insert at playhead', { cls: 'sm', icon: 'plus', onClick: async () => { try { const r = await api.insertClip(project.id, { src, start: Math.round(stage.time * 100) / 100, duration: it.kind === 'image' ? 3 : (a?.duration ? Math.min(a.duration, Math.max(0.5, (stage.duration || 5) - stage.time)) : null), track: it.kind === 'audio' ? 9 : 1, muted: it.kind === 'video' }); applied(r, `adding #${r.id}`); selectClip(r.id); toast(`Added #${r.id}`, 'ok'); } catch (e) { toast(e.message, 'err'); } } }),
            btn('Mention in chat', { cls: 'sm ghost', icon: 'chat', onClick: () => { ta.value = (ta.value ? ta.value + ' ' : '') + `\`${src}\``; ta.focus(); } }),
            beat ? btn(`Beats ${beat.bpm}`, { cls: 'sm ghost', title: 'Show the beat grid on the timeline', onClick: () => { beatGrid = beatGrid?.src === src ? null : { src, beats: beat.beats, bpm: beat.bpm }; renderTimeline(); } }) : null))));
    }
    const job = data.analyzing ? h('div.section', h('div.small.muted', 'Analyzing media…'), h('div.progress', h('i'))) : null;
    // Built-in sound effects (assets/sfx/ in the project): listen, or put one on the timeline at the playhead.
    const playSfx = (fx) => { sfxPlayer?.pause(); sfxPlayer = new Audio(`/project-files/${project.id}/${fx.rel}`); sfxPlayer.volume = 0.6; sfxPlayer.play().catch(() => {}); };
    const addSfx = async (fx) => {
      const start = Math.round(stage.time * 100) / 100; const room = (stage.duration || 0) - start; // never makes the video longer
      try { const r = await api.insertClip(project.id, { src: fx.rel, start, duration: room > 0.05 ? Math.min(fx.seconds, room) : fx.seconds, track: 10, volume: 0.6 }); applied(r, `adding #${r.id}`); selectClip(r.id); toast(`Added #${r.id} at ${fmtTime(start)}`, 'ok'); } catch (e) { toast(e.message, 'err'); }
    };
    const sfx = data.sfx?.length ? h('details.sfx', { open: sfxOpen, on: { toggle: (e) => { sfxOpen = e.currentTarget.open; } } }, h('summary', `Sound effects (${data.sfx.length})`),
      h('p.small.muted', 'Play one, or add it at the playhead. You can also ask: "add a pop when the badge appears".'),
      ...data.sfx.map((fx) => h('div.sfx-row', { title: fx.use },
        btn('', { cls: 'sm ghost icon', icon: 'play', title: `Play ${fx.name}`, onClick: () => playSfx(fx) }),
        h('b', fx.name), h('span.muted', fx.use),
        btn('', { cls: 'sm ghost icon', icon: 'plus', title: `Add ${fx.name} at the playhead`, onClick: () => addSfx(fx) })))) : null;
    assetsHost.replaceChildren(...[link, job, sfx, h('div.section', h('h3', `Media (${data.items.length})`), h('p.small.muted', 'Tell the agent what to do with them: "cut library/demo.mp4 to the music, UI-only shots, 15 seconds".')), list].filter(Boolean));
    // One poll at a time: two lists can be on their way at once (the tab clicked twice), and each used to start its own.
    clearInterval(assetsPoll);
    if (data.analyzing || data.items.some((i) => !i.analyzed)) assetsPoll = setInterval(async () => { const d = await api.assets(project.id).catch((e) => { lost(e); return null; }); if (d && !gone && !d.analyzing && d.items.every((i) => i.analyzed)) { clearInterval(assetsPoll); if (sideTab === 'assets') renderAssets(); } }, 2500);
  }
  let beatGrid = null;
  let sfxOpen = false; let sfxPlayer = null; // the Sound effects list in the Assets tab

  // ---------- brand
  async function renderBrand() {
    brandHost.replaceChildren(h('div.section', h('div.muted.small', 'Loading…')));
    let b; try { b = await api.brand(project.id); } catch (e) { return brandHost.replaceChildren(h('div.section', h('div.muted', e.message))); }
    const color = (key, label) => { const inp = h('input', { type: 'color', value: b.colors[key] || '#000000', style: { width: '36px', height: '28px', padding: 0, border: 0, background: 'none' } }); const txt = h('input.text', { value: b.colors[key] || '', style: { fontFamily: 'var(--mono)' } }); inp.addEventListener('input', () => { txt.value = inp.value; }); txt.addEventListener('change', () => { if (/^#[0-9a-f]{6}$/i.test(txt.value)) inp.value = txt.value; }); return { row: h('div.irow', h('span', label), h('div', { style: { display: 'flex', gap: '6px' } }, inp, txt)), get: () => txt.value.trim() }; };
    const rows = { primary: color('primary', 'Primary'), background: color('background', 'Background'), text: color('text', 'Text'), muted: color('muted', 'Muted'), accent: color('accent', 'Accent') };
    const font = h('input.text', { value: b.font.family || '' }); const fontUrl = h('input.text', { value: b.font.url || '', placeholder: 'https://fonts.googleapis.com/css2?family=…' });
    const logo = h('input.text', { value: b.logo || '', placeholder: 'assets/logo.svg or library/logo.png' }); const name = h('input.text', { value: b.name || '', placeholder: 'Brand name' }); const notes = h('textarea.text', { rows: 3, value: b.notes || '', placeholder: 'Tone, do/don\'t, anything the agent should respect' });
    brandHost.replaceChildren(h('div.section', h('h3', 'Brand kit'), h('p.small.muted', 'Saved to brand.json and brand.css in the project. Templates and the agent use these as CSS variables (--brand-primary …), so you can rebrand a video without touching the composition.'),
      h('div.inspector', { style: { border: 0, padding: 0 } }, h('div.irow', h('span', 'Name'), name), ...Object.values(rows).map((r) => r.row), h('div.irow', h('span', 'Font'), font), h('div.irow', h('span', 'Font URL'), fontUrl), h('div.irow', h('span', 'Logo'), logo)), h('label.field', { style: { marginTop: '10px' } }, h('span', 'Notes for the agent'), notes),
      h('div', { style: { display: 'flex', gap: '6px' } }, btn('Save brand', { cls: 'primary sm', icon: 'check', onClick: async () => { try { await api.saveBrand(project.id, { name: name.value, colors: Object.fromEntries(Object.entries(rows).map(([k, r]) => [k, r.get()])), font: { family: font.value, url: fontUrl.value.trim() }, logo: logo.value.trim(), notes: notes.value }); toast('Brand saved', 'ok'); await stage.reload(true); } catch (e) { toast(e.message, 'err'); } } }), btn('Ask agent to apply', { cls: 'sm ghost', icon: 'spark', onClick: () => { ta.value = 'Apply brand.css variables everywhere in the composition (colors, font, logo) instead of hard-coded values.'; ta.focus(); } }))),
      motionSection());
  }
  function motionSection() {
    const ta2 = h('textarea.text', { rows: 14, spellcheck: false, style: { fontFamily: 'var(--mono)', fontSize: '12px' }, placeholder: 'Loading MOTION.md…' });
    api.file(project.id, 'MOTION.md').then((t) => { ta2.value = t; }).catch(() => { ta2.value = '# Motion guidelines\n\n## Principles\n- \n\n## Timing\n- \n\n## Easing\n- \n\n## Scale and zoom\n- \n\n## Transitions\n- \n'; });
    return h('div.section', h('h3', 'Motion guidelines'), h('p.small.muted', 'MOTION.md: how things are allowed to move (timing, easing, zoom limits, transitions). The agent reads it on every edit and must follow it. Paste your design system\'s motion principles here.'), ta2,
      h('div', { style: { display: 'flex', gap: '6px', marginTop: '8px' } }, btn('Save guidelines', { cls: 'primary sm', icon: 'check', onClick: async () => { try { await api.saveFile(project.id, 'MOTION.md', ta2.value); toast('MOTION.md saved', 'ok'); } catch (e) { toast(e.message, 'err'); } } }), btn('Ask agent to re-time to these rules', { cls: 'sm ghost', icon: 'spark', onClick: () => { ta.value = 'Re-time every animation and transition in the composition to follow MOTION.md exactly (durations, easing, zoom limits). List what you changed.'; ta.focus(); } })));
  }

  // ---------- history (snapshots of the active composition)
  async function renderHistory() {
    historyHost.replaceChildren(h('div.section', h('div.muted.small', 'Loading…')));
    let data; try { data = await api.history(project.id); } catch (e) { return historyHost.replaceChildren(h('div.section', h('div.muted', e.message))); }
    const rows = data.items.map((it, i) => h('div.version-row', { style: { cursor: 'default', alignItems: 'center' } },
      h('div.vb', h('div.l', h('span', { style: { color: it.by === 'agent' ? 'var(--agent)' : 'var(--fg)' } }, it.by === 'agent' ? 'Agent' : 'You'), h('span.small.muted', relTime(it.at)), h('span.spacer', { style: { flex: 1 } }), i === 0 ? h('span.pill', 'latest') : null), h('div.n', it.label || '(no label)')),
      i === 0 ? null : btn('Restore', { cls: 'sm', icon: 'undo', title: 'Make the composition exactly like this snapshot (the current state is snapshotted first)', onClick: async () => { try { const r = await api.restore(project.id, it.file); composition = r.composition; await reloadComp(); toast('Restored', 'ok'); renderHistory(); } catch (e) { toast(e.message, 'err'); } } })));
    historyHost.replaceChildren(h('div.section', h('h3', `History · ${data.entry}`), h('p.small.muted', 'A snapshot is taken before and after every change: timeline drags, Files edits, agent runs. Restore brings that state back; nothing is lost because the current state is snapshotted first.')), h('div', { style: { display: 'grid', gap: '6px', padding: '0 12px 12px' } }, ...(rows.length ? rows : [h('div.muted.small', 'No snapshots yet. They appear as soon as something changes.')])));
  }

  // ---------- compositions (main + variants): custom picker with rename / delete inside the menu
  const nameOf = (v) => (v ? v.title || (v.entry === 'index.html' ? 'Main' : v.name) : 'Main');
  const compTrigger = h('button.btn.comp-trigger', { title: 'Which composition you are working on. Rename, delete or add one from this menu.', 'aria-haspopup': 'menu' }, h('span.ct-name', 'Main'), svg('chevron'));
  const compMenu = h('div.menu.comp-menu.hidden', { role: 'menu' });
  const compPicker = h('div.menuwrap.comppick', compTrigger, compMenu);
  let compData = null;
  let renderVariants = async function () {
    try { compData = await api.variants(project.id); } catch { return; }
    drawCompName();
    if (!compMenu.classList.contains('hidden')) drawCompMenu();
  };
  // A new video's composition carries the video's name, so the top bar read "My video | My video". When the two
  // are the same the name is shown once, with the arrow that opens this menu next to it.
  function drawCompName() {
    const n = nameOf(compData?.variants.find((v) => v.entry === compData.active)); const same = n.trim().toLowerCase() === String(project.name || '').trim().toLowerCase();
    compTrigger.querySelector('.ct-name').textContent = same ? '' : n; compPicker.classList.toggle('bare', same); compTrigger.setAttribute('aria-label', `Composition: ${n}`);
  }
  const onCompDoc = (e) => { if (!compPicker.contains(e.target)) closeCompMenu(); };
  function openCompMenu() { drawCompMenu(); compMenu.classList.remove('hidden'); compTrigger.classList.add('active'); setTimeout(() => document.addEventListener('pointerdown', onCompDoc), 0); window.addEventListener('blur', closeCompMenu); }
  function closeCompMenu() { compMenu.classList.add('hidden'); compTrigger.classList.remove('active'); document.removeEventListener('pointerdown', onCompDoc); window.removeEventListener('blur', closeCompMenu); }
  compTrigger.addEventListener('click', () => (compMenu.classList.contains('hidden') ? openCompMenu() : closeCompMenu()));
  compMenu.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeCompMenu(); compTrigger.focus(); } });
  const rowBtn = (ic, title, fn) => h('button.cr-btn', { title, 'aria-label': title, on: { click: (e) => { e.stopPropagation(); fn(); } } }, svg(ic));
  function drawCompMenu(editing = null) {
    if (!compData) return;
    const rows = compData.variants.map((v) => {
      const isMain = v.entry === 'index.html'; const active = v.entry === compData.active;
      if (editing === v.entry) {
        const inp = h('input.text.comp-rename', { value: nameOf(v), placeholder: 'Name' });
        let done = false;
        const finish = async (save) => {
          if (done) return; done = true; const n = inp.value.trim();
          if (save && n && n !== nameOf(v)) { try { await api.renameVariant(project.id, v.entry, n); toast(`Renamed to ${n}`, 'ok'); } catch (err) { toast(err.message, 'err'); } await renderVariants(); }
          drawCompMenu();
        };
        inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); } });
        inp.addEventListener('blur', () => finish(true));
        setTimeout(() => { inp.focus(); inp.select(); }, 0);
        return h('div.comp-row.editing', svg('pen'), inp);
      }
      return h('div.comp-row', { class: `comp-row ${active ? 'on' : ''}`, role: 'menuitemradio', tabindex: 0, 'aria-checked': String(active), on: { click: () => activateComp(v.entry), keydown: (e) => { if (e.key === 'Enter') activateComp(v.entry); } } },
        active ? svg('check') : h('span.cr-gap'), h('span.cr-name', nameOf(v)), isMain ? h('span.cr-tag', 'main') : null,
        h('span.cr-actions', rowBtn('pen', 'Rename', () => drawCompMenu(v.entry)), isMain ? null : rowBtn('trash', 'Delete', () => deleteComp(v))));
    });
    compMenu.replaceChildren(...rows, h('div.menu-sep'),
      h('button.menu-item', { on: { click: () => newVariant() } }, svg('plus'), h('span.mi-text', h('span', 'New variant from this one'), h('span.mi-hint', 'A copy you can take in another direction'))));
  }
  async function activateComp(entry) {
    closeCompMenu(); if (entry === activeEntry()) return;
    try { const r = await api.activateVariant(project.id, entry); project.composition = r.active === 'index.html' ? null : r.active; } catch (e) { toast(e.message, 'err'); }
    await renderVariants(); await reloadComp();
  }
  async function deleteComp(v) {
    closeCompMenu();
    if (!(await modal(`Delete "${nameOf(v)}"?`, h('p.muted', 'This variant is removed. The main composition and the other variants are kept.'), { actions: [{ label: 'Delete', cls: 'danger', value: true }] }))) return;
    try { const r = await api.deleteVariant(project.id, v.entry); project.composition = r.active === 'index.html' ? null : r.active; toast('Deleted', 'ok'); } catch (e) { toast(e.message, 'err'); }
    await renderVariants(); await reloadComp();
  }
  async function newVariant() {
    closeCompMenu();
    const name = h('input.text', { placeholder: 'e.g. warm cut, vertical, shorter' });
    if (!(await modal('New variant', h('div', h('p.muted', 'A copy of the current composition you can change independently. The original stays as it is. You can also just tell the agent: "make another version that is …".'), name), { actions: [{ label: 'Create', cls: 'primary', value: true }] }))) return;
    try { const r = await api.createVariant(project.id, name.value.trim() || 'variant', activeEntry()); project.composition = r.active; toast('Variant created', 'ok'); } catch (e) { toast(e.message, 'err'); }
    await renderVariants(); await reloadComp();
  }
  renderVariants();

  function selectClip(id, { fromStage = false } = {}) {
    if (selGap) { selGap = null; for (const el of tracksEl.querySelectorAll('.tgap.sel')) el.classList.remove('sel'); } // a clip or a gap, not both
    selected = id || null;
    if (!fromStage) stage.select(selected);
    tracksEl.querySelectorAll('.tclip').forEach((el) => el.classList.toggle('sel', !!selected && el.dataset.id === selected));
    renderLayers(true);
    renderInspector();
    if (selected) ctxChip(selected);
  }

  // ---------- chat
  const msgs = h('div.msgs');
  const ta = h('textarea', { placeholder: 'Ask the agent to make or change something…', rows: 1 });
  const ctx = h('span.ctx.hidden');
  const grow = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight, 220)}px`; };
  ta.addEventListener('input', grow);
  const sendBtn = h('button.roundbtn.btn.primary', { title: 'Send (Enter)', 'aria-label': 'Send', on: { click: () => send() } }, svg('send'));
  const stopBtn = h('button.roundbtn.stop.hidden', { title: 'Stop the agent', 'aria-label': 'Stop', on: { click: async () => { try { await api.agentCancel(project.id); toast('Stopping…'); } catch (e) { toast(e.message, 'err'); } } } }, svg('stop'));
  const setBusy = (on) => { stopBtn.classList.toggle('hidden', !on); sendBtn.title = on ? 'Queue this message (Enter): it runs when the agent finishes' : 'Send (Enter)'; ta.placeholder = on ? 'Agent is working… type the next request and it will queue' : 'Ask the agent to make or change something…'; };
  const agentSel = h('select.pick', { title: 'Which coding agent edits the composition (runs on this computer, on your own account)', on: { change: async () => { try { project = await api.updateProject(project.id, { agent: agentSel.value }); toast(`Using ${caps.agents?.[agentSel.value]?.label || agentSel.value}`, 'ok'); } catch (e) { toast(e.message, 'err'); } } } },
    Object.entries(caps.agents || { claude: { label: 'Claude Code', available: caps.claude } }).map(([k, v]) => h('option', { value: k, selected: agentKind() === k }, `${v.label}${v.available ? '' : ' (not installed)'}`)));
  const fitPick = () => { const cv = fitPick.cv || (fitPick.cv = document.createElement('canvas').getContext('2d')); cv.font = getComputedStyle(agentSel).font || '12px sans-serif'; agentSel.style.width = `${Math.ceil(cv.measureText(agentSel.selectedOptions[0]?.textContent || '').width) + 30}px`; };
  agentSel.addEventListener('change', fitPick); requestAnimationFrame(fitPick);
  const newChatBtn = h('button.pick.iconpick', { title: 'New conversation (the agent forgets this chat; files are kept)', 'aria-label': 'New conversation', on: { click: async () => { if (await modal('Start a new conversation?', h('p.muted', 'The agent forgets this chat. The composition files are kept.'), { actions: [{ label: 'New conversation', cls: 'primary', value: true }] })) { await api.agentReset(project.id); project.chat = []; renderChat([]); } } } }, svg('plus'));
  // Images pasted, dropped or picked wait here and go with the next message (the server saves them to assets/chat/).
  const pending = []; const tray = h('div.tray.hidden');
  const IMG_TYPES = /^image\/(png|jpeg|webp|gif)$/;
  const fileIn = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', multiple: true, hidden: true, on: { change: () => { addImages(fileIn.files); fileIn.value = ''; } } });
  const attachBtn = h('button.pick.iconpick', { title: 'Add images: feedback, references or pictures for the video (you can also paste or drop them)', 'aria-label': 'Add images', on: { click: () => fileIn.click() } }, svg('image'));
  function addImages(files) {
    const list = [...(files || [])]; const imgs = list.filter((f) => IMG_TYPES.test(f.type));
    if (list.length > imgs.length) toast('Only PNG, JPEG, WebP or GIF images can go in the chat. Add videos and audio in the Assets tab.', 'err');
    for (const f of imgs) {
      if (pending.length >= 8) { toast('Up to 8 images per message', 'err'); break; }
      if (f.size > 20 * 1024 * 1024) { toast(`${f.name} is over 20 MB`, 'err'); continue; }
      pending.push({ file: f, url: URL.createObjectURL(f) });
    }
    renderTray(); if (imgs.length) ta.focus();
  }
  function renderTray() {
    tray.classList.toggle('hidden', !pending.length);
    tray.replaceChildren(...pending.map((p, i) => h('div.thumb', { title: p.file.name }, h('img', { src: p.url, alt: p.file.name }),
      h('button.x', { title: 'Remove', 'aria-label': `Remove ${p.file.name}`, on: { click: () => { URL.revokeObjectURL(p.url); pending.splice(i, 1); renderTray(); } } }, svg('close')))));
  }
  const asDataUrl = (f) => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(new Error(`Could not read ${f.name}`)); r.readAsDataURL(f); });
  ta.addEventListener('paste', (e) => {
    const imgs = [...(e.clipboardData?.files || [])].filter((f) => IMG_TYPES.test(f.type)); if (!imgs.length) return;
    if (!e.clipboardData.getData('text/plain')) e.preventDefault();
    addImages(imgs);
  });
  const compose = h('div.compose', h('div.box', ctx, tray, ta, h('div.row', agentSel, attachBtn, newChatBtn, h('span.spacer'), h('span.hint', 'Enter ↵'), stopBtn, sendBtn)), fileIn);
  // A project that remakes a reference video: how far it is, and Stop, Continue or Start. First the look of the film
  // (one run of the agent), then the shots (several agents side by side), then one check of the whole film.
  const remakeBar = h('div.remakebar.hidden');
  function renderRemake() {
    const rm = project.remake; const seenKey = `videditor.remakeSeen.${project.id}`;
    if (!rm || (rm.state === 'done' && localStorage.getItem(seenKey))) { remakeBar.classList.add('hidden'); return; }
    const total = rm.shots; const built = (rm.built || []).length; const now = rm.building || [];
    const names = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
    const act = async (action) => {
      try { const r = await api.remake(project.id, action, action === 'start' ? { agent: agentSel.value || agentKind() } : {}); project.remake = r.remake; renderRemake(); if (action === 'start' && !agentJob) followNextQueued(); }
      catch (e) { toast(e.message, 'err', { ms: 8000 }); }
    };
    let text; let action = null;
    if (rm.state === 'running') {
      text = !rm.look ? 'Remake: working out the look of the film' : built >= total ? 'Remake: checking the whole film'
        : now.length ? `Remake: building shot${now.length === 1 ? '' : 's'} ${names(now)} · ${built} of ${total} built` : `Remake: ${built} of ${total} shots built`;
      action = btn('Stop', { cls: 'sm', title: 'Stop now. The shots that are built stay, and Continue builds the rest.', onClick: () => act('stop') });
    }
    else if (rm.state === 'stopped') { text = built < total ? `Remake paused: ${built} of ${total} shots built` : `Remake paused: all ${total} shots built, the last check is left`; action = btn('Continue', { cls: 'sm primary', onClick: () => act('start') }); }
    else if (rm.state === 'ready') { text = `Remake of ${rm.name}: ${total} shot${total === 1 ? '' : 's'} to build`; action = btn('Start', { cls: 'sm primary', onClick: () => act('start') }); }
    else {
      const ref = (project.versions || []).find((v) => v.id === rm.versionId); const latest = (project.versions || []).slice(-1)[0];
      text = 'Remake built';
      action = h('span.ractions', ref && latest && latest.id !== ref.id ? h('a.btn.sm', { href: `#/p/${project.id}/compare?a=${ref.id}&b=${latest.id}` }, 'Compare with the reference') : h('span.muted', 'Rendering…'), btn('', { icon: 'close', cls: 'ghost icon sm', title: 'Hide', onClick: () => { localStorage.setItem(seenKey, '1'); renderRemake(); } }));
    }
    remakeBar.classList.remove('hidden');
    remakeBar.replaceChildren(...[
      h('div.rline', h('span.rtext', text), action),
      rm.state === 'done' ? null : h('div.progress', h('i', { style: { width: `${Math.round((Math.min(rm.done || 0, total + 2) / (total + 2)) * 100)}%` } })),
      rm.state === 'stopped' && rm.why ? h('div.rwhy', rm.why) : null,
    ].filter(Boolean));
  }
  const chat = h('div.chat', msgs, remakeBar, compose);
  // Drop images anywhere on the chat panel.
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  let dragDepth = 0;
  chat.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; compose.classList.add('dropping'); });
  chat.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  chat.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; compose.classList.remove('dropping'); } });
  chat.addEventListener('drop', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.stopPropagation(); dragDepth = 0; compose.classList.remove('dropping'); addImages(e.dataTransfer.files); });
  // Enter sends, Shift+Enter makes a new line, ⌘/Ctrl+Enter also sends; Esc leaves the box.
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } else if (e.key === 'Escape') ta.blur(); e.stopPropagation(); });
  function ctxChip(id) { ctx.classList.remove('hidden'); ctx.replaceChildren('About ', h('code', `#${id}`), btn('', { icon: 'close', cls: 'ghost icon sm', title: 'Clear', onClick: () => { ctx.classList.add('hidden'); ctx._id = null; } })); ctx._id = id; }
  // Tool calls become compact step rows (Cursor-style): "Edited index.html", "Searched tagline", "Ran ffprobe …".
  const TOOL_VIEW = { Read: ['file', 'Read'], Edit: ['pen', 'Edited'], MultiEdit: ['pen', 'Edited'], Write: ['pen', 'Wrote'], NotebookEdit: ['pen', 'Edited'], Grep: ['search', 'Searched'], Glob: ['search', 'Listed'], LS: ['folder', 'Listed'], Bash: ['terminal', 'Ran'], WebFetch: ['link', 'Fetched'], WebSearch: ['search', 'Searched the web'], Task: ['sparkle', 'Delegated'], TodoWrite: ['check', 'Planned'] };
  function stepRow(t) {
    if (t.note) return h('div.step.note', t.note.replace(/\s+/g, ' ').trim());
    const name = String(t.name || ''); const mcp = name.match(/^mcp__.+?__(.+)$/);
    const [ic, verb] = TOOL_VIEW[name] || (mcp ? ['sparkle', mcp[1].replace(/_/g, ' ')] : ['sparkle', name]);
    const what = (t.detail || '').replace(/\s+/g, ' ').trim();
    return h('div.step', { title: `${name} ${t.detail || ''}`.trim() }, svg(ic), h('span.verb', verb), what ? h('span.what', what) : null);
  }
  function stepsEl(m) {
    const n = m.tools.filter((t) => !t.note).length; const open = m.live || m._open === true || (m._open !== false && n <= 3 && !m.tools.some((t) => t.note));
    const box = h('div.steps', { class: `steps ${open ? 'open' : ''}` });
    const edited = new Set(m.tools.filter((t) => /^(Edit|MultiEdit|Write)$/.test(t.name) && t.detail).map((t) => t.detail.split('/').pop()));
    const summary = edited.size ? `Edited ${[...edited].slice(0, 2).join(', ')}${edited.size > 2 ? ` +${edited.size - 2}` : ''}` : `${n} step${n > 1 ? 's' : ''}`;
    const head = h('div.shead', { on: { click: () => { m._open = !box.classList.contains('open'); box.classList.toggle('open', m._open); } } }, svg('chevron'), h('span', m.live ? `${n} step${n > 1 ? 's' : ''}` : summary), !m.live && edited.size ? h('span.muted', ` · ${n} step${n > 1 ? 's' : ''}`) : null);
    box.append(head, h('div.slist', m.tools.filter((t, i) => !(t.note && t.note === m.text && i === m.tools.length - 1)).map(stepRow)));
    return box;
  }
  // Tight replies: show the summary (text before `Details:` or the first paragraph); the rest folds away.
  function splitReply(text) {
    const t = String(text || '').trim(); const k = t.search(/^\s*(details|more|notes):\s*$/im);
    if (k >= 0) return { head: t.slice(0, k).trim(), rest: t.slice(k).replace(/^\s*(details|more|notes):\s*/i, '').trim() };
    const paras = t.split(/\n\s*\n/); const headLen = (s) => s.split('\n').length;
    if (paras.length > 1) { let n = 0; const head = []; for (const p of paras) { if (head.length && n + headLen(p) > 4) break; head.push(p); n += headLen(p); } if (head.length < paras.length) return { head: head.join('\n\n'), rest: paras.slice(head.length).join('\n\n') }; }
    const lines = t.split('\n'); if (paras.length === 1 && lines.length > 5 && !lines.some((l) => /^\s*([-*•]|\d+[.)])\s+/.test(l))) return { head: lines.slice(0, 3).join('\n'), rest: lines.slice(3).join('\n') };
    return { head: t, rest: '' };
  }
  function msgEl(m) {
    const el = h('div.msg', { class: `msg ${m.role}` });
    if (m.system) { el.classList.add('sys'); el.append(h('div.sysline', h('span', m.text), m.versionId ? h('a', { href: `#/p/${project.id}?v=${m.versionId}` }, 'Review ↗') : null)); return el; }
    if (m.role === 'user') {
      const pics = (m.images || []).map((p) => `/project-files/${project.id}/${p}`).concat(m.images ? [] : m.localImages || []);
      const picsEl = pics.length ? h('div.pics', pics.map((src, i) => h('img', { src, alt: m.images?.[i] || 'image', title: m.images?.[i] || '', on: { click: () => modal(m.images?.[i] || 'Image', h('img.zoom', { src }), { wide: true }) } }))) : null;
      if (m.queued) { el.classList.add('queued'); el.append(h('div.card', picsEl, m.text, h('div.qbar', h('span.qtag', 'Queued · runs when the agent finishes'), h('button.qremove', { title: 'Remove from the queue', on: { click: async () => { try { await api.unqueue(project.id, m.queueId); await syncChat(); } catch (e) { toast(e.message, 'err'); await syncChat(); } } } }, 'Remove')))); return el; }
      el.append(h('div.card', picsEl, m.text || null), h('div.meta', [m.author || getAuthor() || 'You', relTime(m.at)].filter(Boolean).join(' · '))); return el;
    }
    if (m.tools?.length && (m.tools.some((t) => !t.note) || m.live)) el.append(stepsEl(m));
    if (m.text) {
      const { head, rest } = splitReply(m.text);
      const body = h('div.body', linkTimes(md(head)));
      if (rest) { const det = h('div.details.hidden', linkTimes(md(rest))); const tg = h('button.more', { on: { click: () => { m._more = det.classList.toggle('hidden') === false; tg.classList.toggle('open', m._more); } } }, svg('chevron'), 'Details'); if (m._more) { det.classList.remove('hidden'); tg.classList.add('open'); } body.append(tg, det); }
      el.append(body);
    }
    if (m.error) el.append(h('div.errcard', m.error, h('div.actions', btn('Copy error', { cls: 'sm ghost', icon: 'copy', onClick: async () => { await copyText(m.error); toast('Copied', 'ok'); } }), btn('Run diagnostics', { cls: 'sm ghost', onClick: runDiagnostics }))));
    if (m.live) el.append(h('div.gen', h('span.shimmer', m.status && m.status !== 'thinking' ? m.status : 'Generating…')));
    if (!m.live && !m.error && m.text) el.append(h('div.meta', relTime(m.at)));
    return el;
  }
  function renderChat(list) {
    const atBottom = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 80;
    msgs.replaceChildren(...(list.length ? list.map(msgEl) : [h('div.empty-chat', h('div.ehead', svg('sparkle'), h('b', 'Make a video with the agent')), h('p', 'Describe what you want. The agent writes the composition on this computer; watch it in the preview, adjust on the timeline, talk and draw on the frame to change it.'), h('div.sugs', ['Make a 10-second product teaser: dark background, bold title, three feature lines, call to action at the end.', 'Change the title to "Hello world" and make it enter at 1s.', 'Add a warm gradient background and a logo sting at the start.'].map((s) => h('button.sug', { on: { click: () => { ta.value = s; grow(); ta.focus(); } } }, s))))]));
    if (atBottom || list.some((m) => m.live)) msgs.scrollTop = msgs.scrollHeight;
    renderRemake();
  }
  async function runDiagnostics() {
    const kind = agentSel.value || agentKind(); const name = caps.agents?.[kind]?.label || 'Claude Code';
    const pre = h('pre', `Checking the version of ${name} and sending it a one-line prompt in the project folder… (up to 90s)`);
    const close = modal(`${name} diagnostics`, h('div', h('p.small.muted', `This is what the ChopChop server sees when it runs ${name} on this computer. Paste it to whoever is helping you.`), pre), { wide: true, actions: [{ label: 'Copy', icon: 'copy', onClick: async () => { await copyText(pre.textContent); toast('Copied', 'ok'); return false; } }] });
    try { const d = await api.diagnose(project.id, kind); pre.textContent = JSON.stringify(d, null, 2); } catch (e) { pre.textContent = e.message; }
    return close;
  }
  async function send() {
    const text = ta.value.trim(); if (!text && !pending.length) return;
    const kind = agentSel.value || agentKind(); const cap = caps.agents?.[kind] || { label: 'Claude Code', available: caps.claude, install: 'npm install -g @anthropic-ai/claude-code' };
    if (!cap.available) { toast(`${cap.label} was not found on this computer`, 'err'); return msgs.append(h('div.msg.agent', h('div.errcard', `${cap.label} is not installed or not on PATH. In a terminal, install it: ${cap.install}   then sign in${cap.signIn ? `: ${cap.signIn}` : ' once'}   and restart ChopChop.${Object.entries(caps.agents || {}).some(([k, v]) => k !== kind && v.available) ? ` Or pick ${Object.entries(caps.agents).filter(([k, v]) => k !== kind && v.available).map(([, v]) => v.label).join(' or ')} under the message box.` : ''}`))); }
    const author = await ensureAuthor();
    const message = ctx._id ? `About the clip #${ctx._id}: ${text}` : text;
    const sent = pending.splice(0); let images;
    try { images = sent.length ? await Promise.all(sent.map(async (p) => ({ name: p.file.name, data: await asDataUrl(p.file) }))) : undefined; } catch (e) { pending.unshift(...sent); toast(e.message, 'err'); return; }
    const putBack = () => { pending.unshift(...sent); renderTray(); };
    ta.value = ''; grow(); renderTray(); ctx.classList.add('hidden'); ctx._id = null;
    if (agentJob) { // busy: queue it on the server; it shows in the chat and runs next
      try { await api.agent(project.id, message, { author, agent: kind, images }); await syncChat(); toast('Queued: runs when the agent finishes', 'ok'); } catch (e) { toast(e.message, 'err'); ta.value = text; grow(); putBack(); }
      return;
    }
    project.chat = project.chat || []; project.chat.push({ role: 'user', text: message, at: new Date().toISOString(), author, ...(sent.length ? { localImages: sent.map((p) => p.url) } : {}) });
    const live = { role: 'agent', text: '', tools: [], at: new Date().toISOString(), live: true, status: 'starting the agent' };
    renderChat([...project.chat, live]);
    setBusy(true);
    try {
      const { jobId } = await api.agent(project.id, message, { author, agent: kind, images });
      followJob(jobId, live);
    } catch (e) { agentJob = null; setBusy(false); live.live = false; live.error = e.message; renderChat([...project.chat, live]); if (sent.length) putBack(); }
  }
  let currentLive = null;
  // Refresh the chat from the server, keeping the in-progress reply on screen.
  async function syncChat() {
    try { const st = await api.chat(project.id); project.chat = st.chat || []; if (st.remake) project.remake = st.remake; renderChat(currentLive && agentJob ? [...project.chat, currentLive] : project.chat); return st; } catch { return null; }
  }
  // After a run ends, the server starts the next queued message by itself: follow it.
  async function followNextQueued() {
    for (let i = 0; i < 6 && !gone; i++) {
      const st = await api.chat(project.id).catch((e) => { lost(e); return null; }); if (!st || gone) return;
      // Runs that began and ended while this page was busy with the one before (a run can be short): nothing will
      // report them, so show where things are now, and follow the render that the last one may have started.
      const said = (list) => (list || []).filter((m) => !m.system).length; // render notes come and go by themselves
      const missed = !st.running && !st.queued && (said(st.chat) !== said(project.chat) || (st.remake && (st.remake.state !== project.remake?.state || st.remake.done !== project.remake?.done)));
      if (st.remake) project.remake = st.remake;
      if (missed) {
        if (!(await refreshProject())) return; renderChat(project.chat || []); reloadComp();
        api.renderStatus(project.id).then((r) => { if (r.running && !gone) followRender(r.running, { quiet: true }); }).catch(() => {});
        if (st.remake?.state === 'done') toast('Remake built', 'ok');
        return;
      }
      if (st.running) { const live = { role: 'agent', text: '', tools: [], at: new Date().toISOString(), live: true, status: st.remake?.state === 'running' ? 'working on the remake' : 'starting the next request' }; project.chat = st.chat || []; renderChat([...project.chat, live]); setBusy(true); followJob(st.running, live); return; }
      if (!st.queued) return;
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  function followJob(jobId, live) {
      if (gone) return;
      agentJob = jobId; currentLive = live;
      const es = jobStream(jobId);
      const redraw = () => { renderChat([...project.chat, live]); };
      es.onmessage = (e) => {
        const ev = JSON.parse(e.data);
        if (ev.type === 'text') { live.tools.push({ note: ev.text }); live.text = ev.text; live.status = 'thinking'; }
        else if (ev.type === 'tool') { live.tools.push({ name: ev.name, detail: ev.detail }); live.status = `${ev.name} ${ev.detail || ''}`.trim(); if (/^(Edit|Write|MultiEdit)$/.test(ev.name) && /\.(html|css|js)$/.test(ev.detail || '')) reloadComp(); }
        else if (ev.type === 'status') live.status = ev.message;
        // The shots of a remake are built side by side in one job: one started or ended. An ended one is in the chat.
        else if (ev.type === 'shot') { if (ev.remake) project.remake = ev.remake; if (ev.n) { syncChat(); if (ev.ok) reloadComp(); return; } }
        else if (ev.type === 'error') live.error = ev.message;
        redraw();
      };
      es.addEventListener('done', async (e) => {
        endStream(es); agentJob = null; setBusy(false);
        const d = JSON.parse(e.data); live.live = false; if (!live.text && d.result) live.text = d.result;
        if (!(await refreshProject())) return; loadNotes(); if (!Array.isArray(project.chat)) project.chat = []; renderChat(project.chat.length ? project.chat : [...project.chat, live]);
        await renderVariants(); if (gone) return; await reloadComp(); if (gone) return;
        if (d.renderJobId) followRender(d.renderJobId, { quiet: true });
        // A remake is many runs: say something when it is built or when it stops, not after every shot.
        if (d.remake) { if (d.remake.state === 'done') toast('Remake built', 'ok'); else if (d.remake.state === 'stopped') toast(`Remake paused. ${d.remake.why || ''}`.trim(), d.remake.why === 'Stopped by you.' ? '' : 'err', { ms: 6000 }); }
        else toast(d.ok ? 'Agent finished' : 'Agent stopped with an error', d.ok ? 'ok' : 'err');
        currentLive = null; followNextQueued();
      });
      es.onerror = () => { endStream(es); agentJob = null; setBusy(false); live.live = false; redraw(); };
  }

  // ---------- render
  async function renderNow() {
    if (!caps.playwright) return modal('Renderer not set up', h('div', h('p', 'Rendering uses your installed Chrome through Playwright. Install it once:'), h('pre.log', 'cd videditor && npm install'), h('p.muted', 'Then restart the server.')));
    const fmts = caps.formats || {}; const keys = Object.keys(fmts);
    const status = await api.renderStatus(project.id, { sound: true }).catch(() => ({})); const projRender = status.projectRender || {};
    const saved = { ...JSON.parse(localStorage.getItem('videditor.renderOpts') || '{}'), ...projRender };
    const ch = stage.info?.height || 720;
    const PRESETS = [['1', `Composition size (${stage.info?.width || '?'}×${ch})`], [String(720 / ch), '720p'], [String(1080 / ch), '1080p'], [String(2160 / ch), '4K']].filter(([v]) => Number(v) >= 0.25 && Number(v) <= 4);
    const preset = h('select.text', { style: { width: 'auto' } }, PRESETS.map(([v, l]) => h('option', { value: v, selected: v === (saved.scale || '1') }, l)));
    const format = h('select.text', { style: { width: 'auto', maxWidth: '100%' } }, keys.map((k) => h('option', { value: k, selected: k === (saved.format || caps.defaultFormat || 'mp4-h264'), disabled: !fmts[k].available }, `${fmts[k].label}${fmts[k].available ? '' : ' (encoder missing)'}`)));
    const note = h('p.hint');
    const quality = h('select.text', { style: { width: 'auto' } }, [['draft', 'Draft (fast)'], ['looks', 'Normal'], ['high', 'High']].map(([v, l]) => h('option', { value: v, selected: v === (saved.quality || 'looks') }, l)));
    const crf = h('input.text', { type: 'number', min: 0, max: 63, placeholder: 'auto', value: saved.crf || '', style: { width: '90px' }, title: 'Constant rate factor: lower = better and bigger. Leave empty to use the quality preset.' });
    const maxBitrate = h('input.text', { type: 'number', min: 0.5, step: 0.5, placeholder: 'none', value: saved.maxBitrate || '', style: { width: '90px' }, title: 'Cap the bitrate (Mbps) for platforms with upload limits' });
    const fpsIn = h('input.text', { type: 'number', min: 1, max: 120, placeholder: String(stage.info?.fps || 30), value: saved.fps || '', style: { width: '90px' } });
    const audioCb = h('input', { type: 'checkbox', checked: projRender.audio !== false }); // on unless videditor.json says off: one silent render is never remembered
    const audioLabel = h('span.small'); const soundNote = h('p.hint.sound-note', { style: { marginTop: '-4px' } });
    // Says before the render what sound it will have, and why when it will have none.
    const syncSound = () => {
      const f = fmts[format.value] || {}; const snd = status.sound; const names = (snd?.tracks || []);
      audioLabel.textContent = audioCb.checked ? 'include audio' : 'off';
      let text = '', warn = false;
      if (!f.acodec) text = `${f.label || 'This format'} has no sound.`;
      else if (!audioCb.checked) { warn = true; text = projRender.audio === false ? 'Sound is off for this project ("render": { "audio": false } in its videditor.json). Tick the box to render this one with sound.' : 'Sound is off: this render will be silent.'; }
      else if (snd?.silent) { warn = true; text = `This render will have no sound: ${snd.silent}.`; }
      else if (snd) text = `Sound from ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}.${snd.problems?.length ? ` ${snd.problems.length === 1 ? 'One clip' : `${snd.problems.length} clips`} will be missing: ${snd.problems[0]}${snd.problems.length > 1 ? ' …' : ''}` : ''}`;
      if (!warn && snd?.problems?.length && f.acodec && audioCb.checked) warn = true;
      soundNote.textContent = text; soundNote.style.display = text ? '' : 'none'; soundNote.classList.toggle('warn', warn);
    };
    audioCb.addEventListener('change', syncSound);
    const alphaCb = h('input', { type: 'checkbox', checked: !!saved.alpha });
    const alphaRow = h('label', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, alphaCb, h('span', 'Transparent background (drops the page background; the stage keeps its own)'));
    const crfRow = h('div.irow', h('span', 'CRF'), h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, crf, h('span.small.muted', 'auto from quality')));
    const notes = h('textarea.text', { rows: 2, placeholder: 'What changed in this version?' });
    let plan = { outputs: [], exists: false }; try { plan = await api.renderPlan(project.id); } catch {}
    let vlist = []; try { vlist = (await api.variants(project.id)).variants; } catch {}
    const hasIO = IO.in !== null || IO.out !== null; const dur = stage.duration || 0;
    const what = h('select.text', { style: { width: '100%' } },
      h('option', { value: 'current' }, `This composition (${activeEntry() === 'index.html' ? 'main' : activeEntry()}), whole`),
      hasIO ? h('option', { value: 'range', selected: true }, `In → out: ${fmtTime(IO.in ?? 0)} – ${fmtTime(IO.out ?? dur)}`) : null,
      vlist.length > 1 ? h('option', { value: 'variants' }, `All ${vlist.length} compositions (main + variants), one file each`) : null,
      plan.outputs.length ? h('option', { value: 'plan' }, `Outputs from render.json (${plan.outputs.length}): ${plan.outputs.map((o) => o.name).join(', ').slice(0, 80)}`) : null);
    const planNote = plan.outputs.length ? h('p.hint', 'render.json outputs carry their own entry, range and format; the choices below are ignored for them.') : h('p.hint', 'Tip: ask the agent "make me 4 one-minute videos" and it writes a render.json with one output each; or set I / O points on the timeline to render a part.');
    const sync = () => { const f = fmts[format.value] || {}; note.textContent = f.note || ''; alphaRow.style.display = f.alpha ? 'flex' : 'none'; crfRow.style.display = f.crf ? 'grid' : 'none'; const auto = f.crf ? f.crf[quality.value] : null; crfRow.querySelector('.small').textContent = auto !== null ? `auto ${auto} for ${quality.options[quality.selectedIndex].text.toLowerCase()}` : ''; };
    format.addEventListener('change', sync); quality.addEventListener('change', sync); sync();
    format.addEventListener('change', syncSound); syncSound();
    // Bigger than the composition costs time and does not sharpen footage: say so before a 2-hour render.
    const sizeNote = h('p.hint', { style: { marginTop: '-4px' } });
    const syncSize = () => {
      const s = Number(preset.value) || 1; const long = dur > 5 * 60; const parts = [];
      if (s > 1.01) parts.push(`Larger than the composition: takes about ${Math.max(2, Math.round(s * s * 0.75))}× as long. Text gets sharper; footage never looks sharper than its source.`);
      if (long) parts.push(`This video is ${Math.round(dur / 60)} min long, so the render takes a while${s > 1.01 ? '. 1080p is much quicker' : ''}. You can keep working; the Render button shows the time left.`);
      sizeNote.textContent = parts.join(' '); sizeNote.style.display = parts.length ? '' : 'none';
    };
    preset.addEventListener('change', syncSize); syncSize();
    const adv = h('details', { open: !!(saved.crf || saved.maxBitrate || saved.fps || saved.alpha) }, h('summary', { style: { cursor: 'pointer', color: 'var(--fg-1)', fontSize: '12.5px' } }, 'Advanced'),
      h('div.inspector', { style: { border: 0, padding: '8px 0 0' } }, crfRow, h('div.irow', h('span', 'Max bitrate'), h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, maxBitrate, h('span.small.muted', 'Mbps'))), h('div.irow', h('span', 'Frame rate'), h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, fpsIn, h('span.small.muted', 'fps'))), h('div.irow', h('span', 'Alpha'), alphaRow)));
    const ok = await modal(`Render v${project.nextVersion ?? project.versions.length + 1}`, h('div', h('label.field', h('span', 'What'), what, planNote), h('label.field', h('span', 'Format'), format, note), h('div', { style: { display: 'flex', gap: '12px' } }, h('label.field', { style: { flex: 1 } }, h('span', 'Size'), preset), h('label.field', { style: { flex: '0 0 auto' } }, h('span', 'Sound'), h('label', { style: { display: 'flex', gap: '6px', alignItems: 'center', height: '30px', cursor: 'pointer' } }, audioCb, audioLabel)), h('label.field', { style: { flex: 1 } }, h('span', 'Quality'), quality)), soundNote, sizeNote, adv, h('label.field', { style: { marginTop: '10px' } }, h('span', 'Version notes'), notes)), { actions: [{ label: 'Render all sizes', cls: 'ghost', value: 'all' }, { label: 'Render', cls: 'primary', icon: 'render', value: true }] });
    if (!ok) return;
    const opts = { format: format.value, quality: quality.value, crf: crf.value ? Number(crf.value) : undefined, maxBitrate: maxBitrate.value ? Number(maxBitrate.value) : undefined, fps: fpsIn.value ? Number(fpsIn.value) : undefined, audio: audioCb.checked, alpha: alphaCb.checked && !!fmts[format.value]?.alpha, notes: notes.value.trim() };
    if (what.value === 'range') opts.range = { start: IO.in ?? 0, end: IO.out ?? dur };
    if (what.value === 'variants') opts.mode = 'variants';
    if (what.value === 'plan') opts.mode = 'plan';
    localStorage.setItem('videditor.renderOpts', JSON.stringify({ format: opts.format, quality: opts.quality, crf: crf.value, maxBitrate: maxBitrate.value, fps: fpsIn.value, alpha: opts.alpha, scale: preset.value }));
    if (ok === 'all' && !opts.mode) { const items = PRESETS.filter(([v]) => v !== '1' || PRESETS.length === 1).map(([v, l]) => ({ ...opts, scale: Number(v), label: l.split(' ')[0] })); try { const { jobId } = await api.render(project.id, { items }); followRender(jobId); toast(`Rendering ${items.length} sizes in the background`, 'ok'); } catch (e) { toast(e.message, 'err'); } return; }
    await renderOne({ ...opts, scale: Number(preset.value), label: null, last: true });
  }
  async function renderOne({ quality, notes, scale, label, last, ...rest }) {
    try { const { jobId } = await api.render(project.id, { quality, notes, scale, label, ...rest }); followRender(jobId); toast('Rendering in the background. Keep working; you will get a toast when it is ready.', 'ok'); }
    catch (e) { toast(e.message, 'err'); }
  }

  // ---------- top bar + layout
  // The file and the composition being edited are one control: click the name to rename it, the variant to switch.
  topbar({
    back: { title: 'All videos', onClick: () => navigate('#/') },
    left: [fileTitle(project.name, { onRename: async (name) => {
      const together = compData && compPicker.classList.contains('bare'); // the composition carries the file's name, so it is renamed with it
      project = await api.updateProject(project.id, { name });
      if (together) { try { await api.renameVariant(project.id, compData.active, name); } catch {} await renderVariants(); } else drawCompName();
    }, variant: compPicker })],
    center: modeToggle(project, 'studio', navigate),
    right: [renderPill, renderGroup],
  });
  root.replaceChildren(h('div.studio', chat, h('div.center', stageWrap, transport, tl), side));
  if (!Array.isArray(project.chat)) project.chat = [];
  renderChat(project.chat);
  const key = (e) => { if (e.target.matches('input, textarea, select') || e.target.isContentEditable) return; const k = e.key.toLowerCase();
    if ((e.metaKey || e.ctrlKey) && k === 'z' && !e.shiftKey && !e.altKey) { e.preventDefault(); return undoEdit(); }
    if (e.metaKey || e.ctrlKey) return;
    if (k === 'b') return setCut(!cutOn); if (k === 's') return cutAtPlayhead();
    if (e.code === 'Comma' || e.code === 'Period') { e.preventDefault(); return nudge((e.code === 'Comma' ? -1 : 1) * (e.shiftKey ? 10 : 1)); }
    if ((e.key === 'Delete' || e.key === 'Backspace') && selGap) { e.preventDefault(); return closeGap(); }
    if ((e.key === 'Delete' || e.key === 'Backspace') && selected) { e.preventDefault(); return removeSelected(); }
    if (e.key === '?' || (e.key === '/' && e.shiftKey)) return shortcutsSheet('Studio shortcuts', [['Space', 'Play / pause'], ['← →', 'One frame back / forward'], ['Shift+← →', 'One second'], ['Home', 'Go to start'], ['D', 'Draw on the preview'], ['R', 'Run-through: play, talk and draw as it runs; everything goes to the agent at the end'], ['Z', 'Undo last stroke'], ['Esc', 'Deselect a clip or a gap / stop drawing / put the scissors away'], ['B', 'Scissors: click a clip to cut it in two'], ['S', 'Cut at the playhead (the selected clip, or the one clip under it)'], [', .', 'Move the selected clip one frame earlier / later (Shift: ten frames)'], ['Delete', 'Remove the selected clip. With a gap selected (click the empty space between two clips): close it, moving the rest of that row earlier'], ['⌘Z', 'Undo the last edit made on the timeline'], ['N', 'Snapping on / off (hold Option while dragging to switch it once)'], ['I / O', 'Set in / out point (render range)'], ['Shift+I', 'Clear in / out'], ['+ −', 'Zoom timeline'], ['0', 'Fit timeline'], ['⌘ wheel', 'Zoom timeline around the cursor'], ['Enter', 'Send to the agent (in the chat box)'], ['Shift+Enter', 'New line in the chat box'], ['Enter', 'Confirm a dialog'], ['?', 'This sheet']]);
    if (k === 'c') { e.preventDefault(); ta.focus(); return; } if (k === 'd') return setNoteTool(N.tool === 'pen' ? null : 'pen'); if (k === 'n') return setSnap(!snapOn); if (k === 'r') return toggleRun(); if (k === 'i' && e.shiftKey) return clearIO(); if (k === 'i') { setIO('in', Math.round(stage.time * 100) / 100); return toast(`In point ${fmtTime(IO.in)}`, 'ok'); } if (k === 'o') { setIO('out', Math.round(stage.time * 100) / 100); return toast(`Out point ${fmtTime(IO.out)}`, 'ok'); } if (k === 'z') return noteLayer.undo(); if (k === '+' || k === '=') return setZoom(zoom * 1.5); if (k === '-') return setZoom(zoom / 1.5); if (k === '0') return setZoom(1); if (e.code === 'Space') { e.preventDefault(); stage.toggle(); } else if (e.key === 'ArrowLeft') { e.preventDefault(); e.shiftKey ? stage.seek(Math.max(0, stage.time - 1)) : step(-1); } else if (e.key === 'ArrowRight') { e.preventDefault(); e.shiftKey ? stage.seek(Math.min(stage.duration, stage.time + 1)) : step(1); } else if (e.key === 'Home') stage.seek(0); else if (e.key === 'Escape') { if (cutOn) setCut(false); else selectClip(null); } }; // selectClip(null) also lets go of a selected gap
  document.addEventListener('keydown', key);
  function stopAsking() { gone = true; clearInterval(assetsPoll); clearTimeout(visTimer); clearTimeout(txPoll); clearTimeout(stageTimer); for (const es of streams) es.close(); streams.clear(); }
  // Set before the preview loads: the view can be left while it does.
  root._cleanup = () => { stopAsking(); document.removeEventListener('keydown', key); for (const type of ['pointermove', 'pointerdown', 'keydown', 'wheel']) window.removeEventListener(type, noteInput, { capture: true }); stage.destroy(); closeNotes(); };
  new ResizeObserver(() => { renderTimeline(); }).observe(tlScroll);
  loadNotes();
  await stage.load(src());
  if (gone) return;
  if (!stage.info) showOverlay('The composition did not load. Check index.html in Files, or ask the agent to fix it.', true);
  // Resume a running agent job (page reload mid-run) or start with a prompt from the URL.
  api.renderStatus(project.id).then((r) => { if (r.running) followRender(r.running, { quiet: true }); }).catch(() => {});
  const chatState = await api.chat(project.id).catch(() => null);
  if (gone) return;
  if (chatState?.remake) project.remake = chatState.remake; // it may have moved on since the project was read
  if (Array.isArray(chatState?.chat)) { project.chat = chatState.chat; renderChat(project.chat); }
  if (chatState?.running) {
    agentJob = chatState.running; setBusy(true);
    const live = { role: 'agent', text: '', tools: [], at: new Date().toISOString(), live: true, status: 'still working on your earlier message (press Stop to interrupt)' };
    renderChat([...(project.chat || []), live]);
    const es = jobStream(chatState.running);
    es.onmessage = (e) => { const ev = JSON.parse(e.data); if (ev.type === 'text') { live.tools.push({ note: ev.text }); live.text = ev.text; } if (ev.type === 'tool') live.tools.push({ name: ev.name, detail: ev.detail }); if (ev.type === 'status') live.status = ev.message; if (ev.type === 'error') live.error = ev.message; renderChat([...(project.chat || []), live]); };
    const finish = async () => { endStream(es); agentJob = null; setBusy(false); if (!(await refreshProject())) return; loadNotes(); renderChat(project.chat || []); reloadComp(); followNextQueued(); };
    es.addEventListener('done', finish); es.onerror = finish;
  }
  else if (chatState?.queued) followNextQueued(); // between two runs (the next shot of a remake, a queued message)
  if (prompt && !chatState?.running) { ta.value = prompt; history.replaceState(null, '', `#/studio/${project.id}`); setTimeout(send, 400); }
}
