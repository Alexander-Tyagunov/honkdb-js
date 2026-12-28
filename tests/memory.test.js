// The memory for agents, with false servers and with a real one.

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

const SAVED = { committed: true, inserted_ids: [], change: 5 };
const TRIED = { committed: false, dry_run: true, records: [], more: 0 };
const KEPT = { id: "12", version: 1, changed: true };
const NOTE = {
  id: "12",
  topic: "delivery",
  text: "x",
  by: "agent",
  role: "write",
  version: 3,
  created: "2027-01-02T03:04:05Z",
  updated: "2027-01-03T03:04:05Z",
};
const MORE = { also: "a", about: "orders 7", space: "s", source: "mail", until: "2027-02-01" };
const FOUND = { notes: [NOTE], more: 0, from_others: 0 };
const REMEMBER = { op: "remember", topic: "delivery", text: "x" };
const INFO = answer({ version: "9", idempotency: { seconds: 3600 }, memory: true });

const refusal = (status, code, headers) =>
  answer({ error: { code, message: MARKER } }, status, headers);
const bodyOf = (request) => JSON.parse(request.split("\r\n\r\n")[1]);
const without = (source, name) =>
  Object.fromEntries(Object.entries(source).filter(([key]) => key !== name));

test("the requests of the memory", async (t) => {
  const server = await falseServer(t, (request) =>
    answer(request.includes('"op":"remember"') ? { ...SAVED, notes: [KEPT] } : SAVED),
  );
  const client = clientFor(t, server);
  await client.remember("delivery", "x");
  const vector = { model: "m", values: [1, -0.5] };
  const more = { ...MORE, pinned: false, replaces: 3, links: [12, 13], record: 7 };
  more.cites = ["orders/17"];
  const numbers = new sdk.Vector("m", new Float32Array(vector.values));
  const options = { ...more, vector: numbers, reason: "why", timeout: undefined };
  await client.remember("delivery", "x", options);
  await client.remember("delivery", "x", { until: new Date(0) });
  assert.equal(await client.forget(12, 3n, { reason: "old" }), undefined);
  await client.write([{ op: "create_memory", collection: "memory" }]);
  assert.deepEqual(server.requests.map(bodyOf), [
    { changes: [REMEMBER] },
    { changes: [{ ...REMEMBER, ...more, vector }], reason: "why" },
    { changes: [{ ...REMEMBER, until: "1970-01-01T00:00:00.000Z" }] },
    { changes: [{ op: "forget", id: 12, version: 3 }], reason: "old" },
    { changes: [{ op: "create_memory", collection: "memory" }] },
  ]);
  assert.ok(server.requests.every((request) => request.startsWith("POST /v1/write ")));
});

test("the requests of recall", async (t) => {
  const server = await falseServer(t, answer(FOUND));
  const client = clientFor(t, server);
  const filters = { text: "words", topic: "t", about: "a", space: "s", pinned: false };
  await client.recall();
  const vector = new sdk.Vector("m", [1, -0.5]);
  const most = { limit: 5000, maxBytes: 2 ** 40 };
  const start = { record: 7, ids: [1, 2], steps: true };
  await client.recall({ ...filters, vector, fromOthers: true, ...most, ...start });
  // The server cuts the limits, and not the client.
  const all = { ...filters, from_others: true, limit: 5000, max_bytes: 2 ** 40, ...start };
  all.vector = { model: "m", values: [1, -0.5] };
  assert.deepEqual(server.requests.map(bodyOf), [{}, all]);
  assert.ok(server.requests.every((request) => request.startsWith("POST /v1/recall ")));
  await fails(sdk.ConfigError, () => client.recall({ max_bytes: 1 }));
  await fails(sdk.ConfigError, () => client.recall("words"));
  await fails(sdk.ConfigError, () => client.remember("a", "b", { abuot: "x" }));
  await fails(sdk.ConfigError, () => client.remember("a", undefined));
  assert.equal(server.requests.length, 2);
});

