// Runs each example against a real server, and compares the README and the guide with the files.
//
// An example runs as a copy, in which only the address of the server is another one.

import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request as send } from "node:http";
import { join } from "node:path";
import test from "node:test";

import { Client } from "../src/index.js";
import { PACKAGE, run } from "./programs.js";
import {
  answer,
  falseServer,
  folderFor,
  makeCertificates,
  MARKER,
  realServer,
} from "./support.js";

const README = readFileSync(join(PACKAGE, "README.md"), "utf8");
const GUIDE = readFileSync(join(PACKAGE, "docs/guide.md"), "utf8");
// Only these files run. The value is the role of the token that each one needs.
const ROLES = {
  "add-fields.js": "write",
  "connection.js": "read",
  "create-collection.js": "write",
  "edit.js": "write",
  "errors.js": "read",
  "export.js": "read",
  "files.js": "write",
  "load.js": "write",
  "memory-links.js": "write",
  "memory-record.js": "write",
  "memory.js": "write",
  "pages.js": "read",
  "publish.js": "admin",
  "query.js": "read",
  "rename-field.js": "write",
  "replace-file.js": "write",
  "schema.js": "read",
  "try-pattern.js": "read",
  // Its test run needs a token that can write.
  "typed.ts": "write",
  "write-keys.js": "write",
  "write-unknown.js": "write",
  "write.js": "write",
};
const textOf = (name) => readFileSync(join(PACKAGE, "examples", name), "utf8");

