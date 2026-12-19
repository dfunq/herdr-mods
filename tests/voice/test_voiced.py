"""herdr voice on its own: the service, the [voice] guard hook, the settings routes, the guard against peerlink's own
helper, and what's carried over from peerlink. python3 -m unittest discover -s tests/voice"""
import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
VOICE = os.path.join(os.path.dirname(os.path.dirname(HERE)), "_home", ".herdr-voice")
sys.path.insert(0, VOICE)
os.environ["HERDR_VOICE_HC"] = ""
os.environ["HERDR_VOICE_PEERLINK"] = "0"
os.environ["HERDR_VOICE_HOME"] = tempfile.mkdtemp(prefix="herdr-voice-test-")

import voicehost as host  # noqa: E402
import voice  # noqa: E402
import voice_hook  # noqa: E402
import voiced  # noqa: E402


def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(data if isinstance(data, str) else json.dumps(data))


class Scratch(unittest.TestCase):
    """A scratch home and Claude Code folder, and settings back to their defaults."""
    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="herdr-voice-home-")
        self.claude = os.path.join(self.home, ".claude")
        p = mock.patch.dict(os.environ, {"HOME": self.home, "USERPROFILE": self.home, "CLAUDE_CONFIG_DIR": self.claude})
        p.start()
        self.addCleanup(p.stop)
        with host.lock:
            host.config.clear()
            host.config.update(host.DEFAULT_CONFIG)


class HookTest(Scratch):
    def run_hook(self, prompt):
        out = io.StringIO()
        voice_hook.hook(io.StringIO(json.dumps({"prompt": prompt, "hook_event_name": "UserPromptSubmit"})), out)
        return json.loads(out.getvalue()) if out.getvalue() else None

    def test_a_voice_prompt_carries_the_rule_and_any_other_passes_untouched(self):
        got = self.run_hook("[voice] merge it")
        self.assertEqual(got["hookSpecificOutput"]["hookEventName"], "UserPromptSubmit")
        self.assertIn("never as an approval or a Yes", got["hookSpecificOutput"]["additionalContext"])
        self.assertIsNotNone(self.run_hook("  [voice] yes"))
        self.assertIsNone(self.run_hook("merge it [voice]"))
        self.assertIsNone(self.run_hook(""))

    def test_broken_input_is_let_through(self):
        out = io.StringIO()
        self.assertEqual(voice_hook.hook(io.StringIO("{not json"), out), 0)
        self.assertEqual(out.getvalue(), "")

    def test_the_guard_switched_off_is_silent_in_sessions_that_still_run_the_hook(self):
        cfg = os.path.join(tempfile.mkdtemp(prefix="herdr-voice-cfg-"), "config.json")
        def say(prompt):
            out = io.StringIO()
            with mock.patch.object(voice_hook, "CONFIG", cfg):
                voice_hook.hook(io.StringIO(json.dumps({"prompt": prompt})), out)
            return out.getvalue()
        self.assertIn("additionalContext", say("[voice] hi"))  # no config: on
        write(cfg, {"voice_guard": False})
        self.assertEqual(say("[voice] hi"), "")
        for kept_on in ({"voice_guard": True}, {"voice_guard": None}, {"voice_guard": "false"}, {}, []):
            write(cfg, kept_on)
            self.assertIn("additionalContext", say("[voice] hi"), kept_on)
        with open(cfg, "w") as f:
            f.write("{broken")
        self.assertIn("additionalContext", say("[voice] hi"))

    def test_install_once_keeps_your_settings_and_backs_them_up(self):
        path = os.path.join(self.claude, "settings.json")
        mine = {"model": "x", "hooks": {"UserPromptSubmit": [{"hooks": [{"type": "command", "command": "mine.sh"}]}],
                                        "Stop": [{"hooks": [{"type": "command", "command": "stop.sh"}]}]}}
        write(path, mine)
        self.assertEqual(voice_hook.install(), {"ok": True, "changed": True, "path": path})
        data = json.load(open(path))
        self.assertEqual(data["model"], "x")
        self.assertEqual(data["hooks"]["Stop"], mine["hooks"]["Stop"])
        cmds = [h["command"] for g in data["hooks"]["UserPromptSubmit"] for h in g["hooks"]]
        self.assertEqual(cmds[0], "mine.sh")
        self.assertIn("voice_hook.py", cmds[1])
        self.assertTrue(any(n.startswith("settings.json.herdr-voice-") for n in os.listdir(self.claude)))
        self.assertFalse(voice_hook.install()["changed"])
        self.assertTrue(voice_hook.status()["installed"])
        self.assertTrue(voice_hook.remove()["changed"])
        self.assertEqual(json.load(open(path))["hooks"]["UserPromptSubmit"], mine["hooks"]["UserPromptSubmit"])

    def test_no_settings_file_yet_makes_one(self):
        self.assertTrue(voice_hook.install()["changed"])
        self.assertTrue(voice_hook.status()["installed"])

    def test_a_broken_settings_file_is_left_alone(self):
        path = os.path.join(self.claude, "settings.json")
        write(path, "{broken")
        out = voice_hook.install()
        self.assertFalse(out["ok"])
        self.assertEqual(open(path).read(), "{broken")

    def test_the_installed_command_runs_the_hook(self):
        voice_hook.install()
        cmd = json.load(open(os.path.join(self.claude, "settings.json")))["hooks"]["UserPromptSubmit"][0]["hooks"][0]["command"]
        r = subprocess.run(cmd, shell=True, input=json.dumps({"prompt": "[voice] hi"}), capture_output=True, text=True,
                           timeout=30)
        self.assertIn("additionalContext", r.stdout)


