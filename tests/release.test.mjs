// The GitHub tab's Releases view (pure parts): node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { newestPages, parsePair, formatPair, releaseCfg, pairsToSave, wantedPair, resolvePair, parseCompare, commitKeys, comparePath, compareUrl, releaseState, releasePR, sortReleases } from "../mods/work/release.js";

test("a branch pair reads in the usual spellings", () => {
  for (const s of ["dev → main", "dev->main", "dev -> main", "dev...main", "dev..main", "dev main", "  dev  →  main  "]) {
    assert.deepEqual(parsePair(s), { head: "dev", base: "main" }, s);
  }
  assert.deepEqual(parsePair("release/2.0 → main"), { head: "release/2.0", base: "main" });
  assert.equal(parsePair(""), null);
  assert.equal(parsePair("   "), null);
  assert.equal(parsePair(undefined), null);
});

test("a malformed pair is an error, not a guess", () => {
  for (const s of ["dev", "dev → main → prod", "dev → dev", "-x → main", "de~v → main", "dev → ma:in"]) {
    assert.ok(parsePair(s)?.error, s);
  }
});

test("formatPair writes what parsePair reads", () => {
  assert.equal(formatPair({ head: "dev", base: "main" }), "dev → main");
  assert.deepEqual(parsePair(formatPair({ head: "staging", base: "prod" })), { head: "staging", base: "prod" });
  assert.equal(formatPair(null), "");
});

test("saved pairs keep only well-formed entries", () => {
  assert.deepEqual(releaseCfg({ "o/a": { head: "dev", base: "main" }, "o/b": { head: "x" }, "bad": { head: "dev", base: "main" }, "o/c": { head: "m", base: "m" } }),
    { "o/a": { head: "dev", base: "main" } });
  assert.deepEqual(releaseCfg(null), {});
  assert.deepEqual(releaseCfg([1]), {});
});

test("the settings fields save valid pairs, skip empty ones and report the rest", () => {
  const { save, errors } = pairsToSave({ "o/a": "staging → main", "o/b": "", "o/c": "nope" });
  assert.deepEqual(save, { "o/a": { head: "staging", base: "main" } });
  assert.deepEqual(Object.keys(errors), ["o/c"]);
});

test("a repo without a pair asks for dev → main", () => {
  assert.deepEqual(wantedPair("o/a", {}), { head: "dev", base: "main", configured: false });
  assert.deepEqual(wantedPair("o/a", { "o/a": { head: "next", base: "stable" } }), { head: "next", base: "stable", configured: true });
});

test("the default base falls back to the repo's default branch; a set pair never does", () => {
  const def = wantedPair("o/a", {});
  assert.deepEqual(resolvePair(def, { hasHead: true, hasBase: true, defaultBranch: "main" }), { head: "dev", base: "main", configured: false, missing: null });
  assert.deepEqual(resolvePair(def, { hasHead: true, hasBase: false, defaultBranch: "master" }), { head: "dev", base: "master", configured: false, missing: null });
  assert.equal(resolvePair(def, { hasHead: false, hasBase: true, defaultBranch: "main" }).missing, "dev");
  // dev is the default branch and there is no main: nothing to compare it with
  assert.equal(resolvePair(def, { hasHead: true, hasBase: false, defaultBranch: "dev" }).missing, "main");
  const set = wantedPair("o/a", { "o/a": { head: "next", base: "stable" } });
  assert.deepEqual(resolvePair(set, { hasHead: true, hasBase: false, defaultBranch: "main" }), { head: "next", base: "stable", configured: true, missing: "stable" });
});

