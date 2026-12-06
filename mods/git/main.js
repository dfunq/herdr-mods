// Copyright 2026 Stefano Ginella (Herdr Power Tools, packages/git-panel)
// Licensed under the Apache License, Version 2.0: see LICENSE.apache-2.0 and NOTICE in this
// folder. Modified for herdr-mods: written for this repo, taking from git-panel's main.js the
// graph drawing (path(), cell()), the focused-pane location and the hidden-block walk
// (visible()). The rest (staging, details, refs, the header) is this mod's own.
//
// The git panel, for the right panel's Changes slot: the history of the repository the focused
// pane is in, as a graph, with what isn't committed yet as a row on top; a Refs view of
// branches, remote branches, tags and stashes; and below a draggable line, what is selected:
// the uncommitted files (stage, unstage, discard, commit), or a commit's message and files.
// Fetch, Pull and Push sit in the header with the ahead/behind counts.
//
//   refresh()  reads status, refs, stashes and remotes, and the log again only when one moved
//   tick()     every TICK: reads when due, and never while the panel or the window is hidden
//   act()      runs a write through ops.js's perform(), which checks HEAD first
//   select()   loads a commit's details; openDiff() a file's diff, drawn in the lower half
//
// Every git call goes through herdr's exec, on the pane's machine. Reads use parse.js's READ,
// so they never take .git/index.lock.

import { View, div, svg, PathBuilder } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, InputState, Input, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, nextCommand, layout, checking, window as app, shared, setShared, home, props, run } from "herdr";
import * as fs from "fs/promises";
import { clones, locate, matches, commitMatches, nameMatches } from "./repos.js";
import * as P from "./parse.js";
import { perform, pushTarget } from "./ops.js";
import { layout as lanes, TOP, MID } from "./lanes.js";

const MOD = "git";
const ICON = (name) => `mods/${MOD}/icons/${name}.svg`;
// The graph: a row's height, a column's width, the room left of the first column, and the most
// columns drawn (a wider history draws its last columns on top of each other).
const ROW = 26, LANE = 12, PAD = 9, LANES = 9;
const AVATAR = 16;
const WORK = "WORK";
const PAGE = 1000, MOST = 10000;
const FILES = 400;
// The lower half's share of the panel, dragged on the line above it and remembered.
const SPLIT = 0.45, LEAST = 110;
// The timer's period; a read is due this long after the last with no word from the folder
// watch (here) or at all (another machine, which can't be watched).
const TICK = 1500, HERE_EVERY = 15000, THERE_EVERY = 8000;
const NOTE_FOR = 6000, ERROR_FOR = 12000;
// A long write: a push or fetch waits for the network, a commit for the repository's hooks.
const LONG = 120000;

// The folder the focused pane is in. When a mod pane has focus it is the last terminal pane's
// folder in that tab, else the tab's first terminal's, else where the space was made.
const held = new Map();
function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  if (pane?.mod && held.has(pane.tab)) return held.get(pane.tab);
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  const tab = pane?.tab ?? f?.tab;
  const tabs = new Set((space?.tabs ?? []).map((t) => t.id));
  const terminal = panes().filter((p) => p.terminal && p.cwd);
  const first = (terminal.find((p) => p.tab === tab) ?? terminal.find((p) => tabs.has(p.tab)))?.cwd;
  const at = { cwd: pane?.cwd || f?.cwd || first || space?.folder || null, on };
  if (pane && !pane.mod) held.set(pane.tab, at);
  return at;
}

// Whether this mod's block is on screen: no block around it hidden, and every stack around it
// showing its way. A copy outside the layout (a window, or a pane the work toolbar opened) counts as shown.
function visible() {
  if (props()?.pane) return true;
  const walk = (node, shown) => {
    if (!node || typeof node !== "object") return null;
    const here = shown && !node.hidden;
    if (node.content?.mod === MOD) return here;
    let found = null;
    for (const child of node.children ?? []) {
      const r = walk(child, here && (node.type !== "stack" || node.active === child.id));
      if (r) return true;
      if (r === false) found = false;
    }
    return found;
  };
  return walk(layout(), true) !== false;
}

// The header block: title row 42, repo picker 38, search 34, branch row 30.
const HEAD_PX = 144;
const short = (sha) => (sha ?? "").slice(0, 7);
const base = (path) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
const store = (k, v) => { try { localStorage.setItem(k, v); } catch { /* checks have no storage */ } };
const recall = (k) => { try { return localStorage.getItem(k); } catch { return null; } };

export default class Git extends View {
  init(_props, cx) {
    this.at = null;          // { key, cwd, on }: the location being shown
    this.root = null; this.on = null;
    this.status = P.parseStatus("");
    this.refs = { heads: [], remotes: [], tags: [] };
    this.remoteNames = []; this.stashes = [];
    this.commits = []; this.rows = []; this.width = 1; this.pills = new Map(); this.index = new Map();
    this.limit = PAGE; this.more = false;
    this.stamp = null; this.last = 0; this.cost = 0; this.dirty = true; this.reading = false;
    this.view = recall("git.view") === "refs" ? "refs" : "graph";
    this.split = Number(recall("git.split")) || SPLIT;
    this.sel = { kind: "work" };
    this.detail = null;      // a commit's: { sha, info, files, stats, error }
    this.diff = null;        // { title, rows, note }
    this.busy = null;        // the op running, by name
    this.note = null;        // { text, error, at }
    this.confirm = null;     // { kind: "discard-all", untracked } | { kind: "drop", ref }
    this.click = { key: null, at: 0 };
    this.paths = new Map();
    this.scroll = VirtualListScrollHandle.new();
    this.size = { width: 0, height: 0 };
    this.input = TextareaState.new({ placeholder: "Commit message (⌘↵ commits)" });
    this.input.set_auto_grow(1, 5);
    this.input.on("change", (_e, cx) => {
      const had = Boolean(this.message?.trim());
      this.message = this.input.value();
      if (this.root) store(this.draftKey(), this.message);
      if (had !== Boolean(this.message.trim())) cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.message = "";
    // The repo picker: a watched repo chosen by hand ({ name, path }), else follow the focused pane.
    try { this.repoPick = JSON.parse(recall("git.pick") || "null"); } catch { this.repoPick = null; }
    this.menu = false;
    this.clonesAt = null;    // name (lowercased) → local path, once looked for
    this.query = InputState.new({ placeholder: "Search watched repos…" });
    this.query.on("change", (_e, cx) => cx.notify());
    // Search Graph and Refs: one box, it filters whichever is shown.
    this.find = InputState.new({ placeholder: "Search commits, authors, branches, tags…" });
    this.find.on("change", (_e, cx) => { this.q = this.find.value().trim(); cx.notify(); });
    this.q = "";
    if (checking()) return;
    cx.timer.every(TICK, (cx) => this.tick(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "fetch" || c === "pull" || c === "push") this.remote(c, cx);
        else if (c === "refresh") { this.dirty = true; this.refresh(cx); }
        else if (c === "graph" || c === "refs") { this.view = c; store("git.view", c); }
        cx.notify();
      }
    });
  }

