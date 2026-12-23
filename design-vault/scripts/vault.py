#!/usr/bin/env python3
"""Review and resolve staged design-vault candidates.

    vault.py review
        Build review.html — a numbered gallery of every pending inbox item.

    vault.py resolve <collection>/<batch> --keep 1,4,7 [--rest reject]
        Move kept items into collections/<collection>/ (appending their metadata
        to that collection's items.json) and delete the rejects. With --rest
        omitted, undecided items stay pending in the inbox.
"""
import argparse
import base64
import html
import io
import json
import os
import shutil
import sys
from pathlib import Path

VAULT = Path(__file__).resolve().parent.parent
INBOX = VAULT / "_inbox"
COLLECTIONS = VAULT / "collections"


def load_batches():
    for manifest_path in sorted(INBOX.glob("*/*/items.json")):
        yield manifest_path, json.loads(manifest_path.read_text())


VIDEO_EXTS = {".mp4", ".mov", ".webm", ".m4v"}


def is_video(fname: str) -> bool:
    return Path(fname).suffix.lower() in VIDEO_EXTS


def media_tag(src: str, fname: str, alt: str, embedded: bool) -> str:
    if is_video(fname) and not embedded:
        return f'<video src="{src}" controls muted loop playsinline></video>'
    return f'<img src="{src}" loading="lazy" alt="{alt}">'


def embed_thumb(path: Path, max_px: int = 400, quality: int = 68) -> str:
    """Return a data: URI thumbnail so review.html is fully self-contained.

    Videos get their first frame (via ffmpeg) as a poster image.
    """
    import subprocess
    import tempfile
    from PIL import Image  # only needed for --embed
    if is_video(path.name):
        with tempfile.NamedTemporaryFile(suffix=".png") as tmp:
            subprocess.run(["ffmpeg", "-y", "-i", str(path), "-frames:v", "1", tmp.name],
                           capture_output=True)
            img = Image.open(tmp.name)
            img.load()
    else:
        img = Image.open(path)
    img.thumbnail((max_px, max_px))
    buf = io.BytesIO()
    img.convert("RGB").save(buf, "JPEG", quality=quality)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()


