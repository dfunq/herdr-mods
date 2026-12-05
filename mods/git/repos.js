// Where the watched GitHub repos (the work mod's shared "github.watch", owner/name) are cloned on
// this computer, for the git panel's repo picker. Pure apart from the `list` and `origin` callbacks,
// so it runs under `node --test`.

// owner/name from a GitHub remote URL (https or ssh), else null.
export function ghName(url) {
  const m = String(url ?? "").trim().match(/github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/);
  return m ? m[1] : null;
}

// Folders that hold a git clone (a .git folder, not a worktree's .git file), at most `depth`
// levels under each root. list(path) resolves with [{ name, dir }] or [] when it can't read.
// real(path) resolves with the folder's canonical path, so one folder reached two ways (~/Repos
// and ~/repos on a case-insensitive disk, a link, a space folder inside a root) is listed once.
export async function clones(roots, list, depth = 2, cap = 600, real = async (p) => p) {
  const found = [], seen = new Set();
  const walk = async (path, left) => {
    if (found.length >= cap) return;
    // Windows paths compare with either slash and in any case.
    const key = String(await real(path).catch(() => path)).replace(/\\/g, "/");
    const win = /^[a-z]:\//i.test(key) || key.startsWith("//");
    if (seen.has(win ? key.toLowerCase() : key)) return;
    seen.add(win ? key.toLowerCase() : key);
    const entries = await list(path);
    // A Syncthing folder (.stfolder) mirrors another computer's files: its clones are that computer's to work in, and
    // git here would race the sync. The folder a search starts from is still searched.
    if ((left < depth || inner(path)) && entries.some((e) => e.name === ".stfolder")) return;
    if (entries.some((e) => e.name === ".git" && e.dir)) { found.push(path); return; }
    if (left <= 0) return;
    for (const e of entries) if (e.dir && !e.name.startsWith(".") && e.name !== "node_modules") await walk(`${path}/${e.name}`, left - 1);
  };
  const tops = roots.filter(Boolean).map((r) => String(r).replace(/\\/g, "/").replace(/\/+$/, ""));
  // A search folder inside another one (a space's folder under ~/Repos) is skipped as a mirror like any subfolder;
  // a search folder that is itself the synced one (~/Repos on both computers) is searched.
  const inner = (p) => tops.some((t) => t !== p && p.toLowerCase().startsWith(t.toLowerCase() + "/"));
  for (const root of tops) await walk(root, depth);
  return found;
}

// name (lowercased owner/name) → every path cloned from it, shortest first. origin(path)
// resolves with the remote URL or "".
export async function locate(paths, origin) {
  const urls = await Promise.all(paths.map((p) => origin(p).catch(() => "")));
  const out = new Map();
  paths.forEach((p, i) => {
    const n = ghName(urls[i])?.toLowerCase();
    if (n) out.set(n, [...(out.get(n) ?? []), p]);
  });
  for (const list of out.values()) list.sort((a, b) => a.length - b.length || a.localeCompare(b));
  return out;
}

// The picker's rows for a search: watched repos whose name has every word of the query.
export function matches(watched, query) {
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return (watched ?? []).filter((n) => words.every((w) => n.toLowerCase().includes(w)));
}

// The graph's search: a commit matches when every word of the query is in its subject, author,
// id (from the start) or one of its branch and tag names. Case is ignored.
export function commitMatches(c, names, query) {
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = `${c.subject ?? ""}\n${c.author ?? ""}\n${(names ?? []).join("\n")}`.toLowerCase(), sha = String(c.sha ?? "").toLowerCase();
  return words.every((w) => hay.includes(w) || (w.length >= 4 && sha.startsWith(w)));
}

// Refs' search: a name matches when it has every word.
export function nameMatches(name, query) {
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean), n = String(name ?? "").toLowerCase();
  return words.every((w) => n.includes(w));
}
