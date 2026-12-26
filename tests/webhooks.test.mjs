// Webhooks for agents waiting at a prompt: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTarget, problem, webhookCfg, blockedCount, look, sender, HOLD_MS, RESEND_MS } from "../mods/work/webhooks.js";

const CFG = { on: "http://light/on", off: "GET http://light/off" };

test("an address: POST unless it says GET, empty is off, anything else is refused", () => {
  assert.deepEqual(parseTarget(" http://x/a?b=c "), { method: "POST", url: "http://x/a?b=c" });
  assert.deepEqual(parseTarget("get https://x"), { method: "GET", url: "https://x" });
  assert.equal(parseTarget(""), null);
  assert.equal(problem(""), "");
  for (const bad of ["light", "ftp://x", "http://", "http:///x", "PUT http://x", "http://x y"]) assert.match(problem(bad), /web address/);
});

test("a missing or broken setting is off", () => {
  for (const v of [undefined, null, 3, "x", { on: 4 }]) assert.deepEqual(webhookCfg(v), { on: "", off: "" });
});

test("only blocked agents in live terminals count, not finished or idle ones", () => {
  const live = status => ({ state: "live", status });
  assert.equal(blockedCount([live("blocked"), live({ state: "blocked" }), live("done"), live("idle"), live("working"), live(null),
    { state: "finished", status: "blocked" }, {}, null]), 2);
  assert.equal(blockedCount(undefined), 0);
});

test("the first look sends the state there is", () => {
  const r = look(null, CFG, 0, 1000);
  assert.equal(r.call.url, "http://light/off");
  assert.equal(r.call.method, "GET");
});

test("on after the hold, once; off at once; a count alone changes nothing", () => {
  let s = look(null, CFG, 0, 0).state, r;
  r = look(s, CFG, 1, 1000); assert.equal(r.call, null); s = r.state;
  r = look(s, CFG, 1, 1000 + HOLD_MS); s = r.state;
  assert.equal(r.call.url, "http://light/on");
  const { ts, ...sent } = r.call.body;
  assert.deepEqual(sent, { event: "waiting.on", source: "herdr", waiting: 1, counts: { blocked: 1 } });
  assert.ok(ts);
  r = look(s, CFG, 2, 4000); assert.equal(r.call, null); s = r.state;
  r = look(s, CFG, 0, 5000); assert.equal(r.call.body.event, "waiting.off");
});

test("a prompt answered within the hold is never sent, and the next one holds afresh", () => {
  let s = look(null, CFG, 0, 0).state, r;
  for (const [n, at] of [[1, 1000], [0, 2000], [1, 3500], [0, 4500]]) { r = look(s, CFG, n, at); assert.equal(r.call, null); s = r.state; }
});

test("the state is sent again every five minutes, on and off", () => {
  let s = look(null, CFG, 0, 0).state;
  assert.equal(look(s, CFG, 0, RESEND_MS - 1).call, null);
  assert.equal(look(s, CFG, 0, RESEND_MS).call.body.event, "waiting.off");
  s = look(look(s, CFG, 1, 1000).state, CFG, 1, 5000).state;
  assert.equal(look(s, CFG, 1, 5000 + RESEND_MS).call.body.event, "waiting.on");
});

test("clearing the addresses while on sends one last off", () => {
  let s = look(look(null, CFG, 1, 0).state, CFG, 1, 5000).state;
  const none = { on: "", off: "" };
  let r = look(s, none, 1, 6000);
  assert.equal(r.call.body.event, "waiting.off");
  assert.deepEqual(look(r.state, none, 1, 7000), { state: null, call: null });
});

test("one empty address: that change is noted, not sent", () => {
  const r = look(null, { on: "http://x/on", off: "" }, 0, 0);
  assert.equal(r.call, null);
  assert.equal(r.state.on, false);
});

test("calls go one at a time, a stale one in between is dropped", async () => {
  const seen = []; let release;
  const send = sender({ log() {}, after() {}, fetch: url => { seen.push(url); return new Promise(ok => { release = () => ok({ status: 200 }); }); } });
  const call = url => ({ method: "GET", url, body: { event: "e" } });
  const run = send(call("a")); send(call("b")); send(call("c"));
  release(); await new Promise(r => setImmediate(r)); release(); await run;
  assert.deepEqual(seen, ["a", "c"]);
});

test("a failure is logged once, without the address, and so is the recovery", async () => {
  const log = []; let ok = false;
  const send = sender({ log: l => log.push(l), after() {}, fetch: async url => { if (!ok) throw new Error(`can't reach ${url}`); return { status: 200 }; } });
  const call = { method: "POST", url: "http://x/?token=abc", body: { event: "waiting.on" } };
  await send(call); await send(call); ok = true; await send(call); await send(call);
  assert.equal(log.length, 2);
  assert.ok(!log.join().includes("token"));
});

test("no answer, or an error answer, is a failure and doesn't block the next call", async () => {
  const log = [];
  const slow = sender({ log: l => log.push(l), after: (_ms, fn) => setImmediate(fn), fetch: () => new Promise(() => {}) });
  await slow({ method: "GET", url: "http://x", body: { event: "waiting.on" } });
  const refused = sender({ log: l => log.push(l), after() {}, fetch: async () => ({ status: 401 }) });
  await refused({ method: "GET", url: "http://x", body: { event: "waiting.on" } });
  assert.match(log[0], /in time/); assert.match(log[1], /401/);
});
