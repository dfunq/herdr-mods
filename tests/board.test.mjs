// The board's column grouping: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { statusGroups, boardColumns, transitionTo } from "../mods/work/board.js";

const issue = (key, status, cat) => ({ key, fields: { status: { name: status, statusCategory: { key: cat } } } });
const issues = [
  issue("i1", "Done", "done"),
  issue("i2", "In Progress", "indeterminate"),
  issue("i3", "To Do", "new"),
  issue("i4", "In Progress", "indeterminate"),
  issue("i5", "Waiting on vendor", "indeterminate"),
  issue("i6", "Triage", "new"),
  { key: "i7", fields: {} },
];

test("columns follow the status order, unknown statuses next to their category", () => {
  assert.deepEqual(statusGroups(issues).map(g => g.name),
    ["To Do", "Triage", "In Progress", "Waiting on vendor", "Unknown", "Done"]);
});

test("cards keep their order inside a column", () => {
  const col = statusGroups(issues).find(g => g.name === "In Progress");
  assert.deepEqual(col.items.map(i => i.key), ["i2", "i4"]);
  assert.equal(col.cat, "indeterminate");
});

test("the status filter picks columns; none picked, or none matching, shows them all", () => {
  assert.deepEqual(boardColumns(issues, new Set(["Done", "To Do"])).map(g => g.name), ["To Do", "Done"]);
  assert.equal(boardColumns(issues).length, 6);
  assert.equal(boardColumns(issues, new Set(["Gone"])).length, 6);
  assert.deepEqual(boardColumns([], new Set()), []);
});

test("a drop finds the transition into that column, case aside", () => {
  const trs = [{ id: "11", name: "Start", to: { name: "In Progress" } }, { id: "31", name: "Finish", to: { name: "Done" } }];
  assert.equal(transitionTo(trs, "done").id, "31");
  assert.equal(transitionTo(trs, "In Review"), null);
  assert.equal(transitionTo(null, "Done"), null);
});
