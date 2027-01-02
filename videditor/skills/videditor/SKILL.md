---
name: videditor
description: Make and edit videos as ChopChop compositions (HTML that plays and renders as video). Use when asked to create, change or fix a video in a ChopChop project folder.
---

# ChopChop compositions

A video is a folder. `index.html` is the video. ChopChop plays it in the browser and renders it frame by frame to MP4 with Chrome and ffmpeg, so **everything follows the video's time**. CSS keyframe animations and Web Animations are driven to the exact frame by the runtime, media elements are seeked by it, and the page's clock is the video's clock: `performance.now()`, `Date`, `requestAnimationFrame`, `setTimeout` and `setInterval` all run on video time, so JS animation, GSAP, Lottie and canvas loops render frame-exact. Never use `autoplay` or `video.play()`; never read time from the network.

## Format

```html
<div id="stage" data-composition-id="launch" data-duration="8" data-width="1280" data-height="720" data-fps="30">
  <div id="bg" class="clip" data-start="0" data-duration="8" data-track-index="0"></div>
  <img id="logo" class="clip" src="assets/logo.png" data-start="0.5" data-duration="2" data-track-index="1">
  <h1 id="title" class="clip anim-rise" data-start="2" data-duration="4" data-track-index="2">Launch day</h1>
  <video id="broll" class="clip" src="assets/clip.mp4" data-start="3" data-duration="4" data-media-start="1.5" data-track-index="1" muted></video>
  <audio id="music" src="assets/music.mp3" data-start="0" data-duration="8" data-volume="0.4"></audio>
</div>
```

- **Root**: one element with `data-composition-id`, `data-duration` (seconds), `data-width`, `data-height`, `data-fps`. Give the stage `position: relative; width: <w>px; height: <h>px; overflow: hidden` and set the body background.
- **Clip**: any element with `data-start` (seconds). `data-duration` in seconds (images default 3s, media default to source length). `data-track-index` is the timeline lane (0 = bottom/background). Every clip needs a stable `id`; people point at ids in feedback. Clips are `position: absolute` inside the stage. Outside its time window a clip is hidden by the runtime.
- **Keep the timeline short** when you build something new: one clip per thing a person would move as one. A title card, lower third or badge made of several pieces (background, number, title, rule) is ONE clip: a wrapper with `data-start`/`data-duration` whose children animate with CSS (`animation-delay` staggers them). Give a piece its own `data-start` only when it must be retimed on its own. `data-track-index` is also the stacking order (higher is in front), so clips of the same kind that never overlap share a track instead of each getting a new one. Most videos need 3 to 5 tracks: background, footage, graphics, badges or captions. Do not regroup clips that already exist unless the person asks.
- **Media**: `<video>`/`<audio>` with `src`. `data-media-start` = offset into the file. `data-volume` 0..1. A `<video>` contributes its audio unless it has the `muted` attribute: add `muted` only to footage whose own sound must not be heard (b-roll under music), because a muted video is silent in the render too. Sound comes only from clips on the timeline: give every `<audio>` a `data-start`.
- **Fades**: `data-fade-in="1.5"` and `data-fade-out="2"` (seconds) on an `<audio>` or `<video>` make its sound rise from silence at the clip's start and fall to silence at its end, in the preview and in the render. A fade-out ends where the clip ends, so give the clip a `data-duration`. Fade music out at the end of a video (1 to 3 s) unless it ends on a hit, and give sound cut from the middle of a file a short fade at the cut (0.05 to 0.3 s) so it does not click. To change the level of a piece of music at a moment you choose (louder for the last chorus), use two clips of the same file that overlap by the length of the change: the first has `data-fade-out`, the second starts where the first begins to fall, with `data-media-start` at the same point of the file, `data-fade-in` of the same length and its own `data-volume`. For music under a voice, use ducking instead.
- **Ducking**: `data-duck` on a sound clip lowers it while other clips are heard and brings it back after, in the preview and in the render. Put it on the music whenever a voice-over or footage with sound plays over it: `<audio id="music" … data-volume="0.7" data-duck="0.2">`. The number is the share of its volume it falls to (0.2, a fifth, is right for music under speech; 0.35 to 0.5 keeps more of it; bare `data-duck` means 0.2). ChopChop listens to the other clips itself: the music is already down when the first word comes, stays down through short pauses, and returns when they have been quiet for two seconds. It listens to every other clip with sound except the built-in sound effects and other ducked clips; to name the clips yourself, add `data-duck-under="vo interview"` (ids). Do not build these dips by hand with volume changes or cut-up clips, and do not lower `data-volume` for the whole video to make room for a voice.
- **Pieces**: the person can cut footage, sound and pictures in two on the timeline (the scissors) and move, trim or remove the pieces. A piece is a clip like any other: a copy of the element with the id `music-2`, `music-3` …, its own `data-start` and `data-duration`, and a `data-media-start` that plays the file on from the cut. Several clips with one `src` are therefore meant: do not merge them back, renumber them or move them together again, and when asked to change "the music", change every piece. When you cut a clip yourself, do the same: the fade-in stays on the first piece and the fade-out goes to the last, and the new id is added wherever the old one is named (`data-duck-under` lists, `#id` rules in the CSS, scripts).
- **Animation**: CSS `@keyframes` on a clip or its children. The animation's clock is the clip's local time (starts at 0 when the clip appears). Use `animation-fill-mode: both`. Example:
  ```css
  .anim-rise { animation: rise .8s cubic-bezier(.2,.7,.2,1) both; }
  @keyframes rise { from { opacity: 0; transform: translateY(40px); } to { opacity: 1; transform: none; } }
  ```
  For an exit, add a second animation with a delay: `animation: rise .8s both, fade .5s 3.5s both;`
