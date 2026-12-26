// A load: its lines, its answer, and what the client refuses before it sends.

import assert from "node:assert/strict";
import test from "node:test";
import { inspect } from "node:util";

import * as sdk from "../src/index.js";
import { answer, clientFor, fails, falseServer, realServer } from "./support.js";

const { Ref } = sdk;
const INSERT = { op: "insert", collection: "people", ref: "t1", record: { name: "Ada" } };
const LINKED = {
  op: "insert",
  collection: "people",
  ref: "t2",
  record: { boss: new Ref("t1") },
};
const UPDATE = { op: "update", collection: "people", id: 7, record: { boss: new Ref("t2") } };
const DELETE = { op: "delete", collection: "people", id: 8 };
const CHANGES = [INSERT, LINKED, UPDATE, DELETE];
const CREATE = { collection: "people", fields: [{ name: "name", type: "string" }] };
const COUNTS = { inserted: 2, updated: 1, deleted: 1 };
const SAVED = { committed: true, change: 41, ...COUNTS, refs: { t1: "981", t2: "982" } };
const TRIED = { committed: false, dry_run: true, ...COUNTS };
const INFO = { version: "0.2.0", idempotency: { seconds: 3600 } };

const bodyOf = (request) => request.slice(request.indexOf("\r\n\r\n") + 4);

function without(body, name) {
  const { [name]: _, ...rest } = body;
  return rest;
}

/** Gives the answers one after the other, and the last one again and again. */
async function serve(t, answers, options) {
  const server = await falseServer(t, (_, count) => answers[Math.min(count, answers.length) - 1]);
  return { server, client: clientFor(t, server, options) };
}

test("the bytes of a load", async (t) => {
  const { client, server } = await serve(t, [answer(SAVED), answer(TRIED)]);
  const text = "a\nb\r\u2028é\\n";
  const changes = [{ ...INSERT, record: { name: text } }, ...CHANGES.slice(1)];
  await client.load(changes, { create: CREATE, reason: "May\n{}" });
  await client.dryRunLoad(CHANGES, { create: CREATE });
  await client.dryRunLoad(CHANGES);
  const [first, second, third] = server.requests;
  assert.ok(first.startsWith("POST /v1/load HTTP/1.1\r\n"));
  assert.ok(first.includes("\r\nContent-Type: application/x-ndjson\r\n"));
  assert.ok(!first.includes("Idempotency-Key"));
  const body = bodyOf(first);
  assert.ok(body.endsWith("}\n"));
  // The server divides the body only at a line feed.
  const [head, ...rest] = body.slice(0, -1).split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(head, { reason: "May\n{}", create: CREATE });
  assert.deepEqual(rest[0].record, { name: text });
  assert.deepEqual(rest[1].record, { boss: { ref: "t1" } });
  assert.deepEqual(rest[2].record, { boss: { ref: "t2" } });
  assert.equal(rest.length, 4);
  const [line] = bodyOf(second).split("\n");
  assert.deepEqual(JSON.parse(line), { dry_run: true, create: CREATE });
  assert.equal(bodyOf(third).split("\n")[0], '{"dry_run":true}');
});

test("the result of a load", async (t) => {
  const answers = [{ ...SAVED, later: 1 }, { ...TRIED, roles_changed: ["own"] }, TRIED];
  const { client } = await serve(t, answers.map((body) => answer(body)));
  const saved = await client.load(CHANGES);
  assert.deepEqual([saved.inserted, saved.updated, saved.deleted], [2, 1, 1]);
  assert.deepEqual([saved.change, saved.replayed], [41, false]);
  assert.deepEqual([...saved.refs], [["t1", 981], ["t2", 982]]);
  assert.deepEqual({ ...saved.other }, { later: 1 });
  assert.ok(!inspect(saved, { showHidden: true }).includes("t1"));
  const tried = await client.dryRunLoad(CHANGES);
  assert.deepEqual([tried.inserted, tried.updated, tried.deleted], [2, 1, 1]);
  assert.deepEqual([...tried.rolesChanged], ["own"]);
  assert.equal((await client.dryRunLoad(CHANGES)).rolesChanged, null);
});

