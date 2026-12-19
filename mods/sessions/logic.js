// Copyright 2026 the herdr-sessions authors (maboch/herdr-sessions, mods/sessions-chrome/sessions.js)
// Licensed under the Apache License, Version 2.0: see LICENSE.apache-2.0 and NOTICE in this folder.
// Modified for herdr-mods: the parts of sessions.js that don't touch the app, moved here so they run
// under `node` (tests/sessions.test.mjs). The live lists (spaces, panes, terminals) come in as
// arguments instead of being read from herdr; the snapshot format and the matching rules are theirs.
// Added: parseEtime (was inline in appAge) and countPrograms; liveAgents (agents herdr kept running, so auto-restore skips); holdCommands (restore starts only agents and
// interactive programs, never a saved command like a deploy, nor an argument like vim -c that runs one: argsRun); agentArgv (an agent's command is never its shell's); parseWindowsCommandLine and withChildAgents, so an
// agent in a Windows terminal (where herdr reports only the shell) is saved and matched; parseFlags, continueRows
// and withContinueEdit, for editing each agent's continue flags in Work settings › Sessions.

export const SNAPSHOT_VERSION = 1;

// How each agent resumes its most recent session. Values are inserted right
// after the program name. A person can override any of them in settings.json:
//   { "sessions": { "continue": { "opencode": ["--continue"] } } }
// false means "start fresh" for that agent.
export const CONTINUE = {
  opencode: ["--continue"],
  pi: ["--continue"],
  pig: ["--continue"],
  claude: ["--continue"],
  "claude-code": ["--continue"],
  codex: ["resume", "--last"],
  gemini: ["--resume"],
  crush: ["--continue"],
  copilot: ["--continue"],
  cursor: ["--continue"],
  "cursor-agent": ["--continue"],
  amp: ["--continue"],
  grok: ["--continue"],
  kimi: ["--continue"],
  kiro: ["--resume"],
  "kiro-cli": ["--resume"],
  qoder: ["--continue"],
  hermes: ["--continue"],
  "dsh-tui": ["--continue"],
  antigravity: ["--continue"],
  agy: ["--continue"],
};

export const AGENT_KEYS = new Set([...Object.keys(CONTINUE), "agent"]);

// The command that starts an agent whose name (as herdr reports it) isn't the command itself.
export const LAUNCH = { "claude-code": "claude" };

// A shell, on any system: zsh, /bin/bash, pwsh.exe, C:\...\powershell.exe, cmd.exe.
export const ANY_SHELL = /(^|[\\/])(sh|bash|zsh|dash|ksh|fish|nu|pwsh|powershell|cmd)(\.exe)?$/i;
const baseName = (a) => String(a ?? "").split(/[\\/]/).pop().replace(/\.(exe|cmd|bat)$/i, "").toLowerCase();

// The command an agent was started with, or null when what's known is only its terminal's shell (herdr on
// Windows reports the shell's own command line). A shell that wraps the agent (zsh -lic '"$@"' zsh claude ...)
// is kept: the agent is named in it.
export function agentArgv(argv, key) {
  if (!Array.isArray(argv) || !argv.length) return null;
  if (!ANY_SHELL.test(argv[0])) return argv;
  const names = new Set([key, LAUNCH[key]].filter(Boolean).map(baseName));
  return argv.slice(1).some((a) => names.has(baseName(a))) ? argv : null;
}

// Where the agent is in its argv: 0 unless a shell wraps it, then the first argument naming it (-1: none).
export function agentIndex(argv, key) {
  if (!ANY_SHELL.test(argv[0])) return 0;
  const names = new Set([key, LAUNCH[key]].filter(Boolean).map(baseName));
  return argv.findIndex((a, i) => i > 0 && names.has(baseName(a)));
}

export function stripEmpty(object) {
  const out = {};
  for (const [key, value] of Object.entries(object)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value) && value.length === 0) continue;
    out[key] = value;
  }
  return out;
}

