// Create: turn a board, a selection or one item into new images with an outside engine.
// Pictures are shrunk in the browser first; only the ones switched on are sent.
const $ = id => document.getElementById(id);
const store = {get: (k, d) => { try { return localStorage.getItem("dv-make-" + k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem("dv-make-" + k, v); } catch {} }};
const BORROW = {color: "Color", type: "Type", layout: "Layout", mood: "Mood"};
let ctx, opts = null, refs = [], title = "", engine = store.get("engine", "gemini"), borrow = new Set(Object.keys(BORROW)), edited = false, busy = false, ticket = 0;

export function init(c) { ctx = c; wire(); }

/* ---------- pictures ---------- */
const picture = src => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error("unreadable")); i.src = src; });
const frame = src => new Promise((ok, no) => { const v = document.createElement("video"); Object.assign(v, {src, muted: true, preload: "auto"}); v.onloadeddata = () => { v.currentTime = Math.min(1, (v.duration || 1) / 2); }; v.onseeked = () => ok(v); v.onerror = () => no(new Error("unreadable")); });
async function load(ref) {   // full picture; for videos the preview, or a frame when there is none
  if (!ctx.isVideo(ref.file)) return picture(ctx.url(ref.file));
  return ref.thumb ? picture(ref.thumb) : frame(ctx.url(ref.file));
}
const sizeOf = i => [i.naturalWidth || i.videoWidth, i.naturalHeight || i.videoHeight];
async function shrink(ref) {
  const i = await load(ref); let [w, h] = sizeOf(i); const full = h; h = Math.min(h, w * 2.2);   // tall page captures: the top part says it all
  const s = Math.min(1, 1024 / Math.max(w, h)), c = document.createElement("canvas"); c.width = Math.round(w * s); c.height = Math.round(h * s);
  const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(i, 0, 0, c.width, full * s);
  return c.toDataURL("image/jpeg", .86).split(",")[1];
}

/* ---------- moodboard picture ---------- */
export async function moodboard(list, name) {
  const got = (await Promise.all(list.slice(0, 40).map(async r => { try { return {r, i: await load(r)}; } catch { return null; } }))).filter(Boolean);
  if (!got.length) return ctx.toast("None of these pictures could be read.");
  const W = 2400, gap = 20, pad = 60, inner = W - pad * 2, aim = got.length < 5 ? 760 : got.length < 13 ? 560 : 420, rows = []; let row = [], sum = 0;
  for (const x of got) { const [w, h] = sizeOf(x.i); x.a = Math.max(.6, Math.min(w / h, 2.4)); row.push(x); sum += x.a; if (sum * aim + gap * (row.length - 1) >= inner) { rows.push([row, sum]); row = []; sum = 0; } }
  if (row.length) rows.push([row, sum]);
  const hs = rows.map(([r, s]) => Math.min((inner - gap * (r.length - 1)) / s, aim * 1.35)), top = 170;
  const c = document.createElement("canvas"); c.width = W; c.height = Math.round(top + hs.reduce((a, b) => a + b + gap, 0) + pad - gap);
  const g = c.getContext("2d"); g.fillStyle = "#f4f3ee"; g.fillRect(0, 0, W, c.height); g.fillStyle = "#14150f"; g.font = '600 52px "Avenir Next","Segoe UI",system-ui,sans-serif'; g.fillText(name, pad, 108, inner - 560);
  const pal = palette(got.map(x => x.i)); pal.forEach((h, k) => { g.fillStyle = h; g.fillRect(W - pad - (pal.length - k) * 64, 62, 64, 64); });
  let y = top; rows.forEach(([r], k) => { let x = pad; for (const {i, a} of r) { const h = hs[k], w = a * h, [iw, ih] = sizeOf(i), s = Math.max(w / iw, h / ih); g.fillStyle = "#fff"; g.fillRect(x, y, w, h); g.drawImage(i, (iw - w / s) / 2, ih / iw > 1.6 ? 0 : (ih - h / s) / 2, w / s, h / s, x, y, w, h); x += w + gap; } y += hs[k] + gap; });
  const blob = await new Promise(ok => c.toBlob(ok, "image/jpeg", .9)), a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `${name.replace(/[^\p{L}\p{N}]+/gu, "-").toLowerCase() || "moodboard"}.jpg`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  ctx.toast(`Moodboard saved to your Downloads${list.length > 40 ? " with the first 40 items" : ""}.`);
}
function palette(pics) {   // the colors that stand out across all pictures, most used first, no near-duplicates
  const bins = {}, c = document.createElement("canvas"), g = c.getContext("2d", {willReadFrequently: true}); c.width = c.height = 40;
  for (const i of pics) { g.fillStyle = "#fff"; g.fillRect(0, 0, 40, 40); g.drawImage(i, 0, 0, 40, 40); const d = g.getImageData(0, 0, 40, 40).data;
    for (let k = 0; k < d.length; k += 4) { const [r, gr, b] = [d[k], d[k + 1], d[k + 2]], x = bins[(r >> 5) << 6 | (gr >> 5) << 3 | b >> 5] ??= [0, 0, 0, 0]; x[0]++; x[1] += r; x[2] += gr; x[3] += b; } }
  const all = Object.values(bins).map(([n, r, gr, b]) => { const v = [r / n, gr / n, b / n]; return {v, s: n * (1 + (Math.max(...v) - Math.min(...v)) / 50)}; }).sort((a, b) => b.s - a.s), out = [];
  for (const x of all) if (out.length < 7 && out.every(o => Math.hypot(...o.map((q, k) => q - x.v[k])) > 62)) out.push(x.v);
  return out.map(v => `rgb(${v.map(Math.round)})`);
}