test("the answer to remember", async (t) => {
  let members = { notes: [{ ...KEPT, new: MARKER }] };
  const server = await falseServer(t, () => answer({ ...SAVED, ...members }));
  const client = clientFor(t, server);
  const note = await client.remember("delivery", "x");
  assert.deepEqual([note.id, note.version, note.changed], [12, 1, true]);
  assert.equal(note.other.new, MARKER);
  assert.ok(!inspect(note).includes(MARKER));
  const wrong = [{}, { notes: null }, { notes: [] }, { notes: [KEPT, KEPT] }];
  for (const id of [null, "0", 12, "012", "-1", ""]) wrong.push({ notes: [{ ...KEPT, id }] });
  for (const version of [0, -1, null, "1", true, 1.5]) {
    wrong.push({ notes: [{ ...KEPT, version }] });
  }
  for (const changed of [null, 1, "true"]) wrong.push({ notes: [{ ...KEPT, changed }] });
  for (const name of Object.keys(KEPT)) wrong.push({ notes: [without(KEPT, name)] });
  wrong.push({ notes: [KEPT], committed: false });
  for (members of wrong) {
    const before = server.requests.length;
    const error = await fails(sdk.UnknownOutcomeError, () => client.remember("delivery", "x"));
    assert.equal(error.operation, "remember", JSON.stringify(members));
    assert.equal(server.requests.length, before + 1);
  }
});

test("a false repeated answer to remember", async (t) => {
  for (const members of [{}, { notes: [] }, { notes: null }]) {
    for (const writeKeys of [false, true]) {
      const data = answer({ ...SAVED, ...members }, 200, ["Honk-Replayed: yes"]);
      const server = await falseServer(t, data);
      const client = clientFor(t, server, { writeKeys });
      await fails(sdk.UnknownOutcomeError, () => client.remember("a", "x"));
      assert.equal(server.requests.length, 1);
    }
  }
});

test("notes in a write and in a dry run", async (t) => {
  const other = { op: "delete", collection: "a", id: 1 };
  const second = { id: "13", version: 2, changed: false };
  const fresh = { ...KEPT, id: null };
  for (const [body, call] of [
    [SAVED, "write"],
    [TRIED, "dryRun"],
  ]) {
    const isWrite = call === "write";
    const Kind = isWrite ? sdk.UnknownOutcomeError : sdk.ProtocolError;
    for (const [changes, notes, wanted] of [
      [[REMEMBER, other, REMEMBER], [KEPT, second], [12, 13]],
      [[other], undefined, []],
      [[other], [], []],
      // The write can be saved, so a missing member is not an error.
      [[REMEMBER], undefined, null],
      [[REMEMBER], [], Kind],
      [[REMEMBER], [KEPT, second], Kind],
      [[REMEMBER, REMEMBER], [KEPT], Kind],
      [[other], [KEPT], Kind],
      [[REMEMBER], [{ ...KEPT, id: "0" }], Kind],
      [[REMEMBER], [fresh], isWrite ? Kind : [null]],
    ]) {
      const client = clientFor(t, await falseServer(t, answer({ ...body, notes })));
      if (wanted === Kind) await fails(Kind, () => client[call](changes));
      else {
        const found = (await client[call](changes)).notes;
        assert.deepEqual(found && found.map((note) => note.id), wanted);
      }
    }
  }
});

test("remember never has a key and goes out one time", async (t) => {
  const cut = answer({ ...SAVED, notes: [KEPT] }).subarray(0, -5);
  const answers = [null, cut, answer({}, 502), refusal(500, "internal"), refusal(409, "new")];
  for (const data of answers) {
    for (const writeKeys of [false, true]) {
      const extra = data === cut ? (socket) => socket.end() : undefined;
      const server = await falseServer(t, data, { extra });
      const client = clientFor(t, server, { writeKeys, retries: 5 });
      await fails(sdk.UnknownOutcomeError, () => client.remember("a", "b"));
      // There is also no question about keys before it.
      assert.equal(server.requests.length, 1);
      assert.ok(!server.requests[0].includes("Idempotency-Key"));
    }
  }
});

test("forget and a mixed write follow the rules of a write", async (t) => {
  const calls = {
    forget: (client) => client.forget(12, 3),
    write: (client) => client.write([REMEMBER, { op: "forget", id: 1, version: 1 }]),
  };
  const isWrite = (request) => request.startsWith("POST");
  for (const [name, call] of Object.entries(calls)) {
    const silent = await falseServer(t, () => null);
    const plain = clientFor(t, silent, { retries: 5 });
    const error = await fails(sdk.UnknownOutcomeError, () => call(plain));
    assert.deepEqual([error.operation, silent.requests.length], [name, 1]);

    let writes = 0;
    const server = await falseServer(t, (request) => {
      if (!isWrite(request)) return INFO;
      writes += 1;
      return writes === 1 ? null : answer(SAVED, 200, ["Honk-Replayed: yes"]);
    });
    const found = await call(clientFor(t, server, { writeKeys: true }));
    const sent = server.requests.filter(isWrite);
    assert.equal(sent.length, 2);
    assert.ok(sent.every((request) => request.includes("\r\nIdempotency-Key: ")));
    if (name === "write") assert.deepEqual([found.replayed, found.notes], [true, null]);
  }
});

