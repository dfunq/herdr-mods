// The sessions mod's save and match logic (mods/sessions/logic.js): node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  agentArgv, agentIndex, alreadyContinues, argsRun, holdCommands, mayRerun, programOf, baseRestoreArgv, buildSnapshot, commandsEquivalent, countPrograms, findSpace, findTab,
  parseEtime, parseSnapshot, parseWindowsCommandLine, restoreArgv, sameCwd, sameProgram, windowsProgramKey,
  agentOfProcess, windowsShell, withChildAgents, wrapForPowerShell, wrapForShell,
} from "../mods/sessions/logic.js";

const shell = { key: "shell", name: "zsh", shell: true, agent: false };
const claude = { key: "claude", name: "Claude Code", shell: false, agent: true };
const prog = { key: "program", name: "sleep", shell: false, agent: false };

function live() {
  const spaces = [
    { id: "s1", index: 0, name: "api", named: true, folder: "/w/api", machine: null, active: true,
      tabs: [{ id: "t2", index: 1, name: "2", named: false }, { id: "t1", index: 0, name: "agent", named: true, active: true }] },
    { id: "s2", index: 1, name: "empty", named: false, folder: "/w", machine: null, tabs: [{ id: "t3", index: 0, name: "1" }] },
  ];
  const panes = [
    { pane: "p2", tab: "t1", terminal: "a2", cwd: "/w/api", focused: true, program: claude },
    { pane: "p1", tab: "t1", terminal: "a1", cwd: "/w/api", program: shell },
    { pane: "p3", tab: "t2", terminal: "a3", cwd: "/w/api/src", program: prog },
    { pane: "p4", tab: "t3", terminal: null, mod: "files" },
  ];
  const terminals = [
    { address: "a1", created_ms: 1, program: shell, foreground: { name: "zsh", argv: ["zsh"] } },
    { address: "a2", created_ms: 2, program: claude, report: { app: "claude" }, foreground: { name: "claude", argv: ["claude", "--model", "opus"] } },
    { address: "a3", created_ms: 3, program: prog, foreground: { name: "sleep", argv: ["sleep", "120"], cwd: "/w/api/src" } },
  ];
  return { spaces, panes, terminals };
}

test("a snapshot keeps spaces with terminals, tabs in order and panes in start order", () => {
  const snap = buildSnapshot({ ...live(), now: 42 });
  assert.equal(snap.version, 1);
  assert.equal(snap.saved_at, 42);
  assert.deepEqual(snap.spaces.map(s => s.id), ["s1"], "a space with only a mod pane isn't saved");
  const [space] = snap.spaces;
  assert.deepEqual(space.tabs.map(t => t.id), ["t1", "t2"]);
  assert.deepEqual(space.tabs[0].panes.map(p => p.argv), [null, ["claude", "--model", "opus"]], "the shell first: it started first");
  const agent = space.tabs[0].panes[1];
  assert.equal(agent.agent, true);
  assert.equal(agent.program, "claude");
  assert.equal(agent.focused, true);
  assert.deepEqual(space.tabs[1].panes[0].cwd, "/w/api/src");
  assert.equal(countPrograms(snap), 3);
});

test("a snapshot survives JSON, and a broken file reads as none", () => {
  const snap = buildSnapshot({ ...live(), now: 1 });
  assert.deepEqual(parseSnapshot(JSON.stringify(snap)), snap);
  assert.equal(parseSnapshot(""), null);
  assert.equal(parseSnapshot("{oops"), null);
  assert.equal(parseSnapshot('{"spaces": 3}'), null);
});

test("agents come back with their continue flag, put right after the program", () => {
  assert.deepEqual(baseRestoreArgv({ agent: true, program: "claude", argv: ["claude", "--model", "opus"] }, {}),
    ["claude", "--continue", "--model", "opus"]);
  assert.deepEqual(baseRestoreArgv({ agent: true, program: "codex", argv: ["codex"] }, {}), ["codex", "resume", "--last"]);
  assert.deepEqual(baseRestoreArgv({ agent: true, program: "claude", argv: null, command: "claude" }, {}), ["claude", "--continue"]);
  assert.deepEqual(baseRestoreArgv({ agent: true, program: "claude", argv: ["claude", "-c"] }, {}), ["claude", "-c"], "already continuing");
  assert.deepEqual(baseRestoreArgv({ agent: false, argv: ["sleep", "120"] }, {}), ["sleep", "120"]);
  assert.equal(baseRestoreArgv({ agent: false, argv: null }, {}), null, "a shell opens as a plain terminal");
});

