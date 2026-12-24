// Answers and requests as in the HTTP API of LobsterDB. They need no real server.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import * as sdk from "../src/index.js";
import * as requests from "../src/requests.js";
import { PACKAGE } from "./programs.js";
import {
  answer,
  clientFor,
  fails,
  falseServer,
  REQUEST_ID,
  result,
  shown,
  WRITE,
} from "./support.js";

const { Param } = sdk;

test("values have the types of the contract", async (t) => {
  const columns = {
    int: ["9007199254740993", 9007199254740993n],
    "link customers": ["981", 981],
    decimal: ["1234567890123.123456789", "1234567890123.123456789"],
    "money EUR": ["24.50", "24.50"],
    float: [1.5, 1.5],
    bool: [true, true],
    string: ["7", "7"],
    timestamp: ["2026-12-24T04:33:42.5Z", "2026-12-24T04:33:42.5Z"],
    json: [
      [1.5, "2"],
      [1.5, "2"],
    ],
  };
  const values = Object.values(columns);
  const rows = [values.map(([sent]) => sent), values.map(() => null)];
  const body = { ...result(rows, Object.keys(columns)), a_new_member: 1 };
  const got = await clientFor(t, await falseServer(t, answer(body))).query("things");
  assert.deepEqual(got.rows, [values.map(([, value]) => value), values.map(() => null)]);
  // A token with a role of the database gets only two numbers.
  assert.deepEqual([got.stats.plan, got.stats.scanned, got.stats.elapsedUs], [null, null, null]);
  const wrong = {
    int: ["1.0", "x", " 1", "1_0", "9223372036854775808", "٣", true, 1.5, "", 2 ** 60],
    decimal: ["NaN", "Infinity", "1e5", "", " 1", "1_0", true, [], 1],
    "money EUR": ["24.50 EUR", {}],
    float: ["1.5", true, []],
  };
  for (const [type, list] of Object.entries(wrong)) {
    for (const value of list) {
      const server = await falseServer(t, answer(result([[value]], [type])));
      await fails(sdk.ProtocolError, () => clientFor(t, server).query("things"));
    }
  }
});

test("SDK-10: values go into params and never into the text", async (t) => {
  const server = await falseServer(t, answer(result([], [])));
  const client = clientFor(t, server);
  const params = {
    s: '" or true; $x',
    i: 7,
    big: 2n ** 53n + 1n,
    b: true,
    n: null,
    f: 1.5,
    at: new Date("2026-12-24T04:00:00Z"),
    d: new Param("decimal", "99.50"),
    price: new Param("money EUR", "12.50"),
    owner: new Param("link customers", 2n ** 53n + 1n),
    state: new Param("choice", "new"),
    float: new Param("float", 2),
    list: ["a", 1, new Param("decimal", "0.1")],
    empty: [],
  };
  await client.query("things | where a = $s", params, { maxRows: 5 });
  const text = server.requests[0].split("\r\n\r\n")[1];
  assert.ok(text.includes('"big":9007199254740993'));
  const sent = JSON.parse(text);
  assert.equal(sent.query, "things | where a = $s");
  assert.equal(sent.max_rows, 5);
  assert.deepEqual(sent.params, {
    s: '" or true; $x',
    i: 7,
    big: Number(2n ** 53n),
    b: true,
    n: null,
    f: { type: "float", value: 1.5 },
    at: { type: "timestamp", value: "2026-12-24T04:00:00.000Z" },
    d: { type: "decimal", value: "99.50" },
    price: { type: "money EUR", value: "12.50" },
    owner: { type: "link customers", value: "9007199254740993" },
    state: { type: "choice", value: "new" },
    float: { type: "float", value: 2 },
    list: ["a", 1, { type: "decimal", value: "0.1" }],
    empty: [],
  });
  const wrong = [
    { a: Number.NaN },
    { a: 2 ** 53 },
    { a: undefined },
    { a: { type: "int", value: "PRIVATE" } },
    { a: ["PRIVATE", ["PRIVATE"]] },
    { a: Buffer.from("PRIVATE") },
    { a: new Date(Number.NaN) },
    { $a: 1 },
    { "": 1 },
    ["PRIVATE"],
    new Map([["a", "PRIVATE"]]),
    "PRIVATE",
    null,
  ];
  const values = [
    ["decimal", 0.1],
    ["money EUR", 1.5],
    ["link customers", true],
    ["int", ["PRIVATE"]],
    ["bool", "PRIVATE"],
  ];
  // A wrong value of a Param can fail when it is made or when it is used.
  const calls = [
    ...wrong.map((one) => () => client.query("things", one)),
    ...values.map(([type, value]) => () => client.query("things", { a: new Param(type, value) })),
  ];
  for (const call of calls) {
    assert.ok(!shown(await fails(sdk.ConfigError, call)).includes("PRIVATE"));
  }
  assert.equal(server.requests.length, 1);
  for (const type of ["money", "link", "json", "file", "money eur", "x", 5, ["int"]]) {
    await fails(sdk.ConfigError, () => new Param(type, "1"));
  }
  assert.ok(!shown(new Param("string", "PRIVATE")).includes("PRIVATE"));
});

