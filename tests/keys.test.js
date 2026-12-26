// A write with a key goes out again after a lost answer, and only then. After each case, the tests
// look at the requests of the server and at what the program was told.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";

import { clocks } from "../src/clocks.js";
import * as sdk from "../src/index.js";
import { PACKAGE, run } from "./programs.js";
import { answer, checkOf, clientFor, fails, falseServer, pause, result } from "./support.js";
import { MARKER, shown, withCheck, WRITE } from "./support.js";

const SAVED = answer({ committed: true, inserted_ids: ["7"], change: 2 });
const REPEATED = answer(
  { committed: true, inserted_ids: ["0", "8"], change: 2, defaults_complete: false },
  200,
  ["Lobster-Replayed: yes"],
);
const RECORD = answer(result([["1", "1"]], ["int", "int"], ["id", "n"]));
const PROXY = (status) => Buffer.from(`HTTP/1.1 ${status} X\r\nContent-Length: 0\r\n\r\n`);

const refusal = (status, code) => answer({ error: { code, message: "x" } }, status);
const info = (seconds = 3600, more = {}) =>
  answer({ name: "lobsterdb", idempotency: seconds === null ? null : { seconds }, ...more });
const INFO = info();

const isInfo = (request) => request.startsWith("GET /v1/info ");
const isWrite = (request) => request.startsWith("POST /v1/write ");
const kindOf = (request) => (isInfo(request) ? "i" : isWrite(request) ? "W" : "r");
const kindsOf = ({ requests }) => requests.map(kindOf).join("");
const keysOf = ({ requests }) =>
  requests.flatMap((one) => /\r\nIdempotency-Key: ([^\r\n]*)\r\n/.exec(one)?.[1] ?? []);
const bodyOf = (request) => request.slice(request.indexOf("\r\n\r\n"));

/**
 * Gives the answers one after the other, and the last one again and again. An answer can be a
 * function, which runs first. `null` closes the connection.
 */
async function serve(t, writes, infos = [INFO], options = {}) {
  const left = { i: [...infos], W: [...writes], r: [RECORD] };
  const reply = (request) => {
    const answers = left[kindOf(request)];
    const found = answers.length > 1 ? answers.shift() : answers[0];
    return typeof found === "function" ? found(request) : found;
  };
  const server = await falseServer(t, reply, options);
  const more = { writeKeys: true, ...options.client };
  return { server, client: clientFor(t, server, more) };
}

async function unknown(action) {
  const error = await fails(sdk.UnknownOutcomeError, action, "unknown_outcome");
  assert.equal(error.status, null);
  return error;
}

test("without the option there is one request", async (t) => {
  const { client, server } = await serve(t, [null, SAVED], [INFO], {
    client: { writeKeys: undefined },
  });
  await unknown(() => client.write(WRITE));
  assert.equal((await client.write(WRITE)).replayed, false);
  assert.deepEqual([kindsOf(server), keysOf(server)], ["WW", []]);
  assert.throws(() => clientFor(t, server, { writeKeys: 1 }), sdk.ConfigError);
});

