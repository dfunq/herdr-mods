// Copyright 2026 the herdr-sessions authors (maboch/herdr-sessions, mods/sessions-chrome/sessions.js)
// Licensed under the Apache License, Version 2.0: see LICENSE.apache-2.0 and NOTICE in this folder.
// Modified for herdr-mods: the pure parts moved to logic.js; this file keeps what talks to the app.
// Changed: the app's age on Windows comes from PowerShell (theirs skipped auto-restore there); the
// start a restore was done for is kept as a time, give or take 5 s, so a second copy of the block
// (or a mod reload) doesn't restore again; pane opening is one helper (openPane). Restore starts again only
// agents, shells and interactive programs; any other saved command gets a shell in its folder (holdCommands). On Windows, where herdr
// reports only a terminal's shell, the agent running in it is found in Windows' process list (liveTerminals),
// read once per restore; a program restored there starts inside PowerShell (-NoExit), so its pane stays.
// Auto-restore does nothing when herdr core kept agents running through an app restart (liveAgents): it is for
// after herdr itself started again, and reconciling a live layout against an old snapshot opened extra terminals.
//
// Save and restore every space, tab and running program, on this computer and
// on connected machines. AI agents come back with their own "continue last
// session" flag (claude --continue, codex resume --last, ...).
//
// A snapshot is plain JSON in herdr-app's folder, sessions.json. Auto-restore
// is an app setting: settings.json -> sessions.auto_restore.

import {
  appHome, exec, home, machines, notify, panes, readTextFile, setShared,
  shared, spaces, terminals, writeTextFile, window,
} from "herdr";
import {
  buildSnapshot, countPrograms, findSpace, findTab, liveAgents, parseEtime, parseSnapshot, POSIX_SHELL,
  continueRows, holdCommands, restoreArgv, sameProgram, shellFromSnapshot, shellFromTerminals, stripEmpty, windowsShell, withChildAgents, withContinueEdit,
} from "./logic.js";

let busy = null;   // "save" | "restore" while an operation runs
let appBin = null; // the herdr-app CLI, for commands that return ids

const file = () => `${appHome()}/sessions.json`;
const settingsFile = () => `${appHome()}/settings.json`;
const onWindows = () => window()?.platform === "windows";
const wait = (cx, ms) => new Promise((resolve) => cx.timer.after(ms, () => resolve()));

async function readSnapshot() {
  try {
    return parseSnapshot(await readTextFile(file()));
  } catch {
    return null;
  }
}

async function readSettings() {
  const raw = await readTextFile(settingsFile());
  if (!raw) return { raw, data: {} };
  return { raw, data: JSON.parse(raw) };
}

export async function autoRestoreEnabled() {
  try {
    return Boolean((await readSettings()).data?.sessions?.auto_restore);
  } catch {
    return false;
  }
}

// Changes settings.json with change(data) -> next data, retrying when the Settings screen wrote it meanwhile.
async function updateSettings(change) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const { raw, data } = await readSettings();
      const next = change(JSON.parse(JSON.stringify(data)));
      await writeTextFile(settingsFile(), JSON.stringify(next, null, 2) + "\n", raw);
      return next;
    } catch {
      // The Settings screen may have written settings.json meanwhile: read again.
    }
  }
  return null;
}

export async function setAutoRestore(on) {
  const next = await updateSettings((data) => ({ ...data, sessions: { ...(data.sessions ?? {}), auto_restore: Boolean(on) } }));
  if (!next) {
    notify({ title: "Couldn't change auto-restore", body: "settings.json could not be written.", level: "error" });
    return false;
  }
  setShared("sessions.auto_restore", Boolean(on));
  notify({
    title: on ? "Auto-restore on" : "Auto-restore off",
    body: on ? "Saved sessions will come back when Herdr starts." : "Saved sessions stay until you restore them yourself.",
    level: "info",
  });
  return true;
}

// The agents and their continue flags, for Work settings › Sessions (shared sessions.continue_rows).
export async function publishContinue(data) {
  if (data === undefined) {
    try { data = (await readSettings()).data; } catch { data = {}; }
  }
  setShared("sessions.continue_rows", continueRows(data));
}

// One edit from Work settings › Sessions, sent as shared sessions.continue_edit
// ({agent, flags} | {agent, off: true} | {agent, reset: true}) and then the `continue` command.
export async function editContinue(edit) {
  if (!edit || typeof edit.agent !== "string" || !edit.agent) return false;
  const next = await updateSettings((data) => withContinueEdit(data, edit.agent, edit));
  if (!next) {
    notify({ title: "Couldn't change continue flags", body: "settings.json could not be written.", level: "error" });
    await publishContinue();
    return false;
  }
  await publishContinue(next);
  return true;
}

