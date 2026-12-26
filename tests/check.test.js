// Lobster-Request-Check: the client uses an answer only when it is the one to its request.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { CHECK_FAILED } from "../src/connection.js";
import { LobsterError, ProtocolError, UnknownOutcomeError } from "../src/index.js";
import { outputOf, PACKAGE } from "./programs.js";
import * as support from "./support.js";
import { answer, checkOf, clientFor, fails, OK, result, withCheck, WRITE } from "./support.js";

const LINE = "Lobster-Request-Check: ";
const OTHER = "0123456789abcdef".repeat(2);
const ERROR = { error: { code: "not_unique", message: "PRIVATE" } };
const FILE = ["Content-Disposition: attachment; filename*=UTF-8''a.txt"];
const BUSY = answer({ error: { code: "busy", message: "x" } }, 503, ["Retry-After: 0"]);
const SAVED = answer({ committed: true, inserted_ids: ["7"] });
const file = (text) => answer(Buffer.from(text), 200, FILE, { type: "text/plain" });
const rows = (number) => answer(result([[String(number)]], ["int"]));

/** Puts these bytes after the first line. `%s` becomes the value of the request. */
const add = (line) => (data, value) => {
  const at = data.indexOf("\r\n") + 2;
  const more = Buffer.from(line.replaceAll("%s", value));
  return Buffer.concat([data.subarray(0, at), more, data.subarray(at)]);
};

const WRONG = {
  missing: (data) => data,
  empty: add(`${LINE}\r\n`),
  different: add(`${LINE}${OTHER}\r\n`),
  "two times": add(`${LINE}%s\r\n`.repeat(2)),
  "right and wrong": add(`${LINE}%s\r\n${LINE}${OTHER}\r\n`),
  "wrong and right": add(`${LINE}${OTHER}\r\n${LINE}%s\r\n`),
  "two times in other letters": add(`${LINE}%s\r\n${LINE.toLowerCase()}%s\r\n`),
  "a list": add(`${LINE}%s, %s\r\n`),
  "capital letters": (data, value) => withCheck(data, value.toUpperCase()),
  quotes: add(`${LINE}"%s"\r\n`),
  "too short": (data, value) => withCheck(data, value.slice(1)),
  "too long": add(`${LINE}%s0\r\n`),
  "another name": add("Lobster-Request-Checks: %s\r\n"),
  "a name with _": add("Lobster_Request_Check: %s\r\n"),
  "only in the early answer": (data, value) =>
    Buffer.concat([Buffer.from(`HTTP/1.1 103 Early\r\n${LINE}${value}\r\n\r\n`), data]),
  "only in the body": (_, value) => answer({ "Lobster-Request-Check": value }),
};
const RIGHT = {
  "small letters in the name": add(`${LINE.toLowerCase()}%s\r\n`),
  "spaces around the value": add("Lobster-Request-Check:\t %s \t\r\n"),
};

const falseServer = (t, reply) => support.falseServer(t, reply, { hasCheck: false });
const changed = (t, change, data) =>
  falseServer(t, (request) => change(data, checkOf(request)));

/** The error has nothing of the answer. */
function isEmpty(error) {
  assert.deepEqual([error.status, error.requestId, error.serverMessage()], [null, null, null]);
  assert.ok(!support.shown(error).includes("PRIVATE"));
}

test("each attempt has a new value", async (t) => {
  const server = await support.falseServer(t, (_, count) => (count % 3 === 0 ? OK : BUSY));
  const client = clientFor(t, server);
  for (let count = 0; count < 5; count += 1) await client.query("things");
  const silent = await support.falseServer(t, () => null);
  const other = clientFor(t, silent, { retries: 0 });
  const calls = [
    () => other.write(WRITE),
    () => other.dryRun(WRITE),
    () => other.describe(),
    () => other.info(),
    () => other.history(),
    () => other.uploadFile("a", 1, "b", { name: "a.txt", content: Buffer.from("a") }),
    () => other.downloadFile("a", 1, "b"),
    () => other.backup(),
    () => other.remember("a", "b"),
    () => other.recall(),
    () => other.tryPattern("a"),
    () => other.schema(),
    () => other.export("things"),
    () => other.load(WRITE),
    () => other.dryRunLoad(WRITE),
    () => other.forget(1, 1),
    () => other.health(),
    () => other.ready(),
  ];
  for (const call of calls) await call().catch((error) => assert.ok(error instanceof LobsterError));
  const requests = [...server.requests, ...silent.requests];
  assert.equal(requests.length, 15 + calls.length);
  assert.equal(new Set(requests.map(checkOf)).size, requests.length);
  assert.ok(requests.every((request) => request.split("Request-Check").length === 2));
});

