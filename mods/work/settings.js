// The herdr mods tab of the work settings: which version is installed and loaded, and Upgrade & re-install, which runs
// the clone's own installer (installer/install.py --pull). Pure, so it's tested without herdr (tests/settings.test.mjs).

// What the installer last installed, from mods/peerlink-version.json in the herdr app: {version, commit, installed_at,
// source}, or null when it's missing or broken. (The same parse as the Spaces list's modsversion.js: a mod loads only
// its own folder.)
export const STAMP = "peerlink-version.json";
export function parseStamp(text) {
  let v;
  try { v = JSON.parse(text || ""); } catch { return null; }
  if (!v || typeof v !== "object" || typeof v.version !== "string" || !v.version.trim()) return null;
  const str = x => (typeof x === "string" ? x.trim().slice(0, 400) : "");
  return { version: v.version.trim(), commit: str(v.commit), installed_at: str(v.installed_at), source: str(v.source) };
}

// The clone as a full path: the stamp keeps it as ~/... .
export function clonePath(source, home) {
  const s = String(source || "").trim();
  if (!s) return "";
  return s === "~" ? home : s.startsWith("~/") || s.startsWith("~\\") ? `${home}${s.slice(1)}` : s;
}

// How Upgrade & re-install runs: the clone's installer, pulling first when that's safe, answering in JSON.
export function installerCommand(clone, windows) {
  const sep = windows ? "\\" : "/";
  return { cmd: windows ? "python" : "python3", args: [`${clone}${sep}installer${sep}install.py`, "--pull", "--json"] };
}

// The installer's JSON answer (its last line), or null.
export function parseResult(stdout) {
  const last = String(stdout || "").trim().split(/\r?\n/).pop();
  try { const r = JSON.parse(last || ""); return r && typeof r === "object" ? r : null; } catch { return null; }
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// The answer in a few plain lines: {ok, lines, restart}. r is the parsed JSON, or null; run is exec's result.
export function resultLines(r, run) {
  if (!r) {
    const why = String(run?.stderr || run?.error || "").trim().split(/\r?\n/).pop() || `the installer stopped with code ${run?.code}`;
    return { ok: false, lines: [`Not installed: ${why}`], restart: false };
  }
  if (!r.ok) return { ok: false, lines: [`Not installed: ${r.error || "the installer gave no reason"}`], restart: false };
  const lines = [];
  const p = r.pull || {};
  if (p.pulled) lines.push(`Updated the clone: ${p.from_version || p.from} → ${p.to_version || p.to} (${plural(p.commits || 0, "commit")}).`);
  else if (p.why) lines.push(`Didn't update the clone: ${p.why}.`);
  else lines.push("The clone was already up to date.");
  const n = (r.copied || []).length;
  lines.push(n ? `Installed ${r.version || "herdr mods"}: ${plural(n, "file")} copied.` : `Re-installed ${r.version || "herdr mods"}: every file was already current.`);
  for (const u of r.layout_upgrades || []) lines.push(`Layout upgrade: ${u}`);
  for (const note of r.layout_notes || []) lines.push(`Note: ${note}`);
  if (r.backup) lines.push(`What it replaced is in ${r.backup}.`);
  const loaded = r.loaded, installed = r.installed;
  const restart = Boolean(loaded && installed && !sameMods(loaded, installed));
  if (restart) lines.push(`Restart herdr to load ${installed.version}.`);
  return { ok: true, lines, restart };
}

// The same mods: the same version, and the same commit when both know theirs.
export function sameMods(a, b) {
  if (!a || !b || a.version !== b.version) return false;
  return !(a.commit && b.commit) || a.commit.slice(0, 12) === b.commit.slice(0, 12);
}

// A version with its short commit, e.g. "0.11.0 (abc1234)".
export const named = x => (x ? x.version + (x.commit ? ` (${x.commit.slice(0, 7)})` : "") : "unknown");

// Check for updates: the clone's installer fetches and compares, installing nothing.
export function checkCommand(clone, windows) {
  const sep = windows ? "\\" : "/";
  return { cmd: windows ? "python" : "python3", args: [`${clone}${sep}installer${sep}install.py`, "--check", "--json"] };
}

// The check's answer in plain lines: {ok, newer, lines}. r is the parsed JSON, or null; run is exec's result.
export function checkLines(r, run) {
  if (!r) {
    const why = String(run?.stderr || run?.error || "").trim().split(/\r?\n/).pop() || `the check stopped with code ${run?.code}`;
    return { ok: false, newer: false, lines: [`Couldn't check for updates: ${why}`] };
  }
  if (!r.ok) return { ok: false, newer: false, lines: [`Couldn't check for updates: ${r.why || r.error || "no reason given"}.`] };
  const installed = r.installed?.version || "";
  if (r.behind > 0) {
    const what = r.latest && r.latest !== r.current ? r.latest : `${plural(r.behind, "new commit")}`;
    return { ok: true, newer: true, lines: [`A newer version is out: ${what}${r.latest && r.latest !== r.current ? ` (${plural(r.behind, "commit")})` : ""}.`,
      "Upgrade & re-install herdr mods gets it."] };
  }
  if (installed && r.current && installed !== r.current) {
    return { ok: true, newer: true, lines: [`Your clone has ${r.current}, but ${installed} is installed.`, "Upgrade & re-install herdr mods installs it."] };
  }
  const lines = [`Up to date: ${r.current || installed || "this version"} is the newest.`];
  if (r.ahead > 0) lines.push(`Your clone also has ${plural(r.ahead, "commit")} of its own.`);
  return { ok: true, newer: false, lines };
}
