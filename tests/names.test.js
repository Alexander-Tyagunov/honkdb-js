// Names in the objects of an answer: each one only once, and only in the exact form.

import assert from "node:assert/strict";
import test from "node:test";

import * as sdk from "../src/index.js";
import { problemOf } from "../src/json.js";
import { answer, chanceOf, clientFor, fails, falseServer, WRITE } from "./support.js";

const ROUNDS = Number(process.env.LOBSTER_ROUNDS ?? 20_000);
const write = (client) => client.write(WRITE);
const query = (client) => client.query("things");

/** Gives a client whose server sends this text. */
async function clientOf(t, text, status = 200) {
  const server = await falseServer(t, answer(Buffer.from(text), status));
  return [clientFor(t, server, { retries: 2 }), server];
}

test("SDK-10: a repeated name in an error is never an outcome", async (t) => {
  const repeats = [
    '{"error":{"code":"in_progress","code":"not_unique","message":"x"}}',
    '{"error":{"code":"in_progress","\\u0063ode":"not_unique","message":"x"}}',
    '{"error":{"code":"in_progress","message":"x"},"error":{"code":"not_unique","message":"x"}}',
    '{"error":{"code":"not_unique","message":"x","more":[{"a":1,"a":1}]}}',
    '{"error":{"code":"not_unique","message":"x"},"é":1,"\\u00e9":1}',
  ];
  for (const text of repeats) {
    for (const status of [400, 409, 503, 507]) {
      const [client, server] = await clientOf(t, text, status);
      const error = await fails(sdk.UnknownOutcomeError, () => write(client));
      assert.equal(error.detail, "repeated_name");
      await fails(sdk.ProtocolError, () => query(client), "repeated_name");
      // Each operation was sent one time.
      assert.equal(server.requests.length, 2);
    }
  }
  const good = '{"error":{"code":"not_unique","message":"code","more":[{"a":1},{"a":1}]}}';
  const [client] = await clientOf(t, good, 409);
  await fails(sdk.RequestError, () => write(client), "not_unique");
});

test("SDK-10: a repeated name in an answer is an error", async (t) => {
  const saved = '"inserted_ids":["1"]';
  const writes = [
    `{"committed":false,"committed":true,${saved}}`,
    `{"committed":true,${saved},"types":{},"types":{}}`,
    `{"committed":true,${saved},"types":{"a":{"n":"int","n":"string"}}}`,
    `{"committed":true,${saved},"defaults":[{"collection":"a","id":"1","id":"2","record":{}}]}`,
    `{"committed":true,${saved},"triggers":[{"a":1,"a":2}]}`,
    `{"committed":true,${saved},"new":{"a":[[{"b":1,"b":2}]]}}`,
  ];
  for (const text of writes) {
    const [client] = await clientOf(t, text);
    const error = await fails(sdk.UnknownOutcomeError, () => write(client));
    assert.equal(error.detail, "repeated_name", text);
  }
  const [client] = await clientOf(t, `{"committed":true,${saved},"new":{"a":[{"b":1},{"b":2}]}}`);
  assert.deepEqual((await write(client)).insertedIds, [1]);

  const stats = '"stats":{"rows":1,"truncated":false}';
  const queries = [
    `{"columns":["a"],"types":["int"],"types":["string"],"rows":[["1"]],${stats}}`,
    `{"columns":["a"],"columns":["b"],"types":["int"],"rows":[["1"]],${stats}}`,
    `{"columns":["a"],"types":["int"],"rows":[["1"]],"rows":[["2"]],${stats}}`,
    '{"columns":[],"types":[],"rows":[],"stats":{"rows":0,"truncated":true,"truncated":false}}',
    // Only the type json is free, and only in its own column.
    `{"columns":["a"],"types":["file"],"rows":[[{"size":1,"size":2}]],${stats}}`,
    `{"columns":["a","b"],"types":["json","file"],"rows":[[1,{"size":1,"size":2}]],${stats}}`,
    `{"columns":["a"],"types":["json"],"rows":[],"other":[[{"a":1,"a":2}]],${stats}}`,
  ];
  for (const text of queries) {
    const [client] = await clientOf(t, text);
    await fails(sdk.ProtocolError, () => query(client), "repeated_name");
  }
});

