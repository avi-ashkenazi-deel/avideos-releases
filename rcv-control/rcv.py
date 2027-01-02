#!/usr/bin/env python3
"""rcv.py - control a RØDECaster Video / Video S / Video Core without RØDE's apps.

The console exposes its control surface as OSC over TCP port 10024 (no login).
This script speaks that protocol directly. It needs only Python 3.9+ and the
standard library - nothing to install.

    python3 rcv.py discover            find consoles on the network / USB link
    python3 rcv.py status              what is live right now
    python3 rcv.py scene B             switch to scene B
    python3 rcv.py serve               open a control panel in the browser
    python3 rcv.py watch               print every change the console reports
    python3 rcv.py backup              save the console's whole setup to a file
    python3 rcv.py compare             what changed since the last backup

Unofficial. Not affiliated with RØDE. Protocol notes: see README.md.
"""
from __future__ import annotations

import argparse
import collections
import json
import os
import re
import secrets
import socket
import struct
import subprocess
import sys
import threading
import time
import urllib.parse
import xml.etree.ElementTree as ET
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

OSC_PORT = 10024
DISCOVERY_PORT = int(os.environ.get("RCV_DISCOVERY_PORT", "9999"))
DISCOVERY_MAGIC = b"RodeBroadcast"
CONFIG_PATH = os.path.expanduser("~/.rcv-control.json")
HERE = os.path.dirname(os.path.abspath(__file__))
MACROS_PATH = os.environ.get("RCV_MACROS", os.path.join(HERE, "macros.json"))
MAX_FRAME = 32 * 1024 * 1024
BACKUP_DIR = os.environ.get("RCV_BACKUPS", os.path.join(HERE, "backups"))
# Values that change by themselves; left out of comparisons unless --all is given.
VOLATILE = ("/meters/", "/show/activeTimes", "/device/fan/", "/device/buttons/", "/device/leds/", "/diskStatus",
            "/device/time", "/menuSelected", "/show/sceneTransitionStatus", "/show/LastRecording", "/device/wifi/status",
            "/device/wired/status", "/device/usbtether/status", "/device/bt/status")
VOLATILE_ENDINGS = ("/signal_quality", "/battery_level", "/charging", "/standard", "/signal")

MODELS = {0: "RØDECaster Video", 1: "RØDECaster Video S", 2: "RØDECaster Video Core"}
# How many scene / input / media / overlay slots each model has.
SLOTS = {0: (7, 6), 1: (5, 4), 2: (5, 4)}
NOISY = ("/meters/", "/show/activeTimes", "/device/fan/")


# --------------------------------------------------------------------------
# OSC codec
# --------------------------------------------------------------------------

def _pad(n):
    return (4 - n % 4) % 4


def _enc_str(s):
    b = s.encode("utf-8") + b"\0"
    return b + b"\0" * _pad(len(b))


def osc_encode(address, args=()):
    """Encode one OSC message. ints -> i, floats -> f, str -> s, bytes -> b."""
    tags, body = ",", b""
    for a in args:
        if isinstance(a, bool):
            tags += "T" if a else "F"
        elif isinstance(a, int):
            if -2 ** 31 <= a < 2 ** 31:
                tags += "i"
                body += struct.pack(">i", a)
            else:
                tags += "h"
                body += struct.pack(">q", a)
        elif isinstance(a, float):
            tags += "f"
            body += struct.pack(">f", a)
        elif isinstance(a, (bytes, bytearray)):
            tags += "b"
            body += struct.pack(">i", len(a)) + bytes(a) + b"\0" * _pad(len(a))
        elif a is None:
            tags += "N"
        else:
            tags += "s"
            body += _enc_str(str(a))
    return _enc_str(address) + _enc_str(tags) + body


def _dec_str(data, i):
    end = data.index(b"\0", i)
    s = data[i:end].decode("utf-8", "replace")
    i = end + 1
    return s, i + _pad(i)


def osc_decode(data):
    """Decode one OSC packet into a list of (address, args). Bundles are flattened."""
    if data.startswith(b"#bundle\0"):
        out, i = [], 16
        while i + 4 <= len(data):
            n = struct.unpack_from(">i", data, i)[0]
            i += 4
            out.extend(osc_decode(data[i:i + n]))
            i += n
        return out
    address, i = _dec_str(data, 0)
    args = []
    if i >= len(data):
        return [(address, args)]
    tags, i = _dec_str(data, i)
    for t in tags.lstrip(","):
        if t == "i":
            args.append(struct.unpack_from(">i", data, i)[0]); i += 4
        elif t == "f":
            args.append(struct.unpack_from(">f", data, i)[0]); i += 4
        elif t in "sS":
            v, i = _dec_str(data, i); args.append(v)
        elif t == "b":
            n = struct.unpack_from(">i", data, i)[0]; i += 4
            args.append(bytes(data[i:i + n])); i += n + _pad(n)
        elif t == "h":
            args.append(struct.unpack_from(">q", data, i)[0]); i += 8
        elif t == "d":
            args.append(struct.unpack_from(">d", data, i)[0]); i += 8
        elif t == "t":
            args.append(struct.unpack_from(">Q", data, i)[0]); i += 8
        elif t in "crm":
            args.append(struct.unpack_from(">I", data, i)[0]); i += 4
        elif t == "T":
            args.append(True)
        elif t == "F":
            args.append(False)
        elif t in "NI":
            args.append(None)
        else:
            args.append("<unknown type %s>" % t)
            break
    return [(address, args)]


def frame(address, args=()):
    body = osc_encode(address, args)
    return struct.pack("<I", len(body)) + body  # little-endian length, big-endian body


