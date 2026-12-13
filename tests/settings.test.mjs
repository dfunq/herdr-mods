// The work settings' herdr mods tab: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseStamp, clonePath, installerCommand, parseResult, resultLines, sameMods, named } from "../mods/work/settings.js";

test("the install record: read when it names a version, null when missing or broken", () => {
  assert.deepEqual(parseStamp('{"version": "0.11.0", "commit": "abc", "source": "~/x"}'),
    { version: "0.11.0", commit: "abc", installed_at: "", source: "~/x" });
  for (const bad of ["", "{", "null", "[]", '{"version": ""}', '{"version": 3}']) assert.equal(parseStamp(bad), null);
});

test("the clone path: ~ is the home folder, on every system", () => {
  assert.equal(clonePath("~/Repos/herdr-mods", "/Users/x"), "/Users/x/Repos/herdr-mods");
  assert.equal(clonePath("~\\Repos\\herdr-mods", "C:\\Users\\x"), "C:\\Users\\x\\Repos\\herdr-mods");
  assert.equal(clonePath("/opt/mods", "/Users/x"), "/opt/mods");
  assert.equal(clonePath("", "/Users/x"), "");
});

test("Upgrade & re-install runs the clone's own installer, pulling first", () => {
  assert.deepEqual(installerCommand("/c/herdr-mods", false), { cmd: "python3", args: ["/c/herdr-mods/installer/install.py", "--pull", "--json"] });
  assert.deepEqual(installerCommand("C:\\c\\herdr-mods", true), { cmd: "python", args: ["C:\\c\\herdr-mods\\installer\\install.py", "--pull", "--json"] });
});

test("the installer's answer is its last line of JSON", () => {
  assert.deepEqual(parseResult('a warning\n{"ok": true}\n'), { ok: true });
  assert.equal(parseResult("Traceback\nError"), null);
  assert.equal(parseResult(""), null);
});

test("a pulled upgrade says what changed, and to restart herdr when it runs older mods", () => {
  const r = { ok: true, version: "0.11.0", copied: ["a", "b"], layout_upgrades: ["herdr-work.json: x"], layout_notes: [],
    backup: "~/.herdr-mods/backups/b", pull: { pulled: true, from_version: "0.10.13", to_version: "0.11.0", commits: 3 },
    installed: { version: "0.11.0", commit: "bbb" }, loaded: { version: "0.10.13", commit: "aaa" } };
  const out = resultLines(r);
  assert.equal(out.ok, true);
  assert.equal(out.restart, true);
  assert.deepEqual(out.lines, [
    "Updated the clone: 0.10.13 → 0.11.0 (3 commits).",
    "Installed 0.11.0: 2 files copied.",
    "Layout upgrade: herdr-work.json: x",
    "What it replaced is in ~/.herdr-mods/backups/b.",
    "Restart herdr to load 0.11.0.",
  ]);
});

test("nothing new: it says so, with why the clone wasn't pulled when that matters", () => {
  const out = resultLines({ ok: true, version: "0.11.0", copied: [], pull: { pulled: false, why: "it has 1 changed file not committed" },
    installed: { version: "0.11.0" }, loaded: { version: "0.11.0" } });
  assert.deepEqual(out.lines, ["Didn't update the clone: it has 1 changed file not committed.", "Re-installed 0.11.0: every file was already current."]);
  assert.equal(out.restart, false);
});

test("a failure is worded from the installer's error, else from how it stopped", () => {
  assert.deepEqual(resultLines({ ok: false, error: "the herdr app isn't set up here" }).lines, ["Not installed: the herdr app isn't set up here"]);
  assert.deepEqual(resultLines(null, { code: -1, error: "spawn python3 ENOENT" }).lines, ["Not installed: spawn python3 ENOENT"]);
  assert.deepEqual(resultLines(null, { code: 1, stderr: "Traceback\nSyntaxError: bad\n" }).lines, ["Not installed: SyntaxError: bad"]);
});

test("versions: same version and commit, and a short name", () => {
  assert.equal(sameMods({ version: "1", commit: "abcdef123456789" }, { version: "1", commit: "abcdef123456000" }), true);
  assert.equal(sameMods({ version: "1", commit: "a" }, { version: "1" }), true);
  assert.equal(sameMods({ version: "1" }, { version: "2" }), false);
  assert.equal(named({ version: "0.11.0", commit: "abcdef1234" }), "0.11.0 (abcdef1)");
  assert.equal(named(null), "unknown");
});
