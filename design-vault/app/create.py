"""Make new images and videos from references in the vault.

Sends your brief and the chosen reference pictures to the engine you pick, and stages what
comes back in the Inbox with its prompt and the references it was made from. API keys are
kept in ~/.config/design-vault/keys.json, outside the repo, and are never sent to the page.

Everything runs as a job the page checks on. Video takes minutes, so its requests are also
noted in ~/.config/design-vault/pending and picked up again if the app was closed meanwhile.
"""
import base64
import http.client
import json
import os
import re
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

KEYS = Path.home() / ".config" / "design-vault" / "keys.json"
GOOGLE = "https://generativelanguage.googleapis.com/v1beta/"
# key: whose API key it uses. rate: dollars per second of video, (draft, final), as listed January 2027
ENGINES = {
    "gemini": {"name": "Nano Banana 3", "company": "Google", "key": "gemini", "mode": "image", "max_refs": 10,
               "url": GOOGLE + "interactions"},
    "openai": {"name": "GPT Image 2.6", "company": "OpenAI", "key": "openai", "mode": "image", "max_refs": 10,
               "url": "https://api.openai.com/v1/images/edits"},
    "omni": {"name": "Gemini Omni Flash", "company": "Google", "key": "gemini", "mode": "video", "max_refs": 6,
             "url": GOOGLE + "interactions", "shapes": ["16:9", "9:16"], "rate": (0.07, 0.105)},
    "seedance": {"name": "Seedance 2.6 Flash", "company": "fal", "key": "fal", "mode": "video", "max_refs": 10,
                 "url": "https://queue.fal.run/bytedance/seedance-2.6/flash/reference-to-video",
                 "shapes": ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"], "rate": (0.205, 0.41)},
}
ACCOUNTS = {"gemini": ("GEMINI_API_KEY", "https://aistudio.google.com/apikey"),
            "openai": ("OPENAI_API_KEY", "https://platform.openai.com/api-keys"),
            "fal": ("FAL_KEY", "https://fal.ai/dashboard/keys")}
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
VIDEO_KINDS = {
    "App in motion": ("9:16", "one mobile app interface in use, filling the frame with no phone and no hands. Smooth, purposeful transitions between states, as a product designer would prototype them. Interface text is real and readable"),
    "Logo animation": ("16:9", "one logo mark animating on a plain background. It builds with one clear idea, then resolves and holds still on the finished mark"),
    "Poster in motion": ("9:16", "a poster that moves. One continuous shot, locked camera, the layout stays in place and the type stays readable while one or two elements move"),
    "Title sequence": ("16:9", "the opening title sequence of a film, with a few cuts that share one visual idea"),
    "Product shot": ("16:9", "a studio product film. One continuous shot, slow deliberate camera move, controlled light"),
    "Social clip": ("9:16", "a short clip for social media that is clear in its first second"),
    "Loop": ("16:9", "a seamless loop. One continuous shot that ends on exactly the frame it began on"),
    "Something else": ("16:9", ""),
}
SECONDS = [4, 6, 8, 10, 15]
SIZES = {"1:1": ("1024x1024", "2048x2048"), "2:3": ("1024x1536", "1536x2304"), "3:2": ("1536x1024", "2304x1536"),
         "4:5": ("1024x1280", "1536x1920"), "16:9": ("1536x864", "2048x1152"), "9:16": ("864x1536", "1152x2048")}
BORROW = {"color": "the color palette and how color is distributed", "type": "the typographic voice: weight, width, spacing and scale",
          "layout": "the composition, grid and use of empty space", "mood": "the mood, light, texture and level of finish"}


class CreateError(Exception):
    def __init__(self, text, later=False):
        super().__init__(text)
        self.later = later  # worth asking again: the engine was busy or out of reach


# ---------- keys ----------
def _keys():
    try:
        return json.loads(KEYS.read_text())
    except (OSError, ValueError):
        return {}


def key_for(engine):
    account = ENGINES[engine]["key"]
    return _keys().get(account) or os.environ.get(ACCOUNTS[account][0], "")


def save_key(engine, key):
    if engine not in ENGINES:
        raise CreateError("Unknown engine.")
    keys = _keys()
    key = key.strip()
    if key and not re.fullmatch(r"[\x21-\x7e]{16,400}", key):
        raise CreateError("That doesn't look like an API key.")
    keys.pop(ENGINES[engine]["key"], None)
    if key:
        keys[ENGINES[engine]["key"]] = key
    _write_private(KEYS, keys)


def _write_private(path, data):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    tmp = path.with_suffix(".tmp")
    tmp.unlink(missing_ok=True)
    with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as f:
        json.dump(data, f)
    os.replace(tmp, path)


def options():
    return {"engines": [{"id": k, "name": e["name"], "company": e["company"], "get_key": ACCOUNTS[e["key"]][1],
                         "mode": e["mode"], "max_refs": e["max_refs"], "shapes": e.get("shapes", list(SIZES)),
                         "rate": e.get("rate"), "edits": k == "omni", "ready": bool(key_for(k))} for k, e in ENGINES.items()],
            "kinds": {"image": {k: v[0] for k, v in KINDS.items()}, "video": {k: v[0] for k, v in VIDEO_KINDS.items()}},
            "seconds": SECONDS, "running": sum(j["state"] == "working" for j in list(JOBS.values()))}


# ---------- brief ----------
def brief(make, kind="Something else", borrow=("color", "type", "layout", "mood"), refs=(), video=False, editing=False):
    """The instructions sent along with the pictures. refs: vault items (title, tags, notes).
    editing: changing a video the engine still remembers, where short instructions work best."""
    make = make.strip()
    if editing:
        return "\n".join(x for x in (make, "Keep everything else the same.",
                                     "The attached images show the style to move toward." if refs else "") if x)
    what = (VIDEO_KINDS if video else KINDS).get(kind, ("", ""))[1]
    start = "Make a video" if video else "Design"
    lines = [f"{start}: {what}." if what and video else f"{start} {what}." if what else f"{start} of something new." if video else "Design something new.",
             f"The brief: {make}" if make else ""]
    take = [BORROW[b] for b in borrow if b in BORROW]
    redo = bool(refs) and bool(refs[0].get("generated"))
    n = len(refs) - redo
    if redo and video and not refs[0].get("frame"):
        lines.append("The first attached image is my own design. Bring it to life: open on it exactly as it is, keep its layout, type and colors, and move only what would naturally move.")
    elif redo:
        lines.append(f"The first attached image is {'a frame from ' if video else ''}my last version. Keep its idea and change only what the brief asks for.")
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
    if video:
        lines.append("Any text stays sharp and keeps its spelling throughout. Sound fits the scene. No dialogue or voice-over unless the brief asks for it.")
    return "\n".join(x for x in lines if x)


# ---------- engines ----------
def _explain(status, code, msg):
    """An engine's error as one plain sentence."""
    both = f"{code} {msg}".lower()
    if status == 429 or re.search(r"billing|balance|quota|resource_exhausted", both):
        return CreateError(f"The account is out of credit or over its limit. {msg[:200]}", later=status == 429)
    if status in (401, 403) or "api key" in both:
        return CreateError(f"The key was not accepted. {msg[:200]}")
    if re.search(r"moderation|content_policy|safety|prohibited", both):
        return CreateError("The engine refused this request under its content rules. Try other references or wording.")
    return CreateError(f"The engine returned an error ({status or code}). {msg[:300]}", later=status in (408, 500, 502, 503, 504))


def _open(url, headers=None, body=None, method=None):
    """Raw bytes back. Headers carry the key, so they are never passed along on a redirect."""
    req = urllib.request.Request(url, data=None if body is None else json.dumps(body).encode(), method=method)
    for k, v in {**({} if body is None else {"Content-Type": "application/json"}), **(headers or {})}.items():
        req.add_unredirected_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=280) as r:
            return r.read()
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")
        msg, code = raw[:200], ""
        try:
            d = json.loads(raw)
            d = d[0] if isinstance(d, list) else d
            err = d.get("error") or d.get("detail") or ""
            err = err[0] if isinstance(err, list) and err else err
            if isinstance(err, dict):
                msg, code = err.get("message") or err.get("msg") or "", str(err.get("code") or err.get("type") or "")
            else:
                msg = str(err)
        except (ValueError, AttributeError, IndexError):
            pass
        raise _explain(e.code, code, msg)
    except (OSError, http.client.HTTPException) as e:
        if "CERTIFICATE_VERIFY_FAILED" in str(e):
            raise CreateError("This Mac's Python can't verify secure connections. Run “Install Certificates” in the Python folder in Applications.")
        raise CreateError(f"Couldn't reach the engine. {getattr(e, 'reason', e)}", later=True)