def parse_arg(text):
    """Turn a command-line word into an OSC argument. Prefix with i: f: s: to force."""
    if text[:2] in ("i:", "f:", "s:"):
        kind, rest = text[0], text[2:]
        return int(rest) if kind == "i" else float(rest) if kind == "f" else rest
    if re.fullmatch(r"-?\d+", text):
        return int(text)
    if re.fullmatch(r"-?(\d+\.\d*|\.\d+)([eE]-?\d+)?", text):
        return float(text)
    return text


def jsonable(v):
    if isinstance(v, (bytes, bytearray)):
        return {"blob": len(v), "hex": bytes(v[:48]).hex()}
    if isinstance(v, float):
        return round(v, 5)
    return v


def as_command(address, args):
    """Render a message as a copy-pasteable `rcv.py send` command."""
    parts = []
    for a in args:
        if isinstance(a, (bytes, bytearray)):
            parts.append("<blob %d bytes>" % len(a))
        elif isinstance(a, float):
            parts.append("f:%g" % a)
        elif isinstance(a, str):
            parts.append('"s:%s"' % a if (a == "" or " " in a or re.fullmatch(r"-?[\d.]+", a)) else a)
        else:
            parts.append(str(a))
    return " ".join(["send", address] + parts)


# --------------------------------------------------------------------------
# Discovery
# --------------------------------------------------------------------------

def _local_broadcasts():
    """(local_ip, broadcast_ip) for every IPv4 interface, incl. the USB link-local one."""
    pairs = []
    for cmd in (["ifconfig"], ["ip", "-4", "addr"]):
        try:
            out = subprocess.run(cmd, capture_output=True, text=True, timeout=5).stdout
        except Exception:
            continue
        for m in re.finditer(r"inet (\d+\.\d+\.\d+\.\d+)(?:/\d+)?.*?(?:broadcast|brd) (\d+\.\d+\.\d+\.\d+)", out):
            if (m.group(1), m.group(2)) not in pairs:
                pairs.append((m.group(1), m.group(2)))
        if pairs:
            break
    return pairs


def discover(timeout=2.0, host=None):
    """Find consoles. Returns a list of dicts: ip, name, serial, version, model."""
    socks = []
    targets = [(None, host)] if host else _local_broadcasts() + [(None, "255.255.255.255")]
    for local, dest in targets:
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
            s.bind((local or "", 0))
            s.setblocking(False)
            s.sendto(DISCOVERY_MAGIC, (dest, DISCOVERY_PORT))
            socks.append(s)
        except OSError:
            pass
    found, deadline = {}, time.time() + timeout
    while time.time() < deadline:
        for s in socks:
            try:
                data, (ip, _) = s.recvfrom(65535)
            except OSError:
                continue
            m = re.search(rb"<RcvDevice\b[^>]*>", data)
            if not m:
                continue
            attrs = dict(re.findall(r'([\w-]+)="([^"]*)"', m.group(0).decode("utf-8", "replace")))
            try:
                model = int(attrs.get("device_model", -1))
            except ValueError:
                model = -1
            found[ip] = {"ip": ip, "name": attrs.get("name", ""), "serial": attrs.get("serial_no", "").strip(),
                         "version": attrs.get("sw_version", ""), "model": model,
                         "model_name": MODELS.get(model, "RØDECaster Video (unknown model)")}
        time.sleep(0.05)
    for s in socks:
        s.close()
    return list(found.values())


def load_config():
    try:
        with open(CONFIG_PATH) as f:
            return json.load(f)
    except Exception:
        return {}


def save_config(cfg):
    try:
        with open(CONFIG_PATH, "w") as f:
            json.dump(cfg, f, indent=2)
    except OSError:
        pass


def resolve_host(arg_host, quiet=False):
    """Pick the console to talk to: --host, $RCV_HOST, discovery, then last used."""
    host = arg_host or os.environ.get("RCV_HOST")
    cfg = load_config()
    info = None
    if not host:
        devices = discover()
        if len(devices) > 1 and not quiet:
            print("Found %d consoles; using the first. Pick one with --host." % len(devices), file=sys.stderr)
        if devices:
            info, host = devices[0], devices[0]["ip"]
        elif cfg.get("host"):
            host = cfg["host"]
            if not quiet:
                print("No reply to discovery; trying last known address %s" % host, file=sys.stderr)
    if not host:
        sys.exit("No console found. Check the cable is in the console's second USB-C port (or that it is on "
                 "your network), then try again or pass --host <ip>.  Run `rcv.py doctor` for a check-up.")
    if info is None:
        found = discover(timeout=0.8, host=host)
        info = found[0] if found else None
    if cfg.get("host") != host:
        cfg["host"] = host
        save_config(cfg)
    return host, info


# --------------------------------------------------------------------------
# Connection
# --------------------------------------------------------------------------

