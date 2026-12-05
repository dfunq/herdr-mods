// JQL suggestions for the Jira search box: given the text and the cursor, what could come next.
// Pure (no herdr imports) so it can be tested with node. Values come from the caller (what the panel has
// loaded), never from a list kept here: nothing in this file names a real project, person or status.

const TEXT = ["~", "!~", "is", "is not"];
const LIST = ["=", "!=", "in", "not in", "is", "is not"];
const HIST = [...LIST, "was", "was not", "was in", "changed"];
const DATE = ["=", "!=", ">", ">=", "<", "<=", "is", "is not"];
const DATE_VALUES = ["startOfDay()", "startOfWeek()", "startOfMonth()", "endOfDay()", "endOfWeek()", "now()", '"-1d"', '"-7d"', '"-30d"'];
const USER_VALUES = ["currentUser()", "EMPTY"];

// field -> [operators, fixed values, the context list its values come from, what it is]
export const FIELDS = {
  project: [LIST, [], "projects", "project key"],
  status: [HIST, [], "statuses", "workflow status"],
  statusCategory: [LIST, ['"To Do"', '"In Progress"', "Done"], null, "To Do, In Progress or Done"],
  assignee: [HIST, USER_VALUES, "assignees", "who it's assigned to"],
  reporter: [LIST, USER_VALUES, "assignees", "who raised it"],
  priority: [HIST, [], "priorities", "priority"],
  issuetype: [LIST, [], "types", "Task, Bug, Story…"],
  type: [LIST, [], "types", "same as issuetype"],
  sprint: [LIST, ["openSprints()", "futureSprints()", "closedSprints()", "EMPTY"], null, "sprint"],
  labels: [LIST, ["EMPTY"], "labels", "label"],
  text: [TEXT, [], null, "summary, description and comments"],
  summary: [TEXT, [], null, "title"],
  description: [TEXT, [], null, "description"],
  comment: [TEXT, [], null, "comments"],
  created: [DATE, DATE_VALUES, null, "date created"],
  updated: [DATE, DATE_VALUES, null, "date last changed"],
  resolved: [DATE, DATE_VALUES, null, "date resolved"],
  due: [DATE, DATE_VALUES, null, "due date"],
  parent: [LIST, [], "parents", "parent issue or epic"],
  '"Epic Link"': [LIST, [], "parents", "epic (older projects)"],
  resolution: [LIST, ["Unresolved", "EMPTY"], null, "resolution"],
  component: [LIST, ["EMPTY"], null, "component"],
  fixVersion: [LIST, ["EMPTY", "unreleasedVersions()", "releasedVersions()"], null, "fix version"],
  key: [["=", "!=", "in", "not in", ">", "<"], [], null, "issue key"],
  watcher: [LIST, ["currentUser()"], null, "who watches it"],
};
const ORDERABLE = ["priority", "created", "updated", "status", "assignee", "key", "due", "resolved", "rank"];
const KEYWORDS = ["AND", "OR", "ORDER BY"];
const CHEATS = [
  ["Mine and open", "assignee = currentUser() AND statusCategory != Done"],
  ["This sprint", "sprint in openSprints()"],
  ["Mine this sprint", "assignee = currentUser() AND sprint in openSprints()"],
  ["Updated this week", "updated >= startOfWeek() ORDER BY updated DESC"],
  ["Unassigned bugs", "assignee is EMPTY AND issuetype = Bug AND statusCategory != Done"],
  ["Created in the last 7 days", 'created >= "-7d" ORDER BY created DESC'],
  ["Done this week", "statusCategory = Done AND resolved >= startOfWeek()"],
  ["High priority, open", "priority in (Highest, High) AND statusCategory != Done"],
];
export const cheatSheet = () => CHEATS.map(([label, jql]) => ({ label, jql }));

// A value as JQL writes it: bare when it is a plain word, quoted otherwise.
export const quote = v => /^[A-Za-z0-9_.-]+(\(\))?$/.test(v) && !/^(and|or|not|in|is|empty|null|order)$/i.test(v) ? v : `"${String(v).replace(/["\\]/g, "\\$&")}"`;