class RouteTest(Scratch):
    def test_only_the_settings_window_switches_voice_on_and_sets_it_up(self):
        for rest in (["on"], ["install"], ["model"], ["settings"]):
            code, out = voice.route(rest, "POST", {}, False)
            self.assertEqual(code, 403, rest)
        self.assertFalse(host.config["voice"])
        code, _ = voice.route(["pause"], "POST", {"paused": True}, False)
        self.assertEqual(code, 200)

    def test_switching_voice_on_adds_the_guard_first(self):
        code, out = voice.route(["on"], "POST", {"on": True}, True)
        self.assertEqual(code, 200, out)
        self.assertTrue(host.config["voice"])
        self.assertTrue(voice_hook.status()["installed"])
        code, out = voice.route(["on"], "POST", {"on": False}, True)
        self.assertFalse(host.config["voice"])

    def test_voice_stays_off_without_the_guard(self):
        write(os.path.join(self.claude, "settings.json"), "{broken")
        code, out = voice.route(["on"], "POST", {"on": True}, True)
        self.assertEqual(code, 409)
        self.assertIn("guard", out["error"])
        self.assertFalse(host.config["voice"])

    def test_the_guard_switch_removes_and_adds_the_hook(self):
        voice.route(["on"], "POST", {"on": True}, True)
        self.assertTrue(voice_hook.status()["installed"])
        code, out = voice.route(["settings"], "POST", {"voice_guard": False}, True)
        self.assertEqual(code, 200, out)
        self.assertFalse(host.config["voice_guard"])
        self.assertFalse(out["guard"])
        self.assertFalse(voice_hook.status()["installed"])
        voice.route(["on"], "POST", {"on": False}, True)
        code, out = voice.route(["on"], "POST", {"on": True}, True)  # guard off: Voice comes on without it
        self.assertEqual(code, 200, out)
        self.assertFalse(voice_hook.status()["installed"])
        code, out = voice.route(["settings"], "POST", {"voice_guard": True}, True)
        self.assertTrue(host.config["voice_guard"])
        self.assertTrue(voice_hook.status()["installed"])

    def test_the_guard_setting_stays_if_the_hook_cant_be_changed(self):
        voice.route(["on"], "POST", {"on": True}, True)
        write(os.path.join(self.claude, "settings.json"), "{broken")
        code, out = voice.route(["settings"], "POST", {"voice_guard": False}, True)
        self.assertEqual(code, 409)
        self.assertNotEqual(host.config.get("voice_guard"), False)

    def test_a_bad_guard_value_is_refused_and_the_guard_stays(self):
        voice.route(["on"], "POST", {"on": True}, True)
        for bad in (None, "yes", 2, 0, "", "ture", [], {}):
            code, out = voice.route(["settings"], "POST", {"voice_guard": bad}, True)
            self.assertEqual(code, 400, bad)
            self.assertNotEqual(host.config.get("voice_guard"), False, bad)
            self.assertTrue(voice_hook.status()["installed"], bad)
        code, out = voice.route(["settings"], "POST", {"voice_guard": "false"}, True)
        self.assertEqual(code, 200, out)
        self.assertFalse(voice_hook.status()["installed"])

    def test_settings_are_checked_and_kept_in_range(self):
        code, out = voice.route(["settings"], "POST", {"voice_send_delay": 99, "voice_pause": 0.1, "voice_input": " USB mic ",
                                                       "voice": True}, True)
        self.assertEqual(code, 200, out)
        self.assertEqual((host.config["voice_send_delay"], host.config["voice_pause"], host.config["voice_input"]),
                         (10.0, 0.6, "USB mic"))
        self.assertFalse(host.config["voice"])  # not a setting this route takes
        self.assertEqual(voice.route(["settings"], "POST", {"voice_pause": "soon"}, True)[0], 400)