test("errors have the code of the server", async (t) => {
  const cases = [
    [400, "unknown_name", sdk.RequestError],
    [401, "unauthorized", sdk.AuthError],
    [403, "not_allowed", sdk.AuthError],
    [404, "record_not_found", sdk.RequestError],
    [408, "request_timeout", sdk.RequestTimeout],
    [409, "not_unique", sdk.RequestError],
    [413, "request_too_large", sdk.RequestError],
    [421, "wrong_host", sdk.RequestError],
    [422, "a_code_of_the_future", sdk.RequestError],
    [429, "rate_limited", sdk.BusyError],
    [503, "busy", sdk.BusyError],
    [507, "disk_full", sdk.ServerError],
  ];
  const wait = ["Retry-After: 0"];
  for (const [status, code, Kind] of cases) {
    const body = { error: { code, message: "PRIVATE", position: 2 } };
    const server = await falseServer(t, answer(body, status, wait));
    const client = clientFor(t, server, { retries: 1 });
    const error = await fails(Kind, () => client.write(WRITE), code);
    assert.deepEqual([error.status, error.requestId], [status, REQUEST_ID]);
    assert.equal(error.serverMessage().position, 2);
    assert.equal(server.requests.length, 1);
    await fails(Kind, () => client.query("things"), code);
    assert.equal(server.requests.length, [429, 503].includes(status) ? 3 : 2);
    // A proxy between them can answer without a word from the server.
    const proxy = answer(body, status, wait, { isLobster: false });
    for (const data of [proxy, answer({ error: { message: "x" } }, status)]) {
      const other = await falseServer(t, data);
      await fails(sdk.UnknownOutcomeError, () => clientFor(t, other).write(WRITE));
      assert.equal(other.requests.length, 1);
    }
  }
  const body = { error: { code: "PRIVATE text", message: "x" } };
  const headers = ["Lobster-Request-Id: PRIVATE"];
  const server = await falseServer(t, answer(body, 500, headers, { isLobster: false }));
  const client = clientFor(t, server);
  const error = await fails(sdk.ServerError, () => client.query("things"), "internal");
  assert.equal(error.requestId, null);
});

test("a write that another request still does has an unknown outcome", async (t) => {
  const body = { error: { code: "in_progress", message: "x" } };
  const server = await falseServer(t, answer(body, 409));
  await fails(sdk.UnknownOutcomeError, () => clientFor(t, server).write(WRITE));
  assert.equal(server.requests.length, 1);
});

test("the place of an error fits a JavaScript text", async (t) => {
  const query = 'things | where s = "é😀" and nope = 1';
  const start = Buffer.from(query).indexOf("nope");
  const body = { error: { code: "unknown_name", message: "x", start, end: start + 4 } };
  const client = clientFor(t, await falseServer(t, answer(body, 400)));
  const error = await fails(sdk.RequestError, () => client.query(query));
  assert.equal(query.slice(...error.serverMessage().placeIn(query)), "nope");
});

test("the answer to a write", async (t) => {
  const body = {
    committed: true,
    inserted_ids: ["10", "9007199254740993"],
    change: 41,
    types: { orders: { total: "money EUR", n: "int" } },
    defaults: [{ collection: "orders", id: "10", record: { total: "0.00", n: "5" } }],
    defaults_complete: false,
  };
  const got = await clientFor(t, await falseServer(t, answer(body))).write(WRITE);
  assert.deepEqual([got.insertedIds, got.change], [[10, 9007199254740993n], 41]);
  const [{ collection, id, record }] = got.defaults;
  assert.deepEqual([collection, id, { ...record }], ["orders", 10, { total: "0.00", n: 5 }]);
  assert.equal(got.defaultsComplete, false);
});

