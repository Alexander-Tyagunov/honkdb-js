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
        record: "3",
        cites: ["x/1"],
      },
    ],
    more: 0,
    from_others: 0,
    steps: [
      { record: "x/1", by: "start" },
      { note: "1", by: "about", from: 0, score: 0.5 },
    ],
  },
  content: {
    pages: [{ document: 1, blocks: [{ id: 1, settings: { a: [1.5] } }] }],
    next: { after: "x" },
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
const LOAD = { inserted: 1, updated: 0, deleted: 0 };
Object.assign(BODIES, {
  schema: {
    version: "x",
    zone: "x",
    history: { days: 1 },
    caller: { name: "x", role: "x", database_role: "x", can_remember: true },
    collections: [
      {
        name: "x",
        access: "x",
        memory: true,
        is_filtered: true,
        count: 1,
        fields: [
          {
            name: "x",
            type: "x",
            choices: ["x"],
            indexed: true,
            required: true,
            unique: true,
            default: { a: 1 },
            default_expression: "x",
            auto: "x",
          },
        ],
        computed: [{ name: "x", type: "x", expression: "x" }],
        checks: [{ condition: "x", message: "x" }],
        unique_together: [["x"]],
      },
    ],
  },
  load: { committed: true, change: 1, ...LOAD, refs: { a: "1" }, refs_complete: true },
  dryRunLoad: { committed: false, dry_run: true, ...LOAD, roles_changed: ["x"] },
});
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
  content: (client) => client.content("pages"),
  tryPattern: (client) =>
    client.tryPattern("a", { values: ["b"], collection: "c", field: "d" }),
};
const INSERT = [{ op: "insert", collection: "a", ref: "a", record: {} }];
Object.assign(CALLS, {
  schema: (client) => client.schema(),
  load: (client) => client.load(INSERT),
  dryRunLoad: (client) => client.dryRunLoad(INSERT),
});
const WRITES = ["write", "uploadFile", "backup", "remember", "forget", "load"];
// The same request without `dry_run` is a write, so a wrong answer can come after one.
const TRIES = ["dryRun", "dryRunLoad"];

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
        assert.ok(error instanceof sdk.HonkError, `${shown}: ${error}`);
        // The guard in `Call` is only for faults that nobody knows, so nothing here needs it.
        assert.ok(!`${error.message}${error.detail}`.includes("not readable"), shown);
        error.serverMessage()?.placeIn("x");
        const isUnknown = error instanceof sdk.UnknownOutcomeError;
        if (status === 200 && !(isUnknown && TRIES.includes(name))) {
          assert.equal(isUnknown, WRITES.includes(name), shown);
        }
      }
    }
  }
  assert.ok(count > 1000);
});

test("a wrong type in a line of an export is never an error of JavaScript", async (t) => {
  let data = OK;
  const server = await falseServer(t, () => data);
  const client = clientFor(t, server, { retries: 0 });
  const head = { columns: ["a", "b"], types: ["int", "money EUR"] };
  const good = [head, ["1", "2.50"], { end: true, rows: 1 }];
  const all = [...good.keys()].flatMap((at) =>
    [...changed(good[at])].map((part) => good.with(at, part)),
  );
  for (const part of changed(ERROR)) all.push([head, part]);
  assert.ok(all.length > 100);
  for (const parts of all) {
    const text = parts.map((part) => `${JSON.stringify(part)}\n`).join("");
    data = answer(Buffer.from(text), 200, [], { type: "application/x-ndjson" });
    try {
      for await (const row of await client.export("orders")) inspect(row);
    } catch (error) {
      assert.ok(error instanceof sdk.HonkError, `${text}: ${error}`);
      assert.ok(!`${error.message}${error.detail}`.includes("not readable"), text);
      error.serverMessage()?.placeIn("x");
    }
  }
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
