// The git mod's parsing and writes, against a real `git` in scratch repositories under the
// system temp folder: node --test tests/
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as P from "../mods/git/parse.js";
import { plan, perform, pushTarget, refusal, LITERAL } from "../mods/git/ops.js";

let base, repo, remote, other;
const env = { ...process.env, GIT_AUTHOR_NAME: "Ada Lovelace", GIT_AUTHOR_EMAIL: "ada@example.com", GIT_COMMITTER_NAME: "Ada Lovelace",
  GIT_COMMITTER_EMAIL: "ada@example.com", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
const sh = (cwd, ...args) => {
  const r = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};
const ok = (cwd, ...args) => { const r = sh(cwd, ...args); assert.equal(r.code, 0, `git ${args.join(" ")}: ${r.stderr}`); return r.stdout; };
// What main.js hands perform(): READ in front of reads, as the panel does.
const gitIn = (cwd) => async (args, o = {}) => sh(cwd, ...(o.read ? P.READ : []), ...args);
const status = (cwd) => P.parseStatus(ok(cwd, ...P.READ, ...P.statusArgs));
const head = (cwd) => ({ branch: status(cwd).branch, oid: status(cwd).oid });
const put = (cwd, name, text) => writeFileSync(join(cwd, name), text);

before(() => {
  base = mkdtempSync(join(tmpdir(), "git-mod-test-"));
  remote = join(base, "remote.git");
  ok(base, "init", "-q", "--bare", "-b", "main", remote);
  repo = join(base, "repo");
  ok(base, "init", "-q", "-b", "main", repo);
  put(repo, "a.txt", "a\n");
  ok(repo, "add", "a.txt"); ok(repo, "commit", "-q", "-m", "first");
  ok(repo, "switch", "-q", "-c", "feature");
  put(repo, "f.txt", "f\n");
  ok(repo, "add", "f.txt"); ok(repo, "commit", "-q", "-m", "feature work");
  ok(repo, "switch", "-q", "main");
  put(repo, "b.txt", "b\n");
  ok(repo, "add", "b.txt"); ok(repo, "commit", "-q", "-m", "main work");
  ok(repo, "merge", "-q", "--no-ff", "-m", "Merge feature", "feature");
  ok(repo, "tag", "v1");
  ok(repo, "remote", "add", "origin", remote);
  ok(repo, "push", "-q", "-u", "origin", "main");
  other = join(base, "other");
  ok(base, "clone", "-q", remote, other);
});
after(() => { if (base?.startsWith(tmpdir())) rmSync(base, { recursive: true, force: true }); });

test("the log parses into commits newest first, and lays out with a merge lane", async () => {
  const commits = P.parseLog(ok(repo, ...P.READ, ...P.logArgs(100)));
  assert.deepEqual(commits.map((c) => c.subject), ["Merge feature", "main work", "feature work", "first"]);
  assert.equal(commits[0].parents.length, 2);
  assert.equal(commits[0].author, "Ada Lovelace");
  const { layout } = await import("../mods/git/lanes.js");
  assert.equal(layout(commits).width, 2);
});

test("refs: branches with tracking, remote branches, tags; pills hide a synced upstream", () => {
  const refs = P.parseRefs(ok(repo, ...P.READ, ...P.refArgs), ["origin"]);
  const main = refs.heads.find((h) => h.name === "main");
  assert.equal(main.upstream, "origin/main");
  assert.equal(main.remote, "origin");
  assert.equal(main.remoteBranch, "main");
  assert.equal(main.checkedOut, true);
  assert.deepEqual(refs.remotes.map((r) => r.name), ["origin/main"]);
  assert.deepEqual(refs.tags.map((t) => t.name), ["v1"]);
  const pills = P.pills(refs, "main").get(main.sha);
  assert.deepEqual(pills.map((p) => [p.kind, p.name, p.current, p.synced]), [["head", "main", true, true], ["tag", "v1", false, false]]);
});

test("stage one of two files, commit just that one, and read the commit back", async () => {
  put(repo, "one.txt", "1\n");
  put(repo, "two.txt", "2\n");
  let st = status(repo);
  assert.deepEqual(st.unstaged.map((f) => [f.path, f.mark]).sort(), [["one.txt", "U"], ["two.txt", "U"]]);
  assert.deepEqual(await perform({ op: "stage", paths: ["one.txt"], expect: head(repo) }, gitIn(repo)), { note: null });
  st = status(repo);
  assert.deepEqual(st.staged.map((f) => [f.path, f.mark]), [["one.txt", "A"]]);
  assert.deepEqual(await perform({ op: "commit", message: "add one", all: false, expect: head(repo) }, gitIn(repo)), { note: null });
  const sha = ok(repo, "rev-parse", "HEAD").trim();
  assert.deepEqual(P.parseNameStatus(ok(repo, ...P.READ, ...P.filesArgs(sha))), [{ mark: "A", path: "one.txt" }]);
  assert.deepEqual(P.parseNumstat(ok(repo, ...P.READ, ...P.statArgs(sha))), { "one.txt": { add: 1, del: 0, binary: false } });
  assert.match(ok(repo, ...P.READ, ...P.commitDiffArgs(sha, "one.txt")), /^\+1$/m);
  const shown = P.parseShow(ok(repo, ...P.READ, ...P.showArgs(sha)));
  assert.equal(shown.message, "add one");
  assert.equal(shown.author, "Ada Lovelace");
  assert.deepEqual(status(repo).unstaged.map((f) => f.path), ["two.txt"]);
  // Main is now one ahead of origin/main.
  assert.equal(status(repo).ahead, 1);
});

test("a merge commit's files are the ones it brought in from its second parent", () => {
  const merge = ok(repo, "rev-parse", "v1").trim();
  assert.deepEqual(P.parseNameStatus(ok(repo, ...P.READ, ...P.filesArgs(merge))), [{ mark: "A", path: "f.txt" }]);
});

test("discarding a file keeps it as a stash, and applying that stash brings it back", async () => {
  put(repo, "a.txt", "a changed\n");
  ok(repo, "add", "a.txt");
  put(repo, "a.txt", "a changed twice\n");
  assert.match((await perform({ op: "discard", path: "a.txt", expect: head(repo) }, gitIn(repo))).note, /stash/);
  assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "a\n");
  // two.txt, untracked and not discarded, is still there.
  assert.ok(existsSync(join(repo, "two.txt")));
  const stashes = P.parseStashes(ok(repo, ...P.READ, ...P.stashArgs));
  assert.equal(stashes[0].subject, "On main: Discarded: a.txt");
  const r = await perform({ op: "stash-pop", ref: stashes[0].ref, expect: { ...head(repo), refs: [[stashes[0].ref, stashes[0].sha]] } }, gitIn(repo));
  assert.equal(r.error, undefined);
  assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "a changed twice\n");
  ok(repo, "checkout", "-q", "HEAD", "--", "a.txt");
});