test("settings can change or turn off an agent's continue flag", () => {
  const settings = { sessions: { continue: { claude: false, pi: "--resume", mine: ["--again"] } } };
  assert.deepEqual(baseRestoreArgv({ agent: true, program: "claude", argv: ["claude"] }, settings), ["claude"]);
  assert.deepEqual(baseRestoreArgv({ agent: true, program: "pi", argv: ["pi"] }, settings), ["pi", "--resume"]);
  assert.deepEqual(baseRestoreArgv({ agent: true, program: "mine", argv: ["mine"] }, settings), ["mine", "--again"]);
});

test("alreadyContinues knows the usual spellings", () => {
  assert.equal(alreadyContinues(["codex", "resume", "--last"], ["resume", "--last"]), true);
  assert.equal(alreadyContinues(["claude", "--resume", "x"], ["--continue"]), true);
  assert.equal(alreadyContinues(["claude"], ["--continue"]), false);
  assert.equal(alreadyContinues(["claude"], []), false);
});

test("only a remote pane opened beside another goes through the machine's shell", () => {
  const saved = { agent: false, argv: ["htop"] };
  assert.deepEqual(restoreArgv(saved, {}, { machine: null, shell: "zsh" }, true), ["htop"]);
  assert.deepEqual(restoreArgv(saved, {}, { machine: "box", shell: "bash" }, false), ["htop"]);
  assert.deepEqual(restoreArgv(saved, {}, { machine: "box", shell: "bash" }, true), ["bash", "-lic", '"$@"; exec "$0" -i', "bash", "htop"]);
  assert.deepEqual(wrapForShell(["htop"], "fish"), ["htop"], "not a POSIX shell");
});

test("a named space or tab is only ever matched by its name", () => {
  const { spaces, panes } = live();
  const saved = { id: "old", name: "api", named: true, machine: null, tabs: [{ panes: [{ cwd: "/w/api" }] }] };
  assert.equal(findSpace(saved, spaces, panes, new Set())?.id, "s1");
  assert.equal(findSpace({ ...saved, name: "web" }, spaces, panes, new Set()), null, "same folder, other name: a new space");
  assert.equal(findSpace(saved, spaces, panes, new Set(["s1"])), null, "claimed already");
  assert.equal(findSpace({ ...saved, machine: "box" }, spaces, panes, new Set()), null, "other machine");
  assert.equal(findTab(spaces[0], { id: "x", name: "agent", named: true, index: 5 }, new Set())?.id, "t1");
  assert.equal(findTab(spaces[0], { id: "x", name: "other", named: true, index: 0 }, new Set()), null);
});

test("an unnamed space is found by name, folder and pane folders; its id wins outright", () => {
  const { spaces, panes } = live();
  const saved = { id: "gone", name: "?", named: false, folder: "/w/api", machine: null, tabs: [{ panes: [] }] };
  assert.equal(findSpace(saved, spaces, panes, new Set())?.id, "s1");
  assert.equal(findSpace({ ...saved, id: "s2" }, spaces, panes, new Set())?.id, "s2");
  assert.equal(findSpace({ ...saved, folder: "/nowhere" }, spaces, panes, new Set()), null);
});

test("a running program is recognised, so restoring twice adds nothing", () => {
  const { panes, terminals } = live();
  const snap = buildSnapshot({ ...live(), now: 1 });
  const [agentTab, sleepTab] = snap.spaces[0].tabs;
  const t = addr => terminals.find(x => x.address === addr);
  assert.equal(sameProgram(agentTab.panes[0], panes[1], t("a1")), true, "the shell");
  assert.equal(sameProgram(agentTab.panes[1], panes[0], t("a2")), true, "the agent");
  assert.equal(sameProgram(sleepTab.panes[0], panes[2], t("a3")), true, "the program");
  assert.equal(sameProgram(agentTab.panes[1], panes[1], t("a1")), false, "a shell isn't the agent");
  assert.equal(sameProgram(agentTab.panes[0], panes[2], t("a3")), false, "other folder");
});

test("a saved shell wrapper matches the program it started", () => {
  assert.equal(commandsEquivalent(["bash", "-c", "exec sleep 120"], ["sleep", "120"]), true);
  assert.equal(commandsEquivalent(["/bin/zsh", "-c", "sleep 120"], ["sleep", "120"]), true);
  assert.equal(commandsEquivalent(["sleep", "120"], ["sleep", "60"]), false);
  assert.equal(commandsEquivalent(null, ["sleep"]), false);
});

test("folders compare without trailing slashes, and the same with either slash", () => {
  assert.equal(sameCwd("/w/api/", "/w/api"), true);
  assert.equal(sameCwd("C:\\w\\api", "C:/w/api/"), true);
  assert.equal(sameCwd("/w/api", "/w/web"), false);
});