test("the errors of the memory", async (t) => {
  for (const [status, code, Kind] of [
    [409, "note_exists", sdk.NoteExistsError],
    [409, "record_changed", sdk.RecordChangedError],
    [403, "not_allowed", sdk.AuthError],
    [404, "record_not_found", sdk.RequestError],
    // Only the answer with both, the status and the code, has the class of its own.
    [400, "note_exists", sdk.RequestError],
  ]) {
    const server = await falseServer(t, refusal(status, code));
    const client = clientFor(t, server);
    for (const call of [
      () => client.remember("delivery", "x"),
      () => client.forget(1, 1),
      () => client.write([REMEMBER]),
      () => client.dryRun([REMEMBER]),
    ]) {
      const error = await fails(Kind, call, code);
      assert.deepEqual([error.constructor, error.status], [Kind, status]);
    }
    assert.equal(server.requests.length, 4);
  }
  assert.ok(sdk.NoteExistsError.prototype instanceof sdk.RequestError);
});

test("a wrong version is not sent", async (t) => {
  const server = await falseServer(t, answer(SAVED));
  const client = clientFor(t, server);
  const place = { op: "forget", id: 1 };
  const wrong = [null, true, "3", 0, -1, 1.5, 2 ** 53, 2n ** 63n, 0n, [1]];
  for (const id of [undefined, null, 0, "1"]) {
    await fails(sdk.ConfigError, () => client.forget(id, 1));
  }
  for (const version of [undefined, ...wrong]) {
    const error = await fails(sdk.ConfigError, () => client.forget(1, version));
    assert.match(error.message, /version must be the number that recall gave/);
  }
  for (const replaces of [undefined, ...wrong]) {
    const error = await fails(sdk.ConfigError, () => client.remember("a", "b", { replaces }));
    assert.match(error.message, /replaces must be the version that recall gave/);
  }
  const changes = [[place, "version"]];
  for (const value of [undefined, ...wrong]) {
    changes.push([{ ...place, version: value }, "version"]);
    changes.push([{ ...REMEMBER, replaces: value }, "replaces"]);
  }
  for (const call of ["write", "dryRun"]) {
    for (const [change, name] of changes) {
      const error = await fails(sdk.ConfigError, () => client[call]([REMEMBER, change]));
      assert.match(error.message, new RegExp(`in change 2, ${name} must be the`));
    }
  }
  assert.equal(server.requests.length, 0);
  await client.forget(1, 2n ** 63n - 1n);
  await client.write([{ ...place, version: 2n ** 63n - 1n }]);
  for (const request of server.requests) {
    assert.match(request, /"version":9223372036854775807[,}]/);
  }
});

test("an option of a note that got lost is not sent", async (t) => {
  const server = await falseServer(t, answer(SAVED));
  const client = clientFor(t, server);
  const names = [...Object.keys(MORE), "pinned", "replaces", "links", "vector", "record", "cites"];
  for (const name of names) {
    for (const value of [null, undefined]) {
      const lost = { [name]: value };
      const error = await fails(sdk.ConfigError, () => client.remember("a", "b", lost));
      assert.match(error.message, new RegExp(`: ${name} must`));
      for (const call of ["write", "dryRun"]) {
        const inside = await fails(sdk.ConfigError, () => client[call]([{ ...REMEMBER, ...lost }]));
        assert.match(inside.message, new RegExp(`in change 1, ${name} must`));
      }
    }
  }
  assert.equal(server.requests.length, 0);
  // The same words in another operation are fields of the program, and undefined is an error there.
  const record = { about: null, space: null, until: null };
  await client.write([{ op: "insert", collection: "a", record }]);
  assert.deepEqual(bodyOf(server.requests[0]).changes[0].record, record);
  for (const change of [
    { op: "insert", collection: "a", record: { space: undefined } },
    { op: "undo", change: 1, space: undefined },
    { op: "undo", change: 1, version: undefined },
  ]) {
    const error = await fails(sdk.ConfigError, () => client.write([change]));
    assert.match(error.message, /has no form in JSON/);
  }
  assert.equal(server.requests.length, 1);
});