test("a file whose name looks like a pattern is that file alone", async () => {
  put(repo, "x*.txt", "star\n");
  put(repo, "xa.txt", "plain\n");
  assert.ok(plan({ op: "stage", paths: ["x*.txt"] })[0].args.includes(LITERAL));
  await perform({ op: "stage", paths: ["x*.txt"], expect: head(repo) }, gitIn(repo));
  assert.deepEqual(status(repo).staged.map((f) => f.path), ["x*.txt"]);
  await perform({ op: "unstage", paths: ["x*.txt"], expect: head(repo) }, gitIn(repo));
  assert.deepEqual(status(repo).staged, []);
  rmSync(join(repo, "x*.txt")); rmSync(join(repo, "xa.txt"));
});

test("discard all saves tracked changes in one stash and leaves untracked files unless asked", async () => {
  put(repo, "a.txt", "dirty\n");
  put(repo, "b.txt", "dirty\n");
  const r = await perform({ op: "discard-all", untracked: false, expect: head(repo) }, gitIn(repo));
  assert.equal(r.error, undefined);
  const st = status(repo);
  assert.deepEqual(st.unstaged.map((f) => f.path), ["two.txt"]);
  const top = P.parseStashes(ok(repo, ...P.READ, ...P.stashArgs))[0];
  assert.equal(top.subject, "On main: Discarded: all changes");
  ok(repo, "stash", "drop", "-q", top.ref);
});

test("a write is refused when HEAD moved since the panel looked", async () => {
  const seen = head(repo);
  ok(repo, "switch", "-q", "feature");
  const r = await perform({ op: "stage", paths: ["two.txt"], expect: seen }, gitIn(repo));
  assert.match(r.error, /branch changed \(now feature\)/);
  assert.deepEqual(status(repo).staged, []);
  ok(repo, "switch", "-q", "main");
  // A commit made elsewhere, on the same branch, moves HEAD too.
  const before = head(repo);
  put(repo, "c.txt", "c\n"); ok(repo, "add", "c.txt"); ok(repo, "commit", "-q", "-m", "elsewhere");
  assert.match((await perform({ op: "stage", paths: ["two.txt"], expect: before }, gitIn(repo))).error, /HEAD moved/);
  // A stash that moved down the list is refused by its sha.
  assert.match(refusal({ op: "stash-drop", ref: "stash@{0}", expect: { refs: [["stash@{0}", "aaa"]] } }, { "ref:stash@{0}": "bbb" }), /not what it was/);
});

test("a fetch needs no check; switch goes to a local branch", async () => {
  assert.deepEqual(await perform({ op: "fetch" }, gitIn(repo)), { note: "Fetched" });
  assert.equal((await perform({ op: "switch", branch: "feature", expect: head(repo) }, gitIn(repo))).error, undefined);
  assert.equal(status(repo).branch, "feature");
  await perform({ op: "switch", branch: "main", expect: head(repo) }, gitIn(repo));
});

