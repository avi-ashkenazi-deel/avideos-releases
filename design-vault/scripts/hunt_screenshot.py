#!/usr/bin/env python3
"""Capture a live website as design reference — for sites whose designs are
rendered HTML/CSS rather than images (component galleries, landing pages,
dashboards, TV interfaces).

Renders the page in headless Chromium, takes a tall screenshot, trims the
blank tail, and slices it into review-sized sections staged in the inbox.
Pass --whole to keep one full-page image instead of slices.

Examples:
    python3 hunt_screenshot.py "https://beautiful-ui-five.vercel.app/" \
        --collection interface-design --tags "components,ai-ui"
    python3 hunt_screenshot.py "https://example.com" --paths /,/pricing,/docs --whole
"""
import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.parse
from datetime import date
from pathlib import Path

from hunt_commons import slugify

VAULT = Path(__file__).resolve().parent.parent
CHROMIUM = "/opt/pw-browsers/chromium" if Path("/opt/pw-browsers/chromium").exists() \
    else shutil.which("chromium")
# The PQ-disable + TLS1.2 cap keep Chromium's handshake compatible with MITM
# egress proxies (certs still verified); harmless on a normal network.
CHROME_ARGS = ["--disable-features=PostQuantumKyber,UseMLKEM", "--ssl-version-max=tls1.2"]
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
      "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36")


def dismiss_consent(page) -> None:
    """Close a cookie/consent banner so it isn't baked into the capture. Prefers refusing."""
    import re as _re
    for pattern in (r"^(reject|decline|refuse|deny)( all)?( cookies)?$|^(only |use )?(strictly )?necessary( cookies)?( only)?$",
                    r"^(accept|allow|agree)( all)?( cookies)?$|^(got it|i agree|okay|ok|understood)[.!]?$"):
        try:
            btn = page.get_by_role("button", name=_re.compile(pattern, _re.I)).first
            if btn.is_visible(timeout=400):
                btn.click(timeout=1200)
                page.wait_for_timeout(500)
                return
        except Exception:
            continue


def capture(url: str, out: Path, width: int, height: int, settle_ms: int) -> bool:
    """Full-page screenshot at a normal viewport, so 100vh heroes stay hero-sized.

    Scrolls through the page first to trigger lazy-loaded content, then shoots
    the full page in one image.
    """
    import os
    from playwright.sync_api import sync_playwright
    try:
        with sync_playwright() as p:
            proxy = ({"server": os.environ["HTTPS_PROXY"]}
                     if os.environ.get("HTTPS_PROXY") else None)
            browser = p.chromium.launch(executable_path=CHROMIUM, headless=True,
                                        proxy=proxy, args=CHROME_ARGS)
            page = browser.new_page(viewport={"width": width, "height": height},
                                    user_agent=UA)
            page.goto(url, wait_until="load", timeout=60000)
            page.wait_for_timeout(settle_ms)
            dismiss_consent(page)
            page.evaluate("""async () => {           // walk the page to fire lazy loads
                const step = window.innerHeight;
                for (let y = 0; y < document.body.scrollHeight; y += step) {
                    window.scrollTo(0, y);
                    await new Promise(r => setTimeout(r, 250));
                }
                window.scrollTo(0, 0);
            }""")
            page.wait_for_timeout(800)
            page.screenshot(path=str(out), full_page=True)
            browser.close()
    except Exception as e:
        print(f"  {type(e).__name__}: {str(e).splitlines()[0][:160]}", file=sys.stderr)
        return False
    return out.exists() and out.stat().st_size > 0


