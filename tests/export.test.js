// An export: its rows, its end, and each way in which rows can be missing.

import assert from "node:assert/strict";
import test from "node:test";
import { inspect } from "node:util";

import { MAX_LINE } from "../src/export.js";
import * as sdk from "../src/index.js";
import { outputOf, PACKAGE } from "./programs.js";
import {
  answer,
  clientFor,
  fails,
  falseServer,
  MARKER,
  OK,
  pause,
  realServer,
  REQUEST_ID,
} from "./support.js";

const HEAD = { columns: ["id", "total"], types: ["int", "decimal"] };
const ROWS = [
  ["981", "1874.35"],
  ["17", null],
];
const VALUES = [
  [981, "1874.35"],
  [17, null],
];
const KIND = "application/x-ndjson";

const lines = (...parts) => parts.map((part) => `${JSON.stringify(part)}\n`).join("");
const end = (rows) => ({ end: true, rows });
const GOOD = lines(HEAD, ...ROWS, end(2));

const chunk = (part) =>
  Buffer.concat([Buffer.from(`${part.length.toString(16)}\r\n`), part, Buffer.from("\r\n")]);

/** The head and the first chunks of an answer without its end. */
function start(text, { size, type = KIND } = {}) {
  const body = Buffer.from(text);
  const names = ["HTTP/1.1 200 OK", `Content-Type: ${type}`, "Transfer-Encoding: chunked"];
  names.push("Lobster-Api-Version: 1", `Lobster-Request-Id: ${REQUEST_ID}`, "", "");
  const parts = [Buffer.from(names.join("\r\n"))];
  const step = size ?? Math.max(body.length, 1);
  for (let at = 0; at < body.length; at += step) parts.push(chunk(body.subarray(at, at + step)));
  return Buffer.concat(parts);
}

const whole = (text, options) => Buffer.concat([start(text, options), Buffer.from("0\r\n\r\n")]);

/** Returns the rows that came, and the error or `null`. */
async function read(t, data, { extra, ...options } = {}) {
  const server = await falseServer(t, data, { extra });
  const client = clientFor(t, server, { retries: 0, ...options });
  const rows = [];
  let error = null;
  const run = async () => {
    for await (const row of await client.export("orders")) rows.push(row);
  };
  try {
    await run();
  } catch (caught) {
    if (!(caught instanceof sdk.LobsterError)) throw caught;
    error = await fails(sdk.LobsterError, () => Promise.reject(caught));
  }
  await client.close();
  server.close();
  return { rows, error };
}

const isStart = (rows) => assert.deepEqual(rows, VALUES.slice(0, rows.length));

test("the rows and their types", async (t) => {
  for (const size of [undefined, 1, 7]) {
    assert.deepEqual(await read(t, whole(GOOD, { size })), { rows: VALUES, error: null });
  }
  assert.deepEqual(await read(t, whole(lines(HEAD, end(0)))), { rows: [], error: null });
});

test("the request and the names", async (t) => {
  const server = await falseServer(t, whole(GOOD));
  const client = clientFor(t, server);
  const text = "orders | where id = $id";
  const found = await client.export(text, { id: 7 }, { zone: "Europe/Berlin" });
  assert.deepEqual([found.columns, found.types], [HEAD.columns, HEAD.types]);
  const records = [];
  for await (const record of found.records()) records.push({ ...record });
  assert.deepEqual(records[0], { id: 981, total: "1874.35" });
  const [request] = server.requests;
  assert.ok(request.startsWith("POST /v1/export HTTP/1.1\r\n"));
  const body = { query: text, params: { id: 7 }, zone: "Europe/Berlin" };
  assert.deepEqual(JSON.parse(request.split("\r\n\r\n")[1]), body);
  // The server can still work on the export, so its connection gets no other request.
  for await (const _ of await client.export("orders"));
  assert.equal(server.connections, 2);
  for (const options of [{ maxRows: 5 }, { zone: "UTC", rows: 1 }]) {
    await fails(sdk.ConfigError, () => client.export("orders", {}, options));
  }
  await fails(sdk.ConfigError, () => client.export(7));
  assert.equal(server.requests.length, 2);
});

