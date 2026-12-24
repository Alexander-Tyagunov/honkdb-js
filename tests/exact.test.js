// Whole numbers and amounts, against a real server: from each answer, and back as params.

import assert from "node:assert/strict";
import test from "node:test";

import * as sdk from "../src/index.js";
import { clientFor, fails, realServer } from "./support.js";

const TYPES = {
  n: "int",
  link: "link things",
  d: "decimal",
  euro: "money EUR",
  yen: "money JPY",
  dinar: "money KWD",
};
const AMOUNTS = {
  d: [
    "0",
    "-0.5",
    "0.1",
    "0.000000001",
    "-0.000000001",
    "9007199254740993",
    "9007199254740992.000000001",
    "12345678901234567890123456789.123456789",
    "-12345678901234567890123456789.123456789",
  ],
  euro: ["0.00", "0.10", "-0.01", "24.50", "90071992547409.93", "9007199254740993.01"],
  yen: ["0", "-1", "1200", "9007199254740993"],
  dinar: ["0.000", "0.100", "-0.001", "24.500", "9007199254740.993", "9007199254740993.001"],
};
const INTS = [
  0,
  -1,
  2 ** 53 - 1,
  1 - 2 ** 53,
  2n ** 53n,
  2n ** 53n + 1n,
  -(2n ** 53n) - 1n,
  2n ** 63n - 1n,
  -(2n ** 63n),
];
// The largest id is that of a record, so a link can have it.
const LINKS = [1, 2 ** 53 - 1, 2n ** 53n + 1n];

const values = Object.entries({ n: INTS, link: LINKS, ...AMOUNTS }).flatMap(([name, all]) =>
  all.map((value) => [name, value]),
);

async function start(t) {
  const client = clientFor(t, await realServer(t));
  const fields = Object.entries(TYPES).map(([name, type]) => ({ name, type }));
  await client.write([
    { op: "keep_history", days: 30 },
    { op: "create_collection", collection: "things", fields },
    ...LINKS.map((id) => ({ op: "insert", collection: "things", record: { id } })),
  ]);
  return client;
}

test("each number is exact in each answer, and back as a param", async (t) => {
  const client = await start(t);
  for (const [name, value] of values) {
    const shown = `${name} ${value}`;
    const type = TYPES[name];
    const same = (got) => assert.deepEqual(got, value, shown);
    const change = { op: "insert", collection: "things", record: { [name]: value } };

    const tried = await client.dryRun([change]);
    same(tried.records[0].after[name]);
    assert.equal(tried.types.things[name], type, shown);

    const saved = await client.write([change]);
    const [id] = saved.insertedIds;
    const byRecord = await client.history({ collection: "things", id });
    same(byRecord.entries[0].after[name]);
    const byChange = await client.history({ change: saved.change });
    same(byChange.entries[0].after[name]);
    assert.deepEqual(byChange.entries[0].id, id, shown);

    const read = await client.query(`things | where id = $id | select ${name}`, { id });
    same(read.rows[0][0]);
    assert.deepEqual(read.types, [type], shown);

    // The value and the type of the answer go back unchanged, alone and in a list.
    const param = new sdk.Param(read.types[0], read.rows[0][0]);
    for (const [test, v] of [["= $v", param], ["in $v", [param]]]) {
      const query = `things | where ${name} ${test} | select id, ${name}`;
      const found = await client.query(query, { v });
      assert.ok(found.rows.some((row) => row[0] === id), shown);
      for (const row of found.rows) same(row[1]);
    }
  }
});

test("a result of a calculation is exact", async (t) => {
  const client = await start(t);
  const record = { n: 2n ** 53n, d: "0.1", euro: "90071992547409.93" };
  const change = { op: "insert", collection: "things", record };
  await client.write([change, change, change]);
  const got = await client.query("things | agg sum(n), sum(d), sum(euro), count()");
  assert.deepEqual(got.rows, [[3n * 2n ** 53n, "0.3", "270215977642229.79", 6]]);
});

test("each number is exact as a default", async (t) => {
  const client = await start(t);
  // A link has no default.
  const all = values.filter(([name]) => name !== "link");
  const fields = all.map(([name, value], at) => ({
    name: `f${at}`,
    type: TYPES[name],
    default: value,
  }));
  await client.write([{ op: "create_collection", collection: "ready", fields }]);
  const saved = await client.write([{ op: "insert", collection: "ready", record: {} }]);
  assert.equal(saved.defaults[0].id, saved.insertedIds[0]);
  all.forEach(([name, value], at) => {
    assert.deepEqual(saved.defaults[0].record[`f${at}`], value, `${name} ${value}`);
    assert.equal(saved.types.ready[`f${at}`], TYPES[name]);
  });
});

test("the id of a record is exact, and an amount as a number is refused", async (t) => {
  const client = await start(t);
  const id = 2n ** 53n + 3n;
  const record = { id, n: 1 };
  const { insertedIds } = await client.write([{ op: "insert", collection: "things", record }]);
  assert.deepEqual(insertedIds, [id]);
  assert.deepEqual((await client.query("things | where n = 1 | select id")).rows, [[id]]);
  const change = { op: "update", collection: "things", id, record: { n: 2 } };
  assert.equal((await client.dryRun([change])).records[0].id, id);
  await client.write([change]);
  assert.equal((await client.history({ collection: "things", id })).entries.length, 2);
  for (const name of ["d", "euro"]) {
    const wrong = { op: "insert", collection: "things", record: { [name]: 24.5 } };
    await fails(sdk.RequestError, () => client.write([wrong]), "invalid_value");
  }
});