class RCV:
    """A live connection to the console. Mirrors every value the console pushes."""

    def __init__(self, host, port=OSC_PORT, info=None, on_message=None):
        self.host, self.port, self.info = host, port, info or {}
        self.on_message = on_message
        self.state = {}            # address -> list of args (latest)
        self.show_xml = None
        self.log = collections.deque(maxlen=800)   # (seq, time, direction, address, args)
        self.seq = 0
        self.connected = False
        self.last_rx = 0.0
        self.heartbeats = 0
        self.error = None
        self._sock = None
        self._lock = threading.Lock()
        self._send_lock = threading.Lock()
        self._stop = threading.Event()
        self._threads = []

    # -- lifecycle ---------------------------------------------------------
    def connect(self, timeout=5.0):
        sock = socket.create_connection((self.host, self.port), timeout=timeout)
        sock.settimeout(1.0)
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self._sock, self.connected, self.error = sock, True, None
        self.last_rx = time.time()
        self._stop.clear()
        self._threads = [threading.Thread(target=self._reader, args=(sock,), daemon=True),
                         threading.Thread(target=self._heartbeat, args=(sock,), daemon=True)]
        for t in self._threads:
            t.start()
        # Same opening the official Companion module uses; all read-only.
        for address in ("/remote", "/device/refresh", "/show", "/device"):
            self.send(address, record=False)
        return self

    def close(self):
        self._stop.set()
        self.connected = False
        sock, self._sock = self._sock, None
        if sock:
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            sock.close()

    def keep_connected(self, retry=3.0):
        """Background supervisor: (re)connect forever. Used by the control panel."""
        def loop():
            while True:
                if not self.connected:
                    try:
                        self.connect()
                    except OSError as e:
                        self.error = str(e)
                time.sleep(retry)
        threading.Thread(target=loop, daemon=True).start()

    # -- sending -----------------------------------------------------------
    def send(self, address, *args, record=True):
        if not self.connected or not self._sock:
            raise ConnectionError("not connected to the console")
        data = frame(address, args)
        with self._send_lock:
            self._sock.sendall(data)
        if record:
            self._record("tx", address, list(args))

    def press(self, button_id, hold=0.05):
        """Press and release a physical button (1-14, 101-110)."""
        self.send("/device/button", int(button_id), 1)
        time.sleep(hold)
        self.send("/device/button", int(button_id), 0)

    # -- receiving ---------------------------------------------------------
    def _record(self, direction, address, args):
        with self._lock:
            self.seq += 1
            entry = (self.seq, time.time(), direction, address, args)
            if not address.startswith(NOISY):
                self.log.append(entry)
        return entry

    def _reader(self, sock):
        buf = b""
        try:
            while not self._stop.is_set():
                try:
                    chunk = sock.recv(65536)
                except socket.timeout:
                    if time.time() - self.last_rx > 8:
                        raise ConnectionError("console went quiet (no heartbeat for 8 s)")
                    continue
                if not chunk:
                    raise ConnectionError("console closed the connection")
                self.last_rx = time.time()
                buf += chunk
                while len(buf) >= 4:
                    n = struct.unpack_from("<I", buf)[0]
                    if n > MAX_FRAME:
                        raise ConnectionError("bad frame length %d - is this really a RØDECaster Video?" % n)
                    if len(buf) < 4 + n:
                        break
                    body, buf = buf[4:4 + n], buf[4 + n:]
                    if n == 0:              # heartbeat, not an error
                        self.heartbeats += 1
                        continue
                    try:
                        messages = osc_decode(body)
                    except Exception:
                        messages = [("<undecodable>", [body[:64].hex()])]
                    for address, args in messages:
                        self._handle(address, args)
        except (OSError, ConnectionError) as e:
            if not self._stop.is_set():
                self.error = str(e)
        finally:
            if self._sock is sock:
                self.connected = False

    def _handle(self, address, args):
        if address == "/show" and args:
            raw = args[0]
            text = raw.decode("utf-8", "replace") if isinstance(raw, (bytes, bytearray)) else str(raw)
            if "<" in text:
                with self._lock:
                    self.show_xml = text[text.index("<"):].rstrip("\0")
                self._record("rx", "/show", ["<show file, %d bytes>" % len(text)])
                return
        with self._lock:
            self.state[address] = args
        entry = self._record("rx", address, args)
        if self.on_message:
            self.on_message(entry)

    def _heartbeat(self, sock):
        while not self._stop.is_set() and self._sock is sock:
            try:
                with self._send_lock:
                    sock.sendall(b"\0\0\0\0")
            except OSError:
                return
            self._stop.wait(1.0)

    def wait_settled(self, idle=0.5, maximum=4.0):
        """Wait for the opening state dump to finish arriving."""
        start = time.time()
        last_seq, last_change = -1, time.time()
        while time.time() - start < maximum and self.connected:
            if self.seq != last_seq:
                last_seq, last_change = self.seq, time.time()
            elif self.seq > 0 and time.time() - last_change >= idle:
                break
            time.sleep(0.05)

    # -- reading the mirrored state ----------------------------------------
    def get(self, address, default=None):
        with self._lock:
            v = self.state.get(address)
        return v[0] if v else default

    def named(self, pattern):
        """{slot_number: name} for addresses like /show/scene/3/name."""
        rx, out = re.compile(pattern), {}
        with self._lock:
            for address, args in self.state.items():
                m = rx.fullmatch(address)
                if m and args:
                    out[int(m.group(1))] = str(args[0])
        return out

    def audio_channels(self):
        """Mixer channels from the show file: [{n, name, enabled, position}]. n is the OSC channel."""
        with self._lock:
            xml = self.show_xml
            state = dict(self.state)
        channels = []
        if xml:
            try:
                root = ET.fromstring(xml)
            except ET.ParseError:
                root = None
            sources = None
            if root is not None:
                for el in root.iter():
                    if el.tag.lower() == "audiosources":
                        sources = el
                        break
            if sources is not None:
                for el in sources:
                    m = re.fullmatch(r"value(\d+)", el.tag)
                    if not m:
                        continue

                    def field(key, el=el):
                        if key in el.attrib:
                            return el.attrib[key]
                        child = el.find(key)
                        return child.text if child is not None else None
                    n = int(m.group(1)) + 1          # OSC channel = XML index + 1
                    name = state.get("/audioSource/%d/name" % n, [field("name")])[0]
                    enabled = str(field("enabled")).lower() in ("true", "1")
                    try:
                        position = int(field("position") or 999)
                    except ValueError:
                        position = 999
                    channels.append({"n": n, "name": name or "Channel %d" % n, "enabled": enabled,
                                     "position": position})
        if not channels:   # no show file yet: fall back to whatever names were pushed
            for n, name in sorted(self.named(r"/audioSource/(\d+)/name").items()):
                channels.append({"n": n, "name": name, "enabled": True, "position": n})
        for c in channels:
            mute = state.get("/audioSource/%d/scene_mute" % c["n"])
            c["muted"] = bool(mute[0]) if mute else False
            for mix in ("stream", "live"):
                level = state.get("/submix/%s/%d/level" % (mix, c["n"]))
                if level:
                    c["level"] = level[0]
                    break
        channels.sort(key=lambda c: (c["position"], c["n"]))
        return channels

    def summary(self):
        model = self.info.get("model", -1)
        scenes_n, inputs_n = SLOTS.get(model, (7, 6))

        def slots(pattern, count, letters):
            names = self.named(pattern)
            first = min(names) if names else 1        # tolerate 0- or 1-based numbering
            return [{"n": i + 1, "label": "ABCDEFG"[i] if letters else str(i + 1),
                     "name": names.get(first + i, "")} for i in range(count)]
        with self._lock:
            pgm, pvw = self.state.get("/show/pgmcurrent"), self.state.get("/show/pvwcurrent")
            times = self.state.get("/show/activeTimes") or []
        inputs = slots(r"/videoIn/(\d+)/name", inputs_n, False)
        for slot in inputs:
            slot["signal"] = self.get("/videoIn/%d/standard" % slot["n"], "")
        mode = str(self.get("/show/switchingMode", ""))
        return {
            "ver": "%d:%s:%s" % (self.seq, self.connected, self.error),
            "switching_mode": mode, "studio": mode.lower().startswith("studio"),
            "stream_time": str(times[0]) if len(times) > 0 else "",
            "record_time": str(times[1]) if len(times) > 1 else "",
            "connected": self.connected, "host": self.host, "error": self.error,
            "device": self.info, "model_name": self.info.get("model_name", "RØDECaster Video"),
            "show_name": self.get("/show/name", ""),
            "program": [jsonable(a) for a in pgm] if pgm else None,
            "preview": [jsonable(a) for a in pvw] if pvw else None,
            "recording": bool(self.get("/show/record", 0)), "streaming": bool(self.get("/show/live", 0)),
            "record_enabled": bool(self.get("/show/recordEnabled", 1)),
            "live_enabled": bool(self.get("/show/liveEnabled", 1)),
            "auto_switching": bool(self.get("/auto_switching/enabled", 0)),
            "transition": self.get("/show/transition", ""),
            "scenes": slots(r"/show/scene/(\d+)/name", scenes_n, True),
            "inputs": inputs,
            "media": slots(r"/show/MediaFiles/(\d+)/name", scenes_n, True),
            "overlays": slots(r"/show/OverlayFiles/(\d+)/name", scenes_n, True),
            "overlay_on": self.get("/show/PgmOverlay"),
            "audio": self.audio_channels(),
            "seq": self.seq,
        }

    # -- high-level actions ------------------------------------------------
    def _slot(self, value, kind):
        """Accept a letter (A-G), a number, or a name; return the slot number."""
        text = str(value).strip()
        if re.fullmatch(r"\d+", text):
            return int(text)
        if kind != "inputs" and re.fullmatch(r"[A-Ga-g]", text):
            return "ABCDEFG".index(text.upper()) + 1
        for slot in self.summary()[kind]:
            if slot["name"] and slot["name"].lower() == text.lower():
                return slot["n"]
        raise ValueError("no %s called %r" % (kind.rstrip("s"), value))

    def channel(self, value):
        text = str(value).strip()
        if re.fullmatch(r"\d+", text):
            return int(text)
        matches = [c for c in self.audio_channels() if c["name"].lower() == text.lower()]
        if not matches:
            matches = [c for c in self.audio_channels() if text.lower() in c["name"].lower()]
        if len(matches) != 1:
            raise ValueError("audio channel %r %s" % (value, "not found" if not matches else "is ambiguous"))
        return matches[0]["n"]

    def action(self, kind, /, **p):
        """One entry point for the CLI and the control panel."""
        on = lambda v: 1 if str(v).lower() in ("1", "on", "true", "start", "yes") else 0
        if kind == "scene":
            self.send("/device/scene", self._slot(p["slot"], "scenes"))
        elif kind == "input":
            self.send("/device/input", self._slot(p["slot"], "inputs"))
        elif kind == "media":
            self.send("/device/media", self._slot(p["slot"], "media"))
        elif kind == "overlay":
            self.send("/device/toggleOverlay", self._slot(p["slot"], "overlays"))
        elif kind == "button":
            self.press(int(p["id"]))
        elif kind == "cut":
            self.send("/actionCut", 1)
        elif kind == "auto":
            self.send("/actionAuto", 1)
        elif kind == "record":
            self.send("/show/record", on(p["on"]))
        elif kind == "stream":
            self.send("/show/live", on(p["on"]))
        elif kind == "autoswitch":
            self.send("/auto_switching/enabled", on(p["on"]))
        elif kind == "mute":
            n = self.channel(p["channel"])
            value = p.get("on", "toggle")
            if str(value) == "toggle":
                current = self.get("/audioSource/%d/scene_mute" % n, 0)
                value = 0 if current else 1
            else:
                value = on(value)
            if p.get("mix"):
                self.send("/submix/%s/%d/mute" % (p["mix"], n), value)
            else:
                with self._lock:     # the console does not echo this back to the sender
                    self.state["/audioSource/%d/scene_mute" % n] = [value]
                self.send("/audioSource/%d/scene_mute" % n, value)
        elif kind == "fader":
            n, level = self.channel(p["channel"]), max(0.0, min(1.0, float(p["level"])))
            mix = p.get("mix") or "stream"
            with self._lock:
                self.state["/submix/%s/%d/level" % (mix, n)] = [level]
            self.send("/submix/%s/%d/level" % (mix, n), level)
        elif kind == "transition":
            self.send("/show/transition", p["type"])
            if p.get("data"):
                self.send("/show/transition_data", p["data"])
            if p.get("time") is not None:
                self.send("/show/transition_time", "%g" % float(p["time"]))
        elif kind == "send":
            self.send(p["address"], *p.get("args", []))
        elif kind == "macro":
            self.run_macro(p["name"])
        else:
            raise ValueError("unknown action %r" % kind)

    def run_macro(self, name):
        macros = load_macros()
        if name not in macros:
            raise ValueError("no macro called %r (see %s)" % (name, MACROS_PATH))
        for step in macros[name]:
            if isinstance(step, dict) and "wait" in step:
                time.sleep(float(step["wait"]))
            elif isinstance(step, dict) and "action" in step:
                self.action(step["action"], **{k: v for k, v in step.items() if k != "action"})
            elif isinstance(step, list) and step:
                self.send(str(step[0]), *step[1:])
            else:
                raise ValueError("macro %r has a step I can't read: %r" % (name, step))