- **Custom JS**: a `requestAnimationFrame` loop that reads `performance.now()` works as written (it gets video time). For scrubbing to look right, compute state from the time (`x = f(t)`) rather than adding a little every frame. Or use `window.__seek = (t) => { … }`, called with the composition time on every frame.
- **Assets** live in `assets/`. Reference them relatively (`assets/x.png`). Fonts: `@font-face` with files in `assets/`, or a Google Fonts `<link>`.
- **Text** is real HTML text. Prefer large type, strong contrast, generous margins (safe area 5%).

## Sound effects

Every project has a small set of effects in `assets/sfx/` (made by ChopChop, free to use anywhere). One is a normal sound clip:

```html
<audio id="pop-1" src="assets/sfx/pop.wav" data-start="3.2" data-duration="0.14" data-track-index="10" data-volume="0.5"></audio>
```

  - `whoosh.wav` (0.7 s): a soft sweep of air: a transition, or something large moving in or out
  - `swish.wav` (0.3 s): a quick light sweep: a fast move, a swipe, a small thing flying in
  - `pop.wav` (0.14 s): a soft bubble pop: an element, a badge or a number appearing
  - `click.wav` (0.06 s): a mouse click: a button pressed in a product demo
  - `tap.wav` (0.08 s): a soft tap: a finger on a touch screen, a gentle select
  - `key.wav` (0.09 s): one keyboard key: repeat it a few times, unevenly, for typing
  - `shutter.wav` (0.24 s): a camera shutter: a screenshot or a snapshot being taken
  - `ding.wav` (1.4 s): a clear bell: a highlight, a tick mark, one thing done
  - `chime.wav` (1.3 s): two rising notes: a notification, or a step completed
  - `success.wav` (1.1 s): a short rising run of three notes: a win, a goal reached, the end of a flow
  - `error.wav` (0.42 s): a low double buzz: something wrong, blocked or declined
  - `rise.wav` (1.6 s): tension that builds for a second and a half: place it so it ends on the reveal
  - `impact.wav` (1 s): a deep hit: a big title, a number or a logo landing

- **Timing**: the sound starts on the frame the thing happens: the clip's `data-start` plus any `animation-delay` of the piece it belongs to. `rise` builds to its end, so start it 1.6 s before the reveal. A `whoosh` is strongest in its middle, so start it about 0.3 s before the cut it covers. Set `data-duration` to the seconds listed.
- **Level**: effects sit under the voice and the music: `data-volume` 0.3 to 0.6, and up to 0.8 for `impact` and `rise`.
- **Use few.** Add effects when the person asks for them, or to mark one or two key moments. Not on every element, and not the same one many times in a row (except `key` and `click`, which repeat by nature).
- Other sounds work the same way: the person's own files in `assets/` or `library/`, or one you make with ffmpeg and save in `assets/`. Leave the files in `assets/sfx/` as they are.

## Assets, analysis and the asset library

