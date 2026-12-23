#!/usr/bin/env python3
"""Build the vault's visual index: AI embeddings, dimensions and small previews.

    index.py [--model-dir DIR] [--jobs N]

Writes (all incremental — only new files are processed, deleted ones are dropped):
    index/meta.json      {"files": [...], "wh": [[w, h], ...], "thumbs": [0|1, ...],
                          "light": [positions of dark artwork on a transparent background]}
    index/clip.bin       one 512-value int8 vector per file, same order as meta.json
    index/thumbs/*.webp  previews for videos, tall captures and heavy images

The app matches typed text against clip.bin inside the browser (CLIP ViT-B/16, the
text half), so searching by look needs nothing installed and sends nothing anywhere.
Building the index needs: pip install onnxruntime numpy pillow, plus ffmpeg for videos.
"""
import argparse
import hashlib
import io
import json
import subprocess
import sys
import urllib.request
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

VAULT = Path(__file__).resolve().parent.parent
INDEX = VAULT / "index"
VIDEO = {".mp4", ".mov", ".webm", ".m4v"}
MODEL_URL = "https://huggingface.co/Xenova/clip-vit-base-patch16/resolve/main/onnx/vision_model.onnx"
DIM = 512
_session = None


def thumb_name(rel: str) -> str:
    return hashlib.sha1(rel.encode()).hexdigest()[:16] + ".webp"


def video_frames(path: Path) -> list:
    """Three frames spread through the clip, so a fade-in or black opening doesn't define it."""
    from PIL import Image
    try:
        dur = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of",
                                    "csv=p=0", str(path)], capture_output=True, text=True).stdout.strip())
    except ValueError:
        dur = 0
    out = []
    for frac in (0.12, 0.45, 0.8):
        p = subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-ss", f"{dur * frac:.2f}", "-i", str(path),
                            "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-"], capture_output=True)
        if p.stdout:
            out.append(Image.open(io.BytesIO(p.stdout)).convert("RGB"))
    return out


def tensor(im):
    import numpy as np
    from PIL import Image
    w, h = im.size
    s = 224 / min(w, h)
    im = im.resize((max(224, round(w * s)), max(224, round(h * s))), Image.BICUBIC)
    x, y = (im.width - 224) // 2, (im.height - 224) // 2
    a = np.asarray(im.crop((x, y, x + 224, y + 224)), dtype="float32") / 255
    return ((a - [0.48145466, 0.4578275, 0.40821073]) / [0.26862954, 0.26130258, 0.27577711]).transpose(2, 0, 1)


def needs_light_backdrop(path: Path) -> bool:
    """Dark artwork on a transparent background: invisible on the app's dark page without help."""
    from PIL import Image
    if path.suffix.lower() not in {".png", ".webp", ".gif"}:
        return False
    try:
        im = Image.open(path)
        if im.mode not in ("RGBA", "LA", "PA") and "transparency" not in im.info:
            return False
        im = im.convert("RGBA")
        im.thumbnail((96, 96))
        px = list(im.getdata())
    except Exception:
        return False
    solid = [0.3 * r + 0.59 * g + 0.11 * b for r, g, b, a in px if a > 128]
    return len(solid) < 0.97 * len(px) and bool(solid) and sum(solid) / len(solid) < 170