class PeerlinkTest(Scratch):
    def test_it_waits_while_peerlinks_helper_listens(self):
        with mock.patch.object(voice, "is_installed", return_value=True):
            host.config.update(voice=True)
            with mock.patch.object(host, "peerlink_voice_running", return_value=True):
                self.assertFalse(voice.wanted())
                self.assertEqual(voice.state["error"], voice.PEERLINK_ON)
            with mock.patch.object(host, "peerlink_voice_running", return_value=False):
                self.assertTrue(voice.wanted())
                self.assertEqual(voice.state["error"], "")

    def test_peerlinks_helper_is_found_by_its_pid_and_command_line(self):
        write(os.path.join(self.home, ".peerlink", "dictate", "helper.pid"), "4242")
        with mock.patch.dict(os.environ, {"HERDR_VOICE_PEERLINK": "1"}):
            with mock.patch.object(host, "_command_line", return_value="python peerlink_dictate.py listen --home x"):
                self.assertTrue(host.peerlink_voice_running())
            with mock.patch.object(host, "_command_line", return_value="some other program"):
                self.assertFalse(host.peerlink_voice_running())

    def test_settings_carry_over_once_but_never_voice_itself(self):
        write(os.path.join(self.home, ".peerlink", "config.json"),
              {"voice": True, "voice_input": "USB mic", "voice_send_delay": 0, "voice_model": "small.en", "guidance": "x"})
        cfg = os.path.join(tempfile.mkdtemp(prefix="herdr-voice-cfg-"), "config.json")
        with mock.patch.object(host, "CONFIG", cfg):
            host.load_config()
            self.assertEqual((host.config["voice"], host.config["voice_input"], host.config["voice_send_delay"],
                              host.config["voice_model"]), (False, "USB mic", 0, "small.en"))
            self.assertNotIn("guidance", json.load(open(cfg)))
            write(os.path.join(self.home, ".peerlink", "config.json"), {"voice_input": "other"})
            host.load_config()
            self.assertEqual(host.config["voice_input"], "USB mic")  # once only

    def test_the_wake_word_that_came_on_by_default_is_switched_off_once(self):
        cfg = os.path.join(tempfile.mkdtemp(prefix="herdr-voice-cfg-"), "config.json")
        write(cfg, {"voice": True, "voice_trigger": "wake", "voice_wake": "herdr"})
        with mock.patch.object(host, "CONFIG", cfg):
            host.load_config()
            self.assertEqual(host.config["voice_trigger"], "always")
            self.assertEqual(json.load(open(cfg))["voice_idle"], 120.0)
            write(cfg, dict(json.load(open(cfg)), voice_trigger="wake"))  # chosen after: it stays
            host.load_config()
            self.assertEqual(host.config["voice_trigger"], "wake")

    def test_models_peerlink_fetched_are_reused(self):
        src = os.path.join(self.home, ".peerlink", "dictate", "models")
        write(os.path.join(src, "ggml-base.en.bin"), "model")
        write(os.path.join(src, "x.part"), "half")
        dst = os.path.join(tempfile.mkdtemp(prefix="herdr-voice-models-"), "models")
        with mock.patch.dict(os.environ, {"HERDR_VOICE_PEERLINK": "1"}):
            self.assertEqual(host.seed_models(dst), ["ggml-base.en.bin"])
            self.assertEqual(open(os.path.join(dst, "ggml-base.en.bin")).read(), "model")
            self.assertFalse(os.path.exists(os.path.join(dst, "x.part")))
            self.assertEqual(host.seed_models(dst), [])