export function commandOf(pane, terminal) {
  const fg = terminal?.foreground?.argv;
  if (Array.isArray(fg) && fg.length) return [...fg];
  const argv = terminal?.argv;
  if (Array.isArray(argv) && argv.length) return [...argv];
  return null;
}

export function liveCwd(pane, terminal) {
  return terminal?.foreground?.cwd || pane?.cwd || terminal?.cwd || null;
}

// `pane.app` can lag behind a program that already exited (it remembers the
// last agent that reported). The terminal's live foreground is the truth.
export function agentKeyOf(pane, terminal) {
  const report = terminal?.report?.app ?? terminal?.status?.app ?? null;
  const key = terminal?.program?.key ?? pane?.program?.key ?? null;
  const name = terminal?.foreground?.name ?? null;
  if (report) return report;
  if (terminal?.program?.agent || pane?.program?.agent) return key ?? name;
  if (AGENT_KEYS.has(key)) return key;
  if (AGENT_KEYS.has(name)) return name;
  return key ?? name ?? null;
}

export function isAgent(pane, terminal) {
  const program = terminal?.program ?? pane?.program ?? {};
  return Boolean(
    program.agent
    || terminal?.report?.app
    || terminal?.status?.app
    || AGENT_KEYS.has(agentKeyOf(pane, terminal))
    || AGENT_KEYS.has(terminal?.foreground?.name),
  );
}

// Agents herdr kept running: herdr core outlives the app, so after an app restart they are all still there and
// there is nothing for auto-restore to do. A terminal that has exited doesn't count.
export function liveAgents(terminals) {
  return (terminals || []).filter((t) => t && t.state !== "exited" && t.state !== "dead" && isAgent(null, t)).length;
}

function customContinue(settings, key) {
  const configured = settings?.sessions?.continue;
  if (!configured || !Object.prototype.hasOwnProperty.call(configured, key)) return undefined;
  const value = configured[key];
  if (value === false || value === null) return [];
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.filter((v) => typeof v === "string");
  return [];
}

// The built-in flags for an agent, own keys only (an agent named "constructor" has none).
const builtIn = (key) => (Object.hasOwn(CONTINUE, key) ? CONTINUE[key] : undefined);

export function continueArgs(settings, key) {
  const custom = customContinue(settings, key);
  if (custom !== undefined) return custom;
  return builtIn(key) ?? [];
}

// The continue flags typed into Work settings › Sessions: split on spaces.
export function parseFlags(text) {
  return String(text ?? "").split(/\s+/).filter(Boolean);
}

// One row per agent for the Sessions tab: the built-in ones, then any only the person added.
// state: "default" (no override), "custom" (own flags) or "off" (starts fresh).
export function continueRows(settings) {
  const configured = settings?.sessions?.continue;
  const own = configured && typeof configured === "object" && !Array.isArray(configured) ? configured : {};
  const names = [...Object.keys(CONTINUE), ...Object.keys(own).filter((k) => !Object.hasOwn(CONTINUE, k)).sort()];
  return names.map((agent) => {
    const flags = continueArgs(settings, agent);
    const custom = customContinue(settings, agent);
    const state = custom === undefined ? "default" : custom.length ? "custom" : "off";
    return { agent, flags, defaults: builtIn(agent) ?? [], state };
  });
}

// settings.json with one agent's continue flags changed, as a new object:
//   { reset: true }  drops the override (the built-in flags come back),
//   { off: true }    starts the agent fresh (false),
//   { flags: "..." } its own flags; empty text means off, the built-in flags mean reset.
export function withContinueEdit(settings, agent, edit) {
  const next = JSON.parse(JSON.stringify(settings ?? {}));
  const sessions = next.sessions && typeof next.sessions === "object" ? next.sessions : {};
  const configured = sessions.continue && typeof sessions.continue === "object" && !Array.isArray(sessions.continue)
    ? { ...sessions.continue } : {};
  let value;
  if (edit?.off) value = false;
  else if (edit?.reset) value = undefined;
  else {
    const flags = parseFlags(edit?.flags);
    const defaults = builtIn(agent);
    if (!flags.length) value = false;
    else if (defaults && flags.join(" ") === defaults.join(" ")) value = undefined;
    else value = flags;
  }
  if (value === undefined) delete configured[agent];
  else configured[agent] = value;
  if (Object.keys(configured).length) sessions.continue = configured;
  else delete sessions.continue;
  next.sessions = sessions;
  return next;
}