// Windows' process list ([{pid, ppid, name, cmd}]), or [] when it can't be read.
async function processList() {
  try {
    const script = "Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{pid=[int]$_.ProcessId;"
      + "ppid=[int]$_.ParentProcessId;name=$_.Name;cmd=$_.CommandLine} } | ConvertTo-Json -Compress";
    const r = await exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 15000 });
    if (r.code !== 0) return [];
    const list = JSON.parse(String(r.stdout).trim() || "[]");
    return Array.isArray(list) ? list : [list];
  } catch {
    return [];
  }
}

// herdr's terminals, and on Windows the agents running in their shells (herdr reports only the shell there).
// A restore passes its ctx: the process list is read once per restore, not once per tab.
async function liveTerminals(ctx = null) {
  const all = terminals();
  if (!onWindows() || !all.some((t) => t?.pid && !t?.foreground?.argv?.length)) return all;
  const list = ctx ? await (ctx.processes ??= processList()) : await processList();
  return withChildAgents(all, list);
}

// Seconds since the app started (exec's parent), or null where that can't be told.
async function appAge() {
  try {
    if (onWindows()) {
      const script = "$p=(Get-CimInstance Win32_Process -Filter \"ProcessId=$PID\").ParentProcessId;"
        + "[int]((Get-Date)-(Get-Process -Id $p).StartTime).TotalSeconds";
      const r = await exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 15000 });
      const n = Number(String(r.stdout).trim());
      return r.code === 0 && Number.isFinite(n) ? n : null;
    }
    const r = await exec("sh", ["-c", 'ps -o etime= -p "$PPID"']);
    return parseEtime(r.stdout);
  } catch {
    return null;
  }
}

async function cli() {
  if (appBin) return appBin;
  const candidates = onWindows() ? ["herdr-app"] : ["herdr-app", `${home()}/.local/bin/herdr-app`, "/Applications/Herdr.app/Contents/MacOS/herdr-app"];
  for (const candidate of candidates) {
    try {
      const r = await exec(candidate, ["--version"]);
      if (r.code === 0) {
        appBin = candidate;
        return candidate;
      }
    } catch {}
  }
  throw new Error("herdr-app was not found in PATH.");
}

// Runs an app command through the app's own CLI so the result names the new
// space, tab, pane and terminal. `run()` only returns null.
async function appDo(command, args = {}) {
  const binary = await cli();
  const r = await exec(binary, ["do", command, JSON.stringify(stripEmpty(args))]);
  let parsed = null;
  try { parsed = JSON.parse(r.stdout || "null"); } catch {}
  if (r.code !== 0 || parsed?.error) {
    const reason = parsed?.error?.message ?? parsed?.error ?? (r.stderr || r.stdout || "command failed");
    throw new Error(`${command}: ${String(reason).trim().split("\n").slice(-2).join(" ")}`);
  }
  return parsed && typeof parsed === "object" ? parsed : {};
}

const panesOfTab = (tabId) => panes().filter((p) => p.tab === tabId && p.terminal);
const paneOf = (out, fallback = null) => out.pane ?? panes().find((p) => p.terminal === out.terminal)?.pane ?? fallback;
const paneKey = (tabId, index) => `${tabId}:${index}`;

async function shellForMachine(snapshot, machine, cache) {
  const key = machine ?? null;
  if (cache.has(key)) return cache.get(key);
  let shell = shellFromSnapshot(snapshot, key) ?? shellFromTerminals(terminals(), key);
  if (!shell && key) {
    // The snapshot may only hold agent panes; ask the machine for its shell.
    try {
      const r = await exec("sh", ["-c", 'printf %s "$SHELL"'], { on: key });
      const name = r.stdout.trim();
      if (r.code === 0 && POSIX_SHELL.test(name)) shell = name;
    } catch {}
  }
  cache.set(key, shell);
  return shell;
}

function noteError(ctx, savedTab, error) {
  const where = [ctx?.spaceName, savedTab?.name].filter(Boolean).join(" / ");
  const reason = String(error?.message ?? error).replace(/\s+/g, " ").trim();
  const text = where ? `${where}: ${reason}` : reason;
  if (text) ctx.errors.push(text);
}

export async function sessionSummary() {
  const snapshot = await readSnapshot();
  if (!snapshot) return null;
  return { saved_at: snapshot.saved_at, spaces: snapshot.spaces.length, programs: countPrograms(snapshot) };
}

