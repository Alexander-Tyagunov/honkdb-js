// The limits of a real server for a write, those of the client for an answer, and `json`.

import assert from "node:assert/strict";
import test from "node:test";

import * as sdk from "../src/index.js";
import {
  answer,
  clientFor,
  fails,
  falseServer,
  MARKER,
  realServer,
  result,
  WRITE,
} from "./support.js";

const COLLECTION = {
  op: "create_collection",
  collection: "things",
  fields: [
    { name: "n", type: "int" },
    { name: "s", type: "string" },
    { name: "j", type: "json" },
  ],
};
const insert = (record) => ({ op: "insert", collection: "things", record });

async function start(t, flags = []) {
  const server = await realServer(t, { flags });
  await clientFor(t, server).write([COLLECTION]);
  return server;
}

async function count(client, condition) {
  const { rows } = await client.query(`things | where ${condition} | agg count()`);
  return rows[0][0];
}

for (const writeKeys of [false, true]) {
  const shown = `writeKeys: ${writeKeys}`;

  test(`a server with little memory takes smaller requests, ${shown}`, async (t) => {
    const client = clientFor(t, await start(t, ["--memory", "256"]), { writeKeys });
    const large = insert({ s: "x".repeat(2 << 20) });
    await fails(sdk.RequestError, () => client.write([large]), "request_too_large");
    assert.equal(await count(client, "id > 0"), 0);
    // The connection or a new one works for the next call.
    await client.write([insert({ s: "x".repeat(1 << 19) })]);
    assert.equal(await count(client, "id > 0"), 1);
  });

  test(`a write with too much work saves nothing, ${shown}`, async (t) => {
    const client = clientFor(t, await start(t), { writeKeys });
    const saved = await client.write([insert({ n: 0, s: "x".repeat(1 << 20) })]);
    const [id] = saved.insertedIds;
    // Each change reads and writes the large record.
    const changes = Array.from({ length: 200 }, (_, at) => ({
      op: "update",
      collection: "things",
      id,
      record: { n: at + 1 },
    }));
    await fails(sdk.RequestError, () => client.write(changes), "write_too_large");
    assert.equal(await count(client, "n = 0"), 1);
    await client.write(changes.slice(0, 2));
    assert.equal(await count(client, "n = 2"), 1);
  });
}

test("a number in json comes back as the same number", async (t) => {
  const client = clientFor(t, await start(t));
  const value = { n: [2 ** 53 - 1, 0.1, 1.5e300, 5e-324, "1.0"] };
  await client.write([insert({ j: value })]);
  const { rows } = await client.query("things | select j");
  assert.deepEqual({ ...rows[0][0] }, value);
});

test("a deep value comes back in each answer", async (t) => {
  const server = await start(t);
  const client = clientFor(t, server);
  // The deepest value that this server saves. Only a fixed text in a rule can be so deep.
  const text = "[".repeat(64) + "]".repeat(64);
  const triggers = [{ name: "deep", rule: `on insert do insert things { n: 1, j: "${text}" }` }];
  const fields = COLLECTION.fields.slice(0, 1);
  const source = { op: "create_collection", collection: "source", fields };
  await client.write([{ op: "keep_history", days: 30 }, source]);
  await server.writeSigned([{ op: "set_triggers", collection: "source", triggers }]);
  const added = { op: "insert", collection: "source", record: { n: 1 } };
  const { change } = await client.write([added]);
  const same = (value) => assert.equal(JSON.stringify(value), text);
  same((await client.query("things | select j")).rows[0][0]);
  const tried = await client.dryRun([{ op: "delete", collection: "things", id: 1 }]);
  same(tried.records[0].before.j);
  same((await client.history({ collection: "things", id: 1 })).entries[0].after.j);
  const { entries } = await client.history({ change });
  same(entries.find(({ collection }) => collection === "things").after.j);
  await client.edit("things", 1, ["n"], () => ({ n: 2 }));
  assert.equal(await count(client, "n = 2"), 1);
});

