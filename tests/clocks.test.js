// Both clocks count before each request, also without keys. And an error in a function of the
// program that Node.js calls does not change what the client tells.

import assert from "node:assert/strict";
import test from "node:test";

import { clocks } from "../src/clocks.js";
import * as sdk from "../src/index.js";
import { PACKAGE, run } from "./programs.js";
import { answer, clientFor, fails, falseServer, MARKER, result, WRITE } from "./support.js";

const SAVED = answer({ committed: true, inserted_ids: ["7"], change: 2 });
const RECORD = answer(result([["1", "1"]], ["int", "int"], ["id", "n"]));
const S = 1000;
const LIMITS = { timeout: 60 * S, fileTimeout: 60 * S };

/** Moves the clocks of the client when `isTime(count)` is true for the number of the look. */
function moveClocks(t, by, isTime) {
  const { now } = clocks;
  let count = 0;
  const mock = t.mock.method(clocks, "now", () => {
    count += 1;
    const { steady, wall } = now();
    if (!isTime(count)) return { steady, wall };
    return { steady: steady + (by.steady ?? 0), wall: wall + (by.wall ?? 0) };
  });
  t.after(() => mock.mock.restore());
  return () => mock.mock.restore();
}

test("without keys, a late request does not go out", async (t) => {
  const calls = {
    write: (client) => client.write(WRITE),
    dryRun: (client) => client.dryRun(WRITE),
    uploadFile: (client) =>
      client.uploadFile("a", 1, "f", { name: "a", content: Buffer.from("a") }),
    backup: (client) => client.backup(),
    remember: (client) => client.remember("a", "b"),
    forget: (client) => client.forget(1, 1),
    recall: (client) => client.recall(),
    tryPattern: (client) => client.tryPattern("a"),
    schema: (client) => client.schema(),
    export: (client) => client.export("b", {}, { timeout: LIMITS.timeout }),
    load: (client) => client.load(WRITE),
    dryRunLoad: (client) => client.dryRunLoad(WRITE),
    query: (client) => client.query("b"),
    edit: (client) => client.edit("b", 1, ["n"], () => ({ n: 2 })),
  };
  for (const [name, call] of Object.entries(calls)) {
    for (const by of [{ wall: 61 * S }, { steady: 61 * S }, { wall: NaN }]) {
      const server = await falseServer(t, () => SAVED);
      const client = clientFor(t, server, LIMITS);
      const end = moveClocks(t, by, (count) => count > 1);
      const error = await fails(sdk.RequestTimeout, () => call(client), "timeout");
      assert.equal(error.operation, name);
      assert.match(error.message, /nothing was (sent|saved)/);
      assert.deepEqual([server.requests.length, server.received.length], [0, 0]);
      end();
    }
  }
});

test("without keys, a clock that went back stops nothing", async (t) => {
  const server = await falseServer(t, () => SAVED);
  moveClocks(t, { wall: -3600 * S }, (count) => count > 1);
  assert.equal((await clientFor(t, server, LIMITS).write(WRITE)).change, 2);
  assert.equal(server.requests.length, 1);
});

test("a read that is late is not sent again", async (t) => {
  let isLate = false;
  moveClocks(t, { wall: 61 * S }, () => isLate);
  const server = await falseServer(t, () => {
    isLate = true;
    return null;
  });
  const client = clientFor(t, server, LIMITS);
  const error = await fails(sdk.RequestTimeout, () => client.query("b"), "timeout");
  // It went out one time, so the error does not say that nothing was sent.
  assert.doesNotMatch(error.message, /nothing/);
  assert.equal(server.requests.length, 1);
});

test("without keys, edit after a sleep sends no write", async (t) => {
  let isLate = false;
  moveClocks(t, { wall: 61 * S }, () => isLate);
  const server = await falseServer(t, () => RECORD);
  const change = () => {
    isLate = true;
    return { n: 2 };
  };
  const client = clientFor(t, server, LIMITS);
  const error = await fails(sdk.RequestTimeout, () => client.edit("b", 1, ["n"], change));
  assert.match(error.message, /nothing was saved/);
  assert.equal(server.requests.length, 1);
});

test("an error in a function of the program does not come into the call", async (t) => {
  // Node.js gives the error of a listener to the whole program, and not to the client.
  const code = `
    import { Client } from "./src/index.js";
    const { JOB, KIND, KEYS } = process.env;
    const client = new Client(JOB, "${MARKER}", { writeKeys: KEYS === "yes" });
    const changes = [{ op: "delete", collection: "things", id: 1 }];
    const controller = new AbortController();
    const { signal } = controller;
    const refuse = () => {
      throw Object.assign(new Error("own"), { code: "ECONNRESET" });
    };
    process.on("uncaughtException", (error) => console.log("program:", error.message));
    if (KIND === "signal") process.on("SIGUSR2", refuse);
    else signal.addEventListener("abort", refuse);
    const wait = client.write(changes, { signal });
    if (KIND === "abort") signal.addEventListener("abort", () => refuse());
    setTimeout(() => {
      if (KIND === "signal") process.kill(process.pid, "SIGUSR2");
      else controller.abort();
    }, 200);
    await wait.then(
      ({ change }) => console.log("saved:", change),
      ({ name, code }) => console.log("client:", name, code),
    );
    await client.close();`;
  const kinds = { signal: "saved: 2", abort: "client: AbortError unknown_outcome" };
  const info = answer({ name: "lobsterdb", idempotency: { seconds: 3600 } });
  for (const KEYS of ["yes", "no"]) {
    for (const [KIND, end] of Object.entries(kinds)) {
      const server = await falseServer(t, async (request) => {
        if (request.startsWith("GET /v1/info ")) return info;
        await new Promise((resolve) => setTimeout(resolve, 800));
        return SAVED;
      });
      const variables = { JOB: server.url, KIND, KEYS };
      const parts = ["--input-type=module", "-e", code];
      const done = await run("node", parts, { cwd: PACKAGE, variables });
      const lines = done.stdout.trim().split("\n");
      const count = KIND === "abort" ? 2 : 1;
      assert.deepEqual([done.code, done.stderr], [0, ""]);
      assert.deepEqual(lines.toSorted(), [...Array(count).fill("program: own"), end].toSorted());
      const writes = server.requests.filter((request) => request.startsWith("POST /v1/write "));
      assert.equal(writes.length, 1);
    }
  }
});
