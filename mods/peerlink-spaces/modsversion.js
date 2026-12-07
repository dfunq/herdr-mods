// Which herdr mods are installed and which this herdr app has loaded. peerlink's Install herdr mods writes
// mods/peerlink-version.json ({version, commit, installed_at, source}) beside the mods; the Spaces list records the
// version it was loaded with in the shared key herdr-mods.loaded, which peerlink's web UI reads from shared.json.
// Pure: tests/version.test.mjs.

export const STAMP = "peerlink-version.json";
export const LOADED_KEY = "herdr-mods.loaded";
// How long after a start the stamp may still name this version's commit: the installer writes it just after the files.
export const ADOPT_MS = 30000;

// The installed stamp, or null when it's missing or broken.
export function parseStamp(text) {
  let v;
  try { v = JSON.parse(text || ""); } catch { return null; }
  if (!v || typeof v !== "object" || typeof v.version !== "string" || !v.version.trim()) return null;
  const str = (x) => (typeof x === "string" ? x.trim().slice(0, 200) : "");
  return { version: v.version.trim(), commit: str(v.commit), installed_at: str(v.installed_at), source: str(v.source) };
}

// What this copy was loaded with: its own version, and the stamp's commit when the stamp names that version.
export function loadedFrom(version, stamp) {
  return { version, commit: stamp && stamp.version === version ? stamp.commit : "" };
}

// The same mods: the same version, and the same commit when both know theirs.
export function same(a, b) {
  if (!a || !b || a.version !== b.version) return false;
  return !(a.commit && b.commit) || a.commit.slice(0, 12) === b.commit.slice(0, 12);
}

const short = (c) => (c ? c.slice(0, 7) : "");
const named = (x) => x.version + (x.commit ? ` (${short(x.commit)})` : "");

// The Spaces header's note: {label, tip, restart}.
export function header(loaded, installed) {
  if (installed && !same(loaded, installed)) {
    return {
      label: `restart herdr to load ${installed.version}`,
      tip: `herdr is running mods ${named(loaded)}; ${named(installed)} is installed. Restart herdr to load it.`,
      restart: true,
    };
  }
  return {
    label: `mods ${loaded.version}`,
    tip: `herdr mods ${named(loaded)}${installed ? "" : " (not installed by peerlink, or before it recorded versions)"}. Palette: About herdr mods.`,
    restart: false,
  };
}

// The About herdr mods text: one fact per line.
export function about(loaded, installed, app, hc) {
  const lines = [`Loaded: ${named(loaded)}`];
  if (installed) {
    const when = installed.installed_at ? `, ${installed.installed_at.replace("T", " ").slice(0, 16)}` : "";
    lines.push(`Installed: ${named(installed)}${when}${same(loaded, installed) ? "" : " (restart herdr to load it)"}`);
    if (installed.source) lines.push(`From: ${installed.source}`);
  } else lines.push("Installed: not recorded (install with peerlink's Install herdr mods)");
  lines.push(`herdr app ${app || "?"} · hc ${hc || "?"}`);
  return lines.join("\n");
}