export async function saveSession(cx) {
  if (busy) return;
  busy = "save";
  setShared("sessions.busy", "save");
  cx?.notify();
  try {
    const snapshot = buildSnapshot({ spaces: spaces(), panes: panes(), terminals: await liveTerminals(), now: Date.now() });
    if (!snapshot.spaces.length) throw new Error("There are no spaces with running programs to save.");
    const text = JSON.stringify(snapshot, null, 2) + "\n";
    for (let attempt = 0; ; attempt++) {
      const raw = await readTextFile(file());
      try {
        await writeTextFile(file(), text, raw);
        break;
      } catch (error) {
        if (attempt >= 2) throw error;
      }
    }
    setShared("sessions.saved_at", snapshot.saved_at);
    const programs = countPrograms(snapshot);
    notify({
      title: "Sessions saved",
      body: `${snapshot.spaces.length} ${snapshot.spaces.length === 1 ? "space" : "spaces"} · ${programs} ${programs === 1 ? "program" : "programs"}`,
      level: "success",
    });
  } catch (error) {
    notify({ title: "Couldn't save sessions", body: String(error?.message ?? error), level: "error" });
  } finally {
    busy = null;
    setShared("sessions.busy", null);
    cx?.notify();
  }
}

async function addPane(basePane, saved, settings, ctx, savedTab, index) {
  const argv = restoreArgv(saved, settings, ctx, true);
  await appDo("pane.focus", { pane: basePane });
  let out;
  try {
    out = await appDo("terminal.open", stripEmpty({ argv, folder: saved.cwd || undefined, place: "right" }));
  } catch {
    out = await appDo("pane.split", stripEmpty({ direction: "right", pane: basePane, argv }));
  }
  ctx.panes++;
  const pane = paneOf(out, basePane);
  if (out.tab) ctx.tabIds.set(savedTab.id, out.tab);
  ctx.paneIds.set(paneKey(savedTab.id, index), pane);
  return pane;
}

// Opens the saved pane `i` beside `base`, or as a new tab's first pane when there's no base.
async function openPane(base, savedTab, i, settings, ctx) {
  const saved = savedTab.panes[i];
  if (base) return addPane(base, saved, settings, ctx, savedTab, i);
  const out = await appDo("terminal.open", stripEmpty({
    argv: restoreArgv(saved, settings, ctx, true),
    folder: saved.cwd || undefined,
    place: "tab",
  }));
  ctx.panes++;
  const pane = paneOf(out);
  if (out.tab) ctx.tabIds.set(savedTab.id, out.tab);
  ctx.paneIds.set(paneKey(savedTab.id, i), pane);
  return pane;
}

async function createTab(spaceId, savedTab, settings, ctx) {
  const first = savedTab.panes[0];
  const out = await appDo("tab.new", stripEmpty({
    space: spaceId,
    name: savedTab.named ? savedTab.name : undefined,
    folder: first?.cwd || undefined,
    argv: first ? restoreArgv(first, settings, ctx) : undefined,
  }));
  ctx.tabs++;
  const tabId = out.tab;
  ctx.tabIds.set(savedTab.id, tabId);
  let base = null;
  if (first) {
    ctx.panes++;
    base = paneOf(out);
    ctx.paneIds.set(paneKey(savedTab.id, 0), base);
  }
  for (let i = 1; i < savedTab.panes.length; i++) {
    try {
      base = await openPane(base, savedTab, i, settings, ctx);
    } catch (error) {
      noteError(ctx, savedTab, error);
    }
  }
  await applyTabExtras(tabId, savedTab, ctx);
  return { tabId, base };
}

async function restoreTabPanes(spaceId, savedTab, settings, ctx, claimedTabs) {
  const current = spaces().find((s) => s.id === spaceId);
  if (!current) return null;
  const tab = findTab(current, savedTab, claimedTabs);
  if (!tab) {
    const created = await createTab(spaceId, savedTab, settings, ctx);
    if (created?.tabId) claimedTabs.add(created.tabId);
    return created;
  }
  claimedTabs.add(tab.id);
  ctx.tabIds.set(savedTab.id, tab.id);
  const currentPanes = panesOfTab(tab.id);
  const used = new Set();
  const all = await liveTerminals(ctx);
  const terminalFor = (pane) => all.find((t) => t.address === pane.terminal) ?? null;
  let base = (currentPanes.find((p) => p.focused) ?? currentPanes[0])?.pane ?? null;
  for (let i = 0; i < savedTab.panes.length; i++) {
    const saved = savedTab.panes[i];
    const found = currentPanes.find((pane) => !used.has(pane.pane) && sameProgram(saved, pane, terminalFor(pane)));
    if (found) {
      used.add(found.pane);
      ctx.skipped++;
      ctx.paneIds.set(paneKey(savedTab.id, i), found.pane);
      if (!base) base = found.pane;
      continue;
    }
    try {
      base = await openPane(base, savedTab, i, settings, ctx);
    } catch (error) {
      noteError(ctx, savedTab, error);
    }
  }
  await applyTabExtras(tab.id, savedTab, ctx);
  return { tabId: tab.id, base };
}

