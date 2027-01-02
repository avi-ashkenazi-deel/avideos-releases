#!/usr/bin/env python3
"""Tests for rcv.py against the mock console.  Run:  python3 test_rcv.py"""
from __future__ import annotations

import json
import os
import re
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import rcv as R                      # noqa: E402
from mock_device import MockDevice   # noqa: E402


def wait_for(predicate, timeout=3.0):
    end = time.time() + timeout
    while time.time() < end:
        if predicate():
            return True
        time.sleep(0.02)
    return False


class Codec(unittest.TestCase):
    def test_known_frame_from_a_real_console(self):
        # Byte-for-byte frame documented from hardware: /show/LastRecording ,s ""
        expected = bytes.fromhex("1c000000" "2f73686f772f4c6173745265636f7264696e6700" "2c730000" "00000000")
        self.assertEqual(R.frame("/show/LastRecording", [""]), expected)

    def test_length_is_little_endian_and_body_big_endian(self):
        f = R.frame("/device/button", [2, 1])
        self.assertEqual(struct.unpack("<I", f[:4])[0], len(f) - 4)
        self.assertEqual(f[-8:], b"\x00\x00\x00\x02\x00\x00\x00\x01")

    def test_round_trip(self):
        args = [7, -3, 0.5, "héllo", b"\x01\x02\x03", True, False, None, 2 ** 40]
        (address, out), = R.osc_decode(R.osc_encode("/a/b", args))
        self.assertEqual(address, "/a/b")
        self.assertEqual(out, args)

    def test_no_argument_message(self):
        self.assertEqual(R.osc_decode(R.osc_encode("/remote")), [("/remote", [])])

    def test_bundle_is_flattened(self):
        a, b = R.osc_encode("/x", [1]), R.osc_encode("/y", ["z"])
        bundle = b"#bundle\0" + b"\0" * 8 + struct.pack(">i", len(a)) + a + struct.pack(">i", len(b)) + b
        self.assertEqual(R.osc_decode(bundle), [("/x", [1]), ("/y", ["z"])])

    def test_parse_arg(self):
        self.assertEqual([R.parse_arg(x) for x in ["2", "-1", "0.5", "fade", "s:2", "f:1", "i:3"]],
                         [2, -1, 0.5, "fade", "2", 1.0, 3])
        self.assertIsInstance(R.parse_arg("f:1"), float)


