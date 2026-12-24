// `expected` and `edit`: two programs never replace each other's change without a word.

import assert from "node:assert/strict";
import { connect } from "node:net";
import test from "node:test";

import * as sdk from "../src/index.js";
import {
  answer,
  clientFor,
  fails,
  falseServer,
  MARKER,
  pause,
  realServer,
  REQUEST_ID,
  result,
  shown,
} from "./support.js";

const SCHEMA = [
  {
    op: "create_collection",
    collection: "people",
    fields: [{ name: "s", type: "string" }],
  },
  {
    op: "create_collection",
    collection: "things",
    fields: [
      { name: "n", type: "int" },
      { name: "d", type: "decimal" },
      { name: "f", type: "float" },
      { name: "s", type: "string" },
      { name: "m", type: "money EUR" },
      { name: "b", type: "bool" },
      { name: "day", type: "date" },
      { name: "at", type: "timestamp" },
      { name: "meet", type: "appointment" },
      { name: "kind", type: "choice [new, old]" },
      { name: "owner", type: "link people" },
      { name: "j", type: "json" },
      { name: "scan", type: "file" },
    ],
  },
];
const FIELDS = ["n", "d", "f", "s", "m", "b", "day", "at", "meet", "kind", "owner"];
const PRIVATE = "PRIVATE-7341";
const SAVED = answer({ committed: true, inserted_ids: [], change: 2 });
const REFUSED = { error: { code: "record_changed", message: "changed", position: 1 } };
const CHANGED = answer(REFUSED, 409);

const update = (id, record, more) => [{ op: "update", collection: "things", id, record, ...more }];
const isRead = (request) => request.startsWith("POST /v1/query ");
const bodyOf = (request) => request.slice(request.indexOf("\r\n\r\n") + 4);
const never = () => assert.fail("the function must not run");
const addOne = ({ n }) => ({ n: n + 1 });

async function real(t) {
  const server = await realServer(t);
  const client = clientFor(t, server);
  await client.write(SCHEMA);
  const add = async (record) => {
    const change = { op: "insert", collection: "things", record };
    return (await client.write([change])).insertedIds[0];
  };
  const value = async (id, name) => {
    const { rows } = await client.query(`things | where id = $id | select ${name}`, { id });
    return rows[0][0];
  };
  return { server, client, add, value };
}

test("one of two writes with the same expected wins", async (t) => {
  const { server, client, add, value } = await real(t);
  const other = clientFor(t, server);
  const id = await add({ n: 0 });
  for (let n = 0; n < 100; n += 1) {
    const change = update(id, { n: n + 1 }, { expected: { n } });
    const found = await Promise.allSettled([client.write(change), other.write(change)]);
    const statuses = found.map(({ status }) => status).sort();
    assert.deepEqual(statuses, ["fulfilled", "rejected"]);
    const { reason } = found.find(({ status }) => status === "rejected");
    assert.ok(reason instanceof sdk.RecordChangedError);
  }
  assert.equal(await value(id, "n"), 100);
  const both = [client.write(update(id, { n: 1 })), other.write(update(id, { n: 2 }))];
  await Promise.all(both);
});

test("a delete and a dry run compare too", async (t) => {
  const { client, add } = await real(t);
  const id = await add({ n: 1 });
  const remove = (n) => [{ op: "delete", collection: "things", id, expected: { n } }];
  for (const call of ["write", "dryRun"]) {
    const error = await fails(sdk.RecordChangedError, () => client[call](remove(2)));
    assert.deepEqual([error.code, error.status], ["record_changed", 409]);
    assert.ok(!(error instanceof sdk.RequestError));
    assert.equal(error.serverMessage().position, 1);
  }
  await client.write(remove(1));
});

test("clients that add one lose nothing", async (t) => {
  const { server, add, value } = await real(t);
  const id = await add({ n: 0 });
  const work = async (client) => {
    for (let count = 0; count < 10; ) {
      try {
        await client.edit("things", id, ["n"], addOne);
        count += 1;
      } catch (error) {
        // Five runs were not sufficient, and nothing was saved.
        if (!(error instanceof sdk.RecordChangedError)) throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: 5 }, () => work(clientFor(t, server))));
  assert.equal(await value(id, "n"), 50);
});

