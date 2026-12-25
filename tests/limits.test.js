// The limits of a real server for a write, and numbers in a `json` field.

import assert from "node:assert/strict";
import test from "node:test";

import * as sdk from "../src/index.js";
import { clientFor, fails, realServer } from "./support.js";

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
