// The herdr mods version the Spaces list reports: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { VERSION } from "../mods/peerlink-spaces/version.js";
import { parseStamp, loadedFrom, same, header, about } from "../mods/peerlink-spaces/modsversion.js";

test("the Spaces list's version is the repo's VERSION", () => {
  const top = readFileSync(new URL("../VERSION", import.meta.url), "utf8").trim();
  assert.equal(VERSION, top);
});

test("a missing or broken stamp reads as not installed", () => {
  assert.equal(parseStamp(null), null);
  assert.equal(parseStamp("{oops"), null);
  assert.equal(parseStamp('{"commit":"abc"}'), null);
  assert.equal(parseStamp('"0.10.1"'), null);
  assert.deepEqual(parseStamp('{"version":"0.10.2","commit":"abcdef123456","installed_at":"2026-01-02T03:04:05+0000","source":"~/x"}'),
    { version: "0.10.2", commit: "abcdef123456", installed_at: "2026-01-02T03:04:05+0000", source: "~/x" });
});

test("loaded takes the stamp's commit only when the stamp names its version", () => {
  assert.deepEqual(loadedFrom("0.10.2", { version: "0.10.2", commit: "abc" }), { version: "0.10.2", commit: "abc" });
  assert.deepEqual(loadedFrom("0.10.2", { version: "0.10.1", commit: "abc" }), { version: "0.10.2", commit: "" });
  assert.deepEqual(loadedFrom("0.10.2", null), { version: "0.10.2", commit: "" });
});

test("same version and commit, or an unknown commit, needs no restart", () => {
  const a = { version: "0.10.2", commit: "abcdef123456" };
  assert.ok(same(a, { version: "0.10.2", commit: "abcdef123456789" }));
  assert.ok(same(a, { version: "0.10.2", commit: "" }));
  assert.ok(!same(a, { version: "0.10.2", commit: "999999999999" }));
  assert.ok(!same(a, { version: "0.10.3", commit: "abcdef123456" }));
  assert.ok(!same(a, null));
});

test("the header shows the loaded version, or says to restart for a newer install", () => {
  const loaded = { version: "0.10.2", commit: "abcdef1" };
  assert.equal(header(loaded, null).label, "mods 0.10.2");
  assert.equal(header(loaded, { version: "0.10.2", commit: "abcdef1" }).restart, false);
  const h = header(loaded, { version: "0.10.3", commit: "1234567" });
  assert.equal(h.label, "restart herdr to load 0.10.3");
  assert.equal(h.restart, true);
  assert.match(h.tip, /running mods 0\.10\.2 \(abcdef1\); 0\.10\.3 \(1234567\) is installed/);
});

test("About names the loaded and installed versions, the commit, and the herdr app and hc versions", () => {
  const text = about({ version: "0.10.2", commit: "abcdef123456" },
    { version: "0.10.3", commit: "123456789abc", installed_at: "2026-01-02T03:04:05+0000", source: "~/mods" }, "0.1.20", "0.1.23");
  assert.match(text, /^Loaded: 0\.10\.2 \(abcdef1\)$/m);
  assert.match(text, /^Installed: 0\.10\.3 \(1234567\), 2026-01-02 03:04 \(restart herdr to load it\)$/m);
  assert.match(text, /^From: ~\/mods$/m);
  assert.match(text, /herdr app 0\.1\.20 · hc 0\.1\.23/);
  assert.match(about({ version: "0.10.2", commit: "" }, null, "", ""), /not recorded[\s\S]*herdr app \? · hc \?/);
});