test("wrong links are not sent", async (t) => {
  const server = await falseServer(t, answer({ ...SAVED, notes: [KEPT] }));
  const client = clientFor(t, server);
  const wrong = [12, "12", new Set([12]), { a: 1 }, [0], ["0"], [-1], ["01"], [null], [true]];
  wrong.push([1.5], [2 ** 53], [2n ** 63n], [0n], [[1]], [-0], Array(1));
  for (const links of wrong) {
    await fails(sdk.ConfigError, () => client.remember("a", "b", { links }));
    for (const call of ["write", "dryRun"]) {
      await fails(sdk.ConfigError, () => client[call]([{ ...REMEMBER, links }]));
    }
  }
  assert.equal(server.requests.length, 0);
  await client.remember("delivery", "x", { links: [] });
  await client.remember("delivery", "x", { links: [2n ** 63n - 1n] });
  assert.deepEqual(bodyOf(server.requests[0]).changes, [{ ...REMEMBER, links: [] }]);
  assert.match(server.requests[1], /"links":\[9223372036854775807\]/);
});

test("a wrong record of a note is not sent", async (t) => {
  const server = await falseServer(t, (request) =>
    answer(request.includes("/recall ") ? FOUND : { ...SAVED, notes: [KEPT] }),
  );
  const client = clientFor(t, server);
  const wrong = [0, "0", -1, "01", true, 1.5, 2 ** 53, 2n ** 63n, 0n, [1], "orders/17", {}];
  for (const record of wrong) {
    await fails(sdk.ConfigError, () => client.remember("a", "b", { about: "c", record }));
    await fails(sdk.ConfigError, () => client.recall({ about: "c", record }));
    for (const call of ["write", "dryRun"]) {
      await fails(sdk.ConfigError, () => client[call]([{ ...REMEMBER, about: "c", record }]));
    }
  }
  for (const cites of ["orders/17", new Set(["a/1"]), {}, [1], [null], [""], [" "], Array(1)]) {
    await fails(sdk.ConfigError, () => client.remember("a", "b", { cites }));
    await fails(sdk.ConfigError, () => client.write([{ ...REMEMBER, cites }]));
  }
  for (const ids of [[], 1, "1", new Set([1]), [0], [null], ["01"], [1.5], [2n ** 63n], Array(1)]) {
    await fails(sdk.ConfigError, () => client.recall({ ids }));
  }
  assert.equal(server.requests.length, 0);
  const id = 2n ** 63n - 1n;
  await client.remember("a", "b", { about: "c", record: id, cites: [] });
  await client.recall({ about: "c", record: id, ids: [id] });
  assert.match(server.requests[0], /"record":9223372036854775807,"cites":\[\]/);
  assert.match(server.requests[1], /"record":9223372036854775807,"ids":\[9223372036854775807\]/);
});

test("the steps of a recall", async (t) => {
  const steps = [
    { record: "orders/17", by: "start" },
    { record: "customers/3", by: "data", from: 0 },
    { note: "9007199254740993", by: "words", from: 1, score: 4.21 },
    { note: "5", by: "a later way", score: 0, new: MARKER },
  ];
  let body = { ...FOUND, steps };
  const client = clientFor(t, await falseServer(t, () => answer(body)));
  const found = await client.recall({ steps: true });
  const shorter = found.steps.map(({ note, record, by, from, score }) => [
    ...[note ?? record, by, from, score],
  ]);
  assert.deepEqual(shorter, [
    ["orders/17", "start", null, null],
    ["customers/3", "data", 0, null],
    [9007199254740993n, "words", 1, 4.21],
    [5, "a later way", null, 0],
  ]);
  assert.equal(found.steps[3].other.new, MARKER);
  assert.ok(!inspect(found.steps, { depth: 9 }).includes(MARKER));
  // The server leaves out an empty list.
  body = FOUND;
  assert.deepEqual((await client.recall({ steps: true })).steps, []);
  const start = steps[0];
  for (const wrong of [
    null,
    { by: "start" },
    { ...start, note: "1" },
    { record: 1, by: "start" },
    { note: 1, by: "words" },
    { note: "0", by: "words" },
    { ...start, by: null },
    without(start, "by"),
    // A program follows the steps back, so this must come to an end.
    { ...start, from: 1 },
    { ...start, from: 2 },
    { ...start, from: -1 },
    { ...start, from: null },
    { ...start, score: "1" },
  ]) {
    body = { ...FOUND, steps: [start, wrong] };
    await fails(sdk.ProtocolError, () => client.recall({ steps: true }));
  }
  body = { ...FOUND, steps: Array(10_000).fill(start) };
  assert.equal((await client.recall({ steps: true })).steps.length, 10_000);
  body.steps.push(start);
  const long = () => client.recall({ steps: true });
  const error = await fails(sdk.ProtocolError, long, "answer_too_large");
  assert.match(error.message, /too many steps for this client \(limit 10,000\)/);
});

