// Merge options in the PR dialog: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { allowedMethods, pickMethod, checkCounts, mergeInfo, mergeArgs, confirmText } from "../mods/work/merge.js";

const ALL = { squashMergeAllowed: true, mergeCommitAllowed: true, rebaseMergeAllowed: true, autoMergeAllowed: true, viewerPermission: "WRITE" };
const roll = (state, nodes = []) => ({ nodes: [{ commit: { statusCheckRollup: { state, contexts: { nodes } } } }] });
const run = (name, conclusion, status = "COMPLETED") => ({ name, conclusion, status, detailsUrl: "" });
const pr = over => ({ number: 7, title: "Add a thing", state: "OPEN", merged: false, isDraft: false, baseRefName: "main",
  mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: null, autoMergeRequest: null,
  checkCommit: roll("SUCCESS", [run("build", "SUCCESS")]), ...over });

test("only the methods the repo allows, in GitHub's order", () => {
  assert.deepEqual(allowedMethods(ALL).map(m => m.id), ["squash", "merge", "rebase"]);
  assert.deepEqual(allowedMethods({ rebaseMergeAllowed: true, mergeCommitAllowed: true }).map(m => m.id), ["merge", "rebase"]);
  assert.deepEqual(allowedMethods({}), []);
  assert.deepEqual(allowedMethods(null), []);
});

test("the last method is kept only while the repo allows it", () => {
  assert.equal(pickMethod(ALL, "rebase"), "rebase");
  assert.equal(pickMethod({ squashMergeAllowed: true }, "rebase"), "squash");
  assert.equal(pickMethod({ mergeCommitAllowed: true }, undefined), "merge");
  assert.equal(pickMethod({}, "squash"), null);
});

test("check counts read CheckRuns and status contexts, and fall back to the rollup state", () => {
  const r = roll("FAILURE", [run("a", "SUCCESS"), run("b", "FAILURE"), run("c", null, "IN_PROGRESS"), run("d", "SKIPPED"),
    { context: "ci/legacy", state: "PENDING", targetUrl: "" }, { context: "ci/old", state: "ERROR", targetUrl: "" }]);
  assert.deepEqual(checkCounts(r.nodes[0].commit.statusCheckRollup), { failing: 2, pending: 2, total: 6 });
  assert.deepEqual(checkCounts({ state: "FAILURE", contexts: { nodes: [] } }), { failing: 1, pending: 0, total: 0 });
  assert.deepEqual(checkCounts(null), { failing: 0, pending: 0, total: 0 });
});

test("a clean PR merges", () => {
  const m = mergeInfo(pr(), ALL);
  assert.equal(m.canMerge, true);
  assert.equal(m.canAuto, false);  // GitHub refuses auto-merge on a PR that can merge now
  assert.deepEqual(m.blockers, []);
});

test("a draft is blocked, auto-merge too", () => {
  const m = mergeInfo(pr({ isDraft: true, mergeStateStatus: "DRAFT" }), ALL);
  assert.equal(m.canMerge, false);
  assert.equal(m.canAuto, false);
  assert.deepEqual(m.blockers.map(b => b.kind), ["draft"]);
  assert.match(m.reason, /Draft/);
});

test("conflicts block, auto-merge too", () => {
  const m = mergeInfo(pr({ mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }), ALL);
  assert.equal(m.canMerge, false);
  assert.equal(m.canAuto, false);
  assert.deepEqual(m.blockers.map(b => b.kind), ["conflicts"]);
});

test("required review and failing checks block, and auto-merge is offered", () => {
  const m = mergeInfo(pr({ mergeStateStatus: "BLOCKED", reviewDecision: "REVIEW_REQUIRED",
    checkCommit: roll("FAILURE", [run("build", "FAILURE"), run("lint", null, "QUEUED")]) }), ALL);
  assert.equal(m.canMerge, false);
  assert.equal(m.canAuto, true);
  assert.deepEqual(m.blockers.map(b => b.text), ["1 failing check", "1 pending check", "Review required"]);
  assert.equal(m.reason, "1 failing check");
});

