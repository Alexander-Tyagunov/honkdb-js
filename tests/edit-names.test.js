// The names in the query of `edit`: each one is read as this field, or it is refused.

import assert from "node:assert/strict";
import test from "node:test";

import * as sdk from "../src/index.js";
import { clientFor, fails, falseServer, realServer } from "./support.js";

const range = (first, last) => Array.from({ length: last - first + 1 }, (_, at) => first + at);
const textsOf = (codes) => codes.map((code) => String.fromCodePoint(code));
// Each control character and each white space of Unicode outside ASCII.
const SPACES = textsOf([
  ...range(0x80, 0xa0),
  0x1680,
  ...range(0x2000, 0x200a),
  ...[0x2028, 0x2029, 0x202f, 0x205f, 0x3000],
]);
// Their neighbours, and characters that look like a space or like nothing.
const OTHERS = textsOf([
  ...[0xa1, 0xad, 0x167f, 0x1681, 0x180e, 0x1fff, 0x200b, 0x200d, 0x2010, 0x2027, 0x202a],
  ...[0x202e, 0x2030, 0x205e, 0x2060, 0x2fff, 0x3001, 0xd7ff, 0xe000, 0xfeff, 0xff0c, 0x1f600],
]);
const SIGNS = textsOf(range(0, 127)).filter((one) => !/[A-Za-z0-9_]/.test(one));
// A field can have each of these names. Some are words of the language in another letter case.
// The last two look like such a word, but have a letter outside ASCII.
const FIELDS = [
  ..."a b customer ID Id And OR In IN Contains Starts_With Desc from select where as of".split(" "),
  ..."agg count take Total total _ _1 größe GRÖSSE 名前 x² İn nuſſ constructor".split(" "),
  ...["é".repeat(50), "a".repeat(100), "__proto__", "toString", "fal\u017fe", "\uff54rue"],
];
const COLLECTIONS = "Where As In Not True Null And ID größe fro\uff4d a \u017felect".split(" ");
const REFUSED = "not Not NOT true TRUE tRue false False null NULL".split(" ");
const never = () => assert.fail("the function must not run");

test("these names send nothing", async (t) => {
  const server = await falseServer(t, null);
  const client = clientFor(t, server);
  const forBoth = ["", "1a", "9", "a".repeat(101), "é".repeat(51), "a\ud800", "\udfff"];
  forBoth.push(null, 1, ["a"], undefined);
  for (const sign of [...SIGNS, ...SPACES]) forBoth.push(`a${sign}b`, `a${sign}`);
  const calls = [...forBoth, "id", ...REFUSED].map((name) => ["bills", ["n", name]]);
  for (const name of [...forBoth, "select", "Select", "from", "FROM"]) calls.push([name, ["n"]]);
  for (const [collection, fields] of calls) {
    await fails(sdk.ConfigError, () => client.edit(collection, 1, fields, never));
  }
  assert.equal(server.connections, 0);
});

async function start(t) {
  const client = clientFor(t, await realServer(t));
  /** Makes a collection, and one record with another text in each field. */
  const create = async (collection, names) => {
    const fields = names.map((name) => ({ name, type: "string" }));
    const record = Object.fromEntries(names.map((name) => [name, `old ${name}`]));
    await client.write([{ op: "create_collection", collection, fields }]);
    await client.write([{ op: "insert", collection, record }]);
  };
  // Without `select`, no name is in the query.
  const recordOf = async (collection) => {
    const { columns, rows } = await client.query(`${collection} | where id = 1`);
    return new Map(columns.map((name, at) => [name, rows[0][at]]));
  };
  return { client, create, recordOf };
}

test("each field is read and written exactly", async (t) => {
  const { client, create, recordOf } = await start(t);
  await create("things", FIELDS);
  const before = await recordOf("things");
  for (const name of FIELDS) {
    await client.edit("things", 1, [name], (one) => {
      assert.deepEqual(Object.entries(one), [[name, `old ${name}`]]);
      return Object.fromEntries([[name, "new"]]);
    });
    before.set(name, "new");
    assert.deepEqual(await recordOf("things"), before, name);
  }
  await client.edit("things", 1, FIELDS, (one) => {
    assert.deepEqual(Object.entries(one), FIELDS.map((name) => [name, "new"]));
  });
  assert.equal({}.polluted, undefined);
});

test("each collection is read and written exactly", async (t) => {
  const { client, create, recordOf } = await start(t);
  for (const name of COLLECTIONS) await create(name, ["s"]);
  for (const [at, name] of COLLECTIONS.entries()) {
    await client.edit(name, 1, ["s"], ({ s }) => ({ s: `${s}!` }));
    for (const [place, other] of COLLECTIONS.entries()) {
      assert.equal((await recordOf(other)).get("s"), place > at ? "old s" : "old s!", name);
    }
  }
});

test("the server refuses all other signs", async (t) => {
  const { client, create } = await start(t);
  await create("things", ["a", "b"]);
  for (const sign of OTHERS) {
    for (const name of [`a${sign}b`, `a${sign}`, `${sign}a`]) {
      await fails(sdk.RequestError, () => client.edit("things", 1, [name], never));
      await fails(sdk.RequestError, () => client.edit(name, 1, ["a"], never));
    }
  }
});