test("no cut gives a normal end or a part of a row", async (t) => {
  const data = whole(GOOD, { size: 9 });
  const extra = (socket) => socket.end();
  for (let at = data.indexOf("\r\n\r\n") + 4; at < data.length; at += 1) {
    const { rows, error } = await read(t, data.subarray(0, at), { extra });
    assert.ok(error instanceof sdk.LobsterError, String(at));
    isStart(rows);
  }
});

test("a connection that breaks between two rows", async (t) => {
  const extra = async (socket) => {
    await pause(50);
    socket.resetAndDestroy();
  };
  const server = await falseServer(t, start(lines(HEAD, ROWS[0])), { extra });
  const rows = (await clientFor(t, server).export("orders"))[Symbol.asyncIterator]();
  assert.deepEqual((await rows.next()).value, VALUES[0]);
  const error = await fails(sdk.LobsterError, () => rows.next());
  assert.equal(error.operation, "export");
  // The loop never had a normal end, and nothing was sent again.
  assert.equal(server.requests.length, 1);
});

test("wrong lines", async (t) => {
  const wrong = {
    "no end": lines(HEAD, ...ROWS),
    "fewer rows": lines(HEAD, ...ROWS, end(3)),
    "more rows": lines(HEAD, ...ROWS, end(1)),
    "a row after the end": lines(HEAD, ...ROWS, end(2), ROWS[0]),
    "two ends": lines(HEAD, ...ROWS, end(2), end(2)),
    "a rest after the end": `${GOOD} `,
    "an empty line": `${lines(HEAD)}\n${lines(end(0))}`,
    "no line feed": GOOD.slice(0, -1),
    "an end that is false": lines(HEAD, { end: false, rows: 0 }),
    "an end without its number": lines(HEAD, { end: true }),
    "a number that is a bool": lines(HEAD, ROWS[0], { end: true, rows: true }),
    "a number that is a text": lines(HEAD, ROWS[0], { end: true, rows: "1" }),
    "an end two times": `${lines(HEAD)}{"end":true,"rows":1,"rows":0}\n`,
    "a second head": lines(HEAD, HEAD, end(0)),
    "a short row": lines(HEAD, ["1"], end(1)),
    "a long row": lines(HEAD, ["1", "2", "3"], end(1)),
    "two rows in one line": `${lines(HEAD)}["1","2"],["1","2"]\n${lines(end(2))}`,
    "a text": lines(HEAD, "row", end(1)),
    "a space": `${lines(HEAD)} ["1","2"]\n${lines(end(1))}`,
    "a value of another type": lines(HEAD, ["x", "1"], end(1)),
    "no JSON": `${lines(HEAD)}["1",\n${lines(end(1))}`,
    "a sign for the order of bytes": `\uFEFF${GOOD}`,
    "a head without types": lines({ columns: ["id"] }, end(0)),
    "fewer types": lines({ columns: ["id", "b"], types: ["int"] }, end(0)),
    "no head": lines(ROWS[0], end(1)),
    "only an end": lines(end(0)),
    nothing: "",
  };
  for (const [name, body] of Object.entries(wrong)) {
    const { rows, error } = await read(t, whole(body));
    assert.ok(error instanceof sdk.ProtocolError, `${name}: ${error}`);
    assert.equal(error.operation, "export");
    isStart(rows);
  }
  for (const type of ["application/json", "text/plain"]) {
    const { error } = await read(t, whole(GOOD, { type }));
    assert.ok(error instanceof sdk.ProtocolError);
  }
  // A trailer is a header after the check of the headers.
  const trailer = Buffer.concat([start(GOOD), Buffer.from("0\r\nA: b\r\n\r\n")]);
  const { error } = await read(t, trailer);
  assert.ok(error instanceof sdk.ProtocolError);
});

