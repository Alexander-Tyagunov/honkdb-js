// The time limit of `edit`. The tests end the time themselves, so each moment is tested on purpose.

import assert from "node:assert/strict";
import test from "node:test";

import * as sdk from "../src/index.js";
import { answer, clientFor, fails, falseServer, result } from "./support.js";

const LIMIT = 60_000;
const RECORD = answer(result([["1", "1"]], ["int", "int"], ["id", "n"]));
const SAVED = answer({ committed: true, inserted_ids: [], change: 2 });
const CHANGED = answer(
  { error: { code: "record_changed", message: "changed", position: 1 } },
  409,
);

const isRead = (request) => request.startsWith("POST /v1/query ");
const kindsOf = ({ requests }) => requests.map((one) => (isRead(one) ? "read" : "write"));
const silence = () => new Promise(() => {});

/** Takes the clock of the client. `end` ends the time of the newest request. */
function ownTime(t) {
  const { setTimeout: start } = globalThis;
  const now = performance.now.bind(performance);
  const clock = { started: 0, end: null, late: 0 };
  t.mock.method(globalThis, "setTimeout", (run, time, ...more) => {
    // The other timers are those of the test and of a connection.
    if (time < LIMIT / 2) return start(run, time, ...more);
    clock.started += 1;
    clock.end = run;
    return start(() => {}, 0);
  });
  t.mock.method(performance, "now", () => now() + clock.late);
  t.mock.method(Math, "random", () => 0);
  return clock;
}

const edit = (client, change = () => ({ n: 2 })) =>
  client.edit("b", 1, ["n"], change, { timeout: LIMIT });

test("the time ends before the first request", async (t) => {
  const clock = ownTime(t);
  const server = await falseServer(t, silence);
  const client = clientFor(t, server, { maxConnections: 1 });
  const controller = new AbortController();
  const other = client.query("things", {}, { signal: controller.signal, timeout: LIMIT });
  const waiting = fails(sdk.RequestTimeout, () => edit(client), "timeout");
  assert.equal(clock.started, 2);
  while (!server.requests.length) await new Promise(setImmediate);
  clock.end();
  await waiting;
  controller.abort();
  await fails(sdk.RequestAborted, () => other);
  assert.equal(server.requests.length, 1);
  assert.ok(server.requests[0].includes("things"));
});

test("the time ends while a request has no answer", async (t) => {
  const clock = ownTime(t);
  const cases = [
    [[], sdk.RequestTimeout, "timeout", ["read"]],
    // The server has the write, so nobody knows if it is saved.
    [[RECORD], sdk.UnknownOutcomeError, "unknown_outcome", ["read", "write"]],
    [[RECORD, CHANGED], sdk.RequestTimeout, "timeout", ["read", "write", "read"]],
  ];
  for (const [answers, Kind, code, kinds] of cases) {
    const server = await falseServer(t, (_, count) => {
      if (count <= answers.length) return answers[count - 1];
      setImmediate(clock.end);
      return silence();
    });
    const error = await fails(Kind, () => edit(clientFor(t, server)), code);
    if (code === "unknown_outcome") assert.equal(error.detail, "timeout");
    assert.deepEqual(kindsOf(server), kinds);
  }
});

test("the time ends between two requests", async (t) => {
  const clock = ownTime(t);
  const late = (value) => {
    clock.late += LIMIT;
    return value;
  };
  const reads = await falseServer(t, RECORD);
  const slow = () => edit(clientFor(t, reads), () => late({ n: 2 }));
  assert.match((await fails(sdk.RequestTimeout, slow, "timeout")).message, /nothing was saved/);
  assert.deepEqual(kindsOf(reads), ["read"]);

  const changed = await falseServer(t, (one) => (isRead(one) ? RECORD : late(CHANGED)));
  const next = () => edit(clientFor(t, changed));
  assert.match((await fails(sdk.RequestTimeout, next, "timeout")).message, /nothing was saved/);
  assert.deepEqual(kindsOf(changed), ["read", "write"]);
});

test("the next wait would be longer than the time that is left", async (t) => {
  ownTime(t);
  t.mock.method(Math, "random", () => LIMIT);
  const server = await falseServer(t, (one) => (isRead(one) ? RECORD : CHANGED));
  const run = () => edit(clientFor(t, server));
  assert.match((await fails(sdk.RequestTimeout, run, "timeout")).message, /nothing was saved/);
  assert.deepEqual(kindsOf(server), ["read", "write"]);
});

test("the time ends after the answer to the write", async (t) => {
  const clock = ownTime(t);
  const server = await falseServer(t, (one) => {
    if (isRead(one)) return RECORD;
    clock.late += LIMIT;
    return SAVED;
  });
  assert.equal((await edit(clientFor(t, server))).change, 2);
});
