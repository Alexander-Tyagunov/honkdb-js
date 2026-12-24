// The tests must not start other programs, or give them the variables of the caller.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";

import { outputOf, PACKAGE, PROGRAMS, run, start } from "./programs.js";

test("a program gets no variables of the caller", async (t) => {
  for (const name of ["CREDENTIAL_OF_TEST", "SSH_AUTH_SOCK_OF_TEST"]) {
    process.env[name] = "x";
    t.after(() => delete process.env[name]);
  }
  const names = await outputOf("node", ["-p", "Object.keys(process.env).join()"]);
  const allowed = ["HOME", "LC_ALL", "__CF_USER_TEXT_ENCODING"];
  assert.ok(names.split(",").includes("HOME"));
  assert.deepEqual(names.split(",").filter((name) => !allowed.includes(name)), []);
});

test("only the programs of the list", () => {
  assert.deepEqual(Object.keys(PROGRAMS), ["lobster", "openssl", "node"]);
  assert.ok(Object.values(PROGRAMS).every(isAbsolute));
  for (const name of ["curl", "toString", "__proto__"]) assert.throws(() => start(name, []));
});

test("BLD-12: the time limit stops the whole group", async () => {
  // The second process keeps the output open, so without the group the wait would go on.
  const code = `
    const module = "node:child_" + "process";
    const wait = ["-e", "setTimeout(() => {}, 60000)"];
    const child = (await import(module)).spawn(process.execPath, wait, { stdio: "inherit" });
    console.log(child.pid);
    setTimeout(() => {}, 60000);
  `;
  const before = performance.now();
  const ended = await run("node", ["--input-type=module", "-e", code], { limit: 2000 });
  assert.equal(ended.code, null);
  assert.ok(performance.now() - before < 20_000);
  const child = Number(ended.stdout);
  assert.ok(child > 1);
  await pause(100);
  assert.throws(() => process.kill(child, 0), { code: "ESRCH" });
});

// Each word also counts in a text, because a text can be a program for a new process. In this file,
// a word is in two parts.
const WORDS = ["child_" + "process", "clus" + "ter", "process\\.bin" + "ding"];
const STARTS = new RegExp(WORDS.join("|"));

test("no other file starts a program", () => {
  const files = ["src", "tests", "examples"].flatMap((folder) =>
    readdirSync(join(PACKAGE, folder), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name)),
  );
  // Files in a folder of a folder count too.
  assert.ok(files.includes(join(PACKAGE, "tests", "types", "check.ts")));
  const found = files.filter((file) => STARTS.test(readFileSync(file, "utf8")));
  assert.deepEqual(found, [join(PACKAGE, "tests", "programs.js")]);
});

test("the search finds each way to start a program", () => {
  for (const name of ["child_" + "process", "clus" + "ter"]) {
    for (const from of [name, `node:${name}`]) {
      assert.match(`import x from "${from}";`, STARTS);
      assert.match(`await import('${from}')`, STARTS);
      assert.match(`require("${from}")`, STARTS);
    }
  }
  assert.match("process.bin" + "ding('spawn_sync')", STARTS);
  assert.doesNotMatch('process.kill(child, 0); start("node", [])', STARTS);
});