test("wrong vectors are not sent", async (t) => {
  const server = await falseServer(t, answer({ ...SAVED, notes: [KEPT] }));
  const client = clientFor(t, server);
  const wrong = [[], null, undefined, 1, "12", { a: 1 }, new Set([1]), new Uint8Array(2)];
  wrong.push([NaN], [1, Infinity], ["1"], [null], [true], [1n], [[1]], Array(2));
  wrong.push(new Float64Array(0), new Float32Array([NaN]));
  const vectors = wrong.map((values) => ["m", values]);
  for (const model of ["", " ", "\u0085", null, undefined, 1]) vectors.push([model, [1]]);
  for (const [model, values] of vectors) {
    await fails(sdk.ConfigError, async () => new sdk.Vector(model, values));
    for (const call of ["write", "dryRun"]) {
      const change = { ...REMEMBER, vector: { model, values } };
      await fails(sdk.ConfigError, () => client[call]([change]));
    }
  }
  for (const vector of [[1], "m", 1, { model: "m", values: [1] }]) {
    await fails(sdk.ConfigError, () => client.remember("a", "b", { vector }));
    await fails(sdk.ConfigError, () => client.recall({ vector }));
  }
  for (const vector of [{}, { model: "m" }, { model: "m", values: [1], x: 1 }, [1], "m"]) {
    await fails(sdk.ConfigError, () => client.write([{ ...REMEMBER, vector }]));
  }
  assert.equal(server.requests.length, 0);

  const values = [0.25, 0.5];
  const vector = new sdk.Vector("m", values);
  values[0] = NaN;
  assert.deepEqual(vector.values, [0.25, 0.5]);
  assert.throws(() => vector.values.push(NaN), TypeError);
  assert.equal(inspect(vector), "Vector { model: 'm' }");
  assert.equal(JSON.stringify(vector), '{"model":"m"}');
});

test("a used connection that breaks during remember", async (t) => {
  for (const writeKeys of [false, true]) {
    const server = await falseServer(t, (_, count) => (count === 1 ? answer(FOUND) : null));
    const client = clientFor(t, server, { writeKeys, retries: 5 });
    await client.recall();
    await fails(sdk.UnknownOutcomeError, () => client.remember("a", "b"));
    assert.deepEqual([server.connections, server.requests.length], [1, 2]);
  }
});

test("no part of a note is in an error", async (t) => {
  const secret = "PRIVATE-NOTE";
  const parts = Object.fromEntries(Object.keys(MORE).map((name) => [name, secret]));
  const change = { ...REMEMBER, ...parts, topic: secret, text: secret };
  for (const reply of [
    null,
    refusal(409, "note_exists"),
    refusal(409, "record_changed"),
    refusal(400, "invalid_value"),
    refusal(500, "internal"),
    refusal(409, "new_code"),
    answer({ ...SAVED, notes: [{ ...KEPT, id: secret }] }),
    answer({ notes: [{ ...NOTE, text: secret, by: [secret] }] }),
  ]) {
    const client = clientFor(t, await falseServer(t, reply), { retries: 0 });
    for (const call of [
      () => client.remember(secret, secret, { ...parts, reason: secret }),
      () => client.remember(secret, secret, { ...parts, replaces: 0 }),
      () => client.write([change], { reason: secret }),
      () => client.dryRun([change]),
      () => client.write([{ ...change, replaces: secret }]),
      () => client.recall({ text: secret, topic: secret, about: secret }),
      () => client.recall({ text: secret, topic: secret, space: undefined }),
      async () => new sdk.Vector(secret, [secret]),
      () => client.remember(secret, secret, { links: [secret] }),
      () => client.remember(secret, secret, { vector: secret }),
      () => client.write([{ ...change, vector: { model: secret, values: [secret] } }]),
    ]) {
      const error = await fails(sdk.HonkError, call);
      assert.ok(!shown(error).includes(secret));
    }
  }
});