def cmd_review(args) -> int:
    sections = []
    total = 0
    for manifest_path, manifest in load_batches():
        pending = [i for i in manifest["items"] if i["status"] == "pending"]
        if not pending:
            continue
        total += len(pending)
        batch_rel = manifest_path.parent.relative_to(VAULT)
        batch_key = f"{manifest['collection']}/{manifest['batch']}"
        cards = []
        for item in pending:
            if args.embed:
                img = embed_thumb(manifest_path.parent / item["file"])
            else:
                img = html.escape(str(batch_rel / item["file"]))
            badge = '<span class="vid">▶ video</span>' if is_video(item["file"]) else ""
            cards.append(f"""
      <figure data-id="{item['id']}" tabindex="0">
        <div class="num">{item['id']}</div>{badge}
        {media_tag(img, item['file'], html.escape(item['title']), args.embed)}
        <figcaption>
          <strong>{html.escape(item['title'])}</strong>
          <span class="meta"><span class="lic">{html.escape(item['license'])}</span>
          <a href="{html.escape(item['page_url'] or '')}" target="_blank" rel="noopener">source ↗</a></span>
        </figcaption>
      </figure>""")
        sections.append(f"""
    <section class="batch" data-batch="{html.escape(batch_key)}">
      <h2>{html.escape(manifest['collection'])} <span class="batchname">/ {html.escape(manifest['batch'])}</span>
          <span class="count">{len(pending)} candidates</span></h2>
      <div class="grid">{''.join(cards)}
      </div>
      <p class="verdict" data-for="{html.escape(batch_key)}">Click the images worth keeping.</p>
    </section>""")

    out = VAULT / "review.html"
    out.write_text(f"""<title>Design Vault — review ({total} pending)</title>
<style>
  /* Deliberately single-theme: a dark lightbox room for judging images. */
  body {{ font: 15px/1.55 "Avenir Next", "Segoe UI", system-ui, sans-serif;
         margin: 0; padding: 2.5rem clamp(1rem, 4vw, 3.5rem) 6rem;
         background: #16171a; color: #e9e7e2; }}
  h1 {{ font-size: 1.3rem; font-weight: 600; letter-spacing: .01em; margin: 0 0 .25rem; }}
  .sub {{ color: #9b978f; max-width: 60ch; margin: 0 0 2rem; }}
  h2 {{ margin: 3rem 0 1rem; font-size: 1rem; font-weight: 600; text-transform: uppercase;
       letter-spacing: .08em; color: #e9e7e2; }}
  .batchname {{ color: #9b978f; text-transform: none; letter-spacing: 0; font-weight: 400; }}
  .count {{ float: right; color: #9b978f; font-weight: 400; text-transform: none; letter-spacing: 0;
           font-variant-numeric: tabular-nums; }}
  .grid {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 14px; }}
  figure {{ margin: 0; background: #1f2024; border-radius: 6px; overflow: hidden; position: relative;
           cursor: pointer; outline: 2px solid transparent; outline-offset: 2px; transition: outline-color .12s; }}
  figure:focus-visible {{ outline-color: #7ab8ff; }}
  figure.keep {{ outline-color: #d8c96a; }}
  figure.keep .num {{ background: #d8c96a; }}
  figure.keep::after {{ content: "KEEP"; position: absolute; top: 8px; right: 8px; background: #d8c96a;
                       color: #16171a; font-size: .7rem; font-weight: 700; letter-spacing: .06em;
                       padding: 3px 8px; border-radius: 4px; }}
  figure img, figure video {{ width: 100%; height: 215px; object-fit: contain; background: #0c0d0f; display: block; }}
  .vid {{ position: absolute; top: 8px; right: 8px; background: #16171a; color: #e9e7e2;
         font-size: .7rem; padding: 3px 8px; border-radius: 4px; }}
  figure.keep .vid {{ right: 62px; }}
  .num {{ position: absolute; top: 8px; left: 8px; background: #55565c; color: #16171a;
         font-weight: 700; border-radius: 4px; padding: 1px 8px; font-variant-numeric: tabular-nums; }}
  figcaption {{ padding: .6rem .8rem .7rem; font-size: .78rem; display: grid; gap: 3px; }}
  figcaption strong {{ font-weight: 600; overflow-wrap: anywhere; }}
  .meta {{ display: flex; justify-content: space-between; gap: .5rem; }}
  .lic {{ color: #8fbfa4; }}
  a {{ color: #7ab8ff; text-decoration: none; }} a:hover {{ text-decoration: underline; }}
  .verdict {{ color: #9b978f; font-size: .85rem; min-height: 1.4em; }}
  .verdict.set {{ color: #d8c96a; }}
  #tally {{ position: fixed; inset: auto 0 0 0; background: #1f2024; border-top: 1px solid #2c2d33;
           padding: .8rem clamp(1rem, 4vw, 3.5rem); font-size: .88rem; color: #e9e7e2; }}
  #tally code {{ background: #16171a; padding: 2px 8px; border-radius: 4px; color: #d8c96a; user-select: all; }}
</style>
<h1>Design Vault — {total} candidates pending review</h1>
<p class="sub">Click (or focus + Enter) each image worth keeping, then paste the reply line at the
bottom back to Claude — or just answer in your own words.</p>
{''.join(sections) if sections else '<p>Inbox is empty. Nothing to review.</p>'}
<div id="tally">Reply: <code id="reply">nothing selected yet</code></div>
<script>
  const update = () => {{
    const parts = [];
    document.querySelectorAll('.batch').forEach(b => {{
      const ids = [...b.querySelectorAll('figure.keep')].map(f => f.dataset.id);
      const v = b.querySelector('.verdict');
      v.textContent = ids.length ? `keep ${{ids.join(', ')}}` : 'Click the images worth keeping.';
      v.classList.toggle('set', ids.length > 0);
      if (ids.length) parts.push(`${{b.dataset.batch}}: keep ${{ids.join(', ')}}, drop the rest`);
    }});
    document.getElementById('reply').textContent = parts.join(' — ') || 'nothing selected yet';
  }};
  document.querySelectorAll('figure').forEach(f => {{
    const toggle = e => {{ if (e.target.closest('a')) return; f.classList.toggle('keep'); update(); }};
    f.addEventListener('click', toggle);
    f.addEventListener('keydown', e => {{ if (e.key === 'Enter' || e.key === ' ') {{ e.preventDefault(); toggle(e); }} }});
  }});
</script>
""")
    print(f"Wrote {out} ({total} pending)")
    return 0


