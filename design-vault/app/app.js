import * as ai from "./ai.js";
import * as make from "./create.js";

const COLORS = {red:"#d84a4a", orange:"#e08a3c", yellow:"#e0c53c", green:"#57a45e", cyan:"#4fb8c4", blue:"#5479d6", purple:"#8b5fc9", pink:"#d668a8", black:"#0a0a0a", white:"#f2f2f2", gray:"#8a8a8a"};
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"}[c]));
const url = f => "/" + f.split("/").map(encodeURIComponent).join("/");
const isVid = f => /\.(mp4|mov|webm|m4v)$/i.test(f), isHex = t => /^#?[0-9a-f]{6}$/i.test(t) && /\d/.test(t);
const plain = s => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const wordsOf = s => plain(s).split(/[^a-z0-9]+/).filter(Boolean);
const link = u => /^https?:\/\//i.test(u || "") ? u : "";
const label = c => c.replace(/-/g, " ").replace(/^./, x => x.toUpperCase());
const store = {get: (k, d) => { try { return localStorage.getItem("dv-" + k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem("dv-" + k, v); } catch {} }};
const api = async (path, body) => (await fetch(path, body ? {method: "POST", body: JSON.stringify(body)} : {cache: "no-cache"})).json();
let toastT; const toast = m => { const t = $("toast"); t.textContent = m; if (t.showPopover) { if (t.matches(":popover-open")) t.hidePopover(); t.showPopover(); } $("toast").classList.add("on"); clearTimeout(toastT); toastT = setTimeout(() => $("toast").classList.remove("on"), 4200); };
const oops = () => toast("The vault app stopped responding. Open Design Vault again.");

let items = [], byFile = new Map(), inbox = [], boards = [], colls = [], dupes = [], vocab = new Set();
const st = {view: "library", coll: null, board: null, like: null, color: null, decade: "", stars: 0, tags: [], sort: store.get("sort", "new"), layout: store.get("layout2", "masonry"), tile: +store.get("tile", 220)};
let shown = [], split = -1, sel = new Set(), lastSel = null, hover = null, mix = new Map();

/* ---------- data ---------- */
function prepare(it) {
  it.list = (it.tags || "").split(",").filter(Boolean);
  it.words = [...new Set(wordsOf([it.title, it.list.filter(t => !isHex(t)).join(" "), it.artist, it.collection, it.year, it.domain, it.notes].join(" ")))];
  it.added = (it.batch || "").match(/^\d{4}-\d\d-\d\d/)?.[0] || "";
}
async function load() {
  const [l, i, c, b, d] = await Promise.all(["library", "inbox", "collections", "boards", "duplicates"].map(x => api("/api/" + x)));
  items = l; inbox = i; colls = c; boards = b.boards; items.forEach(prepare); byFile = new Map(items.map(x => [x.file, x]));
  dupes = (d.groups || []).map(g => g.map(f => byFile.get(f)).filter(Boolean)).filter(g => g.length > 1);
  vocab = new Set(); const count = {};
  for (const it of items) { [it.collection, it.year, it.domain, it.artist, ...it.list].forEach(x => wordsOf(x).forEach(w => vocab.add(w))); it.list.forEach(t => count[t] = (count[t] || 0) + 1); }
  $("tagList").innerHTML = Object.keys(count).filter(t => !isHex(t)).sort((a, b) => count[b] - count[a]).slice(0, 300).map(t => `<option value="${esc(t)}">`).join("");
  $("addColl").innerHTML = colls.map(x => `<option value="${esc(x)}" ${x === "inspiration" ? "selected" : ""}>${esc(label(x))}</option>`).join("");
}
const hit = (it, w) => it.words.some(x => x.startsWith(w)) || (w.length > 3 && w.endsWith("s") && it.words.some(x => x === w.slice(0, -1)));
const decadeOf = it => it.year ? String(Math.floor(it.year / 10) * 10) : "none";
const pass = (it, q) => (!q.collection || it.collection === q.collection) && (!q.color || it.list.includes(q.color)) && (!q.minRating || (it.rating || 0) >= q.minRating)
  && (!q.decade || decadeOf(it) === q.decade) && (q.tags || []).every(t => it.list.includes(t));
const textHit = (it, q) => wordsOf(q).every(w => hit(it, w));
const filters = () => ({color: st.color, decade: st.decade, minRating: st.stars, tags: st.tags, collection: st.view === "library" ? st.coll : null});
const board = id => boards.find(b => b.id === id), favs = () => boards.find(b => b.name.toLowerCase() === "favorites");
const inBoard = b => { const s = new Set((b?.items || []).map(r => r.file)); return items.filter(i => s.has(i.file)); };
const smart = b => items.filter(i => pass(i, b.query || {}) && textHit(i, b.query?.q || ""));
function base() {
  if (st.view === "favorites") return inBoard(favs());
  if (st.view === "board") { const b = board(st.board); return b?.type === "smart" ? smart(b) : inBoard(b); }
  return items;
}
function order(a) {
  if (st.sort === "mix") { a.forEach(i => mix.has(i.file) || mix.set(i.file, Math.random())); return a.sort((x, y) => mix.get(x.file) - mix.get(y.file)); }
  if (st.sort === "ynew") return a.sort((x, y) => (y.year || -1) - (x.year || -1));
  if (st.sort === "yold") return a.sort((x, y) => (x.year || 9999) - (y.year || 9999));
  return a.sort((x, y) => y.added.localeCompare(x.added));
}

/* ---------- searching ---------- */
let run = 0;
async function refresh() {
  const me = ++run, q = $("q").value.trim(); chrome();
  if (st.view === "inbox") return drawInbox();
  if (st.view === "dupes") return drawDupes();
  const pool = base().filter(i => pass(i, filters()));
  if (st.like) {
    const ok = new Set(pool.map(i => i.file)); shown = ai.similar(st.like, 400).filter(f => ok.has(f)).slice(0, 120).map(f => byFile.get(f)); split = -1;
    return draw();
  }
  shown = order(pool.filter(i => textHit(i, q))); split = -1;
  const words = wordsOf(q), known = words.length && words.every(w => vocab.has(w) || (w.endsWith("s") && vocab.has(w.slice(0, -1))));
  // Names, tags, years and collections are exact lookups. Anything else is a description: look at the pictures too.
  const wantAI = q.length > 2 && ai.meta.size && !(known && shown.length);
  draw(wantAI);
  if (!wantAI) return setAI("");
  try {
    if (!ai.ready()) { setAI("Getting AI search ready…"); await ai.loadModel(p => setAI(p < 100 ? `Getting AI search ready ${p}%` : "Starting…")); }
    if (me !== run) return;
    setAI("Looking…"); const scores = await ai.describe(q.toLowerCase()); if (me !== run) return;
    setAI(""); const have = new Set(shown.map(i => i.file)), more = pool.filter(i => scores.has(i.file) && !have.has(i.file)).sort((a, b) => scores.get(b.file) - scores.get(a.file));
    split = shown.length; shown = [...shown, ...more]; draw();
  } catch (e) { console.error(e); if (me === run) { setAI(""); draw(); toast("AI search needs the internet the first time you use it. Showing word matches only."); } }
}
const setAI = t => { $("ai").textContent = t; $("ai").hidden = !t; };

/* ---------- navigation + filters ---------- */
function chrome() {
  const n = {}; items.forEach(i => n[i.collection] = (n[i.collection] || 0) + 1);
  const nav = (attr, on, name, count) => `<button class="nav ${on ? "on" : ""}" ${attr}><span>${esc(name)}</span><span class="n">${count || ""}</span></button>`;
  document.querySelectorAll("[data-view]").forEach(b => b.classList.toggle("on", b.dataset.view === st.view && !st.coll));
  $("nLib").textContent = items.length; $("nInbox").textContent = inbox.length || ""; $("nFav").textContent = favs()?.items.length || ""; $("nDupes").textContent = dupes.length || "";
  $("collnav").innerHTML = colls.filter(c => n[c]).map(c => nav(`data-coll="${esc(c)}"`, st.coll === c, label(c), n[c])).join("");
  $("smartnav").innerHTML = boards.filter(b => b.type === "smart").map(b => nav(`data-board="${esc(b.id)}"`, st.board === b.id, b.name, smart(b).length)).join("") || "<p>Search or filter, then save it here.</p>";
  $("boardnav").innerHTML = boards.filter(b => b.type !== "smart" && b !== favs()).map(b => nav(`data-board="${esc(b.id)}"`, st.board === b.id, b.name, b.items.length)).join("") || "<p>Add any item to a board to start one.</p>";
  const plainView = !["inbox", "dupes"].includes(st.view); $("filters").hidden = $("sort").hidden = $("layoutSeg").hidden = !plainView; $("tile").hidden = !plainView;
  $("colors").innerHTML = Object.entries(COLORS).map(([c, h]) => `<button style="background:${h}" class="${st.color === c ? "on" : ""}" data-color="${c}" title="${label(c)}" aria-label="${label(c)}" aria-pressed="${st.color === c}"></button>`).join("");
  document.querySelectorAll("[data-layout]").forEach(b => { b.classList.toggle("on", b.dataset.layout === st.layout); b.setAttribute("aria-pressed", b.dataset.layout === st.layout); });
  $("sort").value = st.sort; $("stars").value = st.stars; $("tile").value = st.tile;
  if (!plainView) return;
  const all = base().filter(i => !st.coll || i.collection === st.coll), dec = {};
  all.forEach(i => { const d = decadeOf(i); dec[d] = (dec[d] || 0) + 1; });
  $("decade").innerHTML = `<option value="">Any year</option>` + Object.keys(dec).filter(d => d !== "none").sort().reverse().map(d => `<option value="${d}">${d}s (${dec[d]})</option>`).join("") + (dec.none ? `<option value="none">No year (${dec.none})</option>` : "");
  $("decade").value = st.decade;
}
function tagRow() {
  const c = {}; shown.forEach(i => i.list.forEach(t => { if (!COLORS[t] && !isHex(t)) c[t] = (c[t] || 0) + 1; }));
  const top = Object.keys(c).filter(t => !st.tags.includes(t) && c[t] < shown.length).sort((a, b) => c[b] - c[a]).slice(0, 24);
  $("tagrow").innerHTML = [...st.tags, ...top].map(t => `<button class="chip ${st.tags.includes(t) ? "on" : ""}" data-tag="${esc(t)}">${esc(t)}</button>`).join("");
}
const filtered = () => st.color || st.decade || st.stars || st.tags.length;
function go(o) { Object.assign(st, {coll: null, board: null, like: null, tags: [], decade: ""}, o); sel.clear(); $("side").classList.remove("open"); scrollTo(0, 0); refresh(); }

/* ---------- drawing ---------- */
const media = (f, m = ai.meta.get(f)) => m?.thumb ? `<img src="${m.thumb}" loading="lazy" decoding="async" alt="">` : isVid(f) ? `<video src="${url(f)}#t=0.6" preload="metadata" muted playsinline></video>` : `<img src="${url(f)}" ${m?.light ? 'class="light"' : ""} loading="lazy" decoding="async" alt="">`;
const ratio = f => { const m = ai.meta.get(f); return m ? Math.min(m.h / m.w, 1.7) : 1; };
function card(it) {
  const f = it.file, fav = favSet.has(f);
  return `<figure tabindex="0" data-f="${esc(f)}" class="${sel.has(f) ? "sel" : ""}"><div class="ph" style="aspect-ratio:${(1 / ratio(f)).toFixed(4)}">${media(f)}</div>
    <div class="acts"><button data-a="sel" class="${sel.has(f) ? "on" : ""}" aria-label="Select">${sel.has(f) ? "✓" : "○"}</button><span class="sp"></span><button data-a="fav" class="${fav ? "on" : ""}" aria-label="Favorite" aria-pressed="${fav}">${fav ? "♥" : "♡"}</button><button data-a="board" aria-label="Add to board">＋</button></div>
    ${it.rating ? `<span class="badge">${"★".repeat(it.rating)}</span>` : isVid(f) ? `<span class="badge">▶</span>` : ""}
    <div class="cap"><b>${esc(it.title)}</b><span>${esc([label(it.collection), it.year, st.layout === "list" ? it.domain : ""].filter(Boolean).join(" · "))}</span></div></figure>`;
}
let favSet = new Set(), cols = [], heights = [], drawn = 0, target = null;
function draw(waiting) {
  favSet = new Set((favs()?.items || []).map(r => r.file)); tagRow(); bulkBar();
  const b = st.view === "board" && board(st.board), name = st.like ? `Similar to ${byFile.get(st.like)?.title || "this"}` : b ? b.name : st.view === "favorites" ? "Favorites" : st.coll ? label(st.coll) : "Library";
  $("title").innerHTML = `${esc(name)} <span>${shown.length.toLocaleString()}</span>`;
  const q = $("q").value.trim();
  $("titleActs").innerHTML = ((q || filtered() || st.like) ? `<button class="link" data-t="reset">Clear</button>` : "") + ((q || filtered()) && st.view === "library" ? `<button class="link" data-t="save">Save as smart folder</button>` : "") + ((b || st.view === "favorites") && shown.length ? `<button class="link" data-t="create">Create from this board</button><button class="link" data-t="sheet">Save as moodboard</button>` : "") + (b ? `<button class="link" data-t="delboard">Delete ${b.type === "smart" ? "smart folder" : "board"}</button>` : "");
  $("grid").innerHTML = ""; drawn = 0; target = null;
  if (!shown.length) {
    $("grid").innerHTML = `<p class="empty">${waiting ? "Looking through the pictures…" : st.view === "favorites" ? "No favorites yet. Press the heart on any item, or F while pointing at it." : b && !filtered() && !q ? "This board is empty. Press ＋ on any item to add it here." : "Nothing matches. Try fewer filters or describe it differently."}</p>`; $("more").hidden = true; return;
  }
  $("more").hidden = false; more();
}
function section(n) {   // start a fresh layout block, with a heading when we cross into AI matches
  if (n === split && split >= 0) $("grid").insertAdjacentHTML("beforeend", `<div class="divider">Looks like “${esc($("q").value.trim())}” <span>${(shown.length - split).toLocaleString()}</span></div>`);
  target = document.createElement("div"); target.className = st.layout === "masonry" ? "masonry" : st.layout === "grid" ? "gridl" : "listl"; target.style.setProperty("--tile", st.tile + "px"); $("grid").append(target);
  if (st.layout === "masonry") { const c = Math.max(2, Math.floor((target.clientWidth + 10) / (st.tile + 10))); target.innerHTML = "<div></div>".repeat(c); cols = [...target.children]; heights = Array(c).fill(0); }
}
function more() {
  const end = Math.min(shown.length, drawn + 80);
  while (drawn < end) {
    if (!target || drawn === split) section(drawn);
    const stop = split > drawn ? Math.min(end, split) : end, part = shown.slice(drawn, stop);
    if (st.layout === "masonry") { const html = cols.map(() => ""); for (const it of part) { const c = heights.indexOf(Math.min(...heights)); html[c] += card(it); heights[c] += ratio(it.file) + .05; } cols.forEach((c, i) => html[i] && c.insertAdjacentHTML("beforeend", html[i])); }
    else target.insertAdjacentHTML("beforeend", part.map(card).join(""));
    drawn = stop; if (drawn === split) target = null;
  }
  $("more").hidden = drawn >= shown.length;
}
new IntersectionObserver(e => { if (e[0].isIntersecting && drawn < shown.length && !["inbox", "dupes"].includes(st.view)) { more(); requestAnimationFrame(() => $("more").getBoundingClientRect().top < innerHeight + 1200 && drawn < shown.length && more()); } }, {rootMargin: "1400px"}).observe($("more"));
$("more").style.height = "1px";
$("grid").addEventListener("loadedmetadata", e => { const f = e.target.closest?.("figure[data-f]"), v = e.target; if (f && v.videoWidth && !v.classList.contains("pv") && !ai.meta.has(f.dataset.f)) f.querySelector(".ph").style.aspectRatio = v.videoWidth / v.videoHeight; }, true);
$("grid").addEventListener("load", e => { const ph = e.target.closest?.("figure[data-f]") && e.target.closest(".ph"), i = e.target; if (ph && i.tagName === "IMG" && !ai.meta.has(i.closest("figure").dataset.f)) ph.style.aspectRatio = Math.max(i.naturalWidth / i.naturalHeight, 1 / 1.7); }, true);
const repaint = f => document.querySelectorAll(`figure[data-f="${CSS.escape(f)}"]`).forEach(x => x.outerHTML = card(byFile.get(f)));

const dec = {};
function drawInbox() {
  $("more").hidden = $("bulk").hidden = true; $("titleActs").innerHTML = ""; $("title").innerHTML = `Inbox <span>${inbox.length}</span>`;
  const g = {}; inbox.filter(i => textHit({words: wordsOf([i.title, i.tags, i.batch, i.year, i.artist].join(" "))}, $("q").value)).forEach(i => (g[i.batch] ??= []).push(i));
  $("grid").innerHTML = Object.entries(g).map(([b, its]) => `<section class="inbox${/^(currency|tv-|car-)/.test(b) ? " wide" : ""}"><div class="batch"><h2>${esc(label(b.split("/")[0]))} <span>${esc(b.split("/")[1])}, ${its.length} waiting</span></h2><div><button class="btn" data-keepall="${esc(b)}">Keep all</button><button class="btn primary" data-apply="${esc(b)}">Apply</button></div></div>
    <div class="gridl" style="--tile:${its.some(i => isVid(i.file)) ? 300 : 200}px">${its.map(i => `<figure data-in="${esc(b)}#${i.id}" class="${dec[b + "#" + i.id] || ""}"><div class="ph">${isVid(i.file) ? `<video src="${url(i.file)}#t=0.6" controls loop playsinline preload="metadata" aria-label="${esc(i.title)}"></video>` : media(i.file)}</div><div class="acts"><button data-d="keep">Keep</button><button data-d="drop">Drop</button></div><div class="cap"><b>${esc(i.title)}</b><span>${esc([i.year, i.artist].filter(Boolean).join(", "))}</span><span>${esc(i.tags.replaceAll(",", ", "))}</span></div></figure>`).join("")}</div></section>`).join("") || `<p class="empty">Nothing waiting. Links and browser saves land here first, so you decide what gets in.</p>`;
}
function drawDupes() {
  $("more").hidden = $("bulk").hidden = true; $("titleActs").innerHTML = ""; $("title").innerHTML = `Duplicates <span>${dupes.length} groups</span>`;
  $("grid").innerHTML = dupes.map(g => `<div class="dupe">${g.map(i => `<div><figure data-f="${esc(i.file)}" tabindex="0"><div class="ph" style="aspect-ratio:1">${media(i.file)}</div></figure><b>${esc(i.title)}</b><span>${esc([i.domain, i.year].filter(Boolean).join(", "))}</span><button class="btn" data-del="${esc(i.file)}">Remove this copy</button></div>`).join("")}</div>`).join("") || `<p class="empty">No duplicates found.</p>`;
  shown = dupes.flat();
}

/* ---------- actions ---------- */
async function favorite(f) { const r = await api("/api/favorite", {file: f}).catch(oops); if (!r?.ok) return; boards = r.boards; favSet[r.on ? "add" : "delete"](f); repaint(f); chrome(); if (st.view === "favorites") refresh(); if ($("lb").open) lbFav(); }
function pick(title, {list = [], label: l, value = "", action}) {   // one small dialog for "which board?" and "what name?"
  $("pickTitle").textContent = title; $("pickLabel").textContent = l; $("pickNew").value = value; $("pickGo").textContent = action; $("pickList").hidden = !list.length;
  $("pickList").innerHTML = list.map(b => `<button type="button" class="nav" data-id="${esc(b.id)}"><span>${esc(b.name)}</span><span class="n">${b.items.length}</span></button>`).join("");
  return new Promise(ok => { let out = null; $("pickList").onclick = e => { const b = e.target.closest("[data-id]"); if (b) { out = {id: b.dataset.id}; $("pick").close(); } };
    $("pickForm").onsubmit = e => { if (e.submitter?.value === "go" && $("pickNew").value.trim()) out = {name: $("pickNew").value.trim()}; }; $("pick").onclose = () => ok(out); $("pick").showModal(); $("pickNew").focus(); });
}
async function toBoard(fs) {
  const c = await pick(fs.length > 1 ? `Add ${fs.length} items to a board` : "Add to a board", {list: boards.filter(b => b.type !== "smart"), label: "Or start a new board", action: "Create and add"}); if (!c) return;
  try { const id = c.id || (await api("/api/boards/create", {name: c.name})).id; await api("/api/items/bulk", {files: fs, board: id}); boards = (await api("/api/boards")).boards; chrome(); toast(`Added to ${board(id).name}.`); } catch { oops(); }
}
async function edit(fs, change) {
  try { const r = await api("/api/items/bulk", {files: fs, ...change}); if (!r.ok) throw 0; } catch { return oops(); }
  for (const f of fs) { const it = byFile.get(f); if (change.add_tags) it.tags = [...new Set([...it.list, ...change.add_tags])].join(","); if ("rating" in change) it.rating = change.rating || null; prepare(it); repaint(f); } return true;
}
const stars = n => [1, 2, 3, 4, 5].map(i => `<button type="button" data-n="${i}" class="${i <= n ? "on" : ""}" aria-label="${i} star${i > 1 ? "s" : ""}">★</button>`).join("");
function bulkBar() { $("bulk").hidden = !sel.size; document.body.classList.toggle("selecting", sel.size > 0); $("bulkN").textContent = `${sel.size} selected`; $("bulkStars").innerHTML = stars(0); }
function select(f, range) {
  const on = !sel.has(f), i = shown.findIndex(x => x.file === f), j = shown.findIndex(x => x.file === lastSel);
  (range && j >= 0 ? shown.slice(Math.min(i, j), Math.max(i, j) + 1).map(x => x.file) : [f]).forEach(x => { sel[range || on ? "add" : "delete"](x); repaint(x); }); lastSel = f; bulkBar();
}
const asTag = s => s.trim().toLowerCase().replace(/\s+/g, "-").replace(/,/g, "");
$("bulkTag").onkeydown = async e => { const t = asTag(e.target.value); if (e.key === "Enter" && t && await edit([...sel], {add_tags: [t]})) { e.target.value = ""; toast(`Tagged ${sel.size} items “${t}”.`); tagRow(); } };
$("bulkStars").onclick = async e => { const n = +e.target.dataset.n; if (n && await edit([...sel], {rating: n})) toast(`Rated ${sel.size} items ${n} star${n > 1 ? "s" : ""}.`); };

/* ---------- create ---------- */
const ref = i => ({file: i.file, title: i.title, tags: i.list, notes: i.notes, rating: i.rating, thumb: ai.meta.get(i.file)?.thumb, light: ai.meta.get(i.file)?.light});
const boardName = () => st.view === "board" ? board(st.board).name : "Favorites";
make.init({api, esc, url, toast, isHex, isVideo: isVid, changed: async () => { await load(); chrome(); }});
$("lbAnimate").onclick = () => { const i = cur; $("lb").close(); make.open([{...ref(i), made: true}], i.title, 1, "video"); };
$("lbCreate").onclick = () => { const i = cur; $("lb").close(); make.open([i, ...ai.similar(i.file, 8).map(f => byFile.get(f)).filter(Boolean)].map(ref).map((r, n) => ({...r, rating: n ? 0 : 6})), i.title, 1); };

/* ---------- item view ---------- */
let cur = null, tags = [];
const lbFav = () => { const on = favSet.has(cur.file); $("lbFav").textContent = on ? "♥" : "♡"; $("lbFav").classList.toggle("on", on); $("lbFav").setAttribute("aria-pressed", on); };
const drawTags = () => { $("lbTags").innerHTML = tags.filter(t => !isHex(t)).map(t => `<button type="button" class="chip" data-t="${esc(t)}" title="Remove">${esc(t)}</button>`).join(""); };
function open(f) {
  const it = byFile.get(f); if (!it) return; cur = it; const tall = (ai.meta.get(f)?.h / ai.meta.get(f)?.w) > 2;
  $("lbStage").className = "stage" + (tall ? " tall" : ""); $("lbStage").scrollTop = 0; $("lbStage").innerHTML = isVid(f) ? `<video src="${url(f)}" controls autoplay loop muted playsinline></video>` : `<img src="${url(f)}" ${ai.meta.get(f)?.light ? 'class="light"' : ""} alt="${esc(it.title)}">`;
  $("lbTitle").value = it.title || ""; $("lbYear").value = it.year || ""; $("lbNotes").value = it.notes || ""; tags = [...it.list]; drawTags(); lbFav(); $("lbStars").innerHTML = stars(it.rating || 0);
  $("lbMeta").textContent = [label(it.collection), it.artist, it.domain, it.license?.startsWith("unknown") ? "" : it.license].filter((x, i, a) => x && a.indexOf(x) === i).join(" · ");
  $("lbSwatches").innerHTML = it.list.filter(isHex).map(h => `<i style="background:#${h.replace("#", "")}" title="#${h.replace("#", "")}"></i>`).join("");
  $("lbSrc").hidden = !link(it.page_url); $("lbSrc").href = link(it.page_url) || "#";
  const sim = ai.similar(f, 9); $("lbMore").hidden = !sim.length;
  $("lbAlike").innerHTML = sim.filter(x => byFile.has(x)).map(x => `<button data-f="${esc(x)}" aria-label="${esc(byFile.get(x).title)}">${media(x)}</button>`).join("");
  $("lbAnimate").hidden = it.collection !== "creations" || isVid(f);
  $("lbFrom").hidden = true; if (it.collection === "creations") api("/api/create/origin?file=" + encodeURIComponent(f)).then(o => { if (cur !== it || !o.prompt) return; $("lbFrom").hidden = false; $("lbPrompt").textContent = o.prompt; $("lbFromList").innerHTML = o.made_from.filter(x => byFile.has(x)).map(x => `<button data-f="${esc(x)}" aria-label="${esc(byFile.get(x).title)}">${media(x)}</button>`).join(""); });
  if (!$("lb").open) { $("lb").showModal(); $("lbStage").focus(); }
}
async function save() {   // edits save themselves
  const it = cur; if (!it) return; const body = {file: it.file, title: $("lbTitle").value, year: $("lbYear").value, notes: $("lbNotes").value, tags};
  if (body.title === (it.title || "") && body.year === String(it.year || "") && body.notes === (it.notes || "") && tags.join() === it.list.join()) return;
  try { const r = await api("/api/item/update", body); if (!r.ok) return toast(r.log); Object.assign(it, {title: r.item.title, year: r.item.year, notes: r.item.notes, tags: r.item.tags.join(",")}); prepare(it); repaint(it.file); toast("Saved."); } catch { oops(); }
}
["lbTitle", "lbYear", "lbNotes"].forEach(i => $(i).addEventListener("change", save));
$("lbTags").onclick = e => { const t = e.target.closest("[data-t]"); if (t) { tags = tags.filter(x => x !== t.dataset.t); drawTags(); save(); } };
$("lbTagAdd").onkeydown = e => { if (e.key !== "Enter") return; e.preventDefault(); const t = asTag(e.target.value); if (t && !tags.includes(t)) { tags.push(t); drawTags(); save(); } e.target.value = ""; };
async function rate(n) { const v = cur.rating === n ? 0 : n; if (await edit([cur.file], {rating: v})) $("lbStars").innerHTML = stars(v); }
$("lbStars").onclick = e => e.target.dataset.n && rate(+e.target.dataset.n);
const step = d => { const i = shown.indexOf(cur); open(shown[(Math.max(i, 0) + d + shown.length) % shown.length].file); };
$("lbPrev").onclick = () => step(-1); $("lbNext").onclick = () => step(1); $("lbClose").onclick = () => $("lb").close(); $("lbFav").onclick = () => favorite(cur.file); $("lbBoard").onclick = () => toBoard([cur.file]);
$("lbMore").onclick = () => { $("lb").close(); $("q").value = ""; go({view: "library", like: cur.file, color: null, stars: 0}); };
$("lbFromList").onclick = $("lbAlike").onclick = e => { const b = e.target.closest("[data-f]"); if (b) open(b.dataset.f); };
$("lb").addEventListener("close", () => { $("lbStage").innerHTML = ""; }); $("lb").onclick = e => e.target === $("lb") && $("lb").close();

/* ---------- events ---------- */
let typing; $("q").oninput = () => { st.like = null; clearTimeout(typing); typing = setTimeout(refresh, 180); };
$("side").onclick = e => { const b = e.target.closest(".nav"); if (!b) return; if (b.dataset.view) go({view: b.dataset.view}); else if (b.dataset.coll) go({view: "library", coll: b.dataset.coll}); else go({view: "board", board: b.dataset.board}); };
$("menuBtn").onclick = e => { e.stopPropagation(); $("side").classList.toggle("open"); }; document.addEventListener("click", e => { if (!e.target.closest("#side")) $("side").classList.remove("open"); });
$("filters").onclick = e => { const c = e.target.closest("[data-color]"), t = e.target.closest("[data-tag]"); if (c) st.color = st.color === c.dataset.color ? null : c.dataset.color; else if (t) st.tags = st.tags.includes(t.dataset.tag) ? st.tags.filter(x => x !== t.dataset.tag) : [...st.tags, t.dataset.tag]; else return; refresh(); };
$("decade").onchange = e => { st.decade = e.target.value; refresh(); }; $("stars").onchange = e => { st.stars = +e.target.value; refresh(); };
$("sort").onchange = e => { st.sort = e.target.value; mix.clear(); store.set("sort", st.sort); refresh(); };
$("layoutSeg").onclick = e => { const b = e.target.closest("[data-layout]"); if (b) { st.layout = b.dataset.layout; store.set("layout2", st.layout); chrome(); draw(); } };
let sizing; $("tile").oninput = e => { st.tile = +e.target.value; store.set("tile", st.tile); clearTimeout(sizing); sizing = setTimeout(() => draw(), 60); };
let lastW = innerWidth; addEventListener("resize", () => { if (innerWidth === lastW) return; lastW = innerWidth; clearTimeout(sizing); sizing = setTimeout(() => !["inbox", "dupes"].includes(st.view) && draw(), 150); });
$("titleActs").onclick = async e => {
  const t = e.target.dataset.t; if (!t) return;
  if (t === "reset") { $("q").value = ""; Object.assign(st, {color: null, decade: "", stars: 0, tags: [], like: null}); refresh(); }
  if (t === "create") make.open(shown.map(ref), boardName()); if (t === "sheet") { e.target.textContent = "Saving…"; await make.moodboard(shown.map(ref), boardName()); e.target.textContent = "Save as moodboard"; }
  if (t === "delboard") { const b = board(st.board); if (confirm(`Delete “${b.name}”? The items stay in your library.`)) { boards = (await api("/api/boards/delete", {board: b.id})).boards; go({view: "library"}); } }
  if (t === "save") { const q = $("q").value.trim(), f = filters(), c = await pick("Save as a smart folder", {label: "Name", value: [f.color, q, ...f.tags, f.decade && f.decade !== "none" ? f.decade + "s" : "", f.collection && label(f.collection)].filter(Boolean).join(" "), action: "Save"}); if (!c?.name) return;
    const b = await api("/api/boards/create", {name: c.name, query: {q, ...f}}); boards = (await api("/api/boards")).boards; $("q").value = ""; go({view: "board", board: b.id, color: null, stars: 0}); toast("Saved. It fills itself as new items arrive."); }
};
$("grid").onclick = async e => {
  const t = e.target, fig = t.closest("figure[data-f]"), a = t.closest("[data-a]")?.dataset.a, d = t.closest("[data-d]")?.dataset.d;
  if (d) { const el = t.closest("[data-in]"), k = el.dataset.in; dec[k] = dec[k] === d ? undefined : d; el.className = dec[k] || ""; return; }
  if (t.dataset.keepall) { inbox.filter(i => i.batch === t.dataset.keepall).forEach(i => dec[i.batch + "#" + i.id] = "keep"); return drawInbox(); }
  if (t.dataset.apply) { const b = t.dataset.apply, its = inbox.filter(i => i.batch === b), keep = its.filter(i => dec[b + "#" + i.id] === "keep").map(i => i.id), drop = its.filter(i => dec[b + "#" + i.id] === "drop").length, left = its.length - keep.length - drop;
    if (!keep.length && !drop) return toast("Choose Keep or Drop first."); const rest = drop && !left ? "reject" : left && confirm(`${left} not decided. Drop them too?\n\nCancel leaves ${drop ? "them and the ones you dropped" : "them"} in the Inbox.`) ? "reject" : "pending";
    t.textContent = "Filing…"; const r = await api("/api/resolve", {batch: b, keep, rest}).catch(oops); if (r && !r.ok) toast(r.log); await load(); return refresh(); }
  if (t.dataset.del) { if (!confirm("Remove this copy from the library?")) return; const r = await api("/api/item/delete", {file: t.dataset.del}); toast(r.log); const y = scrollY; await load(); await refresh(); return scrollTo(0, y); }
  if (!fig) return; const f = fig.dataset.f;
  if (a === "fav") return favorite(f); if (a === "board") return toBoard(sel.has(f) ? [...sel] : [f]);
  if (a === "sel" || e.metaKey || e.ctrlKey || (e.shiftKey && sel.size)) { e.preventDefault(); return select(f, e.shiftKey && sel.size > 0); }
  open(f);
};
$("grid").addEventListener("pointerover", e => { const fig = e.target.closest("figure[data-f]"); if (!fig || fig.dataset.f === hover) return; stopPreview(); hover = fig.dataset.f;
  if (isVid(hover)) { const v = document.createElement("video"); Object.assign(v, {src: url(hover), muted: true, loop: true, playsInline: true, className: "pv"}); v.onplaying = () => v.style.opacity = 1; v.style.opacity = 0; fig.querySelector(".ph").append(v); v.play().catch(() => {}); } });
const stopPreview = () => { document.querySelectorAll("video.pv").forEach(v => { v.pause(); v.removeAttribute("src"); v.remove(); }); hover = null; }; $("grid").addEventListener("pointerleave", stopPreview);
$("bulk").onclick = e => { const a = e.target.dataset.bulk; if (a === "create") make.open([...sel].map(f => ref(byFile.get(f))), sel.size === 1 ? byFile.get([...sel][0]).title : `${sel.size} items`); if (a === "board") toBoard([...sel]); if (a === "all") { shown.forEach(i => sel.add(i.file)); document.querySelectorAll("figure[data-f]").forEach(x => repaint(x.dataset.f)); bulkBar(); } if (a === "clear") clearSel(); };
const clearSel = () => { const o = [...sel]; sel.clear(); o.forEach(repaint); bulkBar(); };
// After a mouse click, let go of the button so Space acts on the item under the pointer, not on the button again.
document.addEventListener("click", e => { const el = document.activeElement; if (e.detail && el?.tagName === "BUTTON" && !el.closest("dialog")) el.blur(); });
document.addEventListener("keydown", e => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("q").focus(); return $("q").select(); }
  const el = document.activeElement; if (/INPUT|TEXTAREA|SELECT/.test(el.tagName) || $("pick").open || $("addDlg").open || $("mk").open || e.metaKey || e.ctrlKey) return;
  if ($("lb").open) { if (e.key === "ArrowLeft") step(-1); else if (e.key === "ArrowRight") step(1); else if (/^[1-5]$/.test(e.key)) rate(+e.key); else if (e.key === "f") favorite(cur.file); else if (e.code === "Space" && el.tagName !== "BUTTON" && el.tagName !== "VIDEO") { e.preventDefault(); $("lb").close(); } return; }
  const f = el.dataset?.f || hover; if (e.key === "Escape" && sel.size) return clearSel(); if (!f || !byFile.has(f) || el.tagName === "BUTTON") return;
  if (e.code === "Space" || e.key === "Enter") { e.preventDefault(); open(f); } else if (e.key === "f") favorite(f); else if (/^[1-5]$/.test(e.key)) edit([f], {rating: +e.key}); else if (e.key === "x") select(f);
});
$("addBtn").onclick = () => $("addDlg").showModal();
$("addForm").onsubmit = async e => { if (e.submitter?.value !== "go") return; e.preventDefault(); $("addGo").disabled = true; $("addGo").textContent = "Fetching…"; const r = await api("/api/add", {url: $("addUrl").value, collection: $("addColl").value, tags: $("addTags").value}).catch(oops); $("addGo").disabled = false; $("addGo").textContent = "Add"; if (!r) return; if (!r.ok) return toast("That link couldn't be saved: " + r.log.split("\n").pop()); $("addDlg").close(); $("addUrl").value = ""; await load(); go({view: "inbox"}); };
async function doSync(confirm_public) {
  $("syncBtn").disabled = true; $("syncBtn").textContent = "Syncing…"; const r = await api("/api/sync", {confirm_public}).catch(oops); $("syncBtn").disabled = false; $("syncBtn").textContent = "Sync"; if (!r) return;
  if (r.ok === undefined) return toast("Synced.");
  if (r.downloaded) { await load(); await ai.loadIndex(); refresh(); }
  if (!r.ok) return banner(`Sync stopped and nothing was changed. ${esc(r.log)}`);
  if (r.waiting) return banner(`${r.downloaded ? "New items are in. " : ""}Your changes are saved on this Mac but not uploaded, because the GitHub repo ${r.public ? "is <b>public</b>: anyone can see what you upload" : "might be public"}. <button class="link" id="pushAnyway">Upload anyway</button>`);
  $("banner").hidden = true; toast(r.downloaded ? "New items are in." : r.uploaded ? "Your changes are uploaded." : "Everything is up to date.");
}
$("syncBtn").onclick = () => doSync(false);
function banner(h) { $("banner").innerHTML = h; $("banner").hidden = false; const p = document.getElementById("pushAnyway"); if (p) p.onclick = () => doSync(true); }

(async () => {
  try { await Promise.all([load(), ai.loadIndex()]); } catch { return oops(); }
  refresh(); const p = await api("/api/ping").catch(() => ({}));
  if (!(p.version >= 2)) banner("Design Vault was updated, but the old version is still running. Restart your Mac, or paste this in Terminal and reopen the app: <code>pkill -f app/serve.py</code>");
})();
