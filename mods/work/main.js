// Read-only Jira panel: your open issues or the open sprint, plus quick lookup by key or text.
// Jira: through Atlassian's twg CLI and your own twg login (see twg.js), as the GitHub tab uses gh.
import { View, div, image, svg } from "gpui-kit";
import { installGithub, GH_ICON, enabled, jiraMax, tabOrder, linkCfg, ticketKeys, prsForKey, prColor, openUrl, shown, loadAgentNames, agentName, liveAgents, hasPeerlink } from "./github.js";
import { v_flex, h_flex, InputState, Input, TextView, TextareaState, Textarea } from "gpui-base";
import { statusGroups, boardColumns, transitionTo, sortIssues, ORDERS } from "./board.js";
import { suggest, accept as acceptSuggestion, contextFrom, cheatSheet, jqlError, isJqlError } from "./jql.js";
import { search, getIssue, onWindows, transitions as jiraTransitions, transition as jiraTransition, comment as jiraComment, siteOf, NO_TWG, NO_LOGIN, TIMEOUT, WRITE_MS } from "./twg.js";
import { runPeerlink } from "./peerlink.js";
import { TICK_MS as HOOK_MS, webhookCfg, blockedCount, look as hookLook, sender as hookSender } from "./webhooks.js";
import { parse as voiceParse, chip as voiceChip, line as voiceLine, focusTarget, RESULT_S } from "./voice-state.js";
import { pickSource, herdrStatePath, peerlinkStatePath, runVoice, PEERLINK } from "./voice-source.js";
import { exec, home, readTextFile, theme, run, checking, nextCommand, props, openOverlay, closeOverlay, hc, notify, shared, setShared, window, layout, settings, panes, focused, layoutOptions, terminals } from "herdr";

const STRIP = 48;
const DIR = () => `${home()}/.herdr-jira`;
// The sprint field's id differs between Jira sites: shared "jira.sprintField" names yours, else the usual one.
const sprintField = () => { const f = shared("jira.sprintField"); return /^customfield_\d+$/.test(f || "") ? f : "customfield_10020"; };
const sprints = f => { const v = f?.[sprintField()]; return Array.isArray(v) ? v.filter(x => x && typeof x === "object") : []; };
const fields = () => `summary,status,assignee,priority,issuetype,created,updated,parent,${sprintField()}`;
// fetch has no timeout of its own: a request that never answers would leave the panel loading for good.
const timed = (cx, request, ms = 20000) => Promise.race([request,
  new Promise((_, fail) => cx.timer.after(ms, () => fail(new Error("Jira didn't answer in time"))))]);
// Priority across schemes: P1/Highest first, P4/Lowest last; ties by created, newest first.
const PRI = { highest: 1, high: 2, medium: 3, low: 4, lowest: 5 };
const priRank = i => { const n = (i.fields?.priority?.name || "").toLowerCase(), m = n.match(/^p(\d)/); return m ? Number(m[1]) : PRI[n] ?? 9; };
const byPriority = (a, b) => priRank(a) - priRank(b) || Date.parse(b.fields?.created || 0) - Date.parse(a.fields?.created || 0);
// Text, typed JQL and saved filters all run inside the current tab's scope; a bare key is looked up directly.
const isJql = q => /[=~]|\border by\b|\b(in|is|was)\b.*\(/i.test(q);
// The Sprint tab covers the projects set in Settings (the PR-linking keys); none set means every open sprint.
const sprintJql = () => { const k = linkCfg().keys; return (k.length ? `project in (${k.join(", ")}) AND ` : "") + "sprint in openSprints()"; };
const searchScope = view => ({ mine: "assignee = currentUser()", sprint: sprintJql(), all: "" })[view];
const viewJql = view => ({
  mine: "assignee = currentUser() AND statusCategory != Done ORDER BY priority DESC, created DESC",
  sprint: `${sprintJql()} ORDER BY priority DESC, created DESC`,
  all: "statusCategory != Done ORDER BY priority DESC, created DESC",
})[view];
const JIRA_VIEWS = ["mine", "sprint", "all"];
const GROUPINGS = { status: "status", assignee: "assignee", epic: "epic" };
const EPIC = "#9F8FEF";
const TWG_DOCS = "https://developer.atlassian.com/cloud/twg-cli/getting-started/installation/";
// peerlink's web UI, with its own sign-in: peerlink asks on screen, then the browser opens signed in.
// mods/work/peerlink.js runs it: launch.json's Python and daemon, else the launcher (peerlink.cmd on Windows).
const openPeerlink = () => runPeerlink({ exec, readTextFile, notify, home, windows: onWindows }, ["web"], { timeout: 120000 });
// Voice: the toolbar's mic, at the top of the strip, is herdr voice's dictation (~/.herdr-voice, run by voiced.py; or an
// older peerlink's own while that one is on: voice-source.js). It also shows and hides the voice mod's "heard" line
// above the status bar (block voice-status).
const VOICE_LINE = "voice-status";
const voiceHost = { exec, readTextFile, notify, home, windows: onWindows };
const readOr = async path => { try { return (await readTextFile(path)) || ""; } catch { return ""; } };
const nowS = () => Date.now() / 1000;
// A twg failure as the panel words it: the two sign-in states get their own screen.
const why = e => { const m = String(e?.message || e); return m === NO_LOGIN ? "Sign in to twg first: run twg login in a terminal." : m === NO_TWG ? "Install twg first (see the Jira tab)."
  : m === TIMEOUT ? "twg didn't answer in time." : m; };
// A write that failed may still have happened (twg stopped answering, or its answer was lost), so the issue is
// read again and the message says to look before repeating it. The panel waits a little longer than twg's own limit.
const WRITE_WAIT = WRITE_MS + 15000;
const whyWrite = e => { const m = String(e?.message || e); return m === TIMEOUT || /in time|can't be read/.test(m)
  ? "Jira didn't answer in time. The change may have gone through: check the issue before trying again." : why(e); };

// A node of the shown layout by id (layout() is the tree as written, with saved clicks).
// The layout's "Tools open in" option (Settings › Look): "panel" (default) shows each tool in the side panel, the
// same in every space and tab; "pane" opens it as a pane in the current tab ("pane_follow": one that follows you to the tab you switch to), split off to the right of its last
// terminal. A pane is that tab's own: it moves, zooms and closes like any pane.
export const toolPanes = () => { try { return ["pane", "pane_follow"].includes(layoutOptions()?.tools_open); } catch { return false; } };
// "Pane that follows you": the tool panes open in the tab you switch to and close where you were.
const toolsFollow = () => { try { return layoutOptions()?.tools_open === "pane_follow"; } catch { return false; } };
const PANE_NAMES = { jira: "Jira", github: "GitHub" };
// The tool's pane in the shown tab: git's by its mod, Jira's and GitHub's (both the work mod) by the name given them.
function toolPane(tool) {
  const tab = focused()?.tab;
  return panes().find(p => p.tab === tab && (tool === "git" ? p.mod === "git" : p.mod === "work" && p.name === PANE_NAMES[tool]));
}
// A new tool pane takes the width the last one had (shared "work.pane.width", which tool panes keep up to date).
// It splits the tab's last terminal, so a second tool doesn't halve the first; the pane names itself (paneSize).
function openToolPane(tool, anchor) {
  const tab = focused()?.tab, mine = panes().filter(p => p.tab === tab);
  const at = (anchor && mine.find(p => p.pane === anchor)) || mine.filter(p => p.terminal).pop() || mine[mine.length - 1];
  // One open at a time per tool and tab, whichever copy of this mod got the click or command.
  const last = shared("work.pane.opening");
  if (!at || (last?.tool === tool && last?.tab === tab && Date.now() - last.at < 2000)) return;
  setShared("work.pane.opening", { tool, tab, at: Date.now() });
  const width = Number(shared("work.pane.width")) || 440;
  const dock = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, width };
  run("pane.split", { direction: "right", pane: at.pane, mod: tool === "git" ? "git" : "work",
    props: tool === "git" ? { pane: true, dock } : { pane: true, tool, dock } });
}

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) { const found = findNode(child, id); if (found) return found; }
  return null;
}

function typeIcon(type) {
  const n = (type?.name || "").toLowerCase();
  const k = /escalation|outage|incident|break/.test(n) ? "breakfix"
    : type?.subtask || n.includes("sub") ? "subtask" : n.includes("bug") ? "bug" : n.includes("story") ? "story"
    : n.includes("epic") ? "epic" : n.includes("task") ? "task" : "other";
  return `mods/work/icons/${k}.svg`;
}

const initials = n => (n || "?").split(/\s+/).map(w => w[0]).slice(0, 2).join("").toUpperCase();
const AVATAR = ["#5E6AD2", "#2684FF", "#00A3BF", "#36B37E", "#FF8B00", "#E5493A", "#904EE2", "#6554C0"];
const avatarColor = n => AVATAR[[...(n || "")].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % AVATAR.length];
const avatar = (name, size) => div().w(size).h(size).flex_none().rounded(size / 2).bg(name ? avatarColor(name) : "#8993A4")
  .flex().items_center().justify_center().text_size(size * 0.4).font_semibold().text_color("#ffffff").child(name ? initials(name) : "?");

// P1 red, P2 orange; P3 yellow, P4 blue, P5 grey.
function prioColor(name) {
  const n = (name || "").toLowerCase();
  return /p1|highest|critical|blocker/.test(n) ? "#F87168" : /p2|high/.test(n) ? "#FF8B00"
    : /p3|medium/.test(n) ? "#F5CD47" : /p4|low(?!est)/.test(n) ? "#579DFF" : "#8993A4";
}
const prioPill = (name, size = 10.5) => {
  const c = prioColor(name);
  return div().px(5).rounded(4).bg(c + "26").border(1).border_color(c + "66").text_size(size).font_semibold().text_color(c).child(name);
};

// The issue's current sprint (active first, then the next future one); null when it's in no open sprint.
function sprintOf(f) {
  const open = sprints(f).filter(x => x.state === "active" || x.state === "future");
  return open.find(x => x.state === "active") || open[0] || null;
}
const sprintChip = (sp, t) => {
  const name = String(sp.name || "Sprint"), short = (name.match(/sprint\s*\d+/i) || [name])[0];
  const active = sp.state === "active";
  return div().px(5).rounded(4).text_size(10.5).font_semibold()
    .bg(active ? "#579DFF26" : t.raised).text_color(active ? "#579DFF" : t.dim).child(active ? short : `Next: ${short}`);
};

// Send to agent: types the ticket (plus an optional prompt) into a live agent's terminal (herdr's agents; agents.js).
// The default agent is set with the "Make default" checkbox in the send dialog (shared state "jira.send"); until set, the first live agent.
// It is kept by name; one saved as an agent's id still finds its agent.
const defaultAgent = () => agentName((shared("jira.send") || {}).agent || "");
const sendLog = line => { try { const stamp = `${new Date().toISOString()} ${String(line)}`; if (onWindows()) exec("powershell", ["-NoProfile", "-Command", `Add-Content -LiteralPath '${home()}\\.herdr-jira\\send.log' -Value '${stamp.replace(/'/g, "''")}'`]); else exec("/bin/sh", ["-c", 'printf "%s\\n" "$1" >> "$2"', "sh", stamp, `${DIR()}/send.log`]); } catch {} };
const ticketLine = (issue, site) => {
  const f = issue.fields || {};
  return `Jira ${issue.key} (${[f.issuetype?.name, f.status?.name, f.priority?.name].filter(Boolean).join(", ")}): ${f.summary || ""}${site ? ` - ${site}/browse/${issue.key}` : ""}`;
};

