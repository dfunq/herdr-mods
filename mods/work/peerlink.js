// Running the peerlink command from a mod. The same file sits in mods/voice/ and mods/work/ (a mod loads only its own
// folder); tests/peerlink.test.mjs checks the two copies match. It imports nothing from herdr: the caller passes in
// what it needs ({ exec, readTextFile, notify, home, windows }), so the tests can too.
//
// ~/.peerlink/launch.json, which peerlink writes, names its Python and daemon: running those works on every system.
// Without it (an older peerlink), the launcher: ~/.peerlink/bin/peerlink.cmd on Windows, which can't run the sh one.

// The program and arguments that run `peerlink <args>`, from launch.json's text ("" or broken: the launcher).
export function peerlinkCommand(launchJson, homeDir, windows, args) {
  let conf = null;
  try { conf = JSON.parse(launchJson || ""); } catch {}
  if (conf && typeof conf.python === "string" && conf.python && typeof conf.daemon === "string" && conf.daemon)
    return { cmd: conf.python, args: [conf.daemon, ...args] };
  return { cmd: `${homeDir}/.peerlink/bin/peerlink${windows ? ".cmd" : ""}`, args: [...args] };
}

// What a failed run says: the last line peerlink printed, else why it couldn't start.
export function failure(r) {
  const text = String(r?.stderr || r?.stdout || r?.error || "").trim();
  return text.split("\n").pop().trim() || `peerlink stopped with code ${r?.code}`;
}

// Runs `peerlink <args>`; a failure shows a notification (unless quiet) instead of passing silently.
// Resolves to { code, stdout, stderr } either way.
export async function runPeerlink(h, args, { timeout = 15000, quiet = false, title = "peerlink" } = {}) {
  let text = "";
  try { text = (await h.readTextFile(`${h.home()}/.peerlink/launch.json`)) || ""; } catch {}
  const { cmd, args: argv } = peerlinkCommand(text, h.home(), h.windows(), args);
  let r;
  try { r = await h.exec(cmd, argv, { timeout }); } catch (e) { r = { code: -1, stdout: "", stderr: "", error: String(e?.message || e) }; }
  if (r.code !== 0 && !quiet) {
    try { h.notify({ title, body: failure(r), level: "warning" }); } catch {}
  }
  return r;
}