def cmd_resolve(args) -> int:
    batch_dir = INBOX / args.batch
    manifest_path = batch_dir / "items.json"
    if not manifest_path.exists():
        print(f"No such batch: {args.batch}", file=sys.stderr)
        return 1
    manifest = json.loads(manifest_path.read_text())
    if args.keep == "all":
        keep = {i["id"] for i in manifest["items"]}
    else:
        keep = {int(x) for x in args.keep.split(",")} if args.keep else set()

    dest = COLLECTIONS / manifest["collection"]
    dest.mkdir(parents=True, exist_ok=True)
    catalog_path = dest / "items.json"
    catalog = json.loads(catalog_path.read_text()) if catalog_path.exists() else []
    existing = {e["file"] for e in catalog}

    kept = rejected = remaining = 0
    still_pending = []
    for item in manifest["items"]:
        if item["status"] != "pending":
            continue
        src = batch_dir / item["file"]
        if item["id"] in keep:
            fname = f"{manifest['batch']}-{item['file']}"
            if fname in existing:
                fname = f"{manifest['batch']}-{item['id']:02d}-dup-{item['file']}"
            shutil.move(src, dest / fname)
            entry = {k: v for k, v in item.items() if k not in ("id", "status")}
            entry["file"] = fname
            entry["batch"] = manifest["batch"]
            catalog.append(entry)
            kept += 1
        elif args.rest == "reject":
            src.unlink(missing_ok=True)
            rejected += 1
        else:
            still_pending.append(item)
            remaining += 1

    catalog_path.write_text(json.dumps(catalog, indent=2, ensure_ascii=False))
    if still_pending:
        manifest["items"] = still_pending
        manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False))
    else:
        shutil.rmtree(batch_dir)
        parent = batch_dir.parent
        if parent.exists() and not any(parent.iterdir()):
            parent.rmdir()

    print(f"{args.batch}: kept {kept} → collections/{manifest['collection']}/, "
          f"rejected {rejected}, still pending {remaining}")
    cmd_db(None)  # keep the offline database in sync with the catalogs
    return 0


def cmd_tag(args) -> int:
    """Add tags / set a year on catalog entries whose file or title matches a substring."""
    catalog_path = COLLECTIONS / args.collection / "items.json"
    if not catalog_path.exists():
        print(f"No catalog for collection: {args.collection}", file=sys.stderr)
        return 1
    catalog = json.loads(catalog_path.read_text())
    add = [t.strip() for t in args.add.split(",") if t.strip()]
    needle = args.match.lower()
    hit = 0
    for entry in catalog:
        if needle and needle not in entry["file"].lower() and needle not in entry.get("title", "").lower():
            continue
        hit += 1
        entry["tags"] = sorted(set(entry.get("tags", [])) | set(add))
        if args.year is not None:
            entry["year"] = args.year
    catalog_path.write_text(json.dumps(catalog, indent=2, ensure_ascii=False))
    print(f"Tagged {hit} entries in {args.collection}")
    if hit:
        cmd_db(None)  # keep the offline database in sync with the catalogs
    return 0


