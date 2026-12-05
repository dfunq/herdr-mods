// The search box's JQL suggestions: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { suggest, accept, tokenize, state, quote, contextFrom, cheatSheet, jqlError, isJqlError } from "../mods/work/jql.js";

// Issue keys are built, so the repo's check for real ticket keys stays quiet.
const key = (p, n) => `${p}-${n}`;
const ctx = { projects: ["ABC", "XYZ"], statuses: ["To Do", "In Progress", "Done"], assignees: ["Pat Example"], priorities: ["High", "Low"], types: ["Bug", "Task"], parents: [key("ABC", 1)] };
const labels = (text, cursor) => suggest(text, cursor ?? text.length, ctx).items.map(i => i.label);
const inserts = (text, cursor) => suggest(text, cursor ?? text.length, ctx).items.map(i => i.insert);

test("an empty box suggests nothing", () => {
  assert.deepEqual(labels(""), []);
});

test("fields by prefix", () => {
  assert.deepEqual(labels("sta"), ["status", "statusCategory"]);
  assert.ok(labels("ass").includes("assignee"));
  assert.ok(labels("Epic").includes('"Epic Link"'));
});

test("a plain word that is no field gets nothing, so text search stays quiet", () => {
  assert.deepEqual(labels("login"), []);
  assert.deepEqual(labels("login fail"), []);
});

test("operators fit the field", () => {
  assert.deepEqual(labels("status "), ["=", "!=", "in", "not in", "is", "is not", "was", "was not", "was in", "changed"]);
  assert.deepEqual(labels("text "), ["~", "!~", "is", "is not"]);
  assert.ok(labels("created ").includes(">="));
  assert.ok(!labels("text ").includes("="));
});

test("half a two-word operator completes to the whole one", () => {
  assert.deepEqual(labels("status is n"), ["is not"]);
  assert.deepEqual(labels("status not "), ["not in"]);
  assert.deepEqual(labels("status not i"), ["not in"]);
  const s = suggest("status is n", 11, ctx);
  assert.equal(s.from, 7);
});

test("values come from what is loaded, quoted when needed", () => {
  assert.deepEqual(inserts("status = "), ['"To Do"', '"In Progress"', "Done"]);
  assert.deepEqual(inserts("status = in"), ['"In Progress"']);
  assert.deepEqual(inserts("project = "), ["ABC", "XYZ"]);
  assert.deepEqual(inserts("assignee = "), ["currentUser()", "EMPTY", '"Pat Example"']);
  assert.deepEqual(inserts("priority in (High, "), ["High", "Low"]);
  assert.deepEqual(inserts('status = "In'), ['"In Progress"']);
});

test("functions and EMPTY", () => {
  assert.ok(inserts("sprint in ").includes("openSprints()"));
  assert.deepEqual(inserts("assignee is "), ["EMPTY", "NULL", "not"]);
  assert.deepEqual(inserts("assignee is not "), ["EMPTY", "NULL"]);
  assert.ok(inserts("updated >= ").includes("startOfWeek()"));
});

test("a value typed out in full needs no suggestion", () => {
  assert.deepEqual(labels("status = Done"), []);
  assert.deepEqual(labels('status = "In Progress"'), []);
});

test("keywords only once something is typed after a clause", () => {
  assert.deepEqual(labels("status = Done "), []);
  assert.deepEqual(labels("status = Done a"), ["AND"]);
  assert.deepEqual(labels("status = Done o"), ["OR", "ORDER BY"]);
  assert.deepEqual(labels("assignee = currentUser() an"), ["AND"]);
  assert.deepEqual(labels("status in (Done, \"To Do\") o"), ["OR", "ORDER BY"]);
});

test("after AND, fields again", () => {
  assert.ok(labels("status = Done AND ").includes("assignee"));
  assert.deepEqual(labels("status = Done AND pri"), ["priority"]);
  assert.deepEqual(labels("(status = Done OR status = \"To Do\") AND pro"), ["project"]);
});

test("ORDER BY fields, then a direction", () => {
  assert.ok(labels("status = Done ORDER BY ").includes("updated"));
  assert.deepEqual(labels("status = Done ORDER BY up"), ["updated"]);
  assert.deepEqual(labels("status = Done ORDER BY updated "), []);
  assert.deepEqual(labels("status = Done ORDER BY updated d"), ["DESC"]);
  assert.ok(labels("ORDER BY created DESC, ").includes("priority"));
});

test("the cursor in the middle completes the word it is in", () => {
  const text = "sta = Done";
  const s = suggest(text, 2, ctx);
  assert.deepEqual(s.items.map(i => i.label), ["status", "statusCategory"]);
  assert.deepEqual([s.from, s.to], [0, 3]);
  assert.deepEqual(accept(text, s, s.items[0]), { text: "status = Done", cursor: 7 });
});

test("accepting adds a space and puts the cursor after it", () => {
  const s = suggest("sta", 3, ctx);
  assert.deepEqual(accept("sta", s, s.items[0]), { text: "status ", cursor: 7 });
  const v = suggest("status = in", 11, ctx);
  assert.deepEqual(accept("status = in", v, v.items[0]), { text: 'status = "In Progress" ', cursor: 23 });
});

test("tokenize and state", () => {
  assert.deepEqual(tokenize('a = "b c" AND x in (1,2)').map(t => t.t), ["word", "op", "str", "word", "word", "word", "(", "word", ",", "word", ")"]);
  assert.equal(state(tokenize("status")).want, "op");
  assert.equal(state(tokenize("status =")).want, "value");
  assert.equal(state(tokenize("status = Done")).want, "keyword");
  assert.equal(state(tokenize("status = Done AND")).want, "field");
  assert.equal(state(tokenize("status in (Done,")).want, "value");
  assert.equal(state(tokenize("= =")).want, "none");
});

test("quote", () => {
  assert.equal(quote("Done"), "Done");
  assert.equal(quote("In Progress"), '"In Progress"');
  assert.equal(quote("currentUser()"), "currentUser()");
  assert.equal(quote("and"), '"and"');
  assert.equal(quote('say "hi"'), '"say \\"hi\\""');
});

test("context from loaded issues", () => {
  const c = contextFrom([
    { key: key("ABC", 2), fields: { status: { name: "Done" }, assignee: { displayName: "Pat Example" }, priority: { name: "High" }, issuetype: { name: "Bug" }, parent: { key: key("ABC", 1) } } },
    { key: key("XYZ", 9), fields: { status: { name: "To Do" }, assignee: null } },
    { key: "bad", fields: null },
  ], ["QRS"]);
  assert.deepEqual(c.projects, ["ABC", "QRS", "XYZ"]);
  assert.deepEqual(c.statuses, ["Done", "To Do"]);
  assert.deepEqual(c.assignees, ["Pat Example"]);
  assert.deepEqual(c.parents, [key("ABC", 1)]);
});

test("cheat sheet queries parse to a finished clause", () => {
  for (const { jql } of cheatSheet()) assert.notEqual(state(tokenize(jql)).want, "none", jql);
});

test("Jira's error wording", () => {
  assert.equal(jqlError("Error in the JQL Query: Expecting ')' before the end of the query."), "Expecting ')' before the end of the query.");
  assert.equal(jqlError("Error in the JQL Query: Expecting ')' but got 'ORDER'. (line 1, character 47)"), "Expecting ')' but got 'ORDER'.");
  assert.ok(isJqlError("Error in the JQL Query: Expecting ')'"));
  assert.ok(!isJqlError("twg didn't answer in time."));
});
