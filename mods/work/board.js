// Status columns for the Jira tab's list groups and its board. Pure: no herdr imports, so tests can load it.

// Column order: To Do, In Progress, Blocked, In Review, Ready for QA, then Done.
// Statuses not in this list slot in next to their nearest neighbour.
export const ORDER = ["to do", "selected for development", "in progress", "blocked", "needs more information", "in review", "review",
  "ready for qa", "qa", "deferred", "backlog", "done"];
export function rank(g) {
  const i = ORDER.indexOf(g.name.toLowerCase());
  if (i >= 0) return i;
  return g.cat === "new" ? 0.5 : g.cat === "indeterminate" ? 8.5 : g.cat === "done" ? 20 : 10;
}

// One group per status, in ORDER/rank order; issues keep the order they came in.
export function statusGroups(issues) {
  const by = new Map();
  for (const i of issues) {
    const s = i.fields?.status, name = s?.name || "Unknown";
    if (!by.has(name)) by.set(name, { name, mode: "status", cat: s?.statusCategory?.key, items: [] });
    by.get(name).items.push(i);
  }
  return [...by.values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

// The board's columns: the status groups the status filter lets through (all of them when none is picked).
export function boardColumns(issues, picked = new Set()) {
  const all = statusGroups(issues), shown = all.filter(g => picked.has(g.name));
  return shown.length ? shown : all;
}

// The transition that takes an issue into the named status, or null when its workflow has none.
export function transitionTo(transitions, status) {
  const want = String(status || "").toLowerCase();
  return (transitions || []).find(t => String(t.to?.name || "").toLowerCase() === want) || null;
}