test("changes to different fields both stay", async (t) => {
  const { server, client, add, value } = await real(t);
  const other = clientFor(t, server);
  const id = await add({ n: 1, s: "a" });
  for (let n = 0; n < 20; n += 1) {
    await Promise.all([
      client.edit("things", id, ["n"], () => ({ n })),
      other.edit("things", id, ["s"], () => ({ s: String(n) })),
    ]);
    assert.deepEqual([await value(id, "n"), await value(id, "s")], [n, String(n)]);
  }
});

test("each type comes back as it was read", async (t) => {
  const { client, add, value } = await real(t);
  const person = { op: "insert", collection: "people", record: { s: "Ada" } };
  const [owner] = (await client.write([person])).insertedIds;
  const full = {
    n: 2n ** 63n - 1n,
    d: "12345678901234567890.123456789",
    f: 0.1 + 0.2,
    s: '"é😀\\ \u2028\x00',
    m: "0.10",
    b: false,
    day: "2026-12-24",
    at: "2026-01-02T03:04:05.123456Z",
    meet: "2026-01-02T03:04:00[Europe/Berlin]",
    kind: "old",
    owner,
  };
  const others = [5e-324, 1e300, -0, 1e22, 100].map((f) => ({ f }));
  for (const record of [full, {}, ...others]) {
    const id = await add(record);
    let runs = 0;
    const change = (one) => {
      runs += 1;
      assert.deepEqual(Object.keys(one), FIELDS);
      // The client keeps the values that it read.
      for (const name of FIELDS) delete one[name];
      return { s: "new" };
    };
    const saved = await client.edit("things", id, FIELDS, change, { reason: `why ${id}` });
    const [newest] = (await client.history({ limit: 1 })).entries;
    assert.deepEqual([newest.change, newest.reason], [saved.change, `why ${id}`]);
    assert.deepEqual([runs, await value(id, "s")], [1, "new"]);
  }
  const id = await add({ n: 1, d: "1.50" });
  const change = (one) => Object.assign(one, { d: "3" });
  await client.edit("things", id, ["n", "d"], change);
  assert.deepEqual([await value(id, "n"), await value(id, "d")], [1, "3"]);
});

// The server of 53f76d8 writes this number with 309 digits, and does not read them again.
test("the largest float comes back", { todo: "needs a newer server" }, async (t) => {
  const { client, add } = await real(t);
  const id = await add({ f: Number.MAX_VALUE });
  await client.edit("things", id, ["f"], () => ({ f: 1 }));
});

test("a missing record, a file, a json and a computed field", async (t) => {
  const { client, add, value } = await real(t);
  const missing = () => client.edit("things", 99, ["n"], never);
  const error = await fails(sdk.RequestError, missing, "record_not_found");
  assert.equal(error.operation, "edit");
  const id = await add({ n: 1, j: { a: 1 } });
  for (const name of ["j", "scan"]) {
    await fails(sdk.ConfigError, () => client.edit("things", id, ["n", name], never));
  }
  const computed = [{ name: "twice", expression: "n * 2" }];
  await client.write([{ op: "set_computed", collection: "things", computed }]);
  let runs = 0;
  const change = () => ({ twice: (runs += 1) });
  await fails(
    sdk.RequestError,
    () => client.edit("things", id, ["twice"], change),
    "invalid_value",
  );
  assert.deepEqual([runs, await value(id, "n")], [1, 1]);
});

/** Gives a request to the real server, and returns its complete answer. */
function forward(port, request) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(request));
    let data = "";
    socket.on("error", reject).on("data", (part) => {
      data += part.toString("latin1");
      const end = data.indexOf("\r\n\r\n");
      const length = /content-length: (\d+)/i.exec(data.slice(0, Math.max(end, 0)));
      if (!length || data.length < end + 4 + Number(length[1])) return;
      socket.destroy();
      // The false server in between adds the header again.
      const plain = data.replace(/\r\nlobster-request-check: [0-9a-f]{32}/i, "");
      resolve(Buffer.from(plain, "latin1"));
    });
  });
}

