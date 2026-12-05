import { test } from "node:test";
import assert from "node:assert/strict";
import { ghName, clones, locate, matches } from "../mods/git/repos.js";

test("ghName reads https and ssh remotes", () => {
  assert.equal(ghName("https://github.com/acme/tool.git"), "acme/tool");
  assert.equal(ghName("git@github.com:acme/tool.git\n"), "acme/tool");
  assert.equal(ghName("https://github.com/acme/tool"), "acme/tool");
  assert.equal(ghName("https://gitlab.com/acme/tool.git"), null);
  assert.equal(ghName(""), null);
});

test("clones finds .git folders two levels down and skips worktrees", async () => {
  const tree = {
    "/r": [{ name: "a", dir: true }, { name: "group", dir: true }, { name: "wt", dir: true }, { name: ".hidden", dir: true }],
    "/r/a": [{ name: ".git", dir: true }, { name: "sub", dir: true }],
    "/r/group": [{ name: "b", dir: true }],
    "/r/group/b": [{ name: ".git", dir: true }],
    "/r/wt": [{ name: ".git", dir: false }],
  };
  const found = await clones(["/r/"], async (p) => tree[p] ?? []);
  assert.deepEqual(found.sort(), ["/r/a", "/r/group/b"]);
});

test("locate maps names to every clone, shortest first", async () => {
  const urls = { "/r/long/tool": "https://github.com/Acme/Tool.git", "/r/tool": "git@github.com:acme/tool.git", "/r/x": "" };
  const m = await locate(Object.keys(urls), async (p) => urls[p]);
  assert.deepEqual(m.get("acme/tool"), ["/r/tool", "/r/long/tool"]);
  assert.equal(m.size, 1);
});

test("matches filters by every word", () => {
  const w = ["acme/tool", "acme/site", "other/tool"];
  assert.deepEqual(matches(w, "tool"), ["acme/tool", "other/tool"]);
  assert.deepEqual(matches(w, "acme tool"), ["acme/tool"]);
  assert.deepEqual(matches(w, ""), w);
});

import { commitMatches, nameMatches } from "../mods/git/repos.js";

test("commitMatches looks at subject, author, names and the id's start", () => {
  const c = { sha: "abc1234def", subject: "Fix the login page", author: "Sam Doe" };
  assert.ok(commitMatches(c, [], ""));
  assert.ok(commitMatches(c, [], "login fix"));
  assert.ok(commitMatches(c, [], "sam"));
  assert.ok(commitMatches(c, ["origin/release"], "release"));
  assert.ok(commitMatches(c, [], "abc1"));
  assert.ok(!commitMatches(c, [], "1234"));
  assert.ok(!commitMatches(c, [], "login signup"));
});

test("nameMatches needs every word", () => {
  assert.ok(nameMatches("feature/login-page", "login feat"));
  assert.ok(!nameMatches("feature/login-page", "signup"));
  assert.ok(nameMatches("x", ""));
});

test("clones lists a folder reached two ways once", async () => {
  const tree = { "/h/Repos": [{ name: "a", dir: true }], "/h/repos": [{ name: "a", dir: true }], "/h/Repos/a": [{ name: ".git", dir: true }], "/h/repos/a": [{ name: ".git", dir: true }] };
  const real = async (p) => p.replace("/h/repos", "/h/Repos");
  const found = await clones(["/h/Repos", "/h/repos", "/h/Repos/a"], async (p) => tree[p] ?? [], 2, 600, real);
  assert.deepEqual(found, ["/h/Repos/a"]);
});

test("clones lists a Windows folder once whatever its slashes and case", async () => {
  const tree = { "C:/Users/x/Repos": [{ name: "a", dir: true }], "C:/Users/x/Repos/a": [{ name: ".git", dir: true }] };
  const found = await clones(["C:\\Users\\x\\Repos", "C:/Users/x/repos", "c:\\Users\\x\\Repos\\a"], async (p) => tree[p] ?? tree[Object.keys(tree).find((k) => k.toLowerCase() === p.toLowerCase())] ?? []);
  assert.deepEqual(found, ["C:/Users/x/Repos/a"]);
});

test("clones skips a Syncthing mirror's clones", async () => {
  const tree = { "/r": [{ name: "mine", dir: true }, { name: "pc", dir: true }], "/r/mine": [{ name: ".git", dir: true }],
    "/r/pc": [{ name: ".stfolder", dir: true }, { name: "app", dir: true }], "/r/pc/app": [{ name: ".git", dir: true }] };
  assert.deepEqual(await clones(["/r"], async (p) => tree[p] ?? []), ["/r/mine"]);
});

test("a space folder that is a Syncthing mirror inside a search folder is skipped too", async () => {
  const tree = { "/r": [{ name: "pc", dir: true }], "/r/pc": [{ name: ".stfolder", dir: true }, { name: "app", dir: true }], "/r/pc/app": [{ name: ".git", dir: true }] };
  assert.deepEqual(await clones(["/r", "/r/pc"], async (p) => tree[p] ?? []), []);
  assert.deepEqual(await clones(["/r/pc"], async (p) => tree[p] ?? []), ["/r/pc/app"]);
});