test("GitHub's compare answer becomes counts and newest-first commits", () => {
  const r = parseCompare({
    status: "diverged", ahead_by: 2, behind_by: 1, total_commits: 2, html_url: "https://github.com/o/a/compare/main...dev",
    commits: [
      { sha: "aaaaaaa111", html_url: "u1", author: { login: "amy" }, commit: { message: "First thing\n\nbody", author: { name: "Amy", date: "2026-01-01T00:00:00Z" } } },
      { sha: "bbbbbbb222", html_url: "u2", author: null, commit: { message: "Second thing", author: { name: "Bo", date: "2026-01-02T00:00:00Z" } } },
    ],
  });
  assert.equal(r.ahead, 2); assert.equal(r.behind, 1); assert.equal(r.total, 2);
  assert.equal(r.url, "https://github.com/o/a/compare/main...dev");
  assert.deepEqual(r.commits.map(c => [c.short, c.title, c.author]), [["bbbbbbb", "Second thing", "Bo"], ["aaaaaaa", "First thing", "amy"]]);
  assert.deepEqual(parseCompare(null), { ahead: 0, behind: 0, total: 0, status: "", url: "", commits: [] });
});

test("commit keys: the linked projects' only when set, any otherwise", () => {
  // Made-up keys, built so no tracker key is written out in this public repo.
  const a = ["ABC", 12].join("-"), x = ["XY", 3].join("-");
  assert.deepEqual(commitKeys(`${a} and ${x}: fix (${a} again)`, []), [a, x]);
  assert.deepEqual(commitKeys(`${a} and ${x}`, ["abc"]), [a]);
  assert.deepEqual(commitKeys(`utf-8 and ${["UTF", "8x"].join("-")} and x${["ABC", 1].join("-")}`, []), []);
  assert.deepEqual(commitKeys("", []), []);
});

test("the compare path keeps branch slashes and escapes the rest", () => {
  assert.equal(comparePath("o/a", "main", "release/2.0"), "repos/o/a/compare/main...release/2.0?per_page=100");
  assert.equal(comparePath("o/a", "main", "feat#1"), "repos/o/a/compare/main...feat%231?per_page=100");
  assert.equal(compareUrl("o/a", "main", "dev"), "https://github.com/o/a/compare/main...dev");
});

test("a repo's state: pending, up to date, missing branch or error", () => {
  assert.equal(releaseState({ ahead: 3, behind: 0, head: "dev", base: "main" }).label, "Release pending");
  assert.equal(releaseState({ ahead: 1, behind: 0, head: "dev", base: "main" }).detail, "1 commit to release");
  assert.equal(releaseState({ ahead: 0, behind: 2, head: "dev", base: "main" }).detail, "Nothing to release; main has 2 not in dev");
  assert.equal(releaseState({ ahead: 0, behind: 0 }).tone, "green");
  assert.equal(releaseState({ missing: "dev" }).detail, "No dev branch");
  assert.equal(releaseState({ error: "Not Found" }).tone, "red");
  assert.equal(releaseState(null).label, "Loading");
});

test("the release PR is the head branch's open PR into the base", () => {
  const prs = [{ number: 4, baseRefName: "staging" }, { number: 7, baseRefName: "main" }];
  assert.equal(releasePR(prs, "main").number, 7);
  assert.equal(releasePR(prs, "prod"), null);
  assert.equal(releasePR(null, "main"), null);
});

test("pending repos sort first, then errors, up to date, the rest; by name within each", () => {
  const rows = [
    { repo: "o/z", state: { tone: "green" } }, { repo: "o/b", state: { tone: "yellow" } }, { repo: "o/a", state: { tone: "grey" } },
    { repo: "o/c", state: { tone: "red" } }, { repo: "o/a2", state: { tone: "yellow" } },
  ];
  assert.deepEqual(sortReleases(rows).map(r => r.repo), ["o/a2", "o/b", "o/c", "o/z", "o/a"]);
});

test("the newest commits come from the compare's last pages", () => {
  assert.deepEqual(newestPages(0), [1]);
  assert.deepEqual(newestPages(100), [1]);
  assert.deepEqual(newestPages(101), [1, 2]);
  assert.deepEqual(newestPages(3185), [31, 32]);
  assert.equal(comparePath("o/a", "main", "dev", 32), "repos/o/a/compare/main...dev?per_page=100&page=32");
});