test("a counter with cut connections", async (t) => {
  const { server, add, value } = await real(t);
  const id = await add({ n: 0 });
  const between = await falseServer(t, async (request, count) => {
    if (isRead(request)) return forward(server.port, request);
    // Of three writes, one is saved without an answer, and one does not arrive.
    const sent = count % 3 === 1 ? null : await forward(server.port, request);
    return count % 3 === 0 ? null : sent;
  });
  const client = clientFor(t, between, {}, server.token);
  let [certain, unknown] = [0, 0];
  for (let round = 0; round < 30; round += 1) {
    try {
      await client.edit("things", id, ["n"], addOne);
      certain += 1;
    } catch (error) {
      assert.ok(error instanceof sdk.UnknownOutcomeError);
      unknown += 1;
    }
  }
  const n = await value(id, "n");
  assert.ok(certain > 0 && unknown > 0 && certain <= n && n <= certain + unknown);
});

// The rules of `edit` with a server that answers as the test wants.

const recordOf = (value = "1", type = "int", name = "n") =>
  answer(result([[value]], [type], [name]));

/** Gives `writes` one after the other, and the last one again and again. */
async function serve(t, writes, read = recordOf(), options = {}) {
  const left = [...writes];
  const reply = (request) => {
    if (isRead(request)) return read;
    return left.length > 1 ? left.shift() : left[0];
  };
  const server = await falseServer(t, reply, options);
  const writesOf = () => server.requests.filter((one) => !isRead(one)).map(bodyOf);
  return { server, client: clientFor(t, server, { retries: 1 }), writesOf };
}

test("the requests of edit", async (t) => {
  const row = result([["7", "24.50", '"é\\']], ["int", "decimal", "string"], ["n", "d", "s"]);
  // The same values, but not as JavaScript writes them.
  const text = JSON.stringify(row).replace('"7"', String.raw`"\u0037"`).replace("[[", "[ [\n ");
  const float = JSON.stringify(result([["x"]], ["float"], ["n"])).replace('"x"', "1.50E+0");
  const cases = [
    [text, ["n", "d", "s"], String.raw`"n":"\u0037","d":"24.50","s":"\"é\\"`],
    [float, ["n"], '"n":1.50E+0'],
  ];
  for (const [body, fields, expected] of cases) {
    const { server, client } = await serve(t, [SAVED], answer(Buffer.from(body)));
    await client.edit("bills", 7, fields, () => ({ n: 2 }), { reason: "why" });
    const [read, write] = server.requests.map(bodyOf);
    assert.deepEqual(JSON.parse(read), {
      query: `bills | where id = $id | select ${fields.join(", ")}`,
      params: { id: 7 },
      max_rows: 1,
    });
    const start = '{"changes":[{"op":"update","collection":"bills","id":7,"expected":{';
    assert.equal(write, `${start}${expected}},"record":{"n":2}}],"reason":"why"}`);
  }
});

test("wrong arguments send nothing", async (t) => {
  const { server, client } = await serve(t, [SAVED]);
  const bad = ["", "id", "ID", "a b", "a|b", "a,b", "a.b", "1a", "a#", "a\n", "$a", '"a"', "true"];
  bad.push("Desc", "a".repeat(101), "é".repeat(51), "a\u2028", "\ud800", null, 1, ["a"]);
  for (const name of bad) {
    await fails(sdk.ConfigError, () => client.edit("bills", 1, ["n", name], never));
    await fails(sdk.ConfigError, () => client.edit(name, 1, ["n"], never));
  }
  const others = [
    [1, [], never],
    [1, "n", never],
    [1, undefined, never],
    [1, ["n", "s", "n"], never],
    [1, ["n"], null],
    [0, ["n"], never],
    ["1", ["n"], never],
    [2 ** 53, ["n"], never],
    [1, ["n"], never, { timeout: 0 }],
    [1, ["n"], never, { signal: 1 }],
    [1, ["n"], never, { retries: 1 }],
    [1, ["n"], never, null],
  ];
  for (const parts of others) {
    await fails(sdk.ConfigError, () => client.edit("bills", ...parts));
  }
  assert.equal(server.connections, 0);
});