class AgainstMock(unittest.TestCase):
    def setUp(self):
        self.dev = MockDevice(port=0, discovery_port=0, heartbeat_timeout=2.5).start()
        self.rcv = R.RCV("127.0.0.1", port=self.dev.port, info={"model": 1, "model_name": "RØDECaster Video S"})
        self.rcv.connect()
        self.rcv.wait_settled()

    def tearDown(self):
        self.rcv.close()
        self.dev.stop()

    def sent(self, address):
        return [a for addr, a in self.dev.received if addr == address]

    def test_opening_handshake_and_state_dump(self):
        self.assertTrue(wait_for(lambda: self.sent("/remote") and self.sent("/show")))
        s = self.rcv.summary()
        self.assertEqual(s["show_name"], "Mock Show")
        self.assertEqual([x["name"] for x in s["scenes"]], ["Wide", "Host", "Guest", "Split", "Slides"])
        self.assertEqual(len(s["inputs"]), 4)          # Video S has 4 inputs, 5 scenes
        self.assertEqual(s["program"], ["scene", 1])

    def test_show_file_gives_audio_channels_in_mixer_order(self):
        self.assertTrue(wait_for(lambda: self.rcv.show_xml))
        chans = self.rcv.audio_channels()
        self.assertEqual([(c["n"], c["name"]) for c in chans],
                         [(1, "Host Mic"), (2, "Guest Mic"), (21, "USB 1"), (7, "SOUNDS"), (6, "Media Player")])
        self.assertFalse([c for c in chans if c["n"] == 6][0]["enabled"])

    def test_scene_by_letter_number_and_name(self):
        for value, expected in (("B", 2), ("3", 3), ("slides", 5)):
            self.rcv.action("scene", slot=value)
            self.assertTrue(wait_for(lambda: self.rcv.state.get("/show/pgmcurrent") == ["scene", expected]), value)
        self.assertEqual(self.sent("/device/scene"), [[2], [3], [5]])
        with self.assertRaises(ValueError):
            self.rcv.action("scene", slot="nope")

    def test_input_media_overlay_record(self):
        self.rcv.action("input", slot="Laptop")
        self.rcv.action("media", slot="A")
        self.rcv.action("overlay", slot="1")
        self.rcv.action("record", on="on")
        self.assertTrue(wait_for(lambda: self.rcv.summary()["recording"]))
        self.assertEqual(self.sent("/device/input"), [[3]])
        self.assertTrue(wait_for(lambda: self.rcv.state.get("/show/pgmcurrent") == ["media", 1]))
        self.assertEqual(self.sent("/device/media"), [[1]])
        self.assertEqual(self.sent("/device/toggleOverlay"), [[1]])
        self.assertEqual(self.rcv.summary()["overlay_on"], 1)

    def test_button_is_press_then_release(self):
        self.rcv.action("button", id=105)
        self.assertTrue(wait_for(lambda: len(self.sent("/device/button")) == 2))
        self.assertEqual(self.sent("/device/button"), [[105, 1], [105, 0]])

    def test_mute_by_name_toggles_and_fader_is_a_float(self):
        self.assertTrue(wait_for(lambda: self.rcv.show_xml))
        self.rcv.action("mute", channel="Host Mic")
        self.rcv.action("mute", channel="Host Mic")
        self.rcv.action("fader", channel="usb", level=0.25)
        self.rcv.action("mute", channel=2, on="on", mix="recording")
        self.assertTrue(wait_for(lambda: self.sent("/submix/recording/2/mute")))
        self.assertEqual(self.sent("/audioSource/1/scene_mute"), [[1], [0]])
        self.assertEqual(self.sent("/submix/stream/21/level"), [[0.25]])
        self.assertEqual(self.sent("/submix/recording/2/mute"), [[1]])

    def test_heartbeat_keeps_the_link_up(self):
        time.sleep(3.2)                     # longer than the mock's 2.5 s heartbeat timeout
        self.assertTrue(self.rcv.connected, self.rcv.error)
        self.assertGreaterEqual(self.rcv.heartbeats, 2)
        self.rcv.action("scene", slot="D")
        self.assertTrue(wait_for(lambda: self.sent("/device/scene") == [[4]]))

    def test_changes_from_elsewhere_are_mirrored(self):
        other = R.RCV("127.0.0.1", port=self.dev.port).connect()
        other.send("/device/scene", 5)
        self.assertTrue(wait_for(lambda: self.rcv.state.get("/show/pgmcurrent") == ["scene", 5]))
        other.close()

    def test_macro_with_steps_and_wait(self):
        with tempfile.TemporaryDirectory() as d:
            R.MACROS_PATH = os.path.join(d, "macros.json")
            R.save_macro("Intro", [["/device/media", 1], {"wait": 0.05}, {"action": "scene", "slot": "B"}])
            self.rcv.action("macro", name="Intro")
            self.assertTrue(wait_for(lambda: self.sent("/device/scene") == [[2]]))
            self.assertEqual(self.sent("/device/media"), [[1]])

    def test_discovery(self):
        R.DISCOVERY_PORT = self.dev.discovery_port
        found = R.discover(timeout=1.0, host="127.0.0.1")
        self.assertEqual(len(found), 1)
        self.assertEqual((found[0]["model_name"], found[0]["serial"], found[0]["version"]),
                         ("RØDECaster Video S", "MOCK0001", "1.4.04.1560"))


