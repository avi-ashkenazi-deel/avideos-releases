// Search by description. The text half of CLIP ViT-B/16 runs inside this browser tab and is
// compared with index/clip.bin (one vector per item, made by scripts/index.py). The model is
// fetched once (~65 MB) and cached; what you type never leaves the machine.
const LIB = "https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2", MODEL = "Xenova/clip-vit-base-patch16", DIM = 512;
let vecs = null, files = [], row = new Map(), encoder = null;

export const meta = new Map();   // file -> {w, h, thumb}

const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");

export async function loadIndex() {
  try {
    const [m, b] = await Promise.all([fetch("/index/meta.json", {cache: "no-cache"}), fetch("/index/clip.bin", {cache: "no-cache"})]);
    if (!m.ok || !b.ok) return false;
    const j = await m.json(), raw = new Int8Array(await b.arrayBuffer());
    files = j.files; vecs = new Float32Array(files.length * DIM); row = new Map(); meta.clear();
    const mean = new Float32Array(DIM);
    for (let i = 0; i < files.length; i++) {
      let n = 0; for (let k = i * DIM; k < (i + 1) * DIM; k++) n += raw[k] * raw[k];
      n = Math.sqrt(n) || 1; for (let k = i * DIM; k < (i + 1) * DIM; k++) vecs[k] = raw[k] / n;
      for (let k = 0; k < DIM; k++) mean[k] += vecs[i * DIM + k] / files.length;
      row.set(files[i], i);
      meta.set(files[i], {w: j.wh[i][0], h: j.wh[i][1], thumb: null, light: false});
    }
    for (const i of j.light || []) meta.get(files[i]).light = true;
    // Take out what every item has in common; otherwise a few "average" pictures match every search.
    for (let i = 0; i < files.length; i++) {
      let n = 0; for (let k = 0; k < DIM; k++) n += (vecs[i * DIM + k] -= mean[k]) ** 2;
      n = Math.sqrt(n) || 1; for (let k = i * DIM; k < (i + 1) * DIM; k++) vecs[k] /= n;
    }
    await Promise.all(files.map(async (f, i) => { if (j.thumbs[i])
      meta.get(f).thumb = "/index/thumbs/" + hex(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(f))).slice(0, 16) + ".webp"; }));
    return true;
  } catch { return false; }
}

export const ready = () => !!encoder;
let loading = null;
export function loadModel(onProgress) {
  return loading ??= (async () => {
    const T = await import(LIB);
    T.env.allowLocalModels = false;
    const progress_callback = p => p.status === "progress" && p.file.endsWith(".onnx") && onProgress(Math.round(p.progress));
    const [tok, model] = await Promise.all([T.AutoTokenizer.from_pretrained(MODEL),
      T.CLIPTextModelWithProjection.from_pretrained(MODEL, {progress_callback})]);
    encoder = async texts => (await model(tok(texts, {padding: true, truncation: true}))).text_embeds.data;
  })().catch(e => { loading = null; throw e; });
}

function rank(q, skip) {
  const s = files.map((f, i) => { let d = 0; for (let k = 0, o = i * DIM; k < DIM; k++) d += vecs[o + k] * q[k]; return [f, d]; });
  return s.filter(x => x[0] !== skip).sort((a, b) => b[1] - a[1]);
}

async function embed(texts) {   // average direction of several phrasings
  const e = await encoder(texts), q = new Float32Array(DIM);
  for (let t = 0; t < texts.length; t++) {
    let n = 0; for (let k = 0; k < DIM; k++) n += e[t * DIM + k] ** 2;
    n = Math.sqrt(n); for (let k = 0; k < DIM; k++) q[k] += e[t * DIM + k] / n / texts.length;
  }
  return q;
}

const NEUTRAL = ["a photo", "a website", "an app screen", "an album cover", "a logo", "a poster", "text on a page", "a person", "a colorful image", "a dark image", "a drawing", "a product"];
let neutral = null;
const cache = new Map();
export async function describe(text) {   // -> Map(file -> score), best first, only the ones that stand out
  if (cache.has(text)) return cache.get(text);
  neutral ??= await embed(NEUTRAL);
  const q = (await embed([text, `a photo of ${text}`, `${text}, graphic design`])).map((x, k) => x - neutral[k]);
  const all = rank(q), avg = all.reduce((a, x) => a + x[1], 0) / all.length;
  const sd = Math.sqrt(all.reduce((a, x) => a + (x[1] - avg) ** 2, 0) / all.length);
  const out = new Map(all.filter(x => x[1] > avg + 2 * sd).slice(0, 150));
  cache.set(text, out); return out;
}
export const similar = (file, n) => row.has(file) ? rank(vecs.subarray(row.get(file) * DIM, (row.get(file) + 1) * DIM), file).slice(0, n).map(x => x[0]) : [];
