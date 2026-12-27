// The client against a real server.

import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";

import * as sdk from "../src/index.js";
import { clientFor, fails, pause, realServer, shown } from "./support.js";

const COLLECTION = {
  op: "create_collection",
  collection: "things",
  fields: [
    { name: "n", type: "int" },
    { name: "d", type: "decimal" },
    { name: "f", type: "float" },
    { name: "j", type: "json" },
    { name: "s", type: "string" },
    { name: "m", type: "money EUR" },
    { name: "at", type: "timestamp" },
    { name: "scan", type: "file" },
  ],
};
const HOSTILE = [
  "\"; drop | things # ' \\",
  '" or true or s = "',
  "line\r\nHost: other\r\n\r\n",
  "\x00\x01\x7f\x85\u2028\u202e",
  "é 😀 \u{10ffff} ﷽",
  "__proto__",
];
const insert = (record) => ({ op: "insert", collection: "things", record });

async function start(t) {
  const server = await realServer(t);
  const client = clientFor(t, server);
  await client.write([COLLECTION]);
  return { server, client };
}

test("hostile text is only a value, in a write and in params", async (t) => {
  const { client } = await start(t);
  const { insertedIds } = await client.write(HOSTILE.map((s) => insert({ s, n: 7, f: 1.5 })));
  assert.equal(insertedIds.length, HOSTILE.length);
  for (const s of HOSTILE) {
    assert.deepEqual((await client.query("things | where s = $s | select s", { s })).rows, [[s]]);
  }
  const conditions = [
    ["n = $v", 7],
    ["n < $v", 2n ** 53n + 1n],
    ["f = $v", 1.5],
    ["s in $v", HOSTILE],
    ["id in $v", insertedIds],
  ];
  for (const [text, v] of conditions) {
    const { rows } = await client.query(`things | where ${text} | select id`, { v });
    assert.equal(rows.length, HOSTILE.length, text);
  }
});

test("values come back without a loss", async (t) => {
  const { client } = await start(t);
  const record = {
    n: 2n ** 63n - 1n,
    d: "123456789012345678.123456789",
    f: 1e300,
    j: JSON.parse('{"__proto__":{"a":1.5}}'),
    m: "19.90",
    at: new Date("2026-01-02T03:04:05.123Z"),
  };
  const [id] = (await client.write([insert(record)])).insertedIds;
  const query = "things | where id = $id | select n, d, f, j, m, at";
  const [[n, d, f, j, m, at]] = (await client.query(query, { id })).rows;
  assert.deepEqual([n, d, f, m], [record.n, record.d, record.f, record.m]);
  assert.equal(at, "2026-01-02T03:04:05.123Z");
  assert.equal(JSON.stringify(j), '{"__proto__":{"a":1.5}}');
});

test("files keep their bytes and names", async (t) => {
  const { server, client } = await start(t);
  const content = Buffer.alloc(1_280_000, Buffer.from(Array.from({ length: 256 }, (_, at) => at)));
  const [id] = (await client.write([insert({ s: "file" })])).insertedIds;
  for (const name of ["März & 1+1 #?.pdf", "100%25.txt", "a;b=c.txt"]) {
    await client.uploadFile("things", id, "scan", { name, content });
    const got = await client.downloadFile("things", id, "scan");
    assert.equal(got.name, name);
    assert.ok(content.equals(got.content));
  }
  const to = join(server.folder, "copy");
  const download = () => client.downloadFile("things", id, "scan", { to });
  await download();
  assert.ok(content.equals(readFileSync(to)));
  assert.equal(statSync(to).mode & 0o777, 0o600);
  await fails(sdk.ConfigError, download, "file_exists");
});

test("dry run, history and pages", async (t) => {
  const { client } = await start(t);
  const [id] = (await client.write([insert({ s: "a" })])).insertedIds;
  const change = { op: "update", collection: "things", id, record: { s: "b" } };
  const tried = await client.dryRun([change]);
  assert.equal(tried.records[0].after.s, "b");
  const saved = await client.write([change], { reason: "a unique reason" });
  const [newest] = (await client.history({ limit: 1 })).entries;
  assert.deepEqual([newest.reason, newest.change], ["a unique reason", saved.change]);
  assert.equal((await client.history({ collection: "things", id })).entries.length, 2);
  assert.equal((await client.history({ change: saved.change })).entries.length, 1);
  const numbers = [];
  for await (const entry of client.iterateHistory({ pageSize: 2 })) numbers.push(entry.change);
  assert.deepEqual(numbers, [...new Set(numbers)].sort((a, b) => b - a));
  assert.equal(numbers[0], saved.change);
});

test("errors have no data in their text", async (t) => {
  const { server, client } = await start(t);
  const wrong = clientFor(t, server, {}, `hnk_${"0".repeat(64)}`);
  assert.equal((await fails(sdk.AuthError, () => wrong.query("things"))).status, 401);
  assert.ok((await wrong.health()) && (await wrong.ready()));
  const error = await fails(sdk.RequestError, () => client.write([insert({ n: "PRIVATE" })]));
  assert.ok(!shown(error).includes("PRIVATE"));
  const reader = clientFor(t, server, {}, await server.addToken("reader", "read"));
  assert.equal((await fails(sdk.AuthError, () => reader.write([insert({ n: 1 })]))).status, 403);
  assert.equal((await fails(sdk.RequestError, () => client.backup())).status, 409);
});

test("one connection serves all operations", async (t) => {
  const { server } = await start(t);
  let connections = 0;
  // The way through this test counts the connections.
  const counter = createServer((socket) => {
    connections += 1;
    const inner = connect(server.port, "127.0.0.1");
    socket.on("error", () => {}).on("close", () => inner.destroy());
    inner.on("error", () => {}).on("close", () => socket.destroy());
    socket.pipe(inner).pipe(socket);
  });
  await new Promise((resolve) => counter.listen(0, "127.0.0.1", resolve));
  t.after(() => counter.close());
  const client = clientFor(t, `http://127.0.0.1:${counter.address().port}`, {}, server.token);
  const [id] = (await client.write([insert({ s: "a" })])).insertedIds;
  const file = { name: "a.txt", content: Buffer.from("a") };
  const calls = {
    query: () => client.query("things | select s"),
    "wrong query": () => fails(sdk.RequestError, () => client.query("things |")),
    dryRun: () => client.dryRun([insert({ s: "b" })]),
    history: () => client.history(),
    upload: () => client.uploadFile("things", id, "scan", file),
    download: () => client.downloadFile("things", id, "scan"),
    describe: () => client.describe(),
    info: () => client.info(),
    health: () => client.health(),
    ready: () => client.ready(),
  };
  for (const [name, call] of Object.entries(calls)) {
    await call();
    assert.equal(connections, 1, name);
  }
});

test("a write after a pause uses a new connection", async (t) => {
  const { client } = await start(t);
  await client.query("things");
  // The server closes after 10 s.
  await pause(10_500);
  await client.write([insert({ n: 1 })]);
});

test("many callers get their own answers", async (t) => {
  const { server } = await start(t);
  const client = clientFor(t, server, { maxConnections: 4 });
  const work = async (n) => {
    const [id] = (await client.write([insert({ n })])).insertedIds;
    return (await client.query("things | where id = $id | select n", { id })).rows[0][0];
  };
  const numbers = Array.from({ length: 200 }, (_, at) => at);
  assert.deepEqual(await Promise.all(numbers.map(work)), numbers);
  assert.match(await client.describe(), /things/);
  const few = await client.query("things", undefined, { maxRows: 1 });
  assert.equal(few.stats.truncated, true);
});