/* ---------- panel ---------- */
const on = () => refs.filter(r => r.on);
export async function open(list, name, start = 6) {
  if (!list.length) return ctx.toast("Add something to this board first.");
  try { opts = await ctx.api("/api/create/options"); if (!opts.engines) throw 0; } catch { return ctx.toast("Restart Design Vault to use Create."); }
  title = name; edited = false; refs = [...list].sort((a, b) => (b.rating || 0) - (a.rating || 0)).slice(0, 60).map((r, i) => ({...r, on: i < Math.min(start, opts.max_refs)}));
  if (!opts.engines.some(e => e.id === engine)) engine = opts.engines[0].id;
  $("mkOut").innerHTML = ""; $("mkOutWrap").hidden = true; $("mkErr").hidden = true; $("mkTitle").textContent = `Create from ${name}`;
  $("mkKind").innerHTML = Object.keys(opts.kinds).map(k => `<option>${ctx.esc(k)}</option>`).join(""); $("mkKind").value = opts.kinds[store.get("kind", "")] ? store.get("kind", "") : "Poster";
  $("mkShape").innerHTML = opts.shapes.map(s => `<option>${s}</option>`).join(""); $("mkShape").value = opts.kinds[$("mkKind").value];
  $("mkFinal").value = store.get("final", "0"); $("mkCount").value = store.get("count", "2");
  draw(); write(); if (!$("mk").open) $("mk").showModal(); $("mkWhat").focus();
}
function draw() {
  $("mkRefs").innerHTML = refs.map((r, n) => `<button type="button" data-r="${n}" class="${r.on ? "on" : ""}" aria-pressed="${r.on}" aria-label="${ctx.esc(r.title)}" title="${ctx.esc(r.title)}">${r.thumb || !ctx.isVideo(r.file) ? `<img src="${r.thumb || ctx.url(r.file)}" ${r.light ? 'class="light"' : ""} loading="lazy" alt="">` : `<video src="${ctx.url(r.file)}#t=0.6" muted preload="metadata"></video>`}</button>`).join("");
  $("mkBorrow").innerHTML = Object.entries(BORROW).map(([k, l]) => `<button type="button" class="chip ${borrow.has(k) ? "on" : ""}" data-b="${k}" aria-pressed="${borrow.has(k)}">${l}</button>`).join("");
  $("mkEngine").innerHTML = opts.engines.map(e => `<option value="${e.id}">${ctx.esc(e.name)} (${ctx.esc(e.company)})</option>`).join(""); $("mkEngine").value = engine;
  const e = opts.engines.find(x => x.id === engine), n = on().length; $("mkKeyBox").hidden = e.ready; $("mkKeyLabel").textContent = `Your ${e.company} API key`; $("mkGet").href = e.get_key; $("mkGet").textContent = `Get one from ${e.company}`; $("mkForget").hidden = !e.ready; $("mkForget").textContent = `Remove ${e.company} key`;
  $("mkRefN").textContent = `${n} of ${opts.max_refs} used`; $("mkGo").disabled = busy || !e.ready || !n; $("mkGo").textContent = busy ? "Making…" : `Make ${$("mkCount").value}`;
  $("mkNote").textContent = e.ready ? `Sends ${n} picture${n === 1 ? "" : "s"} and your brief to ${e.company}, billed to your account there.` : "";
}
let wt; function write() {   // the exact instructions, kept up to date until you edit them yourself
  if (edited) return; clearTimeout(wt);
  wt = setTimeout(async () => { const me = ++ticket, r = await ctx.api("/api/create/brief", {make: $("mkWhat").value, kind: $("mkKind").value, borrow: [...borrow], refs: on().map(({title, tags, notes, made}) => ({title, tags, notes, generated: !!made}))}).catch(() => null); if (r?.brief && me === ticket && !edited) $("mkBrief").value = r.brief; }, 120);
}
async function go() {
  busy = true; $("mkErr").hidden = true; draw(); let secs = 0; const tick = setInterval(() => { $("mkGo").textContent = `Making… ${++secs}s`; }, 1000);
  try {
    const use = on(), got = (await Promise.all(use.map(async r => { try { return r.data ?? (r.data = await shrink(r)); } catch { return null; } })));
    const images = got.filter(Boolean); if (!images.length) throw new Error("None of the chosen pictures could be read.");
    if (!edited) { clearTimeout(wt); ticket++; $("mkBrief").value = (await ctx.api("/api/create/brief", {make: $("mkWhat").value, kind: $("mkKind").value, borrow: [...borrow], refs: use.filter((_, i) => got[i]).map(({title, tags, notes, made}) => ({title, tags, notes, generated: !!made}))})).brief; }
    const r = await ctx.api("/api/create", {engine, prompt: $("mkBrief").value, images, shape: $("mkShape").value, count: +$("mkCount").value, final: $("mkFinal").value === "1", make: $("mkWhat").value, kind: $("mkKind").value, made_from: use.filter((r, i) => got[i] && !r.made).map(r => r.file)});
    if (!r.ok) throw new Error(r.log); results(r); ctx.changed();
  } catch (e) { $("mkErr").textContent = e instanceof TypeError ? "The vault app stopped responding. Open Design Vault again." : e.message; $("mkErr").hidden = false; }
  clearInterval(tick); busy = false; draw();
}
function results(r) {
  $("mkOutWrap").hidden = false;
  $("mkOut").insertAdjacentHTML("afterbegin", r.items.map(i => `<div class="made" data-batch="${ctx.esc(r.batch)}" data-id="${i.id}" data-file="${ctx.esc(i.file)}"><a href="${ctx.url(i.file)}" target="_blank" rel="noopener"><img src="${ctx.url(i.file)}" alt="${ctx.esc(i.title)}"></a><div class="row"><button type="button" class="btn" data-m="keep">Keep</button><button type="button" class="btn" data-m="again">Build on this</button></div></div>`).join(""));
  if (r.failed.length) { $("mkErr").textContent = `${r.failed.length} didn't come back: ${r.failed[0]}`; $("mkErr").hidden = false; }
  Promise.allSettled([...$("mkOut").querySelectorAll("img")].slice(0, r.items.length).map(i => i.decode())).then(() => $("mkOutWrap").scrollIntoView({block: "start", behavior: "smooth"}));
}
function wire() {
  $("mkRefs").onclick = e => { const b = e.target.closest("[data-r]"); if (!b) return; const r = refs[b.dataset.r]; if (!r.on && on().length >= opts.max_refs) return ctx.toast(`Up to ${opts.max_refs} references at a time.`); r.on = !r.on; const y = $("mkRefs").scrollTop; draw(); $("mkRefs").scrollTop = y; write(); };
  $("mkBorrow").onclick = e => { const b = e.target.closest("[data-b]")?.dataset.b; if (b) { borrow.has(b) ? borrow.delete(b) : borrow.add(b); draw(); write(); } };
  $("mkWhat").oninput = write; $("mkBrief").oninput = () => { edited = true; $("mkReset").hidden = false; }; $("mkReset").onclick = () => { edited = false; $("mkReset").hidden = true; write(); };
  $("mkKind").onchange = e => { store.set("kind", e.target.value); $("mkShape").value = opts.kinds[e.target.value]; write(); };
  $("mkEngine").onchange = e => { engine = e.target.value; store.set("engine", engine); draw(); }; $("mkCount").onchange = e => { store.set("count", e.target.value); draw(); }; $("mkFinal").onchange = e => store.set("final", e.target.value);
  const key = async k => { const r = await ctx.api("/api/create/key", {engine, key: k}).catch(() => ({ok: false, log: "The vault app stopped responding."})); if (!r.ok) return ctx.toast(r.log); $("mkKey").value = ""; opts = r.options; draw(); ctx.toast(k ? "Key saved on this computer." : "Key removed."); };
  $("mkKeySave").onclick = () => $("mkKey").value.trim() && key($("mkKey").value); $("mkKey").onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); $("mkKeySave").click(); } }; $("mkForget").onclick = () => key("");
  $("mkGo").onclick = go; $("mkClose").onclick = () => $("mk").close();
  $("mkCopy").onclick = async () => { try { await navigator.clipboard.writeText($("mkBrief").value); ctx.toast("Instructions copied."); } catch { $("mkBrief").select(); } };
  $("mkSheet").onclick = () => moodboard(on(), title);
  $("mkOut").onclick = async e => {
    const m = e.target.closest("[data-m]")?.dataset.m, c = e.target.closest(".made"); if (!m) return;
    if (m === "again") {   // the result leads, the originals stay as they are
      const r = {file: c.dataset.file, title: "Your last version", tags: [], on: true, made: true, thumb: c.querySelector("img").src}; try { r.data = await shrink(r); } catch { return ctx.toast("That picture could not be read."); }
      refs.filter(x => x.made).forEach(x => x.on = false); while (on().length >= opts.max_refs) on().at(-1).on = false;
      r.thumb = "data:image/jpeg;base64," + r.data; refs.unshift(r); draw(); write(); $("mkWhat").focus(); $("mkWhat").select(); return ctx.toast("Added as the first reference. Say what to change.");
    }
    e.target.disabled = true; const r = await ctx.api("/api/resolve", {batch: c.dataset.batch, keep: [+c.dataset.id], rest: "pending"}).catch(() => ({ok: false, log: "The vault app stopped responding."}));
    if (!r.ok) { e.target.disabled = false; return ctx.toast(r.log); } c.querySelector("a").removeAttribute("href"); e.target.textContent = "Kept"; ctx.changed(); ctx.toast("Filed in Creations.");
  };
}
