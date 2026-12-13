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

// Runs a voice action (cancel, pause, resume, ensure...) on the source shown. h: {exec, readTextFile, notify, home,
// windows}. Says so in a notification when it fails, unless quiet.
export async function runVoice(h, source, args, { quiet = false, timeout = 30000 } = {}) {
  if (source === PEERLINK) return runPeerlink(h, ["voice", ...args], { timeout, quiet, title: "Voice" });
  const { cmd, args: argv } = voicedCommand(h.home(), h.windows(), args);
  let r;
  try { r = await h.exec(cmd, argv, { timeout }); } catch (e) { r = { code: -1, stdout: "", stderr: "", error: String(e?.message || e) }; }
  if (r.code !== 0 && !quiet) {
    let why = "";
    try { why = JSON.parse(String(r.stdout || "").trim().split(/\r?\n/).pop() || "{}").error || ""; } catch {}
    why = why || String(r.stderr || r.error || "").trim().split(/\r?\n/).pop() || `voiced stopped with code ${r.code}`;
    try { h.notify({ title: "Voice", body: why, level: "error" }); } catch {}
  }
  return r;
}