export function alreadyContinues(argv, args) {
  if (!args.length) return false;
  const rest = argv.slice(1);
  // Already asked to continue/resume a session in any of the usual spellings.
  if (rest.some((a) => a === "--continue" || a === "-c" || a === "--resume" || a === "-r" || a === "--session" || a === "-s" || a === "resume")) return true;
  if (args[0] === "resume") return rest.some((a) => a === "--last" || a === "last");
  return args.some((a) => rest.includes(a));
}

// A person starts agents from their interactive shell, where PATH and env come
// from .zshrc/.bashrc. herdr-core on a remote machine has the bare SSH PATH,
// so remote programs run through the same kind of shell the snapshot shows.
export const POSIX_SHELL = /(^|\/)(sh|bash|zsh|dash|ksh)$/i;

export function shellFromSnapshot(snapshot, machine) {
  for (const space of snapshot.spaces) {
    if ((space.machine ?? null) !== machine) continue;
    for (const tab of space.tabs) {
      for (const pane of tab.panes) {
        if (pane.program === "shell" && pane.command && POSIX_SHELL.test(pane.command)) return pane.command;
        if (POSIX_SHELL.test(pane.argv?.[0] ?? "")) return pane.argv[0];
      }
    }
  }
  return null;
}

export function shellFromTerminals(terminals, machine) {
  for (const terminal of terminals) {
    const address = terminal.address ?? "";
    const slash = address.indexOf("/");
    const name = slash === -1 ? null : address.slice(0, slash);
    if ((name ?? null) !== machine) continue;
    const program = terminal.foreground?.name ?? terminal.program?.name;
    if (program && POSIX_SHELL.test(program)) return program;
  }
  return null;
}

export function wrapForShell(argv, shell) {
  if (!argv?.length || !shell || !POSIX_SHELL.test(shell)) return argv;
  // Already a shell wrapper (for example saved from an agent started by Herdr).
  if (argv.some((arg) => typeof arg === "string" && arg.includes('"$@"'))) return argv;
  return [shell, "-lic", '"$@"; exec "$0" -i', shell, ...argv];
}

export function baseRestoreArgv(saved, settings) {
  let argv = Array.isArray(saved.argv) && saved.argv.length ? [...saved.argv] : null;
  if (!saved.agent) return argv;
  const key = saved.program || saved.app || (argv?.[0] ?? null);
  if (!key) return argv;
  // A save from before this check may hold the shell's command line for an agent: start the agent by name.
  argv = agentArgv(argv, key);
  const command = saved.command && !ANY_SHELL.test(saved.command) ? saved.command : (LAUNCH[key] ?? key);
  const args = continueArgs(settings, key);
  if (!args.length) return argv ?? [command];
  if (!argv) return [command, ...args];
  // The flags go right after the agent, never after a shell that wraps it (pwsh -Command claude.exe, zsh "$@").
  const at = agentIndex(argv, key);
  if (at < 0) return [command, ...args];
  if (alreadyContinues(argv.slice(at), args)) return argv;
  return [...argv.slice(0, at + 1), ...args, ...argv.slice(at + 1)];
}

// `space.new` and `tab.new` already run argv through the machine's login shell;
// `terminal.open` and `pane.split` do not, so those calls ask for the wrapper.
// On this Windows computer every restored program (not a bare shell) starts inside PowerShell, on every call.
export function restoreArgv(saved, settings, ctx, wrap = false) {
  const argv = baseRestoreArgv(saved, settings);
  if (ctx?.windows) return wrapForPowerShell(argv, ctx.winShell);
  return wrap && ctx?.machine ? wrapForShell(argv, ctx.shell) : argv;
}

