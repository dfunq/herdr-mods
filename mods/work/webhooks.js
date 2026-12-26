// Webhooks: web addresses herdr calls when an agent starts or stops waiting on you at a prompt (a permission, a
// question, a sign-in), for a desk light, a smart plug or a script. Pure, so it is tested without herdr
// (tests/webhooks.test.mjs); main.js runs it from the work toolbar.
//
// "Waiting" is herdr's own "blocked" status, which the agent reports itself. An agent that finished or sits idle
// doesn't count. Only a count leaves this computer: never an agent's name or what it asked.
//
// Each address is called with POST and a small JSON body, or, written as "GET <url>", with a plain GET, for devices
// that take a bare address. Empty is off, and both start empty. The bodies match peerlink's webhooks (event,
// waiting, counts, ts) plus "source": "herdr", so one receiver can take both and tell them apart.

export const TICK_MS = 1000;
export const HOLD_MS = 2000;      // a prompt answered at once (by an auto-approval) never reaches the light
export const RESEND_MS = 300000;  // the current state is sent again, so a device that restarted catches up
export const TIMEOUT_MS = 5000;
export const RETRY_MS = 5000;      // a failed call is tried again, for a network that drops now and then
export const RETRIES = 6;          // then the next resend gets it

// {method, url} for an address as typed, null when it's empty; throws saying why it can't be used.
export function parseTarget(value) {
  const v = String(value ?? "").trim();
  if (!v) return null;
  const m = /^(?:(GET|POST)\s+)?(https?:\/\/[^\s/]\S*)$/i.exec(v);
  if (!m) throw new Error("Use a web address starting http:// or https://, optionally after GET or POST.");
  return { method: (m[1] || "POST").toUpperCase(), url: m[2] };
}

// Why an address can't be used, or "".
export function problem(value) {
  try { parseTarget(value); return ""; } catch (e) { return e.message; }
}

// The saved setting (shared "webhooks") as {on, off} strings, whatever was in it.
export function webhookCfg(v) {
  const text = x => (typeof x === "string" ? x.trim() : "");
  return { on: text(v?.on), off: text(v?.off) };
}

// How many agents wait at a prompt, from herdr's terminals(). Not agents(): that lists only the ones in a tab, and an
// agent started outside one is the easiest to miss.
export function blockedCount(terminals) {
  return (terminals || []).filter(k => k?.state === "live" && (typeof k.status === "string" ? k.status : k.status?.state) === "blocked").length;
}

export function body(waiting, now) {
  return { event: waiting ? "waiting.on" : "waiting.off", source: "herdr", waiting, counts: { blocked: waiting }, ts: new Date(now).toISOString() };
}

const target = value => { try { return parseTarget(value); } catch { return null; } };

// One look: what was known, the setting and the count now -> { state, call }. `call` is {method, url, body} or null.
export function look(state, cfg, waiting, now) {
  if (!cfg.on && !cfg.off) {
    // Switched off while the light was on: say so once, or it would stay on.
    const old = state?.on ? target(state.cfg.off) : null;
    return { state: null, call: old && { ...old, body: body(0, now) } };
  }
  const same = state && state.cfg.on === cfg.on && state.cfg.off === cfg.off;
  const since = waiting ? (state?.since ?? now) : null;
  const on = waiting > 0 && ((same && state.on) || now - since >= HOLD_MS);
  // Not held long enough yet: the next looks decide.
  if (waiting && !on) return { state: { ...(same ? state : { on: null, sentAt: 0 }), cfg, since }, call: null };
  if (same && state.on === on && now - state.sentAt < RESEND_MS) return { state: { ...state, since }, call: null };
  const to = target(on ? cfg.on : cfg.off);
  return { state: { cfg, on, since, sentAt: now }, call: to && { ...to, body: body(on ? waiting : 0, now) }, drop: !to };
}

// Makes the calls one at a time, in order. Only the newest call is kept: an old state is no use to a light.
// A failed one is tried again, unless the address refused it (4xx) or a newer state came. send(null) drops what's left.
// h: { fetch, after(ms, fn), log }. A failure is logged once, without the address (it can hold a token).
export function sender(h) {
  let busy = false, next = null, failing = false, newest = 0;
  const once = async call => {
    const request = h.fetch(call.url, call.method === "GET" ? { method: "GET" }
      : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(call.body) });
    const late = new Promise((_, fail) => h.after(TIMEOUT_MS, () => fail(new Error("no answer in time"))));
    const r = await Promise.race([request, late]);
    if (r.status >= 400) throw Object.assign(new Error(`answered ${r.status}`), { refused: r.status < 500 });
  };
  const drain = async () => {
    busy = true;
    while (next) {
      const { call: c, tries } = next, mine = newest;
      next = null;
      try {
        await once(c);
        if (failing) h.log("webhooks: reached the address again");
        failing = false;
      } catch (e) {
        if (!failing) h.log(`webhooks: ${c.body.event} failed: ${String(e?.message || e).split(c.url).join("the address")}`);
        failing = true;
        if (!e?.refused && tries < RETRIES) h.after(RETRY_MS, () => {
          if (mine !== newest) return; // a newer state took over
          next = { call: c, tries: tries + 1 };
          if (!busy) drain();
        });
      }
    }
    busy = false;
  };
  return async call => {
    newest++;
    next = call ? { call, tries: 0 } : null;
    if (!busy) await drain();
  };
}