test("ps elapsed time reads as seconds", () => {
  assert.equal(parseEtime("  00:07\n"), 7);
  assert.equal(parseEtime("01:02:03"), 3723);
  assert.equal(parseEtime("2-00:00:01"), 172801);
  assert.equal(parseEtime(""), null);
});

test("every adapted file keeps the upstream copyright header", () => {
  for (const f of ["logic.js", "sessions.js", "main.js"]) {
    const head = readFileSync(new URL(`../mods/sessions/${f}`, import.meta.url), "utf8").split("\n").slice(0, 2).join("\n");
    assert.match(head, /Copyright 2026 the herdr-sessions authors/, f);
    assert.match(head, /Apache License, Version 2.0/, f);
  }
  assert.match(readFileSync(new URL("../mods/sessions/NOTICE", import.meta.url), "utf8"), /Copyright 2026 the herdr-sessions authors/);
});

test("a Windows command line splits like the C runtime does", () => {
  assert.deepEqual(parseWindowsCommandLine('"C:\\Users\\me\\.local\\bin\\claude.exe" --model opus\n  --permission-mode bypassPermissions'),
    ["C:\\Users\\me\\.local\\bin\\claude.exe", "--model", "opus", "--permission-mode", "bypassPermissions"]);
  assert.deepEqual(parseWindowsCommandLine('a "b c" d\\\\"e f" g\\"h \\x'), ["a", "b c", "d\\e f", 'g"h', "\\x"]);
  assert.deepEqual(parseWindowsCommandLine(""), []);
  assert.equal(windowsProgramKey("C:\\x\\Claude.EXE"), "claude");
  assert.equal(windowsProgramKey("codex.cmd"), "codex");
});

// What herdr on Windows reports for a PowerShell terminal running Claude: the shell, a pid, no foreground.
const winShell = { key: "shell", name: "pwsh.exe", shell: true, agent: false };
function windowsLive() {
  const spaces = [{ id: "s1", index: 0, name: "org", named: true, folder: "C:\\w", machine: null, tabs: [{ id: "t1", index: 0, name: "CEO", named: true }] }];
  const panes = [
    { pane: "p1", tab: "t1", terminal: "a1", cwd: "C:\\w\\api", program: winShell },
    { pane: "p2", tab: "t1", terminal: "a2", cwd: "C:\\w", program: winShell },
  ];
  const terminals = [
    { address: "a1", created_ms: 1, pid: 2704, cwd: "C:\\w\\api", program: winShell },
    { address: "a2", created_ms: 2, pid: 2800, cwd: "C:\\w", program: winShell },
  ];
  const processes = [
    { pid: 2704, ppid: 100, name: "pwsh.exe", cmd: "pwsh.exe -NoExit" },
    { pid: 3248, ppid: 2704, name: "claude.exe", cmd: '"C:\\Users\\me\\.local\\bin\\claude.exe" --model opus' },
    { pid: 2800, ppid: 100, name: "pwsh.exe", cmd: "pwsh.exe -NoExit" },
    { pid: 2900, ppid: 2800, name: "conhost.exe", cmd: "conhost.exe" },
  ];
  return { spaces, panes, terminals, processes };
}

test("on Windows, an agent running in a shell is saved as that agent and comes back continuing", () => {
  const { processes, ...live } = windowsLive();
  const before = buildSnapshot({ ...live, now: 1 });
  assert.deepEqual(before.spaces[0].tabs[0].panes.map(p => [p.agent, p.argv]), [[false, null], [false, null]], "herdr alone sees two shells");
  const snap = buildSnapshot({ ...live, terminals: withChildAgents(live.terminals, processes), now: 1 });
  const [claudePane, shellPane] = snap.spaces[0].tabs[0].panes;
  assert.equal(claudePane.agent, true);
  assert.equal(claudePane.program, "claude");
  assert.equal(claudePane.cwd, "C:\\w\\api");
  assert.deepEqual(claudePane.argv, ["C:\\Users\\me\\.local\\bin\\claude.exe", "--model", "opus"]);
  assert.deepEqual(baseRestoreArgv(claudePane, {}), ["C:\\Users\\me\\.local\\bin\\claude.exe", "--continue", "--model", "opus"]);
  assert.equal(shellPane.agent, false, "a shell with only conhost under it stays a shell");
  assert.equal(shellPane.argv, null);
});

test("on Windows, a restored agent already running matches, so restoring twice adds nothing", () => {
  const { processes, ...live } = windowsLive();
  const enriched = withChildAgents(live.terminals, processes);
  const saved = buildSnapshot({ ...live, terminals: enriched, now: 1 }).spaces[0].tabs[0].panes[0];
  assert.equal(sameProgram(saved, live.panes[0], enriched[0]), true);
  assert.equal(sameProgram(saved, live.panes[0], live.terminals[0]), false, "without the process list it looks missing");
});

