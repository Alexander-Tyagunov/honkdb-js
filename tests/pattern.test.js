// The question about a pattern, with false servers and with a real one.

import assert from "node:assert/strict";
import test from "node:test";
import { inspect } from "node:util";

import * as sdk from "../src/index.js";
import {
  answer,
  clientFor,
  fails,
  falseServer,
  MARKER,
  realServer,
  shown,
} from "./support.js";

const PART = { start: 0, end: 6, level: 0, text: "a digit" };
const EXAMPLE = { id: "9007199254740993", value: "x", cut: true, fits: false };
const COLUMN = { fits: 3, breaks: 1, empty: 2, examples: [EXAMPLE], condition: "a matches b" };
const BODY = { parts: [PART], values: [] };
const PLACE = { collection: "orders", field: "status" };
const FITS = { fits: true };

const without = (source, name) =>
  Object.fromEntries(Object.entries(source).filter(([key]) => key !== name));
const plain = (value) => JSON.parse(JSON.stringify(value));

test("the requests and the answer", async (t) => {
  const values = [FITS, { fits: false, stops_at: 0 }, { fits: false, new: MARKER }];
  const body = { ...BODY, values, column: { ...COLUMN, new: 1 }, more: MARKER };
  const server = await falseServer(t, (request) =>
    answer(request.includes("column") ? body : BODY),
  );
  const client = clientFor(t, server);
  const short = await client.tryPattern("a");
  const long = await client.tryPattern("a", { values: ["b", "", "é"], ...PLACE });
  const sent = server.requests.map((request) => JSON.parse(request.split("\r\n\r\n")[1]));
  assert.deepEqual([sent[0], sent[1].column], [{ pattern: "a", values: [] }, PLACE]);
  assert.equal(sent[1].values.length, 3);
  assert.ok(server.requests.every((request) => request.startsWith("POST /v1/pattern ")));
  assert.deepEqual(plain(short), {
    parts: [{ ...PART, other: {} }],
    values: [],
    column: null,
    other: {},
  });
  assert.deepEqual(plain(long.values), [
    { fits: true, stopsAt: null, other: {} },
    { fits: false, stopsAt: 0, other: {} },
    { fits: false, stopsAt: null, other: { new: MARKER } },
  ]);
  const { examples, ...column } = long.column;
  const numbers = { fits: 3, breaks: 1, empty: 2, condition: "a matches b" };
  assert.deepEqual(plain(column), { ...numbers, other: { new: 1 } });
  assert.equal(examples[0].id, 9007199254740993n);
  assert.deepEqual([examples[0].value, examples[0].cut, examples[0].stopsAt], ["x", true, null]);
});

test("a value that got lost is not sent", async (t) => {
  const server = await falseServer(t, answer(BODY));
  const client = clientFor(t, server);
  for (const pattern of [undefined, null, 1, ["a"], "\ud800"]) {
    await fails(sdk.ConfigError, () => client.tryPattern(pattern));
  }
  for (const values of [null, "abc", 1, { a: 1 }, [null], [1], Array(1), ["\ud800"]]) {
    await fails(sdk.ConfigError, () => client.tryPattern("a", { values }));
  }
  const wrong = [{ collection: "a" }, { field: "a" }];
  for (const value of [undefined, null, "", " ", 1, ["a"]]) {
    wrong.push({ collection: value }, { field: value }, { collection: value, field: value });
    wrong.push({ ...PLACE, collection: value }, { ...PLACE, field: value });
  }
  for (const place of wrong) {
    await fails(sdk.ConfigError, () => client.tryPattern("a", { values: ["b"], ...place }));
  }
  assert.equal(server.requests.length, 0);
});

test("a wrong answer about a pattern", async (t) => {
  const good = { parts: [PART], values: [FITS], column: COLUMN };
  const bodies = Object.keys(good).map((name) => without(good, name));
  for (const values of [[], [FITS, FITS], [{ ...FITS, stops_at: 0 }]]) {
    bodies.push({ ...good, values });
  }
  for (const stop of [-1, null, "1", 1.5]) {
    bodies.push({ ...good, values: [{ fits: false, stops_at: stop }] });
  }
  const changed = (source, name) => [without(source, name), { ...source, [name]: -1 }];
  for (const name of Object.keys(PART)) {
    for (const part of changed(PART, name)) bodies.push({ ...good, parts: [part] });
  }
  for (const name of Object.keys(COLUMN)) {
    for (const column of changed(COLUMN, name)) bodies.push({ ...good, column });
  }
  for (const name of Object.keys(EXAMPLE)) {
    for (const one of changed(EXAMPLE, name)) {
      bodies.push({ ...good, column: { ...COLUMN, examples: [one] } });
    }
  }
  bodies.push({ ...good, column: null });
  let body = good;
  const client = clientFor(t, await falseServer(t, () => answer(body)));
  await client.tryPattern("a", { values: ["b"], ...PLACE });
  // Nobody asked for a field, so the answer is one to another question.
  await fails(sdk.ProtocolError, () => client.tryPattern("a", { values: ["b"] }));
  for (body of bodies) {
    await fails(sdk.ProtocolError, () => client.tryPattern("a", { values: ["b"], ...PLACE }));
  }
});

test("no value of a pattern is in a log", async (t) => {
  const secret = "PRIVATE-TEXT";
  const column = { ...COLUMN, condition: secret, examples: [{ ...EXAMPLE, value: secret }] };
  const body = { parts: [{ ...PART, text: secret }], values: [FITS], column };
  let reply = answer(body);
  const client = clientFor(t, await falseServer(t, () => reply), { retries: 0 });
  const found = await client.tryPattern(secret, { values: [secret], ...PLACE });
  assert.equal(found.column.examples[0].value, secret);
  for (const value of [found, found.parts, found.column, found.column.examples]) {
    assert.ok(!inspect(value, { depth: 9 }).includes(secret));
  }
  const refusal = answer({ error: { code: "invalid_query", message: secret } }, 400);
  for (reply of [refusal, answer({ ...body, values: [secret] }), null]) {
    for (const more of [{}, { collection: secret }, { collection: secret, field: secret }]) {
      const call = () => client.tryPattern(secret, { values: [secret], ...more });
      assert.ok(!shown(await fails(sdk.LobsterError, call)).includes(secret));
    }
  }
});

test("a pattern on a real server", async (t) => {
  const server = await realServer(t, { content: "demo" });
  const token = await server.addToken("reader", "read");
  const client = clientFor(t, { url: server.url, token });
  const tried = await client.tryPattern("é[0-9]+", { values: ["é1", "é", "é1x"] });
  assert.deepEqual(
    tried.values.map(({ fits, stopsAt }) => [fits, stopsAt]),
    [
      [true, null],
      [false, null],
      [false, 3],
    ],
  );
  const { rows } = await client.query("customers | select id, name", {}, { maxRows: 9000 });
  const { column } = await client.tryPattern("x", { collection: "customers", field: "name" });
  assert.deepEqual([column.fits, column.breaks + column.empty], [0, rows.length]);
  assert.deepEqual([column.examples[0].id, column.examples[0].value], [...rows[0]]);
  await fails(sdk.RequestError, () => client.tryPattern("a(b"), "invalid_query");
  await fails(sdk.RequestError, () => client.tryPattern("(a{1000}){1000}"), "invalid_input");
});