test("the value is from the safe source", async (t) => {
  // The weak source always gives the same number here, and the safe one is replaced.
  const server = await support.falseServer(t, OK);
  const code = `
    import crypto from "node:crypto";
    import { syncBuiltinESMExports } from "node:module";
    const sizes = [];
    Math.random = () => 0.5;
    if (process.env.JOB) {
      crypto.randomBytes = (size) => (sizes.push(size), Buffer.alloc(size, 0xab));
      syncBuiltinESMExports();
    }
    const { Client } = await import("./src/index.js");
    const client = new Client(process.env.URL, "${support.MARKER}");
    await client.query("things");
    await client.query("things");
    await client.close();
    console.log(sizes.join());`;
  const start = ["--input-type=module", "-e", code];
  const run = (job) =>
    outputOf("node", start, { cwd: PACKAGE, variables: { URL: server.url, JOB: job } });
  assert.equal(await run("replaced"), "16,16");
  assert.deepEqual(server.requests.map(checkOf), Array(2).fill("ab".repeat(16)));
  await run("");
  await run("");
  assert.equal(new Set(server.requests.slice(2).map(checkOf)).size, 4);
});

test("a read with a wrong value", async (t) => {
  const answers = {
    200: OK,
    401: answer(ERROR, 401),
    409: answer(ERROR, 409),
    503: answer(ERROR, 503, ["Retry-After: 9"]),
    "a redirect": answer(Buffer.alloc(0), 302, ["Location: http://127.0.0.1:1/"]),
    "a proxy": answer(Buffer.from("PRIVATE"), 502, [], { type: "text/html", isLobster: false }),
    "an empty answer": Buffer.from("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n"),
  };
  for (const [name, change] of Object.entries(WRONG)) {
    for (const [title, data] of Object.entries(answers)) {
      await t.test(`${name}, ${title}`, async (t) => {
        const server = await changed(t, change, data);
        const client = clientFor(t, server, { retries: 5 });
        const error = await fails(ProtocolError, () => client.query("things"), CHECK_FAILED);
        assert.match(error.message, /must support Lobster-Request-Check/);
        isEmpty(error);
        // One repeat, and on a new connection.
        assert.deepEqual([server.requests.length, server.connections], [2, 2]);
      });
    }
  }
  for (const change of Object.values(RIGHT)) {
    const client = clientFor(t, await changed(t, change, OK));
    assert.deepEqual((await client.query("things")).rows, [[1]]);
  }
});

test("a write with a wrong value has an unknown outcome", async (t) => {
  for (const [name, change] of Object.entries(WRONG)) {
    for (const data of [SAVED, answer(ERROR, 409), answer(ERROR, 400), BUSY]) {
      await t.test(`${name}, ${data.subarray(9, 12)}`, async (t) => {
        const server = await changed(t, change, data);
        const client = clientFor(t, server, { retries: 5 });
        const error = await fails(UnknownOutcomeError, () => client.write(WRITE));
        assert.equal(error.reason, CHECK_FAILED);
        isEmpty(error);
        assert.equal(server.requests.length, 1);
      });
    }
  }
  const client = clientFor(t, await changed(t, withCheck, SAVED));
  assert.deepEqual((await client.write(WRITE)).insertedIds, [7]);
});

test("a file with a wrong value is not written", async (t) => {
  const to = join(support.folderFor(t), "a.txt");
  for (const [name, change] of Object.entries(WRONG)) {
    const client = clientFor(t, await changed(t, change, file("PRIVATE")));
    const get = () => client.downloadFile("a", 1, "b", { to });
    isEmpty(await fails(ProtocolError, get, CHECK_FAILED));
    assert.ok(!existsSync(to), name);
  }
  const client = clientFor(t, await changed(t, withCheck, file("PRIVATE")));
  await client.downloadFile("a", 1, "b", { to });
  assert.equal(readFileSync(to, "utf8"), "PRIVATE");
});

test("a late answer is never taken", async (t) => {
  // The server sends one answer too many, and it arrives together with the next request. Each kind
  // of late answer: from an old server, and one for the request before.
  for (const hasValue of [false, true]) {
    let last = OTHER;
    const server = await falseServer(t, (request, count) => {
      const mine = withCheck(rows(count), checkOf(request));
      const late = hasValue ? withCheck(rows(-1), last) : rows(-1);
      last = checkOf(request);
      return count % 3 === 1 ? mine : Buffer.concat([late, mine]);
    });
    const client = clientFor(t, server);
    let good = 0;
    for (let turn = 0; turn < 30; turn += 1) {
      try {
        const { rows: got } = await client.query("things");
        assert.deepEqual(got, [[server.requests.length]]);
        good += 1;
      } catch (error) {
        assert.equal(error.code, CHECK_FAILED);
      }
    }
    assert.ok(good > 0);
  }
});

/** The second request on the first connection gets a late answer before its own one. */
async function afterGoodRead(t, late, good, call) {
  const server = await falseServer(t, (request, count) => {
    const mine = withCheck(count === 1 ? OK : good, checkOf(request));
    return count === 2 ? Buffer.concat([late, mine]) : mine;
  });
  const client = clientFor(t, server);
  await client.query("things");
  return { server, got: await call(client).catch((error) => error) };
}

