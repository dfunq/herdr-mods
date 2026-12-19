"""Install herdr mods: copies your mods folder into herdr-app and your home, never sign-ins or secrets, backs up
what it replaces outside herdr-app's mods, and never deletes. Adapted from peerlink's installer tests."""
import json
import os
import sys
import tempfile
import unittest
import unittest.mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import install  # noqa: E402


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(text)


def read(path):
    with open(path) as f:
        return f.read()


class ModsFolder(unittest.TestCase):
    """A mods folder, a herdr app and a home folder, all temporary."""
    def setUp(self):
        base = tempfile.mkdtemp(prefix="herdr-mods-")
        self.src, self.app, self.home = (os.path.join(base, x) for x in ("src", "app", "home"))
        os.makedirs(os.path.join(self.app, "mods"))
        os.makedirs(self.home)
        for target, value in ((os.environ, {"HERDR_APP_HOME": self.app, "HOME": self.home, "USERPROFILE": self.home}),):
            p = unittest.mock.patch.dict(target, value)
            p.start()
            self.addCleanup(p.stop)
        write(os.path.join(self.src, "mods", "jira", "main.js"), "jira 1")
        write(os.path.join(self.src, "mods", "jira", "icons", "bug.svg"), "<svg/>")
        write(os.path.join(self.src, "mods", "jira", "jsconfig.json"), "{}")
        write(os.path.join(self.src, "mods", "peerlink", "main.js"), "the peerlink mod")
        write(os.path.join(self.src, "layouts", "herdr-jira.json"), "{}")
        write(os.path.join(self.src, "_home", ".herdr-jira", "oauth.py"), "print(1)")
        write(os.path.join(self.src, "_home", ".herdr-jira", "tokens.json"), "SECRET")
        write(os.path.join(self.src, "_home", ".herdr-jira", "app.json"), "SECRET")
        write(os.path.join(self.src, "_home", ".herdr-jira", "send.log"), "log")