def trim_and_slice(png: Path, slice_h: int, whole: bool) -> list:
    """Trim the uniform bottom tail; return the whole image or content-bearing slices."""
    from PIL import Image, ImageStat
    img = Image.open(png).convert("RGB")
    w, h = img.size

    def is_blank(box) -> bool:
        return sum(ImageStat.Stat(img.crop(box)).stddev) < 6  # near-uniform region

    bottom = h
    while bottom > slice_h and is_blank((0, bottom - 200, w, bottom)):
        bottom -= 200
    img = img.crop((0, 0, w, bottom))
    if whole:
        return [img]
    slices, y = [], 0
    while y < bottom:
        part = img.crop((0, y, w, min(y + slice_h, bottom)))
        if part.height > 120 and sum(ImageStat.Stat(part).stddev) >= 6:
            slices.append(part)
        y += slice_h
    return slices


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("url")
    ap.add_argument("--collection", default="interface-design")
    ap.add_argument("--paths", default="", help="comma-separated paths to capture (default: the URL itself)")
    ap.add_argument("--batch", help="batch name (default: <date>-<host>)")
    ap.add_argument("--tags", default="")
    ap.add_argument("--width", type=int, default=1440)
    ap.add_argument("--viewport-height", type=int, default=900,
                    help="browser viewport height (100vh sections render at this size)")
    ap.add_argument("--slice-height", type=int, default=1000)
    ap.add_argument("--whole", action="store_true", help="one full-page image, no slicing")
    ap.add_argument("--budget", type=int, default=2500, help="post-load settle time (ms)")
    ap.add_argument("--mobile", action="store_true",
                    help="also capture a 390px-wide mobile pass (Inspo-style desktop + mobile pair)")
    args = ap.parse_args()
    tags = [t.strip() for t in args.tags.split(",") if t.strip()]
    passes = [(args.width, args.viewport_height, "")]
    if args.mobile:
        passes.append((390, 844, "-mobile"))

    base = urllib.parse.urlparse(args.url)
    host = base.netloc
    paths = [p.strip() for p in args.paths.split(",") if p.strip()] or [base.path or "/"]
    batch = args.batch or f"{date.today().isoformat()}-{slugify(host, 32)}"
    batch_dir = VAULT / "_inbox" / args.collection / batch
    batch_dir.mkdir(parents=True, exist_ok=True)

    # Re-running into the same batch appends (lets a loop pool many sites into one batch)
    manifest_path = batch_dir / "items.json"
    items = json.loads(manifest_path.read_text())["items"] if manifest_path.exists() else []
    n = len(items)
    year = int(date.today().strftime("%Y"))
    with tempfile.TemporaryDirectory() as td:
        for path in paths:
          for width, vh, dev_suffix in passes:
            page_url = urllib.parse.urlunparse((base.scheme, host, path, "", base.query, ""))
            raw = Path(td) / f"{slugify(path) or 'root'}{dev_suffix}.png"
            print(f"capturing {page_url} at {width}px …")
            if not capture(page_url, raw, width, vh, args.budget):
                print(f"  capture failed for {page_url}", file=sys.stderr)
                continue
            pieces = trim_and_slice(raw, args.slice_height, args.whole)
            page_slug = slugify(f"{host}{path}", 40)
            for i, piece in enumerate(pieces, 1):
                n += 1
                suffix = ("" if args.whole else f"-s{i:02d}") + dev_suffix
                fname = f"{n:02d}-{page_slug}{suffix}.png"
                piece.save(batch_dir / fname, "PNG", optimize=True)
                items.append({
                    "id": n, "file": fname,
                    "title": f"{host}{path}" + ("" if args.whole else f" — section {i}")
                             + (" (mobile)" if dev_suffix else ""),
                    "year": year, "tags": tags + (["mobile"] if dev_suffix else ["desktop"]),
                    "page_url": page_url, "source_url": page_url,
                    "license": "unknown (personal reference)", "artist": host,
                    "query": f"screenshot {width}px", "status": "pending",
                })
                print(f"  {fname} ({piece.width}x{piece.height})")

    if not items:
        sys.exit("Nothing captured.")
    manifest_path.write_text(
        json.dumps({"collection": args.collection, "batch": batch,
                    "source": "screenshot", "items": items}, indent=2, ensure_ascii=False))
    print(f"\nStaged {len(items)} captures in _inbox/{args.collection}/{batch}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