def cmd_browse(args) -> int:
    """Render browse.html — the approved library, filterable by decade and tag."""
    only = {c.strip() for c in (args.only or "").split(",") if c.strip()}
    exclude = {c.strip() for c in (args.exclude or "").split(",") if c.strip()}
    sections = []
    decades = set()
    total = 0
    for catalog_path in sorted(COLLECTIONS.glob("*/items.json")):
        catalog = json.loads(catalog_path.read_text())
        if not catalog:
            continue
        collection = catalog_path.parent.name
        if (only and collection not in only) or collection in exclude:
            continue
        if args.tag:  # keep only entries carrying this tag (e.g. a source like "pitchfork")
            catalog = [e for e in catalog if args.tag in e.get("tags", [])]
            if not catalog:
                continue
        cards = []
        for entry in sorted(catalog, key=lambda e: (e.get("year") or 9999, e["file"])):
            total += 1
            year = entry.get("year")
            decade = f"{year // 10 * 10}s" if year else "undated"
            decades.add(decade)
            tags = entry.get("tags", [])
            if args.embed:
                img = embed_thumb(catalog_path.parent / entry["file"],
                                  args.thumb_px, args.thumb_q)
            else:
                img = html.escape(str(catalog_path.parent.relative_to(VAULT) / entry["file"]))
            chips = "".join(f'<span class="chip">{html.escape(t)}</span>' for t in tags)
            haystack = " ".join([entry.get("title", ""), " ".join(tags),
                                 entry.get("artist", ""), collection, str(year or "")]).lower()
            cards.append(f"""
      <figure data-decade="{decade}" data-search="{html.escape(haystack)}">
        <span class="year">{year or '—'}</span>{'<span class="vid">▶ video</span>' if is_video(entry["file"]) else ''}
        {media_tag(img, entry['file'], html.escape(entry.get('title', '')), args.embed)}
        <figcaption>
          <strong>{html.escape(entry.get('title', ''))}</strong>
          <span class="chips">{chips}</span>
          <span class="meta"><span class="lic">{html.escape(entry.get('license', ''))}</span>
          <a href="{html.escape(entry.get('page_url') or '')}" target="_blank" rel="noopener">source ↗</a></span>
        </figcaption>
      </figure>""")
        sections.append(f"""
    <section>
      <h2>{html.escape(collection)} <span class="count">{len(catalog)}</span></h2>
      <div class="grid">{''.join(cards)}
      </div>
    </section>""")

    chips = "".join(f'<button class="decade" data-decade="{d}">{d}</button>'
                    for d in sorted(decades, key=lambda d: (d == "undated", d)))
    out = VAULT / args.out
    title = args.title or "Design Vault — library"
    out.write_text(f"""<title>{html.escape(title)} ({total} items)</title>
<style>
  body {{ font: 15px/1.55 "Avenir Next", "Segoe UI", system-ui, sans-serif;
         margin: 0; padding: 2.5rem clamp(1rem, 4vw, 3.5rem) 4rem;
         background: #16171a; color: #e9e7e2; }}
  h1 {{ font-size: 1.3rem; font-weight: 600; margin: 0 0 .25rem; }}
  .sub {{ color: #9b978f; margin: 0 0 1.2rem; }}
  #q {{ display: block; width: min(48ch, 100%); margin: 0 0 .8rem; padding: .55rem .9rem;
       font: inherit; color: #e9e7e2; background: #1f2024; border: 1px solid #2c2d33;
       border-radius: 8px; outline: none; }}
  #q:focus {{ border-color: #d8c96a; }}
  #filters {{ display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 1rem; }}
  .decade {{ background: #1f2024; color: #e9e7e2; border: 1px solid #2c2d33; border-radius: 99px;
            padding: 4px 14px; cursor: pointer; font: inherit; font-size: .82rem;
            font-variant-numeric: tabular-nums; }}
  .decade.on {{ background: #d8c96a; color: #16171a; border-color: #d8c96a; font-weight: 600; }}
  h2 {{ margin: 2.6rem 0 1rem; font-size: 1rem; font-weight: 600; text-transform: uppercase;
       letter-spacing: .08em; }}
  .count {{ color: #9b978f; font-weight: 400; font-variant-numeric: tabular-nums; }}
  .grid {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 14px; }}
  figure {{ margin: 0; background: #1f2024; border-radius: 6px; overflow: hidden; position: relative; }}
  figure.hide {{ display: none; }}
  figure img, figure video {{ width: 100%; height: 215px; object-fit: contain; background: #0c0d0f; display: block; }}
  .vid {{ position: absolute; top: 8px; right: 8px; background: #16171a; color: #e9e7e2;
         font-size: .7rem; padding: 3px 8px; border-radius: 4px; }}
  .year {{ position: absolute; top: 8px; left: 8px; background: #16171a; color: #d8c96a;
          border-radius: 4px; padding: 1px 8px; font-weight: 600; font-size: .8rem;
          font-variant-numeric: tabular-nums; }}
  figcaption {{ padding: .6rem .8rem .7rem; font-size: .78rem; display: grid; gap: 4px; }}
  figcaption strong {{ font-weight: 600; overflow-wrap: anywhere; }}
  .chips {{ display: flex; flex-wrap: wrap; gap: 4px; }}
  .chip {{ background: #2c2d33; border-radius: 99px; padding: 1px 8px; font-size: .72rem; }}
  .meta {{ display: flex; justify-content: space-between; gap: .5rem; }}
  .lic {{ color: #8fbfa4; }}
  a {{ color: #7ab8ff; text-decoration: none; }} a:hover {{ text-decoration: underline; }}
  section:not(:has(figure:not(.hide))) {{ display: none; }}
</style>
<h1>{html.escape(title)} — {total} items</h1>
<p class="sub">Search anything — title, tag, collection, who shared it, year. Decade chips stack on top;
click a chip again to clear it.</p>
<input id="q" type="search" placeholder="try: swiss-style · fabrizia · fintech · 1959 · currency"
       autocomplete="off">
<div id="filters">{chips}</div>
{''.join(sections) if sections else '<p>Library is empty — approve some inbox batches first.</p>'}
<script>
  let active = null;
  const q = document.getElementById('q');
  const apply = () => {{
    const terms = q.value.toLowerCase().split(/\\s+/).filter(Boolean);
    document.querySelectorAll('figure').forEach(f => {{
      const hitDecade = active === null || f.dataset.decade === active;
      const hitSearch = terms.every(t => f.dataset.search.includes(t));
      f.classList.toggle('hide', !(hitDecade && hitSearch));
    }});
  }};
  q.addEventListener('input', apply);
  document.querySelectorAll('.decade').forEach(btn => btn.addEventListener('click', () => {{
    active = active === btn.dataset.decade ? null : btn.dataset.decade;
    document.querySelectorAll('.decade').forEach(b => b.classList.toggle('on', b.dataset.decade === active));
    apply();
  }}));
</script>
""")
    print(f"Wrote {out} ({total} items)")
    return 0


