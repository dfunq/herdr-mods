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

import { checkCommand, checkLines } from "../mods/work/settings.js";

test("Check for updates runs the clone's installer in check mode", () => {
  assert.deepEqual(checkCommand("/c/herdr-mods", false), { cmd: "python3", args: ["/c/herdr-mods/installer/install.py", "--check", "--json"] });
  assert.deepEqual(checkCommand("C:\\c\\m", true).args, ["C:\\c\\m\\installer\\install.py", "--check", "--json"]);
});

test("the check: newer, up to date, or a clone ahead of what's installed", () => {
  assert.deepEqual(checkLines({ ok: true, behind: 3, ahead: 0, current: "0.11.0", latest: "0.12.0", installed: { version: "0.11.0" } }),
    { ok: true, newer: true, lines: ["A newer version is out: 0.12.0 (3 commits).", "Upgrade & re-install herdr mods gets it."] });
  assert.deepEqual(checkLines({ ok: true, behind: 2, ahead: 0, current: "0.11.0", latest: "0.11.0" }).lines[0], "A newer version is out: 2 new commits.");
  assert.deepEqual(checkLines({ ok: true, behind: 0, ahead: 0, current: "0.11.0", latest: "0.11.0", installed: { version: "0.11.0" } }),
    { ok: true, newer: false, lines: ["Up to date: 0.11.0 is the newest."] });
  assert.equal(checkLines({ ok: true, behind: 0, ahead: 0, current: "0.12.0", installed: { version: "0.11.0" } }).newer, true);
  assert.deepEqual(checkLines({ ok: true, behind: 0, ahead: 2, current: "0.11.0", installed: { version: "0.11.0" } }).lines,
    ["Up to date: 0.11.0 is the newest.", "Your clone also has 2 commits of its own."]);
});

test("the check couldn't tell: it says why", () => {
  assert.deepEqual(checkLines({ ok: false, why: "couldn't reach origin (no answer)" }).lines, ["Couldn't check for updates: couldn't reach origin (no answer)."]);
  assert.deepEqual(checkLines(null, { code: -1, error: "spawn python3 ENOENT" }).lines, ["Couldn't check for updates: spawn python3 ENOENT"]);
});

import { voiceStatus, modelLabel, voiceTimings, wakeSwitch, guardSwitch } from "../mods/work/settings.js";

test("the Voice tab says where the helper is", () => {
  assert.equal(voiceStatus({}).state, "off");
  assert.equal(voiceStatus({ helper: "installing", install: "fetching numpy" }).text, "Installing: fetching numpy…");
  assert.equal(voiceStatus({ installed: true, fetch: { model: "small.en", done: 50, total: 200 } }).text, "Fetching small.en: 25%");
  assert.equal(voiceStatus({ installed: true, on: true, error: "peerlink's own voice is still on, so this one waits" }).state, "waiting");
  assert.equal(voiceStatus({ installed: true, on: true, error: "boom" }).state, "error");
  assert.equal(voiceStatus({ installed: true, on: false }).state, "ready");
  assert.equal(voiceStatus({ installed: true, on: true, paused: true }).state, "paused");
  assert.equal(voiceStatus({ installed: true, on: true, helper: "running", device: "USB mic" }).text, "Listening on USB mic.");
  assert.equal(voiceStatus({ installed: true, on: true, helper: "starting" }).busy, true);
});

test("models and timings as the Voice tab shows and checks them", () => {
  assert.equal(modelLabel({ name: "small.en", mb: 488, about: "more accurate" }), "small.en · 488 MB · more accurate");
  assert.deepEqual(voiceTimings("2", "1.2"), { voice_send_delay: 2, voice_pause: 1.2 });
  assert.deepEqual(voiceTimings(" 0 ", "3"), { voice_send_delay: 0, voice_pause: 3 });
  assert.match(voiceTimings("11", "1").error, /0 to 10/);
  assert.match(voiceTimings("1", "0.2").error, /0.6 to 3/);
  assert.match(voiceTimings("soon", "1").error, /0 to 10/);
});

test("the Voice tab's wake-word switch is off by default and flips the trigger", () => {
  const on = wakeSwitch({ trigger: "wake", wake: "herdr", follow: 8 });
  assert.equal(on.on, true);
  assert.equal(on.label, "Need the wake word “herdr”");
  assert.match(on.sub, /^On: start with “herdr, …” or press ctrl-shift-h/);
  assert.deepEqual(on.flip, { voice_trigger: "always" });
  const off = wakeSwitch({ trigger: "always", wake: "herdr" });
  assert.equal(off.on, false);
  assert.match(off.sub, /^Off: everything the microphone hears is sent/);
  assert.deepEqual(off.flip, { voice_trigger: "wake" });
  assert.equal(wakeSwitch({}).on, false); // no trigger reported yet: shown off, the service's default
  assert.equal(wakeSwitch({ wake: "computer" }).label, "Need the wake word “computer”");
});

test("the idle pause is checked with the other waits", () => {
  assert.deepEqual(voiceTimings("2", "1.2", "120"), { voice_send_delay: 2, voice_pause: 1.2, voice_idle: 120 });
  assert.deepEqual(voiceTimings("2", "1.2", " 0 "), { voice_send_delay: 2, voice_pause: 1.2, voice_idle: 0 });
  assert.match(voiceTimings("2", "1.2", "").error, /0 \(never\) to 3600/);
  assert.match(voiceTimings("2", "1.2", "-1").error, /0 \(never\) to 3600/);
  assert.match(voiceTimings("2", "1.2", "4000").error, /0 \(never\) to 3600/);
  assert.match(voiceStatus({ installed: true, on: true, paused: true, idle: 120 }).text, /after 120s with nothing sent/);
});

test("the Voice tab's guard switch is on by default and says what off means", () => {
  const on = guardSwitch({}, true);
  assert.equal(on.on, true);
  assert.match(on.sub, /^On: with each \[voice\] prompt/);
  assert.deepEqual(on.flip, { voice_guard: false });
  assert.match(guardSwitch({ guard: true }, false).sub, /added to Claude Code's settings when you switch Voice on/);
  const off = guardSwitch({ guard: false }, false);
  assert.equal(off.on, false);
  assert.match(off.sub, /^Off: .*could be taken as you/);
  assert.deepEqual(off.flip, { voice_guard: true });
});