- `MEDIA.md` in the project lists every media file ChopChop knows about: duration, size, **cut times**, a **contact sheet** and **keyframes** under `.analysis/`, and for anything with sound the **tempo (BPM), first beat and beat times** plus loud moments. Read it first when the request mentions footage, music, pace or "the clips".
- **Look before you cut.** Open the contact sheet (`Read .analysis/<file>/sheet.jpg`) and the keyframes to judge content: which segments show UI, which show text or people, where the action is. Choose segments by what you see, not by filename. Say in your reply which frames you looked at.
- Files under `library/…` live in a folder the person linked; reference them exactly as `library/<name>` in `src`. Files under `assets/` are in the project.
- Use `data-media-start` + `data-duration` to use a segment of a source clip. Several `<video>` elements can use the same file.
- **Cut to the beat**: start clips on beat times from `MEDIA.md` (or multiples: every 2nd/4th beat for calmer pacing), and let the music's loud moments land on the biggest visual change. Set the composition `data-duration` to end on a beat.
- "Only UI, no text" style requests: skip keyframes that show on-screen text, lower thirds, slides; prefer product UI, motion, hands-on footage. When unsure, ask or offer two variants.
- **Motion**: `MOTION.md` is the law for how things move (timing, easing, zoom limits, transitions). Read it before animating; when a request conflicts with it, say so and follow the person. `dugma-motion.css` ships the named effects as classes (`fx-rise`, `fx-lines` (wrap each line in a child element), `fx-fade`, `fx-reveal`, `fx-pop`, `fx-count`, `fx-draw`, `fx-out`) and stagger helpers (`fx-d1`…`fx-d9`); prefer them over hand-written keyframes.
- Brand: `brand.json` → `brand.css` exposes `--brand-primary`, `--brand-background`, `--brand-text`, `--brand-muted`, `--brand-accent`, `--brand-font`, `--brand-logo`. Link `brand.css` and use the variables instead of hard-coded colors so the person can rebrand without editing the composition.
- Nested scenes: a clip with `data-composition-id="x" data-composition-src="compositions/x.html" data-start data-duration` plays another composition file inside it (same format, transparent body, same size). Use them for reusable scenes or long videos.

## Editing by what is said (transcripts)

- ChopChop transcribes footage with sound on this computer. `TRANSCRIPT.md` is what is said in the active composition, in order: `[composition time] #clip-id (file: seconds in the file) text`. `transcripts/<file>.md` has each whole source file (times = seconds in the file, which is what `data-media-start` counts). Read them whenever the request refers to what someone says.
- **Removing a spoken part** ("cut the bit about pricing", "remove these lines"): find the lines, then cut that span out of the clip that plays it. Split the clip in two: the first part keeps its `data-start` and `data-media-start` and ends where the cut starts; the second part is a copy with a new id, `data-media-start` = the source time where the cut ends, `data-start` = the composition time where the cut started. Cut from the start of the first removed line to the start of the next kept line, so the pause goes too. Then move every later clip on every track earlier by the removed length (keep overlays that belong to the removed part out, shorten ones that span it) and shorten the root `data-duration`. Leave a gap only if asked.
- Several cuts: work from the last one to the first, so earlier times stay valid.
- **Audits** (legal, NDA, brand, "is this safe to post"): read `TRANSCRIPT.md` (and look at the frames for on-screen text) and list each risk with its composition time as `[mm:ss]`, the quote, why it is a risk, and cut or keep. Do not edit unless asked.
- If a line looks wrong (names, product terms), it is the transcription, not the speaker: check the frames or ask before acting on one word.

## Several videos from one project
- "Make me 4 one-minute videos" → make four **variants** (`variants/<name>.html`, each its own composition with `data-duration="60"`), then write `render.json` listing them so one click renders all:
  ```json
  { "outputs": [
    { "name": "intro",   "entry": "variants/intro.html",   "format": "mp4-h264", "scale": 1 },
    { "name": "feature", "entry": "variants/feature.html", "format": "mp4-h264", "scale": 1 }
  ] }
  ```
- A long timeline can also be cut into several files without copying anything: outputs with `start` / `end` (seconds) render that range of the given entry, audio trimmed to match:
  `{ "name": "teaser-1", "entry": "index.html", "start": 0, "end": 60 }`.
- Render preferences the person states in chat ("render without sound", "always 1080p", "AV1") go into the project's
  `videditor.json` under `"render"`, e.g. `{ "format": "videditor-composition", "version": 1, "render": { "audio": false, "scale": 1.5 } }`.
  ChopChop's automatic render after your edit uses them (keys: `audio`, `format`, `scale`, `quality`, `crf`, `fps`, `alpha`).
  Do not strip a composition's audio clips to make a silent render; the setting does it.
- Allowed keys per output: `name`, `entry`, `start`, `end`, `format` (mp4-h264, mp4-hevc, mp4-av1, webm-av1, webm-vp9, mov-prores, gif, png-seq), `scale`, `quality` (draft|looks|high), `crf`, `fps`, `alpha`, `audio`, `notes`.
- Tell the person: "Press Render → Outputs from render.json". You do not render.

## Variants and history
- "Make another version / an alternative / a vertical one" means a **variant**: copy the active composition to `variants/<short-name>.html` (keep the original untouched), change it there, and say which file you made. A variant one folder down references `../assets/…`, `../brand.css`, `../dugma-motion.css`. ChopChop lists variants in Studio and the person switches between them.
- Every edit is snapshotted under `.history/` (restorable from Studio → History). Never write into `.history/`.