class Panel(unittest.TestCase):
    def setUp(self):
        self.dev = MockDevice(port=0, discovery_port=0).start()
        self.rcv = R.RCV("127.0.0.1", port=self.dev.port, info={"model": 1, "model_name": "RØDECaster Video S"})
        self.rcv.connect()
        self.rcv.wait_settled()
        self.tmp = tempfile.TemporaryDirectory()
        R.MACROS_PATH = os.path.join(self.tmp.name, "macros.json")
        self.httpd = R.make_panel(self.rcv, port=0)
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.base = "http://127.0.0.1:%d" % self.port
        page = urllib.request.urlopen(self.base + "/").read().decode()
        self.token = re.search(r'const TOKEN = "([^"]+)"', page).group(1)

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.rcv.close()
        self.dev.stop()
        self.tmp.cleanup()

    def call(self, path, body=None, token=True, host=None):
        req = urllib.request.Request(self.base + path, data=json.dumps(body).encode() if body is not None else None)
        req.add_header("Content-Type", "application/json")
        if token:
            req.add_header("X-RCV-Token", self.token)
        if host:
            req.add_header("Host", host)
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())

    def test_state_action_send_and_log(self):
        code, state = self.call("/api/state")
        self.assertEqual((code, state["connected"], state["scenes"][1]["name"]), (200, True, "Host"))
        self.assertEqual(self.call("/api/action", {"action": "scene", "slot": 2})[0], 200)
        self.assertEqual(self.call("/api/send", {"address": "/show/transition", "args": ["dip"]})[0], 200)
        self.assertTrue(wait_for(lambda: self.call("/api/state")[1]["program"] == ["scene", 2]))
        self.assertTrue(wait_for(lambda: self.call("/api/state")[1]["transition"] == "dip"))
        cmds = [e["cmd"] for e in self.call("/api/log?since=0")[1]["entries"]]
        self.assertIn("send /device/scene 2", cmds)
        self.assertIn("send /show/pgmcurrent scene 2", cmds)

    def test_bad_requests_are_refused(self):
        self.assertEqual(self.call("/api/state", token=False)[0], 403)
        self.assertEqual(self.call("/api/action", {"action": "scene", "slot": 2}, token=False)[0], 403)
        self.assertEqual(self.call("/api/state", host="evil.example:%d" % self.port)[0], 403)
        self.assertEqual(self.call("/api/action", {"action": "scene", "slot": "nope"})[0], 400)
        self.assertEqual(self.call("/api/send", {"address": "no-slash"})[0], 400)
        self.assertEqual([a for a, _ in self.dev.received if a == "/device/scene"], [])

    def test_unchanged_state_is_not_resent(self):
        state = self.call("/api/state")[1]
        self.assertFalse(state["studio"])
        self.assertEqual(state["inputs"][3]["signal"], "DISCONNECTED")
        self.assertEqual(self.call("/api/state?ver=" + urllib.parse.quote(state["ver"]))[1], {"unchanged": True})
        self.call("/api/action", {"action": "input", "slot": 2})
        self.assertTrue(wait_for(lambda: self.call("/api/state?ver=" + urllib.parse.quote(state["ver"]))[1]
                                 .get("program") == ["videoIn", 2]))

    def test_mute_shows_up_at_once(self):
        self.assertTrue(wait_for(lambda: self.call("/api/state")[1]["audio"]))
        self.call("/api/action", {"action": "mute", "channel": 1, "on": 1})
        self.call("/api/action", {"action": "fader", "channel": 1, "level": 0.4})
        host = [c for c in self.call("/api/state")[1]["audio"] if c["n"] == 1][0]
        self.assertEqual((host["muted"], round(host["level"], 2)), (True, 0.4))

    def test_delete_macro(self):
        self.call("/api/macros", {"name": "One", "address": "/device/scene", "args": ["1"]})
        self.call("/api/macros", {"name": "Two", "address": "/device/scene", "args": ["2"]})
        self.assertEqual(self.call("/api/macros/delete", {"name": "One"})[0], 200)
        self.assertEqual(list(self.call("/api/macros")[1]), ["Two"])
        self.assertEqual(self.call("/api/macros/delete", {"name": "One"})[0], 400)

    def test_save_and_run_macro(self):
        self.assertEqual(self.call("/api/macros", {"name": "Go guest", "address": "/device/scene", "args": ["3"]})[0], 200)
        self.assertEqual(self.call("/api/macros")[1], {"Go guest": [["/device/scene", 3]]})
        self.assertEqual(self.call("/api/action", {"action": "macro", "name": "Go guest"})[0], 200)
        self.assertTrue(wait_for(lambda: self.call("/api/state")[1]["program"] == ["scene", 3]))