def load_macros():
    try:
        with open(MACROS_PATH) as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except FileNotFoundError:
        return {}


def save_macro(name, steps):
    macros = load_macros()
    macros[name] = steps
    with open(MACROS_PATH, "w") as f:
        json.dump(macros, f, indent=2)


def delete_macro(name):
    macros = load_macros()
    if name not in macros:
        raise ValueError("no macro called %r" % name)
    del macros[name]
    with open(MACROS_PATH, "w") as f:
        json.dump(macros, f, indent=2)


# --------------------------------------------------------------------------
# Control panel (local web page)
# --------------------------------------------------------------------------

PANEL_PATH = os.path.join(HERE, "panel.html")


def load_page(token):
    try:
        with open(PANEL_PATH, encoding="utf-8") as f:
            return f.read().replace("__TOKEN__", token).encode("utf-8")
    except FileNotFoundError:
        sys.exit("panel.html is missing. It must sit in the same folder as rcv.py (%s)." % HERE)


def make_panel(rcv, bind="127.0.0.1", port=8765):
    """Build the control panel's web server (not yet serving)."""
    token = secrets.token_urlsafe(18)
    page = load_page(token)
    allowed_hosts = set()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _json(self, code, payload):
            body = json.dumps(payload).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _guard(self):
            # Only this page may drive the console: blocks other sites and DNS rebinding.
            if bind == "127.0.0.1" and self.headers.get("Host") not in allowed_hosts:
                self._json(403, {"error": "bad host"})
                return False
            if self.headers.get("X-RCV-Token") != token:
                self._json(403, {"error": "missing token - reload the page"})
                return False
            return True

        def do_GET(self):
            path, _, query = self.path.partition("?")
            if path == "/":
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(page)))
                self.end_headers()
                self.wfile.write(page)
                return
            if not self._guard():
                return
            if path == "/api/state":
                summary = rcv.summary()
                m = re.search(r"ver=([^&]*)", query)
                if m and m.group(1) and urllib.parse.unquote(m.group(1)) == summary["ver"]:
                    return self._json(200, {"unchanged": True})
                self._json(200, summary)
            elif path == "/api/log":
                m = re.search(r"since=(\d+)", query)
                since = int(m.group(1)) if m else 0
                with rcv._lock:
                    entries = [e for e in rcv.log if e[0] > since]
                self._json(200, {"entries": [{"seq": s, "t": t, "dir": d, "cmd": as_command(a, args)}
                                             for s, t, d, a, args in entries[-300:]]})
            elif path == "/api/macros":
                self._json(200, load_macros())
            else:
                self._json(404, {"error": "not found"})

        def do_POST(self):
            if not self._guard():
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length) or b"{}")
                if self.path == "/api/action":
                    name = body.pop("action")
                    rcv.action(name, **body)
                elif self.path == "/api/send":
                    address = str(body["address"])
                    if not address.startswith("/"):
                        raise ValueError("an address starts with /  e.g. /device/scene 2")
                    rcv.send(address, *[parse_arg(str(a)) for a in body.get("args", [])])
                elif self.path == "/api/macros/delete":
                    delete_macro(str(body["name"]))
                elif self.path == "/api/macros":
                    name = str(body["name"]).strip()
                    if not name or not str(body["address"]).startswith("/"):
                        raise ValueError("a macro needs a name and an address starting with /")
                    save_macro(name, [[body["address"]] + [parse_arg(str(a)) for a in body.get("args", [])]])
                else:
                    return self._json(404, {"error": "not found"})
                self._json(200, {"ok": True})
            except Exception as e:
                self._json(400, {"error": str(e)})

    httpd = ThreadingHTTPServer((bind, port), Handler)
    httpd.daemon_threads = True
    port = httpd.server_address[1]
    allowed_hosts.update({"127.0.0.1:%d" % port, "localhost:%d" % port})
    return httpd


