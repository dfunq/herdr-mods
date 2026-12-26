// GitHub tool for the right-side toolbar: open PRs in watched repos (or mine), PR details, watched-repo settings.
// All data comes from the `gh` CLI (your own login). Watched repos live in shared state "github.watch".
import { webhookCfg, problem as hookProblem } from "./webhooks.js";
import { div, image, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView } from "gpui-base";
import { exec, home, readTextFile, theme, shared, setShared, openOverlay, closeOverlay, checking, terminals, agents, window, layoutOptions, settings, appHome, run } from "herdr";
import { integrationOn } from "./integrations.js";
import { onWindows } from "./twg.js";
import { listAgents, parseAgentNames, parseTreeNames } from "./agents.js";
import { STAMP, parseStamp, clonePath, installerCommand, checkCommand, parseResult, resultLines, checkLines, named, voiceStatus, modelLabel, voiceTimings, wakeSwitch, guardSwitch } from "./settings.js";
import { runVoice } from "./voice-source.js";
import * as fs from "fs/promises";
import { mergeInfo, mergeArgs, confirmText, pickMethod, method, checkList } from "./merge.js";
import { PAGE, newestPages, releaseCfg, wantedPair, resolvePair, parseCompare, comparePath, compareUrl, releaseState, releasePR, sortReleases, commitKeys, formatPair, pairsToSave, releaseOff, releaseRepos } from "./release.js";

export const GH_ICON = "mods/work/icons/github.svg";
// Only web and mail links are handed to the system: ticket and PR text can carry any link.
export const openUrl = url => {
  if (!/^(https?:\/\/|mailto:)/i.test(String(url || ""))) return;
  return onWindows() ? exec("rundll32", ["url.dll,FileProtocolHandler", url]) : exec("open", [url]);
};
// False only while the window is hidden; polling waits for it to come back.
export const shown = () => { try { return window()?.visible !== false; } catch { return true; } };
// Send to agent's list: herdr's own agents, named by peerlink when it is installed (agents.js).
let agentNames = {}, treeNames = {}, peerlinkHere = false;
export const loadAgentNames = async cx => {
  let a = "", t = "", l = "";
  try { a = await readTextFile(`${home()}/.peerlink/agents.json`) || ""; } catch {}
  try { t = await readTextFile(`${home()}/.peerlink/herdr-tree.json`) || ""; } catch {}
  try { l = await readTextFile(`${home()}/.peerlink/launch.json`) || ""; } catch {}
  agentNames = parseAgentNames(a); treeNames = parseTreeNames(t); peerlinkHere = Boolean(l.trim());
  cx?.notify();
};
// True once loadAgentNames found peerlink installed (its launch.json); the toolbar shows peerlink's button only then.
export const hasPeerlink = () => peerlinkHere;
// An agent's name, given its name or its peerlink id.
export const agentName = v => agentNames[v] || v;
export const liveAgents = () => {
  let herdrAgents = [], all = [];
  try { herdrAgents = agents() || []; } catch {}
  try { all = terminals() || []; } catch {}
  return listAgents({ herdrAgents, terminals: all, agentNames, treeNames });
};
const ago = iso => {
  if (!iso || isNaN(Date.parse(iso))) return "";
  const m = Math.max(0, (Date.now() - Date.parse(iso)) / 60000);
  return m < 60 ? `${Math.round(m)}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};
const AVATAR = ["#5E6AD2", "#2684FF", "#00A3BF", "#36B37E", "#FF8B00", "#E5493A", "#904EE2", "#6554C0"];
const avatar = (name, size) => div().w(size).h(size).flex_none().rounded(size / 2)
  .bg(AVATAR[[...(name || "")].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % AVATAR.length])
  .flex().items_center().justify_center().text_size(size * 0.42).font_semibold().text_color("#ffffff")
  .child((name || "?").slice(0, 2).toUpperCase());

const GREEN = "#4BCE97", RED = "#F87168", PURPLE = "#9F8FEF", GREY = "#8993A4", YELLOW = "#F5CD47";

// One PR's review state, as a label and color.
export function prState(pr) {
  if (pr.merged || pr.state === "MERGED") return { label: "Merged", color: PURPLE };
  if (pr.state === "CLOSED") return { label: "Closed", color: RED };
  if (pr.isDraft) return { label: "Draft", color: GREY };
  if (pr.reviewDecision === "APPROVED") return { label: "Approved", color: GREEN };
  if (pr.reviewDecision === "CHANGES_REQUESTED") return { label: "Changes requested", color: RED };
  return { label: "Review required", color: "#579DFF" };
}
// Open vs draft, for PRs that are still open; null once merged or closed.
function openState(pr) {
  if (pr.state !== "OPEN" || pr.merged) return null;
  return pr.isDraft ? { label: "Draft", color: GREY } : { label: "Open", color: GREEN };
}
// PR <-> Jira linking (shared "link": {on, keys}). Keys limit matches to those Jira projects (and scope the Sprint tab); empty means any.
export const linkCfg = () => { const c = shared("link") || {}; return { on: c.on ?? true, keys: c.keys ?? [] }; };
export function ticketKeys(pr, keys) {
  const found = [...`${pr.title} ${pr.headRefName}`.matchAll(/(?:^|[^A-Za-z0-9])([A-Za-z][A-Za-z0-9]+-\d+)(?!\d)/g)].map(m => m[1].toUpperCase());
  return [...new Set(found)].filter(k => !keys.length || keys.includes(k.split("-")[0]));
}
export const prColor = p => p.merged || p.state === "MERGED" ? PURPLE : p.state === "CLOSED" ? RED : p.isDraft ? GREY : GREEN;
// PRs (any state) in the watched repos' owners whose title, branch or body names this key.
export async function prsForKey(key) {
  const owners = [...new Set((watched() || await localRepos()).map(r => r.split("/")[0]))];
  if (!owners.length) return [];  // no owner to search in would search all of GitHub
  const q = `"${key}" is:pr ${owners.map(o => `user:${o}`).join(" ")}`;
  const d = await gql(`query($q:String!){search(query:$q,type:ISSUE,first:20){nodes{... on PullRequest{number title body headRefName state isDraft merged repository{nameWithOwner}}}}}`, { q });
  const re = new RegExp(`(^|[^A-Za-z0-9])${key}(?!\\d)`, "i");
  return d.search.nodes.filter(n => n.number && (re.test(n.title) || re.test(n.headRefName) || re.test(n.body || "")));
}
const chip = s => div().px(5).rounded(4).text_size(10).font_semibold().bg(s.color + "26").text_color(s.color).child(s.label);
function checks(pr) {
  const s = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state;
  if (!s) return null;
  if (s === "SUCCESS") return { label: "checks passing", glyph: "✓", color: GREEN };
  if (s === "FAILURE" || s === "ERROR") return { label: "checks failing", glyph: "✗", color: RED };
  return { label: "checks pending", glyph: "●", color: YELLOW };
}
// The text an agent receives: repo, number, author, title and state, never a bare number.
export function prLine(pr) {
  const c = checks(pr);
  const st = [prState(pr).label.toLowerCase(), c?.label].filter(Boolean).join(", ");
  return `PR ${pr.repository.nameWithOwner}#${pr.number} by ${pr.author?.login || "unknown"}: ${pr.title} (${st}) - ${pr.url}`;
}

const LIST_FIELDS = `number title url isDraft state updatedAt reviewDecision author{login} repository{nameWithOwner}
  headRefName baseRefName additions deletions commits(last:1){nodes{commit{statusCheckRollup{state}}}}`;

async function gql(query, vars) {
  const args = ["api", "graphql", "-f", `query=${query}`];
  for (const [k, v] of Object.entries(vars)) args.push(typeof v === "number" ? "-F" : "-f", `${k}=${v}`);
  const r = await exec("gh", args, { timeout: 30000 });
  let body = null;
  try { body = JSON.parse(r.stdout); } catch {}
  if (r.code !== 0 || !body?.data) throw new Error((body?.errors || []).map(e => e.message).join(" ") || (r.stderr || "gh failed").trim());
  return body.data;
}
const ISSUE_FIELDS = `number title url state stateReason updatedAt author{login} repository{nameWithOwner}
  labels(first:6){nodes{name color}} assignees(first:3){nodes{login}} comments{totalCount}`;
async function searchIssues(q) {
  const d = await gql(`query($q:String!){search(query:$q,type:ISSUE,first:60){issueCount nodes{... on Issue{${ISSUE_FIELDS}}}}}`, { q });
  return { total: d.search.issueCount, items: d.search.nodes.filter(n => n.number) };
}
// An issue's state: open, or closed as done / not planned.
function issueState(i) {
  if (i.state === "OPEN") return { label: "Open", color: GREEN };
  return i.stateReason === "NOT_PLANNED" ? { label: "Not planned", color: GREY } : { label: "Closed", color: PURPLE };
}
export function issueLine(i) {
  const labels = (i.labels?.nodes || []).map(l => l.name).join(", ");
  return `Issue ${i.repository.nameWithOwner}#${i.number} by ${i.author?.login || "unknown"}: ${i.title} (${issueState(i).label.toLowerCase()}${labels ? `; labels: ${labels}` : ""}) - ${i.url}`;
}
async function searchPRs(q) {
  const d = await gql(`query($q:String!){search(query:$q,type:ISSUE,first:60){issueCount nodes{... on PullRequest{${LIST_FIELDS}}}}}`, { q });
  return { total: d.search.issueCount, prs: d.search.nodes.filter(n => n.number) };
}

// Repos cloned in your repos folder (shared "github.root", ~/.dev until set), as owner/name: the default watch list
// and the settings candidates.
export async function localRepos() {
  const root = String(shared("github.root") || "~/.dev").replace(/^~(?=$|[\\/])/, home());
  let names = [];
  try { names = (await fs.readdir(root, { withFileTypes: true })).filter(e => e.isDirectory() && !e.name.startsWith(".")).map(e => e.name); } catch {}
  const urls = await Promise.all(names.map(n => exec("git", ["-C", `${root}/${n}`, "remote", "get-url", "origin"]).then(r => r.code === 0 ? r.stdout.trim() : "").catch(() => "")));
  const repos = urls.map(u => (u.match(/github\.com[:/]([^/]+\/[^/.\s]+?)(\.git)?$/) || [])[1]).filter(Boolean);
  return [...new Set(repos)].sort();
}
export const watched = () => shared("github.watch");
// A tab row's order (shared "<key>", e.g. "jira.tabs.order"): saved names first, then any new ones. The first is the default view.
export const tabOrder = (key, names) => {
  const saved = shared(key), keep = Array.isArray(saved) ? saved.filter((n, i) => names.includes(n) && saved.indexOf(n) === i) : [];
  return [...keep, ...names.filter(n => !keep.includes(n))];
};
const GH_VIEWS = ["mine", "watched", "releases"], GH_KINDS = ["pr", "issue"];
// How many tickets the Jira list fetches at most (shared "jira.max"): 50 until changed in Settings, 1 to 500.
export const JIRA_MAX_CAP = 500;
export const clampMax = n => Math.min(JIRA_MAX_CAP, Math.max(1, Math.round(Number(n)) || 50));
export const jiraMax = () => clampMax(shared("jira.max") ?? 50);
// Which integrations show in the toolbar: the Jira, GitHub and Git switches in Settings › Look (see integrations.js).
export const enabled = name => {
  let options = {}, chosen = {};
  try { options = layoutOptions() || {}; chosen = (settings()?.layouts || {})[shared("layout")] || {}; } catch {}
  return integrationOn(name, { options, chosen, legacy: shared("integrations") });
};

