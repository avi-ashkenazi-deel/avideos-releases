# rcv-control

Control a **RØDECaster Video S** (also the Video and Video Core) from a Mac
without installing any RØDE software.

Plain Python, standard library only: `rcv.py` plus `panel.html` (the control
panel's page) in the same folder. Nothing to install, nothing phones home.

![Control panel](docs-panel.png)

> Unofficial, not affiliated with RØDE. **Status: tested against a simulated
> console only** (`mock_device.py`), not yet against real hardware. The protocol
> comes from RØDE's own open-source Companion module and two community write-ups
> (see Sources), so the basics should hold, but expect a few rough edges on first
> contact with the real device.

## How it works

The console has a built-in control port: OSC messages over TCP port 10024, with
no login. RØDE's own app uses it. So does this script. You reach it either way:

- **USB**: the console's *second* USB-C port (USB 2) shows up on the Mac as a
  network adapter. No driver needed. macOS gives itself a `169.254.x.x` address
  after about a minute.
- **Network**: console and Mac on the same Wi-Fi or Ethernet.

## Set up (2 minutes)

1. Check Python is there: `python3 --version` (3.9 or newer; it ships with
   Xcode's command line tools).
2. Plug the Mac into the console's second USB-C port, or put both on the same network.
3. `python3 rcv.py doctor` — walks through the connection and says what it found.
4. `python3 rcv.py serve` — opens the control panel in your browser.

To try it with no console attached:

```bash
python3 mock_device.py &                    # a pretend Video S
python3 rcv.py --host 127.0.0.1 serve
```

## What you can do

| Want to | Command |
| --- | --- |
| See what's live, scene names, audio channels | `rcv.py status` |
| Switch scene (letter, number or name) | `rcv.py scene B` |
| Switch input / play media / toggle overlay | `rcv.py input 2` · `rcv.py media A` · `rcv.py overlay A` |
| Cut / auto transition | `rcv.py cut` · `rcv.py auto` |
| Record / stream | `rcv.py record on` · `rcv.py stream off` |
| Mute a mic, move a fader | `rcv.py mute "Host Mic"` · `rcv.py fader "Host Mic" 0.8` |
| Press any physical button | `rcv.py button 105` |
| Send any message at all | `rcv.py send /show/transition wipe` |
| Run a saved macro | `rcv.py macro "Intro"` |

| Save the console's whole setup | `rcv.py backup --note "before the show"` |
| See what changed since then | `rcv.py compare` |

## The control panel

`rcv.py serve` opens it in your browser. It only listens on your own machine
(`127.0.0.1`).

- **Pads** for scenes, inputs, media and overlays, in matching columns. Red means
  on air, green means preview (studio mode), the same tally colours as a video desk.
- **Mixer** with a fader and mute per channel. The console never reports fader
  positions, so a fader shows as unset until you move it.
- **Record and stream** sit in the top bar with a running timer. Going live,
  ending a stream and stopping a recording each take two clicks.
- **Macros** are pads too. Delete one with the × that appears on hover.
- **Console** (top right, or the `` ` `` key) holds the live message log and the
  "send any message" box.

### Keyboard shortcuts

| Keys | Does |
| --- | --- |
| `1` to `7` | Scenes A to G |
| `Q W E R T Y` | Inputs 1 to 6 |
| `A S D F G H J` | Media A to G |
| `Z X C V B N M` | Overlays A to G |
| `Shift` + `1` to `9` | Macros, in order |
| `Space` / `Enter` | Cut / Auto transition |
| `↑ ↓` on a selected fader, `M` | Move it / mute it |
| `` ` `` / `?` | Console / this list |

Each pad shows its key. Recording and streaming have no shortcut on purpose.
The Shortcuts button in the top bar turns them all off.

## Backup and compare

```bash
python3 rcv.py backup --note "before the show"   # saves backups/rcv-<date>-<time>.json
python3 rcv.py backups                            # list them
python3 rcv.py compare                            # latest backup vs the console right now
python3 rcv.py compare latest other.json          # or two backups against each other
```

A backup holds every setting the console reports plus its show file (scenes,
mixer, media slots). `compare` lists what was changed, added or removed, and
skips values that move by themselves (timers, meters, battery levels) unless you
add `--all`. It is also the way to spot settings the console changes silently.

Restoring a backup to the console is not implemented: backups are for reference
and comparison.

## Mic effects and anything else not listed

The console reports roughly 300 settings, and announces every change, including
ones made on its own touchscreen. That is how you teach this tool something new:

1. Run `rcv.py watch` (or open the Console in the control panel).
2. On the console, turn the effect on, then off.
3. Two lines appear, e.g. `send /audioSource/1/<something> 1` and `... 0`.
4. Replay it: `rcv.py send /audioSource/1/<something> 1`.
5. In the control panel's Console, click the line, name it and "Save as macro" to get a pad.

Some settings (mute, auto switching) are applied without being announced. For
those, run `rcv.py backup`, change the setting, then `rcv.py compare`.

Macros live in `macros.json` next to the script. A macro is a list of steps:

```json
{
  "Intro": [["/device/media", 1], {"wait": 2.5}, {"action": "scene", "slot": "B"}],
  "Mics off": [{"action": "mute", "channel": "Host Mic", "on": "on"},
               {"action": "mute", "channel": "Guest Mic", "on": "on"}]
}
```

## Not built yet: moving files on and off the console

RØDE's app transfers media to the console over SFTP (port 22). How it signs in
is not documented anywhere I could find, so this tool does not do it.
`rcv.py doctor` reports whether that port is open on your console, which is the
first thing to know before going further.

What works today without it:

- **Getting recordings off**: they are on the console's microSD card or USB
  drive. Plug that into the Mac.
- **Getting media on**: copy files to that same card or drive. Assigning a file
  to a media or overlay button from here is unverified; the addresses to try are
  `/show/MediaFiles/<slot>/name` and `/show/OverlayFiles/<slot>/file_path`.
- **Backing up your show setup**: `rcv.py backup` (see above).

## Good to know

- Anyone on the same network as the console can control it the same way. That
  is the console's design, not this tool's. Prefer the USB link on shared networks.
- `stream on` really goes live. The control panel asks first; the command line does not.
- A firmware update can change the protocol. `rcv.py watch` and `dump` are the
  way to see what changed.
- This is still software running on your work Mac. If your workplace restricts
  what you may run, check that a local script like this is fine.

## Tests

```bash
python3 test_rcv.py
```

## Sources

- [bitfocus/companion-module-rode-rcv](https://github.com/bitfocus/companion-module-rode-rcv) — commands, discovery, model differences
- [miquelbaixas/rodecaster-video-linux, docs/PROTOCOL.md](https://github.com/miquelbaixas/rodecaster-video-linux/blob/HEAD/docs/PROTOCOL.md) — framing, heartbeat, USB network link
- [mattb's OSC protocol notes](https://gist.github.com/mattb/1c3f6dda110eb07bf151a6c69e862cef) — message catalogue
- [artbotterell/rodecaster-video-mcp](https://github.com/artbotterell/rodecaster-video-mcp) — which writes are echoed back