def serve(rcv, bind="127.0.0.1", port=8765, open_browser=True):
    try:
        httpd = make_panel(rcv, bind, port)
    except OSError as e:
        sys.exit("Could not start the control panel on port %d (%s). Is it already running? "
                 "Try --http-port 8766." % (port, e))
    url = "http://127.0.0.1:%d/" % httpd.server_address[1]
    print("Control panel: %s   (Ctrl-C to stop)" % url)
    if open_browser:
        try:
            import webbrowser
            webbrowser.open(url)
        except Exception:
            pass
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


# --------------------------------------------------------------------------
# Command line
# --------------------------------------------------------------------------

def cmd_discover(args):
    devices = discover(timeout=3.0, host=args.host)
    if not devices:
        print("No console answered. Run `rcv.py doctor` for a check-up.")
        return 1
    for d in devices:
        print("%-16s %s  %s  serial %s  firmware %s" % (d["ip"], d["model_name"], d["name"], d["serial"], d["version"]))
    return 0


def cmd_doctor(args):
    print("1. Network interfaces on this computer")
    pairs = _local_broadcasts()
    for ip, brd in pairs:
        note = "  <- USB link to the console, probably" if ip.startswith("169.254.") else ""
        print("   %s (broadcast %s)%s" % (ip, brd, note))
    if not any(ip.startswith("169.254.") for ip, _ in pairs):
        print("   No 169.254.x.x address. If you are using USB: plug into the console's SECOND USB-C port and\n"
              "   wait ~1 minute for macOS to self-assign an address (System Settings > Network).")
    print("2. Looking for consoles")
    devices = discover(timeout=3.0, host=args.host)
    hosts = [d["ip"] for d in devices]
    for d in devices:
        print("   found %s at %s (firmware %s)" % (d["model_name"], d["ip"], d["version"]))
    if not devices:
        print("   none answered the discovery call")
        fallback = args.host or os.environ.get("RCV_HOST") or load_config().get("host")
        hosts = [fallback] if fallback else []
    for host in hosts:
        print("3. Services on %s" % host)
        for port, what in ((OSC_PORT, "control (needed)"), (9998, "app heartbeat"), (22, "SSH/SFTP - how RØDE's app moves media"),
                           (5540, "video preview")):
            try:
                socket.create_connection((host, port), timeout=1.5).close()
                result = "open"
            except OSError as e:
                result = "closed (%s)" % e.__class__.__name__
            print("   %-5d %-40s %s" % (port, what, result))
    if not hosts:
        print("3. Nothing to test. Pass --host <ip> if you know the console's address\n"
              "   (on the console: Settings > Network shows it).")
        return 1
    return 0


