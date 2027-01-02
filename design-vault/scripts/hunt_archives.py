#!/usr/bin/env python3
"""Hunt design archives and stage the picks in the Inbox, with designer and year attached.

Three steps, so weak candidates never reach the Inbox:
  gather   read a plan, download candidates into a work folder outside the vault
  sheets   numbered contact sheets of the candidates, to look through and choose from
  stage    copy the chosen numbers into _inbox/<collection>/<batch>/ for review in the app

A plan is JSON: {"collection": "logos", "batch": "modernist-marks", "tags": ["logo"],
                 "from": [{"source": "logobook", "query": "paul-rand", "count": 8, "tags": ["modernist"]}]}
Sources
  beste        100 Beste Plakate, query = year (2025); "country": "CH" puts those first
  logobook     query = designer slug (wim-crouwel)
  posteritati  film posters, query = "168/saul-bass" or "poster-country/poland"
  vam          V&A collection search, query = words; extra API filters go in "filters"
  commons      Wikimedia Commons, query = "Category:Name" or search words
  articles     long photo articles on a WordPress site; picture search keeps the one shot per article that matches "look_for"
  banknotenews high-resolution banknote scans, query = a country
  kodi         TV skins, query = release names, newest first, e.g. "omega nexus leia"
  wordpress    a WordPress site with an open picture library, query = its address, e.g. www.teletextart.com

Example
    python3 hunt_archives.py gather plan.json /tmp/work
    python3 hunt_archives.py sheets /tmp/work
    python3 hunt_archives.py stage /tmp/work 1-20,24,31
Needs pillow and numpy; logobook also needs playwright (its marks are SVG).
"""
import html
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path
from threading import Lock

from hunt_commons import UA, slugify, strip_tags

VAULT = Path(__file__).resolve().parent.parent
LONG_SIDE = 1400
GAPS = {"commons.wikimedia.org": 5, "upload.wikimedia.org": 1.2, "thumb.wikimedia.org": 1.2}  # Wikimedia asks for a slow, single queue
_last, _locks, _guard = {}, {}, Lock()


def get(url, tries=8):
    """One polite request. Hosts in GAPS get strictly one at a time, retries included, so lookups never compete."""
    host = urllib.parse.urlparse(url).netloc
    with _guard:
        lock = _locks.setdefault(host, Lock())

    def wait():
        time.sleep(max(0, _last.get(host, 0) + GAPS.get(host, 0.25) - time.time()))
        _last[host] = time.time()

    def ask():
        req = urllib.request.Request(urllib.parse.quote(url, safe="%/:=&?~#+!$,;'@()*[]"), headers={"User-Agent": UA})
        for k in range(tries):
            if host in GAPS:
                wait()
            else:
                with lock:
                    wait()
            try:
                with urllib.request.urlopen(req, timeout=40) as r:
                    return r.read()
            except urllib.error.HTTPError as e:
                if e.code not in (429, 500, 502, 503) or k == tries - 1:
                    raise
                time.sleep(min(120, int(e.headers.get("Retry-After") or 0) or 10 * (k + 1)) + 2)
            except OSError:
                if k == tries - 1:
                    raise
                time.sleep(3)
    if host in GAPS:
        with lock:
            return ask()
    return ask()


def text(url):
    return get(url).decode("utf-8", "replace")


def year_in(s):
    m = re.search(r"(?<!\d)(1[5-9]\d\d|20[0-3]\d)(?!\d)", str(s or ""))
    return int(m[1]) if m else None


def clean(s):
    return re.sub(r"\s+", " ", html.unescape(strip_tags(s))).strip()


# ---------- sources: each yields {title, year, artist, tags, page_url, image, license} ----------
def beste(q):
    page = re.sub(r"\s+", " ", text(f"https://100-beste-plakate.de/plakate/filter/jahr:{q['query']}/"))
    out = []
    for art in re.findall(r'(?s)<article class="Post PostPosters.*?</article>', page):
        img = re.search(r'data-srcset="([^"]+)"', art)
        if not img:
            continue
        sizes = sorted((int(w), u) for u, w in re.findall(r"(https?://[^\s,]+) (\d+)w", img[1]))
        field = lambda n: clean((re.search(rf'(?s)PostPosters-{n}"?>(.*?)</', art) or ["", ""])[1])
        out.append({"title": field("title"), "year": year_in(field("year")) or int(q["query"]), "artist": field("names"),
                    "tags": ["typography", "swiss-design" if field("country") == "CH" else "german" if field("country") == "DE" else "austrian"],
                    "page_url": re.search(r"href=\"?([^\s>\"]+)", art)[1], "image": next((u for w, u in sizes if w >= 1000), sizes[-1][1]),
                    "country": field("country")})
    first = q.get("country")
    return sorted(out, key=lambda x: x["country"] != first) if first else out


