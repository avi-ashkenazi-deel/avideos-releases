# Changelog

## Unreleased
- Top bar: a video whose composition has the same name as the file shows the name once, with the arrow that opens the composition menu next to it (it used to read "My video | My video"). Renaming the file renames that composition with it. A variant with its own name still shows next to the file name
- Sound fades: `data-fade-in` / `data-fade-out` (seconds) on any sound or footage clip. Heard in the preview, mixed the same way in the render, and drawn on the timeline (the waveform narrows). Select a clip with sound to set Volume, Fade in and Fade out in Studio, or ask the agent ("fade the music out over the last 3 seconds", "bring the music down under the voice"); it knows how
- Sound effects: every project has a small built-in set in `assets/sfx/` (whoosh, swish, pop, click, tap, key, shutter, ding, chime, success, error, rise, impact). Assets tab, Sound effects: play one, or add it at the playhead. The agent knows them too ("add a pop when the badge appears"). They are made by ChopChop itself, so they are free to use in any video
- Export: one mono sound no longer makes the whole video mono. The mix took its shape from the first sound in the composition, so a mono voice-over or effect placed before stereo music flattened the music to one channel. Every sound is now mixed as stereo, and a mono one plays at full level on both sides, as in the preview
- Studio: a selected clip without text no longer shows the word "null" under its fields
- New app icon (the reel, the cleaver and the cut film strip, on cream): in the top bar, on the browser tab and for the Mac app
- Export: no more black videos when footage does not load in the render. A clip that fails is loaded again; if its render copy will not play, the file the preview plays is used (same picture, a slower render); a damaged render copy is made again. A clip that still fails says why (what the ChopChop server answered, what the browser said), with clips that fail for the same reason on one line instead of one line each. If none of the clips load, the render stops at once and says why, instead of taking minutes to make a black video with sound
- Export: the render log names the browser that rendered (Google Chrome, Edge, ChopChop's own Chrome), and a page error that repeats for every clip is logged once, with the file it was for
- Export: a video that comes out without sound now says why, every time: in the "ready" notice, in the chat, in the version notes and on the sound button in Review ("No sound"). The reasons: sound turned off for the render, turned off for the project in `videditor.json`, all the footage muted in the composition, no sound clip on the timeline, or sound that could not be used. The Render window says it before you render ("Sound from talk.mp4, music.wav" or "This render will have no sound: …")
- Export: unticking Sound is for that one render. It used to be remembered, for every project in the browser and for automatic renders of the project, so one silent render made all the later ones silent without a word. Sound is now on unless the project's `videditor.json` turns it off, and the Render window shows when it does
- Export: sound is found for footage written with `<source src>` inside the `<video>`, and an `<audio>` with no `data-start` (plays in the preview, never in a render) is reported. A file that could not be checked for sound is reported too, instead of being treated as silent
- Fixed "spawn EBADF": after a while the agent (and anything else ChopChop starts) refused to run until ChopChop was restarted. Every seek in a video left one file open on the server, for good; with enough of them a Mac stops starting programs. Files are now closed when the browser drops a request, and if it ever happens again the message says to restart
- Export: sound is no longer dropped when a file name is written the way HTML writes it (`my%20music.wav`, `Tom &amp; Jerry.mp4`). The preview played such files but the render skipped them without a word. A render now also says why sound is missing (file not found, a file with no sound in it, sound on the web instead of in the project), in the render result and in the chat
- Top bar: the Studio | Review switch sits in the middle. ChopChop is its icon; the name is written out only on the screen with all your videos. The file name and its variant (in Review, its version) are one control: click the name to rename it in place (Enter saves, Escape cancels), click the variant to switch
- Export: no more black band along the bottom of the video on a Mac. A 1080-high video did not fit Chrome's hidden window on a laptop screen, so the bottom of every frame was missing. Frames are now checked and captured whole, whatever the screen size (the frames attached to notes too)
- Drawing: a line fades one second after you draw it once the video moves on, in Review and in Studio. It stays while you are paused on its frame, comes back when you return to that moment, and is still sent with the note. Saved drawings replay the same way
- Transcripts: footage with sound is transcribed on your Mac (Apple speech recognition; nothing is uploaded). The Transcript tab follows the playhead; tick lines and Remove asks the agent to cut them; Audit asks it to check the video for NDA, legal and confidential content
- Times in the agent's replies are clickable
- Timeline: clips show what is in them (frames for video, loudness for sound, the picture for images), and rows with footage are taller
- Timeline: open notes sit above the clips as dots, with a count where several are close. Click one to jump there, read it, send it to the agent or mark it done
- Timeline: dragged clips snap to other clips, the playhead, beats and notes. The magnet (N) turns it off; hold Option to switch it for one drag
- Trimming the front of footage keeps the rest in place instead of starting the file over
- Timeline rows are grouped by kind (graphics packed into the fewest rows, then video, then sound), so a video with many layers no longer fills the timeline with T rows. The button next to the magnet switches back to one row per layer
- The agent groups the pieces of a title card or badge into one clip and reuses tracks, so new videos come out with fewer rows
- Hover the ChopChop icon to see which copy is running: version, build with its date and time, since when it has been running, and whether it is up to date
- A copy run from a git checkout says when it is out of date: Update available, Restart to finish updating, or Reload to see the new version. The account menu shows which build is running
- Jam: when Jam is connected to Claude Code, the agent can read your boards and save their images and videos into assets/. Paste a board link in the chat and say what you need
- Images in the chat: paste, drop or pick them to give feedback or to add to the video. They are saved in assets/chat/ and the agent opens them
- Long renders: time left on the Render button, Stop render, auto-render skipped for videos over 5 minutes, a clear warning when footage failed to load

## 0.3.0 · 2026-11-05
- ChopChop is a Mac app: download, drag to Applications, and it updates itself
- New render engine: parallel workers, exact JavaScript animation, fast footage
- Run-through review: talk and draw while it plays; your voice is transcribed on your Mac
- Your videos live in ~/ChopChop

