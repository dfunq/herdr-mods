// The Jira tab's quick order: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { sortIssues } from "../mods/work/board.js";

const i = (key, f) => ({ key, fields: f });
const list = [
  i("A-10", { priority: { name: "Low" }, updated: "2026-01-02", created: "2026-01-01", assignee: { displayName: "Bo" } }),
  i("A-2", { priority: { name: "Highest" }, updated: "2026-01-05", created: "2025-12-01" }),
  i("B-1", { priority: { name: "Medium" }, updated: "2026-01-03", created: "2026-01-04", assignee: { displayName: "Al" } }),
];
const keys = o => sortIssues(list, o).map(x => x.key);

test("each quick order", () => {
  assert.deepEqual(keys("jira"), ["A-10", "A-2", "B-1"]);
  assert.deepEqual(keys("priority"), ["A-2", "B-1", "A-10"]);
  assert.deepEqual(keys("updated"), ["A-2", "B-1", "A-10"]);
  assert.deepEqual(keys("created"), ["B-1", "A-10", "A-2"]);
  assert.deepEqual(keys("key"), ["A-2", "A-10", "B-1"]);
  assert.deepEqual(keys("assignee"), ["B-1", "A-10", "A-2"]); // unassigned last
});

test("the input is left alone", () => {
  sortIssues(list, "key");
  assert.equal(list[0].key, "A-10");
});
