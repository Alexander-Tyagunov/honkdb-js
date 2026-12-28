// The content of a website, with false servers and with a real one.

import assert from "node:assert/strict";
import test from "node:test";
import { inspect } from "node:util";

import * as sdk from "../src/index.js";
import { answer, clientFor, fails, falseServer, MARKER, realServer } from "./support.js";

const SAVED = { committed: true, inserted_ids: [], change: 5 };
const TRIED = { committed: false, dry_run: true, records: [], more: 0 };
const LONG = "9007199254740993";
const bodyOf = (request) => JSON.parse(request.split("\r\n\r\n")[1]);
/** An answer whose text JavaScript would write in another way. */
const written = (text, headers) => {
  const mark = answer({ $: 1 }, 200, headers);
  const head = mark.toString().split("\r\n\r\n")[0];
  const length = `Content-Length: ${Buffer.byteLength(text)}`;
  return Buffer.from(`${head.replace(/Content-Length: \d+/i, length)}\r\n\r\n${text}`);
};

test("the requests about the content", async (t) => {
  const server = await falseServer(t, answer({ pages: [] }));
  const client = clientFor(t, server);
  await client.content("pages");
  await client.content("pages", { path: "index", version: 2n ** 53n + 1n });
  await client.content("types", { names: ["page"], schema: false }, { timeout: 5000 });
  await client.content("a_later_question", { of: 1 });
  assert.deepEqual(server.requests.map((one) => one.split("\r\n\r\n")[1]), [
    '{"ask":"pages"}',
    `{"ask":"pages","path":"index","version":${LONG}}`,
    '{"ask":"types","names":["page"],"schema":false}',
    '{"ask":"a_later_question","of":1}',
  ]);
  assert.ok(server.requests.every((request) => request.startsWith("POST /v1/content ")));
});

test("a member that got lost is not sent", async (t) => {
  const server = await falseServer(t, answer({ pages: [] }));
  const client = clientFor(t, server);
  for (const value of [null, undefined, "", " ", "\u0085", []]) {
    const lost = () => client.content("pages", { path: value });
    assert.match((await fails(sdk.ConfigError, lost)).message, /leave it out/);
  }
  for (const members of [null, "index", ["index"], 1, new Map([["path", "index"]]), new Date()]) {
    await fails(sdk.ConfigError, () => client.content("pages", members));
  }
  for (const ask of [undefined, null, "", " ", 1, { ask: "pages" }]) {
    await fails(sdk.ConfigError, () => client.content(ask));
  }
  await fails(sdk.ConfigError, () => client.content("pages", { ask: "drafts" }));
  await fails(sdk.ConfigError, () => client.content("pages", { path: () => MARKER }));
  await fails(sdk.ConfigError, () => client.content("pages", {}, { path: "index" }));
  assert.equal(server.requests.length, 0);
});

test("a question about the content is a read", async (t) => {
  const busy = answer({ error: { code: "busy", message: "x" } }, 503, ["Retry-After: 0"]);
  const answers = [busy, null, answer({ live: null })];
  const server = await falseServer(t, (_, count) => answers[count - 1]);
  const found = await clientFor(t, server, { writeKeys: true }).content("versions");
  assert.deepEqual([{ ...found.answer }, found.next], [{ live: null }, null]);
  assert.equal(server.requests.length, 3);
  assert.ok(!server.requests.join("").includes("Idempotency-Key"));
});

test("the numbers of the content keep their digits", async (t) => {
  const numbers = `[${LONG},-${LONG},1,0.1,1.5e300,-0.0,12345678901234567890]`;
  const text = `{"blocks":[{"id":${LONG},"settings":{"n":${numbers}}}],"next":{"before":${LONG}}}`;
  const long = BigInt(LONG);
  const list = [long, -long, 1, 0.1, 1.5e300, -0, 12345678901234567890n];
  const server = await falseServer(t, written(text));
  const client = clientFor(t, server);
  const { answer: all, next } = await client.content("draft", { document: 1 });
  assert.deepEqual([all.blocks[0].id, all.blocks[0].settings.n], [long, list]);
  // The place goes back to the server without a change.
  await client.content("versions", next);
  assert.ok(server.requests[1].endsWith(`{"ask":"versions","before":${LONG}}`));

  const write = `${JSON.stringify(SAVED).slice(0, -1)},"content":[{"document":${LONG}}]}`;
  const writer = clientFor(t, await falseServer(t, written(write)));
  const saved = await writer.write([{ op: "delete_document", document: long, seen: 1 }]);
  assert.equal(saved.content[0].document, long);
});

