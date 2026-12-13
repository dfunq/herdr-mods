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
      const later = steps.slice(steps.indexOf(s) + 1);
      // A block a later step removes is gone from the fresh layout, and so is whatever it held.
      const gone = id => later.some(m => m.op === "remove" && m.id === id);
      // A sibling a later step moves elsewhere no longer sits next to the block.
      const moved = id => later.some(m => m.op === "move" && m.id === id);
      if (s.op === "insert" && gone(s.block.id)) continue;
      if (s.op === "move" && gone(s.parent)) continue;
      if (s.op === "insert") {
        const hit = find(layout, s.block.id);
        assert.ok(hit, `${s.name}: ${s.block.id} isn't in ${file}`);
        // An empty container is filled by the move steps after it.
        const empty = Array.isArray(s.block.children) && !s.block.children.length;
        assert.deepEqual(empty ? { ...hit.node, children: [] } : hit.node, s.block, s.name);
        // A block a later step moves is checked where that step puts it.
        if (steps.slice(steps.indexOf(s)).some(m => m.op === "move" && m.id === s.block.id)) continue;
        assert.equal(hit.parent.id, s.parent, s.name);
        // A block a later step inserts may sit between this one and its sibling.
        const added = id => later.some(m => m.op === "insert" && m.block.id === id);
        const ids = hit.parent.children.map(c => c.id).filter(id => id === s.block.id || id === s.before || id === s.after || !added(id)), at = ids.indexOf(s.block.id);
        if (s.before && !moved(s.before)) assert.equal(ids[at + 1], s.before, s.name);
        if (s.after && !moved(s.after)) assert.equal(ids[at - 1], s.after, s.name);
      }
      // A block taken out and put back by a later insert (the only way to move one within its parent: a move inside
      // the same parent does nothing) is in the fresh layout where that insert puts it, and checked there.
      const back = later.some(m => m.op === "insert" && m.block.id === s.id);
      if (s.op === "remove" && !back) assert.equal(find(layout, s.id), null, `${s.name}: ${s.id} is still in ${file}`);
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

// Where a step's before/after puts a block, or -1 when that sibling is missing (peerlink then skips the step).
const spot = (s, kids) => {
  const ids = kids.map(c => c.id);
  if (s.before) return ids.indexOf(s.before);
  if (s.after) return ids.includes(s.after) ? ids.indexOf(s.after) + 1 : -1;
  return ids.length;
};

// The steps as peerlink's applier (plugin/daemon/herdr_layouts.py) runs them, for the test below.
function apply(layout, s) {
  if (s.op === "insert") {
    if (find(layout, s.block.id)) return;
    const parent = find(layout, s.parent)?.node;
    if (!parent) return "skipped";
    const at = spot(s, parent.children);
    if (at < 0) return "skipped";
    parent.children.splice(at, 0, structuredClone(s.block));
  } else if (s.op === "remove") {
    const hit = find(layout, s.id);
    if (hit?.parent) hit.parent.children = hit.parent.children.filter(c => c !== hit.node);
  } else if (s.op === "move") {
    const hit = find(layout, s.id), to = find(layout, s.parent)?.node;
    if (!hit?.parent || hit.parent.id !== s.from || hit.parent === to) return;
    if (!to || spot(s, to.children) < 0) return "skipped";
    hit.parent.children = hit.parent.children.filter(c => c !== hit.node);
    const at = spot(s, to.children);
    to.children.splice(at, 0, hit.node);
  } else if (s.op === "option") {
    layout.options ??= {};
    if (!(s.key in layout.options) || s.replace) layout.options[s.key] = structuredClone(s.value);
  }
}

// Installs as peerlink runs them: each runs the steps not yet recorded, and a skipped step (its parent or sibling
// missing) isn't recorded, so the next install tries it again. Two installs must agree, so a retried step can't
// bring back what a later step took out.
function install(layout, steps, times = 2) {
  const done = new Set();
  for (let i = 0; i < times; i++)
    for (const s of steps) if (!done.has(s.name) && apply(layout, s) !== "skipped") done.add(s.name);
  return layout;
}

test("the 0.9 layout, upgraded, is the layout shipped now", () => {
  const old = JSON.parse(readFileSync(new URL("./fixtures/herdr-work-0.9.json", import.meta.url), "utf8"));
  assert.deepEqual(install(old, up.layouts["herdr-work.json"]), read("herdr-work.json"));
});

// A layout that has every step's result already (a fresh install, or one upgraded before) comes out the same, so an
// install that runs only the steps added since changes nothing.
test("the shipped layout, upgraded again, is unchanged", () => {
  for (const file of Object.keys(up.layouts)) {
    const layout = read(file);
    assert.deepEqual(install(layout, up.layouts[file]), read(file), file);
  }
});

// A layout from before 0.3.0 has neither the bottom system monitor nor the 0.7.0 header and view. Without the
// old-layout steps, the system_monitor option named a block it didn't have and herdr-app refused the whole layout.
test("a layout from before 0.3.0, upgraded, is the layout shipped now", () => {
  const old = JSON.parse(readFileSync(new URL("./fixtures/herdr-work-0.2.json", import.meta.url), "utf8"));
  assert.deepEqual(install(old, up.layouts["herdr-work.json"]), read("herdr-work.json"));
});

test("every block a layout option names is in the layout", () => {
  for (const file of Object.keys(up.layouts)) {
    const layout = read(file);
    for (const [key, o] of Object.entries(layout.options || {}))
      for (const set of Object.values(o.set || {}))
        for (const id of Object.keys(set)) assert.ok(find(layout, id), `option ${key} names ${id}`);
  }
});

// The Jira, GitHub and Git switches moved into Settings › Look. A layout that already has them, as shipped or
// edited, comes out of the steps unchanged.
test("the steps change nothing on a layout that already has the integration switches", () => {
  const now = read("herdr-work.json");
  const again = structuredClone(now);
  for (const s of up.layouts["herdr-work.json"]) apply(again, s);
  assert.deepEqual(again, now);
  const edited = structuredClone(now);
  edited.options.integration_git = { ...edited.options.integration_git, label: "Git (mine)", default: false };
  const kept = structuredClone(edited);
  for (const s of up.layouts["herdr-work.json"]) apply(kept, s);
  assert.deepEqual(kept, edited);
});
