# Design Vault

A curated, reviewable collection of design reference: logos, posters, passports,
currency, interface design, and general inspiration. Everything lives in folders
in this repo, with metadata (source, license, why it was picked) next to every image.
Where it's headed (multi-user hive brain, shared boards, AI search): [VISION.md](VISION.md).

## The app

**Easiest: the Mac app.** Open `Design Vault.dmg`, drag Design Vault to
Applications, double-click it. The first launch downloads the library into
`~/design-vault`; after that it opens straight into the vault in its own window.
Rebuild the DMG with `design-vault/packaging/build_dmg.sh`.

**Save from the browser (Chrome / Arc / Edge / Brave):** open `chrome://extensions`,
turn on Developer mode, click **Load unpacked**, pick `design-vault/extension`. Then
right-click any image, video, link or page → *Save to Design Vault*, or press ⌥⇧S to
capture what's on screen (⌥⇧P saves the whole page). Saves land in the Inbox; the
toolbar popup picks the collection and tags. The app must be running.

**In the app**

- **Search** finds names, tags, years, artists and sites. Describe something instead
  ("moody blue cover", "person holding a guitar") and it looks at the pictures. The
  first such search downloads a 65 MB model once; what you type stays on your machine.
- **Filters**: color, decade, rating and tags. "Save as smart folder" keeps a search live.
- **Select** several items (the circle, or ⌘-click, then ⇧-click for a range) to tag,
  rate or add them to a board together.
- **Keys**: ⌘K search · Space open and close · ← → walk · 1–5 rate · F favorite · X select.
- **Edits save themselves.** "See more like this" in any item finds lookalikes.
- **Sync** downloads what's new and merges your edits. If the GitHub repo is public it
  keeps your own changes on this machine and asks before uploading them.

**Create from what you like**

1. Put things on a board, select a few, or open one item.
2. Press **Create from this board**, **Create from these** or **Make something like this**.
3. Say what you're making, switch references on or off, and choose what to take from them.
4. Results appear in the panel and in the Inbox. Keep the good ones, or press **Build on this** to refine.

Switch to **Video** at the top for clips of 4 to 15 seconds with sound: an app in motion, a logo
animation, a poster that moves, a title sequence, a product shot or a loop. **Animate this** turns an
image you made into a video. **Change this** edits a clip you just made. Videos take a few minutes. You
can close the panel, or even the app: unfinished ones are picked up again next time it opens.

Images work with Nano Banana 3 (Google) and GPT Image 2.6 (OpenAI). Videos work with Gemini Omni Flash
(Google, same key) and Seedance 2.6 Flash (through fal.ai). You use your own API key and are billed by
them. Video costs more than images, so the panel shows an estimate before you press Make: in January
2027 a 6 second draft was about $0.42 with Google and $1.23 with fal. Google needs a paid account for
video, and keeps each request for up to 55 days so you can ask for changes. Keys are stored in `~/.config/design-vault/keys.json`, never in the repo. Only the switched-on
pictures and your brief are sent. For Midjourney or anything else, open "Exact instructions, or use
another tool" to copy the brief and save the moodboard as one picture. Kept pieces go to
`collections/creations` with their prompt and references.

After adding items by hand or by script, refresh the picture search (only new files are processed):

```bash
pip install onnxruntime numpy pillow     # once; videos also need ffmpeg
python3 design-vault/scripts/index.py
```

**By hand:**

```bash
git clone <this repo> && cd <repo> && git checkout claude/design-asset-collection-f97tdi
python3 design-vault/app/serve.py     # → http://localhost:5177
```

**Add link** takes any URL (X, Pinterest, Flickr, YouTube or Vimeo video, or any page
as a full-page capture) and puts it in the **Inbox**, where you keep or drop each item.

## How it works

The loop is: **brief → hunt → review → approve/reject → filed in folders**.

1. **Brief** — Add a request to `BRIEFS.md` (or just tell Claude in a session):
   a collection name plus what to look for, e.g. *"currency: engraved banknotes
   with strong typographic numerals"*.