test("the id 0 is no id", async (t) => {
  const types = { orders: { n: "int", customer: "link customers" } };
  const zeros = { n: "0", customer: "0" };
  const kept = { n: 0, customer: 0 };
  const clientOf = async (body) => clientFor(t, await falseServer(t, answer(body)));
  const defaults = ["7", "0"].map((id) => ({ collection: "orders", id, record: zeros }));
  const body = { committed: true, inserted_ids: ["7", "0", "9"], types, defaults };
  const saved = await (await clientOf(body)).write(WRITE);
  assert.deepEqual(saved.insertedIds, [7, null, 9]);
  assert.deepEqual(saved.defaults.map(({ id }) => id), [7, null]);
  for (const { record } of saved.defaults) assert.deepEqual({ ...record }, kept);

  const state = { collection: "orders", id: "0", before: null, after: zeros };
  const dry = { committed: false, dry_run: true, more: 0, records: [state], types };
  const [tried] = (await (await clientOf(dry)).dryRun(WRITE)).records;
  const page = { states: [state], more: 0, types };
  const [entry] = (await (await clientOf(page)).history({ change: 3 })).entries;
  for (const { id, after } of [tried, entry]) {
    assert.equal(id, null);
    assert.deepEqual({ ...after }, kept);
  }

  // A column with the name id can have any whole number.
  const rows = await clientOf(result([["0", "0"]], ["int", "link customers"]));
  assert.deepEqual((await rows.query("x")).rows, [[0, 0]]);
});

test("records have the types next to them", async (t) => {
  const types = { orders: { total: "money EUR", customer: "link customers", n: "int" } };
  const old = { total: "24.50", customer: "981", n: null, gone: "007" };
  const state = { collection: "orders", id: "10", before: old, after: "purged" };
  // No type for the collection, so the values stay as they are.
  const other = { collection: "__proto__", id: "11", before: null, after: old };
  const dry = { committed: false, dry_run: true, more: 0, records: [state, other] };
  const change = { change: 3, at: "x", records: 1, before: old, after: null };
  const one = { collection: "orders", id: 10 };
  const calls = [
    [dry, async (client) => (await client.dryRun(WRITE)).records],
    [
      { states: [state, other], more: 0 },
      async (client) => (await client.history({ change: 3 })).entries,
    ],
    [{ changes: [change], more: 0 }, async (client) => (await client.history(one)).entries],
  ];
  for (const [body, call] of calls) {
    const typed = await call(clientFor(t, await falseServer(t, answer({ ...body, types }))));
    assert.deepEqual({ ...typed[0].before }, { ...old, customer: 981 });
    assert.equal(typed[0].after, body.changes ? null : "purged");
    if (!body.changes) {
      assert.deepEqual([typed[0].id, typed[1].id], [10, 11]);
      assert.deepEqual({ ...typed[1].after }, old);
    }
    // Without types, a client cannot know them.
    const plain = await call(clientFor(t, await falseServer(t, answer(body))));
    assert.deepEqual({ ...plain[0].before }, old);
  }
  for (const wrong of [{ orders: { total: "int" } }, { orders: 1 }, { orders: { n: 1 } }, []]) {
    const client = clientFor(t, await falseServer(t, answer({ ...dry, types: wrong })));
    await fails(sdk.ProtocolError, () => client.dryRun(WRITE));
  }
});

