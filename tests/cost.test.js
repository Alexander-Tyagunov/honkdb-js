// The work with an answer that is made to be slow, compared with a usual one of the same size.

import assert from "node:assert/strict";
import test from "node:test";

import * as sdk from "../src/index.js";
import { MAX_DEPTH, problemOf } from "../src/json.js";
import { answer, clientFor, fails, falseServer, WRITE } from "./support.js";

const SIZE = 4 << 20;
const MAX_VALUES = 2_000_000;
// The slowest text needs about 10 times the time of the usual one, for the names in one object.
const MOST_TIME = 40;

function text(part, start = "", end = "") {
  const count = Math.floor((SIZE - start.length - end.length) / part.length);
  return Buffer.from(start + part.repeat(count) + end);
}
const USUAL = text('["1","some name","2024-01-01"],', '{"rows":[', "[]]}");
const NEST = "[".repeat(MAX_DEPTH) + "]".repeat(MAX_DEPTH);
const NAMES = Array.from({ length: 380_000 }, (_, at) => `"${at}":1`).join();
const SLOW = {
  "closing brackets": text("]"),
  "levels, then closing brackets": text("]", NEST),
  "closing brackets, then levels": text("]", "", NEST),
  pairs: text("[]"),
  "many deep lists": Buffer.from(`[${`${NEST.slice(1, -1)},`.repeat(3500)}1]`),
  "a quote and a bracket": text('"['),
  "brackets in texts": text('"[",', "[", "1]"),
  "a text without an end": text("[,", '{"x":"'),
  quotes: text('"'),
  "escaped quotes": text('\\"', '{"x":"', '"}'),
  "one number": text("7", '{"x":', "}"),
  "many names": Buffer.from(`{${NAMES}}`),
  "names that repeat": text('{"a":1,"a":2},', "[", "1]"),
};

function timeOf(data) {
  // The time of this process, and not that of other programs. The best try has the least noise.
  const tries = [0, 1, 2].map(() => {
    const start = process.cpuUsage();
    problemOf(data, MAX_VALUES);
    const { user, system } = process.cpuUsage(start);
    return user + system;
  });
  return Math.min(...tries);
}

test("no text needs much more time than a usual one", () => {
  const usual = timeOf(USUAL);
  for (const [name, data] of Object.entries(SLOW)) {
    const most = Math.max(usual, timeOf(USUAL)) * MOST_TIME;
    const time = timeOf(data);
    assert.ok(time < most, `${name}: ${time} µs, and at most ${most} µs`);
  }
});

test("a long error has only its status", async (t) => {
  for (const [size, code] of [
    [200 << 10, "invalid_query"],
    [300 << 10, "request_refused"],
  ]) {
    const body = { error: { code: "invalid_query", message: "x".repeat(size) } };
    const client = clientFor(t, await falseServer(t, answer(body, 400)));
    const error = await fails(sdk.RequestError, () => client.query("things"), code);
    assert.equal(error.status, 400);
    // Without a clear error, nobody knows if the write is saved.
    const Kind = code === "invalid_query" ? sdk.RequestError : sdk.UnknownOutcomeError;
    await fails(Kind, () => client.write(WRITE));
  }
});
