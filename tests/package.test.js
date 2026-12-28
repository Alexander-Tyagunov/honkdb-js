// The files and settings of the package.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";

import { outputOf, PACKAGE } from "./programs.js";

const SOURCE = join(PACKAGE, "src");
const FILES = [
  "call.js",
  "client.js",
  "clocks.js",
  "connection.js",
  "decode.js",
  "edit.js",
  "errors.js",
  "export.js",
  "index.d.ts",
  "index.js",
  "json.js",
  "keys.js",
  "ref.js",
  "requests.js",
  "settings.js",
  "wait.js",
];
const MODULES = ["buffer", "crypto", "fs", "fs/promises", "http", "net", "path", "tls", "util"];
// A token, a private key, and the folder of a person.
const PRIVATE = /hnk_[0-9a-f]{8}|BEGIN [A-Z ]*PRIVATE|\/Users\/|\/home\/|[A-Z]:\\Users/;
const UNSAFE = /\beval\(|new Function|console\.\w+\(/;
const textOf = (name) => readFileSync(join(SOURCE, name), "utf8");

test("BLD-06: the package has only these files, without private data", () => {
  const { files } = JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8"));
  assert.deepEqual(files, ["src/*.js", "src/index.d.ts"]);
  assert.deepEqual(readdirSync(SOURCE, { recursive: true }).sort(), FILES);
  for (const text of [`hnk_${"0".repeat(64)}`, "-----BEGIN EC " + "PRIVATE KEY", "/Users/a"]) {
    assert.match(text, PRIVATE);
  }
  for (const name of FILES) assert.doesNotMatch(textOf(name), PRIVATE, name);
});

test("BLD-06: npm packs these files and no other one", async (t) => {
  const npm = join(dirname(process.execPath), "../lib/node_modules/npm/bin/npm-cli.js");
  if (!existsSync(npm)) return t.skip("this Node.js has no npm");
  const quiet = ["--offline", "--ignore-scripts", "--no-update-notifier"];
  const parts = [npm, "pack", PACKAGE, "--dry-run", "--json", ...quiet];
  const answer = JSON.parse(await outputOf("node", parts));
  const [{ files }] = Array.isArray(answer) ? answer : Object.values(answer);
  const source = FILES.map((name) => `src/${name}`);
  const expected = ["LICENSE", "README.md", "package.json", ...source];
  assert.deepEqual(files.map(({ path }) => path).sort(), expected.sort());
  for (const name of expected) {
    assert.doesNotMatch(readFileSync(join(PACKAGE, name), "utf8"), PRIVATE, name);
  }
});

test("BLD-01, 04: no libraries, no scripts and no file for a browser", () => {
  const settings = JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8"));
  for (const name of Object.keys(settings)) assert.doesNotMatch(name, /dependencies|scripts|bin/i);
  // npm shows the origin of a package only when this is the repository that builds it.
  assert.equal(settings.repository.url, "git+https://github.com/Alexander-Tyagunov/honkdb-js.git");
  assert.deepEqual([settings.name, settings.homepage], ["honkdb", "https://honkdb.com/sdk/javascript"]);
  assert.equal(settings.exports["."].browser, null);
});

test("the package uses only these modules of Node.js, and makes no code from text", () => {
  for (const text of ['eval("1")', 'new Function("1")', "console.log(1)"]) {
    assert.match(text, UNSAFE);
  }
  const used = new Set();
  for (const name of FILES) {
    const text = textOf(name);
    for (const [, from] of text.matchAll(/(?:from|import\()\s*"([^"]+)"/g)) {
      const isKnown = from.startsWith("./")
        ? FILES.includes(from.slice(2))
        : MODULES.includes(from.replace(/^node:/, ""));
      assert.ok(isKnown, `${name}: ${from}`);
      used.add(from);
    }
    assert.doesNotMatch(text, UNSAFE, name);
  }
  assert.ok(used.has("node:tls") && used.has("./settings.js"));
});