  // Where to read: the picked repo, else the focused pane's folder.
  loc() { return this.repoPick?.path ? { cwd: this.repoPick.path, on: null } : location(); }

  openMenu(cx) {
    this.menu = !this.menu;
    if (!this.menu) return cx.notify();
    this.query.set_value("");
    this.query.focus();
    cx.notify();
    if (this.clonesAt) return;
    cx.spawn(async (cx) => {
      const h = home(), fix = (p) => String(p).replace(/^~(?=$|[\\/])/, h);
      // The work mod's repos folder, the usual ones and every space's folder; not all of home (Library is slow).
      const roots = [...new Set([fix(shared("github.root") || "~/.dev"), ...["Repos", "repos", "src", "code", "dev", "Projects", "projects"].map((d) => `${h}/${d}`),
        ...spaces().filter((s) => !s.machine).map((s) => s.folder).filter((f) => f && f !== h)])];
      const list = (p) => fs.readdir(p, { withFileTypes: true }).then((es) => es.map((e) => ({ name: e.name, dir: e.isDirectory() }))).catch(() => []);
      const found = await clones(roots, list, 2, 600, (p) => (fs.realpath ? fs.realpath(p) : Promise.resolve(/^\/Users\/|\\/.test(h) ? p.toLowerCase() : p)));
      this.clonesAt = await locate(found, (p) => exec("git", ["-C", p, "remote", "get-url", "origin"]).then((r) => (r.code === 0 ? r.stdout : "")));
      // Each clone's branch, from its HEAD file, for the menu's rows.
      this.cloneBranch = new Map(await Promise.all(found.map(async (p) => {
        const head = await readTextFile(`${p}/.git/HEAD`).catch(() => "");
        const m = String(head ?? "").match(/^ref: refs\/heads\/(.+)/);
        return [p, m ? m[1].trim() : head ? "detached" : ""];
      })));
      cx.notify();
    });
  }

  choose(pick, cx) {
    this.repoPick = pick;
    store("git.pick", JSON.stringify(pick));
    this.menu = false;
    this.dirty = true;
    this.refresh(cx);
    cx.notify();
  }