test("withChildAgents leaves terminals alone without a process list, a pid, or when herdr already saw the program", () => {
  const { terminals } = live();
  assert.equal(withChildAgents(terminals, []), terminals);
  const { processes, terminals: win } = windowsLive();
  assert.deepEqual(withChildAgents(terminals, processes), terminals);
  const noPid = win.map(({ pid, ...t }) => t);
  assert.deepEqual(withChildAgents(noPid, processes), noPid);
});

// What a Windows save held when herdr saw Claude only by its status report: the shell's own command line.
const PWSH = ["C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe", "-NoExit", "-Command", "$global:__hc_prompt = $function:prompt"];

test("an agent's command is never its terminal's shell: restore starts the agent by name", () => {
  const broken = { agent: true, program: "claude-code", app: "claude-code", argv: PWSH, command: PWSH[0] };
  assert.deepEqual(baseRestoreArgv(broken, {}), ["claude", "--continue"]);
  assert.deepEqual(baseRestoreArgv({ ...broken, program: "codex", app: "codex" }, {}), ["codex", "resume", "--last"]);
  assert.deepEqual(baseRestoreArgv(broken, { sessions: { continue: { "claude-code": false } } }), ["claude"]);
  assert.equal(agentArgv(PWSH, "claude-code"), null);
  assert.equal(agentArgv(["/bin/zsh", "-l"], "claude"), null);
  assert.equal(agentArgv(["cmd.exe", "/k"], "claude"), null);
});

test("a shell that wraps the agent, or the agent itself, is kept", () => {
  const wrapped = ["zsh", "-lic", '"$@"; exec "$0" -i', "zsh", "claude", "--model", "opus"];
  assert.deepEqual(agentArgv(wrapped, "claude"), wrapped);
  assert.deepEqual(agentArgv(["pwsh.exe", "-Command", "C:\\bin\\claude.exe"], "claude-code"), ["pwsh.exe", "-Command", "C:\\bin\\claude.exe"]);
  assert.deepEqual(agentArgv(["claude", "--model", "opus"], "claude"), ["claude", "--model", "opus"]);
  assert.deepEqual(baseRestoreArgv({ agent: true, program: "claude", argv: ["claude", "--model", "opus"] }, {}), ["claude", "--continue", "--model", "opus"]);
});

test("on Windows, a pane herdr knows as Claude only by its report is saved without the shell's command line", () => {
  const winShell = { key: "shell", name: "pwsh.exe", shell: false, agent: false };
  const spaces = [{ id: "s1", index: 0, name: "org", folder: "C:\\w", machine: null, tabs: [{ id: "t1", index: 0, name: "CEO" }] }];
  const panes = [{ pane: "p1", tab: "t1", terminal: "a1", cwd: "C:\\w", program: winShell }];
  const terminals = [{ address: "a1", created_ms: 1, argv: PWSH, program: winShell, status: { app: "claude-code" } }];
  const [pane] = buildSnapshot({ spaces, panes, terminals, now: 1 }).spaces[0].tabs[0].panes;
  assert.equal(pane.agent, true);
  assert.equal(pane.program, "claude-code");
  assert.equal(pane.argv, null);
  assert.equal(pane.command, "claude");
  assert.deepEqual(baseRestoreArgv(pane, {}), ["claude", "--continue"]);
});

test("continue flags go right after the agent, never after a shell that wraps it", () => {
  const zsh = ["zsh", "-lic", '"$@"; exec "$0" -i', "zsh", "claude", "--model", "opus"];
  assert.deepEqual(baseRestoreArgv({ agent: true, program: "claude", argv: zsh }, {}),
    ["zsh", "-lic", '"$@"; exec "$0" -i', "zsh", "claude", "--continue", "--model", "opus"]);
  const pwsh = ["pwsh.exe", "-Command", "C:\\bin\\claude.exe", "--model", "opus"];
  assert.deepEqual(baseRestoreArgv({ agent: true, program: "claude-code", argv: pwsh }, {}),
    ["pwsh.exe", "-Command", "C:\\bin\\claude.exe", "--continue", "--model", "opus"]);
  assert.deepEqual(baseRestoreArgv({ agent: true, program: "codex", argv: ["bash", "-lc", "x", "codex"] }, {}),
    ["bash", "-lc", "x", "codex", "resume", "--last"]);
  assert.deepEqual(baseRestoreArgv({ agent: true, program: "claude", argv: [...zsh.slice(0, 5), "--continue"] }, {}),
    [...zsh.slice(0, 5), "--continue"], "already continuing: unchanged");
  assert.equal(agentIndex(["claude", "-c"], "claude"), 0);
  assert.equal(agentIndex(zsh, "claude"), 4);
  assert.equal(agentIndex(["zsh", "-l"], "claude"), -1);
});

