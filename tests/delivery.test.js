// Repeated requests, stopped requests, and connections that many callers share.

import assert from "node:assert/strict";
import test from "node:test";

import * as sdk from "../src/index.js";
import {
  answer,
  checkOf,
  clientFor,
  fails,
  falseServer,
  isQuery,
  MARKER,
  OK,
  pause,
  result,
  withCheck,
  WRITE,
} from "./support.js";

const busy = (wait = 0) =>
  answer({ error: { code: "busy", message: "x" } }, 503, [`Retry-After: ${wait}`]);

test("SDK-13: a write is sent one time", async (t) => {
  const answers = {
    closed: [null],
    cut: [answer({ committed: true }).subarray(0, -5), { extra: (socket) => socket.end() }],
    failed: [answer({ error: { code: "internal", message: "x" } }, 500)],
    gateway: [answer({}, 502, [], { isLobster: false })],
    "busy proxy": [answer({}, 503, ["Retry-After: 0"], { isLobster: false })],
  };
  const writes = [
    (client) => client.write(WRITE),
    (client) => client.uploadFile("a", 1, "f", { name: "n", content: Buffer.from("x") }),
    (client) => client.backup(),
  ];
  for (const [name, [data, options]] of Object.entries(answers)) {
    for (const write of writes) {
      const server = await falseServer(t, data, options);
      const client = clientFor(t, server, { retries: 5 });
      const error = await fails(sdk.UnknownOutcomeError, () => write(client), "unknown_outcome");
      assert.ok(error.reason, name);
      assert.equal(server.requests.length, 1, name);
    }
  }
});

test("a write without a connection is clearly not saved", async (t) => {
  const server = await falseServer(t, OK);
  server.close();
  const error = await fails(sdk.ConnectionFailed, () => clientFor(t, server).write(WRITE));
  assert.equal(error.detail, "ECONNREFUSED");
});

test("a read is sent again, but not for ever", async (t) => {
  let server = await falseServer(t, (_, count) => [busy(), null, OK][count - 1]);
  assert.deepEqual((await clientFor(t, server).query("things")).rows, [[1]]);
  server = await falseServer(t, busy());
  await fails(sdk.BusyError, () => clientFor(t, server, { retries: 2 }).query("things"), "busy");
  assert.equal(server.requests.length, 3);
  for (const wait of ["99999999", "3600", "9".repeat(5000), "Wed, 21 Oct 2099 07:28:00 GMT"]) {
    server = await falseServer(t, busy(wait));
    const start = performance.now();
    await fails(sdk.BusyError, () => clientFor(t, server, { timeout: 3000 }).query("things"));
    assert.ok(performance.now() - start < 1000);
  }
  server = await falseServer(t, answer({}, 500));
  await fails(sdk.ServerError, () => clientFor(t, server).query("things"));
  assert.equal(server.requests.length, 1);
});

test("a read is sent again when the server closes an open connection", async (t) => {
  // The connection is open in the pool, and breaks when the second request arrives.
  const server = await falseServer(t, (_, count) => (count === 2 ? null : OK));
  const client = clientFor(t, server);
  await client.query("things");
  assert.deepEqual((await client.query("things")).rows, [[1]]);
  assert.deepEqual([server.requests.length, server.connections], [3, 2]);
});

test("a closed client sends nothing", async (t) => {
  const server = await falseServer(t, OK);
  const client = clientFor(t, server);
  await client.close();
  await fails(sdk.ConfigError, () => client.query("things"), "client_closed");
  assert.equal(server.connections, 0);
});

test("a signal that came before the request sends nothing", async (t) => {
  const server = await falseServer(t, OK);
  const client = clientFor(t, server);
  const stopped = { signal: AbortSignal.abort(MARKER) };
  for (const isOpen of [false, true]) {
    if (isOpen) await client.query("things");
    const error = await fails(sdk.RequestAborted, () => client.write(WRITE, stopped), "aborted");
    assert.equal(error.name, "AbortError");
    await fails(sdk.RequestAborted, () => client.query("things", undefined, stopped), "aborted");
  }
  // Also when the signal comes in the same turn as the call, with an open connection.
  const controller = new AbortController();
  const write = fails(sdk.RequestAborted, () => client.write(WRITE, controller), "aborted");
  controller.abort();
  await write;
  await pause(50);
  assert.deepEqual([server.requests.length, server.connections], [1, 1]);
});

