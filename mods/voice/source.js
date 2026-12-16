// Where the voice state comes from, and where the mic's actions go. herdr voice (~/.herdr-voice, run by voiced.py) is
// the one herdr mods ship; peerlink's own voice (an older peerlink, ~/.peerlink/voice.json) is still shown while it's
// the one on, so a machine that hasn't switched keeps its mic. The same file sits in mods/voice/source.js and
// mods/work/voice-source.js (a mod loads only its own folder); tests/voice.test.mjs checks the two copies match.
import { runPeerlink } from "./peerlink.js";

export const HERDR = "herdr";
export const PEERLINK = "peerlink";

const sepOf = windows => (windows ? "\\" : "/");
export const herdrStatePath = (home, windows) => `${home}${sepOf(windows)}.herdr-voice${sepOf(windows)}voice.json`;
export const peerlinkStatePath = home => `${home}/.peerlink/voice.json`;

const isOn = text => { try { return Boolean(JSON.parse(text || "{}")?.on); } catch { return false; } };

// Which state the mic shows: {source, text}. herdr voice when it's on (even waiting on peerlink's: it says why),
// else peerlink's when that is on, else herdr voice's (off).
export function pickSource(herdrText, peerlinkText) {
  if (isOn(herdrText)) return { source: HERDR, text: herdrText };
  if (isOn(peerlinkText)) return { source: PEERLINK, text: peerlinkText };
  return { source: HERDR, text: herdrText || "" };
}

// How to run herdr voice's service command: python3 ~/.herdr-voice/voiced.py <args>.
export function voicedCommand(home, windows, args) {
  const s = sepOf(windows);
  return { cmd: windows ? "python" : "python3", args: [`${home}${s}.herdr-voice${s}voiced.py`, ...args] };
}

export const herdrServicePath = (home, windows) => `${home}${sepOf(windows)}.herdr-voice${sepOf(windows)}service.json`;

// The actions that go straight to a running service: a cancel has to land inside the send delay (2 s), and starting
// python to send it is too slow on Windows, where voiced.py's check that the service runs starts PowerShell.
const DIRECT = { cancel: ["/cancel", { how: "click" }], pause: ["/pause", { paused: true }],
                 resume: ["/pause", { paused: false }] };

// Posts the action to the service named in service.json (127.0.0.1, its token). The result like exec's, or null when
// there's no service to reach, so the caller falls back to voiced.py (which starts one when it should).
export async function postVoice(h, what) {
  const route = DIRECT[what], fetchFn = h.fetch || globalThis.fetch;
  if (!route || typeof fetchFn !== "function") return null;
  try {
    const svc = JSON.parse((await h.readTextFile(herdrServicePath(h.home(), h.windows()))) || "{}");
    if (!svc?.port || !svc?.token) return null;
    const r = await fetchFn(`http://127.0.0.1:${Number(svc.port)}/api/voice${route[0]}`, { method: "POST",
      headers: { Authorization: `Bearer ${svc.token}`, "Content-Type": "application/json" }, body: JSON.stringify(route[1]) });
    if (r.status === 403) return null; // an old service.json: voiced.py finds the running one
    let out = {};
    try { out = await r.json(); } catch {}
    return { code: r.status < 400 ? 0 : 1, stdout: JSON.stringify(out), stderr: "" };
  } catch { return null; }
}

// Runs a voice action (cancel, pause, resume, ensure...) on the source shown. h: {exec, readTextFile, notify, home,
// windows, fetch?}. Says so in a notification when it fails, unless quiet.
export async function runVoice(h, source, args, { quiet = false, timeout = 30000 } = {}) {
  if (source === PEERLINK) return runPeerlink(h, ["voice", ...args], { timeout, quiet, title: "Voice" });
  const direct = args.length === 1 ? await postVoice(h, args[0]) : null;
  if (direct) return report(h, direct, quiet);
  const { cmd, args: argv } = voicedCommand(h.home(), h.windows(), args);
  let r;
  try { r = await h.exec(cmd, argv, { timeout }); } catch (e) { r = { code: -1, stdout: "", stderr: "", error: String(e?.message || e) }; }
  return report(h, r, quiet);
}

function report(h, r, quiet) {
  if (r.code !== 0 && !quiet) {
    let why = "";
    try { why = JSON.parse(String(r.stdout || "").trim().split(/\r?\n/).pop() || "{}").error || ""; } catch {}
    why = why || String(r.stderr || r.error || "").trim().split(/\r?\n/).pop() || `voiced stopped with code ${r.code}`;
    try { h.notify({ title: "Voice", body: why, level: "error" }); } catch {}
  }
  return r;
}