// One watched repo's release status: its head → base pair (release.js), the open PR between them and GitHub's compare.
async function releaseFor(repo, cfg) {
  const [owner, name] = repo.split("/"), want = wantedPair(repo, cfg);
  const d = await gql(`query($o:String!,$n:String!,$h:String!,$b:String!,$hn:String!){repository(owner:$o,name:$n){
    defaultBranchRef{name} head: ref(qualifiedName:$h){name} base: ref(qualifiedName:$b){name}
    pullRequests(states:OPEN,headRefName:$hn,first:20){nodes{number title url isDraft baseRefName}}}}`,
    { o: owner, n: name, h: `refs/heads/${want.head}`, b: `refs/heads/${want.base}`, hn: want.head });
  const r = d.repository;
  if (!r) throw new Error(`No repo ${repo}.`);
  const pair = resolvePair(want, { hasHead: !!r.head, hasBase: !!r.base, defaultBranch: r.defaultBranchRef?.name });
  const row = { repo, ...pair, pr: releasePR(r.pullRequests?.nodes, pair.base), url: compareUrl(repo, pair.base, pair.head) };
  if (pair.missing) return row;
  const page = async n => {
    const c = await exec("gh", ["api", comparePath(repo, pair.base, pair.head, n)], { timeout: 30000 });
    let body = null;
    try { body = JSON.parse(c.stdout); } catch {}
    if (c.code !== 0 || !body || body.message) throw new Error(String(body?.message || c.stderr || "gh api failed").trim());
    return body;
  };
  const body = await page(1), nums = newestPages(body.total_commits);
  const pages = await Promise.all(nums.map(n => n === 1 ? body : page(n)));
  const cmp = parseCompare({ ...body, commits: pages.flatMap(p => p.commits || []).slice(-PAGE) });
  return { ...row, ...cmp, url: cmp.url || row.url };
}
const relSeen = () => JSON.stringify([shared("github.release") || {}, shared("github.release.off") || [], watched() || null]);