test("a name can come two times only in a json value", async (t) => {
  const head = lines({ columns: ["j", "f"], types: ["json", "file"] });
  const good = await read(t, whole(`${head}[{"a":1,"a":1.5},null]\n${lines(end(1))}`));
  assert.equal(good.error, null);
  assert.deepEqual({ ...good.rows[0][0] }, { a: 1.5 });
  const row = '[null,{"name":"a","name":"b"}]\n';
  const { error } = await read(t, whole(head + row + lines(end(1))));
  assert.equal(error.code, "repeated_name");
});

test("a line with an error", async (t) => {
  const secret = "a private text";
  for (const code of ["query_timeout", "internal", "a_new_code"]) {
    const line = { error: { code, message: secret, hint: "ask again" } };
    for (const body of [lines(HEAD, ROWS[0], line), lines(line)]) {
      const { rows, error } = await read(t, whole(body));
      assert.equal(error.constructor, sdk.ServerError);
      const { status, requestId } = error;
      assert.deepEqual([error.code, status, requestId], [code, null, REQUEST_ID]);
      const { message, hint } = error.serverMessage();
      assert.deepEqual([message, hint], [secret, "ask again"]);
      assert.ok(!inspect(error, { showHidden: true }).includes(secret));
      isStart(rows);
    }
  }
  const { error } = await read(t, whole(lines(HEAD, { error: "broken" })));
  assert.ok(error instanceof sdk.ProtocolError);
});

test("the client sends an export again only before the first line", async (t) => {
  const busy = answer({ error: { code: "busy", message: "m" } }, 503);
  const answers = [null, busy, whole(GOOD)];
  const server = await falseServer(t, (_, count) => answers[count - 1]);
  const rows = [];
  for await (const row of await clientFor(t, server).export("orders")) rows.push(row);
  assert.deepEqual(rows, VALUES);
  assert.equal(server.requests.length, 3);
  const short = await falseServer(t, whole(lines(HEAD, ROWS[0])));
  const found = await clientFor(t, short).export("orders");
  await fails(sdk.ProtocolError, async () => {
    for await (const _ of found);
  });
  assert.equal(short.requests.length, 1);
});

test("an answer that refuses the export", async (t) => {
  const body = { error: { code: "unknown_name", message: "m", start: 0, end: 6 } };
  const server = await falseServer(t, answer(body, 400));
  const client = clientFor(t, server);
  const error = await fails(sdk.RequestError, () => client.export("orders"), "unknown_name");
  assert.deepEqual(error.serverMessage().placeIn("orders"), [0, 6]);
  const large = await falseServer(t, answer(Buffer.alloc(18 << 20, " "), 400));
  await fails(sdk.ProtocolError, () => clientFor(t, large).export("orders"), "answer_too_large");
});

test("the rows are for one loop", async (t) => {
  const client = clientFor(t, await falseServer(t, whole(GOOD)));
  const loop = async (rows) => {
    for await (const _ of rows);
  };
  const found = await client.export("orders");
  await loop(found);
  await fails(sdk.ConfigError, () => loop(found), "already_read");
  await fails(sdk.ConfigError, () => loop(found.records()), "already_read");
  const closed = await client.export("orders");
  await closed.close();
  await fails(sdk.ConfigError, () => loop(closed), "export_closed");
  const left = await client.export("orders");
  const rows = left[Symbol.asyncIterator]();
  await rows.next();
  await left.close();
  // The row was there already, and still the loop has no normal end.
  await fails(sdk.ConfigError, () => rows.next(), "export_closed");
  const disposed = await client.export("orders");
  await disposed[Symbol.asyncDispose]();
  await fails(sdk.ConfigError, () => loop(disposed), "export_closed");
});

test("two columns with one name", async (t) => {
  const head = { columns: ["a", "a"], types: ["int", "int"] };
  const client = clientFor(t, await falseServer(t, whole(lines(head, ["1", "2"], end(1)))));
  const found = await client.export("orders");
  await fails(sdk.ProtocolError, async () => found.records(), "duplicate_columns");
  for await (const row of found) assert.deepEqual(row, [1, 2]);
});