test("a blank text is not sent", async (t) => {
  // All characters that the server removes at the ends of a text, and the one of JavaScript.
  const range = (from, to) => Array.from({ length: to - from + 1 }, (_, at) => from + at);
  const codes = [...range(0x9, 0xd), 0x20, 0x85, 0xa0, 0x1680, ...range(0x2000, 0x200a)];
  codes.push(0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff);
  const spaces = codes.map((code) => String.fromCodePoint(code));
  const server = await falseServer(t, (request) =>
    answer(request.includes("/recall ") ? FOUND : TRIED),
  );
  const client = clientFor(t, server);
  for (const text of ["", "   ", spaces.join(""), ...spaces]) {
    for (const name of ["also", "about", "space", "source", "until"]) {
      const more = { [name]: text };
      for (const call of [
        () => client.remember("a", "b", more),
        () => client.write([{ ...REMEMBER, ...more }]),
        () => client.dryRun([{ ...REMEMBER, ...more }]),
      ]) {
        const error = await fails(sdk.ConfigError, call);
        assert.match(error.message, new RegExp(`${name} must not be null, undefined or blank`));
      }
    }
    for (const name of ["text", "topic", "about", "space"]) {
      const error = await fails(sdk.ConfigError, () => client.recall({ [name]: text }));
      assert.match(error.message, new RegExp(`${name} must not be null, undefined or blank`));
    }
  }
  assert.equal(server.requests.length, 0);
  // The server keeps these characters, so each is a text. All others go out as given.
  for (const text of ["\u001c", "\u001f", "\u200b", " a "]) {
    await client.dryRun([{ ...REMEMBER, space: text }]);
    await client.recall({ space: text });
    const [write, read] = server.requests.slice(-2).map(bodyOf);
    assert.deepEqual([write.changes[0].space, read], [text, { space: text }]);
  }
});

test("a filter that got lost is not sent", async (t) => {
  const server = await falseServer(t, () => null);
  const client = clientFor(t, server);
  const names = ["text", "topic", "about", "space", "pinned", "fromOthers", "limit", "maxBytes"];
  names.push("vector", "record", "ids", "steps");
  for (const name of names) {
    for (const value of [null, undefined]) {
      const error = await fails(sdk.ConfigError, () => client.recall({ [name]: value }));
      assert.match(error.message, new RegExp(`${name} must not be null, undefined or blank`));
    }
  }
  assert.equal(server.requests.length, 0);
});

test("a note of recall", async (t) => {
  const full = { ...NOTE, ...MORE, pinned: true, new: { deep: [MARKER] } };
  full.links = ["7", "9007199254740993"];
  full.record = "9007199254740993";
  full.cites = ["orders/17", "orders/18"];
  const body = { notes: [NOTE, full], more: 4, from_others: 2, new: MARKER };
  const found = await clientFor(t, await falseServer(t, answer(body))).recall({ text: "x" });
  const [short, long] = found.notes;
  assert.deepEqual([found.more, found.fromOthers, found.other.new], [4, 2, MARKER]);
  assert.deepEqual([short.id, short.version, short.pinned, long.pinned], [12, 3, false, true]);
  assert.deepEqual([short.links, long.links], [[], [7, 9007199254740993n]]);
  assert.deepEqual([short.record, long.record], [null, 9007199254740993n]);
  assert.deepEqual([short.cites, long.cites], [[], ["orders/17", "orders/18"]]);
  for (const name of ["topic", "text", "by", "role", "created", "updated"]) {
    assert.equal(short[name], NOTE[name]);
  }
  for (const [name, value] of Object.entries(MORE)) {
    assert.deepEqual([short[name], long[name]], [null, value]);
  }
  assert.equal(JSON.stringify(long.other), JSON.stringify({ new: { deep: [MARKER] } }));
});

test("a large id of a note keeps its digits", async (t) => {
  const id = "9223372036854775807";
  const client = clientFor(t, await falseServer(t, answer({ ...FOUND, notes: [{ ...NOTE, id }] })));
  const [note] = (await client.recall()).notes;
  assert.equal(note.id, BigInt(id));
  const server = await falseServer(t, answer(SAVED));
  await clientFor(t, server).forget(note.id, note.version);
  assert.match(server.requests[0], /"id":"?9223372036854775807"?,/);
});