test("a JSON number that can lose digits is an error in each answer", async (t) => {
  // JSON.stringify cannot write these numbers, so they come into the text later.
  const send = (body, number) =>
    falseServer(t, answer(Buffer.from(JSON.stringify(body).replaceAll('"#"', number))));
  const record = { collection: "orders", id: "1" };
  const written = { committed: true, inserted_ids: ["1"], change: 1 };
  const dry = { committed: false, dry_run: true, more: 0 };
  const query = (client) => client.query("orders");
  const write = (client) => client.write(WRITE);
  const dryRun = (client) => client.dryRun(WRITE);
  const byId = (client) => client.history({ collection: "orders", id: 1 });
  const byChange = (client) => client.history({ change: 1 });
  const large = "9007199254740993";
  const numbers = [large, "24.50", "7000001"];
  const kinds = [
    ...["int", "link customers", "decimal", "money EUR"].flatMap((type) =>
      numbers.map((number) => [type, number]),
    ),
    // A new type, or one that has no numbers in the contract.
    ["percent", "0.10000000000000000001"],
    ["string", large],
    // An answer without the type of the field.
    [undefined, large],
  ];
  for (const [type, number] of kinds) {
    const types = { orders: type ? { x: type } : {} };
    const state = { ...record, before: null, after: { x: "#" } };
    const answers = [
      [{ ...written, types, defaults: [{ ...record, record: { x: "#" } }] }, write],
      [{ ...dry, types, records: [state] }, dryRun],
      [{ types, states: [state], more: 0 }, byChange],
      [{ types, changes: [{ change: 1, before: { x: "#" }, after: null }], more: 0 }, byId],
    ];
    if (type) answers.push([result([["#"]], [type]), query]);
    for (const [body, call] of answers) {
      const client = clientFor(t, await send(body, number));
      // The write itself is saved, or perhaps not, so its error says that.
      const Kind = call === write ? sdk.UnknownOutcomeError : sdk.ProtocolError;
      const error = await fails(Kind, () => call(client));
      assert.ok(!shown(error).includes(number), `${type} ${number}`);
    }
  }
  const ids = [
    [{ ...written, inserted_ids: ["#"] }, write],
    [{ ...written, defaults: [{ ...record, id: "#", record: {} }] }, write],
    [{ ...dry, records: [{ ...record, id: "#", before: null, after: {} }] }, dryRun],
    [
      { states: [{ ...record, id: "#", before: null, after: {} }], more: 0 },
      byChange,
    ],
    [result([["#"]], ["link orders"], ["id"]), query],
  ];
  for (const [body, call] of ids) {
    for (const number of numbers) {
      const client = clientFor(t, await send(body, number));
      const Kind = call === write ? sdk.UnknownOutcomeError : sdk.ProtocolError;
      await fails(Kind, () => call(client));
    }
  }
});

test("the numbers in a json value are those of JavaScript", async (t) => {
  // The contract says that they lose digits above 2^53, and that such a number must be a text.
  const text = JSON.stringify(result([["#"]], ["json"])).replace(
    '"#"',
    '{"a":9007199254740993,"b":0.1,"c":"9007199254740993"}',
  );
  const client = clientFor(t, await falseServer(t, answer(Buffer.from(text))));
  const [[value]] = (await client.query("things")).rows;
  assert.deepEqual({ ...value }, { a: 2 ** 53, b: 0.1, c: "9007199254740993" });
});

test("a wrong server cannot keep the pages of the history running", async (t) => {
  const page = answer({ changes: [{ change: 3 }], more: 0 });
  const client = clientFor(t, await falseServer(t, page));
  const read = async () => {
    for await (const entry of client.iterateHistory()) assert.equal(entry.change, 3);
  };
  await fails(sdk.ProtocolError, read);
});

test("only the reads of the contract are sent again", () => {
  const contract = new Map();
  let path = "";
  let method = "";
  const source = readFileSync(join(PACKAGE, "conformance/openapi.yaml"), "utf8");
  for (const line of source.split("\ncomponents:")[0].split("\n")) {
    path = /^ {2}(\/\S+):$/.exec(line)?.[1] ?? path;
    method = /^ {4}(get|put|post|delete|patch):$/.exec(line)?.[1].toUpperCase() ?? method;
    const isRead = /^ {6}x-read: (true|false)$/.exec(line)?.[1];
    if (isRead) contract.set(`${method} ${path}`, isRead === "true");
  }
  assert.ok(contract.size >= 9);
  const content = Buffer.alloc(0);
  const all = {
    query: requests.query("things", undefined, {}),
    write: requests.write(WRITE, {}),
    dryRun: requests.dryRun(WRITE),
    history: requests.history({}),
    uploadFile: requests.uploadFile("a", 1, "f", { name: "n", content }),
    downloadFile: requests.downloadFile("a", 1, "f"),
    describe: requests.describe(),
    backup: requests.backup(),
    isUp: requests.isUp("health"),
  };
  for (const [name, request] of Object.entries(all)) {
    const route = `${request.method} ${request.path.split("?")[0]}`;
    assert.ok(contract.has(route), route);
    assert.equal(request.canRetry, contract.get(route), name);
  }
});
