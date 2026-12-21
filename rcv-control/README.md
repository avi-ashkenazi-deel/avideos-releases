# rcv-control

Control a **RØDECaster Video S** (also the Video and Video Core) from a Mac
without installing any RØDE software.

One Python file, standard library only. Nothing to install, nothing phones home.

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

The control panel (`serve`) has the same things as buttons, plus a mixer, a
"send any message" box and a live message log. It only listens on your own
machine (`127.0.0.1`).

## Mic effects and anything else not listed

The console reports roughly 300 settings, and announces every change, including
ones made on its own touchscreen. That is how you teach this tool something new:

1. Run `rcv.py watch` (or look at "Live messages" in the control panel).
2. On the console, turn the effect on, then off.
3. Two lines appear, e.g. `send /audioSource/1/<something> 1` and `... 0`.
4. Replay it: `rcv.py send /audioSource/1/<something> 1`.
5. In the control panel, click the line and "Save as macro" to get a button.

Some settings (mute, auto switching) are applied without being announced. For
those, compare `rcv.py dump > before.json` and `after.json`.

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
- **Backing up your show setup**: `rcv.py dump --show my-show.xml` saves the
  console's full configuration as XML (read-only; restoring is not implemented).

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