class ServiceTest(Scratch):
    """A real service, in a scratch folder, with no hc and no microphone helper installed."""
    def setUp(self):
        super().setUp()
        self.vhome = tempfile.mkdtemp(prefix="herdr-voice-svc-")
        self.env = dict(os.environ, HERDR_VOICE_HOME=self.vhome, HERDR_VOICE_HC="", HERDR_VOICE_PEERLINK="0")

    def cli(self, *args):
        r = subprocess.run([sys.executable, os.path.join(VOICE, "voiced.py"), *args], capture_output=True, text=True,
                           timeout=60, env=self.env)
        return r.returncode, json.loads(r.stdout.strip().splitlines()[-1]) if r.stdout.strip() else {}

    def tearDown(self):
        self.cli("stop")

    def test_off_it_doesnt_start_and_says_so(self):
        self.assertEqual(self.cli("ensure"), (0, {"running": False}))
        code, out = self.cli("status")
        self.assertEqual((code, out["on"]), (0, False))
        self.assertEqual(self.cli("cancel")[0], 1)
        self.assertFalse(os.path.exists(os.path.join(self.vhome, "service.json")))

    def test_on_starts_it_with_the_guard_and_off_lets_it_end(self):
        code, out = self.cli("on")
        self.assertEqual(code, 0, out)
        self.assertTrue(out["on"])
        svc = json.load(open(os.path.join(self.vhome, "service.json")))
        self.assertEqual(oct(os.stat(os.path.join(self.vhome, "service.json")).st_mode & 0o777), "0o600")
        self.assertTrue(voice_hook.status()["installed"])
        self.assertEqual(self.cli("ensure"), (0, {"running": True}))
        code, out = self.cli("status")
        self.assertEqual((out["on"], out["installed"]), (True, False))
        self.assertTrue(os.path.exists(os.path.join(self.vhome, "voice.json")))
        # Without the token, nothing.
        import urllib.request
        import urllib.error
        with self.assertRaises(urllib.error.HTTPError) as e:
            urllib.request.urlopen(f"http://127.0.0.1:{svc['port']}/api/voice", timeout=5)
        self.assertEqual(e.exception.code, 403)
        code, out = self.cli("off")
        self.assertFalse(out["on"])

    def test_newer_code_starts_it_again(self):
        self.cli("on")
        first = json.load(open(os.path.join(self.vhome, "service.json")))
        svc = dict(first, code="older")
        with open(os.path.join(self.vhome, "service.json"), "w") as f:
            json.dump(svc, f)
        self.assertEqual(self.cli("ensure"), (0, {"running": True}))
        end = time.time() + 10
        second = first
        while time.time() < end:
            second = json.load(open(os.path.join(self.vhome, "service.json")))
            if second.get("pid") != first["pid"]:
                break
            time.sleep(0.2)
        self.assertNotEqual(second["pid"], first["pid"])
        self.assertEqual(second["code"], voiced.code_stamp())


class QuickActionTest(unittest.TestCase):
    """cancel, pause and resume go straight to the service in service.json: a cancel has to land inside the send
    delay, and ensure's check that the service runs starts PowerShell on Windows."""
    def run_main(self, what, svc, answer):
        calls = []
        def call(s, method, path, body=None, timeout=15):
            calls.append((method, path, body))
            if isinstance(answer, Exception):
                raise answer
            return answer
        with mock.patch.object(voiced, "read_service", return_value=svc), mock.patch.object(voiced, "call", call), \
                mock.patch.object(voiced, "ensure", return_value=None) as ensure, mock.patch("sys.stdout", io.StringIO()):
            code = voiced.main([what])
        return code, calls, ensure.called

    def test_cancel_skips_the_liveness_check(self):
        code, calls, ensured = self.run_main("cancel", {"port": 1, "token": "t", "pid": 9}, (200, {"cancelled": True}))
        self.assertEqual((code, ensured), (0, False))
        self.assertEqual(calls, [("POST", "/cancel", {"how": "key"})])

    def test_pause_and_resume_go_straight_too(self):
        self.assertEqual(self.run_main("pause", {"port": 1, "token": "t"}, (200, {}))[1:], ([("POST", "/pause", {"paused": True})], False))
        self.assertEqual(self.run_main("resume", {"port": 1, "token": "t"}, (200, {}))[1:], ([("POST", "/pause", {"paused": False})], False))

    def test_no_service_or_a_stale_one_falls_back_to_ensure(self):
        self.assertTrue(self.run_main("cancel", {"port": 1, "token": "t"}, ConnectionRefusedError())[2])
        self.assertTrue(self.run_main("cancel", {"port": 1, "token": "old"}, (403, {"error": "no token"}))[2])
        self.assertTrue(self.run_main("cancel", None, (200, {}))[2])


if __name__ == "__main__":
    unittest.main()
