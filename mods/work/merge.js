// Merging a PR from the PR dialog: which methods the repo allows, what blocks the merge, and the gh command.
// Pure: no herdr imports, so tests can load it.

export const METHODS = [
  { id: "squash", label: "Squash and merge", short: "Squash", flag: "--squash", allowed: "squashMergeAllowed", verb: "Squash-merge" },
  { id: "merge", label: "Create a merge commit", short: "Merge commit", flag: "--merge", allowed: "mergeCommitAllowed", verb: "Merge" },
  { id: "rebase", label: "Rebase and merge", short: "Rebase", flag: "--rebase", allowed: "rebaseMergeAllowed", verb: "Rebase-merge" },
];
export const method = id => METHODS.find(m => m.id === id) || null;

// The methods the repo allows, in GitHub's order. `repo` holds the repository's *MergeAllowed flags.
export const allowedMethods = repo => METHODS.filter(m => repo?.[m.allowed]);

// The method to preselect: the last one used if this repo still allows it, else its first allowed one.
export function pickMethod(repo, last) {
  const ok = allowedMethods(repo);
  return (ok.find(m => m.id === last) || ok[0])?.id || null;
}

// A PR's checks from its statusCheckRollup contexts (CheckRun or StatusContext nodes).
export function checkList(roll) {
  return (roll?.contexts?.nodes || []).map(n => n.name !== undefined
    ? { name: n.name, ok: n.conclusion, url: n.detailsUrl, pending: n.status !== "COMPLETED" }
    : { name: n.context, ok: n.state, url: n.targetUrl, pending: n.state === "PENDING" || n.state === "EXPECTED" });
}
const passed = c => /^(SUCCESS|NEUTRAL|SKIPPED)$/.test(c.ok || "");
export function checkCounts(roll) {
  const list = checkList(roll);
  let failing = list.filter(c => !c.pending && !passed(c)).length, pending = list.filter(c => c.pending).length;
  // The list stops at the first 40; the rollup's own state covers the rest.
  if (!failing && /^(FAILURE|ERROR)$/.test(roll?.state || "")) failing = 1;
  if (!pending && /^(PENDING|EXPECTED)$/.test(roll?.state || "")) pending = 1;
  return { failing, pending, total: list.length };
}
const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;

// Whether the PR can be merged now, and why not. Blockers stop a merge; warnings don't.
// `pr` is the dialog's PR (state, isDraft, mergeable, mergeStateStatus, reviewDecision, autoMergeRequest, checkCommit),
// `repo` its repository's merge settings and viewerPermission.
// Returns { open, blockers, warnings, canMerge, canAuto, autoOn, methods, reason }.
export function mergeInfo(pr, repo) {
  const methods = allowedMethods(repo);
  const open = pr?.state === "OPEN" && !pr?.merged;
  const out = { open, blockers: [], warnings: [], canMerge: false, canAuto: false, autoOn: !!pr?.autoMergeRequest, methods, reason: "" };
  if (!open) { out.reason = pr?.merged || pr?.state === "MERGED" ? "Already merged" : "Closed"; return out; }
  const block = (kind, text) => out.blockers.push({ kind, text }), warn = (kind, text) => out.warnings.push({ kind, text });

  const perm = repo?.viewerPermission;
  const noPerm = perm && !/^(ADMIN|MAINTAIN|WRITE)$/.test(perm);
  if (noPerm) block("permission", "You can't merge in this repo");
  if (!methods.length) block("methods", "The repo allows no merge method");

  const state = pr.mergeStateStatus || "UNKNOWN";
  const draft = pr.isDraft || state === "DRAFT";
  const conflict = pr.mergeable === "CONFLICTING" || state === "DIRTY";
  if (draft) block("draft", "Draft: mark it ready for review first");
  if (conflict) block("conflicts", "Conflicts with the base branch");

  const ck = checkCounts(pr.checkCommit?.nodes?.[0]?.commit?.statusCheckRollup);
  const review = pr.reviewDecision === "REVIEW_REQUIRED" ? "Review required"
    : pr.reviewDecision === "CHANGES_REQUESTED" ? "Changes requested" : null;
  // GitHub decides: CLEAN, UNSTABLE (only optional checks fail) and HAS_HOOKS can merge; the rest can't.
  const mergeableNow = /^(CLEAN|UNSTABLE|HAS_HOOKS)$/.test(state) && !draft && !conflict;
  const tell = mergeableNow ? warn : block;
  if (ck.failing) tell("checks", `${plural(ck.failing, "failing check")}`);
  if (ck.pending) tell("checks", `${plural(ck.pending, "pending check")}`);
  if (review) tell("reviews", review);
  if (state === "BEHIND") block("behind", "Behind the base branch: update it first");
  if (state === "UNKNOWN" && !draft && !conflict) block("unknown", "GitHub is still working out if it can merge");
  if (state === "BLOCKED" && !draft && !conflict && !ck.failing && !ck.pending && !review) block("rules", "Blocked by the base branch's rules");

  out.canMerge = mergeableNow && !out.blockers.length;
  // Auto-merge waits for checks and reviews; it can't fix a draft, conflicts, missing rights or an unknown state.
  out.canAuto = !!repo?.autoMergeAllowed && !out.autoOn && !out.canMerge && !!methods.length && !noPerm && !draft && !conflict
    && /^(BLOCKED|BEHIND|UNSTABLE)$/.test(state);
  out.reason = out.blockers[0]?.text || "";
  return out;
}

// The `gh pr merge` arguments. With auto-merge GitHub deletes the branch per the repo's own setting, so no -d.
// --match-head-commit makes gh refuse if the PR got new commits since the dialog loaded it.
export function mergeArgs({ repo, number, method: id, deleteBranch, auto, head }) {
  const m = method(id);
  if (!m) throw new Error(`Unknown merge method: ${id}`);
  const args = ["pr", "merge", String(number), "--repo", repo, m.flag];
  if (auto) args.push("--auto");
  else if (deleteBranch) args.push("--delete-branch");
  if (head) args.push("--match-head-commit", head);
  return args;
}

// The confirm step's question, naming the PR, the method and the target branch.
export function confirmText(pr, repo, id, auto) {
  const m = method(id);
  const what = `${repo}#${pr.number} “${pr.title}”`;
  return auto
    ? `Turn on auto-merge for ${what}? GitHub will ${m.verb.toLowerCase()} it into ${pr.baseRefName} once checks and reviews pass.`
    : `${m.verb} ${what} into ${pr.baseRefName}?`;
}
