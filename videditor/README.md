# ChopChop

Make videos with your agent, render them frame-exact, review them with timestamped notes, repeat.

ChopChop is a self-hosted take on two tools: an agent-first video editor in the spirit of
[HyperFrames Studio](https://hyperframes.studio) (the video *is* HTML; an agent writes it; a renderer
turns it into MP4) and a review workspace in the spirit of [Flask](https://flask.do) (talk, draw and
point at the frame; the agent reads the notes and ships the next version). Everything runs on your
machine: a zero-dependency Node server, your installed Chrome, ffmpeg, and an agent on your own
subscription: Claude Code (a Claude account) or Codex (a ChatGPT account). No other accounts, no credits.

## What's inside

**Studio** (`#/studio/<project>`)
- **Composition engine.** A video is a folder whose `index.html` is the composition. Clips are
  elements with `data-start` / `data-duration` / `data-track-index`; animations are plain CSS
  keyframes or Web Animations; media are `<video>` / `<audio>` tags. `engine/runtime.js` makes the
  page deterministic: for any time `t` it sets every clip's visibility, every animation's current time
  and every media element's position, so the preview, the timeline and the renderer all agree.
- **Agent chat.** Type what you want. The server runs **Claude Code** (`claude -p …`) or, for a ChatGPT
  account, **Codex** (`codex exec …`) inside the project folder with a skill that teaches it the format
  (`skills/videditor/SKILL.md`). The picker under the message box says which; see [Claude or ChatGPT](#claude-or-chatgpt). You see every file it
  edits as it works; the preview reloads live. Click an element in the preview to talk about it
  ("About `#title`: make it bigger").
- **Run-through.** Press Run-through (R): the video plays from the start and you just talk, drawing
  if you like, as it runs. Every remark is pinned to the moment it was said and to the cut on screen (the
  brief also names the cut just before it, for fast cuts). When the video ends, all of it goes to the
  agent in one go. Press R to start it.
- **Timeline.** Lanes per track; drag a clip to move it, drag an edge to trim. The scissors (B) cut footage,
  sound and pictures in two where you click, and S cuts at the playhead; each piece is a clip of its own to
  move, trim or remove (Delete). Click the empty space between two clips and press Delete to close that gap:
  the rest of the row moves earlier. `,` and `.` move the selected clip one frame, and ⌘Z takes back the last
  edits made by hand. Edits are written straight into `index.html` by element id. Layers panel and a numeric inspector for exact values. Files panel
  with an in-app editor for `index.html`, CSS and `BRIEF.md`.
- **Renderer.** `lib/render.mjs` drives Chrome through Playwright, frame-exact, no dropped frames:
  - *Parallel*: the film is cut into chunks; several Chrome workers (one per spare core) take chunks from a
    queue, capture them through CDP and encode them, and the chunks are joined without re-encoding, with
    the composition's audio mixed in.
  - *Virtual clock* (`engine/clock.js`): `performance.now`, `Date`, `requestAnimationFrame` and timers follow
    the video's time, in the preview and in every worker, so JavaScript animation renders exactly.
  - *Unchanged frames* (holds, end cards) reuse the previous capture: the runtime knows when no animation,
    DOM change, video or script could have changed the picture.
  - *Footage*: clips get a cached render copy with every frame a keyframe at the composition's frame rate,
    so each seek costs ~30 ms instead of up to half a second; the frame is captured only once the browser
    has presented it. A copy is as large as the render draws the clip (the exported frame; more for a clip
    the page crops or enlarges; the file's own size for a clip the page gives no size), never larger than
    the file. A clip with transparency (a WebM with an alpha channel, ProRes 4444) gets a VP9 copy that
    keeps it, so a transition that lets the layer below show through renders as it previews. Copies unused
    for 30 days are deleted.
  - Measured against HyperFrames on the same machine and films (10 s, 1080p30, CRF 18, each tool with the
    browser it prefers; ChopChop first). On a 14-core Apple M4 Pro, HyperFrames 0.10.62: interface motion
    4.7 s vs 8.2 s, a picture drawn by script 6.1 s vs 8.1 s, footage 7.7 s vs 8.0 s. On a 4-core Linux
    machine without a graphics card, HyperFrames 0.10.68: 9.8 s vs 11.5 s, 19.9 s vs 23.6 s, 16.3 s vs
    15.1 s, with the same moment on every frame. `chopchop bench --hyperframes` measures both on your
    computer. `VD_PROFILE=1` logs where render time goes; `VD_NO_REUSE=1` turns unchanged-frame reuse
    off for comparison.

**Assets and media analysis**
- Link any folder on your computer (**Studio → Assets**, or when creating a video). ChopChop watches it:
  anything you drop in is picked up and analyzed. Each video gets its **cut times**, a **contact sheet** and
  **keyframes** (the agent opens them to judge content: UI vs text vs people); anything with sound gets a
  **tempo estimate, first beat and beat grid**, plus loud moments. All of it is written to `MEDIA.md` in
  the project and into the agent's context, so you can say *"cut `library/demo.mp4` to the music, UI shots
  only, no text on screen, 15 seconds"*. Use files as `library/<name>` in compositions; `assets/` is the
  project's own folder. **Insert at playhead** drops a clip onto the timeline without the agent; the beat
  grid can be shown on the ruler.

**Brand kit and templates**
- `brand.json` → `brand.css` with `--brand-primary`, `--brand-background`, `--brand-text`, `--brand-muted`,
  `--brand-accent`, `--brand-font`, `--brand-logo`. Edit it in **Studio → Brand**; templates and the agent
  use the variables, so rebranding never touches the composition. Templates: blank, teaser (title, three
  features, call to action). Formats: 16:9, vertical 9:16, square.

**Variants and history**
- A project can hold several compositions: the main one plus `variants/*.html`. Switch in the Studio top bar,
  create one from the current composition, or ask the agent ("make another version that is warmer"). Each
  render notes which variant it came from.
- **History** (Studio tab): a snapshot of the composition before and after every change (timeline drags,
  Files edits, agent runs), with one-click restore.

**Export**
- Formats: MP4 H.264 (plays everywhere), MP4 HEVC, MP4 or WebM **AV1** (smallest files), WebM VP9 (with
  transparency), MOV ProRes 4444 (for editing, with alpha), GIF, PNG sequence. Only formats your ffmpeg
  can encode are offered (Homebrew's ffmpeg has all of them).
- Quality draft / normal / high maps to a per-codec CRF; **Advanced** exposes CRF, a bitrate cap (Mbps),
  frame rate, audio on/off and transparent background.
- Size: composition, 720p, 1080p or 4K (supersampled, text stays crisp), or **Render all sizes**.
- **What**: the whole composition, an in/out range (I / O on the timeline), all variants in one queue, or the
  outputs listed in `render.json`. Ask the agent "make me 4 one-minute videos" and it creates four variants
  plus a `render.json`; one click renders all four. A long timeline can be cut into files with `start`/`end`.
  Each render becomes a version in Review (ProRes and GIF show a download instead of a player).
- **Auto-render** (checkbox next to Render, on by default): after the agent changes the composition, Studio
  renders it in the background without you pressing anything. It uses `render.json` when present, otherwise
  your last Render settings. Rendering never blocks: a progress pill sits in the transport, the chat shows
  "⏳ Auto-rendering v5…" then "✅ Auto-rendered v5 · Review", and a toast lets you jump to the new version.
  Nothing renders when the agent only answered a question, or when it already rendered itself.

**Review** (`#/p/<project>`)
- Frame-accurate player, timestamped notes pinned to a moment or a range, **drawings** on the frame
  (brush) that replay in sync, **voice notes** transcribed live with *pointing phrases*
  ("this", "here") logged against the video time and a captured frame each.
- Each note records which clips were on screen. Versions, side-by-side / wipe **compare**, open/done,
  threads, tags, reference images.
- The **Send** menu hands the open notes to the agent, copies a brief for any other agent, copies the
  link, or shows the file in Finder. **Copy prompt** builds a brief for any agent. The **MCP server** (`mcp.mjs`) lets Claude Code or Codex read
  feedback, fetch annotated frames, post replies, **render the next version** and wait for new notes.

## Install (command line, for now)

ChopChop runs on your Mac and opens in your browser. One command installs it (Node, ffmpeg, Chrome and
Claude Code if missing; needs Homebrew). No GitHub account needed: the repository is public. To edit with a
ChatGPT account instead, put `CHOPCHOP_AGENT=chatgpt` in front of `bash` (it installs Codex; `both` installs the two).

```bash
curl -fsSL https://raw.githubusercontent.com/avi-ashkenazi-deel/avideos-releases/Videditor/videditor/install.sh | bash
```

It downloads only ChopChop's folder to `~/.chopchop` and adds the **`chopchop`** command:

| Command | What it does |
|---|---|
| `chopchop` | gets the latest version, starts ChopChop and opens it (already running: just opens it) |
| `chopchop stop` | stops it |
| `chopchop update` | gets the latest version now (restarts it if running) |
| `chopchop status` | running or not, version, where your work is |
| `chopchop logs` | the last lines of the log |
| `chopchop bench` | times a render on your computer; `--hyperframes` compares with HyperFrames on the same films |

Your videos, renders and notes live in **`~/ChopChop`**; updates never touch it. Run `claude` once to sign in to
Claude Code, or `codex login` to sign in with ChatGPT. Everything you push to the `Videditor` branch reaches people the next time they run `chopchop`.

## Mac app (later: download, drag to Applications, updates itself)

ChopChop ships as a Mac app: download, drag to Applications, open. It runs in its own window and carries
everything it needs: its own engine, ffmpeg, a headless Chrome for rendering, and whisper for turning voice
notes into text on the Mac (voice never leaves the machine). The one thing people install themselves is
the agent, because it runs on their own account: **Claude Code** (`npm i -g @anthropic-ai/claude-code`, then
`claude` once to sign in) or, for ChatGPT, **Codex** (`npm i -g @openai/codex`, then `codex login`). Their videos, renders and notes live in **`~/ChopChop`**; updates never touch it.

**Updates.** The app checks for a new version when it opens and every few hours, downloads it in the
background, checks its checksum (and, on signed builds, that it is signed by the same developer), then shows
**Restart to update** in the top bar. If they keep working, it installs when they quit. Auto-update can be
turned off in the account menu; the app menu has **Check for Updates…**.

**Publishing a release** (from your Mac, after committing):

```bash
node videditor/tools/release.mjs 0.4.0 "What changed, in one line" "Another line" --push
```

The tag `videditor-v0.4.0` triggers `.github/workflows/videditor-mac.yml`, which builds the app for Apple
Silicon and Intel on a GitHub Mac runner (bundling ffmpeg, headless Chrome, whisper and its model), signs and
notarizes it, and publishes a GitHub release with the `.dmg` (for first installs), the `.zip` files and
`latest.json` (the update feed). Installed apps pick it up from there. Only tagged releases ship.

**One-time setup** (repository → Settings → Secrets and variables → Actions):

| Secret | What |
|---|---|
| `MAC_CERT_P12_BASE64` | Developer ID Application certificate (.p12), base64 |
| `MAC_CERT_PASSWORD` | its password |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | for notarization |

Without them the workflow still builds, but the app is unsigned: people must right-click → Open the first
time, and updates are checked by checksum only. Installed apps read the feed from this repository's latest
release; a private repository's release files need a login to download, so either publish releases where
your team can reach them (set the `VIDEDITOR_UPDATE_FEED` variable to that `latest.json`) or make the
repository internal/public. Building locally on a Mac: `cd videditor/desktop && npm install && node
scripts/fetch-vendor.mjs --arch arm64 && npm run dist:mac`.

Your own checkout stays a developer copy (browser at localhost:8787, `git pull` to update).

## Run it

Requirements: Node 22+, ffmpeg, Google Chrome (or Edge), and an agent: Claude Code
(`npm i -g @anthropic-ai/claude-code`) or Codex for ChatGPT (`npm i -g @openai/codex`, version 0.115 or newer).

```bash
cd videditor
npm install                 # once: playwright-core, which drives your installed Chrome
node server.mjs             # http://localhost:8787
```

The first start creates a demo project and renders it (a few seconds). Open it in **Studio**, drag the
title on the timeline, ask the agent to change something, press **Render**, then open **Review**.

Env: `VIDEDITOR_PORT`, `VIDEDITOR_DATA` (default `videditor/data`), `VIDEDITOR_NO_DEMO=1`,
`VIDEDITOR_CLAUDE_BIN` and `VIDEDITOR_CODEX_BIN` (path to the `claude` / `codex` binary if it is not on PATH),
`VIDEDITOR_AGENT` (`claude` or `chatgpt`: the agent for projects where none was picked).

Optional, so the agent can also work from the Review side (answer notes, render):

```bash
claude mcp add videditor -- node /absolute/path/to/videditor/mcp.mjs
```

```bash
codex mcp add videditor -- node /absolute/path/to/videditor/mcp.mjs
```

### Claude or ChatGPT

The Studio chat works with either. Each runs on this computer, signed in to your own account.

| | Claude | ChatGPT |
|---|---|---|
| Program | Claude Code | Codex (0.115 or newer) |
| Install | `npm i -g @anthropic-ai/claude-code` | `npm i -g @openai/codex` |
| Sign in, once | `claude`, then `/login` | `codex login` |

- **Which one a project uses.** The picker under the message box. A project where nothing was picked uses the
  one that is installed (Claude Code when both are), so a computer with only ChatGPT works without a setting.
- **A conversation stays with its agent.** Switching the picker starts a new conversation; the files are kept.
- **What Codex may do.** It can write in the project folder only (its own sandbox), and it can use the network.
- **Jam** boards are read through Claude Code's connector, so that part needs Claude Code.
- If a message fails, the error card says what to do, and **Run diagnostics** shows the version, the sign-in and a
  one-line test of the agent that is picked.

Optional, so the agent can bring files in from Jam (boards, decks and design files):

1. In Jam, open **Connect AI** and copy the Claude Code command it shows (Jam works with Claude Code, not with Codex).
2. Run that command in a terminal. It adds Jam to Claude Code for your user, under the name `dugma-jam`.
3. In Studio, paste a board link in the chat and say what you need, for example "use the hero image from
   this board as the opening shot". The agent lists the board's images and videos, saves the ones you asked
   for into `assets/`, and uses them.

ChopChop finds the connection by itself on the next message; there is nothing to set in ChopChop. The agent
can only read from Jam (boards, files, comments): it cannot change a board. If Jam is not connected, the
agent says so and repeats these steps.

## The loop

1. **New video** → name + brief + format. A blank composition is created under `videditor/projects/`
   and Studio opens with your brief as the first message.
2. The agent writes `index.html` (and assets it builds with CSS/SVG). The preview reloads as it edits.
3. Adjust timing yourself on the timeline, or keep talking to the agent.
4. **Render** → v1 appears in Review.
5. In Review: talk, draw, point. **Copy prompt** (or let the agent use MCP). The agent edits the
   composition and renders v2. Compare. Repeat.

### Remake a video

**New video → Remake a video** starts from a video that exists instead of a brief: the agent rebuilds
it as a composition, so that it can be edited.

1. Choose the video (up to 5 minutes), say what should be different if anything (your product, other
   text, your colours), and tick the box that it is your video or that you have the right to remake it.
2. ChopChop studies it on this computer: where the shots are, frames of each (more of them where more
   happens, up to 12), their main colours, the tempo of the sound. The result is `REFERENCE.md` in the
   project, with the frames in `.analysis/reference/`. The video itself is `assets/reference.*`, and
   its sound is one clip on the timeline (`#ref-sound`).
3. **The look.** One run of the agent writes `shots/look.css`: the film's colours and fonts, and a
   class for everything that comes back in several shots. This is what keeps the shots one film.
   A font that is not on every computer is saved as a file in `assets/`, so the preview and the
   render show the same letters with or without a connection.
4. **The shots, side by side.** Every shot is a composition file of its own (`shots/s03.html`), and
   `index.html` plays them one after another. Four agents build at the same time, each its own shot
   in its own file, so nothing has to be merged. Text and graphics become HTML and CSS you can edit.
   What was filmed (people, screen recordings, 3D) cannot be redrawn: that stretch of the reference
   is placed as footage, and the agent says so. Before it replies, an agent takes pictures of its
   shot and compares them with the reference frames of the same moments.
5. **The check.** One run looks at the whole film: a sheet with one frame of every shot of the
   remake next to the same sheet of the reference, then every place where one shot carries on from
   another without a cut. Then ChopChop renders v1.
6. The reference is in Review as the first entry, **Reference**. **Compare** puts v1 next to it, and on
   later versions the **Reference** button does the same. What plays there is a copy of the reference,
   written the way a render is. A video file says how its colours are to be read, and players follow
   that in their own ways: a Mac shows a file labelled BT.709 (most videos are) lighter than the same
   colours in a render, which carries no such label. Side by side, a remake with exactly the colours
   of its reference looked darker than it. The copy and the render say the same, so they are read
   alike. The project keeps the file as it came, in `assets/`; in another player on a Mac that file
   can still look a little lighter than the render.

The bar above the message box says where the remake is ("building shots 5, 6, 7 and 8 · 4 of 12
built"), and the chat gets each shot with its frames when it is done. **Stop** ends it at once: the
shots that are built stay, and **Continue** builds the rest. The same happens by itself when an agent
reaches a usage limit (the shots that are under way are left to end) or ChopChop is closed.

On the timeline a shot is one clip (`#s03`): move the shots or change their length there. What is
inside a shot is in its file: "in shot 3, make the title blue" is enough for the agent. A take that
runs longer than 8 seconds without a cut is built as several shots, so that no piece of work is
large. It is split where the picture rests, and both sides are given the frame of that moment to draw.

How long it takes: the same 20 seconds of a motion-graphics film with no cut in it (four shots, all
drawn, nothing placed as footage) took 11 min 42 s with one agent after the other, and 9 to 10
minutes with four side by side (three runs). The shots themselves went from 10 min 54 s to about
3 min 40 s. The look and the check are one run each however long the film is (5 to 6½ minutes
together here), so the longer the film, the more it gains. It is about the same amount of work for
your subscription, done in less time, so a usage limit comes sooner on the clock.
`VIDEDITOR_REMAKE_AGENTS=2` (1 to 8, default 4) sets how many agents build at the same time. At most
60 shots (then the shortest are joined). The frames are read by the agent you picked (Claude or
ChatGPT); nothing else leaves the computer.

## Composition format (short)

```html
<div id="stage" data-composition-id="launch" data-duration="6" data-width="1280" data-height="720" data-fps="30">
  <div id="bg" class="clip" data-start="0" data-duration="6" data-track-index="0"></div>
  <h1 id="title" class="clip anim-rise" data-start="2.2" data-duration="3.8" data-track-index="2">Launch day</h1>
  <audio id="music" src="assets/music.wav" data-start="0" data-duration="6" data-volume="0.5"></audio>
</div>
```

Sound: `data-volume` (0..1), `data-fade-in` / `data-fade-out` (seconds) on any `<audio>` or `<video>`; Studio has the
same three fields for a selected clip. `data-duck="0.2"` on the music lowers it to that share of its volume while
other clips are heard (a voice-over, footage with sound) and brings it back after: Auto-duck in Studio, drawn as
dips in the timeline, and the same curve in the preview and the export. Every project also gets a small set of built-in sound effects in
`assets/sfx/` (pop, click, whoosh, ding, impact and more): add them from the Assets tab, or ask the agent.

Full rules in `skills/videditor/SKILL.md` (that file is also what the agent reads). Any folder with such an
`index.html` can be opened: **New video → Review an existing render → Composition folder**.

## Layout

```
videditor/
├── server.mjs          HTTP server: UI, JSON API, media, runtime injection, render + agent jobs (SSE)
├── engine/runtime.js   seekable composition runtime, injected into the composition page
├── lib/
│   ├── composition.mjs project detection, HTML → clips parser, clip edits, brand, project templates
│   ├── analyze.mjs     media analysis: probe, cuts, keyframes, contact sheet, tempo/beats, MEDIA.md
│   ├── reference.mjs   remake: a reference video studied shot by shot, the files a remake starts from, and what the agents are asked
│   ├── render.mjs      Chrome + ffmpeg frame-exact renderer
│   ├── sfx.mjs         the built-in sound effects, made from sine waves and noise (no recordings)
│   ├── agent.mjs       the agent runners (Claude Code; Codex for ChatGPT) and the agent system prompt
│   ├── prompt.mjs      review brief for agents
│   ├── store.mjs       JSON-file store (projects, versions, feedback, chat)
│   └── media.mjs       ffprobe / ffmpeg helpers
├── mcp.mjs, cli.mjs    agent-side access (MCP tools; CLI for scripts)
├── skills/videditor/   the composition format as an agent skill
├── templates/          blank and teaser project templates (brand variables)
├── examples/launch/    demo composition
├── js/, css/, index.html   front end (vanilla ES modules, no build)
└── tests/              node --test unit tests; Playwright end-to-end
```

Data: `videditor/data/` (renders, frames, voice notes, `db.json`) and `videditor/projects/` (your
compositions). Both are git-ignored.

## Tests

```bash
node --test tests/unit.mjs
node server.mjs &  node tests/e2e.cjs
```

## Limits and next steps

- The agent is Claude Code or Codex, each on your own subscription. A mode that calls a model API directly
  with a key would be a small addition in `lib/agent.mjs`.
- `<video>` clips need a Chrome build with H.264 (your installed Chrome has it; the bundled Playwright
  Chromium does not), which is why the renderer prefers Chrome.
- Nested compositions (`data-composition-src`) play through an iframe per scene; the nested file should
  match the host's size and use a transparent body.
- Tempo detection is an estimate (onset autocorrelation). It is solid on music with a clear pulse and says
  so when it is not; ambient tracks report "no clear beat".
