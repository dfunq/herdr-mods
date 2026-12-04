"""Tests for model.py. Run: python3 -m unittest discover -s plugins/agent-model

The Windows branches are tested here on any OS by standing in for os.name, msvcrt and Popen.
"""
import ast, errno, importlib, json, os, sys, tempfile, tomllib, types, unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import model  # noqa: E402


def fake_msvcrt(error=None):
    """A stand-in msvcrt whose locking() raises `error`, or succeeds when it's None."""
    calls = []

    def locking(fd, mode, nbytes):
        calls.append((fd, mode, nbytes))
        if error:
            raise error
    return types.SimpleNamespace(LK_NBLCK=2, locking=locking, calls=calls)


class Temp(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        for name, path in (("STATE", self.dir.name), ("PIDFILE", self.path("watch.pid")),
                           ("LOCKFILE", self.path("watch.lock"))):
            p = mock.patch.object(model, name, path)
            p.start(); self.addCleanup(p.stop)
        self.addCleanup(model.REPORTED.clear)
        self.addCleanup(model.PATHS.clear)

    def path(self, name):
        return os.path.join(self.dir.name, name)


class WindowsWatcher(Temp):
    def test_watch_on_windows_spawns_serve_and_never_forks(self):
        with mock.patch.object(model.os, "name", "nt"), \
             mock.patch.object(model.subprocess, "Popen") as popen, \
             mock.patch.object(model.os, "fork", create=True, side_effect=AssertionError("fork")):
            model.start_watcher()
        cmd = popen.call_args.args[0]
        self.assertEqual(cmd, [sys.executable, os.path.abspath(model.__file__), "--serve"])
        flags = popen.call_args.kwargs["creationflags"]
        self.assertTrue(flags & 0x08000000, "CREATE_NO_WINDOW")
        self.assertTrue(flags & 0x00000200, "CREATE_NEW_PROCESS_GROUP")
        self.assertTrue(flags & 0x01000000, "CREATE_BREAKAWAY_FROM_JOB")
        self.assertEqual(popen.call_args.kwargs["stdout"], model.subprocess.DEVNULL)

    def test_spawn_retries_inside_the_job_when_breakaway_is_refused(self):
        with mock.patch.object(model.os, "name", "nt"), \
             mock.patch.object(model.subprocess, "Popen",
                               side_effect=[PermissionError(errno.EACCES, "denied"), None]) as popen:
            model.start_watcher()
        self.assertEqual(popen.call_count, 2)
        self.assertFalse(popen.call_args.kwargs["creationflags"] & 0x01000000)

    def test_serve_runs_the_watcher_and_writes_its_pid(self):
        with mock.patch.object(model.os, "name", "nt"), \
             mock.patch.dict(sys.modules, {"msvcrt": fake_msvcrt()}), \
             mock.patch.object(model, "watch") as watch:
            model.serve()
            model._lock.close()
        watch.assert_called_once()
        with open(self.path("watch.pid")) as f:
            self.assertEqual(f.read(), str(os.getpid()))

    def test_serve_leaves_when_another_watcher_holds_the_lock(self):
        held = fake_msvcrt(PermissionError(errno.EACCES, "locked"))
        with mock.patch.object(model.os, "name", "nt"), \
             mock.patch.dict(sys.modules, {"msvcrt": held}), \
             mock.patch.object(model, "watch") as watch:
            model.serve()
            model._lock.close()
        watch.assert_not_called()
        self.assertEqual(len(held.calls), 1)
        self.assertFalse(os.path.exists(self.path("watch.pid")))

    def test_windows_lock_answers(self):
        cases = [(None, True),
                 (PermissionError(errno.EACCES, "locked"), False),
                 (OSError(36, "deadlock"), False),       # EDEADLOCK on Windows
                 (OSError(errno.EINVAL, "no locks"), None)]
        for error, want in cases:
            with self.subTest(error=error), open(self.path("watch.lock"), "a+") as f, \
                 mock.patch.object(model.os, "name", "nt"), \
                 mock.patch.dict(sys.modules, {"msvcrt": fake_msvcrt(error)}):
                self.assertIs(model.take_lock(f), want)

    def test_no_pid_probe_that_would_send_ctrl_c(self):
        # On Windows os.kill(pid, 0) is GenerateConsoleCtrlEvent(CTRL_C_EVENT, pid).
        with open(model.__file__) as f:
            tree = ast.parse(f.read())
        kills = [n for n in ast.walk(tree) if isinstance(n, ast.Attribute) and n.attr == "kill"]
        self.assertEqual(kills, [])


@unittest.skipIf(os.name == "nt", "fork and flock are POSIX")
class PosixWatcher(Temp):
    def test_a_held_lock_means_no_second_watcher(self):
        with open(self.path("watch.pid"), "a+") as held:
            self.assertIs(model.take_lock(held), True)
            with mock.patch.object(model.os, "fork", side_effect=AssertionError("forked")):
                model.start_watcher()
            model._lock.close()


class Reading(Temp):
    def write(self, name, lines, newline="\n"):
        path = self.path(name)
        with open(path, "w", newline="") as f:
            f.write(newline.join(json.dumps(x) if isinstance(x, dict) else x for x in lines) + newline)
        return path

    def test_crlf_transcript_with_model_and_effort_commands(self):
        path = self.write("s.jsonl", [
            {"type": "assistant", "message": {"model": "claude-opus-5-5"}, "effort": "high"},
            {"type": "user", "message": {"content": "<local-command-stdout>Set model to `Sonnet 5.5`</local-command-stdout>"}},
            {"type": "user", "message": {"content": "<local-command-stdout>Set effort level to medium</local-command-stdout>"}},
        ], newline="\r\n")
        self.assertEqual(model.transcript_model(path), ("sonnet", "medium"))

    def test_herdr_output_is_read_as_utf8(self):
        out = types.SimpleNamespace(stdout='{"result": {"title": "⠀é"}}')
        with mock.patch.object(model.subprocess, "run", return_value=out) as run:
            self.assertEqual(model.herdr("agent", "list"), {"result": {"title": "⠀é"}})
        self.assertEqual(run.call_args.kwargs["encoding"], "utf-8")
        self.assertEqual(run.call_args.kwargs["errors"], "replace")

    def test_watch_sees_a_change_that_keeps_the_mtime(self):
        path = self.write("s.jsonl", [{"type": "assistant", "message": {"model": "claude-opus-5-5"}}])
        stamp = os.stat(path).st_mtime
        ticks = []

        def agents():
            if len(ticks) == 1:  # between ticks: /model lands, but NTFS hasn't moved the mtime
                with open(path, "a") as f:
                    f.write(json.dumps({"type": "user", "message": {"content":
                            "<local-command-stdout>Set model to `Haiku 5.5`"}}) + "\n")
                os.utime(path, (stamp, stamp))
            ticks.append(1)
            return [("p1", path)] if len(ticks) <= 2 else None

        with mock.patch.object(model, "agents", agents), \
             mock.patch.object(model, "report") as report, \
             mock.patch.object(model.time, "sleep"):
            model.watch()
        self.assertEqual(report.call_count, 2)

    def test_claude_config_dir_moves_the_projects_folder(self):
        with mock.patch.dict(os.environ, {"CLAUDE_CONFIG_DIR": self.dir.name}):
            importlib.reload(model)
            self.assertEqual(model.PROJECTS, os.path.join(self.dir.name, "projects"))
        importlib.reload(model)
        self.assertEqual(model.PROJECTS, os.path.join(os.path.expanduser("~/.claude"), "projects"))


class Manifest(unittest.TestCase):
    def setUp(self):
        with open(os.path.join(HERE, "herdr-plugin.toml"), "rb") as f:
            self.m = tomllib.load(f)

    def test_windows_is_supported_and_every_hook_says_where_it_runs(self):
        self.assertIn("windows", self.m["platforms"])
        for kind in ("startup", "events", "actions"):
            for entry in self.m[kind]:
                win = entry["platforms"] == ["windows"]
                with self.subTest(kind=kind, command=entry["command"]):
                    if win:
                        self.assertEqual(entry["command"][:4], ["cmd", "/d", "/c", "model.cmd"])
                    else:
                        self.assertEqual(entry["platforms"], ["macos", "linux"])
                        self.assertEqual(entry["command"][:2], ["python3", "model.py"])
            self.assertEqual(sorted(len(e["platforms"]) for e in self.m[kind]), [1, 2], kind)

    def test_action_ids_are_unique(self):
        ids = [a["id"] for a in self.m["actions"]]
        self.assertEqual(len(ids), len(set(ids)))

    def test_windows_launcher_tries_each_python(self):
        with open(os.path.join(HERE, "model.cmd")) as f:
            cmd = f.read()
        for name in ("python3 python", "py -3", '"%~dp0model.py" %*'):
            self.assertIn(name, cmd)


if __name__ == "__main__":
    unittest.main()
