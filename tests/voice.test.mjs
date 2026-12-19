// The voice mod's chip and "heard" line, from the voice state (herdr voice's, or peerlink's): node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { parse, chip, line, focusTarget, settingsTip, wakeTip, RESULT_S } from "../mods/voice/state.js";
import { readFileSync } from "node:fs";
import { pickSource, voicedCommand, herdrStatePath, runVoice, postVoice, POST_TIMEOUT_MS } from "../mods/voice/source.js";

const on = { on: true, installed: true, helper: "running", paused: false };
const agentPane = [{ pane: "p1", terminal: "t1", name: null, title: "api", status: "idle" }, { pane: "p2", terminal: "t2", title: "zsh", status: null }];

test("a broken or missing file reads as Voice off", () => {
  assert.deepEqual(parse("{not json"), {});
  assert.deepEqual(parse(""), {});
  assert.equal(chip(parse(null), null).mode, "off");
});

test("off and not installed point at the work settings (peerlink's web UI for its own voice), and never switch anything on", () => {
  assert.equal(chip({ on: false }, null).mode, "off");
  assert.match(chip({ on: false }, null).tip, /work settings \(the gear\) › Voice/);
  assert.equal(chip({ on: true, installed: false }, null).mode, "install");
  assert.match(chip({ on: true, installed: false }, null).tip, /Install the voice helper in the work settings/);
  assert.match(chip({ on: true, installed: false, source: "peerlink" }, null).tip, /peerlink's web UI/);
});

test("the mic shows herdr voice when it's on, else peerlink's while that one is on", () => {
  const off = JSON.stringify({ on: false }), on = JSON.stringify({ on: true });
  assert.deepEqual(pickSource(on, on), { source: "herdr", text: on });
  assert.deepEqual(pickSource(off, on), { source: "peerlink", text: on });
  assert.deepEqual(pickSource("", on), { source: "peerlink", text: on });
  assert.deepEqual(pickSource(off, off), { source: "herdr", text: off });
  assert.deepEqual(pickSource("", ""), { source: "herdr", text: "" });
  assert.deepEqual(pickSource("{broken", ""), { source: "herdr", text: "{broken" });
});

test("herdr voice's actions run its service, on every system", () => {
  assert.deepEqual(voicedCommand("/Users/x", false, ["cancel"]), { cmd: "python3", args: ["/Users/x/.herdr-voice/voiced.py", "cancel"] });
  assert.deepEqual(voicedCommand("C:\\Users\\x", true, ["ensure"]), { cmd: "python", args: ["C:\\Users\\x\\.herdr-voice\\voiced.py", "ensure"] });
  assert.equal(herdrStatePath("/Users/x", false), "/Users/x/.herdr-voice/voice.json");
});

test("a failed action says why, from voiced's JSON error", async () => {
  const notes = [];
  const h = { exec: async () => ({ code: 1, stdout: '{"error": "Voice is off"}\n', stderr: "" }), readTextFile: async () => "",
    notify: n => notes.push(n), home: () => "/Users/x", windows: () => false };
  await runVoice(h, "herdr", ["cancel"]);
  assert.equal(notes[0].body, "Voice is off");
  await runVoice(h, "herdr", ["ensure"], { quiet: true });
  assert.equal(notes.length, 1);
});

test("cancel, pause and resume post straight to the running service, without starting python", async () => {
  const posts = [], execs = [];
  const h = { exec: async (...a) => { execs.push(a); return { code: 0, stdout: "{}", stderr: "" }; },
    readTextFile: async p => (p === "C:\\Users\\x\\.herdr-voice\\service.json" ? '{"port": 5123, "token": "tok", "pid": 1}' : ""),
    notify: () => {}, home: () => "C:\\Users\\x", windows: () => true, sleep: () => new Promise(() => {}),
    fetch: async (url, init) => { posts.push([url, init.headers.Authorization, JSON.parse(init.body)]); return { status: 200, json: async () => ({ ok: true }) }; } };
  const r = await runVoice(h, "herdr", ["cancel"]);
  assert.equal(r.code, 0);
  await runVoice(h, "herdr", ["resume"]);
  assert.deepEqual(posts, [["http://127.0.0.1:5123/api/voice/cancel", "Bearer tok", { how: "click" }],
                           ["http://127.0.0.1:5123/api/voice/pause", "Bearer tok", { paused: false }]]);
  assert.equal(execs.length, 0);
  await runVoice(h, "herdr", ["ensure"], { quiet: true });
  assert.equal(execs.length, 1);
});

test("with no service to reach, or an old token, the action goes through voiced.py", async () => {
  for (const fetch of [async () => { throw new Error("refused"); }, async () => ({ status: 403, json: async () => ({}) })]) {
    const execs = [];
    const h = { exec: async (...a) => { execs.push(a); return { code: 0, stdout: "{}", stderr: "" }; },
      readTextFile: async () => '{"port": 5123, "token": "tok"}', notify: () => {}, home: () => "/Users/x", windows: () => false,
      fetch, sleep: () => new Promise(() => {}) };
    await runVoice(h, "herdr", ["cancel"]);
    assert.deepEqual(execs[0].slice(0, 2), ["python3", ["/Users/x/.herdr-voice/voiced.py", "cancel"]]);
  }
});

test("a service that answers with an error, or not in time, falls back to voiced.py", async () => {
  const hang = () => new Promise(() => {}), now = () => Promise.resolve();
  const cases = [
    [async () => ({ status: 500, json: async () => ({ error: "boom" }) }), hang],
    [async () => ({ status: 404, json: async () => ({}) }), hang],
    [async () => ({ status: 302, json: async () => ({}) }), hang],
    [hang, now], // no answer: the timeout wins
  ];
  for (const [fetch, sleep] of cases) {
    const execs = [], waits = [];
    const h = { exec: async (...a) => { execs.push(a); return { code: 0, stdout: "{}", stderr: "" }; },
      readTextFile: async () => '{"port": 5123, "token": "tok"}', notify: () => {}, home: () => "/Users/x", windows: () => false,
      fetch, sleep: ms => { waits.push(ms); return sleep(); } };
    const r = await runVoice(h, "herdr", ["cancel"]);
    assert.equal(r.code, 0);
    assert.deepEqual(execs[0].slice(0, 2), ["python3", ["/Users/x/.herdr-voice/voiced.py", "cancel"]]);
    assert.deepEqual(waits, [POST_TIMEOUT_MS]);
  }
  assert.ok(POST_TIMEOUT_MS < 2000, "a cancel lands inside the 2 s send delay");
});

test("without a way to time the wait, the post isn't tried", async () => {
  let fetched = 0;
  const h = { exec: async () => ({ code: 0, stdout: "{}", stderr: "" }), readTextFile: async () => '{"port": 1, "token": "t"}',
    notify: () => {}, home: () => "/Users/x", windows: () => false, fetch: async () => { fetched++; return { status: 200 }; } };
  assert.equal(await postVoice(h, "cancel"), null);
  assert.equal(fetched, 0);
});

test("the listen key posts to the service, and does nothing for peerlink's own voice", async () => {
  const posts = [], execs = [];
  const h = { exec: async (...a) => { execs.push(a); return { code: 0, stdout: "{}", stderr: "" }; },
    readTextFile: async () => '{"port": 5123, "token": "tok"}', notify: () => {}, home: () => "/Users/x", windows: () => false,
    sleep: () => new Promise(() => {}),
    fetch: async (url, init) => { posts.push([url, JSON.parse(init.body)]); return { status: 200, json: async () => ({ listening: true }) }; } };
  assert.equal((await runVoice(h, "herdr", ["listen"])).code, 0);
  assert.deepEqual(posts, [["http://127.0.0.1:5123/api/voice/listen", {}]]);
  assert.equal((await runVoice(h, "peerlink", ["listen"])).code, 0);
  assert.equal(execs.length, 0);
});

test("the voice and work mods carry the same voice source", () => {
  assert.equal(readFileSync(new URL("../mods/work/voice-source.js", import.meta.url), "utf8"),
    readFileSync(new URL("../mods/voice/source.js", import.meta.url), "utf8"));
});

test("listening names the agent in focus, or says there's none", () => {
  const agent = focusTarget({ pane: "p1", terminal: "t1" }, agentPane);
  assert.deepEqual(agent, { name: "api", agent: true });
  assert.equal(chip(on, agent).label, "api");
  const shell = focusTarget({ pane: "p2", terminal: "t2" }, agentPane);
  assert.equal(shell.agent, false);
  assert.equal(chip(on, shell).label, "no agent here");
  assert.equal(chip(on, focusTarget({ pane: "pm", terminal: null }, agentPane)).label, "no agent here");
});

test("while hearing it shows the locked target and pulses", () => {
  const c = chip({ ...on, hearing: true, target: { terminal: "t1", name: "work / api" } }, { name: "zsh", agent: false });
  assert.deepEqual([c.mode, c.label, c.pulse], ["hearing", "→ work / api", true]);
  assert.equal(chip({ ...on, hearing: true, target: { error: "no agent here" } }, null).label, "no agent here");
});

test("paused and errors", () => {
  assert.equal(chip({ ...on, paused: true }, null).mode, "paused");
  assert.equal(chip({ ...on, helper: "restarting", error: "no microphone" }, null).mode, "error");
  assert.equal(chip({ ...on, helper: "starting" }, null).mode, "starting");
});

test("the line counts down while something waits, says how to drop it, and never asks for the keyboard", () => {
  const v = { ...on, pending: { id: 3, text: "run the tests", to: "work / api", until: 100 } };
  const l = line(v, 98.4);
  assert.equal(l.text, "heard: “run the tests” · sending to work / api in 2s · say cancel or click to drop");
  assert.equal(l.cancels, true);
  assert.doesNotMatch(l.text, /busy/, "an agent mid-turn gets the text at once: queued never means busy");
  assert.equal("wantsKeys" in l, false, "Esc is the agent's: the line never takes the keyboard");
  assert.equal(line(v, 99.5).text.includes("in 1s"), true);
  assert.match(line(v, 101).text, /sending to work \/ api when you finish/, "held while you're still talking to that tab");
  assert.equal(chip(v, null).mode, "pending");
});

test("text held behind a dialog shows as queued, and a click drops it", () => {
  const v = { ...on, queued: [{ to: "work / api", terminal: "t1", text: "check the logs", since: 1 }] };
  const l = line(v, 5);
  assert.equal(l.text, "queued for work / api until it's free to type into: “check the logs” · click to drop");
  assert.equal(l.cancels, true);
  assert.deepEqual([chip(v, null).mode, chip(v, null).label], ["queued", "queued → work / api"]);
});

test("a silent microphone is a warning on the chip and the line, naming the device", () => {
  const w = "your mic (Pods) is sending silence: check it's connected to this computer, or pick another input in peerlink's web UI, Settings > Voice";
  const v = { ...on, device: "Pods", warning: w };
  const c = chip(v, { name: "api", agent: true });
  assert.deepEqual([c.mode, c.label], ["warn", "mic silent"]);
  assert.match(c.tip, /your mic \(Pods\) is sending silence/);
  assert.equal(line(v, 1).kind, "warn");
  assert.match(line(v, 1).text, /Pods/);
  assert.equal(line({ ...v, paused: true }, 1), null, "paused: no warning");
});

test("the chip's tooltip names the microphone and the timings", () => {
  const c = chip({ ...on, device: "USB Audio", send_delay: 3.5, pause: 0.8 }, { name: "api", agent: true });
  assert.match(c.tip, /Mic: USB Audio · sends after 3.5s · a 0.8s pause ends a sentence/);
  assert.match(settingsTip({ send_delay: 0 }), /sends at once/);
  assert.match(settingsTip({}), /Mic: system default · sends after 2s · a 1.2s pause/);
});

test("the suggested cancel key is free in terminals and goes to the work toolbar's mic", () => {
  const keys = JSON.parse(readFileSync(new URL("../mods/voice/keys.json", import.meta.url)));
  assert.deepEqual(keys, { global: { "ctrl-shift-x": "work.voice-cancel", "ctrl-shift-h": "work.voice-listen" } });
});

test("after it, the line says what happened for a few seconds, then goes", () => {
  const at = 50;
  assert.match(line({ ...on, last: { text: "hi", to: "api", ok: true, at } }, at + 1).text, /^sent to api/);
  assert.match(line({ ...on, last: { text: "hi", cancelled: true, to: "api", at } }, at + 1).text, /^cancelled/);
  assert.match(line({ ...on, last: { text: "ls", error: "no agent here", at } }, at + 1).text, /^no agent here: “ls” wasn't sent/);
  assert.match(line({ ...on, last: { text: "x", to: "api", ok: false, error: "gone", at } }, at + 1).text, /^couldn't send to api/);
  assert.equal(line({ ...on, last: { text: "hi", to: "api", ok: true, at } }, at + RESULT_S + 1), null);
  assert.equal(line({ ...on, last: { text: "hi", to: "api", ok: true, at } }, at + 1).cancels, false);
  assert.equal(line({ on: false, pending: { id: 1, text: "x", to: "y", until: 9 } }, 1), null);
});

test("the voice and work mods carry the same voice state", () => {
  assert.equal(readFileSync(new URL("../mods/work/voice-state.js", import.meta.url), "utf8"),
    readFileSync(new URL("../mods/voice/state.js", import.meta.url), "utf8"));
});

test("the palette's Voice commands go to the work toolbar, which draws the mic", () => {
  const mod = JSON.parse(readFileSync(new URL("../mods/voice/mod.json", import.meta.url)));
  assert.deepEqual(mod.palette.map(p => p.command), ["work.voice-cancel", "work.voice-toggle", "work.voice-listen"]);
});

test("with the wake word on, the tooltip says how to be heard, and the line counts down the window after it", () => {
  const wake = { ...on, trigger: "wake", wake: "herdr" };
  assert.match(chip(wake, { name: "api", agent: true }).tip, /Start with “herdr” \(or press the listen key, ctrl-shift-h\)/);
  assert.equal(wakeTip({ ...on, trigger: "always" }), "");
  assert.equal(wakeTip(on), ""); // an older service, or peerlink's voice: no wake word there
  const l = line({ ...wake, awake_until: 106.2 }, 100);
  assert.equal(l.kind, "muted");
  assert.match(l.text, /^listening · 7s · what you say now goes to the tab in focus without “herdr”/);
  assert.equal(line({ ...wake, awake_until: 99 }, 100), null);
  assert.equal(line({ ...wake, awake_until: 106, paused: true }, 100), null);
  assert.equal(line({ ...on, trigger: "always", awake_until: 106 }, 100), null);
  // what's waiting to be sent comes first
  assert.equal(line({ ...wake, awake_until: 106, pending: { id: 3, text: "x", to: "api", until: 101 } }, 100).kind, "pending");
});