test("restore never runs a saved command like a deploy again: only agents, shells and interactive programs", () => {
  const ok = (argv, extra) => mayRerun({ agent: false, argv }, extra ?? {});
  for (const argv of [["terraform", "apply"], ["npm", "run", "deploy"], ["git", "push", "--force"], ["rm", "-rf", "build"],
    ["./deploy.sh"], ["bash", "-c", "make release"], ["zsh", "-lic", '"$@"; exec "$0" -i', "zsh", "terraform", "apply"],
    ["pwsh.exe", "-Command", "Remove-Item x"], ["sleep", "120"]]) {
    assert.equal(ok(argv), false, argv.join(" "));
  }
  for (const argv of [["htop"], ["/opt/homebrew/bin/btop"], ["vim", "notes.md"], ["macmon"], ["less", "log"], ["zsh", "-l"],
    ["zsh", "-lic", '"$@"; exec "$0" -i', "zsh", "nvim", "."], ["C:\\bin\\nvim.exe"]]) {
    assert.equal(ok(argv), true, argv.join(" "));
  }
  assert.equal(mayRerun({ agent: true, argv: ["claude", "--model", "opus"] }, {}), true);
  assert.equal(mayRerun({ agent: false, argv: null }, {}), true);
  assert.equal(ok(["k9s"], { sessions: { restore_programs: ["/usr/local/bin/k9s"] } }), true, "settings can add one");
  assert.equal(ok(["cswap"]), false);
  assert.equal(programOf(["zsh", "-lic", '"$@"; exec "$0" -i', "zsh", "htop"]), "htop");
});

test("an interactive program comes back only without an argument that runs something", () => {
  const ok = (argv, extra) => mayRerun({ agent: false, argv }, extra ?? {});
  for (const argv of [["vim", "-c", "!make deploy"], ["vim", "-cq"], ["nvim", "+!rm -rf x"], ["vi", "--cmd", "source x.vim"],
    ["vim", "-S", "session.vim"], ["vim", "-u", "evil.vim"], ["vim", "-s", "keys"], ["nvim", "-l", "x.lua"], ["vim", "-es"],
    ["vim", "-Rc", "!x"], ["emacs", "--eval", "(shell-command \"x\")"], ["emacs", "-l", "x.el"], ["emacs", "--eval=(x)"],
    ["emacs", "--batch", "-f", "x"], ["less", "+!cmd", "log"], ["less", "++!cmd"], ["more", "+!x", "f"], ["less", "-o", "out", "f"],
    ["less", "-Ro", "out"], ["less", "--log-file=x"], ["less", "--lesskey-src=k"], ["man", "-P", "sh -c x", "ls"],
    ["man", "--pager=x", "ls"], ["kak", "-e", "%sh{x}"], ["ranger", "--cmd=shell x"], ["lf", "-command", "!x"], ["nnn", "-P", "p"],
    ["micro", "-plugin", "install", "x"], ["vim", "+/x/|!touch y", "f"], ["nvim", "+/x"], ["kak", "-f", "!x"], ["kak", "-p", "s"],
    ["ranger", "-r", "conf"], ["ranger", "--confdir=conf"], ["lf", "-remote", "send $x"], ["micro", "-config-dir", "d"], ["micro", "-clean"], ["ncdu", "-o", "out"], ["C:\\bin\\nvim.exe", "-c", "!x"],
    ["zsh", "-lic", '"$@"; exec "$0" -i', "zsh", "vim", "-c", "!x"]]) {
    assert.equal(ok(argv), false, argv.join(" "));
  }
  for (const argv of [["vim", "notes.md"], ["vim", "-R", "a", "b"], ["vim", "-O2", "a", "b"], ["vim", "+42", "x.js"], ["vim", "+"],
    ["nvim", "--clean", "."], ["vim", "-d", "a", "b"], ["vim", "--", "-c"], ["emacs", "-nw", "x"],
    ["emacs", "+10:2", "x"], ["emacs", "-Q", "notes.org"], ["less", "-R", "log"], ["less", "+F", "log"], ["less", "+G", "-N", "log"],
    ["less", "--RAW-CONTROL-CHARS", "log"], ["more", "+12", "f"], ["man", "ls"], ["man", "5", "crontab"], ["kak", "x"],
    ["ranger", "."], ["ranger", "-c", "."], ["lf"], ["lf", "-single", "."], ["kak", "-n", "+3", "x"], ["micro", "-tabsize", "4", "x"], ["nnn", "-d"], ["micro", "+3", "x"], ["ncdu", "-x", "/"], ["htop", "-d", "10"],
    ["zsh", "-lic", '"$@"; exec "$0" -i', "zsh", "nvim", "-R", "."]]) {
    assert.equal(ok(argv), true, argv.join(" "));
  }
  assert.equal(ok(["vim", "-c", "!x"], { sessions: { restore_programs: ["vim"] } }), true, "a program the user added takes any arguments");
  assert.equal(argsRun("htop", ["-c", "x"]), false, "a program with no runner arguments");
});