test("a signal stops the wait for a place, and for the start of TLS", async (t) => {
  const server = await falseServer(t, async () => {
    await pause(300);
    return OK;
  });
  const client = clientFor(t, server, { maxConnections: 1 });
  const slow = client.query("slow");
  const signal = () => AbortSignal.timeout(50);
  await fails(sdk.RequestAborted, () => client.write(WRITE, { signal: signal() }), "aborted");
  await fails(sdk.RequestTimeout, () => client.write(WRITE, { timeout: 50 }), "timeout");
  await slow;
  // The place is free again.
  await client.query("things");
  assert.deepEqual([server.requests.length, server.connections], [2, 1]);
  assert.ok(!server.requests.join().includes("/v1/write"));
  // This server never answers the start of TLS.
  const silent = await falseServer(t, OK);
  const secure = clientFor(t, silent.url.replace("http:", "https:"));
  await fails(sdk.RequestAborted, () => secure.write(WRITE, { signal: signal() }), "aborted");
  await fails(sdk.RequestTimeout, () => secure.write(WRITE, { timeout: 50 }), "timeout");
  assert.deepEqual([silent.requests.length, silent.connections], [0, 2]);
});

test("a signal stops the wait before the next attempt", async (t) => {
  const server = await falseServer(t, busy(1));
  const client = clientFor(t, server);
  const signal = AbortSignal.timeout(100);
  await fails(sdk.RequestAborted, () => client.query("things", undefined, { signal }), "aborted");
  await pause(1200);
  assert.equal(server.requests.length, 1);
});

test("a signal after a write was sent is an unknown outcome", async (t) => {
  const server = await falseServer(t, async () => {
    await pause(200);
    return OK;
  });
  const client = clientFor(t, server, { maxConnections: 1 });
  const signal = AbortSignal.timeout(50);
  const error = await fails(sdk.RequestAborted, () => client.write(WRITE, { signal }));
  assert.deepEqual([error.name, error.code], ["AbortError", "unknown_outcome"]);
  await fails(sdk.UnknownOutcomeError, () => client.write(WRITE, { timeout: 50 }));
  await pause(200);
  await client.query("things");
  assert.deepEqual([server.requests.length, server.connections], [3, 3]);
});

test("a stopped request does not give its answer to another one", async (t) => {
  const server = await falseServer(t, async (request) => {
    if (!isQuery(request, "slow")) return OK;
    await pause(100);
    return answer(result([["slow"]], ["string"]));
  });
  const client = clientFor(t, server, { maxConnections: 1 });
  await client.query("things");
  const signal = AbortSignal.timeout(50);
  await fails(sdk.RequestAborted, () => client.query("slow", undefined, { signal }));
  await pause(100);
  assert.deepEqual((await client.query("things")).rows, [[1]]);
  assert.equal(server.connections, 2);
});

test("a signal of the caller keeps no listeners", async (t) => {
  const { signal } = new AbortController();
  const counts = { add: 0, remove: 0 };
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  signal.addEventListener = (...parts) => {
    counts.add += 1;
    add(...parts);
  };
  signal.removeEventListener = (...parts) => {
    counts.remove += 1;
    remove(...parts);
  };
  const client = clientFor(t, await falseServer(t, OK));
  for (let at = 0; at < 5; at += 1) await client.query("things", undefined, { signal });
  assert.deepEqual(counts, { add: 5, remove: 5 });
});

test("many callers get their own answers and share connections", async (t) => {
  const server = await falseServer(t, async (request) => {
    const { query } = JSON.parse(request.split("\r\n\r\n")[1]);
    await pause(Math.random() * 5);
    return answer(result([[query]], ["string"]));
  });
  const client = clientFor(t, server, { maxConnections: 5 });
  for (let round = 0; round < 3; round += 1) {
    const names = Array.from({ length: 200 }, (_, at) => `q${at}`);
    const got = await Promise.all(names.map((name) => client.query(name)));
    assert.deepEqual(got.map(({ rows }) => rows[0][0]), names);
  }
  assert.ok(server.connections <= 5);
});

test("errors do not take places for ever", async (t) => {
  const server = await falseServer(t, (request) => (isQuery(request, "wrong") ? null : OK));
  const client = clientFor(t, server, { maxConnections: 2, retries: 0 });
  const calls = Array.from({ length: 50 }, (_, at) =>
    client.query(at % 2 ? "wrong" : "things").catch((error) => error),
  );
  const got = await Promise.all(calls);
  assert.equal(got.filter((one) => one instanceof sdk.ConnectionFailed).length, 25);
  assert.deepEqual((await client.query("things")).rows, [[1]]);
});

test("a request that the server answers early is not continued on the connection", async (t) => {
  const refused = answer({ error: { code: "request_too_large", message: "x" } }, 413);
  const net = await import("node:net");
  let connections = 0;
  // It answers after the head, and never reads the rest.
  const server = net.createServer((socket) => {
    connections += 1;
    socket.on("error", () => {});
    socket.once("data", (head) => {
      socket.pause();
      socket.write(withCheck(refused, checkOf(head.toString("latin1"))));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const client = clientFor(t, `http://127.0.0.1:${server.address().port}`);
  const content = Buffer.alloc(20 << 20);
  for (let round = 1; round <= 2; round += 1) {
    const upload = () => client.uploadFile("a", 1, "f", { name: "n", content });
    await fails(sdk.RequestError, upload, "request_too_large");
    assert.equal(connections, round);
  }
});
