// twg.js against a fake twg: node --test tests/   (herdr's exec is stood in for by child_process)
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

globalThis.fake = {};
registerHooks({
  resolve: (s, c, next) => s === "herdr" ? { url: "herdr:stub", shortCircuit: true } : next(s, c),
  load: (u, c, next) => u === "herdr:stub" ? { format: "module", shortCircuit: true, source: `
    export const exec = (...a) => fake.exec(...a), home = () => fake.home, window = () => ({ platform: "macos" });` } : next(u, c),
});

// As herdr's exec: rejects when the program can't start, and when it runs past its timeout.
const run = (cmd, args, { timeout }) => new Promise((ok, fail) => {
  const path = cmd === "twg" ? fake.onPath : cmd;
  if (!path || !existsSync(path)) return fail(new Error("executable not found"));
  execFile(path, args, { timeout: Math.min(timeout, fake.limit ?? timeout) }, (e, stdout, stderr) =>
    e?.killed ? fail(new Error(fake.timeoutText)) : ok({ code: e?.code ?? 0, stdout, stderr }));
});

let n = 0;
async function setup(body) {
  const dir = mkdtempSync(join(tmpdir(), "twg-"));
  mkdirSync(join(dir, ".local/bin"), { recursive: true });
  const log = join(dir, "calls"), script = join(dir, "twg");
  const text = `#!/bin/sh\n[ "$1" = --version ] && { echo 1; exit 0; }\necho "$@" >> "${log}"\n${body}\n`;
  for (const f of [script, join(dir, ".local/bin/twg")]) writeFileSync(f, text, { mode: 0o755 });
  Object.assign(fake, { home: dir, onPath: script, exec: run, limit: undefined, timeoutText: "twg timed out" });
  const calls = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").length : 0;
  return { m: await import(`../mods/work/twg.js?${n++}`), calls, dir };
}

test("a write that times out runs once and says so", async () => {
  const { m, calls } = await setup("exec sleep 5");
  fake.limit = 400;
  await assert.rejects(m.comment("ABC-123", "hi"), { message: m.TIMEOUT });
  assert.equal(calls(), 1);
});

test("a timeout isn't taken for a missing twg, whatever the error says", async () => {
  const { m, calls } = await setup("exec sleep 5");
  fake.timeoutText = "program ended";
  await assert.rejects(m.twg(["x"], 400), { message: m.TIMEOUT });
  assert.equal(calls(), 1);
});

test("twg off PATH is found in the installer's folder", async () => {
  const { m, calls } = await setup(`echo '{"data":{}}'`);
  fake.onPath = null;
  await m.twg(["x"]);
  assert.equal(calls(), 1);
});

test("no twg anywhere", async () => {
  const { m, dir } = await setup("true");
  fake.onPath = null; rmSync(join(dir, ".local"), { recursive: true });
  await assert.rejects(m.twg(["x"]), { message: m.NO_TWG });
});

test("signed out", async () => {
  const { m } = await setup(`echo '{"ok":false,"error":{"code":"AUTH_REQUIRED","statusCode":401}}'; exit 77`);
  await assert.rejects(m.twg(["x"]), { message: m.NO_LOGIN });
});

test("HTML from Jira keeps formatting only", async () => {
  const { m } = await setup("true");
  assert.equal(m.toHtml(`<p onclick="x">a<img src="https://x.test/i.png"> <a href="javascript:1">b</a> <a href="/browse/ABC-123">c</a></p><script>d()</script>`),
    `<p>a <a>b</a> <a href="/browse/ABC-123">c</a></p>`);
  assert.equal(m.toHtml({ type: "doc", content: [{ type: "heading", attrs: { level: "1><img src=x" }, content: [{ type: "text", text: "<b>" }] }] }), "<h3>&lt;b&gt;</h3>");
});