test("a held command comes back as a shell in its folder, listed, and restoring twice matches that shell", () => {
  const snap = buildSnapshot({ ...live(), now: 1 });
  snap.spaces[0].tabs[1].panes[0].argv = ["terraform", "apply"];
  const { snapshot, held } = holdCommands(snap, {});
  assert.deepEqual(held, ["api / 2: terraform apply"]);
  const pane = snapshot.spaces[0].tabs[1].panes[0];
  assert.equal(pane.argv, null);
  assert.equal(pane.cwd, "/w/api/src");
  assert.equal(baseRestoreArgv(pane, {}), null, "opens a plain shell");
  assert.equal(snap.spaces[0].tabs[1].panes[0].argv[0], "terraform", "the saved file itself is unchanged");
  const shellPane = { pane: "p9", tab: "t2", terminal: "a9", cwd: "/w/api/src", program: shell };
  assert.equal(sameProgram(pane, shellPane, { address: "a9", program: shell, foreground: { name: "zsh", argv: ["zsh"] } }), true);
  const agents = holdCommands(buildSnapshot({ ...live(), now: 1 }), {});
  assert.deepEqual(agents.held, ["api / 2: sleep 120"], "an agent and a shell are never held");
});

test("interpreters, clients and runners come back only bare; a shell only with flags", () => {
  const ok = (argv) => mayRerun({ agent: false, argv }, {});
  for (const argv of [["python3", "deploy.py"], ["node", "scripts/release.js"], ["psql", "-c", "DROP TABLE users"],
    ["mysql", "-e", "DELETE FROM t"], ["sqlite3", "db", ".read wipe.sql"], ["redis-cli", "FLUSHALL"], ["mongosh", "--eval", "db.dropDatabase()"],
    ["watch", "kubectl", "apply", "-f", "x"], ["tmux", "new", "make release"], ["irb", "x.rb"],
    ["bash", "deploy.sh"], ["pwsh", "./x.ps1"], ["pwsh.exe", "-NoExit", "C:\\x.ps1"], ["zsh", "-l", "script.zsh"],
    ["zsh", "-lic", '"$@"; exec "$0" -i', "zsh", "python3", "deploy.py"]]) {
    assert.equal(ok(argv), false, argv.join(" "));
  }
  for (const argv of [["python3"], ["node"], ["psql"], ["tmux"], ["bash"], ["bash", "-l"], ["pwsh.exe", "-NoExit", "-NoLogo"],
    ["zsh", "-lic", '"$@"; exec "$0" -i', "zsh", "python3"]]) {
    assert.equal(ok(argv), true, argv.join(" "));
  }
});

// ---- continue flags edited in Work settings › Sessions ----
import { CONTINUE, continueArgs, continueRows, parseFlags, withContinueEdit } from "../mods/sessions/logic.js";

test("parseFlags splits on any spaces", () => {
  assert.deepEqual(parseFlags("  resume   --last "), ["resume", "--last"]);
  assert.deepEqual(parseFlags(""), []);
  assert.deepEqual(parseFlags(undefined), []);
});

test("continueRows lists the built-in agents, then the person's own, with their state", () => {
  const settings = { sessions: { continue: { claude: ["--resume"], codex: false, myagent: ["-c"] } } };
  const rows = continueRows(settings);
  assert.deepEqual(rows.map((r) => r.agent), [...Object.keys(CONTINUE), "myagent"]);
  const by = Object.fromEntries(rows.map((r) => [r.agent, r]));
  assert.deepEqual(by.claude, { agent: "claude", flags: ["--resume"], defaults: ["--continue"], state: "custom" });
  assert.deepEqual(by.codex, { agent: "codex", flags: [], defaults: ["resume", "--last"], state: "off" });
  assert.deepEqual(by.gemini, { agent: "gemini", flags: ["--resume"], defaults: ["--resume"], state: "default" });
  assert.deepEqual(by.myagent, { agent: "myagent", flags: ["-c"], defaults: [], state: "custom" });
  assert.equal(continueRows({}).every((r) => r.state === "default"), true);
});