test("the ids of the labels", async (t) => {
  const none = without(SAVED, "refs");
  const plain = [INSERT, LINKED].map((change) => without(change, "ref"));
  const cases = [
    [{ ...SAVED, refs: { t1: "9007199254740993" } }, CHANGES, [["t1", 9007199254740993n]]],
    [{ ...SAVED, refs: {} }, CHANGES, []],
    [none, CHANGES, null],
    [{ ...none, refs_complete: false }, CHANGES, null],
    [{ ...none, updated: 0, deleted: 0 }, plain, []],
  ];
  for (const [body, changes, wanted] of cases) {
    const { client } = await serve(t, [answer(body)]);
    const { refs } = await client.load(changes);
    assert.deepEqual(refs && [...refs], wanted);
  }
  for (const refs of [{ t3: "1" }, { t1: "0" }, { t1: 981 }, { t1: "x" }, ["981"], null]) {
    const { client, server } = await serve(t, [answer({ ...SAVED, refs })]);
    const error = await fails(sdk.UnknownOutcomeError, () => client.load(CHANGES));
    assert.equal(error.reason, "invalid_answer");
    assert.equal(server.requests.length, 1);
  }
  // A name that every object has.
  const label = "__proto__";
  const body = JSON.stringify({ ...SAVED, inserted: 1, updated: 0, deleted: 0, refs: { a: "5" } });
  const { client } = await serve(t, [answer(Buffer.from(body.replace('"a"', `"${label}"`)))]);
  const { refs } = await client.load([{ ...INSERT, ref: label }]);
  assert.deepEqual([...refs], [[label, 5]]);
});

test("a wrong answer to a load", async (t) => {
  const names = Object.keys(COUNTS);
  const wrong = [
    ...names.map((name) => ({ ...SAVED, [name]: 3 })),
    ...names.map((name) => without(SAVED, name)),
    { ...SAVED, committed: false },
    { ...SAVED, committed: 1 },
    { ...SAVED, dry_run: true },
    { ...SAVED, change: "41" },
    { ...SAVED, inserted: true },
    TRIED,
    {},
  ];
  for (const body of wrong) {
    const { client, server } = await serve(t, [answer(body)]);
    await fails(sdk.UnknownOutcomeError, () => client.load(CHANGES));
    assert.equal(server.requests.length, 1);
  }
  for (const body of [{ ...TRIED, inserted: 1 }, { ...TRIED, deleted: null }]) {
    const { client } = await serve(t, [answer(body)]);
    await fails(sdk.ProtocolError, () => client.dryRunLoad(CHANGES));
  }
  // A server that does not know the member would have saved the changes.
  for (const body of [SAVED, { ...TRIED, committed: true }, { ...TRIED, dry_run: false }, {}]) {
    const { client } = await serve(t, [answer(body)]);
    for (const call of [() => client.dryRunLoad(CHANGES), () => client.dryRun([DELETE])]) {
      const error = await fails(sdk.UnknownOutcomeError, call);
      assert.equal(error.reason, "invalid_answer");
      assert.match(error.operation, /^dryRun/);
    }
  }
});

test("a lost answer to a load", async (t) => {
  const { client, server } = await serve(t, [null]);
  await fails(sdk.UnknownOutcomeError, () => client.load(CHANGES));
  assert.equal(server.requests.length, 1);
  await fails(sdk.ConnectionFailed, () => client.dryRunLoad(CHANGES));
  assert.equal(server.requests.length, 2);
});

test("a lost answer to a load with a key", async (t) => {
  const headers = ["Lobster-Replayed: yes"];
  const again = answer({ ...SAVED, refs_complete: false }, 200, headers);
  const answers = [answer(INFO), null, answer(INFO), again];
  const { client, server } = await serve(t, answers, { writeKeys: true });
  const saved = await client.load(CHANGES);
  assert.deepEqual([saved.replayed, saved.refs], [true, null]);
  const loads = server.requests.filter((request) => request.startsWith("POST /v1/load"));
  assert.equal(loads.length, 2);
  const [first, second] = loads.map((request) => /Idempotency-Key: (\S+)/.exec(request)[1]);
  assert.equal(first, second);
  assert.equal(bodyOf(loads[0]), bodyOf(loads[1]));
});

test("an error has the number of the line", async (t) => {
  const body = { error: { code: "not_unique", message: "PRIVATE", position: 3 } };
  const { client } = await serve(t, [answer(body, 409)]);
  const error = await fails(sdk.RequestError, () => client.load(CHANGES), "not_unique");
  assert.equal(error.serverMessage().position, 3);
  assert.ok(!inspect(error, { showHidden: true }).includes("PRIVATE"));
});