// hc send pastes the text, presses Enter and reports whether the agent started a turn on it.
// When it didn't (started: false), the Enter can have been taken into the paste (seen on Windows): the text,
// or a "[Pasted text]" block, sits in the agent's input until its next message. Then this presses Enter once,
// only if the text is there in the input and the agent isn't on a question, and checks the agent got going.
async function submitIfStuck(cx, address, text, turn) {
  const facts = async () => { try { const r = await hc(["get", "--json", address]); return JSON.parse(r.stdout || "{}"); } catch { return {}; } };
  const going = f => f.status?.state === "working" || (turn != null && (f.turn ?? 0) > turn);
  await cx.sleep(800);
  let f = await facts();
  if (going(f)) return "started";
  if (f.status?.state === "blocked") return "blocked";
  const screen = ((await hc(["read", address])).stdout || "").split(/\r?\n/).filter(l => l.trim());
  // The input is the last prompt line down; without one, the bottom of the screen.
  let at = -1;
  screen.forEach((l, i) => { if (/^\s*[❯>]\s/.test(l)) at = i; });
  const input = (at >= 0 ? screen.slice(at) : screen.slice(-12)).join("\n").toLowerCase();
  const tail = text.trim().split("\n").pop().trim().slice(0, 24).toLowerCase();
  if (!/\[Pasted text/i.test(input) && !(tail && input.includes(tail))) return "not in its input";
  await hc(["keys", address, "enter"]);
  for (let i = 0; i < 8; i++) { await cx.sleep(500); if (going(f = await facts())) return "started after enter"; }
  return "still not started after enter";
}

function ago(iso) {
  const m = Math.max(0, (Date.now() - Date.parse(iso)) / 60000);
  return m < 60 ? `${Math.round(m)}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
}

export default class Jira extends View {
  init(_props, cx) {
    const p = props();
    // An issue dialog and a PR dialog both need it: a PR dialog's link bar opens linked issues in place.
    // State can't be made during render, so it's made here.
    if (p?.pr || p?.issue) this.commentBox = TextareaState.new({ placeholder: "Add a comment…", rows: 3 });
    if (p?.pr) {
      this.prRef = p.pr; this.overlay = p.overlay; this.linkInit("pr");
      if (!checking()) this.loadPR(cx);
      return;
    }
    if (p?.ghSettings) {
      this.ghSettingsMode = true; this.overlay = p.overlay;
      this.ghSettingsInit(cx, p.tab);
      return;
    }
    if (p?.send) {
      this.sendIssue = p.send; this.overlay = p.overlay;
      this.agent = defaultAgent() || liveAgents()[0]?.name || ""; this.agentMenu = false; this.makeDefault = false;
      if (!checking()) cx.spawn(async cx => { await loadAgentNames(); this.agent = agentName(this.agent); cx.notify(); });
      this.prompt = TextareaState.new({ placeholder: "What should the agent do with it? (optional)", rows: 6 });
      // Enter sends (dropping the newline the textarea just typed); Shift+Enter keeps its newline.
      this.prompt.on("submit", (e, cx) => {
        console.log(`jira send: submit shift=${!!e?.shift} secondary=${!!e?.secondary}`);
        if (e?.shift) return;
        const v = this.prompt.value(), at = this.prompt.selected_range().start;
        if (v[at - 1] === "\n") this.prompt.set_value(v.slice(0, at - 1) + v.slice(at));
        this.doSend(cx);
      });
      if (!checking()) cx.spawn(async cx => { for (;;) { const c = await nextCommand(); if (c === "do-send") this.doSend(cx); else if (c.startsWith("agent-")) { this.agent = c.slice(6); cx.notify(); } } });
      return;
    }
    if (p?.issue) {
      // This copy is the details dialog for one issue.
      this.detailKey = p.issue; this.overlay = p.overlay; this.site = p.site; this.linkInit("issue");
      if (!checking()) this.loadDetail(cx);
      return;
    }
    // A tab opened with "Open as tab" (props {board: true}): the Jira board at full width, no toolbar strip.
    this.boardTab = !!p?.board;
    // A tool pane (props {pane: true, tool}): Jira's list or GitHub's, at the pane's width, no toolbar strip.
    this.paneTool = p?.pane ? (p.tool === "github" ? "github" : "jira") : null;
    this.view = tabOrder("jira.tabs.order", JIRA_VIEWS)[0]; this.issues = []; this.error = null; this.loading = false; this.query = "";
    this.input = InputState.new({ placeholder: "ABC-123, text, or JQL…" });
    this.filterName = InputState.new({ placeholder: "Name (optional)" });
    this.filterName.on("submit", (_e, cx) => this.saveFilter(cx));
    this.input.on("submit", (_e, cx) => {
      // Enter with the suggestions open takes the highlighted one; the key handler may have taken it already.
      if (this.sugg?.items.length) { this.takeSuggestion(cx); return; }
      if (Date.now() - (this.tookAt || 0) < 250) return;
      this.sugg = null; this.query = this.input.value().trim(); this.load(cx);
    });
    this.input.on("change", (_e, cx) => {
      const v = this.input.value().trim();
      this.hasText = !!v; this.jqlErr = null;
      if (!v && this.query) { this.query = ""; this.load(cx); }
      this.suggest();
      cx.notify();
    });
    this.input.on("focus", (_e, cx) => { this.suggest(); cx.notify(); });
    // A click on a suggestion lands after the blur, so the list goes a moment later.
    this.input.on("blur", (_e, cx) => cx.timer.after(200, cx => { this.sugg = null; cx.notify(); }));
    try { this.tool = this.paneTool || localStorage.getItem("jira.tool") || "jira"; } catch { this.tool = "jira"; }
    this.ghInit(cx);
    if (checking()) return;
    loadAgentNames(cx);  // finds out whether peerlink is installed, for its toolbar button
    // voiceHost.sleep times postVoice's wait (herdr-app has no setTimeout), on this loop's lasting async context.
    cx.spawn(async cx => { voiceHost.sleep = ms => cx.sleep(ms); for (;;) { const c = await nextCommand(); if (c === "toggle") this.toggle(); else if (c === "filter") this.menu = !this.menu; else if (c === "saved-filters") { this.fmenu = !this.fmenu; this.menu = false; } else if (c.startsWith("send-")) { const i = this.issues.find(x => x.key === c.slice(5)); if (i) this.openSend(i); } else if (c.startsWith("show-")) this.showDetail(c.slice(5)); else if (c.startsWith("pr-")) { const m = c.slice(3).match(/^(.+)#(\d+)$/); if (m) this.openPR(m[1], Number(m[2])); } else if (c.startsWith("prsend-")) { const pr = (this.prs || []).find(x => `${x.repository.nameWithOwner}#${x.number}` === c.slice(7)); if (pr) this.sendPR(pr); } else if (c === "gh-settings") this.openGhSettings(); else if ((c === "voice-toggle" || c === "voice-cancel" || c === "voice-listen") && !this.paneTool && !this.boardTab) this.voiceCommand(c); else if ((c === "tool-github" || c === "tool-jira" || (c === "tool-git" && enabled("git"))) && !this.paneTool && !this.boardTab) this.setTool(c.slice(5)); cx.notify(); } });
    this.load(cx);
    // Polls only while the window shows; a tick soon after it comes back catches up.
    // The layout's board behind the Terminal | Board switch polls only while it is the one shown.
    // The toolbar's copy carries open tool panes along to the tab you switch to (toolsFollow).
    if (!this.paneTool && !this.boardTab && !checking()) cx.timer.every(500, () => this.follow());
    if (!this.paneTool && !this.boardTab && !checking()) this.voiceInit(cx);
    if (!this.paneTool && !this.boardTab && !checking()) this.webhooksInit(cx);
    cx.timer.every(15000, cx => { if (shown() && !this.boardHidden() && Date.now() - (this.loadedAt || 0) >= 120000) this.load(cx); });
  }

  // Webhooks (webhooks.js, set in Work settings › Webhooks): the toolbar's copy alone calls them, hidden window or not.
  webhooksInit(cx) {
    const send = hookSender({ fetch, after: (ms, fn) => cx.timer.after(ms, fn), log: line => console.log(line) });
    let state = null;
    cx.timer.every(HOOK_MS, () => {
      const r = hookLook(state, webhookCfg(shared("webhooks")), blockedCount(terminals()), Date.now());
      state = r.state;
      if (r.call || r.drop) send(r.call);
    });
  }

  // True for the board block in the layout's "view" stack while the terminals show.
  boardHidden() {
    if (!this.boardTab) return false;
    const view = findNode(layout(), "view");
    return !!view && view.active !== "board" && (view.children || []).some(c => c.id === "board" && c.content?.mod === "work");
  }

  jql() {
    const q = this.query;
    if (!q) return viewJql(this.view);
    const [, body, order] = q.match(/^([\s\S]*?)\s*(\border by\b[\s\S]*)?$/i);
    const where = isJql(q) ? `(${body})` : `text ~ "${body.replace(/["\\]/g, "\\$&")}"`;
    const scope = searchScope(this.view) ? `${searchScope(this.view)} AND ` : "";
    return `${scope}${where} ${order || "ORDER BY priority DESC, created DESC"}`;
  }

  load(cx) {
    if (!enabled("jira")) return;
    // Only the newest request may fill the list: an older, slower answer is for a tab or search already left.
    const seq = this.loadSeq = (this.loadSeq || 0) + 1, jql = this.jql(), query = this.query;
    this.loadedAt = Date.now();
    cx.spawn(async cx => {
      const stale = () => seq !== this.loadSeq;
      const clear = error => { this.issues = []; this.more = false; this.warn = null; this.error = error; };
      // A refresh of the list already showing keeps it when Jira can't be reached; a new search shows the error.
      const fail = msg => { if (jql === this.shownJql && this.issues.length) this.warn = msg; else clear(msg); };
      this.loading = true; cx.notify();
      try {
        const key = /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(query) ? query.toUpperCase() : null;
        let found, more = false;
        try {
          if (key) found = [await timed(cx, getIssue(key, fields()))];
          else ({ issues: found, more } = await timed(cx, search(jql, fields(), jiraMax()), 60000));
        } catch (e) {
          if (stale()) return;
          const m = String(e?.message || e);
          if (m === NO_TWG || m === NO_LOGIN) clear(m);
          else if (query && isJqlError(m)) { clear(null); this.jqlErr = jqlError(m); }
          else fail(why(e));
          return;
        }
        if (stale()) return;
        this.site = siteOf(found[0]) || this.site;
        const max = jiraMax();
        this.issues = found.slice(0, max).sort(byPriority); this.more = more; this.shownJql = jql;
        this.error = null; this.warn = null; this.jqlErr = null; this.at = new Date();
        // Values for the JQL suggestions: the issues seen lately, kept through an empty or failed search.
        if (found.length) this.seen = [...found, ...(this.seen || [])].slice(0, 500);
      } catch (e) {
        if (!stale()) fail(String(e?.message || e));
      } finally {
        if (!stale()) this.loading = false;
        cx.notify();
      }
    });
  }

  openSend(issue) {
    const f = issue.fields || {};
    this.openSendItem({ key: issue.key, summary: f.summary || "", icon: typeIcon(f.issuetype), tint: false, line: ticketLine(issue, this.site) });
  }

  openSendItem(item) {
    openOverlay({ mod: "work", props: { send: item }, kind: "dialog", width: 540, height: 470 });
  }

  doSend(cx) {
    this.stopDictation();
    sendLog(`click send ${this.sendIssue?.key} agent=${this.agent}`);
    const target = liveAgents().find(a => a.name.toLowerCase() === this.agent.toLowerCase());
    if (!target) { this.sendError = `${this.agent} isn't running. Pick another agent.`; cx.notify(); return; }
    const extra = this.prompt.value().trim();
    const text = this.sendIssue.line + (extra ? `\n\n${extra}` : "");
    if (this.makeDefault) setShared("jira.send", { agent: target.name });
    this.sending = true; this.sendError = null; cx.notify();
    cx.spawn(async cx => {
      try {
        const r = await hc(["send", "--json", target.address, text]);
        sendLog(`send ${this.sendIssue.key} -> ${target.name} (${target.address}) code=${r.code} out=${(r.stdout || "").trim()} err=${(r.stderr || "").trim()}`);
        if (r.code !== 0) { this.sendError = (r.stderr || r.stdout || "Send failed").trim(); return; }
        let out = {};
        try { out = JSON.parse(r.stdout || "{}"); } catch {}
        if (out.started === false) {
          const how = await submitIfStuck(cx, target.address, text, out.turn);
          sendLog(`send ${this.sendIssue.key}: not started, ${how}`);
          if (how !== "started" && how !== "started after enter") {
            this.sendError = how === "blocked"
              ? `${target.name} is waiting on a question in its pane. Answer it there, then send again.`
              : `Typed into ${target.name}, but it didn't start on it. Check its pane before sending again.`;
            return;
          }
        }
        notify({ title: `Sent ${this.sendIssue.key} to ${target.name}`, body: extra || this.sendIssue.summary || "", level: "info", timeout: 4000 });
        closeOverlay(this.overlay);
      } catch (e) {
        sendLog(`send ${this.sendIssue.key} threw: ${e?.stack || e}`);
        this.sendError = `Send failed: ${e?.message || e}`;
      } finally {
        this.sending = false; cx.notify();
      }
    });
  }

  renderSend() {
    const t = theme(), i = this.sendIssue, agents = liveAgents();
    const cur = agents.find(a => a.name.toLowerCase() === this.agent.toLowerCase());
    const label = text => div().pt(14).pb(6).text_size(11).font_semibold().text_color(t.dim).child(text);
    const picker = h_flex().id("a-pick").h(34).px(10).gap(8).items_center().rounded(7).border(1)
      .border_color(this.agentMenu ? t.accent : t.input).bg(t.background).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => { this.agentMenu = !this.agentMenu; cx.notify(); })
      .child(avatar(this.agent, 22))
      .child(div().flex_1().text_size(12.5).child(this.agent))
      .child(div().text_size(11).text_color(cur ? t.dim : t.blocked).child(cur ? cur.status || "" : "not running"))
      .child(div().text_size(10).text_color(t.dim).child(this.agentMenu ? "▴" : "▾"));
    const menu = v_flex().mt(4).p(4).rounded(8).border(1).border_color(t.border).bg(t.popover)
      .children(agents.map(a => {
        const sel = a.name.toLowerCase() === this.agent.toLowerCase();
        return h_flex().id(`a-${a.name}`).px(8).py(6).gap(8).items_center().rounded(5)
          .when(sel, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { this.agent = a.name; this.agentMenu = false; this.makeDefault = false; this.sendError = null; cx.notify(); })
          .child(avatar(a.name, 20))
          .child(div().flex_1().text_size(12.5).child(a.name))
          .child(div().text_size(11).text_color(t.dim).child(a.status || ""))
          .child(div().w(14).text_size(12).text_color(t.accent).child(sel ? "✓" : ""));
      }));
    return v_flex().size_full().bg(t.popover).text_color(t.foreground)
      .child(h_flex().px(18).h(48).flex_none().gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().text_size(13.5).font_semibold().child("Send to agent"))
        .child(div().flex_1())
        .child(this.icon("x-close", "✕", () => { this.stopDictation(); closeOverlay(this.overlay); }, { size: 14 })))
      .child(v_flex().id("x-body").flex_1().overflow_y_scrollbar().px(18).pb(14)
        .child(h_flex().mt(14).p(10).gap(8).items_center().rounded(8).bg(t.surface).border(1).border_color(t.border)
          .child(i.tint ? svg(i.icon).w(16).h(16).flex_none().text_color(t.foreground) : image(i.icon).w(16).h(16).flex_none())
          .child(div().text_size(12.5).font_semibold().text_color(t.accent).child(i.key))
          .child(div().flex_1().text_size(12.5).truncate().child(i.summary || "")))
        .child(label("AGENT"))
        .child(picker)
        .when(this.agentMenu, el => el.child(menu))
        .child((() => {
          const isDefault = this.agent.toLowerCase() === defaultAgent().toLowerCase();
          const on = isDefault || this.makeDefault;
          return h_flex().id("x-default").pt(8).gap(8).items_center()
            .when(!isDefault, el => el.on_click((_e, cx) => { this.makeDefault = !this.makeDefault; cx.notify(); }))
            .child(div().w(14).h(14).flex_none().rounded(3).border(1).border_color(on ? t.accent : t.input)
              .when(on, el => el.bg(t.accent)).flex().items_center().justify_center()
              .text_size(10).text_color(t.accent_foreground).child(on ? "✓" : ""))
            .child(div().text_size(12).text_color(isDefault ? t.dim : t.foreground)
              .child(isDefault ? `${this.agent} is your default agent` : `Make ${this.agent} my default agent`));
        })())
        .child(label("PROMPT"))
        .child(div().p(8).rounded(7).border(1).border_color(t.input).bg(t.background)
          .child(Textarea.new(this.prompt).w_full().text_size(12.5).text_color(t.foreground)))
        .child(div().pt(8).text_size(11).text_color(t.dim).child(i.tint ? "The agent gets the repo, PR number, author, title, review and check state and link, then your prompt."
          : "The agent gets the ticket key, type, status, priority, summary and link, then your prompt."))
        .when(!!this.sendError, el => el.child(div().pt(8).text_size(12).text_color(t.blocked).child(this.sendError))))
      .child(h_flex().px(18).h(56).flex_none().gap(8).items_center().border_t(1).border_color(t.border)
        .child(this.micBtn("send", this.prompt))
        .child(div().flex_1())
        .child(this.action("x-cancel", "Cancel", () => { this.stopDictation(); closeOverlay(this.overlay); }, false))
        .child(this.action("x-send", `➤ Send to ${this.agent}`, cx => this.doSend(cx), true)));
  }

  // ---- ticket <-> PR link bar, shared by the issue and PR dialogs ----
  linkInit(view) {
    this.linkView = view; this.linkOn = linkCfg().on; this.links = []; this.linkBusy = 0;
    this.issueCache = new Map(); this.prCache = new Map(); this.linked = new Set();
  }
  addLinks(list) {
    for (const l of list) if (!this.links.some(x => x.id === l.id)) this.links.push(l);
    this.links.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "issue" ? -1 : 1));
  }
  prLink(p) {
    const repo = p.repository.nameWithOwner;
    return { id: `pr:${repo}#${p.number}`, kind: "pr", repo, number: p.number, label: `${repo.split("/")[1]}#${p.number}`, color: prColor(p) };
  }
  // Finds the PRs that name this ticket (once per key).
  linkIssue(key, cx) {
    if (!this.linkOn || checking() || this.linked.has(key)) return;
    this.linked.add(key); this.addLinks([{ id: `issue:${key}`, kind: "issue", key, label: key }]);
    this.linkBusy++;
    cx.spawn(async cx => {
      try { this.addLinks((await prsForKey(key)).map(p => this.prLink(p))); } catch {}
      this.linkBusy--; cx.notify();
    });
  }
  // Finds the tickets a PR names, keeps only keys Jira knows, then their other PRs.
  linkPR(pr, cx) {
    if (!this.linkOn || checking()) return;
    this.addLinks([this.prLink(pr)]);
    const keys = ticketKeys(pr, linkCfg().keys).filter(k => !this.linked.has(k));
    if (!keys.length) return;
    this.linkBusy++;
    cx.spawn(async cx => {
      try {
        for (const k of keys) {
          const i = await timed(cx, getIssue(k, "summary")).catch(() => null);
          if (i) { this.site ||= siteOf(i); this.linkIssue(k, cx); }
        }
      } catch {}
      this.linkBusy--; cx.notify();
    });
  }
  selectLink(l, cx) {
    if (l.kind === "issue") {
      if (this.detailKey !== l.key) this.commentBox?.set_value("");
      this.linkView = "issue"; this.detailKey = l.key; this.detailError = null; this.detail = this.issueCache.get(l.key) || null;
      if (!this.detail) this.loadDetail(cx);
    } else {
      this.linkView = "pr"; this.prRef = { repo: l.repo, number: l.number }; this.prError = null; this.pr = this.prCache.get(`${l.repo}#${l.number}`) || null;
      if (!this.pr) this.loadPR(cx);
    }
    cx.notify();
  }
  linkBar() {
    if (!this.linkOn) return div();
    const t = theme(), cur = this.linkView === "pr" ? `pr:${this.prRef?.repo}#${this.prRef?.number}` : `issue:${this.detailKey}`;
    const bar = h_flex().px(14).h(36).flex_none().gap(4).items_center().border_b(1).border_color(t.border).bg(t.surface);
    if (this.links.length < 2) return bar.child(div().px(4).text_size(11.5).text_color(t.dim).child(this.linkBusy || !this.links.length ? "Finding linked tickets and PRs…"
      : this.linkView === "pr" ? "No Jira ticket named in this PR's title or branch" : "No PR names this ticket"));
    return bar.children(this.links.map(l => {
      const on = l.id === cur;
      return h_flex().id(`lk-${l.id}`).px(9).h(26).gap(6).items_center().rounded(6).when(on, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => this.selectLink(l, cx))
        .child(l.kind === "issue" ? image("mods/work/icons/jira.svg").w(13).h(13) : svg(GH_ICON).w(13).h(13).text_color(t.foreground))
        .child(div().text_size(12).font_semibold().text_color(on ? t.foreground : t.muted).child(l.label))
        .when(!!l.color, el => el.child(div().w(7).h(7).rounded(4).bg(l.color)));
    })).when(this.linkBusy > 0, el => el.child(div().pl(6).text_size(11).text_color(t.dim).child("…")));
  }

  showDetail(key) {
    openOverlay({ mod: "work", props: { issue: key, site: this.site }, kind: "dialog", width: 1000, height: 760 });
  }

  loadDetail(cx) {
    // The issue asked for: another may be picked from the link bar before this one answers.
    const key = this.detailKey, current = () => this.detailKey === key;
    cx.spawn(async cx => {
      try {
        const f = `summary,status,assignee,reporter,priority,issuetype,created,updated,description,labels,parent,comment,${sprintField()}`;
        let body;
        try { body = await timed(cx, getIssue(key, f, true), 30000); }
        catch (e) { if (current()) this.detailError = why(e); return; }
        this.site = siteOf(body) || this.site;
        // Subtasks and an epic's child issues both have this issue as parent.
        const kids = await timed(cx, search(`parent = ${key} ORDER BY created ASC`, "summary,status,priority,issuetype,assignee", 100)).catch(() => ({}));
        body.children = kids.issues || [];
        this.issueCache?.set(key, body);
        if (!current()) return;
        this.detail = body;
        this.linkIssue(key, cx);
      } catch (e) {
        if (current()) this.detailError = String(e?.message || e);
      } finally {
        cx.notify();
      }
    });
  }

  // ---- writes from the issue dialog, as the twg login's user ----
  openStatusMenu(cx) {
    this.statusMenu = !this.statusMenu; this.writeError = null;
    if (!this.statusMenu) { cx.notify(); return; }
    this.transitions = null; cx.notify();
    cx.spawn(async cx => {
      try { this.transitions = await timed(cx, jiraTransitions(this.detailKey)); }
      catch (e) { this.writeError = why(e); this.statusMenu = false; }
      cx.notify();
    });
  }
  doTransition(tr, cx) {
    this.busyWrite = true; cx.notify();
    cx.spawn(async cx => {
      try { await timed(cx, jiraTransition(this.detailKey, tr.id), WRITE_WAIT); this.statusMenu = false; this.loadDetail(cx); }
      catch (e) { this.writeError = whyWrite(e); this.statusMenu = false; this.loadDetail(cx); }
      this.busyWrite = false; cx.notify();
    });
  }
  postComment(cx) {
    const text = this.commentBox.value().trim();
    if (!text || this.busyWrite) return;
    this.stopDictation();
    this.busyWrite = true; this.writeError = null; cx.notify();
    cx.spawn(async cx => {
      try { await timed(cx, jiraComment(this.detailKey, text), WRITE_WAIT); this.commentBox.set_value(""); this.loadDetail(cx); }
      catch (e) { this.writeError = whyWrite(e); this.loadDetail(cx); }
      this.busyWrite = false; cx.notify();
    });
  }

  renderDetail() {
    const t = theme(), d = this.detail, f = d?.fields || {}, rf = d?.renderedFields || {};
    const browse = () => this.site && openUrl(`${this.site}/browse/${this.detailKey}`);
    const link = url => openUrl(url.startsWith("/") && this.site ? this.site + url : url);
    const head = h_flex().px(18).h(48).flex_none().gap(8).items_center().border_b(1).border_color(t.border)
      .when(!!d, el => el.child(image(typeIcon(f.issuetype)).w(16).h(16).flex_none())
        .child(div().text_size(12).text_color(t.muted).child(f.issuetype?.name || ""))
        .child(div().text_size(12).text_color(t.dim).child("/")))
      .child(div().id("d-key").text_size(12.5).font_semibold().text_color(t.accent).hover(s => s.underline())
        .on_click(browse).child(this.detailKey))
      .child(div().flex_1())
      .when(!!d, el => el.child(this.action("d-send", "➤ Send to agent", () => this.openSend(d), true)))
      .child(this.action("d-open", "Open in Jira ↗", browse, false))
      .child(this.icon("d-close", "✕", () => { this.stopDictation(); closeOverlay(this.overlay); }, { size: 14 }));
    if (!d) {
      return v_flex().size_full().bg(t.popover).text_color(t.foreground).child(head).child(this.linkBar())
        .child(div().p(18).text_size(12.5).text_color(this.detailError ? t.blocked : t.dim).child(this.detailError || "Loading…"));
    }
    const fmt = iso => iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "—";
    const sprint = sprints(f).map(s => s.name).pop();
    const color = this.statusColor(f.status?.statusCategory?.key, f.status?.name);
    const label = text => div().pb(5).text_size(10.5).font_semibold().text_color(t.dim).child(text.toUpperCase());
    const person = (p, size = 22) => h_flex().gap(8).items_center()
      .child(avatar(p?.displayName, size))
      .child(div().text_size(12.5).truncate().child(p?.displayName || "Unassigned"));
    const field = (k, v) => v_flex().pb(14).child(label(k)).child(typeof v === "string" ? div().text_size(12.5).child(v) : v);
    const side = v_flex().w(250).flex_none().p(18).border_l(1).border_color(t.border).bg(t.surface)
      .child(field("Status", v_flex().gap(4)
        .child(h_flex().child(h_flex().id("d-status").gap(6).items_center().px(10).py(4).rounded(6).bg(t.raised)
          .border(1).border_color(this.statusMenu ? t.accent : t.raised).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.openStatusMenu(cx))
          .child(div().w(8).h(8).rounded(4).bg(color)).child(div().text_size(12).font_semibold().child(f.status?.name || ""))
          .child(div().text_size(10).text_color(t.dim).child(this.statusMenu ? "▴" : "▾"))))
        .when(!!this.statusMenu, el => el.child(v_flex().p(4).rounded(8).border(1).border_color(t.border).bg(t.popover)
          .children(this.transitions == null ? [div().px(8).py(5).text_size(12).text_color(t.dim).child("Loading…")]
            : this.transitions.map(tr => h_flex().id(`tr-${tr.id}`).px(8).py(5).gap(8).items_center().rounded(5).hover(s => s.bg(t.hover))
              .on_click((_e, cx) => this.doTransition(tr, cx))
              .child(div().w(8).h(8).flex_none().rounded(4).bg(this.statusColor(tr.to?.statusCategory?.key, tr.to?.name)))
              .child(div().flex_1().text_size(12).child(tr.to?.name || tr.name))
              .when(tr.name !== tr.to?.name, el => el.child(div().text_size(10.5).text_color(t.dim).child(tr.name)))))))))
      .child(field("Assignee", person(f.assignee)))
      .child(field("Reporter", person(f.reporter)))
      .child(field("Priority", f.priority?.name ? h_flex().child(prioPill(f.priority.name, 12)) : "—"))
      .child(field("Sprint", sprint || "—"))
      .when(!!f.parent, el => el.child(field("Parent", h_flex().id("d-parent").gap(6).items_center().hover(s => s.underline())
        .on_click(() => this.site && openUrl(`${this.site}/browse/${f.parent.key}`))
        .child(image(typeIcon(f.parent.fields?.issuetype)).w(14).h(14).flex_none())
        .child(div().text_size(12).text_color(t.accent).child(f.parent.key))
        .child(div().text_size(12).truncate().child(f.parent.fields?.summary || "")))))
      .when((f.labels || []).length > 0, el => el.child(field("Labels", h_flex().flex_wrap().gap(4).children(f.labels.map(l =>
        div().px(7).py(1).rounded(4).bg(t.raised).text_size(11).child(l))))))
      .child(div().h(1).my(6).bg(t.border))
      .child(field("Created", fmt(f.created)))
      .child(field("Updated", `${fmt(f.updated)} · ${ago(f.updated)} ago`));
    const comments = (f.comment?.comments || []).map((c, i) => ({ ...c, html: rf.comment?.comments?.[i]?.body })).reverse().slice(0, 10);
    const heading = text => div().pt(22).pb(10).text_size(13).font_semibold().child(text);
    const main = v_flex().id("d-main").flex_1().min_w(0).overflow_y_scrollbar().px(24).pb(24)
      .child(div().pt(18).text_size(19).font_semibold().line_height(1.3).child(f.summary || ""))
      .child(heading("Description"))
      .child(rf.description
        ? TextView.html("d-desc", rf.description).text_size(13).selectable(true).on_link_click(link)
        : div().text_size(12.5).text_color(t.dim).child("No description."))
      .when((d.children || []).length > 0, el => el.child(heading(`${f.issuetype?.subtask === false && f.issuetype?.hierarchyLevel > 0 ? "Child issues" : "Subtasks"} · ${d.children.length}`))
        .child(v_flex().rounded(8).border(1).border_color(t.border).children(d.children.map((k, i) => {
          const kf = k.fields || {}, done = kf.status?.statusCategory?.key === "done";
          return h_flex().id(`d-sub-${k.key}`).px(10).py(7).gap(8).items_center().when(i > 0, el => el.border_t(1).border_color(t.border))
            .hover(s => s.bg(t.hover)).on_click((_e, cx) => this.selectLink({ kind: "issue", key: k.key }, cx))
            .child(image(typeIcon(kf.issuetype)).w(14).h(14).flex_none())
            .child(div().flex_none().text_size(12).font_semibold().text_color(t.accent).when(done, el => el.line_through()).child(k.key))
            .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(done ? t.dim : t.foreground).child(kf.summary || ""))
            .when(!!kf.priority?.name, el => el.child(prioPill(kf.priority.name)))
            .child(h_flex().flex_none().gap(5).items_center().px(7).py(1).rounded(4).bg(t.raised)
              .child(div().w(7).h(7).rounded(4).bg(this.statusColor(kf.status?.statusCategory?.key, kf.status?.name)))
              .child(div().text_size(11).child(kf.status?.name || "")))
            .child(avatar(kf.assignee?.displayName, 18));
        }))))
      .child(heading(`Comments · ${f.comment?.total ?? comments.length}`))
      .when(!!this.writeError, el => el.child(div().mb(10).p(10).rounded(8).border(1).border_color(t.blocked).text_size(12).text_color(t.blocked).child(this.writeError)))
      .child(v_flex().pb(16).gap(8)
        .child(div().p(8).rounded(8).border(1).border_color(t.input).bg(t.background)
          .child(Textarea.new(this.commentBox).w_full().text_size(12.5).text_color(t.foreground)))
        .child(h_flex().gap(8).items_center()
          .child(this.micBtn("comment", this.commentBox))
          .child(div().flex_1())
          .child(this.action("d-comment", this.busyWrite ? "Saving…" : "Comment", cx => this.postComment(cx), true))))
      .children(comments.length ? comments.map((c, i) => h_flex().items_start().gap(10).pb(14)
        .child(div().pt(2).child(avatar(c.author?.displayName, 28)))
        .child(v_flex().flex_1().min_w(0).gap(4)
          .child(h_flex().gap(8).items_center()
            .child(div().text_size(12.5).font_semibold().child(c.author?.displayName || ""))
            .child(div().text_size(11).text_color(t.dim).child(`${ago(c.created)} ago`)))
          .child(div().p(10).rounded(8).bg(t.surface).border(1).border_color(t.border)
            .child(TextView.html(`d-c-${i}`, c.html || "").text_size(12.5).selectable(true).on_link_click(link)))))
        : [div().text_size(12.5).text_color(t.dim).child("No comments yet.")]);
    return v_flex().size_full().bg(t.popover).text_color(t.foreground).child(head).child(this.linkBar())
      .child(h_flex().flex_1().min_h(0).items_stretch().child(main).child(side));
  }

  // The tool panes open in the tab shown, kept as you look at it; when another tab is shown, they close in the
  // last one and open in this one (one that's there already is kept).
  follow() {
    if (!toolsFollow()) { this.followTab = null; this.walk = null; return; }
    // A new pane takes the keyboard: once it has sized and named itself, the pane you switched to gets it back.
    if (this.refocus && Date.now() >= this.refocus.at) { run("pane.focus", { pane: this.refocus.pane }); this.refocus = null; }
    const tab = focused()?.tab;
    if (!tab) return;
    const here = () => panes().find(p => p.tab === tab && p.focused)?.pane;
    // Finding the tab's right edge: a step right each tick until focus stops moving, then the panes open there, the
    // full height of that column, at the width they had.
    if (this.walk) {
      if (this.walk.tab !== tab) this.walk = null;
      else {
        const cur = here();
        if (cur && cur !== this.walk.last && this.walk.n < 8) { this.walk.last = cur; this.walk.n++; run("pane.go", { direction: "right" }); return; }
        const { tools, home } = this.walk;
        this.walk = null;
        for (const tool of tools) if (!toolPane(tool)) openToolPane(tool, cur);
        if (home) this.refocus = { pane: home, at: Date.now() + 900 };
        return;
      }
    }
    if (tab === this.followTab) { this.followOpen = ["git", "jira", "github"].filter(t => toolPane(t)); return; }
    const from = this.followTab, carry = this.followOpen || [];
    this.followTab = tab;
    if (!from || !carry.length) return;
    for (const tool of carry) {
      const old = panes().find(p => p.tab === from && (tool === "git" ? p.mod === "git" : p.mod === "work" && p.name === PANE_NAMES[tool]));
      if (old) run("pane.close", { pane: old.pane });
    }
    const tools = carry.filter(t => !toolPane(t));
    if (!tools.length) return;
    const home = here();
    this.walk = { tab, tools, home, last: null, n: 0 };
  }

  collapsed() { return !this.boardTab && !this.paneTool && (this.size?.width ?? 999) < 90; }

  // A tool pane sizes itself once to the width asked for, then keeps the width it has for the next one.
  paneSize(size, cx) {
    const p = props();
    if (!this.paneTool || checking()) return;
    const w = size.width / (Number(settings()?.zoom) || 1);
    if (p?.dock && !this.docked) {
      this.docked = true;
      let done = false;
      try { done = !!localStorage.getItem(`dock.${p.dock.id}`); localStorage.setItem(`dock.${p.dock.id}`, "1"); } catch {}
      // Just made, it has the keyboard. Its name is how the toolbar finds it again.
      const me = panes().find(x => x.focused && x.mod === "work");
      if (!done && me && !me.name) run("pane.rename", { pane: me.pane, name: PANE_NAMES[this.paneTool] });
      // Docked on the right: its left border moves right to narrow it, left to widen it, to the width asked for.
      if (!done && me && Math.abs(w - p.dock.width) > 4) { const d = w - p.dock.width; run("pane.resize", { direction: d > 0 ? "right" : "left", pane: me.pane, px: Math.round(Math.abs(d)) }); return; }
    }
    this.widthTimer?.cancel();
    this.widthTimer = cx.timer.after(600, () => { if (Math.abs((Number(shared("work.pane.width")) || 0) - w) > 4) setShared("work.pane.width", Math.round(w)); });
  }

  toggle() {
    if (this.collapsed()) {
      let w = 340;
      try { w = Number(localStorage.getItem("jira.width")) || 340; } catch {}
      run("layout.resize", { id: "work-panel", px: w });
    } else {
      try { localStorage.setItem("jira.width", String(Math.round(this.size?.width || 340))); } catch {}
      run("layout.resize", { id: "work-panel", px: STRIP });
    }
  }

  icon(id, label, on, { size = 15, active = false, title } = {}) {
    const t = theme();
    return div().id(id).w(30).h(28).flex().items_center().justify_center().rounded(6).text_size(size)
      .text_color(active ? t.foreground : t.muted).when(active, el => el.bg(t.selected))
      .hover(s => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => on(cx)).child(label);
  }

  tab(id, label, on, active) {
    const t = theme();
    return div().id(id).px(9).py(3).rounded(6).text_size(12)
      .text_color(active ? t.foreground : t.muted).when(active, el => el.bg(t.selected))
      .hover(s => s.bg(t.hover)).on_click((_e, cx) => on(cx)).child(label);
  }

  // A row of view tabs the user can reorder: press one, release it over another to move it there.
  // The order is kept in shared state under `key`; the first tab is the view the panel opens on.
  tabRow(key, labels, isActive, pick) {
    const t = theme(), order = tabOrder(key, Object.keys(labels)), drag = this.tabDrag?.key === key ? this.tabDrag : null;
    return order.map(name => this.tab(`${key}-${name}`, labels[name], cx => pick(name, cx), isActive(name))
      .when(!!drag && drag.over === name && drag.name !== name, el => el.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => { this.tabDrag = { key, name, over: name }; cx.notify(); })
      .on_hover((on, cx) => { const d = this.tabDrag; if (on && d?.key === key && d.over !== name) { d.over = name; cx.notify(); } })
      .on_mouse_up("left", (_e, cx) => {
        const d = this.tabDrag; this.tabDrag = null;
        if (d?.key !== key || d.name === name) return;
        const next = order.filter(n => n !== d.name);
        next.splice(next.indexOf(name) + (order.indexOf(d.name) < order.indexOf(name) ? 1 : 0), 0, d.name);
        setShared(key, next); cx.notify();
      }));
  }

  // ---- dictation: ~/.herdr-jira/stt.py runs Chrome's Web Speech API in a small app window ----
  micBtn(id, box) {
    const t = theme(), on = this.dictating === id;
    return h_flex().id(`mic-${id}`).h(30).px(9).gap(6).items_center().rounded(7).border(1)
      .border_color(on ? "#e5484d" : t.input).when(on, el => el.bg("#e5484d26")).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => this.dictate(id, box, cx))
      .child(svg("mods/work/icons/mic.svg").w(14).h(14).text_color(on ? "#e5484d" : t.muted))
      .when(on, el => el.child(div().text_size(12).font_semibold().text_color("#e5484d").child("Listening… click to stop")));
  }
  dictate(id, box, cx) {
    const STT = "http://127.0.0.1:8766";
    if (this.dictating) { if (this.dictating === id) fetch(`${STT}/stop`, { method: "POST" }).catch(() => {}); return; }
    this.dictating = id; this.dictDiscard = false; this[id === "send" ? "sendError" : "writeError"] = null;
    const base = box.value(), sep = base && !/\s$/.test(base) ? " " : "";
    const put = text => { if (text) box.set_value(base + sep + text); };
    const poll = this.dictPoll = cx.timer.every(300, cx => { fetch(`${STT}/state`).then(r => r.json()).then(s => { put(s.text); cx.notify(); }).catch(() => {}); });
    cx.spawn(async cx => {
      let out;
      try {
        const r = await exec(onWindows() ? "python" : "python3", [`${DIR()}/stt.py`], { timeout: 610000 });
        try { out = JSON.parse(r.stdout.trim().split("\n").pop()); } catch { out = { error: (r.stderr || r.stdout || "dictation failed").trim().split("\n").pop() }; }
      } catch (e) { out = { error: String(e?.message || e) }; }
      poll.cancel();
      if (this.dictDiscard) {} else if (out.error) this[id === "send" ? "sendError" : "writeError"] = `Dictation: ${out.error}`; else put(out.text);
      this.dictating = null; cx.notify();
    });
    cx.notify();
  }

  // Sending, commenting or closing the dialog ends a running dictation; what's already in the box stays as is.
  stopDictation() {
    if (!this.dictating) return;
    this.dictDiscard = true; this.dictPoll?.cancel();
    exec(onWindows() ? "python" : "python3", [`${DIR()}/stt.py`, "stop"], { timeout: 5000 }).catch(() => {});
  }
  close() { this.stopDictation(); }

  action(id, label, on, primary) {
    const t = theme();
    return div().id(id).px(12).py(7).rounded(7).text_size(12.5).font_semibold()
      .when(primary, el => el.bg(t.solid).text_color(t.solid_foreground))
      .when(!primary, el => el.border(1).border_color(t.input).text_color(t.foreground))
      .hover(s => s.opacity(0.85)).on_click((_e, cx) => on(cx)).child(label);
  }

  // The git panel is its own layout block ("side-git", the git mod) just left of this one: picking
  // Git folds this panel to the toolbar and shows that block; picking Jira or GitHub hides it again.
  gitSide() { return findNode(layout(), "side-git"); }
  gitOpen() { const n = this.gitSide(); return !!n && !n.hidden; }

  // One width for every tool: the git block plus this toolbar opens as wide as the Jira and
  // GitHub panel ("jira.width"), and a drag of either is kept for the others.
  setTool(tool) {
    if (toolPanes() && !checking()) {
      // Panes: the panel stays folded to the toolbar; the tool's pane in this tab is reused, else one is made.
      if (!this.collapsed()) this.toggle();
      if (this.gitOpen()) this.hideGit();
      const open = toolPane(tool);
      if (open) run("pane.focus", { pane: open.pane }); else openToolPane(tool);
      return;
    }
    const wasGit = this.gitOpen();
    this.tool = tool;
    try { localStorage.setItem("jira.tool", tool); } catch {}
    if (tool === "git") {
      if (!this.collapsed()) this.toggle();
      let w = 340;
      try { w = Number(localStorage.getItem("jira.width")) || 340; } catch {}
      run("layout.resize", { id: "side-git", px: Math.max(300, w - STRIP) });
      run("layout.show", { id: "side-git" });
      return;
    }
    if (wasGit) this.hideGit();
    if (this.collapsed()) this.toggle();
  }

  hideGit() {
    const px = this.gitSide()?.size?.px;
    if (px) try { localStorage.setItem("jira.width", String(Math.round(px + STRIP))); } catch {}
    run("layout.hide", { id: "side-git" });
  }

  // The mic reads voice.json every 250 ms while Voice is on (the line counts down), every 3 s while it's off.
  voiceInit(cx) {
    this.voiceRaw = ""; this.voiceV = {}; this.voiceLineShown = null; this.voiceSource = "herdr";
    // Starts herdr voice's service if Voice is on and it isn't running (after a restart, or an upgrade of its code).
    runVoice(voiceHost, "herdr", ["ensure"], { quiet: true });
    this.voiceRead(cx);
    cx.timer.every(250, cx => {
      if (window() && window().visible === false) return;
      if (!this.voiceV.on && (this.voiceTick = (this.voiceTick || 0) + 1) % 12) return;
      this.voiceRead(cx);
    });
  }

  voiceRead(cx) {
    cx.spawn(async cx => {
      const picked = pickSource(await readOr(herdrStatePath(home(), onWindows())), await readOr(peerlinkStatePath(home())));
      const text = picked.source + picked.text;
      const last = this.voiceV.last, recent = Boolean(last && nowS() - (last.at || 0) < RESULT_S + 1);
      if (text === this.voiceRaw && !this.voiceV.pending && !recent) return;
      this.voiceRaw = text; this.voiceSource = picked.source; this.voiceV = { ...voiceParse(picked.text), source: picked.source };
      // The line block shows while there's something on it.
      const want = Boolean(voiceLine(this.voiceV, nowS()));
      if (want !== this.voiceLineShown) { this.voiceLineShown = want; run(want ? "layout.show" : "layout.hide", { id: VOICE_LINE }); }
      cx.notify();
    });
  }

  // A click (or work.voice-toggle) pauses or resumes the microphone, or drops what's waiting to be sent.
  voiceAct(what) { return runVoice(voiceHost, this.voiceSource, [what]); }

  voiceClick() {
    const c = voiceChip(this.voiceV, null);
    if (c.mode === "pending" || c.mode === "queued") this.voiceAct("cancel");
    else if (c.mode === "paused") this.voiceAct("resume");
    else if (["listening", "hearing", "starting", "error", "warn"].includes(c.mode)) this.voiceAct("pause");
    else this.voiceSettings();
  }

  // The Voice settings: the work settings' Voice tab, or peerlink's web UI for its own voice.
  voiceSettings() {
    if (checking()) return;
    if (this.voiceSource === PEERLINK) openPeerlink();
    else this.openGhSettings("voice");
  }

  voiceCommand(c) {
    if (c === "voice-cancel") this.voiceAct("cancel");
    else if (c === "voice-listen") this.voiceAct("listen");
    else this.voiceAct(this.voiceV.paused ? "resume" : "pause");
  }

  micButton() {
    const t = theme(), c = voiceChip(this.voiceV, focusTarget(focused(), panes()));
    const live = ["listening", "hearing", "pending", "queued"].includes(c.mode);
    // Red while the microphone is on, like a recording light (and for a problem, which the tooltip names).
    const color = live || c.mode === "error" || c.mode === "warn" ? t.blocked : t.muted;
    // A square button with the icon in its middle; while it listens, a dot sits under the icon.
    return v_flex().id("tb-voice").w(36).h(36).flex_none().gap(3).items_center().justify_center().rounded(8)
      .when(c.mode === "hearing", el => el.border(1).border_color(t.blocked))
      .hover(s => s.bg(t.hover)).tooltip(c.tip)
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.voiceSettings(); })
      .on_click(() => this.voiceClick())
      .child(svg(`mods/voice/icons/${c.icon}.svg`).w(18).h(18).text_color(color))
      // The dot: steady while it listens, pulsing while it hears you.
      .when(live, el => el.child(div().w(7).h(7).flex_none().rounded(4)
        .bg(t.blocked).when(c.pulse, d => d.loop("opacity", { from: 0.3, to: 1, period: 900 }))));
  }

  // Right-edge toolbar: each icon opens its tool; clicking the open tool's icon collapses to the toolbar.
  toolbar() {
    const t = theme(), open = !this.collapsed();
    // Git turned off in Settings › Look while its panel shows: close it.
    if (!enabled("git") && this.gitOpen() && !checking()) this.hideGit();
    const btn = (id, tool, icon, count, bad, loading) => {
      const asPane = toolPanes(), pane = asPane && !checking() ? toolPane(tool) : null;
      const active = asPane ? !!pane : tool === "git" ? this.gitOpen() : open && this.tool === tool;
      return v_flex().id(id).w(36).py(6).gap(3).items_center().rounded(8)
        .when(active, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (pane) run("pane.close", { pane: pane.pane });
          else if (active && tool === "git") this.hideGit();
          else if (active) this.toggle();
          else this.setTool(tool);
          cx.notify();
        })
        .child(icon)
        .child(div().min_w(22).px(4).rounded(5).bg(t.raised).flex().justify_center().text_size(10.5).font_semibold()
          .text_color(bad ? t.blocked : active ? t.foreground : t.muted).child(loading ? "…" : bad ? "!" : String(count)));
    };
    return v_flex().w(STRIP).flex_none().h_full().items_center().pt(8).gap(6).bg(t.chrome).border_l(1).border_color(t.border)
      .child(this.micButton())
      // A short line that stops short of the edges, between the mic and the tools.
      .child(div().w(20).h(1).flex_none().bg(t.muted).opacity(0.5))
      .when(enabled("jira"), el => el.child(btn("tb-jira", "jira", image("mods/work/icons/jira.svg").w(18).h(18), this.issues.length + (this.more ? "+" : ""), !!this.error, this.loading)))
      .when(enabled("github"), el => el.child(btn("tb-github", "github", svg(GH_ICON).w(18).h(18).text_color(t.foreground), (this.prs || []).length + (this.ghKind !== "issue" && (this.ghTotal || 0) > (this.prs || []).length ? "+" : ""), !!this.ghError && this.ghError !== "no-repos", this.ghLoading)))
      // The git panel's count is its changed files (the git mod publishes shared "git.changes").
      .when((!!this.gitSide() || toolPanes()) && enabled("git"), el => el.child(btn("tb-git", "git", svg("mods/work/icons/git.svg").w(18).h(18).text_color(t.foreground),
        shared("git.changes") ?? 0, false, false)))
      .child(div().flex_1())
      .child(this.icon("tb-refresh", "↻", cx => { this.load(cx); this.ghLoad(cx); }, { size: 16 }))
      .child(this.icon("tb-settings", "⚙", () => this.openGhSettings(), { size: 16 }))
      .when(hasPeerlink(), el => el.child(div().pb(8).child(v_flex().id("tb-peerlink").w(36).py(6).items_center().rounded(8).hover(s => s.bg(t.hover))
        .on_click(() => { if (!checking()) openPeerlink(); }).child(image("mods/work/icons/peerlink.svg").w(18).h(18)))));
  }

  // To Do grey, In Progress blue, In Review / QA purple, Done green.
  statusColor(cat, name = "") {
    if (/blocked/i.test(name)) return "#F87168";
    if (/needs more info/i.test(name)) return "#FEA362";
    if (/review|qa/i.test(name)) return "#9F8FEF";
    return cat === "done" ? "#4BCE97" : cat === "indeterminate" ? "#579DFF" : "#8993A4";
  }

  row(i) {
    const t = theme(), f = i.fields || {};
    const who = this.view !== "mine" ? f.assignee?.displayName || "Unassigned" : "";
    return h_flex().id(`i-${i.key}`).items_stretch().rounded(6).hover(s => s.bg(t.hover)).on_click(() => this.showDetail(i.key))
      .child(div().w(3).my(6).flex_none().rounded(2).bg(this.statusColor(f.status?.statusCategory?.key, f.status?.name)))
      .child(v_flex().flex_1().min_w(0).pl(9).pr(8).py(7).gap(3)
        .child(h_flex().gap(6).items_center().text_size(11)
          .child(image(typeIcon(f.issuetype)).w(14).h(14).flex_none())
          .child(div().text_color(t.muted).child(f.issuetype?.name || ""))
          .child(div().id(`k-${i.key}`).text_color(t.accent).font_semibold().hover(s => s.underline())
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); this.site && openUrl(`${this.site}/browse/${i.key}`); })
            .child(i.key))
          // Grouped by assignee or epic, the group header no longer says the status, so the row does.
          .when(this.groupBy() !== "status" && !!f.status?.name, el => el.child(h_flex().flex_none().gap(4).items_center()
            .px(6).rounded(4).bg(t.raised)
            .child(div().w(6).h(6).rounded(3).bg(this.statusColor(f.status.statusCategory?.key, f.status.name)))
            .child(div().text_size(10.5).text_color(t.muted).child(f.status.name))))
          .child(div().flex_1())
          .child(div().text_color(t.dim).text_size(10.5).child(f.updated ? ago(f.updated) : ""))
          .when(!!sprintOf(f), el => el.child(sprintChip(sprintOf(f), t)))
          .when(!!f.priority?.name, el => el.child(prioPill(f.priority.name)))
          .child(div().id(`send-${i.key}`).w(22).h(20).flex().items_center().justify_center().rounded(4).text_size(12)
            .text_color(t.dim).hover(s => s.bg(t.raised).text_color(t.accent))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); this.openSend(i); })
            .child("➤")))
        .child(div().text_size(12.5).line_height(1.35).text_color(t.foreground).child(f.summary || ""))
        .when(!!who, el => el.child(h_flex().gap(6).items_center().pt(1)
          .child(avatar(f.assignee?.displayName, 16))
          .child(div().text_size(10.5).text_color(t.muted).truncate().child(who)))));
  }

  picked() { try { return new Set(JSON.parse(localStorage.getItem("jira.statuses") || "[]")); } catch { return new Set(); } }

  pick(name, cx) {
    const s = this.picked();
    s.has(name) ? s.delete(name) : s.add(name);
    try { localStorage.setItem("jira.statuses", JSON.stringify([...s])); } catch {}
    cx.notify();
  }

  // JQL suggestions under the search box (see jql.js), from the fields Jira has and the values loaded here.
  suggest() {
    const text = this.input.value(), at = this.input.selected_range()?.end ?? text.length;
    const s = suggest(text, at, contextFrom(this.seen || this.issues, linkCfg().keys));
    const same = this.sugg && this.sugg.from === s.from && this.sugg.items.length === s.items.length;
    this.sugg = s.items.length ? s : null;
    if (!same) this.suggAt = 0;
    if (this.sugg) this.suggAt = Math.min(this.suggAt, s.items.length - 1);
  }
  takeSuggestion(cx, index = this.suggAt) {
    const s = this.sugg, item = s?.items[index];
    if (!item) return;
    const r = acceptSuggestion(this.input.value(), s, item);
    this.tookAt = Date.now();
    this.input.set_value(r.text);
    this.input.set_selected_range({ start: r.cursor, end: r.cursor });
    this.hasText = true; this.suggAt = 0; this.suggest(); cx.notify();
  }
  // Arrows move, Tab or Enter take, Esc closes. Keys the list doesn't use go on to the box.
  searchKey(e, cx) {
    const s = this.sugg, k = e.key;
    if (!s?.items.length) {
      if (k === "down" && this.input.value().trim()) { this.suggest(); cx.notify(); }
      return;
    }
    if (k === "down") this.suggAt = (this.suggAt + 1) % s.items.length;
    else if (k === "up") this.suggAt = (this.suggAt + s.items.length - 1) % s.items.length;
    else if (k === "tab" || k === "enter") { if (Date.now() - (this.tookAt || 0) >= 250) this.takeSuggestion(cx); }
    else if (k === "escape") this.sugg = null;
    else return;
    cx.stop_propagation();
    cx.notify();
  }
  suggestions() {
    const t = theme(), s = this.sugg, n = s.items.length, show = 8;
    const first = Math.max(0, Math.min(this.suggAt - show + 1, n - show));
    const color = { field: t.foreground, op: t.accent, value: t.done, fn: t.working, keyword: t.accent };
    const row = (item, i) => h_flex().id(`jq-${i}`).px(8).h(22).gap(8).items_center().rounded(4)
      .when(i === this.suggAt, el => el.bg(t.selected))
      .hover(st => st.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.takeSuggestion(cx, i); this.input.focus(); })
      .child(div().flex_none().font_family(settings().font_family).text_size(11.5).text_color(color[item.kind] || t.foreground).child(item.label))
      .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(item.detail || ""));
    return v_flex().mx(10).mb(6).p(3).rounded(6).border(1).border_color(t.border).bg(t.popover)
      .children(s.items.slice(first, first + show).map((item, j) => row(item, first + j)))
      .child(div().px(8).pt(2).text_size(10).text_color(t.dim).child(`${n > show ? `${this.suggAt + 1}/${n} · ` : ""}↑↓ move · Tab or Enter take · Esc close`));
  }
  // The "?" beside the search box: common queries, one click each.
  cheats() {
    const t = theme();
    const row = (c, i) => v_flex().id(`jc-${i}`).px(8).py(4).gap(1).rounded(5).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => {
        this.input.set_value(c.jql); this.hasText = true; this.query = c.jql; this.cheat = false; this.sugg = null; this.load(cx); cx.notify();
      })
      .child(div().text_size(12).child(c.label))
      .child(div().text_size(10.5).font_family(settings().font_family).text_color(t.dim).truncate().child(c.jql));
    return v_flex().mx(10).mb(8).p(4).rounded(8).border(1).border_color(t.border).bg(t.popover)
      .child(div().px(8).pt(4).pb(4).text_size(10.5).font_semibold().text_color(t.dim).child("COMMON QUERIES"))
      .children(cheatSheet().map(row))
      .child(div().px(8).pt(6).pb(2).mt(4).border_t(1).border_color(t.border).text_size(10.5).text_color(t.dim)
        .child("Type a field (status, assignee, sprint…) for suggestions. Text without JQL searches summaries and descriptions; a key opens that issue."));
  }

  // Saved searches (shared "jira.filters": [{name, jql}]), from the funnel button beside the search box.
  saveFilter(cx) {
    const jql = this.input.value().trim();
    if (!jql) return;
    const name = this.filterName.value().trim() || jql;
    const list = (shared("jira.filters") || []).filter(f => f.name !== name);
    setShared("jira.filters", [...list, { name, jql }]);
    this.filterName.set_value(""); this.query = jql; this.load(cx); cx.notify();
  }
  runFilter(f, cx) {
    this.input.set_value(f.jql); this.hasText = true; this.query = f.jql; this.fmenu = false; this.load(cx); cx.notify();
  }
  filterMenu() {
    const t = theme(), saved = shared("jira.filters") || [], cur = this.input.value().trim();
    const row = (f, i) => h_flex().id(`sf-${i}`).px(8).py(5).gap(8).items_center().rounded(5).hover(s => s.bg(t.hover))
      .when(this.query === f.jql, el => el.bg(t.selected))
      .on_click((_e, cx) => this.runFilter(f, cx))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().text_size(12).truncate().child(f.name))
        .when(f.name !== f.jql, el => el.child(div().text_size(10.5).text_color(t.dim).truncate().child(f.jql))))
      .child(div().id(`sf-del-${i}`).w(20).h(20).flex_none().flex().items_center().justify_center().rounded(10)
        .text_size(11).text_color(t.dim).hover(s => s.bg(t.raised).text_color(t.blocked))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); setShared("jira.filters", saved.filter(x => x !== f)); cx.notify(); })
        .child("✕"));
    return v_flex().mx(10).mb(8).p(4).rounded(8).border(1).border_color(t.border).bg(t.popover)
      .child(div().px(8).pt(4).pb(4).text_size(10.5).font_semibold().text_color(t.dim).child("SAVED FILTERS"))
      .children(saved.length ? saved.map(row) : [div().px(8).py(5).text_size(12).text_color(t.dim).child("None yet. Type JQL above, then save it here.")])
      .child(h_flex().px(4).pt(6).pb(2).mt(4).gap(6).items_center().border_t(1).border_color(t.border)
        .child(h_flex().flex_1().h(26).px(6).rounded(5).border(1).border_color(t.input).bg(t.background).items_center()
          .child(Input.new(this.filterName).flex_1().h_full().text_size(11.5).text_color(t.foreground)))
        .child(h_flex().id("sf-save").px(10).h(26).items_center().rounded(5).text_size(11.5).font_semibold()
          .when(!!cur, el => el.bg(t.accent).text_color(t.accent_foreground).hover(s => s.opacity(0.9)))
          .when(!cur, el => el.bg(t.raised).text_color(t.dim))
          .on_click((_e, cx) => this.saveFilter(cx))
          .child("Save search")));
  }

  // Status filter: an All button plus a dropdown checklist (one or many statuses).
  // The filter controls (All, Status, Order, Group, List | Board). inline: { bar, menu } for the board's one-row toolbar.
  // The status, group and order controls: { bar, menu }. `inline` (the wide board, on the search row)
  // keeps them at their natural widths; otherwise (a row of its own, the side panel) the row is held to
  // the panel's width, so the Status picker shrinks and All · N goes before Group and Order are cut off.
  pills(all, inline = false) {
    const t = theme(), on = this.picked();
    const chosen = all.filter(g => on.has(g.name)), none = !chosen.length;
    const summary = none ? "Status" : chosen.length === 1 ? chosen[0].name : `${chosen.length} statuses`;
    const bar = (inline ? h_flex().flex_none().gap(6).items_center() : h_flex().w_full().min_w(0).overflow_hidden().gap(6).items_center())
      // All · N is the first thing to go when the panel is too narrow for it (the width less the toolbar).
      .when(inline || (this.size?.width ?? 999) - STRIP >= 400, el => el.child(h_flex().id("f-all").flex_none().px(10).h(26).items_center().rounded(6).border(1).text_size(11.5)
        .border_color(none ? t.accent : t.border).when(none, el => el.bg(t.selected))
        .text_color(none ? t.foreground : t.muted).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { try { localStorage.setItem("jira.statuses", "[]"); } catch {} this.menu = false; cx.notify(); })
        .child(`All · ${this.issues.length}${this.more ? "+" : ""}`)))
      // The Status picker gives up width first as the panel narrows.
      .child(h_flex().id("f-menu").when(inline, el => el.w(180).flex_none()).when(!inline, el => el.flex_1().flex_basis(0).max_w(180).min_w(64)).px(10).h(26).gap(6).items_center().rounded(6).border(1).text_size(11.5)
        .border_color(this.menu || !none ? t.accent : t.border).when(!none, el => el.bg(t.selected))
        .text_color(none ? t.muted : t.foreground).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { this.menu = !this.menu; this.gmenu = false; this.omenu = false; cx.notify(); })
        .children(chosen.slice(0, 4).map(g => div().w(7).h(7).flex_none().rounded(4).bg(this.statusColor(g.cat, g.name))))
        .child(div().flex_1().truncate().child(summary))
        .child(div().text_size(10).text_color(t.dim).child(this.menu ? "▴" : "▾")))
      .child(this.groupButton())
      .child(this.orderButton());
    const out = menu => ({ bar, menu });
    if (this.omenu) return out(this.orderMenu());
    if (this.gmenu) return out(this.groupMenu());
    if (!this.menu) return out(null);
    const item = g => {
      const sel = on.has(g.name);
      return h_flex().id(`f-${g.name}`).px(8).py(5).gap(8).items_center().rounded(5).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => this.pick(g.name, cx))
        .child(div().w(14).h(14).flex_none().rounded(3).border(1).border_color(sel ? t.accent : t.input)
          .when(sel, el => el.bg(t.accent)).flex().items_center().justify_center()
          .text_size(10).text_color(t.accent_foreground).child(sel ? "✓" : ""))
        .child(div().w(8).h(8).flex_none().rounded(4).bg(this.statusColor(g.cat, g.name)))
        .child(div().flex_1().text_size(12).child(g.name))
        .child(div().text_size(11).text_color(t.dim).child(String(g.items.length)));
    };
    return out(
      v_flex().mx(10).mb(8).p(4).w(280).rounded(8).border(1).border_color(t.border).bg(t.popover)
        .children(all.map(item))
        .child(h_flex().px(8).pt(6).pb(2).mt(2).gap(12).border_t(1).border_color(t.border).text_size(11.5)
          .child(div().id("f-clear").text_color(t.muted).hover(s => s.text_color(t.foreground))
            .on_click((_e, cx) => { try { localStorage.setItem("jira.statuses", "[]"); } catch {} cx.notify(); }).child("Clear"))
          .child(div().flex_1())
          .child(div().id("f-done").text_color(t.accent).font_semibold()
            .on_click((_e, cx) => { this.menu = false; cx.notify(); }).child("Done"))));
  }

  // What a render reads many times (once a row, once a group) is worked out once per render.
  once(name, make) { const m = (this.memo ||= {}); return name in m ? m[name] : (m[name] = make()); }

  groups() { return this.once("groups", () => this.statusGroups()); }
  statusGroups() { return statusGroups(this.ordered()); }

  // The issues in the quick order (remembered in "jira.order"), worked out once per render.
  ordered() { return this.once("ordered", () => sortIssues(this.issues, this.orderBy())); }
  orderBy() { return this.once("orderBy", () => { try { return localStorage.getItem("jira.order") || "jira"; } catch { return "jira"; } }); }
  setOrder(o, cx) { try { localStorage.setItem("jira.order", o); } catch {} this.memo = {}; this.omenu = false; cx.notify(); }

  orderButton() {
    const t = theme(), o = this.orderBy(), on = o !== "jira";
    return h_flex().id("o-menu").flex_none().px(10).h(26).gap(6).items_center().rounded(6).border(1).text_size(11.5)
      .border_color(this.omenu || on ? t.accent : t.border).when(on, el => el.bg(t.selected))
      .text_color(on ? t.foreground : t.muted).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => { this.omenu = !this.omenu; this.menu = false; this.gmenu = false; cx.notify(); })
      .child(div().child(on ? `↓ ${ORDERS[o]}` : "Order"))
      .child(div().text_size(10).text_color(t.dim).child(this.omenu ? "▴" : "▾"));
  }

  orderMenu() {
    const t = theme(), o = this.orderBy();
    return v_flex().mx(10).mb(8).p(4).w(220).rounded(8).border(1).border_color(t.border).bg(t.popover)
      .child(div().px(8).pt(4).pb(4).text_size(10.5).font_semibold().text_color(t.dim).child("ORDER BY"))
      .children(Object.entries(ORDERS).map(([k, label]) => h_flex().id(`ob-${k}`).px(8).py(5).gap(8).items_center().rounded(5)
        .hover(s => s.bg(t.hover)).when(k === o, el => el.bg(t.selected))
        .on_click((_e, cx) => this.setOrder(k, cx))
        .child(div().w(14).text_size(11).text_color(t.accent).child(k === o ? "✓" : ""))
        .child(div().flex_1().text_size(12).child(label))));
  }

  // The list's grouping: status (the default), assignee or epic, remembered in "jira.groupBy".
  groupBy() { return this.once("groupBy", () => { try { return localStorage.getItem("jira.groupBy") || "status"; } catch { return "status"; } }); }
  setGroupBy(mode, cx) { try { localStorage.setItem("jira.groupBy", mode); } catch {} this.memo = {}; this.gmenu = false; cx.notify(); }

  // The issues the status filter lets through, grouped by the chosen key.
  grouped() {
    const mode = this.groupBy(), on = this.picked(), status = this.groups();
    if (mode === "status") { const shown = status.filter(g => on.has(g.name)); return shown.length ? shown : status; }
    const keep = status.some(g => on.has(g.name)) ? i => on.has(i.fields?.status?.name || "Unknown") : () => true;
    const isEpic = it => it?.hierarchyLevel === 1 || /^epic$/i.test(it?.name || "");
    const by = new Map();
    for (const i of this.ordered().filter(keep)) {
      const f = i.fields || {};
      let id, name, last = false, epic = null;
      if (mode === "assignee") {
        id = f.assignee?.accountId || ""; name = f.assignee?.displayName || "Unassigned"; last = !f.assignee;
      } else {
        epic = isEpic(f.issuetype) ? { key: i.key, summary: f.summary } : isEpic(f.parent?.fields?.issuetype) ? { key: f.parent.key, summary: f.parent.fields?.summary } : null;
        id = epic?.key || ""; name = epic ? `${epic.key} ${epic.summary || ""}`.trim() : "No epic"; last = !epic;
      }
      if (!by.has(id)) by.set(id, { id: `${mode}:${id}`, name, mode, last, epic, items: [] });
      by.get(id).items.push(i);
    }
    return [...by.values()].sort((a, b) => a.last - b.last || a.name.localeCompare(b.name, undefined, { numeric: true }));
  }

  // The "Group" button beside the status filter, with its menu.
  groupButton() {
    const t = theme(), mode = this.groupBy();
    return h_flex().id("g-menu").flex_none().px(10).h(26).gap(6).items_center().rounded(6).border(1).text_size(11.5)
      .border_color(this.gmenu || mode !== "status" ? t.accent : t.border).when(mode !== "status", el => el.bg(t.selected))
      .text_color(mode === "status" ? t.muted : t.foreground).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => { this.gmenu = !this.gmenu; this.menu = false; cx.notify(); })
      .child(div().child(`By ${GROUPINGS[mode] || "status"}`))
      .child(div().text_size(10).text_color(t.dim).child(this.gmenu ? "▴" : "▾"));
  }

  groupMenu() {
    const t = theme(), mode = this.groupBy();
    return v_flex().mx(10).mb(8).p(4).rounded(8).border(1).border_color(t.border).bg(t.popover)
      .child(div().px(8).pt(4).pb(4).text_size(10.5).font_semibold().text_color(t.dim).child("GROUP BY"))
      .children(Object.entries(GROUPINGS).map(([m, label]) => h_flex().id(`gb-${m}`).px(8).py(5).gap(8).items_center().rounded(5)
        .hover(s => s.bg(t.hover)).when(m === mode, el => el.bg(t.selected))
        .on_click((_e, cx) => this.setGroupBy(m, cx))
        .child(div().w(14).text_size(11).text_color(t.accent).child(m === mode ? "✓" : ""))
        .child(div().flex_1().text_size(12).child(label[0].toUpperCase() + label.slice(1)))));
  }

  folded(name) { return this.once("folded", () => { try { return JSON.parse(localStorage.getItem("jira.folded") || "{}") || {}; } catch { return {}; } })[name] === true; }

  fold(name, cx) {
    let m = {};
    try { m = JSON.parse(localStorage.getItem("jira.folded") || "{}"); } catch {}
    m[name] = !m[name];
    try { localStorage.setItem("jira.folded", JSON.stringify(m)); } catch {}
    this.memo = {}; cx.notify();
  }

  group(g) {
    // Status groups keep their old fold keys (the bare name); assignee and epic groups use "<mode>:<id>".
    const t = theme(), key = g.id || g.name, shut = this.folded(key);
    const mark = g.mode === "assignee" ? avatar(g.last ? "" : g.name, 14)
      : g.mode === "epic" ? div().w(8).h(8).rounded(2).bg(g.last ? "#8993A4" : EPIC)
      : div().w(8).h(8).rounded(4).bg(this.statusColor(g.cat, g.name));
    return v_flex().pb(6)
      .child(h_flex().id(`g-${key}`).px(8).py(6).gap(7).items_center().rounded(6).border_b(1).border_color(t.border)
        .hover(s => s.bg(t.hover)).on_click((_e, cx) => this.fold(key, cx))
        .child(div().w(10).text_size(10).text_color(t.dim).child(shut ? "▸" : "▾"))
        .child(mark)
        .child(div().flex_1().min_w(0).truncate().text_size(11).font_semibold().text_color(t.foreground)
          .child(g.mode === "status" || !g.mode ? g.name.toUpperCase() : g.name))
        .child(div().px(7).rounded(8).bg(t.raised).text_size(10.5).font_semibold().text_color(t.muted).child(String(g.items.length))))
      .when(!shut, el => el.child(v_flex().pt(4).gap(2).children(g.items.map(i => this.row(i)))));
  }

  // ---- the board: one column per status, cards dragged between columns run the Jira transition ----
  // List or Board, remembered in "jira.layout"; a tab opened as a board is always a board.
  // The board is the full-size view behind the header's Terminal | Board switch; the side panel is always a list.
  board() { return !!this.boardTab; }
  setBoard(on, cx) { try { localStorage.setItem("jira.layout", on ? "board" : "list"); } catch {} this.memo = {}; this.gmenu = false; cx.notify(); }

  // With the Terminal | Board switch in the layout, show the board there; else open it as a tab.
  openBoardTab() {
    if (checking()) return;
    if (findNode(layout(), "view")?.children?.some(c => c.id === "board")) { run("layout.select", { stack: "view", child: "board" }); return; }
    run("tab.new", { name: "Jira board", mod: "work", props: { board: true } });
  }

  card(i, col) {
    const t = theme(), f = i.fields || {}, d = this.cardDrag, moving = this.moving?.[i.key];
    const dragged = d?.key === i.key && d.over !== d.from;
    return v_flex().id(`c-${i.key}`).p(8).gap(5).rounded(6).border(1).border_color(dragged ? t.accent : t.border).bg(t.surface)
      .when(dragged || !!moving, el => el.opacity(0.5)).hover(s => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => { if (!moving && (col.mode || "status") === "status") { this.cardDrag = { key: i.key, from: col.name, over: col.name, fresh: true }; cx.notify(); } })
      .on_click(() => this.showDetail(i.key))
      .child(h_flex().gap(6).items_center().text_size(11)
        .child(image(typeIcon(f.issuetype)).w(14).h(14).flex_none())
        .child(div().text_color(t.accent).font_semibold().child(i.key))
        .child(div().flex_1())
        .when(!!moving, el => el.child(div().text_size(10.5).text_color(t.dim).child(`→ ${moving}…`)))
        .when(!!f.priority?.name && !moving, el => el.child(prioPill(f.priority.name))))
      .child(div().text_size(12).line_height(1.35).text_color(t.foreground).child(f.summary || ""))
      .child(h_flex().gap(6).items_center()
        .child(avatar(f.assignee?.displayName, 18))
        .child(div().flex_1().min_w(0).text_size(10.5).text_color(t.muted).truncate().child(f.assignee?.displayName || "Unassigned"))
        .when(!!sprintOf(f), el => el.child(sprintChip(sprintOf(f), t))));
  }

  column(col) {
    const t = theme(), d = this.cardDrag, target = !!d && d.over === col.name && d.from !== col.name;
    return v_flex().id(`col-${col.name}`).flex_1().flex_basis(0).min_w(0).max_w(560).overflow_hidden().h_full().rounded(8).border(1)
      .border_color(target ? t.accent : t.border).bg(target ? t.selected : t.background)
      .on_hover((on, cx) => { const d = this.cardDrag; if (on && d && d.over !== col.name) { d.over = col.name; cx.notify(); } })
      .on_mouse_up("left", (_e, cx) => {
        const d = this.cardDrag; this.cardDrag = null;
        if (d && d.from !== col.name) this.moveCard(d.key, d.from, col.name, cx); else cx.notify();
      })
      .child(h_flex().px(10).h(34).flex_none().gap(7).items_center().border_b(1).border_color(t.border)
        .child(div().w(8).h(8).rounded(4).bg(this.statusColor(col.cat, col.name)))
        .child(div().flex_1().min_w(0).truncate().text_size(11).font_semibold().child(col.name.toUpperCase()))
        .child(div().px(7).rounded(8).bg(t.raised).text_size(10.5).font_semibold().text_color(t.muted).child(String(col.items.length))))
      .child(v_flex().id(`cards-${col.name}`).flex_1().min_h(0).overflow_y_scrollbar().p(6).gap(6)
        .children(col.items.map(i => this.card(i, col))));
  }

  // A card dropped on another column: the transition into that status, as the issue dialog's status menu runs it.
  // Without one the card stays put and the board says why. A write that times out is never retried (see twg.js).
  moveCard(key, from, to, cx) {
    this.boardError = null; (this.moving ||= {})[key] = to; cx.notify();
    cx.spawn(async cx => {
      try {
        let trs;
        try { trs = await timed(cx, jiraTransitions(key)); } catch (e) { this.boardError = `${key}: ${why(e)}`; return; }
        const tr = transitionTo(trs, to);
        if (!tr) { this.boardError = `${key} can't move from ${from} to ${to}: its workflow has no transition there.`; return; }
        try { await timed(cx, jiraTransition(key, tr.id), WRITE_WAIT); }
        catch (e) { this.boardError = `${key}: ${whyWrite(e)}`; this.load(cx); return; }
        const i = this.issues.find(x => x.key === key);
        if (i?.fields) i.fields.status = { ...(i.fields.status || {}), name: tr.to?.name || to, statusCategory: tr.to?.statusCategory || i.fields.status?.statusCategory };
        this.load(cx);
      } finally {
        delete this.moving[key]; cx.notify();
      }
    });
  }

  boardBody() {
    const t = theme();
    // The columns share the board's width equally, up to 560 each, at any zoom: it never scrolls sideways.
    const cols = this.groupBy() === "status" ? boardColumns(this.ordered(), this.picked()) : this.grouped();
    return v_flex().size_full()
      .when(!!this.boardError, el => el.child(h_flex().mx(10).mb(6).px(10).py(6).gap(8).items_center().rounded(6)
        .bg("#F871681f").border(1).border_color("#F8716866")
        .child(div().flex_1().text_size(11.5).text_color(t.blocked).child(this.boardError))
        .child(div().id("b-err-x").w(20).h(20).flex().items_center().justify_center().rounded(10).text_size(11).text_color(t.dim)
          .hover(s => s.bg(t.hover)).on_click((_e, cx) => { this.boardError = null; cx.notify(); }).child("✕"))))
      .child(div().id("board").flex_1().min_h(0).overflow_hidden()
        .child(h_flex().size_full().px(10).pb(10).gap(8).items_stretch()
          .children(cols.map(c => this.column(c)))));
  }

  body() {
    const t = theme();
    // Same pattern as the GitHub tab with gh: the panel uses your own twg login and never stores one.
    const hint = (title, lines, cmd) => v_flex().p(14).gap(10).text_size(12).text_color(t.muted)
      .child(div().text_color(t.foreground).font_semibold().text_size(13).child(title))
      .children(lines.map(l => div().child(l)))
      .child(div().px(8).py(6).rounded(6).bg(t.surface).border(1).border_color(t.border).text_size(11.5).text_color(t.foreground).child(cmd))
      .child(h_flex().gap(8)
        .child(this.action("twg-docs", "Install guide ↗", () => openUrl(TWG_DOCS), false))
        .child(this.action("retry", "Try again", cx => this.load(cx), true)));
    if (this.error === NO_TWG) return hint("Jira needs Atlassian's twg CLI", [
      "The Jira tab reads Jira through twg, Atlassian's Teamwork Graph CLI, signed in as you.",
      "Install it from the guide. Its installer signs you in and asks for your Jira site; if you skipped that, run:"], "twg setup");
    if (this.error === NO_LOGIN) return hint("Sign in to twg", [
      "twg is installed but not signed in. Run this in a terminal and finish in the browser:"], "twg login");
    if (this.error) return div().p(12).text_size(12).text_color(t.blocked).child(this.error);
    if (this.jqlErr) return div().p(12).text_size(12).text_color(t.dim).child("Jira couldn't run this query: see above.");
    if (!this.issues.length) return div().p(12).text_size(12).text_color(t.dim).child(this.loading ? "Loading…" : "No issues.");
    return v_flex().px(4).pb(8).children(this.grouped().map(g => this.group(g)));
  }

  render(cx) {
    this.memo = {};
    if (this.sendIssue) return this.renderSend();
    if (this.linkView === "pr") return this.renderPR();
    if (this.detailKey) return this.renderDetail();
    if (this.prRef) return this.renderPR();
    if (this.ghSettingsMode) return this.renderGhSettings();
    const t = theme();
    return h_flex().id("root").size_full().bg(t.chrome).text_color(t.foreground)
      // A press that didn't start on a card ends any drag left over (one released outside the window never saw its
      // mouse-up). A card's own press reaches this handler right after the card's, still marked fresh.
      .on_mouse_down("left", (_e, cx) => { const d = this.cardDrag; if (d?.fresh) d.fresh = false; else if (d) { this.cardDrag = null; cx.notify(); } })
      .on_mouse_up("left", (_e, cx) => { if (this.tabDrag || this.cardDrag) { this.tabDrag = null; this.cardDrag = null; cx.notify(); } })
      .on_size_change((size, cx) => { this.size = size; this.paneSize(size, cx); cx.notify(); })
      .when(!this.collapsed() && (enabled("jira") || enabled("github")), el => el.child(
        !this.boardTab && ((this.tool === "github" && enabled("github")) || !enabled("jira")) ? this.renderGithub() : this.jiraPanel()))
      .when(!this.boardTab && !this.paneTool, el => el.child(this.toolbar()));
  }

  jiraPanel() {
    const t = theme();
    // A wide board puts its filter controls on the search row, to the right of the JQL box.
    const wide = this.board() && (this.size?.width ?? 0) >= 900;
    const parts = !this.error && this.issues.length > 0 ? this.pills(this.groups(), wide) : null;
    const tools = wide ? parts : null;
    // Dropdowns draw over the list or board (absolute, painted last), never pushing it down.
    const W = this.size?.width ?? 0, top = 82; // under the 42 px header and the 40 px search row
    const leftMenu = this.sugg?.items.length ? this.suggestions() : this.cheat ? this.cheats() : this.fmenu ? this.filterMenu() : null;
    // On the wide board the left menus end under the ? button: the row less its padding, the gap and the controls.
    const leftW = wide ? Math.max(300, W - 24 - (this.toolsW || 0)) : null;
    const at = this.at ? `${this.at.getHours()}:${String(this.at.getMinutes()).padStart(2, "0")}` : "";
    return v_flex().relative().flex_1().min_w(0).h_full().overflow_hidden()
      .child(h_flex().px(10).h(42).gap(4).items_center().border_b(1).border_color(t.border)
        .child(image("mods/work/icons/jira.svg").w(16).h(16).flex_none())
        .child(div().pl(2).font_semibold().text_size(13).child("Jira"))
        .child(div().w(6))
        .children(this.tabRow("jira.tabs.order", { mine: "Mine", sprint: "Sprint", all: "All" }, name => this.view === name,
          (name, cx) => { this.view = name; this.load(cx); }))
        .child(div().flex_1())
        .child(div().text_size(10.5).text_color(this.warn && !this.loading ? t.blocked : t.dim).child(this.loading ? "…" : this.warn ? `! ${at}` : at))
        .when(this.board() && !this.boardTab, el => el.child(this.icon("open-tab", "⤢", () => this.openBoardTab(), { size: 15 })))
        .child(this.icon("refresh", "↻", cx => this.load(cx), { size: 17 })))
      .child(h_flex().px(10).py(6).items_center().on_key_down((e, cx) => this.searchKey(e, cx)).child(
        h_flex().flex_1().when(wide, el => el.min_w(360)).h(28).px(8).rounded(6).border(1).border_color(t.input).bg(t.background).items_center()
          .child(Input.new(this.input).flex_1().h_full().text_size(12).text_color(t.foreground))
          .when(!!this.hasText || !!this.query, el => el.child(div().id("q-clear").w(20).h(20).flex_none().flex().items_center().justify_center()
            .rounded(10).text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              this.input.set_value(""); this.hasText = false;
              if (this.query) { this.query = ""; this.load(cx); } else cx.notify();
            })
            .child("✕"))))
        .child(div().id("q-filters").ml(6).w(28).h(28).flex_none().flex().items_center().justify_center().rounded(6).border(1)
          .border_color(this.fmenu ? t.accent : t.input).when(this.fmenu, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { this.fmenu = !this.fmenu; this.menu = false; this.cheat = false; cx.notify(); })
          .child(svg("mods/work/icons/filter.svg").w(13).h(13).text_color((shared("jira.filters") || []).some(f => f.jql === this.query) ? t.accent : t.muted)))
        .child(div().id("q-cheat").ml(4).w(28).h(28).flex_none().flex().items_center().justify_center().rounded(6).border(1)
          .border_color(this.cheat ? t.accent : t.input).when(!!this.cheat, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
          .text_size(13).font_semibold().text_color(this.cheat ? t.accent : t.muted)
          .on_click((_e, cx) => { this.cheat = !this.cheat; this.fmenu = false; cx.notify(); })
          .child("?"))
        .when(!!tools, el => el.child(div().w(24).flex_none()).child(div().id("tools").flex_none()
          .on_size_change((size, cx) => { if (Math.round(size.width) !== Math.round(this.toolsW || 0)) { this.toolsW = size.width; cx.notify(); } })
          .child(tools.bar))))
      .when(!!this.jqlErr, el => el.child(h_flex().mx(10).mb(6).px(8).py(5).gap(6).rounded(6).border(1).border_color(t.blocked)
        .child(div().flex_none().text_size(11).font_semibold().text_color(t.blocked).child("JQL"))
        .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.foreground).child(this.jqlErr))))
      .when(!tools && !!parts, el => el.child(parts.bar.px(10).pb(6)))
      .child(this.board() && !this.error && this.issues.length
        ? div().flex_1().min_h(0).child(this.boardBody())
        : div().flex_1().id("list").overflow_y_scrollbar().child(this.body()))
      // A click anywhere outside an open menu closes it (and goes no further); a click inside one stays in it.
      .when(!!leftMenu || !!parts?.menu, el => el.child(div().id("menu-dismiss").absolute().top(0).left(0).right(0).bottom(0)
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.closeMenus(cx); })))
      .when(!!leftMenu, el => el.child(div().id("menu-left").absolute().top(top).left(0).when(leftW != null, d => d.w(leftW)).when(leftW == null, d => d.right(0))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(leftMenu)))
      .when(!!parts?.menu, el => el.child(div().id("menu-right").absolute().top(wide ? top : top + 32).when(wide, d => d.right(0)).when(!wide, d => d.left(0).right(0))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(parts.menu)));
  }

  closeMenus(cx) {
    this.menu = false; this.gmenu = false; this.omenu = false; this.cheat = false; this.fmenu = false; this.sugg = null;
    cx.notify();
  }
}

installGithub(Jira.prototype);