class CommandLine(unittest.TestCase):
    def setUp(self):
        self.dev = MockDevice(port=0, discovery_port=0).start()
        self.home = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.dev.stop()
        self.home.cleanup()

    def run_cli(self, *words):
        env = dict(os.environ, HOME=self.home.name, RCV_DISCOVERY_PORT=str(self.dev.discovery_port),
                   RCV_MACROS=os.path.join(self.home.name, "macros.json"),
                   RCV_BACKUPS=os.path.join(self.home.name, "backups"))
        return subprocess.run([sys.executable, os.path.join(HERE, "rcv.py"), "--host", "127.0.0.1",
                               "--port", str(self.dev.port)] + list(words),
                              capture_output=True, text=True, env=env, timeout=30)

    def test_status_scene_send_dump(self):
        r = self.run_cli("status")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("RØDECaster Video S at 127.0.0.1  firmware 1.4.04.1560", r.stdout)
        self.assertIn("B Host", r.stdout)
        self.assertIn("Host Mic", r.stdout)
        self.assertEqual(self.run_cli("scene", "Guest").returncode, 0)
        self.assertEqual(self.run_cli("send", "/show/transition", "wipe").returncode, 0)
        self.assertIn(("/device/scene", [3]), self.dev.received)
        self.assertIn(("/show/transition", ["wipe"]), self.dev.received)
        dump = json.loads(self.run_cli("dump", "pgmcurrent").stdout)
        self.assertEqual(dump, {"/show/pgmcurrent": ["scene", 3]})

    def test_backup_then_compare(self):
        r = self.run_cli("compare")
        self.assertIn("No backups yet", r.stderr)
        r = self.run_cli("backup", "--note", "before the show")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("plus the show file", r.stdout)
        r = self.run_cli("compare")
        self.assertIn("No differences", r.stdout)
        self.run_cli("send", "/show/transition", "wipe")
        self.run_cli("mute", "Host Mic", "on")
        with self.dev.lock:      # pretend someone renamed a mic on the console
            self.dev.show_xml = self.dev.show_xml.replace("Guest Mic", "Avi")
        r = self.run_cli("compare")
        self.assertIn("Settings: 2 differences", r.stdout)
        self.assertRegex(r.stdout, r"~ /audioSource/1/scene_mute\s+0  ->  1")
        self.assertRegex(r.stdout, r"~ /show/transition\s+fade  ->  wipe")
        self.assertIn("Show file: 1 difference", r.stdout)
        self.assertRegex(r.stdout, r"audiosources/value1/name\s+Guest Mic  ->  Avi")
        self.assertNotIn("activeTimes", r.stdout)
        # two saved backups against each other
        self.assertEqual(self.run_cli("backup", os.path.join(self.home.name, "second.json")).returncode, 0)
        r = self.run_cli("compare", "latest", os.path.join(self.home.name, "second.json"), "--json")
        result = json.loads(r.stdout.split("\n", 2)[2])
        self.assertEqual([row[1] for row in result["settings"]], ["/audioSource/1/scene_mute", "/show/transition"])
        self.assertIn("before the show", self.run_cli("backups").stdout)

    def test_errors_are_plain(self):
        r = self.run_cli("scene", "nowhere")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("no scene called", r.stderr)
        self.assertNotIn("Traceback", r.stderr)


if __name__ == "__main__":
    unittest.main(verbosity=1)