def connect(args, settle=True):
    host, info = resolve_host(args.host)
    rcv = RCV(host, port=args.port, info=info)
    try:
        rcv.connect()
    except OSError as e:
        sys.exit("Could not connect to %s:%d - %s" % (host, args.port, e))
    if settle:
        rcv.wait_settled()
    return rcv


def cmd_status(args):
    rcv = connect(args)
    s = rcv.summary()
    rcv.close()
    if args.json:
        print(json.dumps(s, indent=2))
        return 0
    d = s["device"]
    print("%s at %s%s" % (s["model_name"], s["host"], "  firmware %s" % d["version"] if d.get("version") else ""))
    print("Show: %s    Live: %s    Recording: %s    Streaming: %s" % (
        s["show_name"] or "-", " ".join(map(str, s["program"])) if s["program"] else "-",
        "yes" if s["recording"] else "no", "yes" if s["streaming"] else "no"))
    for title, key in (("Scenes", "scenes"), ("Inputs", "inputs"), ("Media", "media"), ("Overlays", "overlays")):
        print("%-9s %s" % (title + ":", "   ".join("%s %s" % (x["label"], x["name"] or "-") for x in s[key])))
    shown = [c for c in s["audio"] if c["enabled"]] or s["audio"]
    if shown:
        print("Audio:")
        for c in shown:
            print("   %2d  %-22s %s" % (c["n"], c["name"], "MUTED" if c["muted"] else ""))
    return 0


def cmd_action(name, keys):
    def run(args):
        rcv = connect(args, settle=name in ("scene", "input", "media", "overlay", "mute", "fader", "macro"))
        try:
            rcv.action(name, **{k: getattr(args, k) for k in keys})
            time.sleep(0.3)   # let the bytes leave before closing
        except (ValueError, ConnectionError) as e:
            sys.exit("Error: %s" % e)
        finally:
            rcv.close()
        return 0
    return run


def cmd_send(args):
    if not args.address.startswith("/"):
        sys.exit("An address starts with /   e.g.  rcv.py send /device/scene 2")
    rcv = connect(args, settle=False)
    rcv.send(args.address, *[parse_arg(a) for a in args.args])
    time.sleep(args.wait)
    rcv.close()
    return 0


def cmd_watch(args):
    def show(entry):
        _, t, _, address, a = entry
        if args.all or not address.startswith(NOISY):
            if not args.filter or args.filter in address:
                print("%s  %s" % (time.strftime("%H:%M:%S", time.localtime(t)), as_command(address, a)), flush=True)
    host, info = resolve_host(args.host)
    rcv = RCV(host, port=args.port, info=info)
    rcv.connect()
    rcv.wait_settled()           # skip the opening dump; only show what changes from now on
    rcv.on_message = show
    print("Watching %s. Change something on the console; Ctrl-C to stop." % host, file=sys.stderr)
    try:
        while rcv.connected:
            time.sleep(0.2)
        print("Disconnected: %s" % rcv.error, file=sys.stderr)
    except KeyboardInterrupt:
        pass
    rcv.close()
    return 0


def cmd_dump(args):
    rcv = connect(args)
    with rcv._lock:
        state = {a: [jsonable(x) for x in v] for a, v in sorted(rcv.state.items())}
        xml = rcv.show_xml
    rcv.close()
    if args.show:
        if not xml:
            sys.exit("The console did not send its show file.")
        with open(args.show, "w") as f:
            f.write(xml)
        print("Show file saved to %s (%d bytes)" % (args.show, len(xml)), file=sys.stderr)
    if args.filter:
        state = {a: v for a, v in state.items() if args.filter in a}
    print(json.dumps(state, indent=1, ensure_ascii=False))
    return 0


def cmd_serve(args):
    host, info = resolve_host(args.host)
    rcv = RCV(host, port=args.port, info=info)
    print("Console: %s at %s" % ((info or {}).get("model_name", "RØDECaster Video"), host))
    rcv.keep_connected()
    serve(rcv, bind=args.bind, port=args.http_port, open_browser=not args.no_browser)
    rcv.close()
    return 0