test("changes requested block", () => {
  const m = mergeInfo(pr({ mergeStateStatus: "BLOCKED", reviewDecision: "CHANGES_REQUESTED" }), ALL);
  assert.deepEqual(m.blockers.map(b => b.text), ["Changes requested"]);
});

test("blocked with no reason we can see names the branch rules", () => {
  const m = mergeInfo(pr({ mergeStateStatus: "BLOCKED" }), ALL);
  assert.deepEqual(m.blockers.map(b => b.kind), ["rules"]);
  assert.equal(m.canAuto, true);
});

test("optional checks failing (UNSTABLE) are a warning, not a blocker", () => {
  const m = mergeInfo(pr({ mergeStateStatus: "UNSTABLE", checkCommit: roll("FAILURE", [run("optional", "FAILURE")]) }), ALL);
  assert.equal(m.canMerge, true);
  assert.deepEqual(m.blockers, []);
  assert.deepEqual(m.warnings.map(w => w.text), ["1 failing check"]);
});

test("behind the base branch blocks; unknown state blocks without auto-merge", () => {
  assert.deepEqual(mergeInfo(pr({ mergeStateStatus: "BEHIND" }), ALL).blockers.map(b => b.kind), ["behind"]);
  const u = mergeInfo(pr({ mergeStateStatus: "UNKNOWN", mergeable: "UNKNOWN" }), ALL);
  assert.deepEqual(u.blockers.map(b => b.kind), ["unknown"]);
  assert.equal(u.canAuto, false);
});

test("auto-merge only where the repo allows it, and not when it's already on", () => {
  const p = pr({ mergeStateStatus: "BLOCKED", reviewDecision: "REVIEW_REQUIRED" });
  assert.equal(mergeInfo(p, { ...ALL, autoMergeAllowed: false }).canAuto, false);
  const on = mergeInfo({ ...p, autoMergeRequest: { mergeMethod: "SQUASH" } }, ALL);
  assert.equal(on.autoOn, true);
  assert.equal(on.canAuto, false);
});

test("no write access, or no allowed method, blocks", () => {
  assert.deepEqual(mergeInfo(pr(), { ...ALL, viewerPermission: "READ" }).blockers.map(b => b.kind), ["permission"]);
  const none = mergeInfo(pr(), { viewerPermission: "ADMIN" });
  assert.equal(none.canMerge, false);
  assert.deepEqual(none.blockers.map(b => b.kind), ["methods"]);
});

test("merged and closed PRs offer nothing", () => {
  const m = mergeInfo(pr({ state: "MERGED", merged: true }), ALL);
  assert.equal(m.open, false);
  assert.equal(m.canMerge, false);
  assert.equal(m.canAuto, false);
  assert.equal(m.reason, "Already merged");
  assert.equal(mergeInfo(pr({ state: "CLOSED" }), ALL).reason, "Closed");
});

test("gh arguments: method, delete branch, head commit; auto-merge leaves branch deletion to the repo", () => {
  assert.deepEqual(mergeArgs({ repo: "o/r", number: 7, method: "squash", deleteBranch: true, head: "abc" }),
    ["pr", "merge", "7", "--repo", "o/r", "--squash", "--delete-branch", "--match-head-commit", "abc"]);
  assert.deepEqual(mergeArgs({ repo: "o/r", number: 7, method: "rebase", deleteBranch: false }),
    ["pr", "merge", "7", "--repo", "o/r", "--rebase"]);
  assert.deepEqual(mergeArgs({ repo: "o/r", number: 7, method: "merge", deleteBranch: true, auto: true }),
    ["pr", "merge", "7", "--repo", "o/r", "--merge", "--auto"]);
  assert.throws(() => mergeArgs({ repo: "o/r", number: 7, method: "fast-forward" }));
});

test("the confirm step names the PR, the method and the target branch", () => {
  assert.equal(confirmText(pr(), "o/r", "squash", false), "Squash-merge o/r#7 “Add a thing” into main?");
  assert.match(confirmText(pr(), "o/r", "rebase", true), /auto-merge for o\/r#7 .* rebase-merge it into main/);
});