test("what the client refuses before it sends", async (t) => {
  const { client, server } = await serve(t, [answer(SAVED)]);
  const reused = { ...CREATE, reuse_names: [] };
  const calls = [client.load, client.dryRunLoad].map((call) => call.bind(client));
  for (const create of [undefined, null, {}, [], "people", 1, reused]) {
    for (const call of calls) {
      const error = await fails(sdk.ConfigError, () => call(CHANGES, { create }));
      assert.match(error.message, /create/);
    }
  }
  for (const ref of [undefined, null, "", " ", 1]) {
    for (const call of [...calls, client.write.bind(client)]) {
      const error = await fails(sdk.ConfigError, () => call([{ ...INSERT, ref }]));
      assert.match(error.message, /in change 1, ref/);
    }
  }
  const wrong = [
    { ...DELETE, id: "08" },
    { ...UPDATE, expected: {} },
    { ...INSERT, record: { x: new Map() } },
    { ...INSERT, record: { x: Number.NaN } },
    { ...INSERT, record: { x: undefined } },
  ];
  for (const change of wrong) await fails(sdk.ConfigError, () => client.load([change]));
  await fails(sdk.ConfigError, () => client.load(INSERT));
  await fails(sdk.ConfigError, () => client.dryRunLoad(CHANGES, { reason: "x" }));
  for (const label of [undefined, null, "", 1]) {
    assert.throws(() => new Ref(label), sdk.ConfigError);
  }
  assert.ok(!inspect(new Ref("PRIVATE"), { showHidden: true }).includes("PRIVATE"));
  assert.equal(server.received, "");
});

test("a load that is too large", async (t) => {
  const { client, server } = await serve(t, [answer(SAVED)]);
  const record = { name: "a".repeat(4 << 20) };
  const long = { ...INSERT, record };
  const error = await fails(sdk.ConfigError, () => client.load([DELETE, long]), "too_large");
  assert.match(error.message, /line 3/);
  // Each line is small enough, and all of them have a little more than 256 MiB.
  const change = { ...without(INSERT, "ref"), record: { name: "a".repeat(4_000_000) } };
  await fails(sdk.ConfigError, () => client.load(Array(68).fill(change)), "too_large");
  assert.equal(server.requests.length, 0);
});

test("info has the limits of the server", async (t) => {
  const limits = { request_bytes: 4194304, load_bytes: 14680064 };
  const { client } = await serve(t, [answer({ ...INFO, limits }), answer(INFO)]);
  const found = await client.info();
  assert.deepEqual([found.requestBytes, found.loadBytes], [4194304, 14680064]);
  assert.deepEqual({ ...found.other.limits }, limits);
  const older = await client.info();
  assert.deepEqual([older.requestBytes, older.loadBytes], [null, null]);
});

test("a load into a real server", async (t) => {
  const client = clientFor(t, await realServer(t), { writeKeys: true });
  const boss = { name: "boss", type: "link people" };
  const create = { ...CREATE, fields: [...CREATE.fields, boss] };
  const people = [INSERT, { ...LINKED, record: { name: "Bo", boss: new Ref("t1") } }];
  assert.equal((await client.dryRunLoad(people, { create })).inserted, 2);
  await fails(sdk.RequestError, () => client.query("people"));
  const { refs } = await client.load(people, { create, reason: "import" });
  assert.deepEqual([...refs.keys()].sort(), ["t1", "t2"]);
  const { rows } = await client.query("people | sort id | select id, name, boss.name");
  assert.deepEqual(rows, [
    [refs.get("t1"), "Ada", null],
    [refs.get("t2"), "Bo", "Ada"],
  ]);
  const wrong = [INSERT, { ...DELETE, id: 999_999 }];
  const error = await fails(sdk.RequestError, () => client.load(wrong));
  assert.equal(error.serverMessage().position, 3);
  assert.deepEqual((await client.query("people | agg count()")).rows, [[2]]);
});

test("the server refuses a load before it has all lines", async (t) => {
  const client = clientFor(t, await realServer(t));
  const change = { op: "insert", collection: "nothing", record: { t: "a".repeat(100_000) } };
  const changes = [{ op: "create_index" }, ...Array(80).fill(change)];
  const error = await fails(sdk.RequestError, () => client.load(changes));
  assert.equal(error.serverMessage().position, 2);
  const { loadBytes, other } = await client.info();
  assert.equal(loadBytes, other.limits.load_bytes);
});