def process(job):
    """-> (rel, w, h, has_thumb, int8 vector bytes) or None if the file can't be read."""
    global _session
    import numpy as np
    from PIL import Image, ImageStat
    rel, model = job
    path = VAULT / rel
    try:
        is_video = path.suffix.lower() in VIDEO
        if is_video:
            frames = video_frames(path)
            cover = max(frames, key=lambda f: sum(ImageStat.Stat(f).stddev))
            views = frames
        else:
            im = Image.open(path)
            im = im.convert("RGBA") if im.mode in ("P", "LA", "PA") else im
            if im.mode == "RGBA":  # transparent logos: judge them on white, not on black
                bg = Image.new("RGB", im.size, "white")
                bg.paste(im, mask=im.split()[3])
                im = bg
            cover = im.convert("RGB")
            w, h = cover.size
            # tall page captures: look at the first two screens instead of one middle slice
            views = [cover.crop((0, y, w, min(h, y + w))) for y in (0, w)] if h > 2.2 * w else [cover]
        w, h = cover.size
        needs_thumb = is_video or h > 2.2 * w or path.stat().st_size > 300_000
        if needs_thumb:
            t = cover.crop((0, 0, w, min(h, int(w * 1.7))))
            t.thumbnail((560, 960), Image.LANCZOS)
            t.save(INDEX / "thumbs" / thumb_name(rel), "WEBP", quality=74, method=4)
        if _session is None:
            import onnxruntime as ort
            opt = ort.SessionOptions()
            opt.intra_op_num_threads = 1
            _session = ort.InferenceSession(model, opt, providers=["CPUExecutionProvider"])
        v = _session.run(None, {"pixel_values": np.stack([tensor(x) for x in views]).astype("float32")})[0]
        v = (v / np.linalg.norm(v, axis=1, keepdims=True)).mean(0)
        v = v / np.abs(v).max() * 127  # direction is all that matters; the app re-normalises
        return rel, w, h, int(needs_thumb), np.round(v).astype("int8").tobytes()
    except Exception as e:
        print(f"  skip {rel}: {type(e).__name__} {e}", file=sys.stderr)
        return None


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--model-dir", type=Path, default=Path.home() / ".cache" / "design-vault")
    ap.add_argument("--jobs", type=int, default=4)
    args = ap.parse_args()
    (INDEX / "thumbs").mkdir(parents=True, exist_ok=True)
    model = args.model_dir / "vision_model.onnx"
    if not model.exists():
        args.model_dir.mkdir(parents=True, exist_ok=True)
        print("Downloading the image model (345 MB, once)…")
        tmp = model.with_suffix(".part")
        urllib.request.urlretrieve(MODEL_URL, tmp)
        tmp.rename(model)

    files = [f"collections/{p.parent.name}/{e['file']}" for p in sorted((VAULT / "collections").glob("*/items.json"))
             for e in json.loads(p.read_text())]
    done = {}
    meta_p, bin_p = INDEX / "meta.json", INDEX / "clip.bin"
    if meta_p.exists() and bin_p.exists():
        m, b = json.loads(meta_p.read_text()), bin_p.read_bytes()
        done = {f: (f, *m["wh"][i], m["thumbs"][i], b[i * DIM:(i + 1) * DIM]) for i, f in enumerate(m["files"])}
    todo = [(f, str(model)) for f in files if f not in done]
    print(f"{len(files)} items, {len(todo)} to index")
    with ProcessPoolExecutor(args.jobs) as ex:
        for n, r in enumerate(ex.map(process, todo, chunksize=4), 1):
            if r:
                done[r[0]] = r
            if n % 500 == 0:
                print(f"  {n}/{len(todo)}", flush=True)
    rows = [done[f] for f in files if f in done]
    meta_p.write_text(json.dumps({"files": [r[0] for r in rows], "wh": [[r[1], r[2]] for r in rows],
                                  "thumbs": [r[3] for r in rows],
                                  "light": [i for i, r in enumerate(rows) if needs_light_backdrop(VAULT / r[0])]}, separators=(",", ":"), ensure_ascii=False))
    bin_p.write_bytes(b"".join(r[4] for r in rows))
    keep = {thumb_name(r[0]) for r in rows if r[3]}
    for t in (INDEX / "thumbs").glob("*.webp"):
        if t.name not in keep:
            t.unlink()
    print(f"Indexed {len(rows)}/{len(files)}; {len(keep)} previews")
    return 0


if __name__ == "__main__":
    sys.exit(main())
