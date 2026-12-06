// The voice mod's chip and "heard" line, from peerlink's voice.json: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { parse, chip, line, focusTarget, RESULT_S } from "../mods/voice/state.js";

const on = { on: true, installed: true, helper: "running", paused: false };
const agentPane = [{ pane: "p1", terminal: "t1", name: null, title: "api", status: "idle" }, { pane: "p2", terminal: "t2", title: "zsh", status: null }];

test("a broken or missing file reads as Voice off", () => {
  assert.deepEqual(parse("{not json"), {});
  assert.deepEqual(parse(""), {});
  assert.equal(chip(parse(null), null).mode, "off");
});

test("off and not installed point at peerlink's web UI, and never switch anything on", () => {
  assert.equal(chip({ on: false }, null).mode, "off");
  assert.match(chip({ on: false }, null).tip, /web UI/);
  assert.equal(chip({ on: true, installed: false }, null).mode, "install");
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

test("the line counts down while something waits, and holds the keyboard for Esc", () => {
  const v = { ...on, pending: { id: 3, text: "run the tests", to: "work / api", until: 100 } };
  const l = line(v, 98.4);
  assert.equal(l.text, "heard: “run the tests” · sending to work / api in 2s · Esc cancels");
  assert.equal(l.wantsKeys, true);
  assert.equal(line(v, 99.5).text.includes("in 1s"), true);
  assert.equal(chip(v, null).mode, "pending");
});

test("after it, the line says what happened for a few seconds, then goes", () => {
  const at = 50;
  assert.match(line({ ...on, last: { text: "hi", to: "api", ok: true, at } }, at + 1).text, /^sent to api/);
  assert.match(line({ ...on, last: { text: "hi", cancelled: true, to: "api", at } }, at + 1).text, /^cancelled/);
  assert.match(line({ ...on, last: { text: "ls", error: "no agent here", at } }, at + 1).text, /^no agent here: “ls” wasn't sent/);
  assert.match(line({ ...on, last: { text: "x", to: "api", ok: false, error: "gone", at } }, at + 1).text, /^couldn't send to api/);
  assert.equal(line({ ...on, last: { text: "hi", to: "api", ok: true, at } }, at + RESULT_S + 1), null);
  assert.equal(line({ ...on, last: { text: "hi", to: "api", ok: true, at } }, at + 1).wantsKeys, false);
  assert.equal(line({ on: false, pending: { id: 1, text: "x", to: "y", until: 9 } }, 1), null);
});
