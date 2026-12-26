"""Make new images from references in the vault.

Sends your brief and the chosen reference pictures to the engine you pick, and stages what
comes back in the Inbox with its prompt and the references it was made from. API keys are
kept in ~/.config/design-vault/keys.json, outside the repo, and are never sent to the page.
"""
import base64
import json
import os
import re
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

KEYS = Path.home() / ".config" / "design-vault" / "keys.json"
MAX_REFS = 10
ENGINES = {
    "gemini": {"name": "Nano Banana 3", "company": "Google", "env": "GEMINI_API_KEY",
               "get_key": "https://aistudio.google.com/apikey",
               "url": "https://generativelanguage.googleapis.com/v1beta/interactions"},
    "openai": {"name": "GPT Image 2.6", "company": "OpenAI", "env": "OPENAI_API_KEY",
               "get_key": "https://platform.openai.com/api-keys",
               "url": "https://api.openai.com/v1/images/edits"},
}
# what to make -> (shape, what that means to a designer)
KINDS = {
    "Poster": ("2:3", "a finished poster, edge to edge, shown flat"),
    "App screen": ("9:16", "one mobile app screen, shown flat and full-bleed with no phone frame, with real, readable interface text"),
    "Website": ("16:9", "the first screen of a website at desktop size, shown flat with no browser frame, with real, readable copy"),
    "Logo": ("1:1", "one logo mark, flat, centered on a plain background, simple enough to work at small size"),
    "Album cover": ("1:1", "a square album cover, shown flat"),
    "Illustration": ("3:2", "an illustration"),
    "Social post": ("4:5", "a social media post image"),
    "Card or banknote": ("3:2", "one card or banknote design, shown flat and straight on"),
    "Pattern": ("1:1", "a repeating pattern that tiles"),
    "Something else": ("1:1", ""),
}
SIZES = {"1:1": ("1024x1024", "2048x2048"), "2:3": ("1024x1536", "1536x2304"), "3:2": ("1536x1024", "2304x1536"),
         "4:5": ("1024x1280", "1536x1920"), "16:9": ("1536x864", "2048x1152"), "9:16": ("864x1536", "1152x2048")}
BORROW = {"color": "the color palette and how color is distributed", "type": "the typographic voice: weight, width, spacing and scale",
          "layout": "the composition, grid and use of empty space", "mood": "the mood, light, texture and level of finish"}


class CreateError(Exception):
    pass


# ---------- keys ----------
def _keys():
    try:
        return json.loads(KEYS.read_text())
    except (OSError, ValueError):
        return {}


def key_for(engine):
    return _keys().get(engine) or os.environ.get(ENGINES[engine]["env"], "")


def save_key(engine, key):
    if engine not in ENGINES:
        raise CreateError("Unknown engine.")
    keys = _keys()
    key = key.strip()
    if key and not re.fullmatch(r"[\x21-\x7e]{16,400}", key):
        raise CreateError("That doesn't look like an API key.")
    keys.pop(engine, None)
    if key:
        keys[engine] = key
    KEYS.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    tmp = KEYS.with_suffix(".tmp")
    tmp.unlink(missing_ok=True)
    with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as f:
        json.dump(keys, f)
    os.replace(tmp, KEYS)


def options():
    return {"engines": [{"id": k, "name": e["name"], "company": e["company"], "get_key": e["get_key"],
                         "ready": bool(key_for(k))} for k, e in ENGINES.items()],
            "kinds": {k: v[0] for k, v in KINDS.items()}, "shapes": list(SIZES), "max_refs": MAX_REFS}


# ---------- brief ----------
def brief(make, kind="Something else", borrow=("color", "type", "layout", "mood"), refs=()):
    """The instructions sent along with the pictures. refs: vault items (title, tags, notes)."""
    what = KINDS.get(kind, ("", ""))[1]
    make = make.strip()
    lines = [f"Design {what}." if what else "Design something new.", f"The brief: {make}" if make else ""]
    take = [BORROW[b] for b in borrow if b in BORROW]
    redo = bool(refs) and bool(refs[0].get("generated"))
    n = len(refs) - redo
    if redo:
        lines.append("The first attached image is my last version. Keep its idea and change only what the brief asks for.")
    if take and n > 0:
        which = ("The other " if redo else "The ") + (f"{n} attached images are" if n > 1 else "attached image is")
        lines.append(f"{which} style direction. Take from {'them' if n > 1 else 'it'}: " + "; ".join(take) + ".")
    if "color" in borrow:
        hexes = []
        for r in refs:
            tags = r.get("tags") or []
            tags = tags.split(",") if isinstance(tags, str) else tags
            hexes += [t.lstrip("#").lower() for t in tags if re.fullmatch(r"#?[0-9a-fA-F]{6}", t) and re.search(r"\d", t)][:2]
        hexes = list(dict.fromkeys(hexes))[:6]
        if hexes:
            lines.append("Main colors in the references: " + ", ".join("#" + h for h in hexes) + ".")
    notes = [r["notes"].strip() for r in refs if (r.get("notes") or "").strip() and not r.get("generated")]
    if notes:
        lines.append("What I like about them: " + " / ".join(x[:240] for x in notes[:5]))
    lines.append("Make one original piece with its own subject and idea. Do not copy any " + ("other " if redo else "")
                 + "reference's artwork, logo, "
                 "characters, people or wording, and do not arrange the references into a collage.")
    return "\n".join(x for x in lines if x)