def _json(*a, **k):
    try:
        return json.loads(_open(*a, **k))
    except ValueError:
        raise CreateError("The engine's answer could not be read.", later=True)


def _gemini(key, prompt, images, shape, final):
    d = _json(ENGINES["gemini"]["url"], {"x-goog-api-key": key, "Api-Revision": "2026-05-20"}, {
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
    d = _json(ENGINES["openai"]["url"], {"Authorization": f"Bearer {key}"}, {
        "model": "gpt-image-2.6-sunburst" if final else "gpt-image-2.6-flare", "prompt": prompt, "n": 1, "store": False,
        "images": [{"image_url": f"data:{m};base64,{b}"} for m, b in images],
        "size": SIZES[shape][1 if final else 0], "quality": "high" if final else "medium", "output_format": "jpeg"})
    out = [x["b64_json"] for x in d.get("data", []) if x.get("b64_json")]
    if not out:
        raise CreateError("The engine sent no image back.")
    return out


RUN = {"gemini": _gemini, "openai": _openai}


# Video engines answer in two steps: send() returns a ticket, fetch(ticket) returns None while
# it is still being made, then (video bytes, id to keep editing from).
def _google(key):
    return {"x-goog-api-key": key, "Api-Revision": "2026-05-20"}


def _omni_send(key, prompt, images, shape, secs, final, edit):
    how = {"type": "video", "resolution": "1080p" if final else "720p"}
    body = {"model": "gemini-omni-1.2-flash", "background": True, "store": True,
            "input": [{"type": "image", "mime_type": m, "data": b} for m, b in images] + [{"type": "text", "text": prompt}]}
    if edit:
        body["previous_interaction_id"] = edit  # length and shape follow the video being changed
    else:
        how.update(duration=f"{secs}s", aspect_ratio=shape)
    d = _json(ENGINES["omni"]["url"], _google(key), {**body, "response_format": how})
    if not re.fullmatch(r"[\w.-]{1,300}", str(d.get("id", ""))):
        raise CreateError("The engine did not confirm the request.")
    return {"id": d["id"]}


def _omni_fetch(key, ticket):
    d = _json(f"{ENGINES['omni']['url']}/{ticket['id']}", _google(key))
    if d.get("status") in ("in_progress", "queued"):
        return None
    parts = [c for s in d.get("steps", []) if s.get("type") == "model_output" for c in s.get("content", [])]
    for c in reversed(parts):
        if c.get("type") == "video" and c.get("data"):
            return base64.b64decode(c["data"]), ticket["id"]
        if c.get("type") == "video" and str(c.get("uri", "")).startswith(GOOGLE):
            return _open(c["uri"], _google(key)), ticket["id"]
    errors = d.get("errors") or d.get("error") or []
    e = errors[0] if isinstance(errors, list) and errors else errors
    if isinstance(e, dict) and e:
        raise _explain(0, str(e.get("code") or e.get("status") or ""), str(e.get("message", "")))
    said = " ".join(c.get("text", "") for c in parts if c.get("type") == "text").strip()
    raise CreateError("The engine sent no video back. " + (said[:300] or "Try different wording or other references."))


def _seedance_send(key, prompt, images, shape, secs, final, edit):
    names = ", ".join(f"@Image{i}" for i in range(1, len(images) + 1))
    d = _json(ENGINES["seedance"]["url"], {"Authorization": f"Key {key}"}, {
        "prompt": f"{prompt}\nAttached images, in order: {names}.", "task": "reference",
        "image_urls": [f"data:{m};base64,{b}" for m, b in images],
        "resolution": "1080p" if final else "720p", "duration": str(secs), "aspect_ratio": shape})
    home = ENGINES["seedance"]["url"].split("/bytedance/")[0] + "/"
    if not all(str(d.get(k, "")).startswith(home) for k in ("status_url", "response_url")):
        raise CreateError("The engine did not confirm the request.")
    return {"status_url": d["status_url"], "response_url": d["response_url"]}


def _seedance_fetch(key, ticket):
    auth = {"Authorization": f"Key {key}"}
    d = _json(ticket["status_url"], auth)
    if d.get("status") in ("IN_QUEUE", "IN_PROGRESS"):
        return None
    if d.get("error"):
        raise _explain(0, str(d.get("error_type", "")), str(d["error"]))
    url = str((_json(ticket["response_url"], auth).get("video") or {}).get("url", ""))
    if not url.startswith(SAFE):
        raise CreateError("The engine sent no video back.")
    return _open(url), ""


SAFE = "https://"
SEND = {"omni": (_omni_send, _omni_fetch), "seedance": (_seedance_send, _seedance_fetch)}


# ---------- jobs ----------
JOBS = {}        # id -> {state, hold, ...result}; hold: closing the app now would lose something paid for
CHECK_EVERY = 5
GIVE_UP = 30 * 60


def job(jid):
    j = JOBS.get(jid)
    if not j:
        return {"ok": False, "state": "gone", "log": "Design Vault was restarted while this was being made. If it finished, it is in your Inbox."}
    return {"ok": j["state"] != "failed", **{k: v for k, v in j.items() if k != "hold"}}


def busy():
    return any(j["hold"] for j in list(JOBS.values()))


def _job(jid, work):
    j = JOBS[jid] = {"state": "working", "hold": True}

    def run():
        try:
            j.update(work(j), state="done")
        except CreateError as e:
            j.update(state="failed", log=str(e))
        except Exception as e:
            j.update(state="failed", log=f"Something went wrong while saving this: {e}")
        finally:
            j["hold"] = False
    threading.Thread(target=run, daemon=True).start()
    return jid


def start(vault, engine, prompt, images, shape="", count=1, final=False, make="", kind="", made_from=(), seconds=8, edit=""):
    """Check the request and begin. -> job id. images: [(mime, base64)]."""
    if engine not in ENGINES:
        raise CreateError("Choose an engine.")
    e, key = ENGINES[engine], key_for(engine)
    if not key:
        raise CreateError(f"Add your {e['company']} key first.")
    edit = edit if engine == "omni" and re.fullmatch(r"[\w.-]{1,300}", edit or "") else ""
    images = [(m, b) for m, b in images if m in ("image/jpeg", "image/png", "image/webp")][:e["max_refs"]]
    if not images and not edit:
        raise CreateError("Choose at least one reference.")
    if not prompt.strip():
        raise CreateError("Say what you are making first.")
    shapes = e.get("shapes", list(SIZES))
    shape = shape if shape in shapes else shapes[0]
    count = max(1, min(4, int(count)))
    jid = time.strftime("%Y%m%d-%H%M%S-") + os.urandom(4).hex()
    rec = {"vault": str(Path(vault).resolve()), "engine": engine, "prompt": prompt, "make": make, "kind": kind, "made_from": list(made_from)}
    if e["mode"] == "image":
        return _job(jid, lambda j: _images(rec, key, images, shape, count, final))
    seconds = int(seconds) if int(seconds) in SECONDS else 8
    return _job(jid, lambda j: _video(j, jid, rec, key, (prompt, images, shape, seconds, final, edit), count))


def _side_by_side(count, ask):
    """-> (answers, error texts)"""
    def one(_):
        try:
            return ask(), None
        except CreateError as e:
            return None, str(e)
    with ThreadPoolExecutor(count) as ex:
        done = list(ex.map(one, range(count)))
    return [a for a, err in done if err is None], [err for _, err in done if err]


def _images(rec, key, images, shape, count, final):
    got, errors = _side_by_side(count, lambda: RUN[rec["engine"]](key, rec["prompt"], images, shape, final))
    if not got:
        raise CreateError(errors[0])
    return _stage(rec, [(base64.b64decode(b), "") for g in got for b in g], errors)


def _video(j, jid, rec, key, ask, count):
    note = KEYS.parent / "pending" / f"{jid}.json"
    tickets, lock = [], threading.Lock()

    def send():
        t = SEND[rec["engine"]][0](key, *ask)
        with lock:  # noted the moment the engine accepts it
            tickets.append(t)
            _write_private(note, {**rec, "tickets": tickets})
    _, errors = _side_by_side(count, send)
    if not tickets:
        raise CreateError(errors[0])
    j["hold"] = False
    return _collect(note, rec, key, tickets, errors)


def _collect(note, rec, key, tickets, errors=()):
    """Wait for the videos, stage them, and only then forget the request."""
    made, errors, left, end, why = [], list(errors), list(tickets), time.time() + GIVE_UP, ""
    while left:
        for t in list(left):
            try:
                got = SEND[rec["engine"]][1](key, t)
            except CreateError as e:
                if e.later:
                    why = str(e)
                    continue
                errors.append(str(e))
                left.remove(t)
                continue
            if got and got[0][4:8] != b"ftyp":
                errors.append("The engine sent back something that isn't a video.")
                left.remove(t)
            elif got:
                made.append(got)
                left.remove(t)
        if left and time.time() > end:
            errors.append("Still not ready after half an hour. Design Vault will look again next time it opens. " + why)
            break
        if left:
            time.sleep(CHECK_EVERY)
    result = _stage(rec, made, errors) if made else None
    if left:
        _write_private(note, {**rec, "tickets": left})
    else:
        note.unlink(missing_ok=True)
    if not result:
        raise CreateError(errors[0])
    return result


def resume(vault):
    """Pick up videos that were still being made when the app was closed."""
    for note in sorted((KEYS.parent / "pending").glob("*.json")):
        try:
            rec = json.loads(note.read_text())
            tickets, key = rec.pop("tickets"), key_for(rec["engine"])
            mine = rec["vault"] == str(Path(vault).resolve())
        except (OSError, ValueError, KeyError):
            continue
        if time.time() - note.stat().st_mtime > 7 * 86400:
            note.unlink(missing_ok=True)
        elif mine and key:
            _job(note.stem, lambda j, a=(note, rec, key, tickets): (j.update(hold=False), _collect(*a))[1])


def _stage(rec, made, errors):
    """made: [(bytes, edit id)] -> Inbox batch. -> {batch, items, failed}"""
    engine, kind, video = rec["engine"], rec["kind"], ENGINES[rec["engine"]]["mode"] == "video"
    title = (rec["make"].strip().split("\n")[0] or kind or "Untitled")[:90]
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:40] or "creation"
    batch = time.strftime("%Y-%m-%d-%H%M%S-") + os.urandom(2).hex() + "-" + slug  # two runs in one second stay apart
    bdir = Path(rec["vault"]) / "_inbox" / "creations" / batch
    bdir.mkdir(parents=True)
    items = []
    for i, (raw, _) in enumerate(made, 1):
        ext = "mp4" if video else "png" if raw[:4] == b"\x89PNG" else "webp" if raw[8:12] == b"WEBP" else "jpg"
        (bdir / f"{i:02d}.{ext}").write_bytes(raw)
        tag = re.sub(r"[^a-z0-9]+", "-", kind.lower()).strip("-") or "creation"
        items.append({"id": i, "file": f"{i:02d}.{ext}", "title": title, "year": int(time.strftime("%Y")),
                      "tags": ["generated", *(["motion"] if video else []), tag],
                      "page_url": "", "source_url": "", "license": "generated", "artist": ENGINES[engine]["name"],
                      "query": "", "notes": "", "prompt": rec["prompt"], "engine": engine, "made_from": rec["made_from"],
                      "status": "pending"})
    (bdir / "items.json").write_text(json.dumps({"collection": "creations", "batch": batch, "source": engine, "items": items},
                                                indent=2, ensure_ascii=False))
    return {"batch": f"creations/{batch}", "failed": errors,
            "items": [{"id": i["id"], "file": f"_inbox/creations/{batch}/{i['file']}", "title": title, "edit": e}
                      for i, (_, e) in zip(items, made)]}


def origin_of(vault, file):
    """Prompt and references behind a kept creation."""
    m = re.fullmatch(r"collections/([a-z0-9-]+)/([^/]+)", file or "")
    p = Path(vault) / "collections" / (m[1] if m else "") / "items.json"
    if m and p.exists():
        for e in json.loads(p.read_text()):
            if e["file"] == m[2]:
                return {"prompt": e.get("prompt", ""), "made_from": e.get("made_from", [])}
    return {"prompt": "", "made_from": []}