// Tokens of JQL up to the cursor. A string still open at the end is one token, marked open.
export function tokenize(s) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    const at = i;
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < s.length && s[j] !== c) j += s[j] === "\\" ? 2 : 1;
      const open = j >= s.length;
      out.push({ t: "str", v: s.slice(i, open ? s.length : j + 1), at, open });
      i = open ? s.length : j + 1;
    } else if ("(),".includes(c)) { out.push({ t: c, v: c, at }); i++; }
    else if (/[=!~<>]/.test(c)) {
      const m = s.slice(i).match(/^(!=|!~|>=|<=|=|~|>|<|!)/)[0];
      out.push({ t: "op", v: m, at }); i += m.length;
    } else {
      const m = s.slice(i).match(/^[^\s(),=!~<>"']+/)[0];
      out.push({ t: "word", v: m, at }); i += m.length;
    }
  }
  return out;
}

const lc = s => String(s).toLowerCase();
const fieldName = v => Object.keys(FIELDS).find(f => lc(f) === lc(v)) || null;

// Walks the tokens and says what the next token should be: a field, an operator (for which field), a value
// (for which field, inside an in-list or not), a keyword after a full clause, or an ORDER BY field/direction.
export function state(tokens) {
  let want = "field", field = null, list = false, depth = 0;
  for (let k = 0; k < tokens.length; k++) {
    const tok = tokens[k], w = lc(tok.v);
    if (want === "field") {
      if (tok.t === "(") { depth++; continue; }
      if (tok.t === "word" && w === "not") continue;
      if (tok.t === "word" && w === "order" && lc(tokens[k + 1]?.v) === "by") { k++; want = "order"; continue; }
      if (tok.t === "word" || tok.t === "str") { field = fieldName(tok.v) || tok.v; want = "op"; continue; }
      return { want: "none" };
    }
    if (want === "op") {
      if (tok.t === "op") { want = "value"; list = false; continue; }
      if (tok.t === "word" && ["in", "is", "was", "changed"].includes(w)) {
        const nx = lc(tokens[k + 1]?.v);
        if ((w === "is" || w === "was") && nx === "not") k++;
        else if (w === "was" && nx === "in") k++;
        if (w === "changed") { want = "keyword"; continue; }
        want = "value"; list = false; continue;
      }
      if (tok.t === "word" && w === "not" && lc(tokens[k + 1]?.v) === "in") { k++; want = "value"; continue; }
      return { want: "none" };
    }
    if (want === "value") {
      if (tok.t === "(" && !list) { list = true; continue; }
      if (list) {
        if (tok.t === ",") continue;
        if (tok.t === ")") { list = false; want = "keyword"; continue; }
        continue;
      }
      // A function value: the word, then its own ( ... ).
      if (tok.t === "word" && tokens[k + 1]?.t === "(") {
        let d = 0; k++;
        for (; k < tokens.length; k++) { if (tokens[k].t === "(") d++; else if (tokens[k].t === ")" && --d === 0) break; }
        want = "keyword"; continue;
      }
      want = "keyword"; continue;
    }
    if (want === "keyword") {
      if (tok.t === ")") { depth = Math.max(0, depth - 1); continue; }
      if (tok.t === "word" && (w === "and" || w === "or")) { want = "field"; field = null; continue; }
      if (tok.t === "word" && w === "order" && lc(tokens[k + 1]?.v) === "by") { k++; want = "order"; continue; }
      return { want: "none" };
    }
    if (want === "order") {
      if (tok.t === "word" || tok.t === "str") { want = "dir"; continue; }
      return { want: "none" };
    }
    if (want === "dir") {
      if (tok.t === ",") { want = "order"; continue; }
      if (tok.t === "word" && (w === "asc" || w === "desc")) { want = "orderNext"; continue; }
      return { want: "none" };
    }
    if (want === "orderNext") {
      if (tok.t === ",") { want = "order"; continue; }
      return { want: "none" };
    }
  }
  return { want, field, list, depth };
}

