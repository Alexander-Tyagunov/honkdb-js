// Answers with a wrong type in each place. A caller gets a value or an error of this package, and
// after a write that was sent, an error always says that the data is perhaps saved.

import assert from "node:assert/strict";
import test from "node:test";
import { inspect } from "node:util";

import { Call } from "../src/call.js";
import * as sdk from "../src/index.js";
import * as requests from "../src/requests.js";
import { answer, clientFor, falseServer, OK, WRITE } from "./support.js";

const WRONG = [null, 7, 1.5, "x", true, [], {}, [null], [[]], [{}], ["x"], { x: null }, { x: {} }];
const record = { collection: "orders", id: "1", record: { n: "5", j: { a: [1] } } };
const state = { collection: "orders", id: "1", before: { n: "5" }, after: "purged" };
const types = { orders: { n: "int", j: "json" } };
const BODIES = {
  query: {
    columns: ["a", "b"],
    types: ["int", "money EUR"],
    rows: [["1", "2.50"]],
    stats: { rows: 1, truncated: false, plan: "x", scanned: 1, elapsed_us: 1 },
  },
  write: {
    committed: true,
    inserted_ids: ["1"],
    change: 1,
    types,
    defaults: [record],
    defaults_complete: true,
    triggers: [{ name: "x" }],
  },
  dryRun: { dry_run: true, committed: false, types, records: [state], more: 0, triggers: [{}] },
  history: { types, states: [state], more: 0 },
  "history of a record": {
    types,
    changes: [{ change: 1, before: { n: "5" }, after: null }],
    more: 0,
  },
  uploadFile: { committed: true, change: 1 },
  backup: { file: "x", records: 1 },
  remember: {
    committed: true,
    inserted_ids: [],
    notes: [{ id: "1", version: 1, changed: true }],
  },
  forget: { committed: true, inserted_ids: [] },
  recall: {
    notes: [
      {
        id: "1",
        topic: "a",
        text: "b",
        by: "c",
        role: "read",
        version: 1,
        created: "x",
        updated: "x",
        about: "x",
        pinned: true,
        links: ["2"],
      },
    ],
    more: 0,
    from_others: 0,
  },
  tryPattern: {
    parts: [{ start: 0, end: 1, level: 0, text: "x" }],
    values: [{ fits: false, stops_at: 0 }],
    column: {
      fits: 1,
      breaks: 1,
      empty: 0,
      examples: [{ id: "1", value: "x", cut: true, fits: false, stops_at: 0 }],
      condition: "x",
    },
  },
};
const ERROR = {
  error: { code: "busy", message: "x", hint: "x", position: 1, start: 0, end: 1 },
};
const CALLS = {
  query: (client) => client.query("orders"),
  write: (client) => client.write(WRITE),
  dryRun: (client) => client.dryRun(WRITE),
  history: (client) => client.history({ change: 1 }),
  "history of a record": (client) => client.history({ collection: "orders", id: 1 }),
  uploadFile: (client) =>
    client.uploadFile("orders", 1, "f", { name: "x", content: new Uint8Array(1) }),
  backup: (client) => client.backup(),
  remember: (client) => client.remember("a", "b"),
  forget: (client) => client.forget(1, 1),
  recall: (client) => client.recall(),
  tryPattern: (client) =>
    client.tryPattern("a", { values: ["b"], collection: "c", field: "d" }),
};
const WRITES = ["write", "uploadFile", "backup", "remember", "forget"];

/** Gives the value with each wrong value in each place, and without each member. */
function* changed(value) {
  for (const wrong of WRONG) yield wrong;
  if (value === null || typeof value !== "object") return;
  for (const name of Object.keys(value)) {
    const copy = Array.isArray(value) ? [...value] : { ...value };
    for (const part of changed(value[name])) {
      copy[name] = part;
      yield copy;
    }
    delete copy[name];
    yield copy;
  }
}

/** Does with a result what a program does. */
function use(got) {
  inspect(got, { depth: 9 });
  if (got instanceof sdk.Result && new Set(got.columns).size === got.columns.length) got.records();
}

test("a wrong type in an answer is never an error of JavaScript", async (t) => {
  let data = OK;
  const server = await falseServer(t, () => data);
  const client = clientFor(t, server, { retries: 0 });
  let count = 0;
  for (const [name, call] of Object.entries(CALLS)) {
    const jobs = [];
    for (const body of changed(BODIES[name])) jobs.push([200, JSON.stringify(body)]);
    for (const status of [400, 503]) {
      for (const body of changed(ERROR)) jobs.push([status, JSON.stringify(body)]);
    }
    for (const [status, text] of jobs) {
      data = answer(Buffer.from(text), status);
      count += 1;
      const shown = `${name} ${status} ${text}`;
      try {
        use(await call(client));
        assert.equal(status, 200, shown);
      } catch (error) {
        assert.ok(error instanceof sdk.LobsterError, `${shown}: ${error}`);
        // The guard in `Call` is only for faults that nobody knows, so nothing here needs it.
        assert.ok(!`${error.message}${error.detail}`.includes("not readable"), shown);
        error.serverMessage()?.placeIn("x");
        const isUnknown = error instanceof sdk.UnknownOutcomeError;
        if (status === 200) assert.equal(isUnknown, WRITES.includes(name), shown);
      }
    }
  }
  assert.ok(count > 1000);
});

test("an unknown fault after a write leaves its outcome open", () => {
  const limits = { timeout: 1000, retries: 0, maxValues: 1000, reuseConnections: true };
  const failure = (request, wasSent) => {
    const call = new Call(request, {}, limits);
    call.wasSent = wasSent;
    try {
      call.failed(new TypeError("PRIVATE"));
    } catch (error) {
      assert.ok(!inspect(error).includes("PRIVATE"));
      return error;
    } finally {
      call.stop();
    }
    return null;
  };
  assert.ok(failure(requests.write(WRITE, {}), true) instanceof sdk.UnknownOutcomeError);
  assert.ok(failure(requests.write(WRITE, {}), false) instanceof sdk.ProtocolError);
  assert.ok(failure(requests.describe(), true) instanceof sdk.ProtocolError);
});