export function installGithub(P) {
  P.ghInit = function (cx) {
    this.ghView = tabOrder("gh.tabs.order", GH_VIEWS)[0]; this.ghKind = tabOrder("gh.kinds.order", GH_KINDS)[0]; this.ghIssues = []; this.prs = []; this.ghError = null; this.ghLoading = false; this.ghQuery = "";
    this.ghInput = InputState.new({ placeholder: "repo, repo#123, or text…" });
    this.ghInput.on("submit", (_e, cx) => { this.ghQuery = this.ghInput.value().trim(); this.ghRun(cx); });
    this.ghInput.on("change", (_e, cx) => {
      const v = this.ghInput.value().trim(); this.ghHasText = !!v;
      if (!v && this.ghQuery) { this.ghQuery = ""; this.ghLoad(cx); }
      cx.notify();
    });
    if (checking()) return;
    cx.spawn(async cx => { this.ghCandidates = await localRepos(); this.ghLoad(cx); });
    // Polls only while the window shows; a tick soon after it comes back catches up.
    cx.timer.every(15000, cx => { if (this.tool === "github" && shown() && Date.now() - (this.ghLoadedAt || 0) >= 180000) this.ghLoad(cx); });
    // Releases follows a change to the branch pairs or watched repos made in Work settings.
    cx.timer.every(2000, cx => { if (this.tool === "github" && this.ghView === "releases" && shown() && this.relSeenAt && relSeen() !== this.relSeenAt) this.ghLoad(cx); });
  };

  P.ghRepos = function () { return watched() || this.ghCandidates || []; };

  // repo#123 / #123 opens a PR; a repo name lists its PRs; anything else is a text search.
  P.ghRun = function (cx) {
    const q = this.ghQuery, all = [...new Set([...(this.ghCandidates || []), ...this.ghRepos()])];
    const resolve = name => name.includes("/") ? name : all.find(r => r.split("/")[1].toLowerCase() === name.toLowerCase());
    const m = q.match(/^([\w.-]+(?:\/[\w.-]+)?)?#(\d+)$/);
    if (m) {
      const repo = m[1] ? resolve(m[1]) : this.ghRepos().length === 1 ? this.ghRepos()[0] : null;
      if (repo) { this.ghKind === "issue" ? openUrl(`https://github.com/${repo}/issues/${m[2]}`) : this.openPR(repo, Number(m[2])); return; }
    }
    this.ghLoad(cx);
  };

  P.ghSearch = function () {
    return this.ghSearchPR().replace(/^is:pr\b/, this.ghKind === "issue" ? "is:issue" : "is:pr");
  };
  P.ghSearchPR = function () {
    const q = this.ghQuery, repos = this.ghRepos();
    const all = [...new Set([...(this.ghCandidates || []), ...repos])];
    const scope = repos.map(r => `repo:${r}`).join(" ");
    if (q) {
      const repo = q.includes("/") && !q.includes(" ") ? q : all.find(r => r.split("/")[1].toLowerCase() === q.toLowerCase());
      if (repo) { this.ghRepo = repo; return `is:pr is:open repo:${repo} -author:app/dependabot sort:updated-desc`; }
      this.ghRepo = null;
      return `is:pr ${q} ${scope} sort:updated-desc`;
    }
    this.ghRepo = null;
    return this.ghView === "mine"
      ? "is:pr is:open involves:@me sort:updated-desc"
      : `is:pr is:open -author:app/dependabot ${scope} sort:updated-desc`;
  };

  P.ghLoad = function (cx) {
    if (!enabled("github")) return;
    if (this.ghView === "releases") return this.relLoad(cx);
    // Only the newest request may fill the list: an older, slower answer is for a tab or search already left.
    const seq = this.ghSeq = (this.ghSeq || 0) + 1, issues = this.ghKind === "issue";
    this.ghLoadedAt = Date.now();
    cx.spawn(async cx => {
      const stale = () => seq !== this.ghSeq;
      this.ghLoading = true; cx.notify();
      try {
        if (this.ghView === "watched" && !this.ghQuery && !this.ghRepos().length) { this.prs = []; this.ghError = "no-repos"; return; }
        const q = this.ghSearch();
        if (issues) {
          const r = await searchIssues(q);
          if (stale()) return;
          this.ghIssues = r.items; this.ghTotal = r.total;
        } else {
          const r = await searchPRs(q);
          if (stale()) return;
          this.prs = r.prs; this.ghTotal = r.total;
        }
        this.ghError = null; this.ghAt = new Date();
      } catch (e) {
        if (stale()) return;
        if (issues) this.ghIssues = []; else this.prs = [];
        this.ghError = String(e?.message || e);
      } finally {
        if (!stale()) this.ghLoading = false;
        cx.notify();
      }
    });
  };

  P.openPR = function (repo, number) {
    openOverlay({ mod: "work", props: { pr: { repo, number } }, kind: "dialog", width: 1000, height: 760 });
  };
  P.openGhSettings = function (tab) {
    openOverlay({ mod: "work", props: { ghSettings: true, tab: typeof tab === "string" ? tab : "" }, kind: "dialog", width: 560, height: 640 });
  };
  P.sendPR = function (pr) {
    this.openSendItem({ key: `${pr.repository.nameWithOwner.split("/")[1]}#${pr.number}`, summary: pr.title, icon: GH_ICON, tint: true, line: prLine(pr) });
  };

  P.sendGhIssue = function (i) {
    this.openSendItem({ key: `${i.repository.nameWithOwner.split("/")[1]}#${i.number}`, summary: i.title, icon: GH_ICON, tint: true, line: issueLine(i) });
  };

  P.issueRow = function (i) {
    const t = theme(), st = issueState(i), repo = i.repository.nameWithOwner.split("/")[1], id = `${i.repository.nameWithOwner}-${i.number}`;
    const labels = i.labels?.nodes || [], who = (i.assignees?.nodes || []).map(a => a.login);
    return h_flex().id(`is-${id}`).items_stretch().rounded(6)
      .hover(s => s.bg(t.hover)).on_click(() => openUrl(i.url))
      .child(div().w(3).my(6).flex_none().rounded(2).bg(st.color))
      .child(v_flex().flex_1().min_w(0).pl(9).pr(8).py(7).gap(3)
        .child(h_flex().gap(6).items_center().text_size(11)
          .child(div().w(9).h(9).flex_none().rounded(5).border(2).border_color(st.color))
          .child(div().text_color(t.muted).truncate().child(repo))
          .child(div().text_color(t.accent).font_semibold().child(`#${i.number}`))
          .child(div().flex_1())
          .child(div().text_color(t.dim).text_size(10.5).child(ago(i.updatedAt)))
          .when(i.state !== "OPEN", el => el.child(chip(st)))
          .when((i.comments?.totalCount || 0) > 0, el => el.child(div().text_color(t.dim).text_size(10.5).child(`💬 ${i.comments.totalCount}`)))
          .child(div().id(`issend-${id}`).w(22).h(20).flex().items_center().justify_center().rounded(4).text_size(12)
            .text_color(t.dim).hover(s => s.bg(t.raised).text_color(t.accent))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); this.sendGhIssue(i); })
            .child("➤")))
        .child(div().text_size(12.5).line_height(1.35).text_color(t.foreground).child(i.title))
        .child(h_flex().gap(6).items_center().pt(1).flex_wrap()
          .child(avatar(i.author?.login, 16))
          .child(div().text_size(10.5).text_color(t.muted).child(i.author?.login || ""))
          .when(who.length > 0, el => el.child(div().text_size(10.5).text_color(t.dim).child(`→ ${who.join(", ")}`)))
          .children(labels.map(l => div().px(6).rounded(4).bg(`#${l.color}33`).text_color(`#${l.color}`).text_size(10).child(l.name)))));
  };

  P.prRow = function (pr) {
    const t = theme(), st = prState(pr), c = checks(pr), repo = pr.repository.nameWithOwner.split("/")[1];
    return h_flex().id(`pr-${pr.repository.nameWithOwner}-${pr.number}`).items_stretch().rounded(6)
      .hover(s => s.bg(t.hover)).on_click(() => this.openPR(pr.repository.nameWithOwner, pr.number))
      .child(div().w(3).my(6).flex_none().rounded(2).bg(st.color))
      .child(v_flex().flex_1().min_w(0).pl(9).pr(8).py(7).gap(3)
        .child(h_flex().gap(6).items_center().text_size(11)
          .child(svg(GH_ICON).w(13).h(13).flex_none().text_color(t.muted))
          .child(div().text_color(t.muted).truncate().child(repo))
          .child(div().id(`prn-${pr.repository.nameWithOwner}-${pr.number}`).text_color(t.accent).font_semibold().hover(s => s.underline())
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); openUrl(pr.url); })
            .child(`#${pr.number}`))
          .child(div().flex_1())
          .child(div().text_color(t.dim).text_size(10.5).child(ago(pr.updatedAt)))
          .when(!!c, el => el.child(div().text_size(11).font_semibold().text_color(c.color).child(c.glyph)))
          .when(!!openState(pr), el => el.child(chip(openState(pr))))
          .when(!pr.isDraft || pr.state !== "OPEN", el => el.child(chip(st)))
          .child(div().id(`prsend-${pr.repository.nameWithOwner}-${pr.number}`).w(22).h(20).flex().items_center().justify_center().rounded(4).text_size(12)
            .text_color(t.dim).hover(s => s.bg(t.raised).text_color(t.accent))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); this.sendPR(pr); })
            .child("➤")))
        .child(div().text_size(12.5).line_height(1.35).text_color(t.foreground).child(pr.title))
        .child(h_flex().gap(6).items_center().pt(1)
          .child(avatar(pr.author?.login, 16))
          .child(div().text_size(10.5).text_color(t.muted).child(pr.author?.login || ""))
          .child(div().flex_1().min_w(0).text_size(10.5).text_color(t.dim).truncate().child(`${pr.headRefName} → ${pr.baseRefName}`))));
  };

  // ---- Releases view: per watched repo, head → base (release.js) ----
  P.relLoad = function (cx) {
    const seq = this.ghSeq = (this.ghSeq || 0) + 1, { shown: repos, hidden } = releaseRepos(this.ghRepos(), releaseOff(shared("github.release.off")));
    this.ghLoadedAt = Date.now(); this.relSeenAt = relSeen(); this.relHidden = hidden;
    cx.spawn(async cx => {
      this.ghLoading = true; cx.notify();
      const cfg = releaseCfg(shared("github.release"));
      const rows = await Promise.all(repos.map(repo => releaseFor(repo, cfg).catch(e => ({ repo, ...wantedPair(repo, cfg), error: String(e?.message || e) }))));
      if (seq !== this.ghSeq) return;
      this.releases = rows; this.ghLoading = false; this.ghAt = new Date();
      cx.notify();
    });
  };
  P.relRow = function (r, keys) {
    const t = theme(), st = r.state, col = { yellow: YELLOW, green: GREEN, red: RED, grey: GREY }[st.tone] || GREY;
    const [owner, name] = r.repo.split("/"), commits = r.commits || [];
    const canOpen = !r.error && !r.missing && commits.length > 0, open = canOpen && this.relOpen?.has(r.repo);
    const commitRow = c => {
      const ks = commitKeys(c.message, keys);
      return v_flex().id(`relc-${r.repo}-${c.sha}`).px(6).py(4).gap(2).rounded(5).text_size(11)
        .hover(s => s.bg(t.hover)).on_click(() => openUrl(c.url))
        .child(h_flex().gap(7).items_center()
          .child(div().flex_none().text_color(t.accent).font_semibold().child(c.short))
          .child(div().flex_1().min_w(0).text_color(t.foreground).truncate().child(c.title)))
        .child(h_flex().pl(52).gap(6).items_center().text_size(10.5).text_color(t.dim)
          .children(ks.slice(0, 3).map(k => div().flex_none().px(5).rounded(4).bg(t.raised).text_size(10).text_color(t.muted).child(k)))
          .child(div().min_w(0).truncate().child(c.author))
          .child(div().flex_none().child(ago(c.date))));
    };
    return v_flex()
      .child(h_flex().id(`rel-${r.repo}`).items_stretch().rounded(6).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { if (!canOpen) return; this.relOpen ||= new Set(); open ? this.relOpen.delete(r.repo) : this.relOpen.add(r.repo); cx.notify(); })
        .child(div().w(3).my(6).flex_none().rounded(2).bg(col))
        .child(v_flex().flex_1().min_w(0).pl(9).pr(8).py(7).gap(3)
          .child(h_flex().gap(6).items_center().text_size(11)
            .child(div().w(10).flex_none().text_size(10).text_color(t.dim).child(canOpen ? (open ? "▾" : "▸") : ""))
            .child(div().flex_none().max_w(200).text_size(12.5).font_semibold().text_color(t.foreground).truncate().child(name))
            .child(div().flex_1().min_w(0).text_size(10.5).text_color(t.dim).truncate().child(owner))
            .child(div().flex_none().child(chip({ label: st.label, color: col })))
            .child(div().id(`relo-${r.repo}`).text_size(10.5).text_color(t.dim).hover(s => s.text_color(t.accent))
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => { cx.stop_propagation(); openUrl(r.missing || r.error ? `https://github.com/${r.repo}/branches` : r.url); }).child("↗")))
          .child(h_flex().pl(16).gap(8).items_center().text_size(10.5)
            .child(div().flex_none().text_color(t.muted).child(formatPair(r)))
            .child(div().flex_1().min_w(0).text_color(r.error ? t.blocked : t.dim).truncate().child(st.detail)))
          .when(!!r.pr, el => el.child(h_flex().id(`relpr-${r.repo}`).ml(16).gap(6).items_center().text_size(11)
            .hover(s => s.underline())
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); this.openPR(r.repo, r.pr.number); })
            .child(div().flex_none().text_color(t.accent).font_semibold().child(`PR #${r.pr.number}`))
            .when(!!r.pr.isDraft, el => el.child(chip({ label: "Draft", color: GREY })))
            .child(div().flex_1().min_w(0).text_color(t.muted).truncate().child(r.pr.title))))))
      .when(open, el => el.child(v_flex().pl(28).pr(6).pb(6).gap(1)
        .children(commits.map(commitRow))
        .when((r.total || 0) > commits.length, el => el.child(div().px(6).py(4).text_size(10.5).text_color(t.dim)
          .child(`Showing ${commits.length} of ${r.total}. ↗ shows them all.`)))));
  };
  P.relBody = function () {
    const t = theme();
    if (!this.ghRepos().length) {
      return v_flex().p(14).gap(10).text_size(12).text_color(t.muted)
        .child(div().child("No watched repos yet."))
        .child(this.action("gh-pick", "Choose repos to watch", () => this.openGhSettings("github"), true));
    }
    if (!this.releases) return div().p(12).text_size(12).text_color(t.dim).child("Loading…");
    const hidden = this.relHidden || 0, hiddenLine = `Release watch off for ${hidden} repo${hidden === 1 ? "" : "s"}`;
    if (!this.releases.length) {
      return v_flex().p(14).gap(10).text_size(12).text_color(t.muted)
        .child(div().child("Release watch is off for every watched repo."))
        .child(this.action("rel-on", "Turn it on in settings", () => this.openGhSettings("github"), true));
    }
    const keys = linkCfg().keys;
    const rows = sortReleases(this.releases.map(r => ({ ...r, state: releaseState(r) })));
    return v_flex().px(4).pt(4).pb(8).gap(2)
      .children(rows.map(r => this.relRow(r, keys)))
      .child(div().id("rel-settings").px(8).pt(8).text_size(10.5).text_color(t.dim).truncate().hover(s => s.text_color(t.accent))
        .on_click(() => this.openGhSettings("github")).child(`${hidden ? `${hiddenLine} · ` : ""}Branches per repo: Work settings › GitHub`));
  };

  P.ghBody = function () {
    const t = theme();
    if (this.ghView === "releases") return this.relBody();
    if (this.ghError === "no-repos") {
      return v_flex().p(14).gap(10).text_size(12).text_color(t.muted)
        .child(div().child("No watched repos yet."))
        .child(this.action("gh-pick", "Choose repos to watch", () => this.openGhSettings(), true));
    }
    if (this.ghError) return div().p(12).text_size(12).text_color(t.blocked).child(this.ghError);
    const issues = this.ghKind === "issue", items = issues ? this.ghIssues : this.prs, row = p => issues ? this.issueRow(p) : this.prRow(p);
    if (!items.length) return div().p(12).text_size(12).text_color(t.dim).child(this.ghLoading ? "Loading…" : issues ? "No open issues." : "No open pull requests.");
    // GitHub's search answers with the first 60: say so when there are more.
    const more = (this.ghTotal || 0) > items.length
      ? div().px(8).py(8).text_size(11).text_color(t.dim).child(`Showing ${items.length} of ${this.ghTotal}. Search to narrow it down.`) : null;
    if (this.ghView === "mine" || this.ghQuery) return v_flex().px(4).pt(4).gap(2).children(items.map(row)).when(!!more, el => el.child(more));
    const by = new Map();
    for (const p of items) { const r = p.repository.nameWithOwner; (by.get(r) ?? by.set(r, []).get(r)).push(p); }
    return v_flex().px(4).pb(8).children([...by.entries()].map(([repo, prs]) => {
      const shut = this.folded(`gh:${repo}`);
      return v_flex().pb(6)
        .child(h_flex().id(`ghg-${repo}`).px(8).py(6).gap(7).items_center().rounded(6).border_b(1).border_color(t.border)
          .hover(s => s.bg(t.hover)).on_click((_e, cx) => this.fold(`gh:${repo}`, cx))
          .child(div().w(10).text_size(10).text_color(t.dim).child(shut ? "▸" : "▾"))
          .child(div().text_size(11.5).font_semibold().child(repo.split("/")[1]))
          .child(div().text_size(10.5).text_color(t.dim).child(repo.split("/")[0]))
          .child(div().flex_1())
          .child(div().id(`gho-${repo}`).text_size(10.5).text_color(t.dim).hover(s => s.text_color(t.accent))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); openUrl(`https://github.com/${repo}/${issues ? "issues" : "pulls"}`); }).child("↗"))
          .child(div().px(7).rounded(8).bg(t.raised).text_size(10.5).font_semibold().text_color(t.muted).child(String(prs.length))))
        .when(!shut, el => el.child(v_flex().pt(4).gap(2).children(prs.map(row))));
    })).when(!!more, el => el.child(more));
  };

  P.renderGithub = function () {
    const t = theme();
    const at = this.ghAt ? `${this.ghAt.getHours()}:${String(this.ghAt.getMinutes()).padStart(2, "0")}` : "";
    return v_flex().flex_1().min_w(0).h_full()
      .child(h_flex().px(10).h(42).flex_none().gap(4).items_center().border_b(1).border_color(t.border)
        .child(svg(GH_ICON).w(16).h(16).flex_none().text_color(t.foreground))
        .child(div().pl(2).font_semibold().text_size(13).child("GitHub"))
        .child(div().w(6))
        .children(this.tabRow("gh.tabs.order", { mine: "Mine", watched: "Watched", releases: "Releases" }, name => (name === "releases" || !this.ghQuery) && this.ghView === name,
          (name, cx) => { this.ghView = name; this.ghLoad(cx); }))
        .child(div().flex_1())
        .child(div().text_size(10.5).text_color(t.dim).child(this.ghLoading ? "…" : at))
        .child(this.icon("gh-refresh", "↻", cx => this.ghLoad(cx), { size: 17 })))
      .when(this.ghView !== "releases", el => el.child(h_flex().px(10).pt(6).flex_none().gap(4).items_center()
        .children(this.tabRow("gh.kinds.order", { pr: "Pull requests", issue: "Issues" }, name => this.ghKind === name,
          (name, cx) => { this.ghKind = name; this.ghLoad(cx); }))))
      .when(this.ghView !== "releases", el => el.child(h_flex().px(10).py(6).flex_none().child(
        h_flex().flex_1().h(28).px(8).rounded(6).border(1).border_color(t.input).bg(t.background).items_center()
          .child(Input.new(this.ghInput).flex_1().h_full().text_size(12).text_color(t.foreground))
          .when(!!this.ghHasText || !!this.ghQuery, el => el.child(div().id("gh-clear").w(20).h(20).flex_none().flex().items_center().justify_center()
            .rounded(10).text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { this.ghInput.set_value(""); this.ghHasText = false; if (this.ghQuery) { this.ghQuery = ""; this.ghLoad(cx); } else cx.notify(); })
            .child("✕"))))))
      .when(!!this.ghRepo && this.ghView !== "releases", el => el.child(h_flex().id("gh-repo").mx(10).mb(6).px(10).py(6).gap(8).items_center().rounded(6).bg(t.surface)
        .border(1).border_color(t.border).hover(s => s.bg(t.hover)).on_click(() => openUrl(`https://github.com/${this.ghRepo}`))
        .child(svg(GH_ICON).w(14).h(14).text_color(t.foreground))
        .child(div().flex_1().text_size(12).font_semibold().child(this.ghRepo))
        .child(div().text_size(11).text_color(t.accent).child("Open repo ↗"))))
      .child(div().flex_1().id("gh-list").overflow_y_scrollbar().child(this.ghBody()));
  };

  // ---- PR details dialog (an overlay copy with props.pr) ----
  P.loadPR = function (cx) {
    const { repo, number } = this.prRef, [owner, name] = repo.split("/");
    const current = () => this.prRef?.repo === repo && this.prRef?.number === number;
    cx.spawn(async cx => {
      try {
        const d = await gql(`query($o:String!,$n:String!,$num:Int!){repository(owner:$o,name:$n){
          squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed autoMergeAllowed deleteBranchOnMerge viewerPermission
          pullRequest(number:$num){
          ${LIST_FIELDS} merged bodyHTML createdAt changedFiles comments{totalCount}
          mergeable mergeStateStatus headRefOid autoMergeRequest{mergeMethod}
          labels(first:10){nodes{name color}}
          reviewRequests(first:10){nodes{requestedReviewer{... on User{login} ... on Team{name}}}}
          latestReviews(first:10){nodes{author{login} state submittedAt}}
          checkCommit: commits(last:1){nodes{commit{statusCheckRollup{state contexts(first:40){nodes{
            ... on CheckRun{name conclusion status detailsUrl} ... on StatusContext{context state targetUrl}}}}}}}}}}`,
          { o: owner, n: name, num: number });
        const { pullRequest: pr, ...settings } = d.repository;
        if (pr) pr.repoMerge = settings;
        if (pr) this.prCache?.set(`${repo}#${number}`, pr);
        if (!current()) return;  // another PR was picked while this one loaded
        this.pr = pr;
        if (!pr) this.prError = `No PR ${repo}#${number}.`;
        else this.linkPR?.(pr, cx);
      } catch (e) {
        if (current()) this.prError = String(e?.message || e);
      } finally {
        cx.notify();
      }
    });
  };

  P.renderPR = function () {
    const t = theme(), pr = this.pr, { repo, number } = this.prRef;
    const url = pr?.url || `https://github.com/${repo}/pull/${number}`;
    const head = h_flex().px(18).h(48).flex_none().gap(8).items_center().border_b(1).border_color(t.border)
      .child(svg(GH_ICON).w(16).h(16).flex_none().text_color(t.foreground))
      .child(div().text_size(12).text_color(t.muted).child(repo))
      .child(div().id("pr-num").text_size(12.5).font_semibold().text_color(t.accent).hover(s => s.underline()).on_click(() => openUrl(url)).child(`#${number}`))
      .child(div().flex_1())
      .when(!!pr, el => el.child(this.action("pr-send", "➤ Send to agent", () => this.sendPR(pr), true)))
      .child(this.action("pr-open", "Open in GitHub ↗", () => openUrl(url), false))
      .child(this.icon("pr-close", "✕", () => closeOverlay(this.overlay), { size: 14 }));
    if (!pr) {
      return v_flex().size_full().bg(t.popover).text_color(t.foreground).child(head).child(this.linkBar())
        .child(div().p(18).text_size(12.5).text_color(this.prError ? t.blocked : t.dim).child(this.prError || "Loading…"));
    }
    const st = prState(pr), fmt = iso => iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "—";
    const roll = pr.checkCommit?.nodes?.[0]?.commit?.statusCheckRollup;
    const ctx = checkList(roll);
    const ckColor = c => c.pending ? YELLOW : /SUCCESS|NEUTRAL|SKIPPED/.test(c.ok || "") ? GREEN : RED;
    const label = text => div().pb(5).text_size(10.5).font_semibold().text_color(t.dim).child(text.toUpperCase());
    const field = (k, v) => v_flex().pb(14).child(label(k)).child(typeof v === "string" ? div().text_size(12.5).child(v) : v);
    const person = login => h_flex().gap(8).items_center().child(avatar(login, 22)).child(div().text_size(12.5).child(login || "—"));
    const reviewColor = s => s === "APPROVED" ? GREEN : s === "CHANGES_REQUESTED" ? RED : GREY;
    const side = v_flex().w(250).flex_none().p(18).border_l(1).border_color(t.border).bg(t.surface)
      .child(field("Status", h_flex().gap(6).items_center().when(!!openState(pr) && !pr.isDraft, el => el.child(chip(openState(pr)))).child(h_flex().gap(6).items_center().px(10).py(4).rounded(6).bg(t.raised)
        .child(div().w(8).h(8).rounded(4).bg(st.color)).child(div().text_size(12).font_semibold().child(st.label)))))
      .when(pr.state === "OPEN" || !!this.mergeDone(), el => el.child(field("Merge", this.mergePanel(pr))))
      .child(field("Author", person(pr.author?.login)))
      .child(field("Branch", v_flex().gap(2).child(div().text_size(12).child(pr.headRefName)).child(div().text_size(11).text_color(t.dim).child(`into ${pr.baseRefName}`))))
      .child(field("Changes", h_flex().gap(8).text_size(12.5)
        .child(div().text_color(GREEN).child(`+${pr.additions}`)).child(div().text_color(RED).child(`−${pr.deletions}`))
        .child(div().text_color(t.dim).child(`${pr.changedFiles} files`))))
      .when((pr.latestReviews?.nodes || []).length > 0, el => el.child(field("Reviews", v_flex().gap(6).children(pr.latestReviews.nodes.map(r =>
        h_flex().gap(8).items_center().child(avatar(r.author?.login, 18)).child(div().flex_1().text_size(12).child(r.author?.login || ""))
          .child(div().text_size(10.5).font_semibold().text_color(reviewColor(r.state)).child(r.state.replace(/_/g, " ").toLowerCase())))))))
      .when((pr.reviewRequests?.nodes || []).length > 0, el => el.child(field("Requested", (pr.reviewRequests.nodes.map(n => n.requestedReviewer?.login || n.requestedReviewer?.name).filter(Boolean).join(", ")) || "—")))
      .when((pr.labels?.nodes || []).length > 0, el => el.child(field("Labels", h_flex().flex_wrap().gap(4).children(pr.labels.nodes.map(l =>
        div().px(7).py(1).rounded(4).bg(`#${l.color}33`).text_color(`#${l.color}`).text_size(11).child(l.name))))))
      .child(div().h(1).my(6).bg(t.border))
      .child(field("Created", fmt(pr.createdAt)))
      .child(field("Updated", `${fmt(pr.updatedAt)} · ${ago(pr.updatedAt)} ago`));
    const heading = text => div().pt(22).pb(10).text_size(13).font_semibold().child(text);
    const main = v_flex().id("pr-main").flex_1().min_w(0).overflow_y_scrollbar().px(24).pb(24)
      .child(div().pt(18).text_size(19).font_semibold().line_height(1.3).child(pr.title))
      .child(heading("Description"))
      .child(pr.bodyHTML ? TextView.html("pr-body", pr.bodyHTML).text_size(13).selectable(true).on_link_click(u => openUrl(u))
        : div().text_size(12.5).text_color(t.dim).child("No description."))
      .child(heading(`Checks · ${ctx.length}`))
      .children(ctx.length ? ctx.map((c, i) => h_flex().id(`ck-${i}`).px(10).py(6).gap(8).items_center().rounded(6)
        .hover(s => s.bg(t.hover)).on_click(() => c.url && openUrl(c.url))
        .child(div().w(8).h(8).flex_none().rounded(4).bg(ckColor(c)))
        .child(div().flex_1().text_size(12.5).truncate().child(c.name))
        .child(div().text_size(11).text_color(t.dim).child(c.pending ? "pending" : (c.ok || "").toLowerCase())))
        : [div().text_size(12.5).text_color(t.dim).child("No checks reported.")])
      .child(div().pt(18).text_size(11.5).text_color(t.dim).child(`${pr.comments?.totalCount ?? 0} comments on GitHub`));
    return v_flex().size_full().bg(t.popover).text_color(t.foreground).child(head).child(this.linkBar())
      .child(h_flex().flex_1().min_h(0).items_stretch().child(main).child(side));
  };

  // ---- merging, from the PR dialog's Merge button ----
  // The panel's state belongs to one PR: switching PRs in the link bar starts it over.
  P.mergeKey = function () { return `${this.prRef?.repo}#${this.prRef?.number}`; };
  P.mergeState = function () {
    const key = this.mergeKey();
    if (this.mergeUi?.key !== key) {
      let last; try { last = localStorage.getItem("gh.merge.method"); } catch {}
      this.mergeUi = { key, open: false, method: null, last, del: null, auto: false, confirm: false, busy: false, error: null, done: null };
    }
    return this.mergeUi;
  };
  P.toggleMerge = function (cx) {
    const m = this.mergeState();
    m.open = !m.open; m.confirm = false; m.error = null;
    cx.notify();
  };

  P.mergeDone = function () { return this.mergeUi?.key === this.mergeKey() ? this.mergeUi.done : null; };
  // The Merge section of the PR's info column: what blocks it, then a button that opens the options and the confirm step.
  P.mergePanel = function (pr) {
    const m = this.mergeState(), t = theme();
    const repo = pr.repoMerge || {}, info = mergeInfo(pr, repo);
    const col = v_flex().gap(8);
    const dot = c => div().w(8).h(8).mt(4).flex_none().rounded(4).bg(c);
    const row = (c, text) => h_flex().gap(8).items_start().child(dot(c)).child(div().flex_1().min_w(0).text_size(12).child(text));
    const btn = (id, label, on, primary, enabled = true) => div().id(id).px(10).py(6).rounded(7).text_size(12).font_semibold().text_center()
      .when(enabled && primary, el => el.bg(t.solid).text_color(t.solid_foreground))
      .when(enabled && !primary, el => el.border(1).border_color(t.input).text_color(t.foreground))
      .when(enabled, el => el.hover(s => s.opacity(0.85)).on_click((_e, cx) => on(cx)))
      .when(!enabled, el => el.border(1).border_color(t.border).text_color(t.dim))
      .child(label);
    const check = (id, on, text, flip, note) => h_flex().id(id).gap(8).items_start().on_click((_e, cx) => { flip(); m.confirm = false; cx.notify(); })
      .child(div().w(15).h(15).mt(1).flex_none().rounded(4).border(1).border_color(on ? t.accent : t.input).when(on, el => el.bg(t.accent))
        .flex().items_center().justify_center().text_size(10).text_color(t.solid_foreground).child(on ? "✓" : ""))
      .child(v_flex().flex_1().min_w(0).child(div().text_size(12).child(text))
        .when(!!note, el => el.child(div().text_size(10.5).text_color(t.dim).child(note))));

    if (m.done) col.child(row(GREEN, m.done));
    if (!info.open) return m.done ? col : col.child(div().text_size(12).text_color(t.dim).child(info.reason));
    if (!m.method || !info.methods.some(x => x.id === m.method)) m.method = pickMethod(repo, m.last);
    if (m.del === null) m.del = !!repo.deleteBranchOnMerge;
    if (!info.canAuto) m.auto = false;

    // What blocks it, or that it's ready.
    col.children(info.blockers.map(b => row(RED, b.text)))
      .children(info.warnings.map(w => row(YELLOW, `${w.text} (not required)`)))
      .when(info.autoOn, el => el.child(row(PURPLE, `Auto-merge is on (${String(pr.autoMergeRequest.mergeMethod || "").toLowerCase()})`)))
      .when(!info.blockers.length && !info.autoOn, el => el.child(row(GREEN, `Ready to merge into ${pr.baseRefName}`)));
    if (m.error) col.child(div().text_size(11.5).text_color(t.blocked).child(m.error));

    if (info.autoOn) return col.child(btn("mm-noauto", m.busy ? "Turning off…" : "Turn off auto-merge", cx => this.runMerge(pr, { disableAuto: true }, cx), false, !m.busy));
    if (!m.open) {
      const can = info.canMerge || info.canAuto;
      return col.child(btn("mm-open", info.canMerge ? "Merge ▾" : info.canAuto ? "Merge options ▾" : `Can't merge: ${info.reason}`, cx => this.toggleMerge(cx), info.canMerge, can));
    }
    if (info.methods.length) {
      col.child(h_flex().gap(2).flex_wrap().children(info.methods.map(x => this.tab(`mm-${x.id}`, x.short, cx => {
        m.method = x.id; m.confirm = false; m.last = x.id; try { localStorage.setItem("gh.merge.method", x.id); } catch {} cx.notify();
      }, m.method === x.id))));
      if (m.auto) col.child(check("mm-del", false, "Delete branch", () => {}, repo.deleteBranchOnMerge ? "the repo deletes it after an auto-merge" : "the repo keeps it after an auto-merge"));
      else col.child(check("mm-del", m.del, "Delete branch", () => { m.del = !m.del; }, `${pr.headRefName}, on GitHub`));
      if (info.canAuto) col.child(check("mm-auto", m.auto, "Auto-merge when checks pass", () => { m.auto = !m.auto; }, "waits for what's listed above"));
    }
    if (m.confirm) {
      return col.child(div().text_size(12).font_semibold().child(confirmText(pr, this.prRef.repo, m.method, m.auto)))
        .child(h_flex().gap(6)
          .child(btn("mm-cancel", "Cancel", cx => { m.confirm = false; cx.notify(); }, false, !m.busy))
          .child(div().flex_1().child(btn("mm-go", m.busy ? "Working…" : m.auto ? "Turn on auto-merge" : method(m.method).label, cx => this.runMerge(pr, m, cx), true, !m.busy))));
    }
    const can = info.canMerge || (m.auto && info.canAuto);
    const label = m.auto ? "Turn on auto-merge…" : info.canMerge ? `${method(m.method)?.label || "Merge"}…` : `Can't merge: ${info.reason}`;
    return col.child(h_flex().gap(6)
      .child(btn("mm-close", "Cancel", cx => this.toggleMerge(cx), false))
      .child(div().flex_1().child(btn("mm-ask", label, cx => { m.confirm = true; m.error = null; cx.notify(); }, true, can))));
  };

  // Runs gh pr merge once, never again after a timeout: a merge that timed out may still have gone through.
  P.runMerge = function (pr, opts, cx) {
    const m = this.mergeState(), key = m.key, repo = this.prRef.repo;
    if (m.busy) return;
    const args = opts.disableAuto ? ["pr", "merge", String(pr.number), "--repo", repo, "--disable-auto"]
      : mergeArgs({ repo, number: pr.number, method: opts.method, deleteBranch: opts.del, auto: opts.auto, head: pr.headRefOid });
    m.busy = true; m.error = null; cx.notify();
    cx.spawn(async cx => {
      let r;
      // Run outside any checkout, so gh only touches GitHub, never a local branch.
      try { r = await exec("gh", args, { timeout: 60000, cwd: home() }); }
      catch (e) { r = { code: -1, stderr: String(e?.message || e) }; }
      if (this.mergeUi?.key !== key) return;
      m.busy = false; m.confirm = false;
      if (r.code === 0) {
        m.done = opts.disableAuto ? "Auto-merge turned off." : opts.auto ? "Auto-merge turned on: GitHub merges it when it can."
          : `Merged with ${method(opts.method).short.toLowerCase()}${opts.del ? ", branch deleted" : ""}.`;
        m.open = false;
      } else {
        const text = (r.stderr || r.stdout || "").trim();
        m.error = /timed? ?out/i.test(text) || r.code === -1 && !text
          ? "gh didn't answer in time. It may still have merged; the PR below is refreshed, so check it before trying again."
          : `gh: ${text || `failed (exit ${r.code})`}`;
      }
      this.loadPR(cx);
    });
  };

  // ---- watched repos dialog (an overlay copy with props.ghSettings) ----
  P.ghSettingsInit = function (cx, tab) {
    this.stTab = ["jira", "github", "linking", "agents", "voice", "sessions", "webhooks", "mods"].includes(tab) ? tab : "jira";
    this.vDelay = InputState.new({ placeholder: "2" });
    this.vPause = InputState.new({ placeholder: "1.2" });
    this.vIdle = InputState.new({ placeholder: "120" });
    this.modsRun = null; this.modsCheck = null;
    // Agents go by name here, as in the send dialog: the default saved is the name it looks for.
    this.defAgent = agentName((shared("jira.send") || {}).agent || "");
    this.agentList = liveAgents().map(a => a.name);
    this.watchSel = new Set(watched() || []);
    this.watchSet = !!watched();
    this.linkSet = linkCfg();
    this.keysInput = InputState.new({ placeholder: "ABC, XYZ (empty = any project)" });
    this.keysInput.set_value(this.linkSet.keys.join(", "));
    this.maxInput = InputState.new({ placeholder: "50" });
    this.maxInput.set_value(String(jiraMax()));
    this.addInput = InputState.new({ placeholder: "owner/repo" });
    this.addInput.on("submit", (_e, cx) => this.addRepo(cx));
    this.relInputs = new Map(); this.relErrors = {}; this.relOff = releaseOff(shared("github.release.off"));
    this.relInputsFor(this.watchSel);
    const hooks = webhookCfg(shared("webhooks"));
    this.hookErrors = {}; this.hookInputs = {};
    for (const k of ["on", "off"]) {
      const input = this.hookInputs[k] = InputState.new({ placeholder: "http://… (empty = off)" });
      input.set_value(hooks[k]);
      input.on("change", (_e, cx) => { if (this.hookErrors[k]) { this.hookErrors[k] = ""; cx.notify(); } });
    }
    this.ssInputs = new Map();
    this.ssInputsInit();
    if (checking()) return;
    this.loadModsStamp(cx);
    this.voiceLoad(cx, true);
    // While the helper installs or a model downloads, the Voice tab follows it.
    cx.timer.every(1000, cx => { if (this.stTab === "voice" && voiceStatus(this.vState).busy) this.voiceLoad(cx, false); });
    cx.spawn(async cx => {
      await loadAgentNames();
      this.defAgent = agentName(this.defAgent); this.agentList = liveAgents().map(a => a.name);
      cx.notify();
      this.cands = await localRepos();
      if (!this.watchSet) this.watchSel = new Set(this.cands);
      this.relInputsFor(this.watchSel);
      cx.notify();
    });
  };
  // ---- herdr mods tab: versions, and Upgrade & re-install (settings.js) ----
  P.loadModsStamp = function (cx) {
    cx.spawn(async cx => {
      let text = "";
      try { text = await readTextFile(`${appHome()}/mods/${STAMP}`) || ""; } catch {}
      this.modsStamp = parseStamp(text); this.modsStampRead = true;
      cx.notify();
    });
  };
  P.upgradeMods = function (cx) {
    const clone = clonePath(this.modsStamp?.source, home());
    if (!clone || this.modsRun?.busy) return;
    this.modsRun = { busy: true }; this.modsCheck = null;
    cx.notify();
    cx.spawn(async cx => {
      const { cmd, args } = installerCommand(clone, onWindows());
      let run;
      try { run = await exec(cmd, args, { timeout: 180000, cwd: clone }); } catch (e) { run = { code: -1, stdout: "", stderr: "", error: String(e?.message || e) }; }
      this.modsRun = { busy: false, ...resultLines(parseResult(run.stdout), run) };
      this.loadModsStamp(cx);
      cx.notify();
    });
  };
  P.checkMods = function (cx) {
    const clone = clonePath(this.modsStamp?.source, home());
    if (!clone || this.modsCheck?.busy || this.modsRun?.busy) return;
    this.modsCheck = { busy: true };
    cx.notify();
    cx.spawn(async cx => {
      const { cmd, args } = checkCommand(clone, onWindows());
      let run;
      try { run = await exec(cmd, args, { timeout: 60000, cwd: clone }); } catch (e) { run = { code: -1, stdout: "", stderr: "", error: String(e?.message || e) }; }
      this.modsCheck = { busy: false, ...checkLines(parseResult(run.stdout), run) };
      cx.notify();
    });
  };
  // ---- Voice tab: herdr voice's own settings (voiced.py) ----
  P.voiceRun = async function (args) {
    const r = await runVoice({ exec, readTextFile, notify: () => {}, home, windows: onWindows }, "herdr", args, { quiet: true, timeout: 60000 });
    let out = {};
    try { out = JSON.parse(String(r.stdout || "").trim().split(/\r?\n/).pop() || "{}"); } catch {}
    if (r.code !== 0 && !out.error) out.error = String(r.stderr || r.error || "").trim().split(/\r?\n/).pop() || `voiced stopped with code ${r.code}`;
    return out;
  };
  P.voiceLoad = function (cx, first) {
    cx.spawn(async cx => {
      const v = await this.voiceRun(["status"]);
      if (!v.error || v.on !== undefined) {
        this.vState = v;
        if (first) { this.vDelay.set_value(String(v.send_delay ?? 2)); this.vPause.set_value(String(v.pause ?? 1.2)); this.vIdle.set_value(String(v.idle ?? 120)); }
      }
      if (first) {
        const g = await this.voiceRun(["hook", "status"]);
        this.vGuard = Boolean(g.installed);
      }
      cx.notify();
    });
  };
  P.voiceDo = function (cx, args, then) {
    if (this.vBusy) return;
    this.vBusy = true; this.vNote = "";
    cx.notify();
    cx.spawn(async cx => {
      const out = await this.voiceRun(args);
      this.vBusy = false;
      if (out.error) this.vNote = out.error;
      else if (out.on !== undefined) this.vState = out;
      if (then) await then(out);
      this.voiceLoad(cx, false);
      cx.notify();
    });
  };
  P.voiceDevices = function (cx) {
    cx.spawn(async cx => { const d = await this.voiceRun(["devices"]); this.vDevices = d.error ? null : d; this.vDevMenu = true; cx.notify(); });
  };
  P.renderVoiceTab = function (t, heading, note) {
    const v = this.vState || {}, st = voiceStatus(v);
    const box = (id, text, color) => div().id(id).mx(4).mb(12).p(10).rounded(8).border(1).border_color(color || t.border)
      .text_size(11.5).text_color(color === t.blocked ? t.blocked : t.foreground).child(text);
    const row = (id, label, sub, right) => h_flex().id(id).px(10).py(10).mb(12).gap(10).items_center().rounded(8).border(1).border_color(t.border)
      .child(v_flex().flex_1().min_w(0).gap(2).child(div().text_size(12.5).font_semibold().child(label)).child(div().text_size(11).text_color(t.dim).child(sub)))
      .child(right);
    let body = v_flex()
      .child(heading("VOICE"))
      .child(note("Talk, and what you say is typed into the agent tab in focus, starting with [voice]. Replies stay text. The mic sits at the top of this toolbar."))
      .child(box("v-status", this.vState ? st.text : "Reading Voice's state…", st.state === "error" ? t.blocked : st.state === "waiting" ? t.accent : null));
    if (this.vNote) body = body.child(box("v-note", this.vNote, t.blocked));
    if (!this.vState) return body;
    if (!v.installed && !st.busy) {
      return body.child(note("Installing makes a Python environment for the helper and downloads the speech model you pick below (from about 150 MB). Models peerlink already downloaded are reused."))
        .child(h_flex().px(4).pb(14).child(this.action("v-install", this.vBusy ? "Starting…" : "Install the voice helper", cx => this.voiceDo(cx, ["install"]), true)))
        .child(this.renderVoiceModels(t, heading, note, v));
    }
    body = body.child(row("v-on", "Voice", v.on ? "On: the microphone listens while herdr runs" : "Off: the microphone is closed",
      div().id("tg-voice").w(36).h(20).flex_none().rounded(10).p(2).bg(v.on ? t.accent : t.input)
        .on_click((_e, cx) => this.voiceDo(cx, [v.on ? "off" : "on"], async () => {
          const g = await this.voiceRun(["hook", "status"]); this.vGuard = Boolean(g.installed);
        }))
        .child(div().w(16).h(16).rounded(8).bg("#ffffff").when(Boolean(v.on), el => el.ml(16)))));
    const gs = guardSwitch(v, this.vGuard);
    body = body.child(heading("THE [VOICE] GUARD"))
      .child(row("v-guard", gs.label, gs.sub,
        div().id("tg-guard").w(36).h(20).flex_none().rounded(10).p(2).bg(gs.on ? t.accent : t.input)
          .on_click((_e, cx) => this.voiceDo(cx, ["settings", JSON.stringify(gs.flip)], async () => {
            const g = await this.voiceRun(["hook", "status"]); this.vGuard = Boolean(g.installed);
          }))
          .child(div().w(16).h(16).rounded(8).bg("#ffffff").when(gs.on, el => el.ml(16)))));
    // The wake word: only speech that starts with it (or follows it, or the listen key) is sent.
    const ws = wakeSwitch(v);
    body = body.child(heading("WAKE WORD"))
      .child(row("v-wake", ws.label, ws.sub,
        div().id("tg-wake").w(36).h(20).flex_none().rounded(10).p(2).bg(ws.on ? t.accent : t.input)
          .on_click((_e, cx) => this.voiceDo(cx, ["settings", JSON.stringify(ws.flip)]))
          .child(div().w(16).h(16).rounded(8).bg("#ffffff").when(ws.on, el => el.ml(16)))));
    // Microphone
    const devs = this.vDevices;
    body = body.child(heading("MICROPHONE"))
      .child(h_flex().id("v-mic").mx(4).mb(6).h(32).px(10).gap(8).items_center().rounded(7).border(1).border_color(t.input).bg(t.background)
        .hover(s => s.bg(t.hover)).on_click((_e, cx) => { if (this.vDevMenu) { this.vDevMenu = false; cx.notify(); } else this.voiceDevices(cx); })
        .child(div().flex_1().truncate().text_size(12).child(v.input || `System default${v.device && !v.input ? ` (${v.device})` : ""}`))
        .child(div().text_size(10).text_color(t.dim).child(this.vDevMenu ? "▴" : "▾")))
      .when(Boolean(this.vDevMenu && devs), el => el.child(v_flex().mx(4).mb(10).p(4).rounded(8).border(1).border_color(t.border).bg(t.popover)
        .children(["", ...(devs?.devices || [])].map((n, i) => h_flex().id(`v-dev-${i}`).px(8).py(6).rounded(5).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { this.vDevMenu = false; this.voiceDo(cx, ["settings", JSON.stringify({ voice_input: n })]); })
          .child(div().flex_1().text_size(12).child(n || `System default${devs?.default ? ` (${devs.default})` : ""}`))
          .child(div().text_size(12).text_color(t.accent).child((v.input || "") === n ? "✓" : ""))))))
      .child(div().h(8));
    // Timings
    const field = (input, w) => h_flex().w(w).h(30).px(8).rounded(6).border(1).border_color(t.input).bg(t.background).items_center()
      .child(Input.new(input).flex_1().h_full().text_size(12).text_color(t.foreground));
    body = body.child(heading("TIMING"))
      .child(h_flex().px(4).pb(6).gap(8).items_center().text_size(12)
        .child(div().w(170).child("Wait before sending (s)")).child(field(this.vDelay, 70)))
      .child(note("Time to say \"cancel\" or click the line to drop it. 0 sends at once."))
      .child(h_flex().px(4).pb(6).gap(8).items_center().text_size(12)
        .child(div().w(170).child("Pause that ends a sentence (s)")).child(field(this.vPause, 70)))
      .child(h_flex().px(4).pb(6).gap(8).items_center().text_size(12)
        .child(div().w(170).child("Pause the mic when idle (s)")).child(field(this.vIdle, 70)))
      .child(note("With nothing sent for this long, the mic pauses itself; click the mic to listen again. 0 never pauses."))
      .child(h_flex().px(4).pb(14).child(this.action("v-timing", "Apply", cx => {
        const r = voiceTimings(this.vDelay.value(), this.vPause.value(), this.vIdle.value());
        if (r.error) { this.vNote = r.error; cx.notify(); return; }
        this.voiceDo(cx, ["settings", JSON.stringify(r)]);
      }, false)));
    return body.child(this.renderVoiceModels(t, heading, note, v));
  };
  P.renderVoiceModels = function (t, heading, note, v) {
    return v_flex().child(heading("SPEECH MODEL"))
      .child(note(v.installed ? "Picking another downloads it first; Voice keeps the current one until it's ready." : "Downloaded when you install."))
      .children((v.models || []).map(m => {
        const on = m.name === v.model;
        return h_flex().id(`v-model-${m.name}`).mx(4).px(10).py(7).mb(4).gap(10).items_center().rounded(7).border(1)
          .border_color(on ? t.accent : t.border).when(on, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { if (!on) this.voiceDo(cx, ["model", m.name]); })
          .child(v_flex().flex_1().gap(2).child(div().text_size(12).child(modelLabel(m)))
            .when(Boolean(m.hint), el => el.child(div().text_size(10.5).text_color(t.dim).child(m.hint))))
          .child(div().text_size(11).text_color(t.dim).child(m.here ? "here" : ""))
          .child(div().w(14).text_size(12).text_color(t.accent).child(on ? "✓" : ""));
      }));
  };
  // ---- Sessions tab: the sessions mod's auto-restore (it owns settings.json's sessions.auto_restore) ----
  P.renderSessionsTab = function (t, heading, note) {
    const auto = shared("sessions.auto_restore"), busy = shared("sessions.busy");
    const savedAt = Number(shared("sessions.saved_at")) || null;
    const body = v_flex()
      .child(heading("SAVE AND RESTORE"))
      .child(note("Save sessions, in the sidebar or the command palette, keeps every space, tab and running program, folders included. Restore sessions opens only what's missing: it never closes a terminal, and agents come back with their own continue flag (claude --continue, codex resume --last)."));
    if (auto === undefined || auto === null) {
      return body.child(note("The Sessions block isn't in your layout yet. Upgrade & re-install herdr mods (herdr mods tab) adds it above Settings in the sidebar."));
    }
    return body
      .child(h_flex().px(4).pb(12).text_size(12).text_color(t.dim)
        .child(savedAt ? `Last saved ${new Date(savedAt).toLocaleString()}` : "Nothing saved yet."))
      .child(h_flex().px(4).pb(14).gap(8)
        .child(this.action("ss-save", busy === "save" ? "Saving…" : "Save now", () => run("sessions.save"), false))
        .child(this.action("ss-restore", busy === "restore" ? "Restoring…" : "Restore now", () => run("sessions.restore"), false)))
      .child(heading("AT STARTUP"))
      .child(h_flex().id("ss-auto").px(10).py(10).mb(12).gap(10).items_center().rounded(8).border(1).border_color(t.border)
        .child(v_flex().flex_1().gap(2).child(div().text_size(12.5).font_semibold().child("Auto-restore sessions"))
          .child(div().text_size(11).text_color(t.dim).child(auto ? "On: the last save comes back when herdr starts" : "Off: saved sessions wait for Restore")))
        .child(div().id("tg-sessions-auto").w(36).h(20).flex_none().rounded(10).p(2).bg(auto ? t.accent : t.input)
          .on_click(() => run(auto ? "sessions.auto-off" : "sessions.auto-on"))
          .child(div().w(16).h(16).rounded(8).bg("#ffffff").when(Boolean(auto), el => el.ml(16)))))
      .child(note("Applies now, not on Save below. Kept in herdr's settings.json as sessions.auto_restore."))
      .child(this.renderContinueFlags(t, heading, note));
  };
  // Each agent's continue flags: the sessions mod owns settings.json's sessions.continue and
  // publishes the rows (shared sessions.continue_rows); an edit goes as sessions.continue_edit.
  // One field per agent, made when the dialog opens (state can't be made while rendering).
  P.ssInputsInit = function () {
    const rows = shared("sessions.continue_rows");
    for (const row of Array.isArray(rows) ? rows : []) {
      const input = InputState.new({ placeholder: row.defaults.join(" ") || "flags" });
      input.set_value(row.flags.join(" "));
      input.on("change", (_e, cx) => cx.notify());
      input.on("submit", () => this.ssEdit({ agent: row.agent, flags: input.value() }));
      this.ssInputs.set(row.agent, { input, defaults: row.defaults });
    }
  };
  // Sends one edit to the sessions mod, and shows in the field what it will save.
  P.ssEdit = function (edit) {
    const entry = this.ssInputs.get(edit.agent);
    if (entry && edit.reset) entry.input.set_value(entry.defaults.join(" "));
    else if (entry && typeof edit.flags === "string") entry.input.set_value(edit.flags.trim().split(/\s+/).filter(Boolean).join(" "));
    setShared("sessions.continue_edit", edit);
    run("sessions.continue");
  };
  P.renderContinueFlags = function (t, heading, note) {
    const rows = shared("sessions.continue_rows");
    const body = v_flex().pt(6).child(heading("CONTINUE FLAGS"));
    if (!Array.isArray(rows)) {
      return body.child(note("Upgrade & re-install herdr mods (herdr mods tab) to edit each agent's continue flags here."));
    }
    const link = (id, label, fn) => div().id(id).text_size(11.5).text_color(t.accent).cursor_pointer().on_click(fn).child(label);
    return body
      .child(note("What Restore adds after each agent's name to pick up its last session. Edit and press Enter or Apply; Off starts the agent fresh. Applies now, from the next Restore."))
      .children(rows.map(row => {
        const input = this.ssInputs.get(row.agent)?.input, off = row.state === "off";
        if (!input) return h_flex().id(`ss-c-${row.agent}`).px(4).py(4).text_size(12).text_color(t.dim).child(`${row.agent}: ${row.flags.join(" ") || "off"} (reopen settings to edit)`);
        const changed = !off && input.value().trim().split(/\s+/).filter(Boolean).join(" ") !== row.flags.join(" ");
        return h_flex().id(`ss-c-${row.agent}`).px(4).py(4).gap(8).items_center()
          .child(div().w(110).flex_none().truncate().text_size(12).child(row.agent))
          .child(h_flex().flex_1().h(28).px(8).rounded(6).border(1).border_color(t.input).bg(t.background).items_center()
            .when(off, el => el.opacity(0.5))
            .child(Input.new(input).flex_1().h_full().text_size(12).text_color(t.foreground)))
          .child(h_flex().w(96).flex_none().gap(10).justify_end()
            .when(changed, el => el.child(link(`ss-c-apply-${row.agent}`, "Apply", () => this.ssEdit({ agent: row.agent, flags: input.value() }))))
            .when(!changed && row.state === "custom", el => el.child(link(`ss-c-reset-${row.agent}`, "Reset", () => this.ssEdit({ agent: row.agent, reset: true }))))
            .child(div().id(`tg-ss-c-${row.agent}`).w(30).h(16).flex_none().rounded(8).p(2).bg(off ? t.input : t.accent)
              .tooltip(off ? "Off: starts fresh. Click to use the default flags" : "On: continues the last session. Click to start fresh")
              .on_click(() => this.ssEdit(off ? { agent: row.agent, reset: true } : { agent: row.agent, off: true }))
              .child(div().w(12).h(12).rounded(6).bg("#ffffff").when(!off, el => el.ml(14)))));
      }))
      .child(note("Kept in herdr's settings.json as sessions.continue. Reset brings back the built-in flags."));
  };
  P.renderModsTab = function (t, heading, note) {
    const st = this.modsStamp, loaded = shared("herdr-mods.loaded");
    const run = this.modsRun;
    const row = (label, value) => h_flex().px(4).pb(6).gap(8).text_size(12)
      .child(div().w(90).flex_none().text_color(t.dim).child(label)).child(div().flex_1().truncate().child(value));
    const body = v_flex()
      .child(heading("VERSIONS"))
      .child(row("Running", named(loaded && typeof loaded === "object" ? loaded : null)))
      .child(row("Installed", this.modsStampRead ? named(st) : "…"))
      .child(row("From", st?.source || "unknown"))
      .child(div().h(10))
      .child(heading("UPGRADE & RE-INSTALL HERDR MODS"));
    if (!st?.source) {
      return body.child(note(this.modsStampRead
        ? "No install record yet, so there's no clone to upgrade from. Install once from your clone in a terminal: python3 installer/install.py (python on Windows)."
        : "Reading the install record…"));
    }
    return body
      .child(note("Brings your clone up to date when that's safe (a clean checkout of its main branch), then installs it: every mod, new layouts and the layout upgrades. What it replaces is backed up first, and nothing is deleted."))
      .child(h_flex().px(4).pb(10).gap(8)
        .child(this.action("mods-check", this.modsCheck?.busy ? "Checking…" : "Check for updates", cx => this.checkMods(cx), false))
        .child(this.action("mods-upgrade", run?.busy ? "Upgrading…" : "Upgrade & re-install herdr mods", cx => this.upgradeMods(cx), true)))
      .when(Boolean(this.modsCheck && !this.modsCheck.busy && !run), el => el.child(v_flex().mx(4).mb(10).p(10).gap(4).rounded(8).border(1)
        .border_color(!this.modsCheck.ok ? t.blocked : this.modsCheck.newer ? t.accent : t.border)
        .children((this.modsCheck.lines || []).map(l => div().text_size(11.5).text_color(this.modsCheck.ok ? t.foreground : t.blocked).child(l)))))
      .when(Boolean(run && !run.busy), el => el.child(v_flex().mx(4).p(10).gap(4).rounded(8).border(1)
        .border_color(run.ok ? t.border : t.blocked)
        .children((run.lines || []).map(l => div().text_size(11.5).text_color(run.ok ? t.foreground : t.blocked).child(l)))));
  };
  // Two branch fields (head, base) per watched repo, made outside render (herdr refuses InputState.new while drawing).
  P.relInputsFor = function (repos) {
    const cfg = releaseCfg(shared("github.release"));
    for (const repo of repos) {
      if (this.relInputs.has(repo)) continue;
      const field = (placeholder, value) => {
        const input = InputState.new({ placeholder });
        input.set_value(value || "");
        input.on("change", (_e, cx) => { if (this.relErrors[repo]) { delete this.relErrors[repo]; cx.notify(); } });
        return input;
      };
      this.relInputs.set(repo, { head: field("dev", cfg[repo]?.head), base: field("main", cfg[repo]?.base) });
    }
  };
  P.addRepo = function (cx) {
    const v = this.addInput.value().trim().replace(/^https?:\/\/github\.com\//, "").replace(/\.git$|\/$/g, "");
    if (/^[\w.-]+\/[\w.-]+$/.test(v)) { this.watchSel.add(v); this.relInputsFor([v]); this.extra = [...new Set([...(this.extra || []), v])]; this.addInput.set_value(""); }
    cx.notify();
  };
  P.renderGhSettings = function () {
    const t = theme();
    const toggle = (id, on, flip) => div().id(id).w(36).h(20).flex_none().rounded(10).p(2)
      .bg(on ? t.accent : t.input).on_click((_e, cx) => { flip(); cx.notify(); })
      .child(div().w(16).h(16).rounded(8).bg("#ffffff").when(on, el => el.ml(16)));
    const tabs = [["jira", "Jira", image("mods/work/icons/jira.svg").w(14).h(14)],
      ["github", "GitHub", svg(GH_ICON).w(14).h(14).text_color(t.foreground)], ["linking", "Linking", null], ["agents", "Agents", null], ["voice", "Voice", null], ["sessions", "Sessions", null], ["webhooks", "Webhooks", null], ["mods", "herdr mods", null]];
    const tabBar = h_flex().px(14).pt(8).flex_none().gap(2).border_b(1).border_color(t.border)
      .children(tabs.map(([k, label, icon]) => {
        const on = this.stTab === k;
        return h_flex().id(`st-${k}`).px(8).pb(7).gap(6).items_center().border_b(2).border_color(on ? t.accent : "#00000000")
          .on_click((_e, cx) => { this.stTab = k; cx.notify(); })
          .when(!!icon, el => el.child(icon))
          .child(div().text_size(12.5).font_semibold().text_color(on ? t.foreground : t.muted).child(label));
      }));
    const heading = text => div().px(4).pb(8).text_size(11).font_semibold().text_color(t.dim).child(text);
    const note = text => div().px(4).pb(10).text_size(11.5).text_color(t.muted).child(text);
    let body;
    if (this.stTab === "jira") {
      body = v_flex()
        .child(heading("MAX JIRA TICKETS"))
        .child(note(`How many tickets a list shows at most, from 1 to ${JIRA_MAX_CAP}. More tickets take longer to load. Applies from the next refresh.`))
        .child(h_flex().w(90).h(30).px(8).mb(16).rounded(6).border(1).border_color(t.input).bg(t.background).items_center()
          .child(Input.new(this.maxInput).flex_1().h_full().text_size(12).text_color(t.foreground)))
        .child(heading("ACCOUNT"))
        .child(note("Jira uses your own twg login, which your agents share. Manage it in a terminal: twg setup default-site picks the Jira site, twg logout signs out."))
        .child(heading("ON OR OFF"))
        .child(note("Jira, GitHub and Git are turned on and off in herdr's Settings › Look."));
    } else if (this.stTab === "linking") {
      body = v_flex()
        .child(heading("JIRA ↔ GITHUB"))
        .child(h_flex().px(10).py(10).gap(10).items_center().rounded(8).border(1).border_color(t.border).mb(14)
          .child(v_flex().flex_1().gap(2).child(div().text_size(12.5).font_semibold().child("Link tickets and PRs"))
            .child(div().text_size(11).text_color(t.dim).child("Ticket and PR dialogs get a bar to switch between them")))
          .child(toggle("tg-link", this.linkSet.on, () => { this.linkSet.on = !this.linkSet.on; })))
        .child(heading("JIRA PROJECTS"))
        .child(note("A PR links to a ticket when its title or branch names a key from these projects, e.g. ABC-123. A ticket links to every PR in the watched repos' orgs that names it."))
        .child(h_flex().h(30).px(8).rounded(6).border(1).border_color(t.input).bg(t.background).items_center()
          .child(Input.new(this.keysInput).flex_1().h_full().text_size(12).text_color(t.foreground)));
    } else if (this.stTab === "voice") {
      body = this.renderVoiceTab(t, heading, note);
    } else if (this.stTab === "sessions") {
      body = this.renderSessionsTab(t, heading, note);
    } else if (this.stTab === "webhooks") {
      const field = (k, label) => v_flex().px(4).pb(12).gap(4)
        .child(div().text_size(12.5).font_semibold().child(label))
        .child(h_flex().h(30).px(8).rounded(6).border(1).border_color(this.hookErrors[k] ? t.blocked : t.input).bg(t.background).items_center()
          .child(Input.new(this.hookInputs[k]).flex_1().h_full().text_size(12).text_color(t.foreground)))
        .when(!!this.hookErrors[k], el => el.child(div().text_size(11).text_color(t.blocked).child(this.hookErrors[k])));
      body = v_flex()
        .child(heading("WHEN AN AGENT WAITS ON YOU"))
        .child(note("herdr calls these web addresses when an agent stops at a prompt (a permission, a question, a sign-in) and when none does any more: for a desk light, a smart plug or a script. An agent that finished or sits idle doesn't count."))
        .child(field("on", "An agent starts waiting on you"))
        .child(field("off", "No agent waits on you any more"))
        .child(note("Called with POST and a small JSON body, or written as GET http://… for a plain GET. Sent again every 5 minutes, while herdr is open. Only how many agents wait leaves this computer. The addresses are kept in herdr's shared.json."));
    } else if (this.stTab === "mods") {
      body = this.renderModsTab(t, heading, note);
    } else if (this.stTab === "agents") {
      const agents = (this.agentList ||= []);
      body = v_flex()
        .child(heading("DEFAULT AGENT"))
        .child(note("Where Send to agent points first. You can still pick another agent in the send window."))
        .children([...new Set([this.defAgent, ...agents].filter(Boolean))].map(n => {
          const on = n === this.defAgent;
          return h_flex().id(`da-${n}`).px(10).py(7).mb(4).gap(10).items_center().rounded(7).border(1)
            .border_color(on ? t.accent : t.border).when(on, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { this.defAgent = n; cx.notify(); })
            .child(avatar(n, 22)).child(div().flex_1().text_size(12.5).child(n))
            .child(div().text_size(12).text_color(t.accent).child(on ? "✓" : ""));
        }));
    } else {
      const list = [...new Set([...(this.cands || []), ...(this.extra || []), ...this.watchSel])].sort();
      const row = repo => {
        const on = this.watchSel.has(repo);
        return h_flex().id(`w-${repo}`).px(8).py(5).gap(8).items_center().rounded(5).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { on ? this.watchSel.delete(repo) : (this.watchSel.add(repo), this.relInputsFor([repo])); cx.notify(); })
          .child(div().w(14).h(14).flex_none().rounded(3).border(1).border_color(on ? t.accent : t.input)
            .when(on, el => el.bg(t.accent)).flex().items_center().justify_center()
            .text_size(10).text_color(t.accent_foreground).child(on ? "✓" : ""))
          .child(div().flex_1().text_size(12.5).child(repo.split("/")[1]))
          .child(div().text_size(11).text_color(t.dim).child(repo.split("/")[0]));
      };
      body = v_flex()
        .child(h_flex().px(4).pb(8).gap(12).text_size(11.5)
          .child(div().flex_1().text_size(11).font_semibold().text_color(t.dim).child(`WATCHED REPOS · ${this.watchSel.size}`))
          .child(div().id("w-all").text_color(t.accent).on_click((_e, cx) => { list.forEach(r => this.watchSel.add(r)); this.relInputsFor(list); cx.notify(); }).child("All"))
          .child(div().id("w-none").text_color(t.accent).on_click((_e, cx) => { this.watchSel.clear(); cx.notify(); }).child("None")))
        .children(this.cands ? list.map(row) : [div().p(8).text_size(12).text_color(t.dim).child("Finding repos…")])
        .child(h_flex().pt(10).gap(8).items_center()
          .child(h_flex().flex_1().h(30).px(8).rounded(6).border(1).border_color(t.input).bg(t.background).items_center()
            .child(Input.new(this.addInput).flex_1().h_full().text_size(12).text_color(t.foreground)))
          .child(this.action("w-add", "Add", cx => this.addRepo(cx), false)))
        .child(div().h(18))
        .child(heading("RELEASE BRANCHES"))
        .child(note("The Releases view shows what each watched repo's head branch has that its base branch doesn't. Leave both empty for dev and main (or the repo's default branch when it has no main). Switch a repo off to leave it out of the Releases view; it stays watched."))
        .children([...this.watchSel].sort().filter(r => this.relInputs.has(r)).map(repo => v_flex().pb(4)
          .child(h_flex().px(4).gap(8).items_center()
            .child(div().w(150).flex_none().text_size(12.5).truncate().child(repo.split("/")[1]))
            .when(!this.relOff.has(repo), el => el.children(["head", "base"].flatMap((k, i) => [
              ...(i ? [div().flex_none().text_size(11).text_color(t.dim).child("into")] : []),
              h_flex().flex_1().h(28).px(8).rounded(6).border(1).border_color(this.relErrors[repo] ? t.blocked : t.input).bg(t.background).items_center()
                .child(Input.new(this.relInputs.get(repo)[k]).flex_1().h_full().text_size(12).text_color(t.foreground))])))
            .when(this.relOff.has(repo), el => el.child(div().flex_1().h(28).flex().items_center().text_size(12).text_color(t.dim).child("Release watch off")))
            .child(toggle(`rel-on-${repo}`, !this.relOff.has(repo), () => { this.relOff.has(repo) ? this.relOff.delete(repo) : this.relOff.add(repo); delete this.relErrors[repo]; })))
          .when(!!this.relErrors[repo], el => el.child(div().pl(162).pt(2).text_size(11).text_color(t.blocked).child(this.relErrors[repo])))));
    }
    const saveAll = cx => {
      const texts = {};
      for (const repo of this.watchSel) if (this.relInputs.has(repo) && !this.relOff.has(repo)) { const f = this.relInputs.get(repo); texts[repo] = { head: f.head.value(), base: f.base.value() }; }
      const { save, errors } = pairsToSave(texts);
      if (Object.keys(errors).length) { this.relErrors = errors; this.stTab = "github"; cx.notify(); return; }
      const hooks = { on: this.hookInputs.on.value().trim(), off: this.hookInputs.off.value().trim() };
      this.hookErrors = { on: hookProblem(hooks.on), off: hookProblem(hooks.off) };
      if (this.hookErrors.on || this.hookErrors.off) { this.stTab = "webhooks"; cx.notify(); return; }
      setShared("webhooks", hooks);
      // Pairs of repos not watched now are kept, so watching one again brings its pair back.
      const pairs = releaseCfg(shared("github.release"));
      for (const repo of Object.keys(texts)) delete pairs[repo];
      setShared("github.release", { ...pairs, ...save });
      setShared("github.release.off", [...this.relOff].sort());
      setShared("link", { on: this.linkSet.on, keys: this.keysInput.value().split(/[\s,]+/).map(k => k.trim().toUpperCase()).filter(Boolean) });
      setShared("github.watch", [...this.watchSel].sort());
      setShared("jira.send", { ...(shared("jira.send") || {}), agent: this.defAgent });
      setShared("jira.max", clampMax(this.maxInput.value().trim() || 50));
      closeOverlay(this.overlay);
    };
    return v_flex().size_full().bg(t.popover).text_color(t.foreground)
      .child(h_flex().px(18).h(48).flex_none().items_center().border_b(1).border_color(t.border)
        .child(div().text_size(13.5).font_semibold().child("Work settings"))
        .child(div().flex_1())
        .child(this.icon("w-close", "✕", () => closeOverlay(this.overlay), { size: 14 })))
      .child(tabBar)
      .child(v_flex().id("st-body").flex_1().overflow_y_scrollbar().px(14).py(12).child(body))
      .child(h_flex().px(18).h(54).flex_none().gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1())
        .child(this.action("w-cancel", "Cancel", () => closeOverlay(this.overlay), false))
        .child(this.action("w-save", "Save", saveAll, true)));
  };

}