/** Returns the block after the code of this file. */
function answerIn(document, name) {
  const kind = name.endsWith(".ts") ? "ts" : "js";
  const after = document.split(`\`\`\`${kind}\n${textOf(name)}\`\`\`\n`)[1];
  const found = /^[^`#]*```text\n([^]*?)```/.exec(after ?? "");
  assert.ok(found, name);
  return found[1].trim();
}

/** Makes a folder in which a program finds the package by its name. */
function projectFor(t) {
  const folder = folderFor(t);
  mkdirSync(join(folder, "node_modules"));
  symlinkSync(PACKAGE, join(folder, "node_modules/honkdb"), "dir");
  writeFileSync(join(folder, "package.json"), '{"type": "module"}');
  return folder;
}

async function runExample(folder, name, url, variables, more = []) {
  const parts = textOf(name).split(/"https?:\/\/[^"]+"/);
  assert.equal(parts.length, 2, name);
  writeFileSync(join(folder, name), parts.join(`"${url}"`));
  const { stdout, stderr, code } = await run("node", [name, ...more], { cwd: folder, variables });
  return { output: stdout.trim(), stderr, code };
}

/** Gives a request to the real server, and returns its complete answer. */
function forward(port, text) {
  const [head, body] = text.split("\r\n\r\n");
  const [first, ...lines] = head.split("\r\n");
  const [method, path] = first.split(" ");
  const headers = lines.flatMap((line) => [line.split(": ")[0], line.split(": ")[1]]);
  return new Promise((resolve, reject) => {
    const sent = send({ host: "127.0.0.1", port, method, path, headers }, async (answer) => {
      const start = [`HTTP/1.1 ${answer.statusCode} X`];
      for (let at = 0; at < answer.rawHeaders.length; at += 2) {
        // The false server in between adds this header again.
        if (/^honk-request-check$/i.test(answer.rawHeaders[at])) continue;
        start.push(`${answer.rawHeaders[at]}: ${answer.rawHeaders[at + 1]}`);
      }
      const content = Buffer.concat(await answer.toArray());
      resolve(Buffer.concat([Buffer.from(`${start.join("\r\n")}\r\n\r\n`), content]));
    });
    sent.on("error", reject).end(body);
  });
}

test("the documents have the code of the files", () => {
  assert.deepEqual(readdirSync(join(PACKAGE, "examples")).sort(), Object.keys(ROLES));
  const blocksOf = (document) =>
    [...document.matchAll(/```(?:js|ts)\n([^]*?)```/g)].map(([, code]) => code);
  assert.deepEqual(blocksOf(GUIDE).sort(), Object.keys(ROLES).map(textOf).sort());
  assert.deepEqual(blocksOf(README), ["query.js", "edit.js", "write.js"].map(textOf));
  for (const name of ["query.js", "edit.js", "write.js"]) {
    assert.equal(answerIn(README, name), answerIn(GUIDE, name));
  }
});

test("SDK-17: an example reads its token from outside", () => {
  for (const name of Object.keys(ROLES)) {
    const text = textOf(name);
    assert.match(text, /process\.env\.HONK_TOKEN(?:_FILE)?\b/, name);
    assert.doesNotMatch(text, /hnk_|localhost/, name);
    assert.match(text, /"http:\/\/127\.0\.0\.1:7600"|"https:\/\//, name);
  }
});

test("the answers are those of the guide", async (t) => {
  const server = await realServer(t, { content: "demo" });
  const folder = projectFor(t);
  const tokens = {
    read: await server.addToken("reader", "read"),
    write: await server.addToken("writer", "write"),
  };
  const start = (name, role = ROLES[name], more = []) =>
    runExample(folder, name, server.url, { HONK_TOKEN: tokens[role] }, more);
  const reads = Object.keys(ROLES).filter(
    (name) => ROLES[name] === "read" && !["connection.js", "pages.js"].includes(name),
  );
  for (const name of [...reads, "typed.ts", "edit.js", "write.js", "add-fields.js", "load.js"]) {
    const { output, stderr } = await start(name);
    assert.equal(output, answerIn(GUIDE, name), stderr);
  }
  // The texts for a person can change, so the test compares the other lines.
  const shown = answerIn(GUIDE, "rename-field.js").split("\n");
  const tried = await start("rename-field.js");
  const lines = tried.output.split("\n");
  assert.equal(lines.length, shown.length, tried.stderr);
  for (const at of [0, 1, -1]) assert.equal(lines.at(at), shown.at(at));
  const renamed = await start("rename-field.js", "write", ["save"]);
  assert.equal(renamed.output.split("\n").at(-1), "saved", renamed.stderr);
  const made = await start("create-collection.js");
  assert.deepEqual([made.output, made.code], ["", 0], made.stderr);
  const file = await start("files.js");
  assert.equal(file.output, answerIn(GUIDE, "files.js"), file.stderr);
  assert.equal(readFileSync(join(folder, "bill.txt"), "utf8"), "24.50 EUR\n");

  const replaced = await start("replace-file.js");
  assert.equal(replaced.output, answerIn(GUIDE, "replace-file.js"), replaced.stderr);
  const again = await start("files.js");
  assert.match(again.stderr, /^Nothing was written: .*file_exists/);
  const refused = await start("write.js", "read");
  assert.equal(refused.stderr.trim(), "Not saved: dryRun: forbidden (status 403)");
  assert.deepEqual([again.code, refused.code], [1, 1]);
});

test("new fields need a person", async (t) => {
  const folder = projectFor(t);
  const added = { collection: "customers", field: "language", filled: 2 };
  const tried = { committed: false, dry_run: true, records: [], more: 0 };
  const cases = [
    [{ added_fields: [] }, "new fields"],
    [{}, "new fields"],
  ];
  for (const [one, other, problem] of [
    [[], [], null],
    [false, false, null],
    [["own"], [], "could use"],
    [[], ["own"], "could use"],
    [true, false, "could use"],
    [false, true, "could use"],
    [undefined, undefined, "tell the roles"],
    [undefined, [], "tell the roles"],
    [[], undefined, "tell the roles"],
    [undefined, ["own"], "tell the roles"],
  ]) {
    // JSON leaves an undefined member out.
    const told = { ...added, visible_to_roles: one, writable_by_roles: other };
    cases.push([{ added_fields: [told] }, problem]);
  }
  for (const [members, problem] of cases) {
    const server = await falseServer(t, (request) => {
      const isDry = request.includes('"dry_run":true');
      return answer({ ...(isDry ? tried : { committed: true, inserted_ids: [] }), ...members });
    });
    const example = runExample(folder, "add-fields.js", server.url, { HONK_TOKEN: MARKER });
    const { output, stderr, code } = await example;
    if (problem) assert.match(stderr, new RegExp(`${problem}.*: ask a person`));
    else assert.match(output, /saved$/);
    assert.deepEqual([server.requests.length, code], problem ? [1, 1] : [2, 0], stderr);
  }
});

test("the memory for agents", async (t) => {
  const server = await realServer(t, { content: "demo" });
  const token = await server.addToken("agent", "write");
  const folder = projectFor(t);
  const run = (name, url = server.url) => runExample(folder, name, url, { HONK_TOKEN: token });
  assert.match((await run("memory.js")).stderr, /not_allowed/);
  const client = new Client(server.url, server.token);
  t.after(() => client.close());
  await client.write([{ op: "create_memory" }]);
  const other = new Client(server.url, token);
  t.after(() => other.close());
  for (const name of ["memory.js", "memory-links.js", "memory-record.js"]) {
    const { output, stderr } = await run(name);
    assert.equal(output, answerIn(GUIDE, name), stderr);
  }
  const [note] = (await other.recall({ topic: "bakery" })).notes;
  await other.remember("bakery", "It is closed.", { replaces: note.version });
  const second = await run("memory.js");
  assert.match(second.stderr, /^Another note is there/);
  assert.equal(second.code, 1);
  const silent = await falseServer(t, () => null);
  assert.match((await run("memory.js", silent.url)).stderr, /read the topic with recall first/);
});

test("the content of a website", async (t) => {
  const server = await realServer(t);
  const folder = projectFor(t);
  const reader = await server.addToken("reader", "read");
  const run = (name, token = reader) => runExample(folder, name, server.url, { HONK_TOKEN: token });
  const client = new Client(server.url, server.token);
  t.after(() => client.close());
  const slots = [{ name: "main" }];
  const settings = [{ name: "title", type: "text" }];
  const page = { document: true, slots, settings, template: [{ slot: "main" }] };
  const first = { type: "page", settings: { title: "A page" } };
  page.head = { title: "title", lang: "en" };
  await client.write([
    { op: "create_content" },
    { op: "set_type", name: "page", definition: page },
    { op: "add_document", path: "index", block: first },
    { op: "add_document", path: "about", block: first },
  ]);
  const publish = { op: "publish", documents: [1, 2], expected: null };
  assert.match((await run("pages.js")).stderr, /record_not_found/);
  const [{ sha256 }] = (await client.dryRun([publish])).content;
  await client.write([{ ...publish, sha256 }]);
  const { output, stderr } = await run("pages.js");
  assert.equal(output, answerIn(GUIDE, "pages.js"), stderr);
  const block = (await client.content("draft", { document: 1 })).answer.blocks[0].id;
  await client.write([{ op: "set_block", block, seen: 1, settings: { title: "Home" } }]);
  const published = await run("publish.js", server.token);
  assert.equal(published.output, answerIn(GUIDE, "publish.js"), published.stderr);
});

test("a write without an answer", async (t) => {
  const server = await realServer(t, { content: "demo" });
  const folder = projectFor(t);
  const variables = { HONK_TOKEN: await server.addToken("writer", "write") };
  const saved = answerIn(GUIDE, "write-unknown.js");
  assert.equal(saved, "no clear answer: connection_failed\nit is saved");
  for (const arrives of [true, false]) {
    const between = await falseServer(t, async (request) => {
      const isWrite = request.startsWith("POST /v1/write ");
      const answer = arrives || !isWrite ? await forward(server.port, request) : null;
      return isWrite ? null : answer;
    });
    const { output, stderr } = await runExample(folder, "write-unknown.js", between.url, variables);
    const missing = saved.replace("it is saved", "it is not in the history");
    assert.equal(output, arrives ? saved : missing, stderr);
    const writes = between.requests.filter((one) => one.startsWith("POST /v1/write "));
    assert.equal(writes.length, 1);
  }
  const { output } = await runExample(folder, "write-unknown.js", server.url, variables);
  assert.equal(output, "saved");
});

test("a connection with a private authority", async (t) => {
  const folder = projectFor(t);
  await makeCertificates(folder);
  const server = await realServer(t, { content: "demo", tls: join(folder, "good") });
  const variables = { HONK_TOKEN_FILE: join(folder, "secret") };
  writeFileSync(variables.HONK_TOKEN_FILE, `${await server.addToken("reader", "read")}\n`);
  for (const authority of ["ca.pem", "other-ca.pem"]) {
    copyFileSync(join(folder, authority), join(folder, "company-ca.pem"));
    const { output, stderr } = await runExample(folder, "connection.js", server.url, variables);
    if (authority === "ca.pem") assert.equal(output, answerIn(GUIDE, "connection.js"), stderr);
    else assert.match(stderr, /^No answer: query: certificate_refused/);
  }
});

test("a write with a key", async (t) => {
  const server = await realServer(t, { content: "demo" });
  const folder = projectFor(t);
  const variables = { HONK_TOKEN: await server.addToken("writer", "write") };
  const usual = await runExample(folder, "write-keys.js", server.url, variables);
  assert.equal(usual.output, answerIn(GUIDE, "write-keys.js"), usual.stderr);
  let writes = 0;
  const between = await falseServer(t, async (request) => {
    const answer = await forward(server.port, request);
    if (!request.startsWith("POST /v1/write ")) return answer;
    writes += 1;
    return writes === 1 ? null : answer;
  });
  const { output, stderr } = await runExample(folder, "write-keys.js", between.url, variables);
  assert.equal(output, "saved, and the answer came again", stderr);
  assert.equal(writes, 2);
});
