// mods/peerlink/client.js against a fake daemon: node --test tests/
// Set PEERLINK_URL to a test daemon started with PEERLINK_TEST_OWNER=yes to run the last test against it too.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as client from "../mods/peerlink/client.js";

const BASE = "http://daemon";

// A daemon in miniature: one pairing, approved by `answer`, then the token on owner routes.
function daemon({ answer = "yes", stepUp = "yes" } = {}) {
  const d = { calls: [], token: "tok-1", poll: "poll-1", status: "pending", stepped: false, revoked: false };
  d.fetch = async (url, opts = {}) => {
    const path = url.slice(BASE.length);
    const method = opts.method || "GET";
    const h = opts.headers || {};
    d.calls.push({ method, path, headers: h, body: opts.body });
    const reply = (status, body) => ({ status, json: async () => body });
    if (method === "POST" && path === "/api/owner/pair") {
      d.status = answer === "yes" ? "paired" : answer === "no" ? "denied" : "pending";
      return reply(200, { pair: "p1", code: "418 203", poll: d.poll, expires_in_s: 120 });
    }
    if (path === "/api/owner/pair/p1") {
      if (h["X-Pair-Poll"] !== d.poll) return reply(404, { error: "no such pairing" });
      const out = d.status === "paired" && !d.handed ? { status: "paired", token: d.token, device: "herdr" } : { status: d.status };
      if (out.token) d.handed = true;
      return reply(200, out);
    }
    if (h.Authorization !== `Owner ${d.token}` || d.revoked) return reply(401, { error: "pair first" });
    if (path === "/api/owner/me") return reply(200, { pair: "p1", device: "herdr" });
    if (method === "DELETE" && path === "/api/owner/devices/p1") { d.revoked = true; return reply(200, { ok: true }); }
    if (path === "/api/owner/step-up") return reply(202, { step_up: "u2" });
    if (path === "/api/owner/step-up/u2") { d.stepped = stepUp === "yes"; return reply(200, { status: stepUp }); }
    if (path === "/api/config") {
      if (!d.stepped) return reply(428, { error: "needs a fresh confirmation", step_up: "change auto_approve_all" });
      d.stepped = false;
      return reply(200, { auto_approve_all: true });
    }
    if (path === "/api/snapshot") return reply(200, { status: { version: "1.2.3" }, peers: { peers: [{ id: "a1", name: "x" }], leads: { b: { name: "y", live: true }, a: { name: "z" } } },
      inbox: { items: [{ kind: "approval", id: "s1" }, { kind: "task", id: "t1" }] }, tasks: { tasks: [{ id: "t1", status: "open" }, { id: "t2", status: "done" }] } });
    return reply(404, { error: "not found" });
  };
  return d;
}

const ctx = (d) => ({ fetch: d.fetch, base: BASE });

beforeEach(() => client._reset());

test("pairing shows the code, then holds the token and sends it as Owner", async () => {
  const d = daemon();
  let s = await client.startPairing(ctx(d));
  assert.deepEqual([s.pairing, s.code], [true, "418 203"]);
  assert.equal(JSON.parse(d.calls[0].body).device, "herdr");
  s = await client.pollPairing(ctx(d));
  assert.deepEqual(s, { paired: true, device: "herdr" });
  assert.equal(JSON.stringify(client.status()).includes(d.token), false, "the status never shows the token");
  const r = await client.call(ctx(d), "GET", "/api/snapshot");
  assert.equal(r.code, 200);
  assert.equal(d.calls.at(-1).headers.Authorization, "Owner tok-1");
});

test("a turned-down pairing leaves it unpaired with the reason", async () => {
  const d = daemon({ answer: "no" });
  await client.startPairing(ctx(d));
  const s = await client.pollPairing(ctx(d));
  assert.deepEqual(s, { error: "turned down" });
  assert.equal((await client.call(ctx(d), "GET", "/api/snapshot")).code, 401);
});