test("a name can have letters of each language", async (t) => {
  const names = ["größe", "_x", "名前", "ordre2", "true_", "नाम", "constructor", "__proto__"];
  const read = answer(result([names.map(() => "1")], names.map(() => "int"), names));
  const { client, writesOf } = await serve(t, [SAVED], read);
  let seen = null;
  await client.edit("größe", 1, names, (one) => {
    seen = one;
    return { größe: 2 };
  });
  assert.deepEqual(Object.keys(seen), names);
  const expected = Object.keys(JSON.parse(writesOf()[0]).changes[0].expected);
  assert.deepEqual(expected, names);
  assert.equal({}.polluted, undefined);
});

test("a wrong type or a wrong answer stops before the function", async (t) => {
  for (const [type, value] of [["file", null], ["json", null], ["vector", "1"], ["", "1"]]) {
    const { server, client } = await serve(t, [SAVED], recordOf(value, type));
    await fails(sdk.ConfigError, () => client.edit("b", 1, ["n"], never));
    assert.equal(server.requests.length, 1, type);
  }
  const two = answer(result([["1"], ["2"]], ["int"], ["n"]));
  for (const read of [recordOf("1", "int", "m"), two, recordOf("x")]) {
    const { client, writesOf } = await serve(t, [SAVED], read);
    await fails(sdk.ProtocolError, () => client.edit("b", 1, ["n"], never));
    assert.deepEqual(writesOf(), []);
  }
});

test("a lost answer to the read is no unknown outcome", async (t) => {
  let server = await falseServer(t, null);
  const edit = (options) => clientFor(t, server).edit("b", 1, ["n"], never, options);
  await fails(sdk.ConnectionFailed, () => edit());
  assert.ok(server.requests.every(isRead));
  server = await falseServer(t, () => pause(500, null));
  await fails(sdk.RequestTimeout, () => edit({ timeout: 100 }));
});

test("record_changed starts the function again", async (t) => {
  const { server, client, writesOf } = await serve(t, [CHANGED, CHANGED, SAVED]);
  let runs = 0;
  const saved = await client.edit("b", 1, ["n"], () => ({ n: (runs += 1) }));
  assert.deepEqual([saved.change, runs], [2, 3]);
  assert.deepEqual(server.requests.map(isRead), [true, false, true, false, true, false]);
  const records = writesOf().map((body) => JSON.parse(body).changes[0].record.n);
  assert.deepEqual(records, [1, 2, 3]);
});

test("five runs and their waits", async (t) => {
  const { client, writesOf } = await serve(t, [CHANGED], recordOf(PRIVATE, "string"));
  t.mock.method(Math, "random", () => 0.999);
  const times = [];
  const change = () => {
    times.push(performance.now());
    return { n: PRIVATE };
  };
  const edit = () => client.edit("b", 1, ["n"], change);
  const error = await fails(sdk.RecordChangedError, edit, "record_changed");
  assert.deepEqual([times.length, writesOf().length, error.operation], [5, 5, "edit"]);
  [20, 40, 80, 160].forEach((wait, at) => {
    const time = times[at + 1] - times[at];
    assert.ok(time >= wait - 2, `${time} ms before run ${at + 2}`);
  });
  assert.ok(!shown(error).includes(PRIVATE));
});

test("a lost answer to the write ends it", async (t) => {
  // The next answer would be record_changed. It would prove nothing.
  const wrongCheck = Buffer.from(
    CHANGED.toString().replace("\r\n", `\r\nLobster-Request-Check: ${REQUEST_ID}\r\n`),
  );
  const answers = {
    closed: null,
    half: CHANGED.subarray(0, -5),
    proxy: answer(REFUSED, 409, [], { isLobster: false }),
    "wrong check": wrongCheck,
  };
  for (const [name, lost] of Object.entries(answers)) {
    // The connection also closes after the read, so the write uses a new one.
    const options = name === "half" ? { extra: (socket) => socket.end() } : {};
    const reply = (request) => (isRead(request) ? recordOf() : lost);
    const server = await falseServer(t, reply, options);
    const client = clientFor(t, server, { retries: 5 });
    let runs = 0;
    const edit = () => client.edit("b", 1, ["n"], () => ({ n: (runs += 1) }), { timeout: 700 });
    await fails(sdk.UnknownOutcomeError, edit, "unknown_outcome");
    const writes = server.requests.filter((one) => !isRead(one));
    assert.deepEqual([runs, writes.length], [1, 1], name);
  }
});

