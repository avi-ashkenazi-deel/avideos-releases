#!/usr/bin/env python3
"""A pretend RØDECaster Video S, for trying rcv.py without the hardware.

    python3 mock_device.py                 # listens on 127.0.0.1:10024
    python3 rcv.py --host 127.0.0.1 serve

It speaks the same framing as the real console (little-endian length prefix,
OSC body, zero-length heartbeats) and drops clients that stop sending
heartbeats, so it also exercises the parts that are easy to get wrong.
"""
from __future__ import annotations

import argparse
import socket
import struct
import threading
import time

from rcv import DISCOVERY_MAGIC, frame, osc_decode

SHOW_XML = """<?xml version="1.0" encoding="UTF-8"?>
<RcvShow name="Mock Show" frameRate="30" transition="fade">
  <AudioMixer><audiosources>
    <value0><enabled>true</enabled><position>0</position><name>Host Mic</name><level>63</level></value0>
    <value1><enabled>true</enabled><position>1</position><name>Guest Mic</name><level>60</level></value1>
    <value5><enabled>false</enabled><position>5</position><name>Media Player</name><level>50</level></value5>
    <value6><enabled>true</enabled><position>3</position><name>SOUNDS</name><level>50</level></value6>
    <value20><enabled>true</enabled><position>2</position><name>USB 1</name><level>50</level></value20>
  </audiosources></AudioMixer>
</RcvShow>"""


