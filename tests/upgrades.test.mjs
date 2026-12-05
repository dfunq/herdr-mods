// layouts/upgrades.json, which Install herdr mods applies to layouts users already have: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const read = p => JSON.parse(readFileSync(new URL(`../layouts/${p}`, import.meta.url), "utf8"));
const up = read("upgrades.json");

function find(n, id, parent = null) {
  if (n.id === id) return { node: n, parent };
  for (const c of n.children || []) {
    const hit = find(c, id, n);
    if (hit) return hit;
  }
  return null;
}

test("each step is well formed and named once", () => {
  for (const [file, steps] of Object.entries(up.layouts)) {
    assert.match(file, /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/);
    assert.ok(existsSync(new URL(`../layouts/${file}`, import.meta.url)), file);
    const names = steps.map(s => s.name);
    assert.equal(new Set(names).size, names.length, `${file}: duplicate step names`);
    for (const s of steps) {
      assert.ok(["insert", "remove", "option"].includes(s.op), s.name);
      if (s.op === "insert") assert.ok(s.block?.id && s.parent && !(s.before && s.after), s.name);
      if (s.op === "remove") assert.ok(s.id, s.name);
      if (s.op === "option") assert.ok(s.key && "value" in s, s.name);
    }
  }
});

test("a fresh layout already holds what each step adds, where it adds it", () => {
  for (const [file, steps] of Object.entries(up.layouts)) {
    const layout = read(file);
    for (const s of steps) {
      if (s.op === "insert") {
        const hit = find(layout, s.block.id);
        assert.ok(hit, `${s.name}: ${s.block.id} isn't in ${file}`);
        assert.deepEqual(hit.node, s.block, s.name);
        assert.equal(hit.parent.id, s.parent, s.name);
        const ids = hit.parent.children.map(c => c.id), at = ids.indexOf(s.block.id);
        if (s.before) assert.equal(ids[at + 1], s.before, s.name);
        if (s.after) assert.equal(ids[at - 1], s.after, s.name);
      }
      if (s.op === "remove") assert.equal(find(layout, s.id), null, `${s.name}: ${s.id} is still in ${file}`);
      if (s.op === "option") assert.deepEqual(layout.options[s.key], s.value, s.name);
    }
  }
});
