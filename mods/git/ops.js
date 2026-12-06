// Copyright 2026 Stefano Ginella (Herdr Power Tools, packages/git-panel)
// Licensed under the Apache License, Version 2.0: see LICENSE.apache-2.0 and NOTICE in this
// folder. Modified for herdr-mods: the git commands of git-panel's ops.js and the checks of its
// git-guard.js, rewritten as pure functions (no `herdr` import) so they run under `node --test`.
// main.js runs what these return. Ops this panel doesn't offer are left out.
//
// What the panel does to a repository. A request is { op, ... }:
//   { op: "fetch" }                                every remote, pruning branches gone from them
//   { op: "pull" }                                 the current branch, fast-forward only
//   { op: "push", branch, remote, remoteBranch, track }   never forced; track: set the upstream
//   { op: "switch", branch }                       a local branch
//   { op: "track", name }                          a remote branch ("origin/x"), as a new local one
//   { op: "stage", paths }   { op: "unstage", paths }      none: everything
//   { op: "discard", path }                        the file's changes, staged too, kept as a stash
//   { op: "discard-all", untracked }               every change (untracked too if asked), one stash
//   { op: "commit", message, all }                 all: stage everything first
//   { op: "stash-apply", ref }  { op: "stash-pop", ref }  { op: "stash-drop", ref }
// and may carry `expect`: { branch, oid, refs: [[name, sha]] }, what the panel showed when the
// click happened. Anything but a fetch is refused when HEAD, the branch or one of those refs has
// moved since (an agent in another pane may have switched branch), or a merge, rebase,
// cherry-pick or revert is under way.

// A path is that file and no other: without this git reads `*`, `[` and a leading `:` in a name
// as a pattern, and "x*" would be every file that starts with x.
export const LITERAL = "--literal-pathspecs";

// Ops that change nothing in the working tree, the index or a branch: no HEAD check first.
const HARMLESS = new Set(["fetch"]);

// The steps a request runs, in order: [{ args, net }]. `net`: it talks to a remote (no password
// prompt, longer timeout). Throws on a request it doesn't know.
export function plan(r) {
  const paths = (r.paths ?? []).filter((p) => typeof p === "string" && p);
  switch (r.op) {
    case "fetch": return [{ args: ["fetch", "--all", "--prune"], net: true }];
    // -c pull.rebase=false: a rebase setting must not turn a fast-forward-only pull into a rebase.
    case "pull": return [{ args: ["-c", "pull.rebase=false", "pull", "--ff-only"], net: true }];
    case "push": {
      if (!r.branch || !r.remote) throw new Error("Nothing to push to");
      // An explicit refspec without a leading +, and never --force: a push that isn't a
      // fast-forward is rejected by the remote.
      const spec = `refs/heads/${r.branch}:refs/heads/${r.remoteBranch || r.branch}`;
      return [{ args: ["push", ...(r.track ? ["--set-upstream"] : []), "--", r.remote, spec], net: true }];
    }
    case "switch": return [{ args: ["switch", "--no-guess", r.branch] }];
    case "track": return [{ args: ["switch", "--track", r.name] }];
    case "stage": return [{ args: paths.length ? [LITERAL, "add", "-A", "--", ...paths] : ["add", "-A"] }];
    // `reset` and not `restore --staged`: it also works before the first commit.
    case "unstage": return [{ args: paths.length ? [LITERAL, "reset", "-q", "--", ...paths] : ["reset", "-q"] }];
    case "discard":
      // Nothing is thrown away: the file's changes, staged and not, become a stash that can be
      // applied again. Not --keep-index, which would leave the staged part behind.
      if (!r.path) throw new Error("No file to discard");
      return [{ args: [LITERAL, "stash", "push", "--include-untracked", "-m", `Discarded: ${r.path}`, "--", r.path] }];
    case "discard-all":
      // No pathspec, so no --literal-pathspecs: with it git can stash untracked files and
      // still leave them in the working tree.
      return [{ args: ["stash", "push", ...(r.untracked ? ["--include-untracked"] : []), "-m", "Discarded: all changes"] }];
    case "commit": {
      const message = String(r.message ?? "").trim();
      if (!message) throw new Error("Write a commit message first");
      return [...(r.all ? [{ args: ["add", "-A"] }] : []), { args: ["commit", "-m", message] }];
    }
    case "stash-apply": return [{ args: ["stash", "apply", r.ref] }];
    case "stash-pop": return [{ args: ["stash", "pop", r.ref] }];
    case "stash-drop": return [{ args: ["stash", "drop", r.ref] }];
    default: throw new Error(`Unknown request “${r.op}”`);
  }
}

// Git's own names for an operation left half done.
export const UNDER_WAY = [["MERGE_HEAD", "A merge"], ["REBASE_HEAD", "A rebase"], ["CHERRY_PICK_HEAD", "A cherry-pick"], ["REVERT_HEAD", "A revert"]];
// How each is read. A finished rebase can leave REBASE_HEAD behind, so a rebase is asked of git itself: it answers
// only while its rebase-merge or rebase-apply folder is there ("No rebase in progress?" otherwise).
const UNDER_WAY_ARGS = { REBASE_HEAD: ["rebase", "--show-current-patch"] };