test("push goes to the upstream and is never forced; a rejected push says to pull", async () => {
  const refs = () => P.parseRefs(ok(repo, ...P.READ, ...P.refArgs), ["origin"]);
  const to = pushTarget(status(repo), refs().heads, ["origin"]);
  assert.deepEqual(to, { branch: "main", remote: "origin", remoteBranch: "main", track: false });
  assert.ok(!plan({ op: "push", ...to })[0].args.some((a) => a.includes("force") || a.startsWith("+")));
  assert.deepEqual(await perform({ op: "push", ...to, expect: head(repo) }, gitIn(repo)), { note: "Pushed" });
  assert.equal(status(repo).ahead, 0);
  // Someone else pushes; this repo commits too: the push is rejected, not forced.
  ok(other, "pull", "-q", "--ff-only");
  put(other, "o.txt", "o\n"); ok(other, "add", "o.txt"); ok(other, "commit", "-q", "-m", "other"); ok(other, "push", "-q");
  put(repo, "d.txt", "d\n"); ok(repo, "add", "d.txt"); ok(repo, "commit", "-q", "-m", "mine");
  const mine = ok(repo, "rev-parse", "HEAD").trim();
  assert.match((await perform({ op: "push", ...to, expect: head(repo) }, gitIn(repo))).error, /pull first/);
  assert.notEqual(ok(remote, "rev-parse", "main").trim(), mine);
  // And the pull is fast-forward only: diverged, it refuses instead of merging.
  ok(repo, "fetch", "-q");
  assert.match((await perform({ op: "pull", expect: head(repo) }, gitIn(repo))).error, /fast-forward/);
  assert.equal(ok(repo, "rev-parse", "HEAD").trim(), mine);
});

test("a branch with no upstream is pushed to origin and starts tracking it", async () => {
  ok(repo, "switch", "-q", "-c", "fresh");
  const refs = P.parseRefs(ok(repo, ...P.READ, ...P.refArgs), ["origin"]);
  const to = pushTarget(status(repo), refs.heads, ["origin"]);
  assert.deepEqual(to, { branch: "fresh", remote: "origin", remoteBranch: "fresh", track: true });
  assert.deepEqual(await perform({ op: "push", ...to, expect: head(repo) }, gitIn(repo)), { note: "Pushed" });
  assert.equal(status(repo).upstream, "origin/fresh");
  ok(repo, "switch", "-q", "main");
});

test("nothing is pushed from a detached HEAD or with no remote", () => {
  assert.equal(pushTarget({ branch: null }, [], ["origin"]), null);
  assert.equal(pushTarget({ branch: "main" }, [], []), null);
});

test("a merge under way refuses writes", async () => {
  ok(repo, "switch", "-q", "-c", "clash");
  put(repo, "b.txt", "clash\n"); ok(repo, "commit", "-q", "-am", "clash");
  ok(repo, "switch", "-q", "main");
  put(repo, "b.txt", "main side\n"); ok(repo, "commit", "-q", "-am", "main side");
  assert.notEqual(sh(repo, "merge", "clash").code, 0);
  assert.match((await perform({ op: "commit", message: "x", all: true, expect: head(repo) }, gitIn(repo))).error, /merge is under way/);
  ok(repo, "merge", "--abort");
});

test("a REBASE_HEAD left behind by a finished rebase doesn't block writes", async () => {
  const gitDir = ok(repo, "rev-parse", "--absolute-git-dir").trim();
  writeFileSync(join(gitDir, "REBASE_HEAD"), ok(repo, "rev-parse", "HEAD"));
  put(repo, "b.txt", "after a rebase\n");
  const r = await perform({ op: "commit", message: "after", all: true, expect: head(repo) }, gitIn(repo));
  assert.equal(r.error, undefined, r.error);
  ok(repo, "update-ref", "-d", "REBASE_HEAD");
});

test("a rebase stopped on a conflict refuses writes", async () => {
  ok(repo, "switch", "-q", "-c", "onto");
  put(repo, "b.txt", "onto side\n"); ok(repo, "commit", "-q", "-am", "onto side");
  ok(repo, "switch", "-q", "main");
  put(repo, "b.txt", "main again\n"); ok(repo, "commit", "-q", "-am", "main again");
  assert.notEqual(sh(repo, "rebase", "onto").code, 0);
  assert.match((await perform({ op: "commit", message: "x", all: true, expect: head(repo) }, gitIn(repo))).error, /rebase is under way/);
  ok(repo, "rebase", "--abort");
});

test("diff rows are numbered on both sides", () => {
  const rows = P.diffRows("diff --git a/x b/x\n@@ -1,2 +1,2 @@\n keep\n-old\n+new\n");
  assert.deepEqual(rows.map((r) => [r.kind, r.old, r.now]), [["@", undefined, undefined], [" ", 1, 1], ["-", 2, undefined], ["+", undefined, 2]]);
});

test("ago and initials", () => {
  assert.equal(P.ago(1000 - 30, 1000), "now");
  assert.equal(P.ago(1000 - 7200, 1000), "2h");
  assert.equal(P.initials("Ada Lovelace"), "AL");
  assert.equal(P.initials("dependabot[bot]"), "DE");
});