test("an error of the function ends it", async (t) => {
  const { client: other } = await serve(t, [CHANGED]);
  const inner = await fails(sdk.RecordChangedError, () => other.write(update(1, { n: 1 })));
  for (const error of [new Error("mine"), inner, "a text", undefined]) {
    const { server, client } = await serve(t, [SAVED]);
    let runs = 0;
    const edit = client.edit("b", 1, ["n"], () => {
      runs += 1;
      throw error;
    });
    const [found] = await Promise.allSettled([edit]);
    assert.equal(found.status, "rejected");
    assert.equal(found.reason, error);
    assert.deepEqual([runs, server.requests.length], [1, 1]);
  }
});

test("what the function returns", async (t) => {
  const { client, writesOf } = await serve(t, [SAVED]);
  const wrong = {
    "another field": () => ({ n: 1, [PRIVATE]: 1 }),
    "the id": () => ({ id: 1 }),
    "a list": () => [1],
    "an empty list": () => [],
    "a text": () => "n",
    true: () => true,
    zero: () => 0,
    "a map": () => new Map([["n", 1]]),
    undefined: () => ({ n: undefined }),
    "a promise": async () => ({ n: 2 }),
    // Without care, this one would stop the whole program.
    "a promise that fails": async () => {
      throw new Error(PRIVATE);
    },
    "too much": () => ({ n: "x".repeat(4 << 20) }),
  };
  for (const [name, change] of Object.entries(wrong)) {
    const error = await fails(sdk.ConfigError, () => client.edit("b", 1, ["n"], change));
    assert.equal(error.operation, "edit", name);
    assert.ok(!error.message.includes(PRIVATE), name);
  }
  for (const change of [() => null, () => undefined, () => ({}), () => Object.create(null)]) {
    assert.equal(await client.edit("b", 1, ["n"], change), null);
  }
  await pause(20);
  assert.deepEqual(writesOf(), []);
});

test("the time limit is for all runs", async (t) => {
  const { client, writesOf } = await serve(t, [CHANGED]);
  const slow = () => {
    const end = performance.now() + 150;
    while (performance.now() < end);
    return { n: 2 };
  };
  const start = performance.now();
  const edit = (change, timeout) => () => client.edit("b", 1, ["n"], change, { timeout });
  const late = await fails(sdk.RequestTimeout, edit(slow, 400), "timeout");
  assert.ok(performance.now() - start < 1000);
  assert.match(late.message, /nothing was saved/);
  assert.ok(writesOf().length < 4);
  // The next wait would be longer than the time that is left.
  t.mock.method(Math, "random", () => 1000);
  const count = writesOf().length;
  const error = await fails(sdk.RequestTimeout, edit(() => ({ n: 2 }), 5000), "timeout");
  assert.match(error.message, /nothing was saved/);
  assert.equal(writesOf().length, count + 1);
});

test("a signal works during and between the runs", async (t) => {
  const stopAfter = async (server, count, code) => {
    const controller = new AbortController();
    const { signal } = controller;
    const client = clientFor(t, server);
    const edit = fails(
      sdk.RequestAborted,
      () => client.edit("b", 1, ["n"], () => ({ n: 2 }), { signal }),
      code,
    );
    while (server.requests.length < count) await pause(5);
    await pause(50);
    controller.abort(MARKER);
    assert.equal((await edit).operation, "edit");
    assert.equal(server.requests.length, count);
  };
  await stopAfter(await falseServer(t, () => pause(1000, null)), 1, "aborted");
  const slow = (one) => (isRead(one) ? recordOf() : pause(1000, null));
  await stopAfter(await falseServer(t, slow), 2, "unknown_outcome");
  t.mock.method(Math, "random", () => 500);
  await stopAfter((await serve(t, [CHANGED])).server, 2, "aborted");
  const stopped = { signal: AbortSignal.abort() };
  const { server, client } = await serve(t, [SAVED]);
  await fails(sdk.RequestAborted, () => client.edit("b", 1, ["n"], never, stopped), "aborted");
  assert.equal(server.connections, 0);
});