const POWERSHELL = /(^|[\\/])(pwsh|powershell)(\.exe)?$/i;

// The PowerShell a Windows snapshot or herdr's terminals show (pwsh before Windows PowerShell), else powershell.exe.
export function windowsShell(snapshot, terminals) {
  const seen = [];
  for (const space of snapshot?.spaces ?? []) {
    if (space.machine) continue;
    for (const tab of space.tabs ?? []) {
      for (const pane of tab.panes ?? []) seen.push(pane.command, pane.argv?.[0]);
    }
  }
  for (const t of terminals ?? []) {
    if (String(t?.address ?? "").includes("/")) continue;
    seen.push(t?.foreground?.name, t?.program?.name);
  }
  const shells = seen.filter((name) => typeof name === "string" && POWERSHELL.test(name));
  return shells.find((name) => /pwsh(\.exe)?$/i.test(name)) ?? shells[0] ?? "powershell.exe";
}

// A program run as `shell -NoExit -Command & 'prog' 'arg' ...`: the pane keeps its shell when the program exits.
// A bare shell, or a command already run inside a PowerShell, is left as it is.
export function wrapForPowerShell(argv, shell) {
  if (!argv?.length || ANY_SHELL.test(argv[0])) return argv;
  const quote = (a) => `'${String(a).replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`;
  return [shell || "powershell.exe", "-NoLogo", "-NoExit", "-Command", `& ${argv.map(quote).join(" ")}`];
}

export function describePane(pane, terminal, space) {
  const program = terminal?.program ?? pane.program ?? {};
  const wasShell = program.shell === true;
  const argv = wasShell ? null : commandOf(pane, terminal);
  const agent = isAgent(pane, terminal);
  const key = agentKeyOf(pane, terminal);
  const kept = agent ? agentArgv(argv, key) : argv;
  return {
    argv: kept,
    command: kept?.[0] ?? (agent ? (LAUNCH[key] ?? key) : null) ?? terminal?.foreground?.name ?? null,
    agent,
    program: agentKeyOf(pane, terminal),
    app: terminal?.report?.app ?? terminal?.status?.app ?? null,
    cwd: liveCwd(pane, terminal) || space.folder || null,
    title: pane.title ?? terminal?.title ?? "",
    focused: Boolean(pane.focused),
    zoomed: Boolean(pane.zoomed),
  };
}

// Every space with a running terminal, its tabs in order and each tab's panes
// in the order their terminals started.
export function buildSnapshot({ spaces, panes, terminals, now }) {
  const allTerminals = new Map(terminals.map((t) => [t.address, t]));
  const result = { version: SNAPSHOT_VERSION, saved_at: now, app: "herdr-app", spaces: [] };
  for (const space of spaces) {
    const tabs = [...(space.tabs ?? [])]
      .sort((a, b) => a.index - b.index)
      .map((tab) => {
        const mine = panes.filter((p) => p.tab === tab.id && p.terminal)
          .map((pane) => ({ pane, created: allTerminals.get(pane.terminal)?.created_ms ?? 0 }))
          .sort((a, b) => a.created - b.created || String(a.pane.pane).localeCompare(String(b.pane.pane)))
          .map(({ pane }) => describePane(pane, allTerminals.get(pane.terminal), space));
        return {
          id: tab.id, index: tab.index, name: tab.name, named: Boolean(tab.named),
          active: Boolean(tab.active), settled: Boolean(tab.settled), panes: mine,
        };
      })
      .filter((tab) => tab.panes.length);
    if (!tabs.length) continue;
    result.spaces.push({
      id: space.id, index: space.index, name: space.name, named: Boolean(space.named),
      folder: space.folder, machine: space.machine ?? null, active: Boolean(space.active), tabs,
    });
  }
  return result;
}