test("SDK-10: a name in another case is an unknown one", async (t) => {
  const errors = [
    '{"error":{"code":"in_progress","Code":"not_unique","message":"x"}}',
    '{"error":{"Code":"not_unique","message":"x"}}',
    '{"Error":{"code":"not_unique","message":"x"}}',
  ];
  for (const text of errors) {
    const [client] = await clientOf(t, text, 409);
    await fails(sdk.UnknownOutcomeError, () => write(client));
  }
  for (const start of ['"committed":false,"Committed":true', '"Committed":true']) {
    const [client] = await clientOf(t, `{${start},"inserted_ids":[]}`);
    await fails(sdk.UnknownOutcomeError, () => write(client));
  }
  const more = '"Types":["string"],"Columns":["b"],"Rows":[],"stats":{"rows":1,"truncated":false}';
  const [client] = await clientOf(t, `{"columns":["a"],"types":["int"],"rows":[["1"]],${more}}`);
  const got = await query(client);
  assert.deepEqual([got.columns, got.types, got.rows], [["a"], ["int"], [[1]]]);
});

test("a value of the type json can have a repeated name", async (t) => {
  const value = '{"a":1,"a":{"b":[{"c":1,"c":2}]}}';
  const last = '{"a":{"b":[{"c":2}]}}';
  const stats = '"stats":{"rows":1,"truncated":false}';
  const [client] = await clientOf(
    t,
    `{"columns":["n","j"],"types":["int","json"],"rows":[["1",${value}]],${stats}}`,
  );
  assert.equal(JSON.stringify((await query(client)).rows), `[[1,${last}]]`);

  const types = '"types":{"a":{"j":"json","f":"file"},"b":{}}';
  const entry = (collection, name) =>
    `[{"collection":"${collection}","id":"1","before":null,"after":{"${name}":${value}}}]`;
  const tried = (records) =>
    `{"committed":false,"dry_run":true,${types},"records":${records},"more":0}`;
  const dryRun = (one) => one.dryRun(WRITE);
  const [good] = await clientOf(t, tried(entry("a", "j")));
  assert.equal(JSON.stringify((await dryRun(good)).records[0].after), `{"j":${last}}`);
  for (const records of [entry("a", "f"), entry("b", "j"), entry("c", "j")]) {
    const [bad] = await clientOf(t, tried(records));
    await fails(sdk.ProtocolError, () => dryRun(bad), "repeated_name");
  }

  // The history of one record does not repeat the name of the collection.
  const states = `{${types},"states":[{"change":1,"record":{"j":${value}}}],"more":0}`;
  const [record] = await clientOf(t, states);
  const page = await record.history({ collection: "a", id: 1 });
  assert.equal(JSON.stringify(page.entries[0].record), `{"j":${last}}`);
  const [other] = await clientOf(t, states);
  await fails(sdk.ProtocolError, () => other.history({ collection: "b", id: 1 }), "repeated_name");
});

test("the search finds the place of each repeated name", () => {
  const { next, pick } = chanceOf(7);
  const names = ["a", "b", "é", 'q"', "\\", "{", "__proto__"];
  let count = 0;
  for (let round = 0; round < ROUNDS; round += 1) {
    const places = [];
    const make = (level, place) => {
      const kind = level ? next(3) : 0;
      if (kind === 0) return pick(["1", '"a"', '"{\\"a\\":1,"', "null", "[]", "{}"]);
      const size = next(4);
      const parts = [];
      const seen = [];
      for (let at = 0; at < size; at += 1) {
        const name = pick(names);
        const value = make(level - 1, [...place, kind === 1 ? at : name]);
        const code = name.charCodeAt(0).toString(16).padStart(4, "0");
        const escaped = `"\\u${code}${JSON.stringify(name.slice(1)).slice(1)}`;
        const text = next(2) ? JSON.stringify(name) : escaped;
        parts.push(kind === 1 ? value : `${text} : ${value}`);
        if (kind === 2 && seen.includes(name)) places.push(JSON.stringify(place.slice(0, 5)));
        seen.push(name);
      }
      return kind === 1 ? `[${parts.join(" ,")}]` : `{${parts.join(", ")}}`;
    };
    const text = make(6, []);
    const found = [];
    assert.equal(problemOf(Buffer.from(text), 1e6, found), null);
    const got = found.map((place) => JSON.stringify(place));
    assert.deepEqual(got.sort(), places.sort(), text);
    count += places.length;
  }
  assert.ok(count > ROUNDS / 10);
});
