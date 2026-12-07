// How the voice and work mods run the peerlink command: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { peerlinkCommand, failure, runPeerlink } from "../mods/voice/peerlink.js";

const conf = JSON.stringify({ python: "C:\\Python312\\python.exe", daemon: "C:\\x\\daemon\\peerlinkd.py" });

test("the voice and work mods carry the same helper", () => {
  assert.equal(readFileSync(new URL("../mods/work/peerlink.js", import.meta.url), "utf8"),
    readFileSync(new URL("../mods/voice/peerlink.js", import.meta.url), "utf8"));
});

test("launch.json's Python runs the daemon, on every system", () => {
  assert.deepEqual(peerlinkCommand(conf, "C:\\Users\\x", true, ["voice", "pause"]),
    { cmd: "C:\\Python312\\python.exe", args: ["C:\\x\\daemon\\peerlinkd.py", "voice", "pause"] });
  assert.deepEqual(peerlinkCommand(conf, "/Users/x", false, ["web"]).args, ["C:\\x\\daemon\\peerlinkd.py", "web"]);
});

test("without launch.json, Windows runs peerlink.cmd: it can't run the sh launcher", () => {
  for (const text of ["", "{broken", "{}", JSON.stringify({ python: "", daemon: "d" })]) {
    assert.deepEqual(peerlinkCommand(text, "C:\\Users\\x", true, ["voice", "cancel"]),
      { cmd: "C:\\Users\\x/.peerlink/bin/peerlink.cmd", args: ["voice", "cancel"] });
    assert.equal(peerlinkCommand(text, "/Users/x", false, []).cmd, "/Users/x/.peerlink/bin/peerlink");
  }
});

test("a failure is worded from peerlink's last line, else why it couldn't start", () => {
  assert.equal(failure({ code: 1, stderr: "Traceback\nConnectionRefusedError: refused\n" }), "ConnectionRefusedError: refused");
  assert.equal(failure({ code: -1, stderr: "", error: "spawn C:\\Users\\x/.peerlink/bin/peerlink ENOENT" }), "spawn C:\\Users\\x/.peerlink/bin/peerlink ENOENT");
  assert.equal(failure({ code: 2, stderr: "", stdout: "" }), "peerlink stopped with code 2");
});

const fake = (result, launch = conf) => {
  const calls = [], notes = [];
  return { calls, notes, h: {
    home: () => "C:\\Users\\x", windows: () => true,
    readTextFile: async () => launch,
    exec: async (cmd, args, opts) => { calls.push({ cmd, args, opts }); if (result instanceof Error) throw result; return result; },
    notify: n => notes.push(n),
  } };
};

test("a run that works says nothing", async () => {
  const f = fake({ code: 0, stdout: "{}", stderr: "" });
  const r = await runPeerlink(f.h, ["voice", "pause"], { timeout: 15000 });
  assert.equal(r.code, 0);
  assert.deepEqual(f.calls, [{ cmd: "C:\\Python312\\python.exe", args: ["C:\\x\\daemon\\peerlinkd.py", "voice", "pause"], opts: { timeout: 15000 } }]);
  assert.deepEqual(f.notes, []);
});

test("a run that can't start, or fails, shows a notification instead of passing silently", async () => {
  const f = fake(new Error("spawn C:\\Users\\x/.peerlink/bin/peerlink.cmd ENOENT"), "");
  const r = await runPeerlink(f.h, ["voice", "pause"], { title: "Voice" });
  assert.equal(r.code, -1);
  assert.equal(f.calls[0].cmd, "C:\\Users\\x/.peerlink/bin/peerlink.cmd");
  assert.deepEqual(f.notes, [{ title: "Voice", body: "spawn C:\\Users\\x/.peerlink/bin/peerlink.cmd ENOENT", level: "warning" }]);
  const g = fake({ code: 1, stdout: "", stderr: "peerlink: the daemon did not start\n" });
  await runPeerlink(g.h, ["web"]);
  assert.equal(g.notes[0].body, "peerlink: the daemon did not start");
  const q = fake({ code: 1, stdout: "", stderr: "x" });
  await runPeerlink(q.h, ["web"], { quiet: true });
  assert.deepEqual(q.notes, []);
});

test("an unreadable launch.json falls back to the launcher", async () => {
  const f = fake({ code: 0, stdout: "", stderr: "" });
  f.h.readTextFile = async () => { throw new Error("no such file"); };
  await runPeerlink(f.h, ["voice", "resume"]);
  assert.equal(f.calls[0].cmd, "C:\\Users\\x/.peerlink/bin/peerlink.cmd");
});