export function parseSnapshot(raw) {
  try {
    if (!raw) return null;
    const snapshot = JSON.parse(raw);
    return snapshot && Array.isArray(snapshot.spaces) ? snapshot : null;
  } catch {
    return null;
  }
}

// Programs Restore starts again besides agents: ones you look at or edit in, which do nothing by running again.
// settings.json -> sessions.restore_programs adds more ("restore_programs": ["k9s"]).
export const INTERACTIVE = new Set([
  "htop", "btop", "top", "atop", "glances", "macmon", "nvtop", "bottom", "btm", "k9s", "lazygit", "lazydocker", "tig",
  "vim", "nvim", "vi", "nano", "micro", "hx", "helix", "emacs", "kak", "less", "more", "man",
  "ranger", "yazi", "lf", "nnn", "mc", "ncdu",
]);
// Interpreters, database clients and runners: started again only bare (python3, psql), since with arguments
// they run something (python3 deploy.py, psql -c 'DROP ...', watch kubectl apply, tmux new 'make release').
export const BARE_ONLY = new Set([
  "python", "python3", "ipython", "node", "irb", "psql", "mysql", "sqlite3", "redis-cli", "mongosh", "watch", "tmux",
]);
const SHELL_RUNS = /^-(\w*c|command|file|encodedcommand|commandwithargs)$/i;

// Arguments that make an interactive program run something as it starts: vim -c '!make deploy', nvim +'!rm x',
// less '+!cmd', emacs --eval, kak -e, a man pager. A saved pane with one comes back as a shell (holdCommands).
// Editors and file managers that load commands take only file operands and the flags listed (vim '+/x/|!cmd'
// runs one, so not even a search); the others take anything but the arguments named.
// Everything after "--" is a file. sessions.restore_programs entries are the user's own and take any arguments.
const VI_SAFE = (a) => /^-[RrnNoOpdbMmZyAH]+\d*$/.test(a) || /^--(clean|noplugin|not-a-term)$/.test(a) || /^\+\d*$/.test(a);
const PAGER_RUNS = (a) => (a.startsWith("+") && !/^\+(\d+|[FGg])$/.test(a)) || (/^-[^-]/.test(a) && /[oOkTt]/.test(a)) ||
  (a.startsWith("--") && !/^--(RAW-CONTROL-CHARS|raw-control-chars|quit-if-one-screen|chop-long-lines|no-init|ignore-case|IGNORE-CASE|LINE-NUMBERS|line-numbers|follow-name|mouse|use-color)$/.test(a));
const ARG_RUNS = {
  vim: (a) => !VI_SAFE(a), nvim: (a) => !VI_SAFE(a), vi: (a) => !VI_SAFE(a),
  emacs: (a) => !/^(-nw|--no-window-system|-q|--no-init-file|-Q|--quick|-nsl|--no-site-file|--no-site-lisp|--no-splash|--debug-init|\+\d+(:\d+)?)$/.test(a),
  less: PAGER_RUNS, more: PAGER_RUNS,
  man: (a) => /^--./.test(a) || /^-[^-]*[PHC]/.test(a),
  kak: (a) => !/^(-n|-ro|-s|-c|\+\d+(:\d+)?)$/.test(a),
  ranger: (a) => !/^(-c|--clean|-d|--debug|--selectfile(=.*)?)$/.test(a),
  lf: (a) => !/^--?single$/.test(a),
  nnn: (a) => /^-[^-]*P/.test(a),
  micro: (a) => /^--?(plugin|config-dir|clean|profile)(=|$)/.test(a),
  ncdu: (a) => /^-[^-]*o/.test(a),
};
// Whether a saved interactive program's arguments include one that runs something (an operand is never one,
// except that "+..." is an editor or pager command).
export function argsRun(name, args) {
  const runs = ARG_RUNS[name];
  if (!runs) return false;
  const end = args.indexOf("--");
  return (end < 0 ? args : args.slice(0, end)).some((a) => (a.startsWith("-") || a.startsWith("+")) && runs(a));
}

