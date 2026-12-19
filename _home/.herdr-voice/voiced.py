#!/usr/bin/env python3
"""herdr voice's service: runs voice.py (which starts and watches the microphone helper) for as long as Voice is on,
and answers the herdr app's mic and settings. Standard library only; the helper has its own venv.

    voiced.py ensure            start the service if Voice is on and it isn't running (the work mod runs this)
    voiced.py status            the state, as JSON (also in ~/.herdr-voice/voice.json, which the mic reads)
    voiced.py cancel            drop what's waiting to be sent
    voiced.py listen            take what's said in the next few seconds without the wake word (the listen key)
    voiced.py pause | resume    the microphone
    voiced.py on | off          Voice itself (the work settings > Voice)
    voiced.py install           make the helper's venv and fetch its models (the settings' Install button)
    voiced.py model NAME        switch the speech model
    voiced.py settings JSON     {"voice_input", "voice_send_delay", "voice_pause", "voice_trigger", "voice_wake",
                                 "voice_follow", "voice_idle", "voice_guard"}
    voiced.py devices           the microphones there are
    voiced.py hook install      add the [voice] guard to Claude Code's settings (voice_hook.py)
    voiced.py stop              end the service

The service listens on 127.0.0.1 only, on a port it picks, and takes a request only with the token in service.json
(readable by you alone). It ends by itself a little after Voice is switched off, and a newer copy of its code (an
upgrade of herdr mods) makes `ensure` start it again.
"""
import hashlib
import json
import os
import secrets
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import voicehost as host  # noqa: E402

SERVICE = os.path.join(host.HOME, "service.json")
IDLE_EXIT_S = 20  # Voice off, nothing installing or fetching, for this long: the service ends
CODE_FILES = ("voiced.py", "voice.py", "voicehost.py", "dictate.py", "herdr_adapter.py", "requirements.txt")


def code_stamp():
    """A hash of the service's own files: when an upgrade changes them, ensure starts it again."""
    h = hashlib.sha256()
    for name in CODE_FILES:
        try:
            with open(os.path.join(host._here, name), "rb") as f:
                h.update(f.read())
        except OSError:
            h.update(b"-")
    return h.hexdigest()[:16]


def read_service():
    s = host.read_json(SERVICE)
    return s if isinstance(s, dict) and s.get("port") and s.get("token") else None


def alive(svc):
    """The service named in service.json is running (its pid runs voiced.py serve for this folder)."""
    if not svc or not svc.get("pid"):
        return False
    cmd = host._command_line(svc["pid"])
    return "voiced.py" in cmd and " serve" in cmd


