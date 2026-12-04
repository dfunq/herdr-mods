// The peerlink daemon, as the mod talks to it: pairing, then calls as the owner with the paired token.
//
// The token is kept in this module's memory only, never in localStorage or a file: agents run as the same user and
// can read any file, and herdr-app's localStorage is a file. It goes when herdr-app quits or the daemon restarts, and
// you pair again. No herdr imports, so node tests drive it with a fake fetch.

export const BASE = "http://127.0.0.1:7899";
export const DEVICE = "herdr";

// Shared by every copy of the mod (module code runs once per source version).
const state = { token: "", pairing: null, error: "", device: "" };

export function status() {
  if (state.token) return { paired: true, device: state.device };
  if (state.pairing) return { pairing: true, code: state.pairing.code, expires: state.pairing.expires };
  return { error: state.error };
}

export function forget(why = "") {
  state.token = "";
  state.pairing = null;
  state.error = why;
}

async function json(r) {
  try { return await r.json(); } catch { return {}; }
}

// Ask the daemon for a pairing. You're asked on Touch ID or in chat; approve only if the code matches the panel.
export async function startPairing({ fetch, base = BASE, now = Date.now }) {
  state.error = "";
  let r;
  try {
    r = await fetch(`${base}/api/owner/pair`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ device: DEVICE }) });
  } catch (e) {
    state.error = "peerlink isn't running";
    return status();
  }
  const out = await json(r);
  if (r.status !== 200) {
    state.error = out.error || `peerlink answered ${r.status}`;
    return status();
  }
  state.pairing = { id: out.pair, code: out.code, poll: out.poll, expires: now() + (out.expires_in_s || 120) * 1000 };
  return status();
}

// One poll of the pairing in progress. Returns the new status; the token is kept here, never handed out.
export async function pollPairing({ fetch, base = BASE, now = Date.now }) {
  const p = state.pairing;
  if (!p) return status();
  if (now() > p.expires + 30000) { forget("the pairing expired: pair again"); return status(); }
  let r;
  try {
    r = await fetch(`${base}/api/owner/pair/${encodeURIComponent(p.id)}`, { headers: { "X-Pair-Poll": p.poll } });
  } catch {
    return status();
  }
  const out = await json(r);
  if (r.status !== 200) { forget(out.error || "the pairing is gone: pair again"); return status(); }
  if (out.status === "paired" && out.token) {
    state.token = out.token;
    state.device = out.device || DEVICE;
    state.pairing = null;
  } else if (out.status === "denied") {
    forget("turned down");
  } else if (out.status === "expired") {
    forget("nobody answered in time: pair again");
  } else if (out.status !== "pending") {
    forget(`pairing ${out.status}`);
  }
  return status();
}

// A call as the owner. {code, body}. A 401 means the token is gone (restart, revoke, 12 h idle): back to unpaired.
// A 428 means the action loosens a guard: confirm() asks you again (Touch ID or chat), then it is tried once more.
export async function call({ fetch, base = BASE }, method, path, body, { confirm } = {}) {
  if (!state.token) return { code: 401, body: { error: "not paired" } };
  const send = async () => {
    const headers = { Authorization: `Owner ${state.token}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let r;
    try {
      r = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      return { code: 0, body: { error: "peerlink isn't running" } };
    }
    return { code: r.status, body: await json(r) };
  };
  let out = await send();
  if (out.code === 428 && confirm) {
    const ok = await confirm(out.body.step_up || "this change");
    if (!ok) return { code: 403, body: { error: "not confirmed" } };
    out = await send();
  }
  if (out.code === 401) forget("peerlink forgot this pairing (it restarted, or you unpaired): pair again");
  return out;
}

// Ask the owner again for one risky action and wait for the answer. `sleep(ms)` waits (a cx timer in the mod).
export async function stepUp(ctx, what, { sleep, tries = 90 } = {}) {
  const asked = await call(ctx, "POST", "/api/owner/step-up", { what });
  if (asked.code !== 202) return false;
  for (let i = 0; i < tries; i++) {
    await sleep(1500);
    const got = await call(ctx, "GET", `/api/owner/step-up/${encodeURIComponent(asked.body.step_up)}`);
    if (got.code !== 200) return false;
    if (got.body.status === "yes") return true;
    if (got.body.status === "no") return false;
  }
  return false;
}

export async function unpair(ctx) {
  const me = await call(ctx, "GET", "/api/owner/me");
  if (me.code === 200) await call(ctx, "DELETE", `/api/owner/devices/${encodeURIComponent(me.body.pair)}`);
  forget("");
}

// What the panel shows, from one snapshot: leads, what waits on you (approvals first), open tasks, live agents.
export function view(snap) {
  const peers = snap?.peers?.peers ?? [];
  const leads = Object.entries(snap?.peers?.leads ?? {}).map(([space, l]) => ({ space, name: l.name, live: !!l.live, cwd: l.cwd }))
    .sort((a, b) => a.space.localeCompare(b.space));
  const items = snap?.inbox?.items ?? [];
  const approvals = items.filter((i) => i.kind === "approval");
  const inbox = items.filter((i) => i.kind !== "approval");
  const open = new Set(["open", "in_progress", "blocked", "pending"]);
  const tasks = (snap?.tasks?.tasks ?? []).filter((t) => open.has(t.status));
  return { peers, leads, approvals, inbox, tasks, version: snap?.status?.version ?? "" };
}

// Test hook: the module's state, so a test starts clean.
export function _reset() { forget(""); }