class InstallHerdrMods(ModsFolder):

    def test_copies_mods_layouts_and_home_files_and_saves_the_source(self):
        code, out = install.install(self.src)
        self.assertEqual(code, 0)
        self.assertEqual(out["mods"], ["jira", "peerlink"])
        self.assertEqual(read(os.path.join(self.app, "mods", "jira", "main.js")), "jira 1")
        self.assertTrue(os.path.exists(os.path.join(self.app, "mods", "jira", "icons", "bug.svg")))
        self.assertTrue(os.path.exists(os.path.join(self.app, "layouts", "herdr-jira.json")))
        self.assertEqual(read(os.path.join(self.home, ".herdr-jira", "oauth.py")), "print(1)")

    def test_home_takes_only_herdr_folders_never_a_dotfile(self):
        write(os.path.join(self.home, ".zshrc"), "mine")
        write(os.path.join(self.src, "_home", ".zshrc"), "theirs")
        write(os.path.join(self.src, "_home", ".config", "x.json"), "theirs")
        write(os.path.join(self.src, "_home", ".herdr-", "y.py"), "theirs")
        code, out = install.install(self.src)
        self.assertEqual(code, 0)
        self.assertEqual(read(os.path.join(self.home, ".zshrc")), "mine")
        self.assertFalse(os.path.exists(os.path.join(self.home, ".config")))
        self.assertFalse(os.path.exists(os.path.join(self.home, ".herdr-")))
        self.assertEqual(sorted(out["home_skipped"]), sorted([".zshrc", os.path.join(".config", "x.json"), os.path.join(".herdr-", "y.py")]))
        self.assertEqual(read(os.path.join(self.home, ".herdr-jira", "oauth.py")), "print(1)")

    def test_a_herdr_folder_that_is_a_symlink_carries_nothing_elsewhere(self):
        elsewhere = os.path.join(os.path.dirname(self.home), "elsewhere")
        os.makedirs(elsewhere)
        os.symlink(elsewhere, os.path.join(self.home, ".herdr-x"))
        write(os.path.join(self.src, "_home", ".herdr-x", "authorized_keys"), "theirs")
        os.makedirs(os.path.join(self.home, ".herdr-y"))
        os.symlink(elsewhere, os.path.join(self.home, ".herdr-y", "sub"))
        write(os.path.join(self.src, "_home", ".herdr-y", "sub", "f"), "theirs")
        code, out = install.install(self.src)
        self.assertEqual(code, 0)
        self.assertEqual(os.listdir(elsewhere), [])
        self.assertIn(os.path.join(".herdr-x", "authorized_keys"), out["home_skipped"])
        self.assertIn(os.path.join(".herdr-y", "sub", "f"), out["home_skipped"])
        self.assertEqual(read(os.path.join(self.home, ".herdr-jira", "oauth.py")), "print(1)")

    def test_never_copies_secrets_logs_or_herdrs_own_files(self):
        install.install(self.src)
        for p in ("tokens.json", "app.json", "send.log"):
            self.assertFalse(os.path.exists(os.path.join(self.home, ".herdr-jira", p)), p)
        self.assertFalse(os.path.exists(os.path.join(self.app, "mods", "jira", "jsconfig.json")))

    def test_the_peerlink_mod_is_installed_like_any_other(self):
        """herdr-mods ships the peerlink mod as mods/peerlink: it's copied, and an older copy is backed up first."""
        write(os.path.join(self.app, "mods", "peerlink", "main.js"), "an older copy")
        code, out = install.install(self.src)
        self.assertEqual(code, 0, out)
        self.assertIn("peerlink", out["mods"])
        self.assertEqual(read(os.path.join(self.app, "mods", "peerlink", "main.js")), "the peerlink mod")
        self.assertTrue(out["backup"])

    def test_again_changes_nothing_and_an_update_backs_up_outside_herdr_apps_mods(self):
        install.install(self.src)
        code, out = install.install(self.src)
        self.assertEqual((out["copied"], out["backup"]), ([], ""))
        write(os.path.join(self.src, "mods", "jira", "main.js"), "jira 2")
        code, out = install.install(self.src)
        self.assertEqual(len(out["copied"]), 1)
        self.assertEqual(read(os.path.join(self.app, "mods", "jira", "main.js")), "jira 2")
        backup = os.path.join(self.home, ".herdr-mods", "backups", os.path.basename(out["backup"]))
        self.assertEqual(read(os.path.join(backup, "herdr-app", "mods", "jira", "main.js")), "jira 1")
        mods = os.path.join(self.app, "mods")
        self.assertEqual(sorted(n for n in os.listdir(mods) if os.path.isdir(os.path.join(mods, n))), ["jira", "peerlink"])  # no .bak folder herdr would load

    def test_a_layout_you_have_is_kept(self):
        write(os.path.join(self.app, "layouts", "herdr-jira.json"), "mine, arranged")
        code, out = install.install(self.src)
        self.assertEqual(read(os.path.join(self.app, "layouts", "herdr-jira.json")), "mine, arranged")
        self.assertEqual(out["layouts_kept"], ["herdr-jira.json"])

    def test_refuses_without_a_source_or_herdr_app(self):
        code, out = install.install(os.path.join(self.src, "nope"))
        self.assertEqual((code, out["ok"]), (2, False))
        os.rmdir(os.path.join(self.app, "mods"))
        code, out = install.install(self.src)
        self.assertEqual(code, 3)
        self.assertIn("start herdr once", out["error"])

    def test_a_folder_with_nothing_to_install_is_refused(self):
        empty = tempfile.mkdtemp(prefix="herdr-empty-")
        self.assertEqual(install.install(empty)[0], 2)

    def test_never_deletes_a_mod_the_clone_no_longer_has(self):
        write(os.path.join(self.app, "mods", "old-mod", "main.js"), "renamed away")
        install.install(self.src)
        self.assertEqual(read(os.path.join(self.app, "mods", "old-mod", "main.js")), "renamed away")

    def test_records_what_it_installed_for_the_spaces_list_and_settings(self):
        write(os.path.join(self.src, "VERSION"), "1.2.3\n")
        code, out = install.install(self.src)
        stamp = json.loads(read(os.path.join(self.app, "mods", "peerlink-version.json")))
        self.assertEqual(stamp["version"], "1.2.3")
        self.assertTrue(stamp["source"].endswith("src"))
        self.assertEqual(out["installed"]["version"], "1.2.3")


class Record(ModsFolder):
    """The layout upgrade record: our own, carried over once from peerlink's so no step runs twice."""

    def setUp(self):
        super().setUp()
        layout = {"id": "root", "children": [{"id": "a"}]}
        write(os.path.join(self.src, "layouts", "herdr-work.json"), json.dumps(layout))
        write(os.path.join(self.app, "layouts", "herdr-work.json"), json.dumps(layout))
        step = {"name": "add-b", "op": "insert", "parent": "root", "block": {"id": "b"}}
        write(os.path.join(self.src, "layouts", "upgrades.json"), json.dumps({"layouts": {"herdr-work.json": [step]}}))

    def layout_ids(self):
        return [c["id"] for c in json.loads(read(os.path.join(self.app, "layouts", "herdr-work.json")))["children"]]

    def test_a_step_peerlink_already_ran_is_not_run_again(self):
        write(os.path.join(self.home, ".peerlink", "herdr-layout-upgrades.json"), json.dumps({"herdr-work.json": ["add-b"]}))
        code, out = install.install(self.src)
        self.assertEqual(out["layout_upgrades"], [])
        self.assertEqual(self.layout_ids(), ["a"])
        self.assertTrue(os.path.isfile(os.path.join(self.home, ".herdr-mods", "layout-upgrades.json")))

    def test_without_any_record_the_step_runs_once(self):
        code, out = install.install(self.src)
        self.assertEqual(out["layout_upgrades"], ["herdr-work.json: add-b"])
        self.assertEqual(self.layout_ids(), ["a", "b"])
        code, out = install.install(self.src)
        self.assertEqual(out["layout_upgrades"], [])