class MockDevice:
    def __init__(self, host="127.0.0.1", port=10024, discovery_port=9999, heartbeat_timeout=4.0):
        self.host, self.port, self.discovery_port = host, port, discovery_port
        self.heartbeat_timeout = heartbeat_timeout
        self.received = []                 # every (address, args) any client sent
        self.clients = []
        self.lock = threading.Lock()
        self.state = {
            "/show/name": ["Mock Show"], "/show/pgmcurrent": ["scene", 1], "/show/record": [0], "/show/live": [0],
            "/show/recordEnabled": [1], "/show/liveEnabled": [1], "/auto_switching/enabled": [0],
            "/show/transition": ["fade"], "/show/PgmOverlay": [0], "/show/switchingMode": ["instant"],
            "/show/activeTimes": ["00:00:00", "00:00:00"],
        }
        self._started = {}
        self.show_xml = SHOW_XML
        for i, name in enumerate(["Wide", "Host", "Guest", "Split", "Slides"], 1):
            self.state["/show/scene/%d/name" % i] = [name]
            self.state["/show/MediaFiles/%d/name" % i] = ["intro.mp4" if i == 1 else ""]
            self.state["/show/OverlayFiles/%d/name" % i] = ["lower-third.png" if i == 1 else ""]
        for i, name in enumerate(["Cam 1", "Cam 2", "Laptop", "iPad"], 1):
            self.state["/videoIn/%d/name" % i] = [name]
            self.state["/videoIn/%d/standard" % i] = ["DISCONNECTED" if i == 4 else "1080p60"]
        for n in (1, 2, 6, 7, 21):
            self.state["/audioSource/%d/scene_mute" % n] = [0]
        self._stop = threading.Event()
        self._tcp = self._udp = None

    def start(self):
        self._tcp = socket.socket()
        self._tcp.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._tcp.bind((self.host, self.port))
        self.port = self._tcp.getsockname()[1]
        self._tcp.listen()
        threading.Thread(target=self._accept, daemon=True).start()
        self._udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self._udp.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._udp.bind((self.host, self.discovery_port))
        self.discovery_port = self._udp.getsockname()[1]
        threading.Thread(target=self._discovery, daemon=True).start()
        threading.Thread(target=self._clock, daemon=True).start()
        return self

    def stop(self):
        self._stop.set()
        for s in [self._tcp, self._udp] + self.clients:
            try:
                s.close()
            except OSError:
                pass

    def _clock(self):
        def fmt(t0):
            if not t0:
                return "00:00:00"
            d = int(time.time() - t0)
            return "%02d:%02d:%02d" % (d // 3600, d // 60 % 60, d % 60)
        while not self._stop.wait(1.0):
            times = [fmt(self._started.get("/show/live")), fmt(self._started.get("/show/record"))]
            if times != self.state["/show/activeTimes"]:
                self._set("/show/activeTimes", times)

    def _discovery(self):
        while not self._stop.is_set():
            try:
                data, addr = self._udp.recvfrom(1024)
            except OSError:
                return
            if data.startswith(DISCOVERY_MAGIC):
                self._udp.sendto(b'<RcvDevice name="RCV-MOCK" serial_no="MOCK0001 " sw_version="1.4.04.1560" '
                                 b'device_model="1" type="RodeCasterVideo"/>', addr)

    def _accept(self):
        while not self._stop.is_set():
            try:
                conn, _ = self._tcp.accept()
            except OSError:
                return
            self.clients.append(conn)
            threading.Thread(target=self._client, args=(conn,), daemon=True).start()

    def _push(self, address, args, only=None):
        data = frame(address, args)
        for c in ([only] if only else list(self.clients)):
            try:
                c.sendall(data)
            except OSError:
                pass

    def _client(self, conn):
        conn.settimeout(0.5)
        with self.lock:
            for address, args in self.state.items():   # the console dumps its state unasked
                self._push(address, args, only=conn)
        buf, last_hb, last_sent = b"", time.time(), 0.0
        try:
            while not self._stop.is_set():
                if time.time() - last_sent > 1.1:
                    conn.sendall(b"\0\0\0\0")
                    last_sent = time.time()
                if time.time() - last_hb > self.heartbeat_timeout:
                    break                              # no heartbeat from the client: hang up
                try:
                    chunk = conn.recv(65536)
                except socket.timeout:
                    continue
                if not chunk:
                    break
                buf += chunk
                while len(buf) >= 4:
                    n = struct.unpack_from("<I", buf)[0]
                    if len(buf) < 4 + n:
                        break
                    body, buf = buf[4:4 + n], buf[4 + n:]
                    if n == 0:
                        last_hb = time.time()
                        continue
                    for address, args in osc_decode(body):
                        self._on_message(conn, address, args)
        except OSError:
            pass
        finally:
            if conn in self.clients:
                self.clients.remove(conn)
            conn.close()

    def _set(self, address, args):
        with self.lock:
            self.state[address] = args
        self._push(address, args)

    def _on_message(self, conn, address, args):
        self.received.append((address, args))
        if address == "/show":
            self._push("/show", [self.show_xml.encode()], only=conn)
        elif address in ("/device/scene", "/device/input", "/device/media"):
            kind = {"/device/scene": "scene", "/device/input": "videoIn", "/device/media": "media"}[address]
            studio = str(self.state["/show/switchingMode"][0]).startswith("studio")
            self._set("/show/pvwcurrent" if studio else "/show/pgmcurrent", [kind, args[0]])
        elif address in ("/actionCut", "/actionAuto"):
            pgm, pvw = self.state["/show/pgmcurrent"], self.state.get("/show/pvwcurrent")
            if pvw:
                self._set("/show/pgmcurrent", pvw)
                self._set("/show/pvwcurrent", pgm)
        elif address == "/device/toggleOverlay":
            current = self.state["/show/PgmOverlay"][0]
            self._set("/show/PgmOverlay", [0 if current == args[0] else args[0]])
        elif address in ("/show/record", "/show/live"):
            self._started[address] = time.time() if args[0] else None
            self._set(address, args)
        elif address in ("/auto_switching/enabled", "/show/transition", "/show/switchingMode", "/show/transition_time"):
            self._set(address, args)
        elif address.startswith("/submix/"):
            # faders reach other clients but are not echoed to the sender, like the real thing
            data = frame(address, args)
            for c in list(self.clients):
                if c is not conn:
                    try:
                        c.sendall(data)
                    except OSError:
                        pass
        elif address.startswith("/audioSource/"):
            with self.lock:
                self.state[address] = args     # applied silently, no echo


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--port", type=int, default=10024)
    ap.add_argument("--discovery-port", type=int, default=9999)
    a = ap.parse_args()
    dev = MockDevice(port=a.port, discovery_port=a.discovery_port).start()
    print("Mock RØDECaster Video S on 127.0.0.1:%d (discovery UDP %d). Ctrl-C to stop." % (dev.port, dev.discovery_port))
    try:
        while True:
            time.sleep(1)
            if dev.received:
                for address, args in dev.received:
                    print("  got", address, args)
                dev.received.clear()
    except KeyboardInterrupt:
        dev.stop()