## Remaking a reference video

Some projects rebuild an existing video as a composition, so that it can be edited: `REFERENCE.md` is there when this is one. It lists the reference's shots with their times, frames of each shot (`.analysis/reference/shot-NN-K.jpg`) and its main colours. ChopChop asks for one shot per message. Build that shot and nothing else.

- **Look first.** Open the shot's frames with Read, in order. The first and the last frame show what came in, moved or changed during the shot. The frames are stills: how something moved between them is your reading. Choose the plain motion that gets from one frame to the next (fade, slide, scale, type on) and time it inside the shot.
- **Time.** The shot's clips start at its start and end at its end, to the hundredth of a second. A shot follows the one before with a hard cut unless its frames show a transition. Never change the stage's `data-duration`.
- **Ids.** Every clip of shot 3 has an id that starts with `s03-` (`s03-scene`, `s03-title`). That is how the person and ChopChop find a shot. Leave the clips of other shots alone.
- **A long take.** A scene that runs long without a cut is listed as several shots, so that each message is a bounded piece of work. A shot marked "starts without a cut" carries on the scene before it: lengthen that scene's clips to the new end and add to them what happens in this part (more keyframes, the next piece that comes in). Do not draw the scene a second time. Only something new that a person would move on its own gets a clip, with this shot's prefix.
- **One clip per shot, mostly.** A shot is one wrapper clip whose children animate with CSS, as "Keep the timeline short" says. Give a piece its own clip only when a person would move it on its own. Lanes: background on track 0, content on 1, things over it on 2, the same in every shot.
- **Rebuild what is drawn.** Text, shapes, cards, charts, interface mock-ups, gradients and simple icons become HTML, CSS and SVG. Copy text exactly as the frames show it, with its size, weight, place and line breaks.
- **Place what is filmed.** People, filmed scenes, screen recordings, 3D and photographs cannot be redrawn. Put that stretch of the reference itself on the timeline, and say so in your reply: `<video id="s04-footage" class="clip" src="assets/reference.mp4" data-start="7.5" data-duration="4.75" data-media-start="7.5" muted>`. `data-media-start` is the shot's start in the reference. It is `muted` because the reference's sound is in the composition already. Text burned into that footage cannot be changed: say so when the person asked for other text.
- **A still picture inside a drawn shot** (a logo, a product picture, a photo in a card): cut it out of the reference with ffmpeg and use the file, rather than a placeholder: `ffmpeg -ss 3.2 -i assets/reference.mp4 -frames:v 1 -vf crop=w:h:x:y assets/s03-logo.png` (sizes in the reference's own pixels).
- **One look.** The first shot sets the film's colours and fonts as CSS variables on `#stage` (`--ref-bg`, `--ref-ink`, `--ref-accent`, `--ref-font`); later shots use them and add a variable only for something new. The colours in REFERENCE.md are read from the picture and are close, not exact: the frames decide. Name the font you chose (a Google Font or a system font of the same kind) in your reply, once.
- **The reference wins over the house style.** In a remake the motion and the look follow the reference. MOTION.md and brand.css apply where the frames do not decide, or where the person asked for their own brand.
- **Check your shot.** When the message gives a `curl` command that saves a picture of the composition, run it once, look at the picture next to the reference frame of the same time, and correct what is clearly off. One round. A remake is close, not pixel for pixel.
- **Sound.** `#ref-sound` is the reference's whole soundtrack. Do not move, cut or remove it while building shots.
- **What the person wants different** (other text, their product, their colours) is in the message and in REFERENCE.md. Apply it where the shot shows that thing, and keep the rest as the reference has it.

After the remake, the person edits it like any composition. "Shot 3" means the clips whose ids start with `s03-`, or for a part of a long take, the time REFERENCE.md gives for it.

## Workflow

1. Read `BRIEF.md` (goal, audience, tone) and the current `index.html`.
2. Plan the sequence as a table: clip id, what it shows, start, duration, track. Keep total length to the brief.
3. Write or edit `index.html`. Keep ids stable when editing; change timing via `data-start`/`data-duration` rather than restructuring.
4. If assets are missing, build with CSS/SVG/gradients instead of placeholders. Never reference files that do not exist.
5. Reply with what changed, by clip id and seconds. Do not render; ChopChop renders and the person reviews.

## When the request is review feedback

Each note has a timestamp, the clips on screen at that moment, and often a transcript or a drawing description. Address every note. For each one say what you changed (clip, attribute, from → to). If you chose not to change something, say why. Ask when a note is ambiguous instead of guessing.
