// The git mod's commit-graph layout: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { layout, TOP, MID, BOTTOM } from "../mods/git/lanes.js";

const c = (sha, ...parents) => ({ sha, parents });

test("a straight history stays in one lane", () => {
  const { rows, width } = layout([c("c", "b"), c("b", "a"), c("a")]);
  assert.equal(width, 1);
  assert.deepEqual(rows.map((r) => r.lane), [0, 0, 0]);
  assert.deepEqual(new Set(rows.map((r) => r.color)), new Set([0]));
  // The root commit has nothing below it.
  assert.deepEqual(rows[2].lines, [[0, TOP, 0, MID, 0, 0]]);
});

test("a merge opens a second lane, which joins back at the fork", () => {
  //   m      merge of a (main) and f (feature)
  //   |\
  //   | f
  //   a |
  //   |/
  //   o
  const { rows, width } = layout([c("m", "a", "f"), c("f", "o"), c("a", "o"), c("o")]);
  assert.equal(width, 2);
  assert.deepEqual(rows.map((r) => r.lane), [0, 1, 0, 0]);
  // The merge draws a curve from its dot to the second lane's bottom.
  assert.ok(rows[0].lines.some(([a, ay, b, by]) => a === 0 && ay === MID && b === 1 && by === BOTTOM));
  // The feature lane ends at the fork, in a curve into lane 0.
  assert.ok(rows[3].lines.some(([a, ay, b, by]) => a === 1 && ay === TOP && b === 0 && by === MID));
  assert.notEqual(rows[1].color, rows[0].color);
});

test("two branch tips get their own lanes and colors", () => {
  const { rows } = layout([c("x", "o"), c("y", "o"), c("o")]);
  assert.deepEqual(rows.map((r) => r.lane), [0, 1, 0]);
  assert.notEqual(rows[0].color, rows[1].color);
});

test("an uncommitted row hangs from HEAD by a loose (dashed) line", () => {
  const { rows } = layout([{ sha: "WORK", parents: ["h"], loose: true }, c("h", "a"), c("a")]);
  assert.deepEqual(rows[0].lines, [[0, MID, 0, BOTTOM, 0, 1]]);
  assert.equal(rows[1].lines[0][5], 1);
  // Below HEAD the line is solid again.
  assert.equal(rows[1].lines.at(-1)[5], 0);
});

test("a freed lane is used again, so the graph stays narrow", () => {
  // Two short side branches one after the other need two lanes, not three.
  const { width } = layout([
    c("m2", "a2", "s2"), c("s2", "a2"), c("a2", "m1"),
    c("m1", "a1", "s1"), c("s1", "a1"), c("a1"),
  ]);
  assert.equal(width, 2);
});