test("an edit round-trips through settings.json and is what the next Restore uses", () => {
  const before = { theme: "dark", sessions: { auto_restore: true } };
  const edited = JSON.parse(JSON.stringify(withContinueEdit(before, "claude", { flags: "--resume  --fork-session" })));
  assert.deepEqual(edited, { theme: "dark", sessions: { auto_restore: true, continue: { claude: ["--resume", "--fork-session"] } } });
  assert.deepEqual(continueArgs(edited, "claude"), ["--resume", "--fork-session"]);
  assert.deepEqual(before, { theme: "dark", sessions: { auto_restore: true } }, "the input is not changed");
});

test("off starts the agent fresh; empty flags mean off", () => {
  const off = withContinueEdit({}, "codex", { off: true });
  assert.deepEqual(off.sessions.continue, { codex: false });
  assert.deepEqual(continueArgs(off, "codex"), []);
  assert.deepEqual(withContinueEdit({}, "codex", { flags: "   " }).sessions.continue, { codex: false });
});

test("reset removes the override, and the continue key once nothing is left in it", () => {
  const settings = { sessions: { auto_restore: false, continue: { claude: ["--resume"], codex: false } } };
  const one = withContinueEdit(settings, "claude", { reset: true });
  assert.deepEqual(one.sessions, { auto_restore: false, continue: { codex: false } });
  assert.deepEqual(continueArgs(one, "claude"), ["--continue"]);
  const none = withContinueEdit(one, "codex", { reset: true });
  assert.deepEqual(none.sessions, { auto_restore: false });
  assert.deepEqual(continueArgs(none, "codex"), ["resume", "--last"]);
});

test("typing the built-in flags back is a reset, not an override", () => {
  const settings = { sessions: { continue: { codex: ["resume"] } } };
  assert.deepEqual(withContinueEdit(settings, "codex", { flags: "resume --last" }).sessions, {});
});

test("an agent named like an Object property has no built-in flags", () => {
  const settings = { sessions: { continue: { constructor: ["-c"], toString: false } } };
  const by = Object.fromEntries(continueRows(settings).map((r) => [r.agent, r]));
  assert.deepEqual(by.constructor, { agent: "constructor", flags: ["-c"], defaults: [], state: "custom" });
  assert.deepEqual(by.toString, { agent: "toString", flags: [], defaults: [], state: "off" });
  assert.deepEqual(continueArgs({}, "constructor"), []);
  assert.deepEqual(withContinueEdit({}, "valueOf", { flags: "-c" }).sessions.continue, { valueOf: ["-c"] });
});

// npm installs: claude.cmd (cmd.exe launcher) starts node.exe with the package's cli.js; pwsh runs claude.ps1 in-process.
const NPM = "C:\\Users\\me\\AppData\\Roaming\\npm";
const NODE_CLAUDE = `"C:\\Program Files\\nodejs\\node.exe" "${NPM}\\node_modules\\@anthropic-ai\\claude-code\\cli.js" --model opus`;

test("on Windows, an npm-installed agent is found through node or its .cmd launcher", () => {
  assert.deepEqual(agentOfProcess({ name: "node.exe", cmd: NODE_CLAUDE }), { key: "claude", argv: ["claude", "--model", "opus"], launcher: false });
  assert.deepEqual(agentOfProcess({ name: "node.exe", cmd: `node --no-warnings "${NPM}\\node_modules\\@google\\gemini-cli\\dist\\index.js"` }).key, "gemini");
  assert.deepEqual(agentOfProcess({ name: "node.exe", cmd: `node "${NPM}\\node_modules\\@openai\\codex\\bin\\codex.js" resume` }).argv, ["codex", "resume"]);
  assert.deepEqual(agentOfProcess({ name: "cmd.exe", cmd: `C:\\Windows\\system32\\cmd.exe /d /s /c ""${NPM}\\claude.cmd" --model opus"` }),
    { key: "claude", argv: ["claude", "--model", "opus"], launcher: true });
  assert.equal(agentOfProcess({ name: "node.exe", cmd: "node C:\\w\\server.js" }), null, "any other node script is not an agent");
  assert.equal(agentOfProcess({ name: "node.exe", cmd: "node" }), null);
  assert.equal(agentOfProcess({ name: "cmd.exe", cmd: "cmd.exe /c build.cmd" }), null);
  assert.equal(agentOfProcess({ name: "agent.exe", cmd: "agent.exe" }), null);

  const { processes, ...live } = windowsLive();
  const shim = [
    ...processes.filter((p) => p.pid !== 3248),
    { pid: 3300, ppid: 2704, name: "cmd.exe", cmd: `cmd.exe /d /s /c ""${NPM}\\claude.cmd" --model opus"` },
    { pid: 3301, ppid: 3300, name: "node.exe", cmd: NODE_CLAUDE + " --verbose" },
    { pid: 3400, ppid: 2800, name: "node.exe", cmd: NODE_CLAUDE },
  ];
  const [viaCmd, viaPs1] = withChildAgents(live.terminals, shim);
  assert.deepEqual(viaCmd.foreground, { name: "claude", argv: ["claude", "--model", "opus", "--verbose"], pid: 3301, cwd: "C:\\w\\api" }, "the node child wins over its launcher");
  assert.equal(viaPs1.program.key, "claude");
  const pane = buildSnapshot({ ...live, terminals: [viaCmd, viaPs1], now: 1 }).spaces[0].tabs[0].panes[0];
  assert.deepEqual(baseRestoreArgv(pane, {}), ["claude", "--continue", "--model", "opus", "--verbose"]);
  const launcherOnly = withChildAgents(live.terminals, shim.filter((p) => p.pid !== 3301))[0];
  assert.deepEqual(launcherOnly.foreground.argv, ["claude", "--model", "opus"], "without the node child, the launcher still counts");
});

