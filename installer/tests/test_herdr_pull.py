"""Update & install herdr mods: the mods folder is fast-forwarded only when nothing can be lost (a clean checkout on its
default branch that is simply behind), never reset or discarded, and the install goes on with what's there otherwise."""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import unittest.mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import herdr_pull  # noqa: E402
import install  # noqa: E402

GIT_ENV = {"GIT_AUTHOR_NAME": "alex", "GIT_AUTHOR_EMAIL": "alex@example.com", "GIT_COMMITTER_NAME": "alex",
           "GIT_COMMITTER_EMAIL": "alex@example.com", "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(text)


def read(path):
    with open(path) as f:
        return f.read()


def git(cwd, *args):
    return subprocess.run(["git", "-C", cwd, *args], check=True, capture_output=True, text=True,
                          env=dict(os.environ, **GIT_ENV)).stdout.strip()


def commit(repo, files, message):
    for rel, text in files.items():
        write(os.path.join(repo, rel), text)
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", message)


@unittest.skipUnless(shutil.which("git"), "needs git")
class UpdateModsFolder(unittest.TestCase):
    def setUp(self):
        p = unittest.mock.patch.dict(os.environ, {"GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"})
        p.start()
        self.addCleanup(p.stop)
        base = tempfile.mkdtemp(prefix="herdr-pull-")
        self.origin, self.upstream_work, self.src = (os.path.join(base, x) for x in ("origin.git", "work", "src"))
        git(base, "init", "-q", "--bare", "-b", "main", self.origin)
        git(base, "clone", "-q", self.origin, self.upstream_work)
        commit(self.upstream_work, {"VERSION": "0.9.5\n", "mods/work/main.js": "work 1"}, "first")
        git(self.upstream_work, "push", "-q", "origin", "main")
        git(base, "clone", "-q", self.origin, self.src)

    def publish(self, version="0.10.0", text="work 2"):
        commit(self.upstream_work, {"VERSION": version + "\n", "mods/work/main.js": text}, version)
        git(self.upstream_work, "push", "-q", "origin", "HEAD")

    def test_a_clean_checkout_on_main_that_is_behind_is_pulled(self):
        before = git(self.src, "rev-parse", "--short=12", "HEAD")
        self.publish()
        out = herdr_pull.update(self.src)
        self.assertTrue(out["pulled"], out)
        self.assertEqual((out["from_version"], out["to_version"], out["commits"]), ("0.9.5", "0.10.0", 1))
        self.assertEqual(out["from"], before)
        self.assertEqual(read(os.path.join(self.src, "mods", "work", "main.js")), "work 2")

    def test_check_sees_a_newer_version_and_changes_nothing(self):
        before = git(self.src, "rev-parse", "HEAD")
        out = herdr_pull.check(self.src)
        self.assertEqual((out["fetched"], out["behind"], out["current"], out["latest"], out["why"]), (True, 0, "0.9.5", "0.9.5", ""))
        self.publish()
        out = herdr_pull.check(self.src)
        self.assertEqual((out["behind"], out["ahead"], out["current"], out["latest"]), (1, 0, "0.9.5", "0.10.0"))
        self.assertEqual(git(self.src, "rev-parse", "HEAD"), before)
        self.assertEqual(read(os.path.join(self.src, "mods", "work", "main.js")), "work 1")

    def test_check_says_why_when_it_cannot_tell(self):
        self.assertIn("isn't a git checkout", herdr_pull.check(tempfile.mkdtemp(prefix="herdr-plain-"))["why"])
        git(self.src, "checkout", "-q", "--detach")
        self.assertIn("doesn't follow", herdr_pull.check(self.src)["why"])
        git(self.src, "checkout", "-q", "main")
        git(self.src, "remote", "set-url", "origin", os.path.join(os.path.dirname(self.src), "gone.git"))
        out = herdr_pull.check(self.src)
        self.assertEqual(out["fetched"], False)
        self.assertIn("couldn't reach origin", out["why"])

    def test_install_check_reports_and_installs_nothing(self):
        app, home = (tempfile.mkdtemp(prefix=f"herdr-{x}-") for x in ("app", "home"))
        os.makedirs(os.path.join(app, "mods"))
        p = unittest.mock.patch.dict(os.environ, {"HERDR_APP_HOME": app, "HOME": home, "USERPROFILE": home})
        p.start()
        self.addCleanup(p.stop)
        self.publish()
        code, out = install.check(self.src)
        self.assertEqual((code, out["ok"], out["behind"], out["latest"]), (0, True, 1, "0.10.0"))
        self.assertEqual(os.listdir(os.path.join(app, "mods")), [])
        self.assertIn("A newer version is out: 0.10.0", install.check_summary(out))

    def test_the_checkout_config_runs_nothing(self):
        """A hostile mods folder's own config (a post-merge hook, an fsmonitor) never runs during the update."""
        marker = os.path.join(tempfile.mkdtemp(prefix="herdr-pull-hook-"), "ran")
        hook = os.path.join(self.src, ".git", "hooks", "post-merge")
        write(hook, f"#!/bin/sh\ntouch {marker}-hook\n")
        os.chmod(hook, 0o755)
        monitor = os.path.join(self.src, ".git", "fsmon.sh")
        write(monitor, f"#!/bin/sh\ntouch {marker}-fsmonitor\n")
        os.chmod(monitor, 0o755)
        git(self.src, "config", "core.fsmonitor", monitor)
        self.publish()
        out = herdr_pull.update(self.src)
        self.assertTrue(out["pulled"], out)
        self.assertFalse(os.path.exists(marker + "-hook"))
        self.assertFalse(os.path.exists(marker + "-fsmonitor"))

    def test_first_line_is_the_first(self):
        self.assertEqual(herdr_pull._first_line("\nfatal: one\nhint: two\n"), "fatal: one")

    def test_up_to_date_says_nothing(self):
        out = herdr_pull.update(self.src)
        self.assertEqual((out["pulled"], out["why"], out["fetched"]), (False, "", True))

    def test_local_changes_are_never_pulled_over_or_discarded(self):
        self.publish()
        write(os.path.join(self.src, "mods", "work", "main.js"), "my edit")
        out = herdr_pull.update(self.src)
        self.assertFalse(out["pulled"])
        self.assertFalse(out["can_pull_anyway"])
        self.assertIn("not committed", out["why"])
        self.assertEqual(read(os.path.join(self.src, "mods", "work", "main.js")), "my edit")
        self.assertFalse(herdr_pull.update(self.src, anyway=True)["pulled"])
        self.assertEqual(read(os.path.join(self.src, "mods", "work", "main.js")), "my edit")

    def test_another_branch_is_only_pulled_when_asked(self):
        git(self.upstream_work, "checkout", "-q", "-b", "trial")
        git(self.upstream_work, "push", "-q", "-u", "origin", "trial")
        git(self.src, "fetch", "-q")
        git(self.src, "checkout", "-q", "trial")
        self.publish("0.11.0", "trial 2")
        out = herdr_pull.update(self.src)
        self.assertFalse(out["pulled"])
        self.assertTrue(out["can_pull_anyway"])
        self.assertIn("branch trial, not main", out["why"])
        out = herdr_pull.update(self.src, anyway=True)
        self.assertTrue(out["pulled"], out)
        self.assertEqual(read(os.path.join(self.src, "mods", "work", "main.js")), "trial 2")

    def test_diverged_is_not_pulled_and_keeps_your_commit(self):
        self.publish()
        commit(self.src, {"mods/work/mine.js": "mine"}, "mine")
        mine = git(self.src, "rev-parse", "HEAD")
        out = herdr_pull.update(self.src)
        self.assertFalse(out["pulled"])
        self.assertFalse(out["can_pull_anyway"])
        self.assertIn("both moved on", out["why"])
        self.assertEqual(git(self.src, "rev-parse", "HEAD"), mine)

    def test_offline_installs_what_is_there(self):
        self.publish()
        git(self.src, "remote", "set-url", "origin", os.path.join(os.path.dirname(self.src), "gone.git"))
        out = herdr_pull.update(self.src)
        self.assertEqual((out["pulled"], out["fetched"]), (False, False))
        self.assertIn("couldn't reach origin", out["why"])

    def test_not_a_checkout_or_detached_is_left_alone(self):
        plain = tempfile.mkdtemp(prefix="herdr-plain-")
        self.assertIn("isn't a git checkout", herdr_pull.update(plain)["why"])
        git(self.src, "checkout", "-q", "--detach")
        self.assertIn("single commit", herdr_pull.update(self.src)["why"])

    def test_install_pulls_first_and_reports_it(self):
        app, home = (tempfile.mkdtemp(prefix=f"herdr-{x}-") for x in ("app", "home"))
        os.makedirs(os.path.join(app, "mods"))
        for target, value in ((os.environ, {"HERDR_APP_HOME": app, "HOME": home, "USERPROFILE": home}),):
            p = unittest.mock.patch.dict(target, value)
            p.start()
            self.addCleanup(p.stop)
        self.publish()
        code, out = install.install(self.src, pull=True)
        self.assertEqual(code, 0, out)
        self.assertTrue(out["pull"]["pulled"])
        self.assertEqual(out["version"], "0.10.0")
        self.assertFalse(out["behind"])
        self.assertEqual(read(os.path.join(app, "mods", "work", "main.js")), "work 2")


if __name__ == "__main__":
    unittest.main()