def call(svc, method, path, body=None, timeout=15):
    req = urllib.request.Request(f"http://127.0.0.1:{svc['port']}/api/voice{path}", method=method,
                                 data=json.dumps(body or {}).encode() if method == "POST" else None,
                                 headers={"Authorization": f"Bearer {svc['token']}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"{}")
        except ValueError:
            return e.code, {"error": str(e)}


# -- The service -------------------------------------------------------------------------------------------------------

def serve():
    import voice  # here, so the client commands never load the engine
    host.load_config()
    os.makedirs(host.HOME, exist_ok=True)
    token = secrets.token_urlsafe(24)
    done = threading.Event()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _answer(self, method):
            if self.headers.get("Authorization") != f"Bearer {token}":
                return self._send(403, {"error": "no token"})
            parts = [p for p in self.path.split("?")[0].split("/") if p]
            if parts[:2] != ["api", "voice"]:
                return self._send(404, {"error": "not found"})
            body = {}
            if method == "POST":
                try:
                    body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
                except ValueError:
                    return self._send(400, {"error": "not JSON"})
                if not isinstance(body, dict):
                    body = {}
            if parts[2:] == ["stop"] and method == "POST":
                done.set()
                return self._send(200, {"ok": True})
            try:
                code, out = voice.route(parts[2:], method, body, True)
            except Exception as err:  # one bad request never ends the service
                host.log("voice", "request failed:", repr(err))
                code, out = 500, {"error": repr(err)[:300]}
            return self._send(code, out)

        def _send(self, code, out):
            data = json.dumps(out).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            self._answer("GET")

        def do_POST(self):
            self._answer("POST")

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    svc = {"pid": os.getpid(), "port": server.server_address[1], "token": token, "code": code_stamp(),
           "started": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
    host.write_json(SERVICE, svc)
    try:
        os.chmod(SERVICE, 0o600)
    except OSError:
        pass
    threading.Thread(target=server.serve_forever, name="voiced-http", daemon=True).start()
    host.log("voice", "service started, pid", os.getpid())
    voice.start()
    idle_since = None
    try:
        while not done.wait(1.0):
            busy = host.config.get("voice") or voice._installing[0] or voice._fetching[0]
            idle_since = None if busy else (idle_since or time.time())
            if idle_since and time.time() - idle_since > IDLE_EXIT_S:
                break
            if not alive_file(svc):
                break  # another service took over the file
    finally:
        voice.stop_helper()
        voice.publish()
        server.shutdown()
        if alive_file(svc):
            try:
                os.remove(SERVICE)
            except OSError:
                pass
        host.log("voice", "service ended")


def alive_file(svc):
    cur = host.read_json(SERVICE)
    return isinstance(cur, dict) and cur.get("pid") == svc["pid"] and cur.get("token") == svc["token"]


# -- The client --------------------------------------------------------------------------------------------------------

def spawn():
    """Start `serve` detached from whoever asked (the herdr app's mod), and wait for it to answer."""
    os.makedirs(host.HOME, exist_ok=True)
    argv = [sys.executable, "-X", "utf8", os.path.abspath(__file__), "serve"]
    kw = {"stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "cwd": host.HOME}
    log = open(os.path.join(host.HOME, "service.log"), "ab")
    if os.name == "nt":
        kw["creationflags"] = 0x00000008 | 0x00000200 | getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
    else:
        kw["start_new_session"] = True
    try:
        subprocess.Popen(argv, stderr=log, **kw)
    finally:
        log.close()
    end = time.time() + 15
    while time.time() < end:
        svc = read_service()
        if svc and alive(svc):
            try:
                call(svc, "GET", "", timeout=3)
                return svc
            except OSError:
                pass
        time.sleep(0.2)
    return None


def ensure(force=False):
    """The running service, started (or started again, when its code is older) if Voice is on or force. None when
    Voice is off and it isn't running."""
    svc = read_service()
    running = alive(svc)
    if running and svc.get("code") != code_stamp():
        host.log("voice", "newer service code: starting it again")
        try:
            call(svc, "POST", "/stop", timeout=5)
        except OSError:
            pass
        end = time.time() + 10
        while alive(svc) and time.time() < end:
            time.sleep(0.2)
        running = False
    if running:
        return svc
    host.load_config()
    if not (force or host.config.get("voice")):
        return None
    return spawn()


def offline_status():
    """The state with no service running: Voice off (or not started yet), from the settings and files."""
    import voice
    host.load_config()
    return voice.snapshot()


def main(argv=None):
    args = list(sys.argv[1:] if argv is None else argv)
    what = args[0] if args else "status"
    if what == "serve":
        return serve()
    if what == "hook":
        import voice_hook
        return voice_hook.main(args[1:])
    if what == "ensure":
        svc = ensure()
        print(json.dumps({"running": bool(svc)}))
        return 0
    if what == "stop":
        svc = read_service()
        if alive(svc):
            call(svc, "POST", "/stop", timeout=5)
        print(json.dumps({"ok": True}))
        return 0
    routes = {"status": ("GET", "", None, False), "devices": ("GET", "/devices", None, True),
              "cancel": ("POST", "/cancel", {"how": "key"}, False), "listen": ("POST", "/listen", {}, False),
              "pause": ("POST", "/pause", {"paused": True}, False), "resume": ("POST", "/pause", {"paused": False}, False),
              "on": ("POST", "/on", {"on": True}, True), "off": ("POST", "/on", {"on": False}, False),
              "install": ("POST", "/install", {}, True)}
    if what == "model" and len(args) > 1:
        routes["model"] = ("POST", "/model", {"model": args[1]}, True)
    if what == "settings" and len(args) > 1:
        try:
            routes["settings"] = ("POST", "/settings", json.loads(args[1]), True)
        except ValueError:
            sys.exit("settings takes JSON, e.g. '{\"voice_send_delay\": 2}'")
    if what not in routes:
        sys.exit(__doc__)
    method, path, body, force = routes[what]
    if what in ("cancel", "listen", "pause", "resume"):
        # Straight to the service in service.json: a cancel has to land inside the send delay, and ensure's check
        # that the service runs starts PowerShell on Windows, which takes longer than that.
        svc = read_service()
        if svc:
            try:
                code, out = call(svc, method, path, body, timeout=5)
                if code != 403:
                    print(json.dumps(out))
                    return 0 if code < 400 else 1
            except OSError:
                pass  # not running: ensure below says so
    svc = ensure(force=force)
    if not svc:
        if what == "status":
            print(json.dumps(offline_status()))
            return 0
        if what == "off":
            host.load_config()
            host.config["voice"] = False
            host.save_config()
            print(json.dumps(offline_status()))
            return 0
        print(json.dumps({"error": "Voice is off: switch it on in the work settings (the gear) > Voice"}))
        return 1
    code, out = call(svc, method, path, body, timeout=60)
    print(json.dumps(out))
    return 0 if code < 400 else 1


if __name__ == "__main__":
    sys.exit(main() or 0)