COLOR_NAMES = {"red", "orange", "yellow", "green", "cyan", "blue", "purple",
               "pink", "black", "white", "gray"}


def color_buckets(path: Path):
    """Dominant color names for an image (or a video's first frame)."""
    import colorsys
    import subprocess
    import tempfile
    from PIL import Image
    if is_video(path.name):
        with tempfile.NamedTemporaryFile(suffix=".png") as tmp:
            subprocess.run(["ffmpeg", "-y", "-i", str(path), "-frames:v", "1", tmp.name],
                           capture_output=True)
            img = Image.open(tmp.name)
            img.load()
    else:
        img = Image.open(path)
    img = img.convert("RGB")
    img.thumbnail((64, 64))
    counts = {}
    pixels = list(img.getdata())
    for r, g, b in pixels:
        h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
        if v < 0.16:
            name = "black"
        elif s < 0.15:
            name = "white" if v > 0.82 else "gray"
        else:
            deg = h * 360
            name = ("red" if deg < 15 or deg >= 345 else "orange" if deg < 42 else
                    "yellow" if deg < 70 else "green" if deg < 165 else
                    "cyan" if deg < 200 else "blue" if deg < 258 else
                    "purple" if deg < 290 else "pink")
        counts[name] = counts.get(name, 0) + 1
    total = len(pixels) or 1
    ranked = sorted(counts.items(), key=lambda kv: -kv[1])
    out = [n for n, c in ranked[:2] if c / total >= 0.22]
    chroma = [(n, c) for n, c in ranked if n not in ("black", "white", "gray")]
    if chroma and chroma[0][1] / total >= 0.10 and chroma[0][0] not in out:
        out.append(chroma[0][0])  # the leading chromatic color always counts
    return out or [ranked[0][0]]