test("a note without its writer is not valid", async (t) => {
  const wrong = [];
  for (const name of Object.keys(NOTE)) {
    wrong.push(without(NOTE, name));
    for (const value of [null, 1.5, [], {}, true]) wrong.push({ ...NOTE, [name]: value });
  }
  for (const name of Object.keys(MORE)) {
    for (const value of [null, 1, []]) wrong.push({ ...NOTE, [name]: value });
  }
  for (const pinned of [null, 1, "true"]) wrong.push({ ...NOTE, pinned });
  for (const id of ["0", 12, "012"]) wrong.push({ ...NOTE, id });
  for (const links of [null, "7", {}, [7], ["0"], ["7", null]]) wrong.push({ ...NOTE, links });
  for (const version of [0, -1, "3"]) wrong.push({ ...NOTE, version });
  for (const record of [null, "0", 7, "07", "orders/7"]) wrong.push({ ...NOTE, record });
  for (const cites of [null, "a/1", [1], {}]) wrong.push({ ...NOTE, cites });
  const bodies = wrong.map((note) => ({ ...FOUND, notes: [NOTE, note] }));
  for (const name of Object.keys(FOUND)) bodies.push(without(FOUND, name));
  for (const notes of [null, {}, [null], ["x"]]) bodies.push({ ...FOUND, notes });
  let body = null;
  const client = clientFor(t, await falseServer(t, () => answer(body)));
  for (body of bodies) await fails(sdk.ProtocolError, () => client.recall());
});

test("no part of a note is in a log", async (t) => {
  const note = { ...NOTE };
  for (const name of Object.keys({ ...NOTE, ...MORE })) {
    if (name !== "id" && name !== "version") note[name] = MARKER;
  }
  let notes = [note];
  const client = clientFor(t, await falseServer(t, () => answer({ ...FOUND, notes })));
  const found = await client.recall();
  assert.equal(found.notes[0].text, MARKER);
  for (const value of [found, found.notes, found.notes[0]]) {
    assert.ok(!inspect(value, { depth: 9 }).includes(MARKER));
  }
  assert.match(inspect(found.notes[0]), /id: 12, *\n? *version: 3/);
  // `fails` looks for the marker in the error.
  for (const wrong of [{ version: "x" }, { id: MARKER }, { by: [MARKER] }]) {
    notes = [note, { ...note, ...wrong }];
    await fails(sdk.ProtocolError, () => client.recall());
  }
});

test("recall is a read", async (t) => {
  const answers = [refusal(503, "busy", ["Retry-After: 0"]), null, answer(FOUND)];
  const server = await falseServer(t, (_, count) => answers[count - 1]);
  assert.equal((await clientFor(t, server, { writeKeys: true }).recall()).notes[0].id, 12);
  assert.equal(server.requests.length, 3);
  assert.ok(!server.requests.join("").includes("Idempotency-Key"));
  const silent = await falseServer(t, () => null);
  await fails(sdk.ConnectionFailed, () => clientFor(t, silent, { retries: 0 }).recall());
});

test("the limits of an answer hold for notes", async (t) => {
  const server = await falseServer(t, answer({ ...FOUND, notes: Array(200).fill(NOTE) }));
  const client = clientFor(t, server, { maxValues: 1000 });
  await fails(sdk.ProtocolError, () => client.recall(), "answer_too_large");
});

test("info tells if the server has the memory", async (t) => {
  let members = {};
  const client = clientFor(t, await falseServer(t, () => answer({ version: "9", ...members })));
  assert.equal((await client.info()).memory, false);
  for (const memory of [false, true]) {
    members = { memory };
    const info = await client.info();
    assert.deepEqual([info.memory, Object.keys(info.other)], [memory, []]);
  }
  members = { memory: 1 };
  await fails(sdk.ProtocolError, () => client.info());
});

async function memoryFor(t, options) {
  const server = await realServer(t, { content: "demo" });
  await clientFor(t, server).write([{ op: "create_memory" }]);
  const token = await server.addToken("agent", "write");
  return clientFor(t, { url: server.url, token }, options);
}