# --------------------------------------------------------------------------
# Backup and compare
# --------------------------------------------------------------------------

def take_snapshot(rcv):
    """Everything the console reports about itself, as one JSON-friendly dict."""
    deadline = time.time() + 4
    while rcv.show_xml is None and rcv.connected and time.time() < deadline:
        time.sleep(0.05)
    with rcv._lock:
        state = {a: [jsonable(x) for x in v] for a, v in sorted(rcv.state.items())}
        xml = rcv.show_xml
    return {"format": "rcv-backup/1", "taken_at": time.strftime("%Y-%m-%dT%H:%M:%S"), "host": rcv.host,
            "device": rcv.info, "state": state, "show_xml": xml}


def flatten_show(xml):
    """The show file as {path: value}, so two versions can be compared setting by setting."""
    out = {}
    if not xml:
        return out
    try:
        root = ET.fromstring(xml)
    except ET.ParseError:
        return {"(show file)": "could not be read as XML"}

    def walk(el, path):
        for k, v in el.attrib.items():
            out["%s@%s" % (path, k)] = v
        text = (el.text or "").strip()
        if text:
            out[path] = text
        counts = collections.Counter(child.tag for child in el)
        seen = collections.Counter()
        for child in el:
            seen[child.tag] += 1
            name = child.tag if counts[child.tag] == 1 else "%s[%d]" % (child.tag, seen[child.tag])
            walk(child, "%s/%s" % (path, name) if path else name)
    walk(root, "")
    return out


def is_volatile(address):
    return address.startswith(VOLATILE) or address.endswith(VOLATILE_ENDINGS)


def diff_snapshots(a, b, include_volatile=False):
    """Differences from snapshot a to snapshot b: {"settings": [...], "show": [...]}, each (mark, key, old, new)."""
    def diff(x, y, skip=None):
        rows = []
        for key in sorted(set(x) | set(y)):
            if skip and skip(key):
                continue
            if key not in y:
                rows.append(("-", key, x[key], None))
            elif key not in x:
                rows.append(("+", key, None, y[key]))
            elif x[key] != y[key]:
                rows.append(("~", key, x[key], y[key]))
        return rows
    return {"settings": diff(a.get("state", {}), b.get("state", {}), None if include_volatile else is_volatile),
            "show": diff(flatten_show(a.get("show_xml")), flatten_show(b.get("show_xml")))}


def list_backups():
    try:
        names = sorted(n for n in os.listdir(BACKUP_DIR) if n.endswith(".json"))
    except FileNotFoundError:
        names = []
    return [os.path.join(BACKUP_DIR, n) for n in names]


def find_backup(name):
    """A backup by path, by file name inside the backups folder, or the word 'latest'."""
    if name == "latest":
        backups = list_backups()
        if not backups:
            sys.exit("No backups yet. Make one with:  rcv.py backup")
        return backups[-1]
    for candidate in (name, os.path.join(BACKUP_DIR, name), os.path.join(BACKUP_DIR, name + ".json")):
        if os.path.isfile(candidate):
            return candidate
    sys.exit("No backup called %r. See them with:  rcv.py backups" % name)


def read_backup(path):
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError) as e:
        sys.exit("Could not read %s: %s" % (path, e))
    if not isinstance(data, dict) or "state" not in data:
        sys.exit("%s is not an rcv.py backup." % path)
    return data


def cmd_backup(args):
    rcv = connect(args)
    snap = take_snapshot(rcv)
    rcv.close()
    if args.note:
        snap["note"] = args.note
    path = args.file
    if not path:
        os.makedirs(BACKUP_DIR, exist_ok=True)
        path = os.path.join(BACKUP_DIR, "rcv-%s.json" % time.strftime("%Y-%m-%d-%H%M%S"))
    with open(path, "w", encoding="utf-8") as f:
        json.dump(snap, f, indent=1, ensure_ascii=False)
    print("Saved %s" % path)
    print("%d settings%s" % (len(snap["state"]), ", plus the show file (%d bytes)" % len(snap["show_xml"])
                             if snap["show_xml"] else ". The console did not send its show file."))
    return 0


def cmd_backups(args):
    backups = list_backups()
    if not backups:
        print("No backups yet in %s. Make one with:  rcv.py backup" % BACKUP_DIR)
    for path in backups:
        data = read_backup(path)
        print("%s   %s   %d settings%s" % (os.path.basename(path), data.get("taken_at", "?").replace("T", " "),
                                           len(data["state"]), "   " + data["note"] if data.get("note") else ""))
    return 0


def cmd_compare(args):
    first = find_backup(args.a or "latest")
    a = read_backup(first)
    if args.b:
        second = find_backup(args.b)
        b, second_label = read_backup(second), os.path.basename(second)
    else:
        rcv = connect(args)
        b = take_snapshot(rcv)
        rcv.close()
        second_label = "the console right now"
    print("From  %s  (%s)" % (os.path.basename(first), a.get("taken_at", "?").replace("T", " ")))
    print("To    %s" % second_label)
    result = diff_snapshots(a, b, include_volatile=args.all)
    if args.json:
        print(json.dumps(result, indent=1, ensure_ascii=False))
        return 0

    def show(v):
        text = ", ".join(str(x) for x in v) if isinstance(v, list) else str(v)
        return text if len(text) <= 60 else text[:57] + "..."
    total = 0
    for title, rows in (("Settings", result["settings"]), ("Show file", result["show"])):
        if not rows:
            continue
        total += len(rows)
        print("\n%s: %d difference%s" % (title, len(rows), "" if len(rows) == 1 else "s"))
        width = min(56, max(len(r[1]) for r in rows))
        for mark, key, old, new in rows:
            detail = "%s  ->  %s" % (show(old), show(new)) if mark == "~" else \
                     "added: %s" % show(new) if mark == "+" else "removed (was %s)" % show(old)
            print("  %s %-*s  %s" % (mark, width, key, detail))
    if not total:
        print("\nNo differences%s." % ("" if args.all else " (self-changing values like timers and meters are ignored; --all includes them)"))
    return 0


