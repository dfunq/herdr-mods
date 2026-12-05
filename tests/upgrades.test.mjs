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
      assert.ok(["insert", "remove", "move", "option"].includes(s.op), s.name);
      if (s.op === "insert") assert.ok(s.block?.id && s.parent && !(s.before && s.after), s.name);
      if (s.op === "remove") assert.ok(s.id, s.name);
      if (s.op === "move") assert.ok(s.id && s.from && s.parent && !(s.before && s.after), s.name);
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
        // An empty container is filled by the move steps after it.
        const empty = Array.isArray(s.block.children) && !s.block.children.length;
        assert.deepEqual(empty ? { ...hit.node, children: [] } : hit.node, s.block, s.name);
        // A block a later step moves is checked where that step puts it.
        if (steps.slice(steps.indexOf(s)).some(m => m.op === "move" && m.id === s.block.id)) continue;
        assert.equal(hit.parent.id, s.parent, s.name);
        const ids = hit.parent.children.map(c => c.id), at = ids.indexOf(s.block.id);
        if (s.before) assert.equal(ids[at + 1], s.before, s.name);
        if (s.after) assert.equal(ids[at - 1], s.after, s.name);
      }
      if (s.op === "remove") assert.equal(find(layout, s.id), null, `${s.name}: ${s.id} is still in ${file}`);
      if (s.op === "move") {
        const hit = find(layout, s.id);
        assert.ok(hit, `${s.name}: ${s.id} isn't in ${file}`);
        assert.equal(hit.parent.id, s.parent, s.name);
        const ids = hit.parent.children.map(c => c.id), at = ids.indexOf(s.id);
        if (s.before) assert.equal(ids[at + 1], s.before, s.name);
        if (s.after) assert.equal(ids[at - 1], s.after, s.name);
      }
      if (s.op === "option") assert.deepEqual(layout.options[s.key], s.value, s.name);
    }
  }
});

// The steps as peerlink's applier (plugin/daemon/herdr_layouts.py) runs them, for the test below.
function apply(layout, s) {
  if (s.op === "insert") {
    if (find(layout, s.block.id)) return;
    const parent = find(layout, s.parent)?.node;
    if (!parent) return;
    const ids = parent.children.map(c => c.id);
    const at = s.before ? ids.indexOf(s.before) : s.after ? ids.indexOf(s.after) + 1 : ids.length;
    parent.children.splice(at, 0, structuredClone(s.block));
  } else if (s.op === "remove") {
    const hit = find(layout, s.id);
    if (hit?.parent) hit.parent.children = hit.parent.children.filter(c => c !== hit.node);
  } else if (s.op === "move") {
    const hit = find(layout, s.id), to = find(layout, s.parent)?.node;
    if (!hit?.parent || !to || hit.parent.id !== s.from) return;
    hit.parent.children = hit.parent.children.filter(c => c !== hit.node);
    const ids = to.children.map(c => c.id);
    const at = s.before ? ids.indexOf(s.before) : s.after ? ids.indexOf(s.after) + 1 : ids.length;
    to.children.splice(at, 0, hit.node);
  } else if (s.op === "option") {
    layout.options ??= {};
    if (!(s.key in layout.options) || s.replace) layout.options[s.key] = structuredClone(s.value);
  }
}

test("the 0.9 layout, upgraded, is the layout shipped now", () => {
  const old = JSON.parse(readFileSync(new URL("./fixtures/herdr-work-0.9.json", import.meta.url), "utf8"));
  for (const s of up.layouts["herdr-work.json"]) apply(old, s);
  assert.deepEqual(old, read("herdr-work.json"));
});