test("a note and its versions on a real server", async (t) => {
  const client = await memoryFor(t, { writeKeys: true });
  assert.equal((await client.info()).memory, true);
  const more = { also: "money back", source: "a call", until: "2099-01-02", pinned: true };
  const first = await client.remember("Refund_rule", "14 days.", { ...more, about: "customers" });
  assert.deepEqual([first.version, first.changed], [1, true]);
  const [note] = (await client.recall({ text: "Do I get my money back?" })).notes;
  assert.deepEqual([note.id, note.version, note.topic], [first.id, 1, "refund rule"]);
  assert.deepEqual([note.by, note.role, note.about], ["agent", "write", "customers"]);
  assert.deepEqual([note.pinned, note.source, note.links], [true, "a call", []]);
  assert.match(note.until, /^2099-01-02/);
  assert.deepEqual(Object.keys(note.other), []);

  const about = { about: "customers" };
  const second = { ...about, replaces: 1 };
  await fails(sdk.NoteExistsError, () => client.remember("refund rule", "30 days.", about));
  const saved = await client.remember("refund rule", "30 days.", second);
  assert.deepEqual([saved.id, saved.version], [first.id, 2]);
  // The same note a second time changes nothing.
  const again = await client.remember("refund rule", "30 days.", second);
  assert.deepEqual([again.version, again.changed], [2, false]);
  await fails(sdk.RecordChangedError, () => client.forget(note.id, 1));
  const tried = await client.dryRun([REMEMBER, { op: "forget", id: note.id, version: 2 }]);
  assert.deepEqual([tried.notes[0].id, tried.notes[0].changed], [null, true]);
  await client.forget(note.id, 2);
  await fails(sdk.RequestError, () => client.forget(note.id, 2), "record_not_found");
  assert.deepEqual((await client.recall({ text: "refund" })).notes, []);
});

test("links and vectors on a real server", async (t) => {
  const client = await memoryFor(t);
  const vector = (model, values) => ({ vector: new sdk.Vector(model, values) });
  const cats = await client.remember("cats", "They sleep.", vector("m", [0.9, 0.1]));
  const cars = await client.remember("cars", "They drive.", vector("m", [0.1, 0.9]));
  const linked = await client.remember("transfer", "It needs three days.", { links: [cats.id] });
  const near = (await client.recall(vector("m", new Float32Array([1, 0])))).notes;
  assert.equal(near[0].id, cats.id);
  assert.ok(near.some(({ id }) => id === cars.id));
  assert.deepEqual((await client.recall(vector("n", [1, 0]))).notes, []);
  const { notes } = await client.recall({ text: "transfer" });
  assert.deepEqual(
    notes.map(({ id, links }) => [id, links]),
    [
      [linked.id, [cats.id]],
      [cats.id, []],
    ],
  );
  for (const wrong of [[0, 0], Array(4097).fill(1)]) {
    await fails(sdk.RequestError, () => client.recall(vector("m", wrong)), "invalid_value");
  }
  await client.remember("large", "x", vector("m", Array(4096).fill(0.123456789)));
  const lost = () => client.remember("a", "b", { links: [999] });
  await fails(sdk.RequestError, lost, "record_not_found");
});

test("notes about one record on a real server", async (t) => {
  const client = await memoryFor(t);
  // In the demo, each order has a link to its customer.
  const { rows } = await client.query("orders | sort id | take 1 | select id, customer");
  const [[order, customer]] = rows;
  const cites = [`orders/${order}`];
  const options = { about: "customers", record: customer };
  const habit = await client.remember("habit", "Pays late.", { ...options, cites });
  const general = await client.remember("habit", "Most pay on time.", { about: "customers" });
  assert.notEqual(habit.id, general.id);
  const { notes, steps } = await client.recall({ about: "orders", record: order, steps: true });
  assert.deepEqual([notes[0].id, notes[0].record, notes[0].cites], [habit.id, customer, cites]);
  const way = [steps[2].note, steps[2].from, steps[1].record, steps[1].from, steps[0].record];
  assert.deepEqual(way, [habit.id, 1, `customers/${customer}`, 0, cites[0]]);
  const one = await client.recall({ ids: [general.id, 999] });
  assert.deepEqual([one.notes.map(({ id }) => id), one.steps], [[general.id], []]);
  await fails(sdk.RequestError, () => client.recall({ record: order }), "invalid_value");
  const lost = () => client.remember("a", "b", { cites: ["orders/999999"] });
  await fails(sdk.RequestError, lost, "record_not_found");
});