# ---------- engines ----------
def _post(url, headers, body):
    req = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"Content-Type": "application/json", **headers})
    try:
        with urllib.request.urlopen(req, timeout=280) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")
        try:
            err = json.loads(raw)
            err = (err[0] if isinstance(err, list) else err).get("error", {})
            msg, code = (err.get("message", ""), str(err.get("code", ""))) if isinstance(err, dict) else (str(err), "")
        except (ValueError, AttributeError, IndexError):
            msg, code = raw[:200], ""
        if e.code in (401, 403) or "api key" in msg.lower():
            raise CreateError(f"The key was not accepted. {msg[:200]}")
        if e.code == 429 or "billing" in msg.lower():
            raise CreateError(f"The account is out of credit or over its limit. {msg[:200]}")
        if "moderation" in code or "safety" in msg.lower():
            raise CreateError("The engine refused this request under its content rules. Try other references or wording.")
        raise CreateError(f"The engine returned an error ({e.code}). {msg[:300]}")
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        if "CERTIFICATE_VERIFY_FAILED" in str(e):
            raise CreateError("This Mac's Python can't verify secure connections. Run “Install Certificates” in the Python folder in Applications.")
        raise CreateError(f"Couldn't reach the engine. {getattr(e, 'reason', e)}")


def _gemini(key, prompt, images, shape, final):
    d = _post(ENGINES["gemini"]["url"], {"x-goog-api-key": key, "Api-Revision": "2026-05-20"}, {
        "model": "gemini-nano-banana-3", "store": False,
        "input": [{"type": "text", "text": prompt}] + [{"type": "image", "mime_type": m, "data": b} for m, b in images],
        "response_format": {"type": "image", "mime_type": "image/jpeg", "aspect_ratio": shape, "image_size": "2K" if final else "1K"}})
    parts = [c for s in d.get("steps", []) if s.get("type") == "model_output" for c in s.get("content", [])]
    out = [c["data"] for c in parts if c.get("type") == "image" and c.get("data")]
    if not out:
        said = " ".join(c.get("text", "") for c in parts if c.get("type") == "text").strip()
        raise CreateError("The engine sent no image back. " + (said[:300] or "Try different wording."))
    return out[-1:]


def _openai(key, prompt, images, shape, final):
    d = _post(ENGINES["openai"]["url"], {"Authorization": f"Bearer {key}"}, {
        "model": "gpt-image-2.6-sunburst" if final else "gpt-image-2.6-flare", "prompt": prompt, "n": 1, "store": False,
        "images": [{"image_url": f"data:{m};base64,{b}"} for m, b in images],
        "size": SIZES[shape][1 if final else 0], "quality": "high" if final else "medium", "output_format": "jpeg"})
    out = [x["b64_json"] for x in d.get("data", []) if x.get("b64_json")]
    if not out:
        raise CreateError("The engine sent no image back.")
    return out


RUN = {"gemini": _gemini, "openai": _openai}


def create(vault, engine, prompt, images, shape="1:1", count=2, final=False, make="", kind="", made_from=()):
    """-> {batch, items, failed}. images: [(mime, base64)]. One request per result, side by side."""
    if engine not in ENGINES:
        raise CreateError("Choose an engine.")
    key = key_for(engine)
    if not key:
        raise CreateError(f"Add your {ENGINES[engine]['company']} key first.")
    images = [(m, b) for m, b in images if m in ("image/jpeg", "image/png", "image/webp")][:MAX_REFS]
    if not images:
        raise CreateError("Choose at least one reference.")
    shape = shape if shape in SIZES else "1:1"
    count = max(1, min(4, int(count)))

    def one(_):
        try:
            return RUN[engine](key, prompt, images, shape, final), None
        except CreateError as e:
            return [], str(e)
    with ThreadPoolExecutor(count) as ex:
        done = list(ex.map(one, range(count)))
    made = [base64.b64decode(b) for got, _ in done for b in got]
    errors = [e for _, e in done if e]
    if not made:
        raise CreateError(errors[0])

    name = ENGINES[engine]["name"]
    title = (make.strip().split("\n")[0] or kind or "Untitled")[:90]
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:40] or "creation"
    batch = time.strftime("%Y-%m-%d-%H%M%S-") + os.urandom(2).hex() + "-" + slug  # two runs in one second stay apart
    bdir = Path(vault) / "_inbox" / "creations" / batch
    bdir.mkdir(parents=True)
    items = []
    for i, raw in enumerate(made, 1):
        ext = "png" if raw[:4] == b"\x89PNG" else "webp" if raw[8:12] == b"WEBP" else "jpg"
        (bdir / f"{i:02d}.{ext}").write_bytes(raw)
        items.append({"id": i, "file": f"{i:02d}.{ext}", "title": title, "year": int(time.strftime("%Y")),
                      "tags": ["generated", re.sub(r"[^a-z0-9]+", "-", kind.lower()).strip("-") or "creation"],
                      "page_url": "", "source_url": "", "license": "generated", "artist": name,
                      "query": "", "notes": "", "prompt": prompt, "engine": engine, "made_from": list(made_from),
                      "status": "pending"})
    (bdir / "items.json").write_text(json.dumps({"collection": "creations", "batch": batch, "source": engine, "items": items},
                                                indent=2, ensure_ascii=False))
    return {"batch": f"creations/{batch}", "failed": errors,
            "items": [{"id": i["id"], "file": f"_inbox/creations/{batch}/{i['file']}", "title": title} for i in items]}


def origin_of(vault, file):
    """Prompt and references behind a kept creation."""
    m = re.fullmatch(r"collections/([a-z0-9-]+)/([^/]+)", file or "")
    p = Path(vault) / "collections" / (m[1] if m else "") / "items.json"
    if m and p.exists():
        for e in json.loads(p.read_text()):
            if e["file"] == m[2]:
                return {"prompt": e.get("prompt", ""), "made_from": e.get("made_from", [])}
    return {"prompt": "", "made_from": []}