test("a wrong answer about the content", async (t) => {
  let text = "";
  const client = clientFor(t, await falseServer(t, () => written(text)));
  // A loop would read the first part again and again.
  const places = ["1", '"x"', "[]", "{}", '{"after":null}', "false"];
  for (const body of ["[]", "1", "null", ...places.map((next) => `{"next":${next}}`)]) {
    text = body;
    await fails(sdk.ProtocolError, () => client.content("pages"));
  }
  const digits = "9".repeat(1001);
  for (const number of ["1e999", "-1e999", digits, `-${digits}`]) {
    text = `{"pages":[{"size":${number}}]}`;
    const error = await fails(sdk.ProtocolError, () => client.content("pages"));
    assert.match(error.message, /too large/);
    text = `${JSON.stringify(SAVED).slice(0, -1)},"content":[{"size":${number}}]}`;
    const change = { op: "delete_document", document: 1, seen: 1 };
    await fails(sdk.UnknownOutcomeError, () => client.write([change]));
  }
  text = `{"size":${digits.slice(1)}}`;
  assert.equal((await client.content("pages")).answer.size, BigInt(digits.slice(1)));
  text = '{"pages":[],"pages":[]}';
  await fails(sdk.ProtocolError, () => client.content("pages"), "repeated_name");
  text = '{"next":null,"constructor":1}';
  const found = await client.content("pages");
  assert.deepEqual([found.next, found.answer.constructor], [null, 1]);
});

test("no part of the content is in a log", async (t) => {
  const body = { pages: [{ html: MARKER }], next: { after: MARKER } };
  const found = await clientFor(t, await falseServer(t, answer(body))).content("pages");
  assert.equal(found.answer.pages[0].html, MARKER);
  assert.ok(!inspect(found, { depth: 9 }).includes(MARKER));
  const saved = { ...SAVED, content: [{ path: MARKER }] };
  const client = clientFor(t, await falseServer(t, answer(saved)));
  const done = await client.write([{ op: "publish", documents: [1], expected: null }]);
  assert.equal(done.content[0].path, MARKER);
  assert.ok(!inspect(done, { depth: 9 }).includes(MARKER));
});

// The hash of a type or of shared settings is not a comparison with a record.
const SHARED = [
  { op: "set_settings", name: "spacing", settings: [], expected: null },
  { op: "delete_settings", name: "spacing", expected: "a hash" },
  { op: "delete_type", name: "hero", expected: "a hash" },
];

test("the results of the changes of the content", async (t) => {
  const publish = { op: "publish", documents: [1], expected: null };
  const other = { op: "delete", collection: "a", id: 1 };
  const [one, two] = [{ version: 1 }, { version: 2 }];
  for (const [body, call, Kind] of [
    [SAVED, "write", sdk.UnknownOutcomeError],
    [TRIED, "dryRun", sdk.ProtocolError],
  ]) {
    for (const [changes, content, wanted] of [
      [[publish, other], [one], [one]],
      [[publish, publish], [one, two], [one, two]],
      [[other], undefined, []],
      [[{ op: "create_content" }], undefined, []],
      // The write can be saved, so a missing member is not an error.
      [[publish], undefined, null],
      [SHARED, [one, two, one], [one, two, one]],
      [SHARED, [one], Kind],
      [[publish, publish], [one], Kind],
      [[publish], [one, two], Kind],
      [[publish], [1], Kind],
      [[publish], null, Kind],
      // An operation that is newer than this client.
      [[{ op: "later" }, publish], [one, two], [one, two]],
    ]) {
      const client = clientFor(t, await falseServer(t, answer({ ...body, content })));
      if (wanted === Kind) await fails(Kind, () => client[call](changes));
      else {
        const found = (await client[call](changes)).content;
        assert.deepEqual(found && found.map((done) => ({ ...done })), wanted);
      }
    }
  }
});