// Where the program a saved argv runs starts: past a "$@" shell wrapper (zsh -lic '"$@"; exec "$0" -i' zsh <program> ...).
function programStart(argv) {
  return ANY_SHELL.test(argv[0]) && typeof argv[2] === "string" && argv[2].includes('"$@"') ? 4 : 0;
}

// The program a saved argv runs, past a "$@" shell wrapper.
export function programOf(argv) {
  if (!Array.isArray(argv) || !argv.length) return null;
  return argv[programStart(argv)] ?? null;
}

// Whether Restore may start this saved pane's command again: an agent, a plain shell (flags only), an interactive
// program, or a bare interpreter or client.
// Anything else (terraform apply, npm run deploy, git push, rm, a script) could do harm by running twice.
export function mayRerun(saved, settings) {
  if (saved.agent || !saved.argv?.length) return true;
  const at = programStart(saved.argv);
  const program = saved.argv[at];
  if (!program) return false;
  const args = saved.argv.slice(at + 1);
  const name = baseName(program);
  // A plain shell has flags only: no script (bash deploy.sh, pwsh ./x.ps1) and nothing that runs a command.
  if (ANY_SHELL.test(program)) return args.every((a) => a.startsWith("-") && !SHELL_RUNS.test(a));
  if (BARE_ONLY.has(name)) return args.length === 0;
  const extra = settings?.sessions?.restore_programs;
  if (Array.isArray(extra) && extra.map(baseName).includes(name)) return true;
  return INTERACTIVE.has(name) && !argsRun(name, args);
}

// The snapshot Restore works from: a pane whose command mustn't run again becomes a plain shell in its folder
// (so matching and restoring twice treat it as one), and is listed in held as "space / tab: command".
export function holdCommands(snapshot, settings) {
  const held = [];
  const spaces = snapshot.spaces.map((space) => ({
    ...space,
    tabs: space.tabs.map((tab) => ({
      ...tab,
      panes: tab.panes.map((pane) => {
        if (mayRerun(pane, settings)) return pane;
        held.push(`${space.name} / ${tab.name}: ${pane.argv.join(" ").slice(0, 120)}`);
        return { ...pane, argv: null, command: null, agent: false, program: "shell", app: null };
      }),
    })),
  }));
  return { snapshot: { ...snapshot, spaces }, held };
}

export function countPrograms(snapshot) {
  return snapshot.spaces.reduce((n, space) => n + space.tabs.reduce((m, tab) => m + tab.panes.length, 0), 0);
}

export function spaceScore(saved, current, savedPaneCwds, currentPaneCwds) {
  if ((saved.machine ?? null) !== (current.machine ?? null)) return -1;
  if (saved.id && current.id === saved.id) return 1000;
  // A named space is identified by that name. A different one, even in the
  // same folder, is a different space (restore must not merge into it).
  if (saved.named) return saved.name === current.name ? 80 : -1;
  let score = 0;
  if (saved.name === current.name) score += 40;
  if (saved.folder && current.folder === saved.folder) score += 20;
  for (const cwd of savedPaneCwds) {
    if (currentPaneCwds.has(cwd)) {
      score += 12;
      break;
    }
  }
  return score;
}

export function tabScore(saved, current) {
  if (saved.id && current.id === saved.id) return 1000;
  // A named tab that isn't this one must not be reused just because its number matches.
  if (saved.named) return saved.name === current.name ? 60 : -1;
  let score = 0;
  if (saved.name === current.name) score += 30;
  if (saved.index === current.index) score += 2;
  return score;
}

// The best unclaimed live space for a saved one, or null (then it's created).
export function findSpace(saved, spaces, panes, claimed) {
  const savedPaneCwds = new Set(saved.tabs.flatMap((t) => t.panes.map((p) => p.cwd)).filter(Boolean));
  let best = null;
  for (const space of spaces) {
    if (claimed.has(space.id)) continue;
    const tabIds = new Set((space.tabs ?? []).map((t) => t.id));
    const cwds = new Set(panes.filter((p) => tabIds.has(p.tab) && p.cwd).map((p) => p.cwd));
    const score = spaceScore(saved, space, savedPaneCwds, cwds);
    if (score > 0 && (!best || score > best.score)) best = { space, score };
  }
  return best?.space ?? null;
}