const INFO = answer({ name: "honkdb", idempotency: { seconds: 3600 } });
const RECORD = answer(result([["1", "1"]], ["int", "int"], ["id", "n"]));
const HEAD = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n";
const many = (value, size) => answer({ x: Array(size).fill(value) });
const BYTES = /bytes for this client \(limit 17,825,792\)\. Ask for fewer rows, fields or entries$/;
// With `maxValues: 1000`. The second one has fewer commas than that.
const LARGE = {
  values: [/values .*limit 1,000\)\. .*rows, fields or entries.*maxValues/, many(0, 1001)],
  lists: [/lists and objects .*limit 250\)\. .*maxValues/, many([], 251)],
  bytes: [BYTES, Buffer.from(`${HEAD}Content-Length: 17825793\r\n\r\n`)],
  "bytes in parts": [
    BYTES,
    Buffer.concat([
      Buffer.from(`${HEAD}Transfer-Encoding: chunked\r\n\r\n1100001\r\n`),
      Buffer.alloc(17825793, " "),
    ]),
  ],
};
const edit = (client) => client.edit("things", 1, ["n"], () => ({ n: 2 }));

for (const [name, [text, sent]] of Object.entries(LARGE)) {
  test(`too many ${name} in the answer to a read`, async (t) => {
    const server = await falseServer(t, sent);
    const client = clientFor(t, server, { maxValues: 1000 });
    const calls = [() => client.query("things"), () => client.history(), () => edit(client)];
    for (const call of calls) {
      const error = await fails(sdk.ProtocolError, call, "answer_too_large");
      assert.match(error.message, text);
    }
    assert.equal(server.requests.length, calls.length);
  });

  for (const writeKeys of [false, true]) {
    test(`too many ${name} in the answer to a write, writeKeys: ${writeKeys}`, async (t) => {
      const server = await falseServer(t, (request) => {
        if (request.startsWith("GET /v1/info ")) return INFO;
        return request.startsWith("POST /v1/query ") ? RECORD : sent;
      });
      const client = clientFor(t, server, { maxValues: 1000, writeKeys });
      const calls = [() => client.write(WRITE), () => edit(client)];
      for (const call of calls) {
        const error = await fails(sdk.UnknownOutcomeError, call, "unknown_outcome");
        assert.equal(error.reason, "answer_too_large");
      }
      const writes = server.requests.filter((one) => one.startsWith("POST /v1/write "));
      assert.equal(writes.length, calls.length);
    });
  }
}

test("a file that is too large", async (t) => {
  const server = await falseServer(t, Buffer.from(`${HEAD}Content-Length: 26214401\r\n\r\n`));
  const load = () => clientFor(t, server).downloadFile("a", 1, "f");
  const error = await fails(sdk.ProtocolError, load, "answer_too_large");
  assert.match(error.message, /bytes for this client \(limit 26,214,400\)$/);
});

test("an answer can have 131 levels", async (t) => {
  // Three levels are around the value.
  const texts = [
    "[".repeat(128) + "]".repeat(128),
    `${'{"a":'.repeat(127)}{"b":1,"b":2}${"}".repeat(127)}`,
    `${'[{"a":'.repeat(64)}1${"}]".repeat(64)}`,
  ];
  const body = (text) =>
    answer(Buffer.from(JSON.stringify(result([["VALUE"]], ["json"])).replace('"VALUE"', text)));
  for (const text of texts) {
    const good = clientFor(t, await falseServer(t, body(text)));
    const [[value]] = (await good.query("things")).rows;
    assert.equal(JSON.stringify(value), JSON.stringify(JSON.parse(text)));
    const deeper = clientFor(t, await falseServer(t, body(`[${text}]`)));
    const error = await fails(sdk.ProtocolError, () => deeper.query("things"), "invalid_answer");
    assert.match(error.message, /more than 131 levels/);
  }
});

test("the limit of the server keeps its code", async (t) => {
  const refused = answer({ error: { code: "result_too_large", message: "x" } }, 422);
  const client = clientFor(t, await falseServer(t, refused), {}, MARKER);
  const error = await fails(sdk.RequestError, () => client.query("things"), "result_too_large");
  assert.equal(error.status, 422);
});