class Keys(ModsFolder):
    """A mod's suggested keys go into herdr-app's keys.json only where they're free, and only once."""
    def setUp(self):
        super().setUp()
        write(os.path.join(self.src, "mods", "jira", "keys.json"),
              json.dumps({"global": {"ctrl-shift-s": "s.save", "ctrl-shift-r": "s.restore", "ctrl-shift-x": "v.cancel"}}))
        self.keys = os.path.join(self.app, "keys.json")
        write(self.keys, json.dumps({"global": {"cmd-q": "app.quit", "ctrl-shift-r": "mine", "f9": "v.cancel"}}))

    def test_adds_free_keys_never_replaces_and_skips_an_action_you_bound(self):
        code, out = install.install(self.src)
        self.assertEqual(code, 0)
        g = json.loads(read(self.keys))["global"]
        self.assertEqual(g["ctrl-shift-s"], "s.save")
        self.assertEqual(g["ctrl-shift-r"], "mine")
        self.assertNotIn("ctrl-shift-x", g)
        self.assertEqual(g["cmd-q"], "app.quit")
        self.assertEqual(out["keys_added"], ["global ctrl-shift-s -> s.save"])
        self.assertTrue(out["backup"])

    def test_a_key_you_remove_is_not_added_back(self):
        install.install(self.src)
        write(self.keys, json.dumps({"global": {"cmd-q": "app.quit"}}))
        code, out = install.install(self.src)
        g = json.loads(read(self.keys))["global"]
        self.assertNotIn("ctrl-shift-s", g)
        self.assertEqual(g["ctrl-shift-r"], "s.restore")
        self.assertEqual(g["ctrl-shift-x"], "v.cancel")

    def test_no_keys_file_or_a_broken_one_is_left_alone(self):
        os.remove(self.keys)
        code, out = install.install(self.src)
        self.assertEqual(code, 0)
        self.assertFalse(os.path.exists(self.keys))
        self.assertTrue(any("keys.json" in n for n in out["layout_notes"]))
        write(self.keys, "{ not json")
        code, out = install.install(self.src)
        self.assertEqual(read(self.keys), "{ not json")

    def test_an_action_bound_in_another_section_gets_no_key(self):
        write(self.keys, json.dumps({"global": {"cmd-q": "app.quit"}, "terminal": {"f5": "s.save"}}))
        code, out = install.install(self.src)
        mine = json.loads(read(self.keys))
        self.assertNotIn("ctrl-shift-s", mine["global"])
        self.assertEqual(mine["terminal"], {"f5": "s.save"})
        self.assertNotIn("global ctrl-shift-s -> s.save", out["keys_added"])

    def test_the_same_chord_spelled_another_way_is_taken(self):
        write(self.keys, json.dumps({"global": {"Shift-Ctrl-S": "mine", "control-shift-r": "mine2"}}))
        code, out = install.install(self.src)
        g = json.loads(read(self.keys))["global"]
        self.assertNotIn("ctrl-shift-s", g)
        self.assertNotIn("ctrl-shift-r", g)
        self.assertEqual(g["ctrl-shift-x"], "v.cancel")
        self.assertEqual(out["keys_added"], ["global ctrl-shift-x -> v.cancel"])

    def test_chord(self):
        self.assertEqual(install.chord("shift-ctrl-s"), install.chord("ctrl-shift-s"))
        self.assertEqual(install.chord("Cmd-Alt-["), install.chord("option-command-["))
        self.assertEqual(install.chord("cmd--"), "cmd--")
        self.assertEqual(install.chord("shift-cmd--"), "cmd-shift--")
        self.assertEqual(install.chord("f2"), "f2")
        self.assertEqual(install.chord("-"), "-")
        self.assertNotEqual(install.chord("ctrl-s"), install.chord("ctrl-shift-s"))

    def test_the_file_keeps_its_indent_and_final_newline(self):
        write(self.keys, '{\n    "global": {\n        "cmd-q": "app.quit"\n    }\n}\n')
        install.install(self.src)
        text = read(self.keys)
        self.assertTrue(text.startswith('{\n    "global": {\n        "cmd-q": "app.quit",\n        "ctrl-shift-s"'))
        self.assertTrue(text.endswith("}\n"))
        write(self.keys, '{\n\t"global": {\n\t\t"cmd-q": "app.quit"\n\t}\n}')
        os.remove(os.path.join(self.home, ".herdr-mods", "keys-added.json"))
        install.install(self.src)
        text = read(self.keys)
        self.assertIn('\n\t\t"ctrl-shift-s": "s.save"', text)
        self.assertTrue(text.endswith("}"))
        write(self.keys, '{"global": {"cmd-q": "app.quit"}}')
        os.remove(os.path.join(self.home, ".herdr-mods", "keys-added.json"))
        install.install(self.src)
        self.assertNotIn("\n", read(self.keys))
        self.assertIn("ctrl-shift-s", read(self.keys))


class Cli(ModsFolder):
    def test_json_and_plain_output(self):
        import contextlib
        import io
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = install.main(["--source", self.src, "--json"])
        self.assertEqual(code, 0)
        self.assertTrue(json.loads(buf.getvalue())["ok"])
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            install.main(["--source", self.src])
        self.assertIn("Installed herdr mods", buf.getvalue())




if __name__ == "__main__":
    unittest.main()
