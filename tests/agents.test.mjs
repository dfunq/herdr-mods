// Send to agent's list, with and without peerlink: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { listAgents, parseAgentNames, parseTreeNames } from "../mods/work/agents.js";

const herdr = (address, tab_name, extra = {}) => ({ address, tab_name, pane_name: null, space_name: "main", status: "idle", ...extra });

test("without peerlink, every agent herdr knows is listed, named by its tab", () => {
  const rows = listAgents({ herdrAgents: [herdr("t2", "web"), herdr("t1", "api", { status: "working" })] });
  assert.deepEqual(rows, [
    { address: "t1", name: "api", status: "working" },
    { address: "t2", name: "web", status: "idle" },
  ]);
});

test("a named pane beats its tab's name", () => {
  assert.equal(listAgents({ herdrAgents: [herdr("t1", "api", { pane_name: "reviewer" })] })[0].name, "reviewer");
});

test("two agents with the same tab name get their space in front, so a name picks one terminal", () => {
  const rows = listAgents({ herdrAgents: [herdr("t1", "app", { space_name: "web" }), herdr("t2", "app", { space_name: "ops" }), herdr("t3", "docs")] });
  assert.deepEqual(rows.map(r => r.name), ["docs", "ops / app", "web / app"]);
});

test("with peerlink, its names win: by label id and by herdr-tree name", () => {
  const rows = listAgents({
    herdrAgents: [herdr("t1", "tab one"), herdr("t2", "tab two"), herdr("t3", "plain")],
    terminals: [{ address: "t1", state: "live", labels: { "peerlink.agent": "a7" }, status: "done" }],
    agentNames: { a7: "builder" },
    treeNames: { t2: "reviewer" },
  });
  assert.deepEqual(rows, [
    { address: "t3", name: "plain", status: "idle" },
    { address: "t2", name: "reviewer", status: "idle" },
    { address: "t1", name: "builder", status: "done" },
  ].sort((x, y) => x.name.localeCompare(y.name)));
});

test("a peerlink agent herdr doesn't list as an agent is still there; a dead terminal isn't", () => {
  const rows = listAgents({
    terminals: [
      { address: "t1", state: "live", labels: { "peerlink.agent": "a1" }, status: { state: "working" } },
      { address: "t2", state: "exited", labels: { "peerlink.agent": "a2" } },
      { address: "t3", state: "live", labels: {} },
    ],
    agentNames: { a1: "lead" },
  });
  assert.deepEqual(rows, [{ address: "t1", name: "lead", status: "working" }]);
});

test("an unknown peerlink id shows the id rather than nothing", () => {
  assert.equal(listAgents({ terminals: [{ address: "t1", state: "live", labels: { "peerlink.agent": "a9" } }] })[0].name, "a9");
});

test("each terminal is listed once", () => {
  const rows = listAgents({
    herdrAgents: [herdr("t1", "x"), herdr("t1", "x")],
    terminals: [{ address: "t1", state: "live", labels: { "peerlink.agent": "a1" } }],
    agentNames: { a1: "one" },
  });
  assert.equal(rows.length, 1);
});

test("nothing installed and nothing running is an empty list, not an error", () => {
  assert.deepEqual(listAgents(), []);
  assert.deepEqual(listAgents({ herdrAgents: [null, {}], terminals: [null] }), []);
});

test("peerlink's files: missing or broken read as no peerlink", () => {
  for (const bad of ["", "{", "null", "[]", '{"agents": 3}']) assert.deepEqual(parseAgentNames(bad), {});
  for (const bad of ["", "{", "null", '{"names": []}', '{"names": "x"}']) assert.deepEqual(parseTreeNames(bad), {});
  assert.deepEqual(parseAgentNames('{"agents": [{"id": "a1", "name": "one"}, {"id": "a2"}]}'), { a1: "one" });
  assert.deepEqual(parseTreeNames('{"names": {"t1": "one"}}'), { t1: "one" });
});

test("the work mod's toolbar shows peerlink's button only when peerlink is installed", () => {
  const main = readFileSync(new URL("../mods/work/main.js", import.meta.url), "utf8");
  assert.match(main, /\.when\(hasPeerlink\(\), el => el\.child\(div\(\)\.pb\(8\)\.child\(v_flex\(\)\.id\("tb-peerlink"\)/);
});