test("a pending pairing expires on the client too", async () => {
  const d = daemon({ answer: "later" });
  let t = 0;
  await client.startPairing({ ...ctx(d), now: () => t });
  t = 200000;
  const s = await client.pollPairing({ ...ctx(d), now: () => t });
  assert.match(s.error, /expired/);
});

test("a 401 (daemon restarted, or unpaired) drops the token", async () => {
  const d = daemon();
  await client.startPairing(ctx(d));
  await client.pollPairing(ctx(d));
  d.revoked = true;
  const r = await client.call(ctx(d), "GET", "/api/snapshot");
  assert.equal(r.code, 401);
  assert.match(client.status().error, /pair again/);
});

test("a 428 asks again, then retries once", async () => {
  const d = daemon();
  await client.startPairing(ctx(d));
  await client.pollPairing(ctx(d));
  const asked = [];
  const confirm = (what) => { asked.push(what); return client.stepUp(ctx(d), what, { sleep: async () => {} }); };
  const r = await client.call(ctx(d), "PUT", "/api/config", { auto_approve_all: true }, { confirm });
  assert.equal(r.code, 200);
  assert.deepEqual(asked, ["change auto_approve_all"]);
});

test("a no on the second ask stops it", async () => {
  const d = daemon({ stepUp: "no" });
  await client.startPairing(ctx(d));
  await client.pollPairing(ctx(d));
  const confirm = (what) => client.stepUp(ctx(d), what, { sleep: async () => {} });
  const r = await client.call(ctx(d), "PUT", "/api/config", { auto_approve_all: true }, { confirm });
  assert.equal(r.code, 403);
});

test("unpair revokes on the daemon and forgets", async () => {
  const d = daemon();
  await client.startPairing(ctx(d));
  await client.pollPairing(ctx(d));
  await client.unpair(ctx(d));
  assert.equal(d.revoked, true);
  assert.equal(client.status().paired, undefined);
});

test("view: approvals apart from the rest, leads sorted, open tasks only", () => {
  const v = client.view({ status: { version: "1" }, peers: { peers: [], leads: { b: { name: "y", live: true }, a: { name: "z" } } },
    inbox: { items: [{ kind: "approval", id: "s1" }, { kind: "task", id: "t1" }] }, tasks: { tasks: [{ id: "t1", status: "open" }, { id: "t2", status: "done" }, { id: "t3", status: "in_progress" }] } });
  assert.deepEqual(v.approvals.map((i) => i.id), ["s1"]);
  assert.deepEqual(v.inbox.map((i) => i.id), ["t1"]);
  assert.deepEqual(v.leads.map((l) => l.space), ["a", "b"]);
  assert.deepEqual(v.tasks.map((t) => t.id), ["t1", "t3"]);
});

test("against a test daemon (PEERLINK_URL)", { skip: !process.env.PEERLINK_URL }, async () => {
  const c = { fetch, base: process.env.PEERLINK_URL };
  let s = await client.startPairing(c);
  assert.equal(s.pairing, true, JSON.stringify(s));
  for (let i = 0; i < 20 && !s.paired; i++) {
    await new Promise((r) => setTimeout(r, 300));
    s = await client.pollPairing(c);
  }
  assert.equal(s.paired, true, JSON.stringify(s));
  const snap = await client.call(c, "GET", "/api/snapshot");
  assert.equal(snap.code, 200);
  assert.ok(client.view(snap.body).version);
  const confirm = (what) => client.stepUp(c, what, { sleep: (ms) => new Promise((r) => setTimeout(r, 200)) });
  const cfg = await client.call(c, "PUT", "/api/config", { night_guard: "22-8" }, { confirm });
  assert.equal(cfg.code, 200, JSON.stringify(cfg.body));
  assert.equal((await client.call(c, "GET", "/api/stream")).code, 403);
  await client.unpair(c);
  assert.equal((await client.call(c, "GET", "/api/snapshot")).code, 401);
});
