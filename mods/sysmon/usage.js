// The Claude account's usage against its plan limits: the 5-hour and 7-day windows, as
// percent used plus when each resets. Pure functions (no herdr imports), so they can be
// tried with plain node. The reading is the same one Claude Code's /usage screen and its
// status line's rate_limits show.
//
// Where it comes from, in order:
//  1. Anthropic's usage endpoint, with the login Claude Code already keeps (the macOS
//     keychain item "Claude Code-credentials", else ~/.claude/.credentials.json). The
//     token is read fresh for each request, used for that one request and never kept,
//     logged or written anywhere. An expired login is not refreshed here: Claude Code
//     does that the next time it runs.
//  2. Claude Code's own cache of that same answer in ~/.claude.json
//     (cachedUsageUtilization), when it belongs to the account signed in now.

export const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
export const USAGE_HEADERS = { "anthropic-beta": "oauth-2025-04-20" };
export const KEYCHAIN_ARGS = ["find-generic-password", "-s", "Claude Code-credentials", "-w"];

const pct = v => { if (v == null || v === "") return null; const n = typeof v === "number" ? v : Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null; };

// The access token from Claude Code's stored login, or null when absent or expired.
export function tokenFrom(text, now) {
  let j;
  try { j = JSON.parse(String(text || "").trim()); } catch { return null; }
  const o = j?.claudeAiOauth;
  if (!o?.accessToken || typeof o.accessToken !== "string") return null;
  if (Number.isFinite(o.expiresAt) && o.expiresAt <= now) return null;
  return o.accessToken;
}

// One window ({ utilization, resets_at }) -> { pct, resetsAt, reset }. A window whose reset
// time has passed is shown as reset rather than with its old percentage.
function windowOf(w, now) {
  if (!w || typeof w !== "object") return null;
  const resetsAt = Date.parse(w.resets_at);
  const reset = Number.isFinite(resetsAt) && resetsAt <= now;
  return { pct: reset ? null : pct(w.utilization_precise ?? w.utilization), resetsAt: Number.isFinite(resetsAt) ? resetsAt : null, reset };
}

// The endpoint's answer (or the cache's "utilization" object) -> { five, week, at }, or null.
export function parseUsage(u, now, at = now) {
  if (!u || typeof u !== "object") return null;
  const five = windowOf(u.five_hour, now), week = windowOf(u.seven_day, now);
  if (!five && !week) return null;
  return { five, week, at };
}

// ~/.claude.json's cache, only when it is for the account signed in now (switching accounts
// leaves the old account's numbers behind).
export function parseCache(text, now) {
  let j;
  try { j = JSON.parse(text); } catch { return null; }
  const c = j?.cachedUsageUtilization;
  if (!c?.utilization) return null;
  const me = j?.oauthAccount?.accountUuid;
  if (me && c.accountUuid && me !== c.accountUuid) return null;
  return parseUsage(c.utilization, now, Number.isFinite(c.fetchedAtMs) ? c.fetchedAtMs : null);
}

// A duration in milliseconds, short: "<1m", "38m", "2h 14m", "3d 4h".
// The account Claude Code is signed in to (its email, else its name) from ~/.claude.json; "" when unknown.
export function accountOf(text) {
  let j;
  try { j = JSON.parse(text); } catch { return ""; }
  const a = j?.oauthAccount;
  return String(a?.emailAddress || a?.displayName || "");
}

export function span(ms) {
  if (!Number.isFinite(ms)) return "?";
  const m = Math.floor(Math.max(0, ms) / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}