async function applyTabExtras(tabId, savedTab, ctx) {
  if (!tabId) return;
  const zoomed = savedTab.panes.findIndex((p) => p.zoomed);
  if (zoomed !== -1) {
    const pane = ctx.paneIds.get(paneKey(savedTab.id, zoomed));
    if (pane) {
      try { await appDo("pane.zoom", { pane }); } catch {}
    }
  }
  if (savedTab.settled) {
    try { await appDo("tab.settle", { id: tabId }); } catch {}
  }
}

async function waitForMachines(cx, snapshot) {
  // null is this computer; its document must be ready before matching saved ids.
  const names = [null, ...new Set(snapshot.spaces.map((s) => s.machine).filter(Boolean))];
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const waiting = names.filter((name) => {
      const machine = machines().find((m) => (m.name ?? null) === name);
      return !machine || machine.layout === "loading";
    });
    if (!waiting.length) return;
    await wait(cx, 200);
  }
}

async function restoreSpace(savedSpace, settings, ctx, claimed, auto) {
  if (savedSpace.machine) {
    const machine = machines().find((m) => m.name === savedSpace.machine);
    if (!machine || machine.layout !== "ready") {
      if (!auto) ctx.errors.push(`${savedSpace.machine}: machine unavailable`);
      return false;
    }
  }
  const before = ctx.panes + ctx.tabs + ctx.spaces;
  const space = findSpace(savedSpace, spaces(), panes(), claimed);
  let spaceId, rest, claimedTabs;
  if (!space) {
    const firstTab = savedSpace.tabs[0];
    if (!firstTab || !firstTab.panes.length) return false;
    const first = firstTab.panes[0];
    const out = await appDo("space.new", stripEmpty({
      name: savedSpace.named ? savedSpace.name : undefined,
      folder: first.cwd || savedSpace.folder || undefined,
      tab: firstTab.named ? firstTab.name : undefined,
      argv: restoreArgv(first, settings, ctx),
      machine: savedSpace.machine || undefined,
    }));
    ctx.spaces++;
    spaceId = out.space;
    claimed.add(spaceId);
    ctx.spaceIds.set(savedSpace.id, spaceId);
    ctx.tabIds.set(firstTab.id, out.tab);
    ctx.panes++;
    let base = paneOf(out);
    ctx.paneIds.set(paneKey(firstTab.id, 0), base);
    for (let i = 1; i < firstTab.panes.length; i++) {
      try {
        base = await openPane(base, firstTab, i, settings, ctx);
      } catch (error) {
        noteError(ctx, firstTab, error);
      }
    }
    await applyTabExtras(out.tab, firstTab, ctx);
    claimedTabs = new Set([out.tab]);
    rest = savedSpace.tabs.slice(1);
  } else {
    spaceId = space.id;
    claimed.add(spaceId);
    ctx.spaceIds.set(savedSpace.id, spaceId);
    claimedTabs = new Set();
    rest = savedSpace.tabs;
  }
  for (const savedTab of rest) {
    try {
      const opened = await restoreTabPanes(spaceId, savedTab, settings, ctx, claimedTabs);
      if (opened) ctx.tabIds.set(savedTab.id, opened.tabId);
    } catch (error) {
      noteError(ctx, savedTab, error);
    }
  }
  return ctx.panes + ctx.tabs + ctx.spaces > before;
}

// Put the person back where they were (same space, tab and focused pane).
async function selectSaved(snapshot, ctx) {
  const activeSpace = snapshot.spaces.find((s) => s.active);
  if (!activeSpace) return;
  const spaceId = ctx.spaceIds.get(activeSpace.id) ?? activeSpace.id;
  if (!spaces().some((s) => s.id === spaceId)) return;
  try { await appDo("space.select", { id: spaceId }); } catch {}
  const activeTab = activeSpace.tabs.find((t) => t.active);
  if (!activeTab) return;
  const tabId = ctx.tabIds.get(activeTab.id) ?? activeTab.id;
  if (!panes().some((p) => p.tab === tabId)) return;
  try {
    await appDo("tab.unsettle", { id: tabId });
    await appDo("tab.select", { id: tabId });
  } catch {}
  const focused = activeTab.panes.findIndex((p) => p.focused);
  const pane = focused === -1 ? null : ctx.paneIds.get(paneKey(activeTab.id, focused));
  if (pane) {
    try { await appDo("pane.focus", { pane }); } catch {}
  }
}