test("a late answer before each kind of call", async (t) => {
  const query = (client) => client.query("things");
  const read = await afterGoodRead(t, rows(-1), rows(7), query);
  assert.deepEqual(read.got.rows, [[7]]);
  assert.deepEqual([read.server.requests.length, read.server.connections], [3, 2]);

  for (const late of [SAVED, answer(ERROR, 409), answer(ERROR, 401), BUSY]) {
    const { got, server } = await afterGoodRead(t, late, SAVED, (client) => client.write(WRITE));
    assert.ok(got instanceof UnknownOutcomeError, String(got));
    assert.equal(got.reason, CHECK_FAILED);
    support.checkNoToken(got);
    assert.equal(server.requests.length, 2);
  }

  const to = join(support.folderFor(t), "a.txt");
  for (const options of [{ to }, {}]) {
    const get = (client) => client.downloadFile("a", 1, "b", options);
    const { got } = await afterGoodRead(t, file("PRIVATE"), file("mine"), get);
    assert.equal(got.size, 4);
    assert.equal(String(got.content ?? readFileSync(to)), "mine");
  }
});

test("the repeat stays inside the limits", async (t) => {
  /** In `order`, w is a wrong value, b a busy server, and g a good answer. */
  const run = async (order, options, call = (client) => client.query("things")) => {
    const server = await falseServer(t, (request, count) => {
      const step = order[count - 1];
      return step === "w" ? OK : withCheck(step === "b" ? BUSY : OK, checkOf(request));
    });
    const got = await call(clientFor(t, server, options)).catch((error) => error);
    const text = got.rows ? "good" : got.code;
    return [typeof got === "boolean" ? got : text, server.requests.length];
  };
  assert.deepEqual(await run("wg"), ["good", 2]);
  assert.deepEqual(await run("wg", { retries: 0 }), [CHECK_FAILED, 1]);
  assert.deepEqual(await run("wbg"), ["good", 3]);
  assert.deepEqual(await run("wbg", { retries: 1 }), ["busy", 2]);
  assert.deepEqual(await run("bbwg"), [CHECK_FAILED, 3]);
  assert.deepEqual(await run("wbwg", { retries: 5 }), [CHECK_FAILED, 3]);
  assert.deepEqual(await run("wg", {}, (client) => client.dryRun(WRITE)), [CHECK_FAILED, 1]);
  assert.deepEqual(await run("wg", {}, (client) => client.backup()), ["unknown_outcome", 1]);
  for (const name of ["health", "ready"]) {
    const look = (client) => client[name]();
    assert.deepEqual(await run("wg", {}, look), [true, 2]);
    assert.deepEqual(await run("wwg", { retries: 5 }, look), [CHECK_FAILED, 2]);
    assert.deepEqual(await run("wg", { retries: 0 }, look), [CHECK_FAILED, 1]);
    assert.deepEqual(await run("wbg", {}, look), [false, 2]);
    assert.deepEqual(await run("bg", {}, look), [false, 1]);
  }

  const slow = await falseServer(t, async () => {
    await support.pause(300);
    return OK;
  });
  const start = performance.now();
  await fails(LobsterError, () => clientFor(t, slow, { timeout: 500 }).query("things"));
  assert.ok(performance.now() - start < 2000);
});

test("the repeat uses no idle connection", async (t) => {
  let release;
  const together = new Promise((resolve) => {
    release = resolve;
  });
  const server = await falseServer(t, async (request, count) => {
    if (count === 2) release();
    if (count <= 2) await together;
    return count === 3 ? OK : withCheck(OK, checkOf(request));
  });
  const client = clientFor(t, server);
  await Promise.all([client.query("things"), client.query("things")]);
  assert.equal(server.connections, 2);
  await client.query("things");
  assert.deepEqual([server.requests.length, server.connections], [4, 3]);
});

test("a look at the server after a broken connection", async (t) => {
  // In `order`, x closes the connection, and g is a good answer.
  const cases = [
    ["gxg", {}, [true, 3]],
    ["gxxg", { retries: 5 }, [false, 3]],
    ["gxg", { retries: 0 }, [false, 2]],
  ];
  for (const name of ["health", "ready"]) {
    for (const [order, options, expected] of cases) {
      const reply = (_, count) => (order[count - 1] === "g" ? OK : null);
      const server = await support.falseServer(t, reply);
      const client = clientFor(t, server, options);
      assert.equal(await client[name](), true);
      assert.deepEqual([await client[name](), server.requests.length], expected);
    }
    // A server that is not there gets one attempt, also with other repeats.
    const server = await support.falseServer(t, OK);
    server.close();
    const client = clientFor(t, server, { retries: 5 });
    const { random } = Math;
    let waits = 0;
    Math.random = () => {
      waits += 1;
      return 0;
    };
    try {
      assert.equal(await client[name](), false);
      assert.equal(waits, 0);
      await fails(LobsterError, () => client.query("things"), "connection_failed");
      assert.equal(waits, 5);
    } finally {
      Math.random = random;
    }
  }
});