2. **Hunt** — Claude searches and downloads candidates into `_inbox/<collection>/<batch>/`.
   Every candidate gets an entry in that batch's `items.json` (title, source page,
   direct URL, license, artist, and the query that found it).
   - `scripts/hunt_commons.py` hunts Wikimedia Commons (license-safe, great for
     currency, passports, vintage posters, historical logos).
   - `scripts/hunt_archives.py` fills a whole folder from specialist archives that
     carry years and designers: 100 Beste Plakate, Logobook, Posteritati, the V&A,
     BanknoteNews, Kodi's TV skins, and open WordPress picture libraries. It gathers
     candidates, lays them out on numbered sheets for a first cull, and stages the
     picks. Its `articles` source uses the vault's picture search to find, say, the
     dashboard shot in each long car article. It goes slowly, and sites that turn
     crawlers away are left alone.
   - `scripts/hunt_url.py` hunts a URL you spotted: a public Pinterest board
     (via Pinterest's widget endpoint, up to 50 pins, no login), an Are.na
     channel (set `ARENA_TOKEN` from dev.are.na), or any web page (scrapes
     `og:image` + large `<img>` tags). Items are recorded as
     "unknown (personal reference)" license — a private swipe file, not
     cleared for reuse.
   - `scripts/storyboard.py` breaks a video into key frames at scene cuts
     (ffmpeg), each frame carrying its timecode — for title sequences, TV
     interfaces in motion, anything worth studying shot by shot.
   - **From your phone**: screenshots and videos dropped in the
     `Design Vault Intake` Google Drive folder get pulled in on request —
     see [INTAKE.md](INTAKE.md).
   - Anything else (web search, screenshot hunts) is done ad hoc by Claude in a
     session; downloads land in `_inbox` with the same metadata shape.
3. **Review** — `scripts/vault.py review` builds `review.html`: a numbered gallery
   of everything pending. Claude publishes it as an artifact; you reply with which
   numbers to keep ("keep 2, 5, 9, drop the rest").
4. **Resolve** — `scripts/vault.py resolve <collection>/<batch> --keep 2,5,9 --rest reject`
   moves approved images into `collections/<collection>/`, appends their metadata to
   that collection's `items.json`, and deletes the rejects.

## Layout

```
design-vault/
├── BRIEFS.md                 # open requests — what to hunt next
├── _inbox/                   # staged candidates awaiting your review
│   └── <collection>/<batch>/ # one hunt = one batch (images + items.json)
├── app/                      # the local app (serve.py, sync.py, index.html, app.js, ai.js, create.*)
├── index/                    # picture search + small previews (made by scripts/index.py)
├── collections/              # the approved, permanent library
│   ├── logos/
│   ├── posters/
│   ├── passports/
│   ├── currency/
│   ├── interface-design/
│   └── inspiration/
└── scripts/
    ├── hunt_commons.py       # search + download from Wikimedia Commons
    ├── hunt_archives.py      # fill a folder from specialist archives, with years
    ├── hunt_url.py           # pull in a Pinterest board / Are.na channel / any page
    ├── hunt_screenshot.py    # capture live rendered UI as sliced screenshots
    ├── storyboard.py         # video → key frames with timecodes
    ├── index.py              # picture search index + previews
    └── vault.py              # review gallery + approve/reject + tag + browse
```

Each collection folder holds the approved images plus an `items.json` catalog —
so the provenance of every file survives even after the inbox batch is gone.

## Use it from your coding agent (MCP)

Modeled on [inspomcp.dev](https://inspomcp.dev): the vault is also an MCP server, so
Claude Code / Cursor / Claude Desktop can consult your references *before* writing UI.

```bash
pip3 install mcp pillow
claude mcp add design-vault -- python3 ~/design-vault/design-vault/mcp/server.py
```

Tools: `recommend(brief)` (start here — exemplars + palette lean + composition guidance),
`search(query, collection, color, tag)`, `get_item(file)` (returns the actual image),
`find_similar(file)`, `get_filters()`, `list_boards()` / `get_board(name)`, and
`annotate(file, notes)` — the one write tool, so an agent with vision can leave a
DESIGN.md-style note on an item and the hive gets smarter with use.

Ask it to design from a board: *"Use my Swiss night board to design a pricing page."* The
`create_brief` tool gives it the direction and the pictures to look at.

## Tagging & years

Tagging is a first-class part of the catalog — every item carries a `year` (the
design's year, extracted from Commons metadata or the title, best-effort) and a
`tags` list. The hunter can stamp a whole batch (`--tags "swiss-style,grid"`),
and `vault.py tag` curates after the fact:

```bash
# Fix a wrong year (scrapers often pick up the upload date, not the design date)
python3 design-vault/scripts/vault.py tag logos --match mobil --year 1964 --add "chermayeff-geismar"

# Tag every entry in a collection
python3 design-vault/scripts/vault.py tag posters --match "" --add "typography,grid"
```

`vault.py browse` renders the whole approved library (`browse.html`) grouped by
collection, sorted by year, with decade filter chips.

## Commands

```bash
# Hunt: 12 candidates for the currency collection
python3 design-vault/scripts/hunt_commons.py \
  --collection currency --query "Swiss franc banknote" --count 12

# Fill a folder from specialist archives: gather, look at the sheets, stage the numbers you like
# (the plan format and every source are described at the top of the script)
python3 design-vault/scripts/hunt_archives.py gather plan.json /tmp/work
python3 design-vault/scripts/hunt_archives.py sheets /tmp/work
python3 design-vault/scripts/hunt_archives.py stage /tmp/work 1-20,24,31

# Saw a great collection online? Pull it in (Pinterest board / Are.na channel / any page)
python3 design-vault/scripts/hunt_url.py \
  "https://www.pinterest.com/<user>/<board>/" \
  --collection posters --tags "brutalism" --count 30

# Build the review gallery from everything pending in the inbox
python3 design-vault/scripts/vault.py review

# Apply a decision to a batch
python3 design-vault/scripts/vault.py resolve currency/2026-08-09-swiss-franc \
  --keep 1,4,7 --rest reject
```

## Offline access — everything together

The repo *is* the offline database: clone it and every approved image plus its
metadata is on your disk. Three layers, all committed and always in sync:

1. **Files** — `collections/<name>/` folders you can browse in Finder.
2. **`vault.db`** — one SQLite database over the whole library (collection,
   title, year, tags, license, artist, source). Rebuilt automatically on every
   resolve/tag; query it from anything that speaks SQLite:

   ```sql
   SELECT title, year FROM items WHERE tags LIKE '%swiss-style%' ORDER BY year;
   SELECT collection, COUNT(*) FROM items GROUP BY collection;
   ```

3. **`browse.html`** — open it straight from the local clone (images load from
   the repo folders, no network) for the visual, decade-filterable view.

To keep a machine current: press **Sync** in the app. On iPhone/iPad, a git client like
Working Copy gives you the same folders and galleries offline.

## Ground rules

- **Provenance always** — no image enters `collections/` without `source_url` and
  `license` in the catalog. If the license is unclear, it stays out or gets flagged.
- **Reference, not reproduction** — passports and banknotes are collected as
  design reference (engraving, guilloché, typography, layout systems). Specimen
  and declassified/superseded designs are preferred.
- **Interface design** — screenshot-heavy sources (Dribbble, Mobbin, live products)
  are captured per-brief in a session; same inbox → review flow applies.