def cmd_macros(args):
    macros = load_macros()
    if not macros:
        print("No macros yet. They live in %s" % MACROS_PATH)
    for name, steps in macros.items():
        print("%s: %s" % (name, json.dumps(steps)))
    return 0


def main(argv=None):
    p = argparse.ArgumentParser(prog="rcv.py", description="Control a RØDECaster Video without RØDE's apps.")
    p.add_argument("--host", help="console IP address (default: auto-discover, then last used)")
    p.add_argument("--port", type=int, default=OSC_PORT, help=argparse.SUPPRESS)
    sub = p.add_subparsers(dest="command", metavar="command")

    sub.add_parser("discover", help="find consoles on the network / USB link").set_defaults(fn=cmd_discover)
    sub.add_parser("doctor", help="check the connection step by step").set_defaults(fn=cmd_doctor)
    s = sub.add_parser("status", help="show what is live, plus scenes, inputs and audio channels")
    s.add_argument("--json", action="store_true"); s.set_defaults(fn=cmd_status)

    for name, helptext in (("scene", "switch to a scene: A-G, number or name"), ("input", "switch to an input: number or name"),
                           ("media", "play a media slot: A-G, number or name"), ("overlay", "toggle an overlay: A-G, number or name")):
        s = sub.add_parser(name, help=helptext); s.add_argument("slot"); s.set_defaults(fn=cmd_action(name, ["slot"]))
    s = sub.add_parser("button", help="press a physical button by id (1-14, 101-110)")
    s.add_argument("id", type=int); s.set_defaults(fn=cmd_action("button", ["id"]))
    sub.add_parser("cut", help="cut to preview").set_defaults(fn=cmd_action("cut", []))
    sub.add_parser("auto", help="auto transition to preview").set_defaults(fn=cmd_action("auto", []))
    for name, helptext in (("record", "start/stop recording"), ("stream", "start/stop streaming"),
                           ("autoswitch", "turn automatic camera switching on/off")):
        s = sub.add_parser(name, help=helptext); s.add_argument("on", choices=["on", "off"]); s.set_defaults(fn=cmd_action(name, ["on"]))
    s = sub.add_parser("mute", help="mute an audio channel (number or name)")
    s.add_argument("channel"); s.add_argument("on", nargs="?", default="toggle", choices=["on", "off", "toggle"])
    s.add_argument("--mix", help="mute in one output mix only, e.g. stream, recording, phones1")
    s.set_defaults(fn=cmd_action("mute", ["channel", "on", "mix"]))
    s = sub.add_parser("fader", help="set a channel fader, 0.0 to 1.0")
    s.add_argument("channel"); s.add_argument("level", type=float); s.add_argument("--mix", default="stream")
    s.set_defaults(fn=cmd_action("fader", ["channel", "level", "mix"]))
    s = sub.add_parser("transition", help="set the transition: fade | dip | wipe")
    s.add_argument("type", choices=["fade", "dip", "wipe"]); s.add_argument("--data", help="e.g. dipBlack, leftright, corners")
    s.add_argument("--time", type=float, help="seconds"); s.set_defaults(fn=cmd_action("transition", ["type", "data", "time"]))

    s = sub.add_parser("send", help="send any OSC message: send /address [args...]")
    s.add_argument("address"); s.add_argument("args", nargs="*"); s.add_argument("--wait", type=float, default=0.3, help=argparse.SUPPRESS)
    s.set_defaults(fn=cmd_send)
    s = sub.add_parser("watch", help="print every change the console reports, as reusable commands")
    s.add_argument("filter", nargs="?", help="only addresses containing this text")
    s.add_argument("--all", action="store_true", help="include meters and timers"); s.set_defaults(fn=cmd_watch)
    s = sub.add_parser("dump", help="print everything the console reports about itself (JSON)")
    s.add_argument("filter", nargs="?"); s.add_argument("--show", metavar="FILE", help="also save the show file (XML) here")
    s.set_defaults(fn=cmd_dump)
    s = sub.add_parser("macro", help="run a saved macro by name"); s.add_argument("name"); s.set_defaults(fn=cmd_action("macro", ["name"]))
    sub.add_parser("macros", help="list saved macros").set_defaults(fn=cmd_macros)
    s = sub.add_parser("backup", help="save everything the console reports (settings + show file) to a file")
    s.add_argument("file", nargs="?", help="where to save (default: backups/rcv-<date>-<time>.json)")
    s.add_argument("--note", help="a reminder of what this backup is"); s.set_defaults(fn=cmd_backup)
    sub.add_parser("backups", help="list saved backups").set_defaults(fn=cmd_backups)
    s = sub.add_parser("compare", help="what changed: latest backup vs the console now, or between two backups")
    s.add_argument("a", nargs="?", help="backup to start from (default: latest)")
    s.add_argument("b", nargs="?", help="backup to compare with (default: the console right now)")
    s.add_argument("--all", action="store_true", help="include values that change by themselves (timers, battery...)")
    s.add_argument("--json", action="store_true"); s.set_defaults(fn=cmd_compare)
    s = sub.add_parser("serve", help="open the control panel in your browser")
    s.add_argument("--http-port", type=int, default=8765); s.add_argument("--bind", default="127.0.0.1", help=argparse.SUPPRESS)
    s.add_argument("--no-browser", action="store_true"); s.set_defaults(fn=cmd_serve)

    args = p.parse_args(argv)
    if not args.command:
        p.print_help()
        return 0
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