def logobook(q):
    page = text(f"https://logobook.com/designer/{q['query']}/")
    page = page[page.find("<h1"):]
    who = q["query"].replace("-", " ").title()
    for url, svg, name in list(re.findall(r'(?s)href="(https://logobook\.com/logo/[^"]+)" class="logo-block.*?<img[^>]+src="([^"]+)".*?<h2>(.*?)</h2>', page))[:q["count"]]:
        d = text(url)
        links = lambda kind: [clean(x) for x in re.findall(rf'href="https://logobook\.com/{kind}/[^"]*">(.*?)</a>', d[d.find("single-logo-details"):])]
        yield {"title": clean(name), "year": year_in(" ".join(links("created"))), "artist": ", ".join(dict.fromkeys(links("designer"))) or who,
               "tags": list(dict.fromkeys(slugify(t) for t in ["logo", "mark", *links("country")[:1], *links("business")[:1], *links("shape")[:2], *links("letter")[:1], *links("nature")[:1]])),
               "page_url": url, "image": svg}


def posteritati(q):
    path = q["query"] if "poster-country" in q["query"] else f"artist/{q['query']}"
    page = html.unescape(text(f"https://posteritati.com/{path}?sort=popularity"))
    seen = set()
    for m in re.finditer(r'\{"id":\d+,"is_in_stock"', page):
        try:
            p = json.JSONDecoder().raw_decode(page[m.start():])[0]
        except ValueError:
            continue
        if p["film_title"] in seen or "poster" not in p["name"].lower():
            continue
        seen.add(p["film_title"])
        about = p.get("auto_description") or ""
        by, of = re.search(r"poster by (.+?) for the", about), re.search(r"directed by (.+?)(?: with |\. )", about)
        yield {"title": p["film_title"], "year": year_in(p["date_string"]), "artist": by[1] if by else "",
               "tags": ["film-poster", slugify(p["country_name"] or "")] + ([slugify(of[1].split(" / ")[0])] if of else []),
               "page_url": "https://posteritati.com" + p["url"], "image": p["image"]}


def vam(q):
    args = {"q": q["query"], "images_exist": 1, "page_size": min(100, q["count"] * 2), **q.get("filters", {})}
    for r in json.loads(get("https://api.vam.ac.uk/v2/objects/search?" + urllib.parse.urlencode(args)))["records"]:
        if not r.get("_primaryImageId"):
            continue
        who = re.sub(r"^([^,]+), (.+)$", r"\2 \1", (r["_primaryMaker"] or {}).get("name", "") or "")
        place = slugify(r.get("_primaryPlace") or "")
        yield {"title": r["_primaryTitle"] or f"{r['objectType']}{' by ' + who if who else ''}", "year": year_in(r["_primaryDate"]), "artist": who,
               "tags": [place] if place else [], "page_url": f"https://collections.vam.ac.uk/item/{r['systemNumber']}/",
               "image": f"https://framemark.vam.ac.uk/collections/{r['_primaryImageId']}/full/!{LONG_SIDE},{LONG_SIDE}/0/default.jpg",
               "license": "© Victoria and Albert Museum, London (personal reference)"}