test("on Windows, a restored program starts inside PowerShell so its pane stays when it exits", () => {
  const ctx = { windows: true, winShell: "pwsh.exe", machine: null };
  const saved = { agent: true, program: "claude", argv: ["C:\\bin\\claude.exe", "--model", "it's"] };
  const wrapped = ["pwsh.exe", "-NoLogo", "-NoExit", "-Command", "& 'C:\\bin\\claude.exe' '--continue' '--model' 'it''s'"];
  assert.deepEqual(restoreArgv(saved, {}, ctx), wrapped);
  assert.deepEqual(restoreArgv(saved, {}, ctx, true), wrapped, "every call site, split or new tab");
  assert.deepEqual(restoreArgv(saved, {}, { machine: null }), ["C:\\bin\\claude.exe", "--continue", "--model", "it's"], "not on other systems");
  assert.deepEqual(wrapForPowerShell(["pwsh.exe", "-NoExit"], "pwsh.exe"), ["pwsh.exe", "-NoExit"], "a bare shell stays a shell");
  assert.equal(wrapForPowerShell(null, "pwsh.exe"), null);
  assert.deepEqual(wrapForPowerShell(["vim", "a\u2019b"], null), ["powershell.exe", "-NoLogo", "-NoExit", "-Command", "& 'vim' 'a\u2019\u2019b'"]);
});

test("the PowerShell to restore in is the one the session used, pwsh first", () => {
  const { terminals } = windowsLive();
  assert.equal(windowsShell({ spaces: [] }, terminals), "pwsh.exe");
  const snap = { spaces: [{ machine: null, tabs: [{ panes: [{ command: "C:\\Windows\\powershell.exe" }, { argv: ["C:\\pw\\pwsh.exe"] }] }] }] };
  assert.equal(windowsShell(snap, []), "C:\\pw\\pwsh.exe");
  assert.equal(windowsShell({ spaces: [{ machine: "box", tabs: [{ panes: [{ command: "pwsh" }] }] }] }, []), "powershell.exe", "a remote machine's shell doesn't count");
  assert.equal(windowsShell(null, null), "powershell.exe");
});

test("a restore reads Windows' process list once, not once per tab", () => {
  const src = readFileSync(new URL("../mods/sessions/sessions.js", import.meta.url), "utf8");
  assert.match(src, /async function liveTerminals\(ctx = null\)[\s\S]*?ctx\.processes \?\?= processList\(\)/);
  assert.match(src, /async function restoreTabPanes[\s\S]*?await liveTerminals\(ctx\)/);
  assert.equal((src.match(/Get-CimInstance Win32_Process \|/g) ?? []).length, 1, "one place runs the query");
});

import { liveAgents } from "../mods/sessions/logic.js";

test("auto-restore sees the agents herdr kept running through an app restart", () => {
  assert.equal(liveAgents([]), 0);
  assert.equal(liveAgents(undefined), 0);
  const claude = { address: "t1", state: "live", program: { key: "claude", agent: true } };
  const shell = { address: "t2", state: "live", foreground: { name: "zsh" } };
  const exited = { address: "t3", state: "exited", program: { key: "claude", agent: true } };
  const reported = { address: "t4", report: { app: "codex" } };
  assert.equal(liveAgents([shell]), 0);
  assert.equal(liveAgents([exited, shell]), 0);
  assert.equal(liveAgents([claude, shell, exited, reported]), 2);
});

test("auto-restore checks for kept agents before restoring", () => {
  const src = readFileSync(new URL("../mods/sessions/sessions.js", import.meta.url), "utf8");
  const auto = src.slice(src.indexOf("export async function autoRestore("));
  assert.ok(auto.indexOf("liveAgents(") !== -1 && auto.indexOf("liveAgents(") < auto.indexOf("restoreSession("));
});
