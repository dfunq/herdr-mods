// Release status for the GitHub tab's Releases view: how far a repo's head branch (default dev) is ahead of its
// base branch (default main). Pure: github.js fetches with `gh` and draws. Branch pairs live in shared "github.release",
// {"owner/repo": {head, base}}; a repo without one uses dev → main (or dev → the repo's default branch when it has no main).
export const DEFAULT_HEAD = "dev", DEFAULT_BASE = "main";
const BRANCH = /^[^\s~^:?*[\\]+$/;
const ok = b => typeof b === "string" && BRANCH.test(b) && !b.startsWith("-") && !b.includes("..");

// "dev → main", "dev->main", "dev...main" or "dev main" as {head, base}; "" is null (use the default); anything else is
// {error}.
export function parsePair(text) {
  const s = String(text ?? "").trim();
  if (!s) return null;
  const parts = s.split(/\s*(?:→|->|=>|\.{2,3})\s*|\s+/).filter(Boolean);
  if (parts.length !== 2 || !ok(parts[0]) || !ok(parts[1])) return { error: "Write it as head → base, e.g. dev → main." };
  if (parts[0] === parts[1]) return { error: "Head and base must be different branches." };
  return { head: parts[0], base: parts[1] };
}
export const formatPair = p => p ? `${p.head} → ${p.base}` : "";

// The saved pairs, kept only where they are well formed.
export function releaseCfg(saved) {
  const out = {};
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return out;
  for (const [repo, p] of Object.entries(saved)) {
    if (/^[\w.-]+\/[\w.-]+$/.test(repo) && p && ok(p.head) && ok(p.base) && p.head !== p.base) out[repo] = { head: p.head, base: p.base };
  }
  return out;
}

// The settings fields' text per repo → what to save: valid pairs only. Returns {save, errors: {repo: message}}.
export function pairsToSave(texts) {
  const save = {}, errors = {};
  for (const [repo, text] of Object.entries(texts || {})) {
    const p = parsePair(text);
    if (!p) continue;
    if (p.error) errors[repo] = p.error; else save[repo] = p;
  }
  return { save, errors };
}

// The branch names to ask GitHub about for one repo.
export function wantedPair(repo, cfg) {
  const p = (cfg || {})[repo];
  return p ? { head: p.head, base: p.base, configured: true } : { head: DEFAULT_HEAD, base: DEFAULT_BASE, configured: false };
}

// Which pair to compare, given what GitHub said exists: {hasHead, hasBase, defaultBranch}. A configured pair is used as
// set; the default falls back to the repo's default branch for its base. missing names a branch that isn't there.
export function resolvePair(wanted, refs) {
  const { head, configured } = wanted;
  let base = wanted.base, hasBase = !!refs?.hasBase;
  const def = refs?.defaultBranch;
  if (!configured && !hasBase && def && def !== head) { base = def; hasBase = true; }
  const missing = !refs?.hasHead ? head : !hasBase ? base : null;
  return { head, base, configured, missing };
}

// GitHub's compare answer (REST compare/{base}...{head}) as what the view needs. Newest commit first.
export function parseCompare(json) {
  const c = json || {};
  const commits = (Array.isArray(c.commits) ? c.commits : []).map(x => ({
    sha: String(x.sha || ""),
    short: String(x.sha || "").slice(0, 7),
    title: String(x.commit?.message || "").split(/\r?\n/)[0],
    message: String(x.commit?.message || ""),
    author: x.author?.login || x.commit?.author?.name || "",
    date: x.commit?.author?.date || x.commit?.committer?.date || "",
    url: x.html_url || "",
  })).reverse();
  return {
    ahead: Number(c.ahead_by) || 0,
    behind: Number(c.behind_by) || 0,
    total: Number(c.total_commits ?? c.ahead_by) || 0,
    status: c.status || "",
    url: c.html_url || c.permalink_url || "",
    commits,
  };
}

// Tracker keys (ABC-123) a commit message names: only the linked projects' when keys is set, any otherwise. Unique, in order.
export function commitKeys(message, keys) {
  const allow = (keys || []).map(k => String(k).toUpperCase());
  const found = String(message || "").match(/(?<![A-Za-z0-9])[A-Z][A-Z\d]+-\d+(?![A-Za-z0-9])/g) || [];
  return [...new Set(found)].filter(k => !allow.length || allow.includes(k.split("-")[0]));
}

// The compare path for gh api; branch names keep their slashes, everything else is escaped.
export const PAGE = 100;
export const comparePath = (repo, base, head, page = 1) => {
  const enc = b => encodeURIComponent(b).replace(/%2F/g, "/");
  return `repos/${repo}/compare/${enc(base)}...${enc(head)}?per_page=${PAGE}${page > 1 ? `&page=${page}` : ""}`;
};
// GitHub pages a compare's commits oldest first: the pages that hold the newest PAGE of total commits.
export function newestPages(total) {
  const last = Math.max(1, Math.ceil((Number(total) || 0) / PAGE));
  return last === 1 ? [1] : [last - 1, last];
}
export const compareUrl = (repo, base, head) => `https://github.com/${repo}/compare/${encodeURI(base)}...${encodeURI(head)}`;

// One repo's state as a label, a color name (the view maps it to a color) and a short count line.
export function releaseState(r) {
  if (!r) return { label: "Loading", tone: "grey", detail: "" };
  if (r.error) return { label: "Error", tone: "red", detail: r.error };
  if (r.missing) return { label: "No branch", tone: "grey", detail: `No ${r.missing} branch` };
  const behind = r.behind ? `; ${r.base} has ${r.behind} not in ${r.head}` : "";
  if (r.ahead > 0) return { label: "Release pending", tone: "yellow", detail: `${r.ahead} commit${r.ahead === 1 ? "" : "s"} to release${behind}` };
  return { label: "Up to date", tone: "green", detail: `Nothing to release${behind}` };
}

// The open PR from head into base, if any, from a list of the head branch's open PRs.
export const releasePR = (prs, base) => (prs || []).find(p => p && p.baseRefName === base) || null;

// Pending repos first, then the rest, each by name.
export function sortReleases(rows) {
  const rank = r => r.state?.tone === "yellow" ? 0 : r.state?.tone === "red" ? 1 : r.state?.tone === "green" ? 2 : 3;
  return [...rows].sort((a, b) => rank(a) - rank(b) || a.repo.localeCompare(b.repo));
}