// What the text in front of the cursor is still typing: the word (or open string) it is in, if any.
function partial(before) {
  // Inside a string still open: from its quote. Quotes are counted so a closed "In Progress" isn't taken for one.
  let q = null, at = -1;
  for (let i = 0; i < before.length; i++) {
    const c = before[i];
    if (q) { if (c === "\\") i++; else if (c === q) q = null; }
    else if (c === '"' || c === "'") { q = c; at = i; }
  }
  if (q) return before.slice(at);
  return before.match(/[^\s(),=!~<>"']*$/)[0];
}

// The words an operator can be typed as, matched against a partial "not" / "is n…".
function opItems(field) {
  const ops = FIELDS[field]?.[0] || [...LIST, ...TEXT.slice(0, 2), ...DATE.slice(2, 6)];
  return [...new Set(ops)].map(o => ({ label: o, insert: o, kind: "op" }));
}

function valueItems(field, ctx, op) {
  const f = FIELDS[field];
  if (/^is( not)?$/i.test(op || "")) return ["EMPTY", "NULL"].map(v => ({ label: v, insert: v, kind: "value" }))
    .concat(op === "is" ? [{ label: "not", insert: "not", kind: "op" }] : []);
  const out = [];
  for (const v of f?.[1] || []) out.push({ label: v.replace(/^"|"$/g, ""), insert: v, kind: /\(\)$/.test(v) ? "fn" : "value" });
  const from = f?.[2] ? ctx?.[f[2]] || [] : [];
  for (const v of from) if (v) out.push({ label: String(v), insert: quote(String(v)), kind: "value" });
  if (!f) for (const v of ["currentUser()", "openSprints()", "EMPTY"]) out.push({ label: v, insert: v, kind: v.endsWith("()") ? "fn" : "value" });
  return out;
}

// The last operator typed before the value being written, for is/is not's EMPTY.
function lastOp(tokens) {
  for (let k = tokens.length - 1; k >= 0; k--) {
    const t = tokens[k];
    if (t.t === "op") return t.v;
    if (t.t === "word" && /^(is|in|was)$/i.test(t.v)) return lc(tokens[k + 1]?.v) === "not" && lc(t.v) === "is" ? "is not" : lc(t.v);
    if (t.t === "word" && lc(t.v) === "not" && /^is$/i.test(tokens[k - 1]?.v || "")) return "is not";
  }
  return null;
}

const matches = (item, typed) => {
  const p = lc(typed.replace(/^["']/, ""));
  const l = lc(item.label), ins = lc(item.insert.replace(/^"/, ""));
  return !p || l.startsWith(p) || ins.startsWith(p) || l.split(/[\s_-]+/).some(w => w.startsWith(p));
};

/**
 * Suggestions for `text` with the cursor at `cursor` (a UTF16 offset).
 * ctx: { projects, statuses, assignees, priorities, types, labels, parents } — arrays of names from what is loaded.
 * Returns { from, to, items: [{ label, insert, kind, detail? }] }: accepting an item replaces text[from, to).
 */
export function suggest(text, cursor = text.length, ctx = {}) {
  const before = text.slice(0, cursor);
  const typed = partial(before), from = cursor - typed.length;
  // The token being typed isn't part of the walk: it is what the suggestions complete.
  const tokens = tokenize(before.slice(0, from));
  // Half a two-word operator ("is n", "not i", "status not "): complete the whole operator, if one fits.
  const last = tokens[tokens.length - 1];
  if (last?.t === "word" && /^(is|was|not)$/i.test(last.v) && (typed || !/\s$/.test(before) || state(tokens).want === "none")) {
    const head = tokens.slice(0, -1), hs = state(head);
    if (hs.want === "op" && FIELDS[hs.field]) {
      const r = finish(text, cursor, last.at, before.slice(last.at), opItems(hs.field));
      if (r.items.length) return r;
    }
  }
  return finish(text, cursor, from, typed, candidates(tokens, state(tokens), typed, ctx));
}

function candidates(tokens, st, typed, ctx) {
  let items = [];
  // Keywords and sort directions only once something is typed: after a finished clause, Enter must still search.
  if (st.want === "field") {
    if (!tokens.length && !typed) return [];
    items = Object.keys(FIELDS).map(f => ({ label: f, insert: f, kind: "field", detail: FIELDS[f][3] }));
    if (tokens.length && typed) items.push({ label: "NOT", insert: "NOT", kind: "keyword" });
  } else if (st.want === "op") {
    // Operators only for a field this knows, or a quoted custom field: a plain word may be a text search.
    if (FIELDS[st.field] || /^["']/.test(tokens[tokens.length - 1]?.v || "")) items = opItems(st.field);
  } else if (st.want === "value") {
    items = valueItems(st.field, ctx, lastOp(tokens));
  } else if (st.want === "keyword" && typed) {
    items = KEYWORDS.map(k => ({ label: k, insert: k, kind: "keyword" }));
  } else if (st.want === "order") {
    items = ORDERABLE.map(f => ({ label: f, insert: f, kind: "field" }));
  } else if ((st.want === "dir" || st.want === "orderNext") && typed) {
    items = ["ASC", "DESC"].map(k => ({ label: k, insert: k, kind: "keyword" }));
  }
  return items;
}

function finish(text, cursor, from, typed, items) {
  const seen = new Set();
  items = items.filter(i => matches(i, typed) && !seen.has(i.insert) && seen.add(i.insert));
  // A word already typed out in full needs no suggestion, so Enter searches.
  if (items.length === 1 && lc(items[0].insert) === lc(typed)) items = [];
  // Replace through the rest of the word the cursor is in.
  const rest = text.slice(cursor).match(/^[^\s(),=!~<>"']*/)[0];
  return { from, to: cursor + rest.length, items: items.slice(0, 50) };
}

// The text and cursor after accepting `item`, with a space after it and the cursor past that space.
export function accept(text, s, item) {
  const after = text.slice(s.to);
  const ins = item.insert + (/^\s/.test(after) ? "" : " ");
  return { text: text.slice(0, s.from) + ins + after, cursor: s.from + ins.length + (/^\s/.test(after) ? 1 : 0) };
}

// Names for the value suggestions, from issues the panel has loaded (twg's shape: { key, fields }).
export function contextFrom(issues, projectKeys = []) {
  const sets = { projects: new Set(projectKeys), statuses: new Set(), assignees: new Set(), priorities: new Set(), types: new Set(), labels: new Set(), parents: new Set() };
  for (const i of issues || []) {
    const f = i?.fields || {};
    const p = String(i?.key || "").match(/^([A-Z][A-Za-z0-9]*)-\d+$/)?.[1];
    if (p) sets.projects.add(p);
    if (f.status?.name) sets.statuses.add(f.status.name);
    if (f.assignee?.displayName) sets.assignees.add(f.assignee.displayName);
    if (f.priority?.name) sets.priorities.add(f.priority.name);
    if (f.issuetype?.name) sets.types.add(f.issuetype.name);
    for (const l of f.labels || []) sets.labels.add(l);
    if (f.parent?.key) sets.parents.add(f.parent.key);
  }
  const out = {};
  for (const [k, v] of Object.entries(sets)) out[k] = [...v].sort((a, b) => a.localeCompare(b));
  return out;
}

// Jira's own wording for a rejected query, without the prefix every one of them carries, and without its
// position: that counts in the full query the panel sends (the tab's scope and sort around what was typed).
export const jqlError = msg => String(msg || "").replace(/^Error in the JQL Query:\s*/i, "").replace(/\s*\(line \d+, character \d+\)/i, "");
export const isJqlError = msg => /JQL|Expecting|reserved word|does not exist|not valid|Unable to parse/i.test(String(msg || ""));