export async function restoreSession({ cx, auto = false } = {}) {
  if (busy) return false;
  busy = "restore";
  setShared("sessions.busy", "restore");
  cx?.notify();
  let changed = false;
  const ctx = {
    spaces: 0, tabs: 0, panes: 0, skipped: 0, errors: [],
    spaceIds: new Map(), tabIds: new Map(), paneIds: new Map(),
    shells: new Map(), machine: null, shell: null, spaceName: null,
    processes: null, windows: false, winShell: null,
  };
  try {
    const saved = await readSnapshot();
    if (!saved) {
      if (!auto) notify({ title: "No saved sessions", body: "Save sessions first.", level: "info" });
      return false;
    }
    let settings = {};
    try { settings = (await readSettings()).data; } catch {}
    // Never run a saved command like a deploy again: those panes come back as shells in their folders.
    const { snapshot, held } = holdCommands(saved, settings);
    if (auto && cx) await waitForMachines(cx, snapshot);
    const claimed = new Set();
    for (const savedSpace of snapshot.spaces) {
      ctx.machine = savedSpace.machine ?? null;
      ctx.shell = await shellForMachine(snapshot, ctx.machine, ctx.shells);
      // A program restored on this Windows computer starts inside PowerShell, so its pane stays when it exits.
      ctx.windows = onWindows() && !ctx.machine;
      if (ctx.windows) ctx.winShell ??= windowsShell(snapshot, terminals());
      ctx.spaceName = savedSpace.name;
      try {
        if (await restoreSpace(savedSpace, settings, ctx, claimed, auto)) changed = true;
      } catch (error) {
        noteError(ctx, null, error);
      }
    }
    await selectSaved(snapshot, ctx);

    const count = ctx.panes;
    const firstError = ctx.errors[0]?.replace(/^cannot start a terminal: /, "") ?? "";
    const errorText = ctx.errors.length
      ? ` · ${ctx.errors.length} ${ctx.errors.length === 1 ? "program" : "programs"} failed${firstError ? `: ${firstError}${ctx.errors.length > 1 ? ` (+${ctx.errors.length - 1} more)` : ""}` : ""}`
      : "";
    const heldText = held.length
      ? ` · ${held.length} ${held.length === 1 ? "command" : "commands"} not run again (a shell is open there): ${held[0]}${held.length > 1 ? ` (+${held.length - 1} more)` : ""}`
      : "";
    if (changed || !auto || ctx.errors.length) {
      notify({
        title: ctx.errors.length ? (changed ? "Sessions partly restored" : "Couldn't restore sessions") : changed ? "Sessions restored" : "Sessions already open",
        body: `${ctx.spaces} new ${ctx.spaces === 1 ? "space" : "spaces"} · ${count} ${count === 1 ? "program" : "programs"} started${ctx.skipped ? ` · ${ctx.skipped} already running` : ""}${heldText}${errorText}`,
        level: ctx.errors.length ? "warning" : "success",
      });
    }
    return changed;
  } catch (error) {
    notify({ title: "Couldn't restore sessions", body: String(error?.message ?? error), level: "error" });
    return false;
  } finally {
    busy = null;
    setShared("sessions.busy", null);
    cx?.notify();
  }
}

// Called once by the sidebar block when Herdr starts with this layout shown.
// A mod reload (an install, a layout switch) isn't a start: the app must be
// under 45 s old, and each start restores once (sessions.auto_started).
export async function autoRestore(cx) {
  try {
    if (!(await autoRestoreEnabled())) return;
    const snapshot = await readSnapshot();
    if (!snapshot || !snapshot.spaces.length) return;
    const age = await appAge();
    if (age === null || age > 45) return;
    const started = Math.round(Date.now() / 1000 - age);
    if (Math.abs(Number(shared("sessions.auto_started")) - started) <= 5) return;
    setShared("sessions.auto_started", started);
    // Only the app restarted if herdr core kept agents running: nothing is missing, so restore nothing.
    if (cx) await waitForMachines(cx, snapshot);
    const kept = liveAgents(await liveTerminals());
    if (kept) {
      notify({ title: "Sessions kept running",
        body: `herdr kept ${kept} ${kept === 1 ? "agent" : "agents"} running, so nothing was restored. Restore in the sidebar opens anything missing.`,
        level: "info" });
      return;
    }
    await restoreSession({ cx, auto: true });
  } catch (error) {
    console.log(`sessions auto-restore: ${error?.message ?? error}`);
  }
}
