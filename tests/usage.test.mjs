// sysmon's Claude usage parsing: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { tokenFrom, parseUsage, parseCache, span } from "../mods/sysmon/usage.js";

const now = Date.parse("2026-01-10T12:00:00Z");
const api = {
  five_hour: { utilization: 31.0, resets_at: "2026-01-10T14:30:00+00:00" },
  seven_day: { utilization: 6.0, resets_at: "2026-01-14T04:00:00+00:00" },
  seven_day_opus: null,
};

test("the endpoint's answer gives both windows", () => {
  const u = parseUsage(api, now);
  assert.deepEqual(u.five, { pct: 31, resetsAt: Date.parse("2026-01-10T14:30:00Z"), reset: false });
  assert.equal(u.week.pct, 6);
  assert.equal(u.at, now);
});

test("a window past its reset shows as reset, not its old number", () => {
  const u = parseUsage({ ...api, five_hour: { utilization: 100, resets_at: "2026-01-10T11:00:00Z" } }, now);
  assert.equal(u.five.pct, null);
  assert.equal(u.five.reset, true);
  assert.equal(u.week.pct, 6);
});

test("precise utilization wins, and percentages stay in 0..100", () => {
  assert.equal(parseUsage({ five_hour: { utilization: 13, utilization_precise: 13.3 } }, now).five.pct, 13.3);
  assert.equal(parseUsage({ five_hour: { utilization: 140 } }, now).five.pct, 100);
  assert.equal(parseUsage({ five_hour: { utilization: null } }, now).five.pct, null);
});

test("nothing usable gives null", () => {
  assert.equal(parseUsage(null, now), null);
  assert.equal(parseUsage({ error: { type: "x" } }, now), null);
});

test("the stored login gives its token only while it's valid", () => {
  const cred = exp => JSON.stringify({ claudeAiOauth: { accessToken: "tok", expiresAt: exp } });
  assert.equal(tokenFrom(cred(now + 1000) + "\n", now), "tok");
  assert.equal(tokenFrom(cred(now - 1000), now), null);
  assert.equal(tokenFrom("", now), null);
  assert.equal(tokenFrom("not json", now), null);
  assert.equal(tokenFrom(JSON.stringify({ other: {} }), now), null);
});

test("Claude Code's cache is used only for the account signed in now", () => {
  const file = me => JSON.stringify({
    oauthAccount: { accountUuid: me },
    cachedUsageUtilization: { fetchedAtMs: now - 60000, accountUuid: "a1", utilization: api },
  });
  const c = parseCache(file("a1"), now);
  assert.equal(c.five.pct, 31);
  assert.equal(c.at, now - 60000);
  assert.equal(parseCache(file("a2"), now), null);
  assert.equal(parseCache("{}", now), null);
  assert.equal(parseCache("", now), null);
});

test("spans are short", () => {
  assert.equal(span(20000), "<1m");
  assert.equal(span(38 * 60000), "38m");
  assert.equal(span(134 * 60000), "2h 14m");
  assert.equal(span(120 * 60000), "2h");
  assert.equal(span((3 * 24 + 4) * 3600000), "3d 4h");
  assert.equal(span(-5), "<1m");
  assert.equal(span(NaN), "?");
});

test("the signed-in account is its email, else its name", async () => {
  const { accountOf } = await import("../mods/sysmon/usage.js");
  assert.equal(accountOf(JSON.stringify({ oauthAccount: { emailAddress: "alex@example.com", displayName: "Alex" } })), "alex@example.com");
  assert.equal(accountOf(JSON.stringify({ oauthAccount: { displayName: "Alex" } })), "Alex");
  assert.equal(accountOf("not json"), "");
  assert.equal(accountOf("{}"), "");
});
