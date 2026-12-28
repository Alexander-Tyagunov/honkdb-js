// The files of the repository: no secret, no private path, no broken link, and the right contract.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import test from "node:test";

import { PACKAGE } from "./programs.js";

const CONTRACT = join(PACKAGE, "conformance");
// Folders that a tool makes. Git does not have them.
const MADE = [".git", "node_modules"];
// The words are in two parts, so that this file does not find itself.
const SECRETS = new RegExp(
  [
    // Not a sample that has only one character, such as the wrong token of the cases.
    "hnk" + "_(?!([0-9a-f])\\1+\\b)[0-9a-f]{16}",
    "BEGIN" + " [A-Z ]*PRIVATE KEY",
    "gh" + "[pousr]_[A-Za-z0-9]{20}",
    "github" + "_pat_\\w{20}",
    "py" + "pi-[\\w-]{20}",
    "np" + "m_[A-Za-z0-9]{20}",
    "\\bAK" + "IA[0-9A-Z]{16}",
    "sk" + "-[\\w-]{24}",
    "://[^/\\s\"'`:@]+:[^/\\s\"'`@]+@github",
  ].join("|"),
);
const PLACES = new RegExp(
  ["/Us" + "ers/\\w", "/ho" + "me/\\w", "/private/" + "tmp", "claude" + "\\.ai"].join("|"),
);
const textOf = (path) => readFileSync(path, "utf8");

const files = readdirSync(PACKAGE, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name))
  .filter((path) => !relative(PACKAGE, path).split(sep).some((part) => MADE.includes(part)))
  .filter((path) => !path.endsWith(".tgz"))
  .sort();

/** The names that GitHub gives to the headings. */
function anchorsOf(text) {
  const titles = text.replaceAll(/```[^]*?```/g, "").matchAll(/^#+ (.+)$/gm);
  return [...titles].map(([, title]) =>
    title.toLowerCase().replaceAll(/[^\w\- ]/g, "").replaceAll(" ", "-"),
  );
}

test("no secret and no private place", () => {
  const end = "0123456789".repeat(4);
  for (const secret of ["hnk_", "ghp_", "github_pat_", "pypi-", "npm_", "AKIA", "sk-"]) {
    assert.match(secret + end, SECRETS);
  }
  assert.match("-----BEGIN EC " + "PRIVATE KEY", SECRETS);
  assert.match("https://a:b" + "@github.com", SECRETS);
  assert.match("/Us" + "ers/a", PLACES);
  // This file has such a path as a sample for the check of the package.
  const own = ["package.test.js"];
  for (const path of files) {
    // Not doesNotMatch, because it would show the secret.
    assert.ok(!SECRETS.test(textOf(path)), `a secret in ${path}`);
    const isFree = own.includes(basename(path)) || !PLACES.test(textOf(path));
    assert.ok(isFree, `a private place in ${path}`);
  }
});

test("no test looks in a request for a text that a random check value can have", () => {
  const LOOK = /request\w*(?:\.at\(-1\))?\.(?:includes|indexOf)\((["'`])[0-9a-f]{1,32}\1/;
  assert.match("request.includes(" + '"bad")', LOOK);
  for (const name of readdirSync(join(PACKAGE, "tests"))) {
    if (!name.endsWith(".js")) continue;
    assert.doesNotMatch(readFileSync(join(PACKAGE, "tests", name), "utf8"), LOOK, name);
  }
});

test("the form of the files", () => {
  for (const path of files) {
    if (path.startsWith(CONTRACT) || basename(path) === "LICENSE") continue;
    // The banner of the README is a picture and has no lines.
    if (basename(path) === "banner.webp") continue;
    const limit = path.endsWith(".md") ? 120 : 100;
    const text = textOf(path);
    assert.ok(text.endsWith("\n") && !text.endsWith("\n\n"), path);
    for (const [index, line] of text.split("\n").entries()) {
      const place = `${path}:${index + 1}`;
      assert.equal(line, line.trimEnd(), place);
      assert.ok(!line.includes("\t"), place);
      // A table and an address cannot be on two lines.
      if (!line.startsWith("|") && !line.includes("https://")) {
        assert.ok(line.length <= limit, place);
      }
    }
  }
});

test("each link to a file has its target", () => {
  let count = 0;
  // The links of the copied file are for the folders of HonkDB.
  const own = files.filter((name) => name.endsWith(".md") && !name.startsWith(CONTRACT));
  for (const path of own) {
    for (const [, link] of textOf(path).matchAll(/\]\(([^)\s]+)\)/g)) {
      if (link.startsWith("https://")) continue;
      const [name, anchor] = link.split("#");
      const target = name ? resolve(dirname(path), name) : path;
      assert.ok(existsSync(target), `${path}: ${link}`);
      if (anchor) assert.ok(anchorsOf(textOf(target)).includes(anchor), `${path}: ${link}`);
      count += 1;
    }
  }
  assert.ok(count > 5);
});

test("the contract is the one of HonkDB", () => {
  const [first, ...lines] = textOf(join(CONTRACT, "SOURCE")).trimEnd().split("\n");
  assert.match(first, /^# HonkDB commit [0-9a-f]{40,64}$/);
  assert.ok(textOf(join(PACKAGE, "COMPATIBILITY.md")).includes(first.split(" ").at(-1)));
  const wanted = Object.fromEntries(lines.map((line) => line.split("  ").reverse()));
  const found = {};
  for (const name of readdirSync(CONTRACT)) {
    if (name === "SOURCE") continue;
    found[name] = createHash("sha256").update(readFileSync(join(CONTRACT, name))).digest("hex");
  }
  assert.ok(wanted["openapi.yaml"]);
  assert.deepEqual(found, wanted);
});