export function findTab(space, saved, claimed) {
  let best = null;
  for (const tab of space.tabs ?? []) {
    if (claimed.has(tab.id)) continue;
    const score = tabScore(saved, tab);
    if (score > 0 && (!best || score > best.score)) best = { tab, score };
  }
  return best?.tab ?? null;
}

export function sameCwd(a, b) {
  const norm = (p) => (p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  return norm(a) === norm(b);
}

// argv as saved can be a shell wrapper (`bash -c "sleep 120"`) while the live
// foreground is the program it started (`sleep 120`). Treat those as the same
// program so restoring twice doesn't add a second copy.
export function commandsEquivalent(savedArgv, currentArgv) {
  if (!savedArgv?.length || !currentArgv?.length) return false;
  if (JSON.stringify(savedArgv) === JSON.stringify(currentArgv)) return true;
  const shell = savedArgv.findIndex((arg) => /(^|\/)(sh|bash|zsh|dash|ksh|fish|nu|elvish|xonsh)$/.test(arg));
  if (shell === -1) return false;
  const c = savedArgv.indexOf("-c", shell + 1);
  if (c === -1) return false;
  let script = savedArgv.slice(c + 1).join(" ").trim();
  if (script.startsWith("exec ")) script = script.slice(5);
  return script === currentArgv.join(" ");
}

// Whether a live pane already runs what a saved pane ran (then restore leaves it).
export function sameProgram(saved, pane, terminal) {
  if (!sameCwd(saved.cwd, liveCwd(pane, terminal))) return false;
  const currentAgent = isAgent(pane, terminal);
  if (saved.agent) {
    if (!currentAgent) return false;
    const currentKey = agentKeyOf(pane, terminal);
    return !saved.program || !currentKey || saved.program === currentKey || saved.app === currentKey;
  }
  const isShell = terminal?.program?.shell === true || pane.program?.shell === true;
  if (!saved.argv) return isShell;
  if (currentAgent || isShell) return false;
  const current = commandOf(pane, terminal);
  return Boolean(current) && commandsEquivalent(saved.argv, current);
}

// `ps -o etime=` ("[[dd-]hh:]mm:ss") as seconds, or null.
export function parseEtime(text) {
  const match = String(text ?? "").trim().match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/);
  if (!match) return null;
  const [, days, hours, minutes, seconds] = match.map((x) => Number(x) || 0);
  return ((days * 24 + hours) * 60 + minutes) * 60 + seconds;
}

// A Windows command line as argv, the way programs built with the C runtime split it: spaces separate,
// double quotes group, 2n backslashes before a quote are n backslashes, 2n+1 are n and a literal quote.
export function parseWindowsCommandLine(text) {
  const out = [];
  const s = String(text ?? "");
  let i = 0;
  while (i < s.length) {
    while (s[i] === " " || s[i] === "\t" || s[i] === "\n" || s[i] === "\r") i++;
    if (i >= s.length) break;
    let arg = "", quoted = false;
    for (; i < s.length; i++) {
      const c = s[i];
      if (c === "\\") {
        let n = 0;
        while (s[i] === "\\") { n++; i++; }
        if (s[i] === '"') { arg += "\\".repeat(n >> 1); if (n % 2) { arg += '"'; continue; } i--; continue; }
        arg += "\\".repeat(n); i--; continue;
      }
      if (c === '"') { if (quoted && s[i + 1] === '"') { arg += '"'; i++; } else quoted = !quoted; continue; }
      if (!quoted && (c === " " || c === "\t" || c === "\n" || c === "\r")) break;
      arg += c;
    }
    out.push(arg);
  }
  return out;
}

