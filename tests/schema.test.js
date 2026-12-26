// The schema: its members, what is private, and the three states of the history.

import assert from "node:assert/strict";
import test from "node:test";
import { inspect } from "node:util";

import * as sdk from "../src/index.js";
import { answer, clientFor, fails, falseServer, realServer } from "./support.js";

const FIELD = { name: "status", type: "choice", indexed: true, required: true, unique: false };
const MORE = { choices: ["draft", "sent"], default: "draft", default_expression: "x()", auto: "a" };
const COLLECTION = {
  name: "bills",
  access: "write",
  is_filtered: false,
  count: 1200,
  fields: [{ ...FIELD, ...MORE }, FIELD],
  computed: [{ name: "overdue", type: "bool", expression: 'status = "sent"' }],
  checks: [{ condition: "total >= 0", message: "not negative" }, { condition: "x" }],
  unique_together: [["customer", "month"]],
};
const PLAIN = {
  name: "notes",
  access: "read",
  memory: true,
  is_filtered: true,
  count: null,
  fields: [],
  computed: [],
};
const SCHEMA = {
  version: "5f2c9a0e1b7d4c38",
  zone: "Europe/Berlin",
  history: { days: 90 },
  caller: { name: "website", role: "write", database_role: null, can_remember: true },
  collections: [COLLECTION, PLAIN],
};

async function ask(t, body) {
  const server = await falseServer(t, answer(body));
  const client = clientFor(t, server);
  try {
    return await client.schema();
  } finally {
    assert.ok(server.requests[0].startsWith("GET /v1/schema HTTP/1.1\r\n"));
    await client.close();
    server.close();
  }
}

function without(place, name) {
  const found = structuredClone(SCHEMA);
  let one = found;
  for (const at of place) one = one[at];
  delete one[name];
  return found;
}

test("all members of a schema", async (t) => {
  const found = await ask(t, SCHEMA);
  assert.deepEqual([found.version, found.zone], [SCHEMA.version, SCHEMA.zone]);
  const { name, role, databaseRole, canRemember } = found.caller;
  assert.deepEqual([name, role, databaseRole, canRemember], ["website", "write", null, true]);
  const [bills, notes] = found.collections;
  assert.deepEqual([bills.name, bills.access, bills.count], ["bills", "write", 1200]);
  assert.deepEqual([bills.memory, bills.isFiltered], [false, false]);
  const [first, second] = bills.fields;
  const { default_expression: defaultExpression, ...more } = MORE;
  assert.deepEqual({ ...first, other: 0 }, { ...FIELD, ...more, defaultExpression, other: 0 });
  const empty = { choices: [], default: null, defaultExpression: null, auto: null };
  assert.deepEqual({ ...second, other: 0 }, { ...FIELD, ...empty, other: 0 });
  assert.deepEqual([bills.computed[0].name, bills.computed[0].type], ["overdue", "bool"]);
  assert.deepEqual(bills.checks.map(({ message }) => message), ["not negative", null]);
  assert.deepEqual(bills.uniqueTogether, [["customer", "month"]]);
  assert.deepEqual([notes.memory, notes.isFiltered, notes.count], [true, true, null]);
  assert.deepEqual([notes.checks, notes.uniqueTogether], [[], []]);
});

test("the three states of the history", async (t) => {
  const cases = [
    [SCHEMA, true, 90],
    [{ ...SCHEMA, history: { days: null } }, true, null],
    [{ ...SCHEMA, history: null }, true, undefined],
    [without([], "history"), false, undefined],
  ];
  for (const [body, isTold, days] of cases) {
    const found = await ask(t, body);
    assert.deepEqual([found.isHistoryTold, found.history?.days], [isTold, days]);
    if (days === undefined) assert.equal(found.history, null);
  }
});

test("a missing member is an error", async (t) => {
  const bills = ["collections", 0];
  const needed = [
    [[], ["version", "zone", "caller", "collections"]],
    [["caller"], ["name", "role", "database_role"]],
    [["history"], ["days"]],
    [bills, ["name", "access", "is_filtered", "count", "fields", "computed"]],
    [[...bills, "fields", 0], Object.keys(FIELD)],
    [[...bills, "computed", 0], ["name", "type", "expression"]],
    [[...bills, "checks", 0], ["condition"]],
  ];
  for (const [place, names] of needed) {
    for (const name of names) {
      await fails(sdk.ProtocolError, () => ask(t, without(place, name)));
    }
  }
});

test("wrong and new members", async (t) => {
  const wrong = [
    { count: -1 },
    { count: true },
    { unique_together: [[1]] },
    { unique_together: ["a"] },
    { checks: null },
    { access: null },
    { memory: null },
  ];
  for (const change of wrong) {
    const collections = [{ ...COLLECTION, ...change }];
    await fails(sdk.ProtocolError, () => ask(t, { ...SCHEMA, collections }));
  }
  const found = await ask(t, { ...SCHEMA, later: 1, collections: [{ ...PLAIN, new: "a" }] });
  assert.deepEqual({ ...found.other }, { later: 1 });
  assert.deepEqual({ ...found.collections[0].other }, { new: "a" });
});

test("a default of the type json", async (t) => {
  const body = (more) =>
    Buffer.from(
      '{"version":"1","zone":"UTC","caller":{"name":"a","role":"read","database_role":null},' +
        '"collections":[{"name":"a","access":"read","is_filtered":false,"count":1,"computed":[],' +
        '"fields":[{"name":"j","type":"json","indexed":false,"required":false,"unique":false,' +
        `"default":{"a":1,"a":1.5}${more}}]}]}`,
    );
  const found = await ask(t, body(""));
  assert.deepEqual({ ...found.collections[0].fields[0].default }, { a: 1.5 });
  await fails(sdk.ProtocolError, () => ask(t, body(',"auto":"a","auto":"b"')), "repeated_name");
});

test("nothing private in the text of a schema", async (t) => {
  const found = await ask(t, SCHEMA);
  const [bills] = found.collections;
  const parts = [found, found.caller, ...found.collections, ...bills.fields];
  parts.push(...bills.computed, ...bills.checks);
  const text = parts.map((part) => inspect(part, { depth: 9 })).join("");
  const names = "bills status draft sent overdue total customer website".split(" ");
  for (const name of names) assert.ok(!text.includes(name), name);
});

test("the schema of a real server", async (t) => {
  const client = clientFor(t, await realServer(t, { content: "demo" }));
  const found = await client.schema();
  assert.deepEqual([found.caller.role, found.isHistoryTold], ["admin", true]);
  const names = found.collections.map(({ name }) => name);
  assert.ok(names.includes("customers") && names.includes("orders"));
  assert.deepEqual(await client.schema(), found);
  await client.write([{ op: "create_collection", collection: "more", fields: [] }]);
  assert.notEqual((await client.schema()).version, found.version);
});
