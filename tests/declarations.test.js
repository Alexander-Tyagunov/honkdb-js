// The types of the package against its code, and against the compiler that the variable TSC names.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import * as sdk from "../src/index.js";
import { PACKAGE, run } from "./programs.js";

const TYPES = readFileSync(join(PACKAGE, "src/index.d.ts"), "utf8");
// The package needs no compiler, and no test installs one. `scripts/check.sh` gives its path.
const COMPILER = process.env.TSC ?? "";

/** Returns the text of a class in the types. */
function classOf(name) {
  const found = new RegExp(`^export class ${name}\\b[^{]*(?:\\{\\}|\\{\\n[^]*?^\\}$)`, "m");
  const text = found.exec(TYPES.replaceAll(/<Row extends object = [^\n]*?>>/g, ""))?.[0];
  assert.ok(text, name);
  return text;
}

test("the types name each class of the package, and no other one", () => {
  const names = [...TYPES.matchAll(/^export (?:class|const) (\w+)/gm)].map(([, name]) => name);
  assert.deepEqual(names.sort(), Object.keys(sdk).sort());
  const others = /^export (?:const (?!NO_FILE: unique symbol;$)|function|let|default|enum)/m;
  assert.doesNotMatch(TYPES, others);
});

test("the types have the public members of each class", () => {
  for (const [name, kind] of Object.entries(sdk)) {
    if (kind === sdk.NO_FILE) continue;
    const text = classOf(name);
    for (const member of Object.getOwnPropertyNames(kind.prototype)) {
      if (["constructor", "name"].includes(member)) continue;
      assert.match(text, new RegExp(`^  (?:get )?${member}[(<:]`, "m"), `${name}.${member}`);
    }
  }
  for (const [, member] of classOf("Client").matchAll(/^  ([a-z]\w*)[(<]/gm)) {
    if (member === "constructor") continue;
    assert.equal(typeof sdk.Client.prototype[member], "function", member);
  }
});

test("the public types have no `any`", () => {
  const code = TYPES.replaceAll(/\/\*\*[^]*?\*\/|\/\/.*/g, "");
  assert.match("a: any;", /\bany\b/);
  assert.doesNotMatch(code, /\bany\b/);
});

test("the compiler accepts the types and refuses each wrong line", async (t) => {
  if (!COMPILER) return t.skip("the variable TSC does not name the TypeScript compiler");
  const { stdout, code } = await run("node", [COMPILER, "-p", join(PACKAGE, "tests/types")]);
  assert.equal(code, 0, stdout);
});