def cmd_colors(_args) -> int:
    """Backfill dominant-color tags on every catalog entry that lacks them."""
    done = skipped = failed = 0
    for catalog_path in sorted(COLLECTIONS.glob("*/items.json")):
        catalog = json.loads(catalog_path.read_text())
        changed = False
        for entry in catalog:
            tags = entry.get("tags", [])
            if COLOR_NAMES & set(tags):
                skipped += 1
                continue
            try:
                entry["tags"] = tags + color_buckets(catalog_path.parent / entry["file"])
                changed = True
                done += 1
            except Exception:
                failed += 1
        if changed:
            catalog_path.write_text(json.dumps(catalog, indent=2, ensure_ascii=False))
        print(f"  {catalog_path.parent.name}: analyzed")
    print(f"colored {done}, already-tagged {skipped}, failed {failed}")
    cmd_db(None)
    return 0


def dhash(path: Path) -> str:
    """64-bit difference hash: robust to resizing and recompression, so re-saves match."""
    from PIL import Image
    if is_video(path.name):
        import subprocess
        import tempfile
        with tempfile.NamedTemporaryFile(suffix=".png") as tmp:
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(path), "-frames:v", "1",
                            tmp.name], capture_output=True)
            img = Image.open(tmp.name)
            img.load()
    else:
        img = Image.open(path)
    px = list(img.convert("L").resize((9, 8), Image.LANCZOS).getdata())
    bits = 0
    for row in range(8):
        for col in range(8):
            bits = (bits << 1) | (px[row * 9 + col] > px[row * 9 + col + 1])
    return f"{bits:016x}"