const TYPES = [
  {
    op: "set_type",
    name: "page",
    definition: {
      document: true,
      slots: [{ name: "main" }],
      settings: [{ name: "title", type: "text" }],
      head: { title: "title", lang: "en" },
      template: [{ slot: "main" }],
    },
  },
  {
    op: "set_type",
    name: "text",
    definition: {
      settings: [
        { name: "text", type: "text" },
        { name: "size", type: "number" },
      ],
      template: [{ tag: "p", children: [{ value: "text" }] }],
    },
  },
];
const pageOf = (path, text) => ({
  op: "add_document",
  path,
  block: {
    type: "page",
    settings: { title: path },
    slots: { main: [{ type: "text", as: path, settings: { text, size: 0.1 } }] },
  },
});

test("a page from its first draft to its visitors, on a real server", async (t) => {
  const server = await realServer(t);
  const admin = clientFor(t, server);
  await fails(sdk.RequestError, () => admin.content("documents"));
  await admin.write([{ op: "create_content" }]);
  const made = await admin.write([...TYPES, pageOf("index", "Hello"), pageOf("about", "Us")]);
  assert.equal(made.content.length, 4);
  const [index, about] = made.content.slice(2);
  assert.ok(index.names.index > 0);

  const writer = clientFor(t, server, {}, await server.addToken("writer", "write"));
  const reader = clientFor(t, server, {}, await server.addToken("reader", "read"));
  const { answer: outline } = await writer.content("outline", { path: "index" });
  assert.match(outline.outline, /main: text "Hello"/);
  const block = index.names.index;
  const set = { op: "set_block", block, seen: outline.revision, settings: { text: "Hi & bye" } };
  assert.equal((await writer.write([set])).content[0].changed, true);
  await fails(sdk.RecordChangedError, () =>
    writer.write([{ ...set, settings: { text: "Lost" } }]),
  );
  const { answer: one } = await reader.content("block", { block });
  assert.deepEqual({ ...one.settings }, { text: "Hi & bye", size: 0.1 });
  const { answer: found } = await reader.content("find", { words: "bye" });
  assert.equal(found.blocks[0].block, block);

  await fails(sdk.RequestError, () => reader.content("pages"), "record_not_found");
  const publish = { op: "publish", documents: [index.document, about.document], expected: null };
  const tried = await writer.dryRun([publish]);
  const { sha256 } = tried.content[0];
  assert.match(sha256, /^[0-9a-f]{64}$/);
  await fails(sdk.AuthError, () => writer.write([{ ...publish, sha256 }]), "not_allowed");
  const [done] = (await admin.write([{ ...publish, sha256 }])).content;
  const { answer: pages, next } = await reader.content("pages");
  assert.deepEqual([pages.version, next], [done.version, null]);
  assert.deepEqual(pages.pages.map(({ path }) => path), ["about", "index"]);
  assert.match(pages.pages[1].html, /<p>Hi &amp; bye<\/p>/);
  const more = { version: done.version, after: "about" };
  assert.equal((await reader.content("pages", more)).answer.pages.length, 1);
  await fails(sdk.RequestError, () => reader.content("pages", { path: "none" }));
  await fails(sdk.RequestError, () => reader.content("nothing"));
  await fails(sdk.RequestError, () => reader.content("pages", { paht: "index" }));
});

test("a list with several parts on a real server", async (t) => {
  const server = await realServer(t);
  const admin = clientFor(t, server);
  await admin.write([{ op: "create_content" }, ...TYPES]);
  // The server gives at most 20 blocks that have the words.
  await admin.write(Array.from({ length: 45 }, (_, at) => pageOf(`page${at}`, "same words")));
  const seen = [];
  const sizes = [];
  for (let next = {}; next !== null; ) {
    const part = await admin.content("find", { words: "same words", ...next });
    seen.push(...part.answer.blocks.map(({ block }) => block));
    sizes.push(part.answer.blocks.length);
    next = part.next;
  }
  assert.deepEqual([sizes, new Set(seen).size], [[20, 20, 5], 45]);
});