/** A server that sends rows without an end. `size` is what it could send. */
async function endless(t) {
  const part = chunk(Buffer.from(lines(...ROWS).repeat(1000)));
  const state = { size: 0 };
  state.closed = new Promise((resolve) => {
    state.extra = (socket) => {
      socket.on("close", resolve);
      const send = () => {
        while (!socket.destroyed) {
          state.size += part.length;
          if (!socket.write(part)) break;
        }
      };
      socket.on("drain", send);
      send();
    };
  });
  state.server = await falseServer(t, start(lines(HEAD)), { extra: state.extra });
  return state;
}

test("a program that stops early closes the connection", { timeout: 20_000 }, async (t) => {
  const leave = {
    break: async (found) => {
      for await (const _ of found) break;
    },
    error: async (found) => {
      await assert.rejects(async () => {
        for await (const _ of found.records()) throw new RangeError();
      }, RangeError);
    },
    close: (found) => found.close(),
  };
  for (const [name, stop] of Object.entries(leave)) {
    await t.test(name, async (t) => {
      const { server, closed } = await endless(t);
      await stop(await clientFor(t, server).export("orders"));
      await closed;
    });
  }
});

test("close ends a loop that waits", { timeout: 20_000 }, async (t) => {
  const server = await falseServer(t, start(lines(HEAD)));
  const found = await clientFor(t, server).export("orders");
  const next = found[Symbol.asyncIterator]().next();
  await pause(20);
  await found.close();
  await fails(sdk.ConfigError, () => next, "export_closed");
});

test("the server waits for a slow program", { timeout: 20_000 }, async (t) => {
  const state = await endless(t);
  const found = await clientFor(t, state.server).export("orders");
  const rows = found[Symbol.asyncIterator]();
  await rows.next();
  await pause(300);
  const { size } = state;
  await pause(300);
  assert.equal(state.size, size);
  for (let count = 0; count < 100_000; count += 1) await rows.next();
  assert.ok(state.size > size || size > 2_000_000);
  await rows.return();
  await state.closed;
});

test("other calls work during an export", async (t) => {
  const reply = (request) => (request.startsWith("POST /v1/export ") ? whole(GOOD) : OK);
  const server = await falseServer(t, reply);
  const client = clientFor(t, server, { maxConnections: 1 });
  for await (const _ of await client.export("orders")) {
    assert.deepEqual((await client.query("things")).rows, [[1]]);
  }
  assert.equal(server.requests.length, 3);
});

test("the time limit and the signal", { timeout: 20_000 }, async (t) => {
  const extra = async (socket) => {
    for (let count = 0; count < 100 && !socket.destroyed; count += 1) {
      socket.write(chunk(Buffer.from("[")));
      await pause(50);
    }
  };
  const server = await falseServer(t, start(lines(HEAD, ROWS[0])), { extra });
  const client = clientFor(t, server);
  const begun = performance.now();
  const slow = (await client.export("orders", {}, { timeout: 400 }))[Symbol.asyncIterator]();
  await slow.next();
  const late = await fails(sdk.RequestTimeout, () => slow.next(), "timeout");
  assert.equal(late.operation, "export");
  assert.ok(performance.now() - begun < 2000);
  const controller = new AbortController();
  const { signal } = controller;
  const stopped = (await client.export("orders", {}, { signal }))[Symbol.asyncIterator]();
  await stopped.next();
  setTimeout(() => controller.abort(), 20);
  await fails(sdk.RequestAborted, () => stopped.next());
  // The work of the program counts too, also when the rows are already here.
  const quick = clientFor(t, await falseServer(t, whole(GOOD)));
  const rows = (await quick.export("orders", {}, { timeout: 200 }))[Symbol.asyncIterator]();
  await rows.next();
  const now = performance.now();
  while (performance.now() - now < 250);
  await fails(sdk.RequestTimeout, () => rows.next(), "timeout");
});