def cmd_dupes(args) -> int:
    """Hash every item lacking a dhash, then group near-identical items into dupes.json."""
    hashed = failed = 0
    entries = []
    for catalog_path in sorted(COLLECTIONS.glob("*/items.json")):
        catalog = json.loads(catalog_path.read_text())
        changed = False
        for e in catalog:
            if not e.get("dhash"):
                try:
                    e["dhash"] = dhash(catalog_path.parent / e["file"])
                    hashed += 1
                    changed = True
                except Exception:
                    failed += 1
                    continue
            entries.append((f"collections/{catalog_path.parent.name}/{e['file']}", int(e["dhash"], 16)))
        if changed:
            catalog_path.write_text(json.dumps(catalog, indent=2, ensure_ascii=False))
    # union-find over pairs within the distance threshold
    parent = list(range(len(entries)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    for i in range(len(entries)):
        hi = entries[i][1]
        # Near-blank images (one tone plus a small mark) hash to almost all 0s or 1s and
        # would all "match" each other — too little detail to compare, so skip them.
        if not 8 <= hi.bit_count() <= 56:
            continue
        for j in range(i + 1, len(entries)):
            hj = entries[j][1]
            if 8 <= hj.bit_count() <= 56 and (hi ^ hj).bit_count() <= args.threshold:
                parent[find(i)] = find(j)
    groups = {}
    for i, (f, _) in enumerate(entries):
        groups.setdefault(find(i), []).append(f)
    dupes = [g for g in groups.values() if len(g) > 1]
    (VAULT / "dupes.json").write_text(json.dumps({"threshold": args.threshold, "groups": dupes}, indent=1))
    print(f"hashed {hashed} (failed {failed}); {len(dupes)} duplicate groups, "
          f"{sum(len(g) for g in dupes)} items")
    cmd_db(None)
    return 0


def cmd_db(_args) -> int:
    """Consolidate every collection catalog into vault.db (SQLite) for offline use."""
    import sqlite3
    db_path = VAULT / "vault.db"
    # Build beside the real file and swap it in: readers never see a half-built or damaged database.
    tmp_path = VAULT / f".vault-{os.getpid()}.db"
    tmp_path.unlink(missing_ok=True)
    con = sqlite3.connect(tmp_path)
    con.executescript("""
        DROP TABLE IF EXISTS items;
        CREATE TABLE items (
            collection TEXT NOT NULL,
            file       TEXT NOT NULL,   -- path relative to design-vault/
            title      TEXT,
            year       INTEGER,
            tags       TEXT,            -- comma-separated
            license    TEXT,
            artist     TEXT,
            batch      TEXT,
            timecode   TEXT,            -- storyboard frames only
            notes      TEXT,            -- DESIGN.md-style annotation (agent- or human-written)
            page_url   TEXT,
            source_url TEXT,
            rating     INTEGER,         -- 1-5 stars, set in the app
            dhash      TEXT             -- 64-bit perceptual hash (hex), set by `vault.py dupes`
        );
        CREATE INDEX idx_items_collection ON items(collection);
        CREATE INDEX idx_items_year ON items(year);
    """)
    total = 0
    for catalog_path in sorted(COLLECTIONS.glob("*/items.json")):
        collection = catalog_path.parent.name
        for e in json.loads(catalog_path.read_text()):
            con.execute("INSERT INTO items VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)", (
                collection, f"collections/{collection}/{e['file']}",
                e.get("title"), e.get("year"), ",".join(e.get("tags", [])),
                e.get("license"), e.get("artist"), e.get("batch"),
                e.get("timecode"), e.get("notes"), e.get("page_url"), e.get("source_url"),
                e.get("rating"), e.get("dhash")))
            total += 1
    con.commit()
    con.close()
    os.replace(tmp_path, db_path)
    print(f"Wrote {db_path} ({total} items)")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    sub = ap.add_subparsers(dest="cmd", required=True)
    rv = sub.add_parser("review")
    rv.add_argument("--embed", action="store_true",
                    help="inline images as data URIs (self-contained gallery)")
    rp = sub.add_parser("resolve")
    rp.add_argument("batch", help="<collection>/<batch-name>")
    rp.add_argument("--keep", default="", help="comma-separated ids to approve, or 'all'")
    rp.add_argument("--rest", choices=["reject", "pending"], default="pending",
                    help="what happens to undecided items (default: stay pending)")
    tp = sub.add_parser("tag")
    tp.add_argument("collection")
    tp.add_argument("--match", default="", help="substring of file/title to select entries (empty = all)")
    tp.add_argument("--add", default="", help="comma-separated tags to add")
    tp.add_argument("--year", type=int, help="set the design year")
    bp = sub.add_parser("browse")
    bp.add_argument("--embed", action="store_true",
                    help="inline images as data URIs (self-contained gallery)")
    bp.add_argument("--only", default="", help="comma-separated collections to include")
    bp.add_argument("--exclude", default="", help="comma-separated collections to leave out")
    bp.add_argument("--out", default="browse.html", help="output file name")
    bp.add_argument("--title", default="", help="page title")
    bp.add_argument("--tag", default="", help="only include entries carrying this tag")
    bp.add_argument("--thumb-px", type=int, default=400, help="embedded thumbnail max size")
    bp.add_argument("--thumb-q", type=int, default=68, help="embedded thumbnail JPEG quality")
    sub.add_parser("db")
    sub.add_parser("colors")
    dp = sub.add_parser("dupes")
    dp.add_argument("--threshold", type=int, default=4, help="max differing bits to call two items duplicates")
    args = ap.parse_args()
    return {"review": cmd_review, "resolve": cmd_resolve, "tag": cmd_tag,
            "browse": cmd_browse, "db": cmd_db, "colors": cmd_colors,
            "dupes": cmd_dupes}[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main())