// What has to be read just before a request runs: [{ key, args }]. Each is a git read whose
// stdout (exit code 0) or absence (non-zero) is `seen[key]`.
export function checks(r) {
  if (HARMLESS.has(r.op)) return [];
  const out = [
    { key: "symbolic", args: ["symbolic-ref", "-q", "HEAD"] },
    { key: "oid", args: ["rev-parse", "-q", "--verify", "HEAD"] },
    ...UNDER_WAY.map(([name]) => ({ key: name, args: UNDER_WAY_ARGS[name] ?? ["rev-parse", "-q", "--verify", name] })),
  ];
  for (const [name] of r.expect?.refs ?? []) out.push({ key: `ref:${name}`, args: ["rev-parse", "-q", "--verify", name] });
  // Staging or committing everything would commit the conflict markers a stash left behind.
  if ((r.op === "commit" && r.all) || (r.op === "stage" && !r.paths?.length)) out.push({ key: "unmerged", args: ["ls-files", "--unmerged"] });
  return out;
}

// Why a request can't run, given what checks() read (`seen`: key → trimmed stdout, or null when
// git said no). Null when it can.
export function refusal(r, seen) {
  if (HARMLESS.has(r.op)) return null;
  for (const [name, what] of UNDER_WAY) if (seen[name]) return `${what} is under way: finish or abort it in a terminal first`;
  const e = r.expect ?? {};
  const branch = seen.symbolic ? seen.symbolic.replace(/^refs\/heads\//, "") : null, oid = seen.oid || null;
  if ("branch" in e && (e.branch ?? null) !== branch) return `The branch changed (now ${branch ?? "no branch"}) since the panel last looked: nothing was done. Look again and retry`;
  if ("oid" in e && (e.oid ?? null) !== oid) return `HEAD moved (now ${oid ? oid.slice(0, 7) : "no commit"}) since the panel last looked: nothing was done. Look again and retry`;
  for (const [name, sha] of e.refs ?? []) {
    if ((seen[`ref:${name}`] || null) !== sha) return `${name} is not what it was a moment ago: nothing was done. Look again and retry`;
  }
  if (seen.unmerged) return "Some files are in conflict: resolve them, and stage each one, first";
  return null;
}

// What git said went wrong, without the hints it adds for someone at a terminal.
export function complaint(result, fallback) {
  const lines = `${result.stderr ?? ""}\n${result.stdout ?? ""}`.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("hint:"));
  if (lines.some((l) => l.includes("would be overwritten"))) return "Uncommitted changes would be overwritten: commit or stash them first";
  if (lines.some((l) => /Not possible to fast-forward|not possible to fast-forward|Diverging branches/i.test(l))) return "The branch and its upstream have both moved: it can't be fast-forwarded. Merge or rebase in a terminal";
  if (lines.some((l) => l.includes("[rejected]") || l.includes("non-fast-forward"))) return "The remote has commits this branch doesn't: pull first (the panel never forces a push)";
  const said = lines.find((l) => /^(fatal|error):/.test(l)) ?? lines.find((l) => l.includes("rejected")) ?? lines[0];
  return said ? said.replace(/^(fatal|error): /, "") : fallback;
}

// Where Push sends the current branch: its upstream, else a remote of the same name on
// `origin` (or the only remote), setting the upstream. Null: nowhere (detached, no remote).
export function pushTarget(status, heads, remoteNames) {
  if (!status?.branch) return null;
  const h = heads.find((x) => x.name === status.branch);
  if (h?.remote && h.remoteBranch && !h.gone) return { branch: h.name, remote: h.remote, remoteBranch: h.remoteBranch, track: false };
  const remote = remoteNames.includes("origin") ? "origin" : remoteNames[0];
  return remote ? { branch: status.branch, remote, remoteBranch: status.branch, track: true } : null;
}

// What a finished request leaves to say, when it worked.
export function doneNote(r) {
  if (r.op === "discard" || r.op === "discard-all") return "Kept as a stash: apply it from Refs › Stashes to get it back";
  if (r.op === "fetch") return "Fetched";
  if (r.op === "pull") return "Pulled";
  if (r.op === "push") return "Pushed";
  return null;
}

// Runs a request with `git(args, { net, read })`, which resolves with { code, stdout, stderr }
// (main.js passes one built on herdr's exec; the tests, one on node's). Checks first, then each
// step in turn, stopping at the first that fails. Resolves with { error } or { note }.
export async function perform(r, git) {
  try {
    const steps = plan(r), seen = {};
    for (const { key, args } of checks(r)) {
      const result = await git(args, { read: true });
      seen[key] = result.code === 0 ? result.stdout.trim() : null;
    }
    const why = refusal(r, seen);
    if (why) return { error: why };
    for (const step of steps) {
      const result = await git(step.args, { net: Boolean(step.net) });
      if (result.code !== 0) return { error: complaint(result, `git ${step.args.find((a) => !a.startsWith("-") && !a.includes("="))} failed`) };
    }
    return { note: doneNote(r) };
  } catch (e) {
    return { error: String(e?.message ?? e) };
  }
}
