// mods/work/integrations.js: which of Jira, GitHub and Git are on, now that the switches are in Settings › Look.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { integrationOn, INTEGRATION_OPTIONS } from "../mods/work/integrations.js";

const layout = JSON.parse(readFileSync(new URL("../layouts/herdr-work.json", import.meta.url), "utf8"));
const up = JSON.parse(readFileSync(new URL("../layouts/upgrades.json", import.meta.url), "utf8"));
const defaults = Object.fromEntries(Object.entries(layout.options).map(([k, o]) => [k, o.default]));

test("all on with nothing saved anywhere", () => {
  for (const n of ["jira", "github", "git"]) {
    assert.equal(integrationOn(n), true);
    assert.equal(integrationOn(n, { options: defaults }), true);
  }
});

test("an integration turned off in the old Settings tab stays off until the person picks in Look", () => {
  const legacy = { jira: true, github: false, git: false };
  assert.equal(integrationOn("github", { options: defaults, chosen: {}, legacy }), false);
  assert.equal(integrationOn("git", { options: defaults, legacy }), false);
  assert.equal(integrationOn("jira", { options: defaults, legacy }), true);
  // A layout without the switches (not upgraded yet, or another layout) keeps the old choice too.
  assert.equal(integrationOn("github", { options: {}, legacy }), false);
});

test("a pick in Look wins over the old choice", () => {
  const legacy = { github: false };
  const chosen = { integration_github: true };
  assert.equal(integrationOn("github", { options: { ...defaults, integration_github: true }, chosen, legacy }), true);
  assert.equal(integrationOn("jira", { options: { ...defaults, integration_jira: false }, chosen: { integration_jira: false }, legacy: { jira: true } }), false);
});

test("the layout declares a switch, defaulting on, for each integration, and an upgrade step adds it", () => {
  const steps = up.layouts["herdr-work.json"];
  for (const key of Object.values(INTEGRATION_OPTIONS)) {
    assert.equal(layout.options[key].kind, "switch", key);
    assert.equal(layout.options[key].default, true, key);
    const s = steps.find(s => s.op === "option" && s.key === key);
    assert.ok(s && !s.replace, `${key}: an option step that never replaces a switch already there`);
  }
  const keys = Object.keys(layout.options);
  assert.equal(keys.at(-1), "integration_git", "the Work settings pointer is the last thing in Look");
  assert.match(layout.options.integration_git.description, /Work settings in the work panel/);
});
