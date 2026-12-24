// Lost answers between the client and a real server. After each, the test counts the records.

import assert from "node:assert/strict";
import { connect } from "node:net";
import test from "node:test";

import * as sdk from "../src/index.js";
import { clientFor, fails, falseServer, realServer } from "./support.js";

const THINGS = {
  op: "create_collection",
  collection: "things",
  fields: [{ name: "n", type: "int" }],
};
const INSERT = [{ op: "insert", collection: "things", record: { n: 1 } }];
const BAD_GATEWAY = Buffer.from("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n");

const isWrite = (request) => request.startsWith("POST /v1/write ");

/** Gives the request to the server, and returns its complete answer. */
function forward(server, request) {
  return new Promise((resolve, reject) => {
    let data = Buffer.alloc(0);
    const socket = connect(server.port, "127.0.0.1", () => socket.write(request));
    socket.on("error", reject);
    socket.on("data", (part) => {
      data = Buffer.concat([data, part]);
      const end = data.indexOf("\r\n\r\n");
      if (end < 0) return;
      const length = /\r\ncontent-length: (\d+)/i.exec(data.toString("latin1", 0, end));
      if (data.length < end + 4 + Number(length[1])) return;
      socket.destroy();
      resolve(data);
    });
  });
}

/** A server with an empty collection, and a program between the client and the server. */
async function setUp(t) {
  const server = await realServer(t);
  const direct = clientFor(t, server);
  await direct.write([THINGS]);
  const count = async () => (await direct.query("things")).rows.length;
  const lost = async (request) => {
    await forward(server, request);
    return null;
  };
  /** Each loss gets one write and returns what the client gets for it. */
  const relay = async (losses, { writeKeys = true, token = server.token } = {}) => {
    const left = [...losses];
    const reply = (request) => {
      if (isWrite(request) && left.length) return left.shift()(request);
      return forward(server, request);
    };
    const between = await falseServer(t, reply, { hasCheck: false });
    return { between, client: clientFor(t, between, { writeKeys }, token) };
  };
  return { server, direct, count, lost, relay };
}

test("a saved write with a lost answer", async (t) => {
  const { server, count, lost, relay } = await setUp(t);
  const crashed = async (request) => {
    await forward(server, request);
    await server.restart();
    return null;
  };
  const badGateway = async (request) => {
    await forward(server, request);
    return BAD_GATEWAY;
  };
  for (const losses of [[lost], [crashed], [badGateway], [lost, crashed]]) {
    const before = await count();
    const { between, client } = await relay(losses);
    const saved = await client.write(INSERT);
    assert.equal(saved.replayed, true);
    assert.equal(saved.insertedIds.length, 1);
    assert.notEqual(saved.insertedIds[0], null);
    assert.equal(await count(), before + 1);
    assert.equal(between.requests.filter(isWrite).length, losses.length + 1);
  }
});

test("a write that did not arrive", async (t) => {
  const { count, relay } = await setUp(t);
  const { client } = await relay([() => null]);
  assert.equal((await client.write(INSERT)).replayed, false);
  assert.equal(await count(), 1);
});

test("without keys, a lost answer has one request", async (t) => {
  const { count, lost, relay } = await setUp(t);
  const { between, client } = await relay([lost], { writeKeys: false });
  await fails(sdk.UnknownOutcomeError, () => client.write(INSERT), "unknown_outcome");
  assert.equal(between.requests.length, 1);
  assert.equal(await count(), 1);
});

test("edit saves one time", async (t) => {
  const { direct, lost, relay } = await setUp(t);
  const [id] = (await direct.write(INSERT)).insertedIds;
  const { client } = await relay([lost]);
  const saved = await client.edit("things", id, ["n"], ({ n }) => ({ n: n + 1 }));
  assert.equal(saved.replayed, true);
  const { rows } = await direct.query("things | where id = $id | select n", { id });
  assert.equal(Object.values(rows[0])[0], 2);
});

test("two programs with one token", async (t) => {
  const { server, count } = await setUp(t);
  // Every second write loses its answer, so no write loses more than one.
  const seen = new Set();
  const reply = async (request) => {
    const data = await forward(server, request);
    if (!isWrite(request)) return data;
    const [, key] = /\r\nIdempotency-Key: (\S+)/.exec(request);
    const isFirst = !seen.has(key);
    seen.add(key);
    return isFirst && seen.size % 2 === 0 ? null : data;
  };
  const between = await falseServer(t, reply, { hasCheck: false });
  const results = [];
  const work = async () => {
    const client = clientFor(t, between, { writeKeys: true }, server.token);
    for (let at = 0; at < 10; at += 1) results.push(await client.write(INSERT));
  };
  await Promise.all([work(), work()]);
  assert.equal(new Set(results.flatMap((one) => one.insertedIds)).size, 20);
  assert.ok(results.filter((one) => one.replayed).length > 5);
  assert.equal(await count(), 20);
});

test("each valid token can ask about keys", async (t) => {
  const { server, relay } = await setUp(t);
  for (const role of ["admin", "write", "read"]) {
    const token = await server.addToken(`t-${role}`, role);
    const { between, client } = await relay([], { token });
    if (role === "read") await fails(sdk.AuthError, () => client.write(INSERT));
    else await client.write(INSERT);
    assert.match(between.requests[1], /\r\nIdempotency-Key: /);
  }
});