test("an export has 660 s without another limit", async (t) => {
  const times = [];
  const { setTimeout: start } = globalThis;
  const mock = t.mock.method(globalThis, "setTimeout", (run, time, ...more) => {
    times.push(time);
    return start(run, time, ...more);
  });
  const client = clientFor(t, await falseServer(t, whole(GOOD)), { timeout: 1000 });
  for await (const _ of await client.export("orders"));
  mock.mock.restore();
  assert.ok(times.includes(660_000));
  assert.ok(!times.includes(1000));
});

test("a line that is too long", async (t) => {
  const head = start(lines(HEAD));
  const long = `["${"a".repeat(MAX_LINE + 10)}`;
  for (const tail of ["", '","1"]\n']) {
    const data = Buffer.concat([head, chunk(Buffer.from(long + tail))]);
    const { rows, error } = await read(t, data);
    assert.deepEqual([rows, error.code], [[], "answer_too_large"]);
  }
  // A long row that the server can send.
  const text = "é".repeat(4 << 20);
  const body = lines({ columns: ["t"], types: ["string"] }, [text], end(1));
  const { rows, error } = await read(t, whole(body, { size: 100_000 }));
  assert.equal(error, null);
  assert.ok(rows[0][0] === text);
});

test("the limits for values hold for each line", async (t) => {
  const head = { columns: ["j"], types: ["json"] };
  const row = (size) => [Array(size).fill(1)];
  const many = lines(head, ...Array(5).fill(row(900)), end(5));
  const good = await read(t, whole(many), { maxValues: 1000 });
  assert.deepEqual([good.rows.length, good.error], [5, null]);
  const wrong = await read(t, whole(lines(head, row(2000), end(1))), { maxValues: 1000 });
  assert.deepEqual([wrong.rows, wrong.error.code], [[], "answer_too_large"]);
});

test("nothing private in the text of an export", async (t) => {
  const head = { columns: ["salary"], types: ["int"] };
  const client = clientFor(t, await falseServer(t, whole(lines(head, end(0)))));
  const found = await client.export("orders | where a = 'b'");
  assert.equal(inspect(found), "Export { 1 columns }");
  const text = inspect(found, { showHidden: true, customInspect: false, depth: 9 });
  assert.ok(!text.includes(MARKER) && !text.includes("where"));
  await found.close();
});

test("the program can end while an export is open", { timeout: 20_000 }, async (t) => {
  const { server } = await endless(t);
  const code = `
    import { Client } from "./src/index.js";
    const client = new Client(process.env.URL, "${MARKER}");
    for await (const row of await client.export("orders")) {
      console.log(row[0]);
      break;
    }
    const other = await client.export("orders");
    console.log(other.columns.length);`;
  const parts = ["--input-type=module", "-e", code];
  const output = await outputOf("node", parts, { cwd: PACKAGE, variables: { URL: server.url } });
  assert.equal(output, "981\n2");
});

test("an export from a real server", async (t) => {
  const client = clientFor(t, await realServer(t));
  const count = 30_000;
  const fields = [
    { name: "n", type: "int" },
    { name: "t", type: "string" },
  ];
  const changes = Array.from({ length: count }, (_, n) => ({
    op: "insert",
    collection: "things",
    record: { n, t: "x".repeat(50) },
  }));
  await client.load(changes, { create: { collection: "things", fields } });
  let next = 0;
  for await (const [n] of await client.export("things | sort n | select n, t")) {
    if (n !== next) assert.equal(n, next);
    next += 1;
  }
  assert.equal(next, count);
  // The next export works, so the server knows that this one is over.
  for await (const _ of await client.export("things")) break;
  for await (const row of await client.export("things | agg count()")) {
    assert.deepEqual(row, [count]);
  }
  await fails(sdk.RequestError, () => client.export("nothing"), "unknown_name");
});