  repoMenu(t) {
    const watched = shared("github.watch") || [], rows = matches(watched, this.query.value());
    const row = (id, label, sub, on, off, act) => h_flex().id(id).px(8).py(4).gap(8).items_center().rounded(5)
      .when(!off, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => act(cx)))
      .child(div().w(10).flex_none().text_color(t.accent).child(on ? "✓" : ""))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(12).text_color(off ? t.dim : t.foreground).child(label))
        .when(Boolean(sub), (e) => e.child(div().truncate().text_size(10.5).text_color(t.dim).child(sub))));
    const list = v_flex().gap(1)
      .child(row("git-pick-auto", "Follow the focused terminal", null, !this.repoPick, false, (cx) => this.choose(null, cx)))
      .child(div().h(1).my(3).bg(t.border));
    if (!watched.length) list.child(div().px(8).py(6).text_size(11.5).text_color(t.dim).whitespace_normal().child("No watched repos: choose some in the work panel's GitHub settings."));
    else if (!rows.length) list.child(div().px(8).py(6).text_size(11.5).text_color(t.dim).child("No match"));
    for (const name of rows) {
      // A clone inside one of this computer's space folders comes first: it's the one its agents work in.
      const inSpace = (p) => spaces().some((sp) => !sp.machine && sp.folder && sp.folder !== home() && (p + "/").toLowerCase().startsWith(sp.folder.replace(/\\/g, "/").replace(/\/*$/, "/").toLowerCase()));
      const paths = [...(this.clonesAt?.get(name.toLowerCase()) ?? [])].sort((a, b) => inSpace(b) - inSpace(a));
      if (!paths.length) {
        list.child(row(`git-pick-${name}`, name, this.clonesAt ? "Not cloned on this computer" : "Looking for it…", false, true, null));
        continue;
      }
      // One row per clone: the same repo can be checked out in several folders.
      paths.forEach((path, i) => list.child(row(`git-pick-${name}-${i}`, name, path.replace(home().replace(/\\/g, "/"), "~") + (this.cloneBranch?.get(path) ? ` · ${this.cloneBranch.get(path)}` : ""),
        this.repoPick?.name === name && this.repoPick?.path === path, false, (cx) => this.choose({ name, path }, cx))));
    }
    // The open menu covers the panel: its list scrolls, the graph or refs behind it don't.
    return div().id("git-menu-wrap").absolute().top(0).left(0).right(0).bottom(0)
      .on_scroll_wheel((_e, cx) => cx.stop_propagation())
      .child(div().id("git-menu-dismiss").absolute().top(0).left(0).right(0).bottom(0).on_click((_e, cx) => { cx.stop_propagation(); this.menu = false; cx.notify(); }))
      .child(v_flex().id("git-menu").absolute().top(80).left(10).right(10).max_h(340).p(6).gap(6).rounded(8)
        .bg(t.raised).border_1().border_color(t.border).overflow_hidden()
        .on_click((_e, cx) => cx.stop_propagation())
        .child(h_flex().h(28).px(8).rounded(6).border_1().border_color(t.border).bg(t.background).items_center()
          .child(Input.new(this.query).flex_1().h_full().text_size(12).text_color(t.foreground)))
        .child(div().id("git-menu-list").flex_1().min_h(0).overflow_y_scroll().child(list)));
  }

  draftKey() { return `git.draft:${this.on ?? ""}|${this.root}`; }

  shows() { return visible() && app()?.visible !== false; }

  // ---- reading

  git(args, o = {}) {
    return exec("git", [...P.READ, ...args], { cwd: this.root, on: this.on, timeout: o.timeout });
  }

  tick(cx) {
    const now = Date.now();
    if (this.note && now - this.note.at > (this.note.error ? ERROR_FOR : NOTE_FOR)) { this.note = null; cx.notify(); }
    if (!this.shows() || app()?.active === false) { this.away = true; return; }
    if (this.away) { this.away = false; this.dirty = true; }
    const key = JSON.stringify(location());
    if (key !== this.at?.key) return this.refresh(cx);
    // A read that took long isn't started again at once: an agent at work changes files all
    // the time, and reads would run back to back.
    if (now - this.last < this.cost * 4) return;
    if (this.dirty || now - this.last > (this.on ? THERE_EVERY : HERE_EVERY)) this.refresh(cx);
  }

  // Folder changes under the repository (here only) mark the panel stale; the next tick reads.
  watch(root, cx) {
    if (this.on || this.watching === root) return;
    this.watchPending?.cancel();
    this.watching = root;
    cx.spawn(async (cx) => {
      try {
        while (this.watching === root) {
          this.watchPending = watchFolder(root);
          const paths = await this.watchPending;
          if (this.watching !== root) break;
          if (paths.length) this.dirty = true;
        }
      } catch {
        if (this.watching === root) this.watching = null;
      }
    });
  }

  refresh(cx) {
    if (this.reading || checking()) return;
    const at = this.loc(), key = JSON.stringify(at);
    const moved = key !== this.at?.key;
    if (moved) {
      this.at = { key, ...at };
      this.limit = PAGE;
    }
    if (!at.cwd) { this.root = null; this.error = "No folder"; cx.notify(); return; }
    this.reading = true; this.dirty = false;
    const started = Date.now();
    cx.spawn(async (cx) => {
      try {
        let root = this.root;
        if (moved || !root) {
          const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: at.cwd, on: at.on });
          if (this.at.key !== key) return;
          if (top.code !== 0) { this.clear(); this.error = "Not a git repository"; return; }
          root = top.stdout.trim();
          if (root !== this.root || at.on !== this.on) {
            this.clear();
            this.root = root; this.on = at.on;
            this.message = recall(this.draftKey()) ?? "";
            this.input.set_value(this.message);
          }
          this.watch(root, cx);
        }
        await this.read(cx, key);
      } catch (e) {
        if (this.at?.key === key) this.error = String(e?.message ?? e);
      } finally {
        this.reading = false;
        this.last = Date.now(); this.cost = this.last - started;
        cx.notify();
      }
    });
  }

  clear() {
    this.root = null; this.status = P.parseStatus(""); this.refs = { heads: [], remotes: [], tags: [] };
    this.stashes = []; this.commits = []; this.rows = []; this.pills = new Map(); this.index = new Map();
    this.stamp = null; this.sel = { kind: "work" }; this.detail = null; this.diff = null; this.confirm = null; this.error = null;
  }

  async read(cx, key) {
    const [st, refs, stash, remotes] = await Promise.all([
      this.git(P.statusArgs), this.git(P.refArgs), this.git(P.stashArgs), this.git(["remote"]),
    ]);
    if (this.at?.key !== key) return;
    if (st.code !== 0) throw new Error(st.stderr.trim() || "git status failed");
    this.status = P.parseStatus(st.stdout);
    // The work panel's toolbar shows this as the Git button's count.
    const n = new Set([...this.status.staged, ...this.status.unstaged].map((f) => f.path)).size;
    if (shared("git.changes") !== n) setShared("git.changes", n);
    this.remoteNames = remotes.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
    this.refs = P.parseRefs(refs.stdout, this.remoteNames);
    this.stashes = P.parseStashes(stash.stdout);
    this.error = null;
    // The log is read again only when a ref, HEAD or the page size moved.
    const stamp = P.hash(`${refs.stdout}|${this.status.oid}|${this.limit}`);
    if (stamp !== this.stamp) {
      const commits = this.status.oid || this.refs.heads.length
        ? P.parseLog((await this.git(P.logArgs(this.limit, Boolean(this.status.oid)), { timeout: 60000 })).stdout)
        : [];
      if (this.at?.key !== key) return;
      this.history = commits;
      this.more = commits.length >= this.limit && this.limit < MOST;
      this.stamp = stamp;
    }
    this.lay();
    // A selected commit that is gone (a branch deleted, a rebase) falls back to the changes.
    if (this.sel.kind === "commit" && !this.index.has(this.sel.sha)) this.pick({ kind: "work" }, cx);
  }

  // The rows drawn: the uncommitted row on top, hanging from HEAD, then the history.
  lay() {
    const history = this.history ?? [];
    const work = this.status.oid ? [{ sha: WORK, parents: [this.status.oid], loose: true }] : [{ sha: WORK, parents: [], loose: true }];
    this.commits = [...work, ...history];
    const { rows, width } = lanes(this.commits);
    this.rows = rows; this.width = Math.min(LANES, Math.max(1, width));
    this.index = new Map(this.commits.map((c, i) => [c.sha, i]));
    this.pills = P.pills(this.refs, this.status.branch);
  }

  loadMore(cx) {
    if (!this.more || this.reading) return;
    this.limit = Math.min(MOST, this.limit + PAGE); this.dirty = true;
    this.refresh(cx);
  }

  // ---- selecting

  pick(sel, cx) {
    this.sel = sel; this.diff = null; this.confirm = null;
    if (sel.kind === "commit") this.loadCommit(sel.sha, cx);
    else this.detail = null;
    cx.notify();
  }

  loadCommit(sha, cx) {
    this.detail = { sha, info: null, files: null };
    const root = this.root;
    cx.spawn(async (cx) => {
      try {
        const [show, files, stats] = await Promise.all([this.git(P.showArgs(sha)), this.git(P.filesArgs(sha)), this.git(P.statArgs(sha))]);
        if (this.detail?.sha !== sha || this.root !== root) return;
        this.detail = { sha, info: P.parseShow(show.stdout), files: P.parseNameStatus(files.stdout), stats: P.parseNumstat(stats.stdout) };
      } catch (e) {
        if (this.detail?.sha === sha) this.detail = { sha, error: String(e?.message ?? e), files: [] };
      }
      cx.notify();
    });
  }

  // A file's diff, in the lower half: `from` is "staged", "unstaged", "untracked" or a commit.
  openDiff(path, from, cx) {
    const root = this.root, on = this.on;
    this.diff = { title: path, from, rows: [], note: "Loading…" };
    cx.spawn(async (cx) => {
      let rows = [], note = null;
      try {
        if (from === "untracked") {
          const text = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
          if (text === null) note = "Can't show this file (binary, too large or unreadable)";
          else if (text.includes("\0")) note = "Binary file";
          else {
            const lines = text.slice(0, 400000).replace(/\n$/, "").split("\n");
            rows = P.diffRows(`@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join("\n")}`);
          }
        } else {
          const args = from === "staged" || from === "unstaged"
            ? ["--literal-pathspecs", "diff", ...(from === "staged" ? ["--cached"] : []), "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--", path]
            : P.commitDiffArgs(from, path);
          const r = await this.git(args);
          if (r.code !== 0) note = r.stderr.trim() || "git diff failed";
          else { rows = P.diffRows(r.stdout); if (!rows.length) note = /Binary files/.test(r.stdout) ? "Binary file" : "No text change"; }
        }
      } catch (e) { note = String(e?.message ?? e); }
      if (this.diff?.title === path && this.diff.from === from && this.root === root) this.diff = { title: path, from, rows, note };
      cx.notify();
    });
    cx.notify();
  }

  // ---- writing

  // What the panel showed when the click happened: a write is refused if it moved since.
  expect(refs) {
    return { branch: this.status.branch, oid: this.status.oid, ...(refs ? { refs } : {}) };
  }

  act(r, cx, after) {
    if (this.busy || !this.root) return;
    const root = this.root, on = this.on;
    this.busy = r.op; this.note = null; this.confirm = null;
    cx.spawn(async (cx) => {
      const git = async (args, o = {}) => {
        if (o.read) return exec("git", [...P.READ, ...args], { cwd: root, on });
        if (!o.net) return exec("git", args, { cwd: root, on, timeout: LONG });
        // Nobody is there to answer a password prompt: fail instead of waiting.
        try { return await exec("env", ["GIT_TERMINAL_PROMPT=0", "git", ...args], { cwd: root, on, timeout: LONG }); }
        catch { return exec("git", args, { cwd: root, on, timeout: LONG }); }
      };
      const result = await perform(r, git);
      if (this.root === root) {
        if (result.error) this.note = { text: result.error, error: true, at: Date.now() };
        else if (result.note) this.note = { text: result.note, error: false, at: Date.now() };
        if (!result.error) after?.();
      }
      this.busy = null; this.dirty = true;
      this.refresh(cx);
      cx.notify();
    });
    cx.notify();
  }

  remote(op, cx) {
    if (op === "push") {
      const to = pushTarget(this.status, this.refs.heads, this.remoteNames);
      if (!to) { this.note = { text: this.status.branch ? "No remote to push to" : "Not on a branch: nothing to push", error: true, at: Date.now() }; return cx.notify(); }
      return this.act({ op: "push", ...to, expect: this.expect() }, cx);
    }
    if (op === "pull" && !this.status.upstream) { this.note = { text: "This branch has no upstream to pull from", error: true, at: Date.now() }; return cx.notify(); }
    this.act({ op, expect: this.expect() }, cx);
  }

  commit(cx) {
    const message = this.input.value().trim();
    const staged = this.status.staged.length, all = staged === 0;
    if (!message || this.busy) return;
    if (all && !this.status.unstaged.length) { this.note = { text: "Nothing to commit", error: true, at: Date.now() }; return cx.notify(); }
    const key = this.draftKey();
    this.act({ op: "commit", message, all, expect: this.expect() }, cx, () => {
      this.input.set_value(""); this.message = ""; store(key, "");
    });
  }

  // A double click on a row: switch to the branch at that commit (the first local one not checked out).
  jump(sha, cx) {
    const head = (this.pills.get(sha) ?? []).find((p) => p.kind === "head" && !p.current);
    if (head) this.act({ op: "switch", branch: head.name, expect: this.expect() }, cx);
  }

  // ---- drawing

  color(t, n) {
    const palette = [t.ansi4, t.ansi5, t.ansi2, t.ansi3, t.ansi6, t.ansi1, t.ansi12, t.ansi13];
    return palette[n % palette.length];
  }

  avatar(name, t) {
    const palette = [t.ansi4, t.ansi2, t.ansi5, t.ansi3, t.ansi6, t.ansi1, t.ansi12, t.ansi10, t.ansi13, t.ansi11];
    const color = palette[Math.abs(P.hash(name)) % palette.length];
    return div().flex_none().w(AVATAR).h(AVATAR).rounded(AVATAR / 2).bg(color + "30").flex().items_center().justify_center()
      .text_size(8.5).font_semibold().text_color(color).child(P.initials(name));
  }

  // One line of the graph, as a shape: the same few make every row, so each is built once.
  path(x1, y1, x2, y2, loose) {
    const id = `${x1},${y1},${x2},${y2},${loose}`;
    let p = this.paths.get(id);
    if (!p) {
      const b = PathBuilder.stroke(1.5).move_to(x1, y1);
      if (x1 === x2) b.line_to(x2, y2);
      // Into a commit from above, the line leaves straight down and arrives level; out of one
      // to below, it leaves level and arrives straight down.
      else if (y1 === 0) b.cubic_bezier_to(x2, y2, x1, y2 * 0.7, x1, y2);
      else b.cubic_bezier_to(x2, y2, x2, y1, x2, y1 + (y2 - y1) * 0.3);
      if (loose) b.dash_array([2, 2]);
      p = b.build();
      if (this.paths.size > 4000) this.paths.clear();
      this.paths.set(id, p);
    }
    return p;
  }

  cell(row, commit, t) {
    const x = (lane) => PAD + Math.min(lane, LANES - 1) * LANE, ys = [0, ROW / 2, ROW];
    const color = this.color(t, row.color), mid = x(row.lane);
    const el = div().relative().w(PAD * 2 + (this.width - 1) * LANE).h(ROW).flex_none();
    for (const [a, ay, b, by, c, loose] of row.lines) {
      el.child(window.paint_path(this.path(x(a), ys[ay], x(b), ys[by], loose ? 1 : 0), this.color(t, c)).absolute().top(0).left(0).size_full());
    }
    const work = commit.sha === WORK, head = commit.sha === this.status.oid, merge = commit.parents.length > 1;
    // HEAD is a ring; the uncommitted row and a merge are hollow; the rest are dots.
    if (head) el.child(div().absolute().left(mid - 5).top(ROW / 2 - 5).w(10).h(10).rounded(5).bg(t.chrome).border(2).border_color(color));
    else if (work || merge) el.child(div().absolute().left(mid - 4).top(ROW / 2 - 4).w(8).h(8).rounded(4).bg(t.chrome).border(1.5).border_color(work ? t.muted : color));
    else el.child(div().absolute().left(mid - 3.5).top(ROW / 2 - 3.5).w(7).h(7).rounded(3.5).bg(color));
    return el;
  }

  pill(p, t, color) {
    const el = h_flex().flex_shrink(1).min_w(28).max_w(110).h(17).px(5).gap(3).items_center().rounded(4).text_size(10.5);
    if (p.current) el.bg(color).text_color(t.background).font_semibold();
    else if (p.kind === "head") el.border_1().border_color(color).text_color(t.foreground);
    else el.border_1().border_color(t.border).text_color(t.muted);
    if (p.kind === "tag") el.child(svg(ICON("tag")).size(9).flex_none());
    el.child(div().min_w(0).truncate().child(p.name));
    if (p.synced) el.child(svg(ICON("cloud")).size(9).flex_none().opacity(0.75));
    return el;
  }

  graphRow(c, row, t, wide, flat = false) {
    const work = c.sha === WORK, pills = this.pills.get(c.sha) ?? [];
    const selected = work ? this.sel.kind === "work" : this.sel.kind === "commit" && this.sel.sha === c.sha;
    const el = h_flex().w(wide > 0 ? wide : "auto").max_w_full().min_w(0).overflow_hidden().h(ROW).flex_none().pr(10).gap(6).items_center()
      .when(selected, (e) => e.bg(t.selected))
      .child(flat
        ? h_flex().w(80).flex_none().pl(12).gap(6).items_center()
          .child(div().w(7).h(7).flex_none().rounded(4).bg(this.color(t, row?.color ?? 0)))
          .child(div().text_size(10.5).text_color(t.dim).child(short(c.sha)))
        : this.cell(row, c, t));
    if (work) {
      const n = this.status.staged.length + this.status.unstaged.length;
      return el.child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(n ? `Uncommitted changes (${n})` : "No uncommitted changes"));
    }
    if (pills.length) el.child(h_flex().flex_shrink(1).min_w(0).max_w("52%").gap(4).items_center().overflow_hidden()
      .children(pills.slice(0, 2).map((p) => this.pill(p, t, this.color(t, row.color))))
      .when(pills.length > 2, (e) => e.child(div().flex_none().text_size(10.5).text_color(t.dim).child(`+${pills.length - 2}`))));
    return el.child(div().flex_1().min_w(0).truncate().text_color(c.parents.length > 1 ? t.muted : t.foreground).child(c.subject))
      .child(this.avatar(c.author, t))
      .child(div().flex_none().min_w(26).flex().justify_end().text_size(10.5).text_color(t.dim).child(P.ago(c.time)));
  }

  graph(t) {
    let commits = this.commits, rows = this.rows, root = this.root;
    // Searching: only the commits that match, without lanes (they wouldn't join up).
    const flat = Boolean(this.q);
    if (flat) {
      const keep = [];
      commits.forEach((c, i) => { if (c.sha !== WORK && commitMatches(c, (this.pills.get(c.sha) ?? []).map((p) => p.name), this.q)) keep.push(i); });
      commits = keep.map((i) => this.commits[i]); rows = keep.map((i) => this.rows[i]);
    }
    const n = commits.length;
    if (!root) return div().flex_1().min_h(0).p(14).text_color(t.dim).child(this.error ?? "Reading the repository…");
    const zoom = Number(settings()?.zoom) || 1;
    const wide = this.scroll.viewport_size?.().width || (this.size.width ?? 0) / zoom;
    return v_flex().flex_1().min_h(0)
      .child(div().flex_1().min_h(0).relative()
        .child(v_virtual_list("git-graph", n, ROW, (i) => commits[i].sha, (range) => {
          const out = [];
          for (let i = range.start; i < Math.min(n, range.end); i++) out.push(this.graphRow(commits[i], rows[i], t, wide, flat));
          return out;
        }).track_scroll(this.scroll).size_full()
          .on_item_click((sha, cx) => {
            if (root !== this.root || !this.index.has(sha)) return;
            const now = Date.now(), twice = this.click.key === sha && now - this.click.at < 400;
            this.click = { key: sha, at: now };
            if (twice && sha !== WORK) return this.jump(sha, cx);
            this.pick(sha === WORK ? { kind: "work" } : { kind: "commit", sha }, cx);
          }))
        .child(Scrollbar.vertical("git-graph").viewport_from_layout().absolute().inset_0())
        .when(flat && !n, (e) => e.child(div().absolute().top(0).left(0).right(0).p(14).text_color(t.dim)
          .child(this.more ? `No match in the ${this.commits.length - 1} commits loaded` : "No commit matches"))))
      .when(this.more, (el) => el.child(h_flex().id("git-more").flex_none().h(24).px(12).items_center().border_t(1).border_color(t.border)
        .text_size(11).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.loadMore(cx))
        .child(`${n - 1} commits shown · Load ${PAGE} more`)));
  }

  // A section heading in Refs and in the lower half.
  heading(t, label, count, extra) {
    return h_flex().h(24).flex_none().px(12).gap(6).items_center().text_size(10.5).text_color(t.dim)
      .child(div().font_semibold().child(label.toUpperCase())).child(div().child(String(count)))
      .child(div().flex_1()).children(extra ?? []);
  }

  // A small text or icon button.
  button(t, id, label, act, o = {}) {
    const off = Boolean(o.off || this.busy);
    return h_flex().id(id).flex_none().h(o.h ?? 22).px(o.icon && !label ? 4 : 7).gap(4).items_center().rounded(5).text_size(11)
      .text_color(off ? t.dim : o.danger ? t.ansi1 : t.muted)
      .when(Boolean(o.tip), (e) => e.tooltip(o.tip))
      .when(!off, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover).text_color(o.danger ? t.ansi1 : t.foreground)))
      .on_click((_e, cx) => { cx.stop_propagation(); if (!off) act(cx); cx.notify(); })
      .when(Boolean(o.icon), (e) => e.child(o.spin ? svg(ICON("spinner")).size(12).flex_none().spin(900) : svg(ICON(o.icon)).size(12).flex_none()))
      .when(Boolean(label), (e) => e.child(div().child(label)));
  }

  refRow(t, id, icon, name, right, o = {}) {
    return h_flex().id(id).h(24).flex_none().px(12).gap(7).items_center().text_size(12).cursor_pointer()
      .when(Boolean(o.selected), (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_click((e, cx) => { if (e.click_count >= 2 && o.twice) o.twice(cx); else o.click?.(cx); cx.notify(); })
      .child(svg(ICON(icon)).size(12).flex_none().text_color(o.current ? t.accent : t.dim))
      .child(div().flex_1().min_w(0).truncate().text_color(o.current ? t.foreground : t.muted).when(Boolean(o.current), (e) => e.font_semibold()).child(name))
      .children(right);
  }

  refsView(t) {
    if (!this.root) return div().flex_1().min_h(0).p(14).text_color(t.dim).child(this.error ?? "Reading the repository…");
    const q = this.q, has = (name) => nameMatches(name, q);
    const heads = this.refs.heads.filter((h) => has(h.name)), remotes = this.refs.remotes.filter((r) => has(r.name));
    const tags = this.refs.tags.filter((g) => has(g.name)), branch = this.status.branch;
    const selectSha = (sha) => (cx) => this.index.has(sha) ? this.pick({ kind: "commit", sha }, cx) : null;
    const isSel = (sha) => this.sel.kind === "commit" && this.sel.sha === sha;
    const count = (h) => [
      h.gone ? div().text_size(10.5).text_color(t.ansi1).child("upstream gone") : null,
      h.ahead ? div().text_size(10.5).text_color(t.muted).child(`↑${h.ahead}`) : null,
      h.behind ? div().text_size(10.5).text_color(t.muted).child(`↓${h.behind}`) : null,
      div().w(26).flex().justify_end().text_size(10.5).text_color(t.dim).child(P.ago(h.time)),
    ].filter(Boolean);
    const local = new Set(heads.map((h) => h.name));
    const byRemote = new Map();
    for (const r of remotes) { if (!byRemote.has(r.remote)) byRemote.set(r.remote, []); byRemote.get(r.remote).push(r); }
    const list = v_flex().id("git-refs").absolute().inset_0().overflow_y_scroll().pb(8)
      .child(this.heading(t, "Branches", heads.length))
      .children(heads.map((h) => this.refRow(t, `ref-h-${h.name}`, h.name === branch ? "check" : "branch", h.name,
        [...count(h), h.name !== branch ? this.button(t, `sw-${h.name}`, "Switch", (cx) => this.act({ op: "switch", branch: h.name, expect: this.expect() }, cx), { h: 20 }) : null].filter(Boolean),
        { current: h.name === branch, selected: isSel(h.sha), click: selectSha(h.sha), twice: h.name !== branch ? (cx) => this.act({ op: "switch", branch: h.name, expect: this.expect() }, cx) : null })));
    for (const [remote, list2] of byRemote) {
      list.child(this.heading(t, remote, list2.length));
      list.children(list2.map((r) => this.refRow(t, `ref-r-${r.name}`, "cloud", r.branch,
        [!local.has(r.branch) ? this.button(t, `co-${r.name}`, "Check out", (cx) => this.act({ op: "track", name: r.name, expect: this.expect() }, cx), { h: 20, tip: `A local ${r.branch} tracking ${r.name}` }) : null,
          div().w(26).flex().justify_end().text_size(10.5).text_color(t.dim).child(P.ago(r.time))].filter(Boolean),
        { selected: isSel(r.sha), click: selectSha(r.sha) })));
    }
    if (tags.length) {
      list.child(this.heading(t, "Tags", tags.length));
      list.children([...tags].sort((a, b) => b.time - a.time).map((g) => this.refRow(t, `ref-t-${g.name}`, "tag", g.name,
        [div().w(26).flex().justify_end().text_size(10.5).text_color(t.dim).child(P.ago(g.time))], { selected: isSel(g.sha), click: selectSha(g.sha) })));
    }
    const stashes = this.stashes.filter((s) => has(s.subject));
    list.child(this.heading(t, "Stashes", stashes.length));
    list.children(stashes.map((s) => {
      const exp = this.expect([[s.ref, s.sha]]);
      const sure = this.confirm?.kind === "drop" && this.confirm.ref === s.ref && this.confirm.sha === s.sha;
      return this.refRow(t, `ref-s-${s.sha}`, "stash", s.subject.replace(/^On [^:]+: /, ""), sure
        ? [div().text_size(10.5).text_color(t.ansi1).child("Drop it?"),
          this.button(t, `sd-y-${s.sha}`, "Drop", (cx) => this.act({ op: "stash-drop", ref: s.ref, expect: exp }, cx), { h: 20, danger: true }),
          this.button(t, `sd-n-${s.sha}`, "Keep", () => { this.confirm = null; }, { h: 20 })]
        : [this.button(t, `sa-${s.sha}`, "Apply", (cx) => this.act({ op: "stash-apply", ref: s.ref, expect: exp }, cx), { h: 20, tip: "Apply and keep the stash" }),
          this.button(t, `sp-${s.sha}`, "Pop", (cx) => this.act({ op: "stash-pop", ref: s.ref, expect: exp }, cx), { h: 20, tip: "Apply and drop the stash" }),
          this.button(t, `sx-${s.sha}`, "Drop", () => { this.confirm = { kind: "drop", ref: s.ref, sha: s.sha }; }, { h: 20 })],
        { selected: this.sel.kind === "stash" && this.sel.sha === s.sha, click: (cx) => { this.pick({ kind: "stash", sha: s.sha }, cx); this.loadCommit(s.sha, cx); } });
    }));
    return div().flex_1().min_h(0).relative().child(list).child(Scrollbar.vertical("git-refs").absolute().inset_0());
  }

  // A changed file, in the lower half: mark, name, folder, its line counts and its actions.
  fileRow(t, f, from, actions) {
    const parts = f.path.split("/"), name = parts.pop();
    const mark = f.mark, color = mark === "A" || mark === "U" ? t.ansi2 : mark === "D" || mark === "!" ? t.ansi1 : t.ansi3;
    const id = `f-${from}-${f.path}`;
    return h_flex().id(id).h(24).flex_none().px(12).gap(7).items_center().text_size(12).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.openDiff(f.path, from === "unstaged" && mark === "U" ? "untracked" : from, cx))
      .child(div().w(10).flex_none().text_size(11).font_semibold().text_color(color).child(mark === "U" ? "U" : mark))
      .child(h_flex().flex_1().min_w(0).gap(6)
        .child(div().flex_shrink(0).max_w("70%").truncate().text_color(t.foreground).child(name))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(parts.join("/"))))
      .when(Boolean(f.stat), (e) => e.child(h_flex().flex_none().gap(4).text_size(10.5)
        .when(f.stat.add > 0, (x) => x.child(div().text_color(t.ansi2).child(`+${f.stat.add}`)))
        .when(f.stat.del > 0, (x) => x.child(div().text_color(t.ansi1).child(`−${f.stat.del}`)))))
      .when(actions.length > 0, (e) => e.child(h_flex().flex_none().gap(1).children(actions)));
  }

  work(t) {
    const st = this.status, staged = st.staged, unstaged = st.unstaged, exp = () => this.expect();
    const n = staged.length || unstaged.length, all = staged.length === 0;
    const can = Boolean(this.message.trim()) && n > 0 && !this.busy;
    const conf = this.confirm?.kind === "discard-all" ? this.confirm : null;
    const files = v_flex().id("git-work").absolute().inset_0().overflow_y_scroll().pb(6);
    if (!staged.length && !unstaged.length) files.child(div().px(12).py(10).text_color(t.dim).text_size(12).child("Nothing to commit: the working tree is clean"));
    if (staged.length) {
      files.child(this.heading(t, "Staged", staged.length, [this.button(t, "unstage-all", "Unstage all", (cx) => this.act({ op: "unstage", paths: [], expect: exp() }, cx), { h: 20 })]));
      files.children(staged.slice(0, FILES).map((f) => this.fileRow(t, f, "staged", [
        this.button(t, `un-${f.path}`, null, (cx) => this.act({ op: "unstage", paths: [f.path], expect: exp() }, cx), { icon: "minus", tip: "Unstage", h: 20 }),
      ])));
    }
    if (unstaged.length) {
      files.child(this.heading(t, "Changes", unstaged.length, [
        this.button(t, "discard-all", "Discard all…", () => { this.confirm = { kind: "discard-all", untracked: false }; }, { h: 20 }),
        this.button(t, "stage-all", "Stage all", (cx) => this.act({ op: "stage", paths: [], expect: exp() }, cx), { h: 20 }),
      ]));
      if (conf) files.child(v_flex().mx(10).my(4).p(8).gap(6).rounded(6).border_1().border_color(t.ansi1 + "80").text_size(11.5)
        .child(div().text_color(t.foreground).child("Discard every change? They are saved as one stash you can apply again from Refs › Stashes."))
        .child(h_flex().id("dis-untracked").gap(6).items_center().cursor_pointer().on_click((_e, cx) => { conf.untracked = !conf.untracked; cx.notify(); })
          .child(div().w(12).h(12).rounded(3).border_1().border_color(t.input).flex().items_center().justify_center()
            .when(conf.untracked, (e) => e.bg(t.accent).child(svg(ICON("check")).size(10).text_color(t.accent_foreground))))
          .child(div().text_color(t.muted).child("Also remove untracked files (into the same stash)")))
        .child(h_flex().gap(6).justify_end()
          .child(this.button(t, "dis-no", "Cancel", () => { this.confirm = null; }))
          .child(this.button(t, "dis-yes", "Discard all", (cx) => this.act({ op: "discard-all", untracked: conf.untracked, expect: exp() }, cx), { danger: true }))));
      files.children(unstaged.slice(0, FILES).map((f) => this.fileRow(t, f, "unstaged", [
        this.button(t, `dis-${f.path}`, null, (cx) => this.act({ op: "discard", path: f.path, expect: exp() }, cx), { icon: "discard", tip: "Discard (kept as a stash)", h: 20 }),
        this.button(t, `st-${f.path}`, null, (cx) => this.act({ op: "stage", paths: [f.path], expect: exp() }, cx), { icon: "plus", tip: "Stage", h: 20 }),
      ])));
    }
    if (staged.length > FILES || unstaged.length > FILES) files.child(div().px(12).py(4).text_size(11).text_color(t.dim).child(`Showing the first ${FILES} files of each list`));
    const label = this.busy === "commit" ? "Committing…" : all ? `Commit all (${unstaged.length})` : `Commit (${staged.length})`;
    return v_flex().size_full().min_h(0)
      .child(div().flex_1().min_h(0).relative().child(files).child(Scrollbar.vertical("git-work").absolute().inset_0()))
      .child(v_flex().flex_none().p(8).gap(6).border_t(1).border_color(t.border)
        .child(div().id("git-message").w_full().px(8).py(5).rounded(6).border_1().border_color(t.border).cursor_text()
          .on_key_down((e, cx) => { if (e.key === "enter" && e.modifiers?.platform) { cx.stop_propagation(); this.commit(cx); } })
          .child(Textarea.new(this.input).w_full().text_size(12).text_color(t.foreground)))
        .child(h_flex().id("git-commit").h(28).rounded(6).items_center().justify_center().text_size(12)
          .bg(can ? t.solid : t.raised).text_color(can ? t.solid_foreground : t.dim).when(can, (e) => e.cursor_pointer())
          .on_click((_e, cx) => this.commit(cx)).child(label)));
  }

  commitDetail(t) {
    const d = this.detail, stash = this.sel.kind === "stash";
    if (!d) return div();
    if (d.error) return div().p(12).text_color(t.ansi1).text_size(12).child(d.error);
    if (!d.info) return div().p(12).text_color(t.dim).text_size(12).child("Loading…");
    const i = d.info, [subject, ...body] = i.message.split("\n");
    const meta = `${i.author} · ${P.when(i.time)}${i.parents.length > 1 ? ` · merge of ${i.parents.map(short).join(" + ")}` : ""}`;
    const list = v_flex().id("git-commit-detail").absolute().inset_0().overflow_y_scroll().pb(8)
      .child(v_flex().px(12).pt(10).pb(6).gap(4)
        .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(subject || "(no message)"))
        .when(body.join("\n").trim().length > 0, (e) => e.child(div().text_size(11.5).text_color(t.muted).whitespace_normal().child(body.join("\n").trim())))
        .child(h_flex().gap(6).text_size(10.5).text_color(t.dim)
          .child(div().font_family(settings().font_family ?? "monospace").child(short(i.sha)))
          .child(div().flex_1().min_w(0).truncate().child(meta))))
      .child(this.heading(t, "Files", d.files.length))
      .children(d.files.slice(0, FILES).map((f) => this.fileRow(t, { ...f, stat: d.stats?.[f.path] }, d.sha, [])));
    if (d.files.length > FILES) list.child(div().px(12).py(4).text_size(11).text_color(t.dim).child(`Showing the first ${FILES} of ${d.files.length} files`));
    if (stash) {
      const s = this.stashes.find((x) => x.sha === d.sha);
      if (s) list.child(h_flex().px(12).pt(6).gap(4)
        .child(this.button(t, "d-apply", "Apply", (cx) => this.act({ op: "stash-apply", ref: s.ref, expect: this.expect([[s.ref, s.sha]]) }, cx))));
    }
    return div().size_full().relative().child(list).child(Scrollbar.vertical("git-commit-detail").absolute().inset_0());
  }

  diffView(t) {
    const d = this.diff, size = Math.max(10, (settings().font_size ?? 12) - 1), rh = Math.ceil(size * 1.7);
    const rows = d.rows;
    return v_flex().size_full().min_h(0)
      .child(h_flex().h(28).flex_none().px(6).gap(6).items_center().border_b(1).border_color(t.border)
        .child(this.button(t, "diff-back", null, () => { this.diff = null; }, { icon: "back", tip: "Back" }))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.foreground).child(d.title))
        .child(div().text_size(10.5).text_color(t.dim).child(d.from === "staged" ? "staged" : d.from === "unstaged" ? "not staged" : d.from === "untracked" ? "new file" : short(d.from))))
      .child(d.note && !rows.length
        ? div().p(12).text_size(12).text_color(t.dim).child(d.note)
        : div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "monospace").text_size(size)
          .child(v_virtual_list("git-diff", rows.length, rh, (i) => String(i), (range) => rows.slice(range.start, range.end).map((r) =>
            r.kind === "@"
              ? div().w_full().h(rh).px(8).truncate().bg(t.raised).text_color(t.dim).child(r.text)
              : h_flex().w_full().h(rh).gap(8).when(r.kind === "+", (e) => e.bg(t.ansi2 + "1c")).when(r.kind === "-", (e) => e.bg(t.ansi1 + "1c"))
                .child(div().w(34).flex_none().text_right().text_color(t.dim).child(String(r.now ?? r.old ?? "")))
                .child(div().flex_1().min_w(0).truncate().text_color(r.kind === "" ? t.dim : t.foreground).child(r.text || " ")))).size_full())
          .child(Scrollbar.vertical("git-diff").viewport_from_layout().absolute().inset_0()));
  }

  lower(t) {
    if (this.diff) return this.diffView(t);
    if (this.sel.kind === "work") return this.work(t);
    return this.commitDetail(t);
  }

  header(t) {
    const st = this.status, to = pushTarget(st, this.refs.heads, this.remoteNames);
    const branch = st.branch ?? (st.oid ? `detached at ${short(st.oid)}` : this.root ? "no commits yet" : "");
    // Styled like the work panel's (Jira, GitHub) header and tabs, so the three read as one toolbar.
    const tab = (view, label) => div().id(`git-view-${view}`).px(9).py(3).rounded(6).text_size(12).cursor_pointer()
      .text_color(this.view === view ? t.foreground : t.muted).when(this.view === view, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.view = view; store("git.view", view); cx.notify(); }).child(label);
    const off = !this.root;
    return v_flex().flex_none().border_b(1).border_color(t.border)
      .child(h_flex().h(42).px(10).gap(4).flex_none().items_center().border_b(1).border_color(t.border)
        .child(svg(ICON("git")).w(16).h(16).flex_none().text_color(t.foreground))
        .child(div().pl(2).font_semibold().text_size(13).child("Git"))
        .child(div().w(6))
        .child(tab("graph", "Graph")).child(tab("refs", "Refs"))
        .child(div().flex_1())
        .child(this.button(t, "git-fetch", null, (cx) => this.remote("fetch", cx), { icon: "fetch", spin: this.busy === "fetch", tip: "Fetch every remote", off }))
        .child(this.button(t, "git-pull", st.behind ? String(st.behind) : null, (cx) => this.remote("pull", cx), { icon: "pull", spin: this.busy === "pull", tip: st.upstream ? `Pull from ${st.upstream} (fast-forward only)` : "No upstream", off: off || !st.upstream }))
        .child(this.button(t, "git-push", st.ahead ? String(st.ahead) : null, (cx) => this.remote("push", cx), { icon: "push", spin: this.busy === "push", tip: to ? `Push to ${to.remote}/${to.remoteBranch}${to.track ? " (and track it)" : ""}` : "Nowhere to push", off: off || !to }))
        .child(this.button(t, "git-refresh", null, (cx) => { this.dirty = true; this.refresh(cx); }, { icon: "refresh", spin: this.reading && !this.busy, tip: "Refresh", off })))
      // The repo picker, a field like the GitHub panel's search box.
      .child(h_flex().px(10).pt(8).pb(2).flex_none().child(
        h_flex().id("git-repo").flex_1().min_w(0).h(28).px(8).gap(6).items_center().rounded(6).border(1)
          .border_color(this.menu ? t.accent : t.input).bg(t.background).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.openMenu(cx))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(this.repoPick || this.root ? t.foreground : t.muted)
            .child(this.repoPick?.name ?? (this.root ? base(this.root) : "Choose a repo")))
          .when(!this.repoPick && Boolean(this.root), (e) => e.child(div().flex_none().text_size(10.5).text_color(t.dim).child("focused terminal")))
          // Which clone: the same repo can be checked out in several folders, each on its own branch.
          .when(Boolean(this.repoPick?.path), (e) => e.child(div().flex_shrink(1).min_w(0).max_w(180).truncate().text_size(10.5).text_color(t.dim)
            .child(this.repoPick.path.replace(home().replace(/\\/g, "/"), "~"))))
          .child(svg(ICON("chevron-down")).size(12).flex_none().text_color(t.dim))))
      .child(h_flex().px(10).pt(4).pb(2).flex_none().child(
        h_flex().flex_1().h(28).px(8).gap(6).rounded(6).border(1).border_color(t.input).bg(t.background).items_center()
          .child(Input.new(this.find).flex_1().h_full().text_size(12).text_color(t.foreground))
          .when(Boolean(this.q), (e) => e.child(div().id("git-find-clear").w(20).h(20).flex_none().flex().items_center().justify_center()
            .rounded(10).text_size(12).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { this.find.set_value(""); this.q = ""; cx.notify(); }).child("✕")))))
      .child(h_flex().h(30).px(12).gap(6).items_center()
        .child(svg(ICON("branch")).size(12).flex_none().text_color(t.dim))
        .child(div().flex_shrink(1).min_w(0).truncate().text_size(12).text_color(t.foreground).child(branch))
        .when(Boolean(st.upstream), (e) => e.child(div().flex_shrink(1).min_w(0).truncate().text_size(10.5).text_color(t.dim)
          .child(`${st.upstream}${st.ahead || st.behind ? ` ↑${st.ahead} ↓${st.behind}` : ""}`)))
        .child(div().flex_1()));
  }

  // A pane the work toolbar opened (props {pane: true, dock}) sizes itself once to the width asked for, then keeps
  // the width it has in shared "work.pane.width" for the next tool pane.
  paneSize(size, cx) {
    const p = props();
    if (!p?.pane || checking()) return;
    const w = size.width / (Number(settings()?.zoom) || 1);
    if (p.dock && !this.docked) {
      this.docked = true;
      const done = recall(`dock.${p.dock.id}`);
      store(`dock.${p.dock.id}`, "1");
      const me = panes().find((x) => x.focused && x.mod === MOD);
      // Docked on the right: its left border moves right to narrow it, left to widen it, to the width asked for.
      if (!done && me && Math.abs(w - p.dock.width) > 4) { const d = w - p.dock.width; run("pane.resize", { direction: d > 0 ? "right" : "left", pane: me.pane, px: Math.round(Math.abs(d)) }); return; }
    }
    this.widthTimer?.cancel();
    this.widthTimer = cx.timer.after(600, () => { if (Math.abs((Number(shared("work.pane.width")) || 0) - w) > 4) setShared("work.pane.width", Math.round(w)); });
  }

  render(cx) {
    const t = theme(), zoom = Number(settings()?.zoom) || 1;
    if (!checking() && JSON.stringify(this.loc()) !== this.at?.key && this.shows()) this.refresh(cx);
    const height = (this.size.height || 600) / zoom;
    const lowerPx = Math.max(LEAST, Math.min(height - HEAD_PX - LEAST, height * this.split));
    return v_flex().id("git-root").relative().size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .bg(t.chrome).when(!props()?.pane, (el) => el.border_l(1).border_color(t.border))
      .on_size_change((size, cx) => { this.size = size; this.paneSize(size, cx); cx.notify(); })
      .on_window_mouse_move((e, cx) => {
        if (!this.drag) return;
        if (e.pressed_button !== "left") { this.drag = null; store("git.split", String(this.split)); return; }
        const h = this.size.height || 1;
        this.split = Math.max(0.15, Math.min(0.85, this.drag.split - (e.position.y - this.drag.y) / h));
        cx.notify();
      })
      .on_window_mouse_up("left", () => { if (this.drag) { this.drag = null; store("git.split", String(this.split)); } })
      .child(this.header(t))
      .child(this.view === "refs" ? this.refsView(t) : this.graph(t))
      .child(div().id("git-split").h(5).flex_none().border_t(1).border_color(t.border).cursor_row_resize().hover((s) => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => { this.drag = { y: e.position.y, split: this.split }; cx.stop_propagation(); }))
      .when(Boolean(this.note), (e) => e.child(div().flex_none().px(12).py(4).text_size(11).whitespace_normal()
        .text_color(this.note.error ? t.ansi1 : t.muted).when(this.note.error, (n) => n.bg(t.ansi1 + "14")).child(this.note.text)))
      .child(div().h(lowerPx).flex_none().min_h(0).relative().child(this.lower(t)))
      .when(this.menu, (e) => e.child(this.repoMenu(t)));
  }

  async close() {
    this.watching = null;
    this.watchPending?.cancel();
  }
}