test("the repeat has the same key and the same bytes", async (t) => {
  const { client, server } = await serve(t, [null, REPEATED]);
  const saved = await client.write(WRITE);
  assert.deepEqual(saved.insertedIds, [null, 8]);
  assert.deepEqual([saved.replayed, saved.defaultsComplete], [true, false]);
  assert.equal(kindsOf(server), "iWiW");
  const [one, two] = server.requests.filter(isWrite);
  assert.equal(bodyOf(one), bodyOf(two));
  const [first, second] = keysOf(server);
  assert.equal(first, second);
  assert.match(first, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(new Set(server.requests.map(checkOf)).size, 4);
  // The repeat has a connection of its own, and not the one of the question.
  assert.equal(server.connections, 3);
});

test("an answer that ends too early", async (t) => {
  let isFirst = true;
  const { client, server } = await serve(t, [SAVED.subarray(0, -5), SAVED], [INFO], {
    extra: (socket) => {
      if (kindsOf(server).endsWith("W") && isFirst) {
        isFirst = false;
        socket.end();
      }
    },
  });
  assert.deepEqual((await client.write(WRITE)).insertedIds, [7]);
  assert.equal(kindsOf(server), "iWiW");
});

test("an answer without the value of the request", async (t) => {
  const right = (data) => (request) => withCheck(data, checkOf(request));
  const others = [200, 302, 400, 409, 500, 502, 503, 504].map(PROXY);
  for (const other of [...others, Buffer.from("no HTTP\r\n\r\n")]) {
    const options = { hasCheck: false };
    const { client, server } = await serve(t, [other, right(SAVED)], [right(INFO)], options);
    assert.equal((await client.write(WRITE)).change, 2);
    assert.equal(kindsOf(server), "iWiW");
  }
});

test("an answer with the value ends it", async (t) => {
  const isUnknown = [sdk.UnknownOutcomeError, "unknown_outcome"];
  const cases = [
    [refusal(409, "key_reused"), sdk.RequestError, "key_reused"],
    [refusal(503, "busy"), sdk.BusyError, "busy"],
    [refusal(507, "disk_full"), sdk.ServerError, "disk_full"],
    [refusal(401, "unauthorized"), sdk.AuthError, "unauthorized"],
    [refusal(500, "internal"), ...isUnknown],
    [answer(Buffer.from("{")), ...isUnknown],
    [answer({}, 502, [], { isLobster: false }), ...isUnknown],
    [answer({}, 200, ["Content-Encoding: gzip"]), ...isUnknown],
  ];
  for (const [data, Kind, code] of cases) {
    const { client, server } = await serve(t, [data]);
    const error = await fails(Kind, () => client.write(WRITE), code);
    assert.equal(error.constructor, Kind);
    assert.equal(kindsOf(server), "iW");
  }
});

test("a broken part of an answer with the value ends it", async (t) => {
  const head = "HTTP/1.1 200 X\r\nContent-Type: application/json\r\n";
  const broken = Buffer.from(`${head}Transfer-Encoding: chunked\r\n\r\n2\r\n{}\r\nzz\r\n`);
  const { client, server } = await serve(t, [broken]);
  await unknown(() => client.write(WRITE));
  assert.equal(kindsOf(server), "iW");
});

test("after a lost answer, only a success counts", async (t) => {
  const cases = [
    [401, "unauthorized"],
    [409, "record_changed"],
    [409, "key_reused"],
    [503, "busy"],
    [500, "internal"],
  ];
  for (const [status, code] of cases) {
    const { client, server } = await serve(t, [null, refusal(status, code)]);
    const error = await unknown(() => client.write(WRITE));
    assert.ok(!error.message.includes(code));
    assert.equal(error.serverMessage(), null);
    assert.equal(kindsOf(server), "iWiW");
  }
});

test("there are three tries", async (t) => {
  const { client, server } = await serve(t, [null]);
  await unknown(() => client.write(WRITE));
  assert.equal(kindsOf(server), "iWiWiW");
  assert.equal(new Set(keysOf(server)).size, 1);
});

test("a silent server gets no repeat", async (t) => {
  const { client, server } = await serve(t, [() => new Promise(() => {})]);
  const error = await unknown(() => client.write(WRITE, { timeout: 200 }));
  assert.equal(error.reason, "timeout");
  assert.equal(kindsOf(server), "iW");
});

test("a server without keys", async (t) => {
  const others = [answer({ name: "lobsterdb" }), answer({ idempotency: {} })];
  const refusals = [refusal(404, "not_found"), refusal(403, "not_allowed")];
  for (const data of [info(null), ...others, ...refusals]) {
    const { client, server } = await serve(t, [SAVED, null], [data]);
    assert.equal((await client.write(WRITE)).change, 2);
    await unknown(() => client.write(WRITE));
    // The client asks one time, sends no key and repeats nothing.
    assert.deepEqual([kindsOf(server), keysOf(server)], ["iWW", []]);
  }
});

test("other members of the question do not count", async (t) => {
  const odd = { version: null, schema_changes: "x", limits: [], name: 5, new: { a: 1 } };
  for (const more of [odd, {}]) {
    const data = answer({ idempotency: { seconds: 3600 }, ...more });
    const { client, server } = await serve(t, [SAVED], [data]);
    assert.equal((await client.write(WRITE)).change, 2);
    assert.deepEqual([kindsOf(server), keysOf(server).length], ["iW", 1]);
  }
});

test("an error of the question sends no write", async (t) => {
  const cases = [
    [refusal(401, "unauthorized"), sdk.AuthError],
    [refusal(500, "internal"), sdk.ServerError],
    [info(0), sdk.ProtocolError],
    [answer({ idempotency: { seconds: "3600" } }), sdk.ProtocolError],
    [answer({ idempotency: true }), sdk.ProtocolError],
  ];
  for (const [data, Kind] of cases) {
    const { client, server } = await serve(t, [SAVED], [data, INFO]);
    const error = await fails(Kind, () => client.write(WRITE));
    assert.deepEqual([error.constructor, error.operation], [Kind, "write"]);
    assert.equal(kindsOf(server), "i");
    // The error is not kept.
    assert.equal((await client.write(WRITE)).change, 2);
    assert.equal(kindsOf(server), "iiW");
  }
});

test("the question before a repeat", async (t) => {
  for (const data of [info(null), refusal(404, "not_found"), refusal(500, "internal")]) {
    const { client, server } = await serve(t, [null, SAVED], [INFO, data]);
    await unknown(() => client.write(WRITE));
    assert.equal(kindsOf(server), "iWi");
  }
  const other = info(3600, { instance: "f".repeat(32) });
  const { client } = await serve(t, [null, SAVED], [INFO, other]);
  assert.equal((await client.write(WRITE)).change, 2);
});

test("only a write has a key", async (t) => {
  const server = await falseServer(t, refusal(400, "invalid_request"));
  const client = clientFor(t, server, { writeKeys: true });
  const file = { name: "a", content: Buffer.from("a") };
  await fails(sdk.RequestError, () => client.dryRun(WRITE));
  await fails(sdk.RequestError, () => client.uploadFile("a", 1, "f", file));
  await fails(sdk.RequestError, () => client.backup());
  await fails(sdk.RequestError, () => client.remember("a", "b"));
  await fails(sdk.RequestError, () => client.recall());
  assert.equal(server.requests.length, 5);
  assert.deepEqual(keysOf(server), []);
});

test("edit has a new key for each run, and a repeat does not run the function", async (t) => {
  const changed = refusal(409, "record_changed");
  let runs = 0;
  const change = () => ({ n: (runs += 1) });
  const one = await serve(t, [changed, null, REPEATED]);
  assert.equal((await one.client.edit("b", 1, ["n"], change)).replayed, true);
  assert.deepEqual([runs, kindsOf(one.server)], [2, "riWrWiW"]);
  const [first, second, third] = keysOf(one.server);
  assert.notEqual(first, second);
  assert.equal(second, third);

  runs = 0;
  const two = await serve(t, [null, changed]);
  await unknown(() => two.client.edit("b", 1, ["n"], change));
  assert.deepEqual([runs, kindsOf(two.server)], [1, "riWiW"]);
});

test("a stop of the caller gets no repeat", async (t) => {
  const never = () => new Promise(() => {});
  const cases = [
    [[SAVED], [never], "i", "aborted"],
    [[never], [INFO], "iW", "unknown_outcome"],
    [[null, SAVED], [INFO, never], "iWi", "unknown_outcome"],
    [[null, never], [INFO], "iWiW", "unknown_outcome"],
  ];
  for (const [writes, infos, kinds, code] of cases) {
    const { client, server } = await serve(t, writes, infos);
    const controller = new AbortController();
    const { signal } = controller;
    const stopped = fails(sdk.RequestAborted, () => client.write(WRITE, { signal }), code);
    while (kindsOf(server) !== kinds) await pause(1);
    controller.abort();
    await stopped;
    await pause(20);
    assert.equal(kindsOf(server), kinds);
  }
});

test("an error of this package from outside does not hide an open write", async (t) => {
  const errors = [
    new sdk.ConnectionFailed(null, { operation: "log" }),
    new sdk.RequestTimeout(null, { operation: "log" }),
    new sdk.RecordChangedError(null, { operation: "log", status: 409 }),
  ];
  const calls = {
    write: (client, options) => client.write(WRITE, options),
    edit: (client, options) => client.edit("b", 1, ["n"], () => ({ n: 2 }), options),
  };
  const never = () => new Promise(() => {});
  for (const [name, call] of Object.entries(calls)) {
    for (const writeKeys of [false, true]) {
      for (const error of errors) {
        // As the reason of the signal of the caller.
        const one = await serve(t, [never], [INFO], { client: { writeKeys } });
        const controller = new AbortController();
        const { signal } = controller;
        const kind = sdk.RequestAborted;
        const stopped = fails(kind, () => call(one.client, { signal }), "unknown_outcome");
        while (!kindsOf(one.server).endsWith("W")) await pause(1);
        controller.abort(error);
        const found = await stopped;
        assert.deepEqual([found.operation, found.cause], [name, undefined]);
        assert.equal(kindsOf(one.server).replace(/[ir]/g, ""), "W");
        // In a method of the signal itself.
        const own = new AbortController().signal;
        const refuse = () => {
          throw error;
        };
        Object.defineProperty(own, "aborted", { get: refuse });
        Object.assign(own, { addEventListener: refuse, removeEventListener: refuse });
        const two = await serve(t, [null, SAVED], [INFO], { client: { writeKeys } });
        if (writeKeys) assert.equal((await call(two.client, { signal: own })).change, 2);
        else assert.equal((await unknown(() => call(two.client, { signal: own }))).operation, name);
      }
    }
  }
});

test("no error shows the key", async (t) => {
  for (const last of [null, refusal(500, "internal")]) {
    const { client, server } = await serve(t, [null, last]);
    const error = await unknown(() => client.write(WRITE));
    const text = shown(error) + shown(client);
    assert.equal(keysOf(server).length > 1, true);
    assert.ok(!text.includes(keysOf(server)[0]));
  }
});

/** Takes the clocks of the client. `by` moves them. */
function ownClocks(t) {
  const now = clocks.now;
  const by = { steady: 0, wall: 0 };
  const own = () => ({ steady: now().steady + by.steady, wall: now().wall + by.wall });
  const mock = t.mock.method(clocks, "now", own);
  t.after(() => mock.mock.restore());
  return { by, end: () => mock.mock.restore() };
}

const S = 1000;

test("a repeat only while both clocks permit it", async (t) => {
  const cases = [
    [{}, true],
    [{ wall: 5 * S, steady: 5 * S }, true],
    // The computer slept.
    [{ wall: 1801 * S }, false],
    [{ steady: 1801 * S }, false],
    [{ wall: -60 * S }, false],
    [{ wall: NaN }, false],
  ];
  for (const [by, isRepeated] of cases) {
    // Between the write and its answer, or between the question and the repeat.
    for (const place of [0, 1]) {
      const own = ownClocks(t);
      const move = (data) => () => {
        Object.assign(own.by, by);
        return data;
      };
      const infos = place ? [INFO, move(INFO)] : [INFO];
      const options = { client: { timeout: 3600 * S } };
      const { client, server } = await serve(
        t,
        [place ? null : move(null), REPEATED],
        infos,
        options,
      );
      if (isRepeated) assert.equal((await client.write(WRITE)).replayed, true);
      else await unknown(() => client.write(WRITE));
      // With a clock that gives no number, also the question does not go out.
      const isAsked = place || !Number.isNaN(by.wall);
      assert.equal(kindsOf(server), isRepeated ? "iWiW" : isAsked ? "iWi" : "iW");
      own.end();
    }
  }
});

test("both clocks count for the time limit of the call", async (t) => {
  for (const by of [{ wall: 61 * S }, { steady: 61 * S }]) {
    for (const data of [INFO, info(null)]) {
      const own = ownClocks(t);
      const move = () => {
        Object.assign(own.by, by);
        return data;
      };
      const options = { client: { timeout: 60 * S } };
      const { client, server } = await serve(t, [SAVED], [move], options);
      const error = await fails(sdk.RequestTimeout, () => client.write(WRITE), "timeout");
      assert.match(error.message, /nothing was sent/);
      assert.equal(kindsOf(server), "i");
      // Also no part of a request.
      assert.ok(!server.received.includes("/v1/write"));
      own.end();
    }
  }
  const own = ownClocks(t);
  const back = () => {
    own.by.wall = -3600 * S;
    return INFO;
  };
  const { client } = await serve(t, [SAVED], [back], { client: { timeout: 60 * S } });
  assert.equal((await client.write(WRITE)).change, 2);
});

test("edit after a sleep sends no write", async (t) => {
  const own = ownClocks(t);
  const { client, server } = await serve(t, [SAVED], [INFO], { client: { timeout: 60 * S } });
  const change = () => {
    own.by.wall = 61 * S;
    return { n: 2 };
  };
  const error = await fails(sdk.RequestTimeout, () => client.edit("b", 1, ["n"], change));
  assert.match(error.message, /nothing was saved/);
  assert.equal(kindsOf(server), "r");
});

test("the client asks again after 10 minutes", async (t) => {
  const cases = [
    [{ wall: 599 * S, steady: 599 * S }, "iWW"],
    [{ wall: 601 * S }, "iWiW"],
    [{ steady: 601 * S }, "iWiW"],
    [{ wall: -60 * S }, "iWiW"],
  ];
  for (const [by, kinds] of cases) {
    const own = ownClocks(t);
    const { client, server } = await serve(t, [SAVED]);
    await client.write(WRITE);
    Object.assign(own.by, by);
    await client.write(WRITE);
    assert.equal(kindsOf(server), kinds);
    own.end();
  }
});

test("without random values, nothing is sent", async (t) => {
  const { client, server } = await serve(t, [SAVED]);
  await client.write(WRITE);
  const { randomBytes } = crypto;
  t.after(() => {
    crypto.randomBytes = randomBytes;
    syncBuiltinESMExports();
  });
  crypto.randomBytes = () => {
    throw new Error("PRIVATE");
  };
  syncBuiltinESMExports();
  const error = await fails(sdk.ConfigError, () => client.write(WRITE), "no_random_values");
  assert.ok(!shown(error).includes("PRIVATE"));
  assert.equal(kindsOf(server), "iW");
});

test("no log has the key, also with NODE_DEBUG", async (t) => {
  const { server } = await serve(t, [null]);
  const code = `
    import { Client } from "./src/index.js";
    const client = new Client(process.env.JOB, "${MARKER}", { writeKeys: true });
    const changes = [{ op: "delete", collection: "things", id: 1 }];
    await client.write(changes).catch((error) => console.log(client, error));
    client.write(changes);`;
  const variables = { JOB: server.url, NODE_DEBUG: "*" };
  const parts = ["--trace-warnings", "--input-type=module", "-e", code];
  const done = await run("node", parts, { cwd: PACKAGE, variables });
  const text = done.stdout + done.stderr;
  assert.equal(done.code, 1);
  assert.match(text, /HTTP \d+/);
  assert.match(text, /unknown_outcome/);
  const keys = new Set(keysOf(server));
  assert.equal(keys.size, 2);
  for (const key of keys) assert.ok(!text.includes(key));
});