def commons(q):
    args = {"action": "query", "format": "json", "formatversion": 2, "prop": "imageinfo", "iiprop": "url|extmetadata|size|mime", "iiurlwidth": 960}
    n = min(200, q["count"])
    if q["query"].startswith("Category:"):
        args.update(generator="categorymembers", gcmtitle=q["query"], gcmtype="file", gcmlimit=50)
    else:
        args.update(generator="search", gsrsearch="filetype:bitmap|drawing " + q["query"], gsrnamespace=6, gsrlimit=n)
    pages, more = [], {}
    for k in range(8):
        said = json.loads(get("https://commons.wikimedia.org/w/api.php?" + urllib.parse.urlencode({**args, **more})))
        if "error" in said:
            time.sleep(20)  # it answers "too busy" with a 200
            continue
        pages += said.get("query", {}).get("pages", [])
        more = said.get("continue")
        if not more or "gcmcontinue" not in more or len(pages) >= 1.5 * q["count"]:
            break
    pages.sort(key=lambda p: p.get("index", 0))
    if q["query"].startswith("Category:"):  # alphabetical, so take from all along the list rather than the first brand in it
        step = max(1, len(pages) // q["count"])
        pages = [p for i in range(step) for p in pages[i::step]]
    for p in pages:
        i = (p.get("imageinfo") or [{}])[0]
        if not str(i.get("mime", "")).startswith("image/") or (i["mime"] != "image/svg+xml" and max(i["width"], i["height"]) < q.get("min", 700)):
            continue
        meta = {k: clean(str(v.get("value", ""))) for k, v in i.get("extmetadata", {}).items()}
        name = re.sub(r"\.\w{3,4}$", "", p["title"][5:]).replace("_", " ")
        title = meta.get("ObjectName") or name
        # photos carry the day they were taken, which says nothing about the design, so only trust years in the name
        when = year_in(name) or year_in(title) or (year_in(meta.get("DateTimeOriginal")) if q.get("trust_date") else None)
        yield {"title": (name if len(title) > 120 or "label QS" in title else title)[:140], "year": when, "artist": meta.get("Artist", "")[:120], "tags": [],
               "page_url": i["descriptionurl"], "image": i.get("thumburl") or i["url"], "original": i["url"], "license": meta.get("LicenseShortName") or "unknown"}


def wordpress(q):
    """A WordPress site that leaves its picture library open. query = the site, "search" = words in the picture's name.
    With "search" it takes one picture per article, and a year only when the article names one or is about a current release."""
    api, find = f"https://{q['query']}/wp-json/wp/v2/", q.get("search", "")
    page = lambda what, **more: json.loads(get(f"{api}{what}?" + urllib.parse.urlencode(more)))
    media, n = [], 1
    while n <= (1 if find else 10):
        got = page("media", _fields="id,title,source_url,date,post,media_type,media_details", per_page=60 if find else 100, page=n, **({"search": find} if find else {}))
        media, n = media + got, n + 1
        if len(got) < 100:
            break
    media = [m for m in media if m.get("media_type") == "image" and not re.search("tile|banner|logo|_wide", m["source_url"])]
    if find:  # the site also matches words in captions, so the name itself has to agree
        words = [w for w in find.lower().replace("-", " ").split() if w not in ("dial", "watch")]
        media = [m for m in media if all(w in re.sub(r"[-_]+", " ", (m["title"]["rendered"] + " " + m["source_url"].rsplit("/", 1)[-1]).lower()) for w in words)]
        media = list({m.get("post"): m for m in reversed(media) if m.get("post")}.values())
    step = max(1, len(media) // q["count"])
    media = [m for i in range(step) for m in media[i::step]][:q["count"]]
    ids = ",".join(str(m["post"]) for m in media if m.get("post"))
    posts = {x["id"]: clean(x["title"]["rendered"]) for x in page("posts", _fields="id,title", per_page=100, include=ids)} if ids else {}
    for m in media:
        name, article = clean(m["title"]["rendered"]), posts.get(m.get("post"), "")
        old = re.search(r"(?i)vintage|histor|collect|guide|story|icon|best|top \d|evolution|19\d0s|week|auction|speedy tuesday|#tbt|predict|oddit|interview|favorites|\?|reasons|picks|back in|origin|years of|our ", article)
        if find:  # an opinion piece says little about its picture, so then the file's own name is the better title
            plain = re.sub(r"(?i)[-_]+|\b\d+x\d+\b|\bscaled\b|\be\d{9,}\b|\b(hands on|review|live pics?|img|hero)\b", " ", m["source_url"].rsplit("/", 1)[-1].rsplit(".", 1)[0])
            plain = re.sub(r"\s+(\d{1,2})?$", "", re.sub(r"\s+", " ", plain)).strip()
            named = all(w in article.lower() for w in words[:1])
            name = article if named and not old or len(plain) < 12 or not words[0] in plain.lower() else plain[:1].upper() + plain[1:]
        yield {"title": (name)[:140], "artist": "" if find else article.title(), "tags": [],
               "year": (None if old else year_in(m["date"])) if find else year_in(m["date"]),
               "page_url": f"https://{q['query']}/?attachment_id={m['id']}", "image": urllib.parse.urljoin(api, m["source_url"])}


def banknotenews(q):
    """Scans named like Norway_NB_100_kroner_2016.00.00_B657a_..._f.jpg. query = a country, "sides" = "f", "r" or "fr"."""
    args = {"rest_route": "/wp/v2/media", "_fields": "id,source_url,media_details", "per_page": 100, "search": q["query"]}
    media = json.loads(get("https://banknotenews.com/?" + urllib.parse.urlencode(args)))
    groups = {}
    for m in media:
        name = m["source_url"].rsplit("/", 1)[-1]
        hit = re.match(r"(?i)([a-z_.'-]+?)_[A-Z]{2,6}_([\d.,]+)_([a-z_' -]+?)_((?:19|20)\d\d)\.\d\d\.\d\d_.*_([fr])(?:-\d+)?\.jpe?g$", name)
        if not hit or (m.get("media_details") or {}).get("width", 0) < 1000 or q["query"].lower().replace(" ", "_") not in hit[1].lower():
            continue
        groups.setdefault((hit[2], hit[3].lower()), {}).setdefault(int(hit[4]), {})[hit[5].lower()] = (m, hit)
    newest = [years[max(years)] for years in groups.values()]  # one printing of each value is enough
    for sides in newest:
        for side in q.get("sides", "f"):
            if side in sides:
                m, hit = sides[side]
                land = hit[1].replace("_", " ").title()
                yield {"title": f"{land} {hit[2]} {hit[3].replace('_', ' ')}{' (back)' if side == 'r' else ''}", "year": int(hit[4]), "artist": "",
                       "tags": ["banknote", slugify(land), "front" if side == "f" else "back"], "page_url": f"https://banknotenews.com/?attachment_id={m['id']}", "image": m["source_url"]}


_seer = None


def seer(wanted, others):
    """A function that says how much a picture looks like `wanted` rather than `others`, 0 to 1 (the vault's own picture search)."""
    global _seer
    import numpy as np
    import onnxruntime as ort
    from index import MODEL_URL, tensor
    from tokenizers import Tokenizer
    home = Path.home() / ".cache" / "design-vault"
    home.mkdir(parents=True, exist_ok=True)
    top = MODEL_URL.split("/onnx/")[0]
    for name, url in (("vision_model.onnx", MODEL_URL), ("text_model.onnx", f"{top}/onnx/text_model.onnx"), ("tokenizer.json", f"{top}/tokenizer.json")):
        if not (home / name).exists():
            urllib.request.urlretrieve(url, home / (name + ".part"))
            (home / (name + ".part")).rename(home / name)
    unit = lambda v: v / np.linalg.norm(v, axis=-1, keepdims=True)
    tok = Tokenizer.from_file(str(home / "tokenizer.json"))
    tok = tok.compile() if hasattr(tok, "compile") else tok  # from version 1.0 on
    text_model = ort.InferenceSession(str(home / "text_model.onnx"), providers=["CPUExecutionProvider"])
    words = np.concatenate([unit(text_model.run(None, {"input_ids": np.array([tok.encode(t).ids], dtype="int64")})[0]) for t in (wanted, *others)])
    eyes = ort.InferenceSession(str(home / "vision_model.onnx"), providers=["CPUExecutionProvider"])

    def look(im):
        v = unit(eyes.run(None, {"pixel_values": tensor(im)[None].astype("float32")})[0])[0]
        p = np.exp(100 * (words @ v - (words @ v).max()))
        return float(p[0] / p.sum())
    return look


def articles(q):
    """Long picture articles on a WordPress site: keeps the one photo in each that looks most like "look_for".
    query = the site, "title" / "skip" = patterns the headline must and must not match, "pages" = how far back (100 per page)."""
    from PIL import Image
    api = f"https://{q['query']}/wp-json/wp/v2/posts?"
    look, posts = seer(q["look_for"], q["not"]), []
    for n in range(1, q.get("pages", 5) + 1):
        posts += json.loads(get(api + urllib.parse.urlencode({"per_page": 100, "page": n, "_fields": "id,title,link"})))
    posts = [p for p in posts if re.search(q.get("title", "."), clean(p["title"]["rendered"])) and not re.search(q.get("skip", "^$"), clean(p["title"]["rendered"]))]

    def best(p):
        try:
            body = json.loads(get(f"https://{q['query']}/wp-json/wp/v2/posts/{p['id']}?_fields=content"))["content"]["rendered"]
            top = (0, None)
            for u in dict.fromkeys(re.findall(r'<img[^>]*?src="([^"]+\.jpe?g)"', body)):
                if re.search("(?i)vintage-ad|brochure|engine", u):
                    continue
                im = Image.open(io.BytesIO(get(u))).convert("RGB")
                top = max(top, (look(im), u))
            return p, *top
        except Exception as e:
            print(f"  {p['id']}: {e!r}"[:120], file=sys.stderr)
            return p, 0, None
    with ThreadPoolExecutor(4) as ex:
        for p, sure, u in ex.map(best, posts[:q["count"]]):
            if sure > q.get("sure", 0.6):
                head = clean(p["title"]["rendered"])
                yield {"title": re.sub(r"^(For Sale|There.s|[^:]{5,40}): ?(An? |The )?", "", head)[:140], "year": year_in(head), "artist": "", "tags": [],
                       "page_url": p["link"], "image": re.sub(r"-\d+x\d+(\.\w+)$", r"\1", u)}


KODI = {"jarvis": 2016, "krypton": 2017, "leia": 2019, "matrix": 2021, "nexus": 2023, "omega": 2024, "piers": 2026}


def kodi(q):
    """Screenshots the makers of Kodi's TV skins publish. query = releases, newest first; "each" = how many per skin."""
    seen, base = set(), "https://mirrors.kodi.tv/addons/"
    for release in q["query"].split():
        for skin in re.findall(r'href="(skin\.[^"/]+)/"', text(f"{base}{release}/")):
            if skin in seen:
                continue
            for folder in (f"{base}{release}/{skin}/resources/", f"{base}{release}/{skin}/resources/screenshots/", f"{base}{release}/{skin}/"):
                try:
                    shots = re.findall(r'href="([^"/?]*(?:screen|shot)[^"/?]*\.(?:jpg|png))"', text(folder), re.I)
                except urllib.error.HTTPError:
                    continue
                if shots:
                    break
            else:
                continue
            seen.add(skin)
            name = skin[5:].replace(".", " ").title()
            for i, shot in enumerate(dict.fromkeys(shots).keys(), 1):
                if i > q.get("each", 5):
                    break
                yield {"title": f"{name} for Kodi, screen {i}", "year": KODI.get(release), "artist": "", "tags": [slugify(name)],
                       "page_url": folder + shot, "image": folder + shot}


SOURCES = {f.__name__: f for f in (beste, logobook, posteritati, vam, commons, wordpress, kodi, banknotenews, articles)}


# ---------- steps ----------
def trim(im):
    """Cut the black studio backdrop museums leave around a poster."""
    import numpy as np
    a = np.asarray(im.convert("L"))
    if np.median(np.concatenate([a[:4].ravel(), a[-4:].ravel(), a[:, :4].ravel(), a[:, -4:].ravel()])) > 40:
        return im  # a pale surround, so the dark part is the poster itself

    def span(bright):  # the longest bright run, so a colour chart lying beside the poster is left out
        runs, gap = [], max(2, len(bright) // 60)
        for i in np.where(bright)[0]:
            if runs and i - runs[-1][1] <= gap:
                runs[-1][1] = int(i)
            else:
                runs.append([int(i), int(i)])
        return max(runs, key=lambda r: r[1] - r[0]) if runs else None
    x, y = span(np.percentile(a, 75, axis=0) > 24), span(np.percentile(a, 75, axis=1) > 24)
    if not x or not y:
        return im
    box = (x[0], y[0], x[1] + 1, y[1] + 1)
    kept = (box[2] - box[0]) * (box[3] - box[1]) / (im.width * im.height)
    return im.crop(box) if 0.35 < kept < 0.995 else im


def dhash(im):
    import numpy as np
    a = np.asarray(im.convert("L").resize((9, 8)), dtype=int)
    return int("".join("1" if x else "0" for x in (a[:, 1:] > a[:, :-1]).flatten()), 2)


def library():
    """Hashes and source addresses already in the vault or waiting in the Inbox."""
    hashes, urls = [], set()
    for p in [*VAULT.glob("collections/*/items.json"), *VAULT.glob("_inbox/*/*/items.json")]:
        d = json.loads(p.read_text())
        for e in d if isinstance(d, list) else d["items"]:
            urls.add(e.get("page_url"))
            if e.get("dhash"):
                hashes.append(int(e["dhash"], 16))
    return hashes, urls


def svg_to_png(jobs):
    """jobs: [(svg bytes, target path)]. Drawn by a browser, centered on white with room around it."""
    import base64
    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=os.environ.get("CHROMIUM") or None)
        pg = b.new_page(viewport={"width": 1000, "height": 1000}, java_script_enabled=False)
        for raw, to in jobs:
            pg.set_content('<body style="margin:0;background:#fff;display:grid;place-items:center;height:1000px"><img style="width:640px;height:640px;object-fit:contain" '
                           f'src="data:image/svg+xml;base64,{base64.b64encode(raw).decode()}">')
            pg.wait_for_timeout(40)
            pg.screenshot(path=str(to))
        b.close()


def gather(plan_path, work):
    from PIL import Image
    plan = json.loads(Path(plan_path).read_text())
    work = Path(work)
    (work / "img").mkdir(parents=True, exist_ok=True)
    hashes, urls = library()

    def ask(q):
        got = []
        try:
            for c in SOURCES[q["source"]]({"count": 20, **q}):
                if c["page_url"] in urls or not c.get("image"):
                    continue
                c["tags"] = [t for t in dict.fromkeys([*plan.get("tags", []), *q.get("tags", []), *c["tags"]]) if t]
                got.append({"source": q["source"], "query": q["query"], "license": "unknown (personal reference)", **c})
                if len(got) >= q.get("count", 20):
                    break
        except Exception as e:
            print(f"  {q['source']} {q['query']}: {e!r}"[:160], file=sys.stderr)
        print(f"  {q['source']:12} {str(q['query'])[:50]:50} {len(got)}", flush=True)
        return got
    with ThreadPoolExecutor(6) as ex:
        found = [c for got in ex.map(ask, plan["from"]) for c in got]
    found = list({c["page_url"]: c for c in found}.values())

    def fetch(c):
        try:
            return c, get(c["image"])
        except Exception as e:
            return c, e
    with ThreadPoolExecutor(8) as ex:
        raws = list(ex.map(fetch, found))
    svgs = [(raw, c) for c, raw in raws if isinstance(raw, bytes) and c["image"].split("?")[0].endswith(".svg")]
    drawn = {}
    if svgs:
        svg_to_png([(raw, work / "img" / f"svg{i}.png") for i, (raw, _) in enumerate(svgs)])
        drawn = {c["page_url"]: work / "img" / f"svg{i}.png" for i, (_, c) in enumerate(svgs)}
    keep, why = [], Counter()
    for c, raw in raws:
        try:
            if isinstance(raw, Exception):
                raise raw
            src = drawn.get(c["page_url"])
            im = Image.open(src or io.BytesIO(raw))
            im.load()
            flat = src or im.format == "PNG"
            if im.mode in ("RGBA", "LA", "P"):
                im = im.convert("RGBA")
                bg = Image.new("RGBA", im.size, "white")
                bg.alpha_composite(im)
                im = bg
            im = im.convert("RGB")
        except Exception as e:
            why[type(e).__name__] += 1
            continue
        if "pixel-art" in c["tags"] and 300 <= max(im.size) < 800:
            im, flat = im.resize((im.width * 2, im.height * 2), Image.NEAREST), True
        if max(im.size) < 500:
            why["too small"] += 1
            continue
        if c["source"] == "vam":
            im = trim(im)
        h = dhash(im)
        if not src and any((h ^ x).bit_count() <= 4 for x in hashes):  # marks on white look alike to this check
            why["already have it"] += 1
            continue
        hashes.append(h)
        im.thumbnail((LONG_SIDE, LONG_SIDE))
        c["n"], c["file"] = len(keep) + 1, f"{len(keep) + 1:04d}.{'png' if flat else 'jpg'}"
        if flat:
            im.quantize(128).save(work / "img" / c["file"], optimize=True)
        else:
            im.save(work / "img" / c["file"], quality=84, optimize=True, progressive=True)
        keep.append(c)
    for p in drawn.values():
        p.unlink(missing_ok=True)
    (work / "candidates.json").write_text(json.dumps({**plan, "items": keep}, indent=1, ensure_ascii=False))
    print(f"{plan['collection']}: {len(keep)} candidates, {sum(bool(c['year']) for c in keep)} with a year. Skipped: {dict(why)}")


def sheets(work, across=12, down=6, cell=150):
    from PIL import Image, ImageDraw
    work = Path(work)
    items = json.loads((work / "candidates.json").read_text())["items"]
    for s in range(0, len(items), across * down):
        sheet = Image.new("RGB", (across * cell, down * (cell + 14)), "#222")
        d = ImageDraw.Draw(sheet)
        for k, c in enumerate(items[s:s + across * down]):
            im = Image.open(work / "img" / c["file"]).convert("RGB")
            im.thumbnail((cell - 6, cell - 4))
            x, y = k % across * cell, k // across * (cell + 14)
            sheet.paste(im, (x + (cell - im.width) // 2, y + 13))
            d.text((x + 4, y + 1), f"{c['n']}  {c['year'] or ''}", fill="#ffd84a")
        out = work / f"sheet{s // (across * down) + 1:02d}.jpg"
        sheet.save(out, quality=85)
        print(out)


def numbers(spec):
    out = []
    for part in spec.replace(" ", "").split(","):
        a, _, b = part.partition("-")
        out += range(int(a), int(b or a) + 1) if part else []
    return out


SAME = {"swiss": "switzerland swiss-design", "british": "england britain great-britain united-kingdom uk scotland wales",
        "american": "usa united-states united-states-of-america us", "japanese": "japan", "polish": "poland", "cuban": "cuba", "german": "germany east-germany west-germany",
        "italian": "italy", "french": "france", "dutch": "netherlands the-netherlands dutch-design", "czech": "czech-republic czechoslovakia", "mexican": "mexico",
        "austrian": "austria", "canadian": "canada", "swedish": "sweden", "danish": "denmark", "norwegian": "norway", "finnish": "finland", "spanish": "spain",
        "circle": "circles", "line": "lines", "square": "squares", "triangle": "triangles", "arrow": "arrows", "": "item mark unknown various"}
SAME = {old: new for new, olds in SAME.items() for old in olds.split()}


def tidy(tags):
    """Every site has its own word for the same thing; the vault keeps one."""
    out = []
    for t in tags:
        out += ["swiss", "swiss-style"] if t == "swiss-design" else [f"letter-{t}"] if re.fullmatch("[a-z]", t) else [SAME.get(t, t)]
    return [t for t in dict.fromkeys(out) if t]


def stage(work, picks):
    import shutil
    work = Path(work)
    plan = json.loads((work / "candidates.json").read_text())
    chosen = [c for c in plan["items"] if c["n"] in set(numbers(picks))]
    batch = f"{date.today().isoformat()}-{plan['batch']}"
    to = VAULT / "_inbox" / plan["collection"] / batch
    to.mkdir(parents=True)
    items = []
    for i, c in enumerate(chosen, 1):
        name = f"{i:03d}-{slugify(c['title'])}{Path(c['file']).suffix}"
        shutil.copyfile(work / "img" / c["file"], to / name)
        items.append({"id": i, "file": name, "title": c["title"], "year": c["year"], "tags": tidy(c["tags"]), "page_url": c["page_url"],
                      "source_url": c.get("original") or c["image"], "license": c["license"], "artist": c["artist"], "query": str(c["query"]), "status": "pending"})
    (to / "items.json").write_text(json.dumps({"collection": plan["collection"], "batch": batch, "source": "archives", "items": items}, indent=2, ensure_ascii=False))
    print(f"{len(items)} waiting in {to.relative_to(VAULT)}")


if __name__ == "__main__":
    if len(sys.argv) < 3 or sys.argv[1] not in ("gather", "sheets", "stage"):
        sys.exit(__doc__)
    {"gather": gather, "sheets": sheets, "stage": stage}[sys.argv[1]](*sys.argv[2:])