// "C:\\x\\claude.exe" -> "claude": a Windows program's name as the agent keys spell it.
export function windowsProgramKey(name) {
  return String(name ?? "").split(/[\\/]/).pop().replace(/\.(exe|cmd|bat|ps1)$/i, "").toLowerCase();
}

const SCRIPT_HOSTS = new Set(["node", "bun", "deno"]);
const agentKey = (name) => {
  const key = String(name ?? "").toLowerCase();
  return key !== "agent" && AGENT_KEYS.has(key) ? (LAUNCH[key] ?? key) : null;
};

// The agent a Windows process is, as {key, argv, launcher}, or null. Three shapes:
// a native agent (claude.exe), an npm shim run by node (node.exe ...\node_modules\@anthropic-ai\claude-code\cli.js),
// and the shim's cmd launcher (cmd.exe /d /s /c ""...\npm\claude.cmd" --continue"), whose node child is better.
export function agentOfProcess(p) {
  const name = windowsProgramKey(p?.name);
  const argv = parseWindowsCommandLine(p?.cmd);
  const native = agentKey(name);
  if (native) return { key: native, argv: argv.length ? argv : [p.name], launcher: false };
  if (SCRIPT_HOSTS.has(name)) {
    for (let i = 1; i < argv.length; i++) {
      if (argv[i].startsWith("-") || argv[i] === "run") continue;
      const parts = argv[i].split(/[\\/]/);
      const at = parts.map((x) => x.toLowerCase()).lastIndexOf("node_modules");
      const pkg = at === -1 ? null : parts[at + 1]?.startsWith("@") ? parts[at + 2] : parts[at + 1];
      const file = parts.at(-1).replace(/\.(c|m)?(j|t)s$/i, "");
      const key = [pkg, pkg?.replace(/-cli$/i, ""), file].map(agentKey).find(Boolean);
      return key ? { key, argv: [key, ...argv.slice(i + 1)], launcher: false } : null;
    }
    return null;
  }
  if (name === "cmd") {
    const m = /([^\\/"\s]+)\.(cmd|bat)"?/i.exec(String(p?.cmd ?? ""));
    const key = m && agentKey(m[1]);
    if (!key) return null;
    const rest = String(p.cmd).slice(m.index + m[0].length).replace(/"\s*$/, "");
    return { key, argv: [key, ...parseWindowsCommandLine(rest)], launcher: true };
  }
  return null;
}

// herdr on Windows reports a terminal's shell, never the program running in it. Given Windows' process list
// ([{pid, ppid, name, cmd}]), a terminal with no foreground gets the first agent among its shell's
// descendants (3 levels: a shell, a launcher, the agent) as its foreground and program; under a cmd
// launcher, the node process it starts is preferred. Other terminals are returned unchanged, and so are
// all of them when processes is empty.
export function withChildAgents(terminals, processes) {
  if (!Array.isArray(processes) || !processes.length) return terminals;
  const children = new Map();
  for (const p of processes) {
    if (!children.has(p.ppid)) children.set(p.ppid, []);
    children.get(p.ppid).push(p);
  }
  const findAgent = (pid, depth) => {
    if (depth > 3) return null;
    for (const child of children.get(pid) ?? []) {
      const agent = agentOfProcess(child);
      if (agent && !agent.launcher) return { ...agent, pid: child.pid };
      const deeper = findAgent(child.pid, depth + 1);
      if (deeper) return deeper;
      if (agent) return { ...agent, pid: child.pid };
    }
    return null;
  };
  return terminals.map((t) => {
    if (t?.foreground?.argv?.length || !t?.pid) return t;
    const agent = findAgent(t.pid, 1);
    if (!agent) return t;
    const { key, argv } = agent;
    return {
      ...t,
      program: { key, name: key, shell: false, agent: true },
      foreground: { name: key, argv, pid: agent.pid, cwd: t.foreground?.cwd ?? t.cwd },
    };
  });
}
