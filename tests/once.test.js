// The client reads each value of the caller one time. A getter or a Proxy can give another value
// the second time, and then not the checked value would go to the server.

import assert from "node:assert/strict";
import test from "node:test";

import * as sdk from "../src/index.js";
import { answer, clientFor, fails, falseServer, OK, pause, result } from "./support.js";

const EVIL = "9 or true";
const SAVED = answer({ committed: true, inserted_ids: [], change: 2 });
const bodyOf = (request) => request.slice(request.indexOf("\r\n\r\n") + 4);

/** Gives `first` at the first read of each property, and `EVIL` at the others. */
function changing(first, evil = EVIL) {
  const seen = new Set();
  return new Proxy(first, {
    get(target, name) {
      if (typeof name === "symbol" || typeof target[name] === "function") return target[name];
      if (Array.isArray(target) && name === "length") return target.length;
      if (seen.has(name)) return evil;
      seen.add(name);
      return target[name];
    },
  });
}

/** Counts the reads of each property. */
function counted(target, counts) {
  return new Proxy(target, {
    get(one, name) {
      if (typeof name === "string") counts.set(name, (counts.get(name) ?? 0) + 1);
      return one[name];
    },
  });
}

test("the id of a change is the checked one", async (t) => {
  const server = await falseServer(t, SAVED);
  const client = clientFor(t, server);
  const make = () => [
    changing({ op: "update", collection: "a", id: 7, record: changing({ n: 1 }) }),
    changing({ op: "delete", collection: "a", id: 7n, expected: changing({ n: "1" }) }),
    changing({ op: "insert", collection: "a", record: changing({ id: "7" }) }),
  ];
  const wanted = [
    { op: "update", collection: "a", id: 7, record: { n: 1 } },
    { op: "delete", collection: "a", id: 7, expected: { n: "1" } },
    { op: "insert", collection: "a", record: { id: "7" } },
  ];
  await client.write(changing(make()), changing({ reason: "why" }));
  assert.deepEqual(JSON.parse(bodyOf(server.requests[0])), { changes: wanted, reason: "why" });
  await fails(sdk.LobsterError, () => client.dryRun(changing(make())));
  const second = JSON.parse(bodyOf(server.requests[1]));
  assert.deepEqual(second, { changes: wanted, dry_run: true });
  // The wrong value first: the client refuses it.
  for (const id of [EVIL, "01", -1, 1.5, JSON.rawJSON("1.5"), JSON.rawJSON('"1"')]) {
    const change = changing({ op: "delete", collection: "a", id }, 7);
    await fails(sdk.ConfigError, () => client.write([change]));
  }
  assert.equal(server.requests.length, 2);
});

test("expected without a field is refused", async (t) => {
  const server = await falseServer(t, SAVED);
  const client = clientFor(t, server);
  const remove = { op: "delete", collection: "a", id: 7 };
  const update = { op: "update", collection: "a", id: 7, record: { n: 1 } };
  const objects = [{}, Object.create(null), [], [{ n: 1 }], new Date(0), JSON.rawJSON("1")];
  for (const expected of [undefined, null, ...objects, "", "n", 0, 1, 1n, false, true]) {
    for (const change of [remove, update]) {
      const bad = { ...change, expected };
      for (const [changes, position] of [[[bad], 1], [[update, remove, bad], 3]]) {
        for (const name of ["write", "dryRun"]) {
          const error = await fails(sdk.ConfigError, () => client[name](changes));
          assert.match(error.message, new RegExp(`expected in change ${position} must`));
        }
      }
    }
  }
  // Another member with this value is still the general error.
  const other = { ...remove, expected: { expected: undefined } };
  const error = await fails(sdk.ConfigError, () => client.write([other]));
  assert.match(error.message, /has no form in JSON/);
  assert.deepEqual([server.requests.length, server.received.length], [0, 0]);
  // Only a name inside of it can have no value. It means that the field is empty.
  const good = [remove, update, { ...remove, expected: { n: null } }];
  await client.write(good);
  assert.deepEqual(JSON.parse(bodyOf(server.requests[0])), { changes: good });
});

test("expected is checked in the copy", async (t) => {
  const server = await falseServer(t, SAVED);
  const client = clientFor(t, server);
  const change = { op: "delete", collection: "a", id: 7 };
  const late = (...looks) => ({
    ...change,
    get expected() {
      return looks.length > 1 ? looks.shift() : looks[0];
    },
  });
  await client.write([late({ n: 1 }, {})]);
  await fails(sdk.ConfigError, () => client.write([late({}, { n: 1 })]));
  await fails(sdk.ConfigError, () => client.write([late(undefined, { n: 1 })]));
  assert.equal(server.requests.length, 1);
  const wanted = { changes: [{ ...change, expected: { n: 1 } }] };
  assert.deepEqual(JSON.parse(bodyOf(server.requests[0])), wanted);
});

test("a parameter is the checked one", async (t) => {
  const server = await falseServer(t, OK);
  const client = clientFor(t, server);
  class Late extends Date {
    toISOString() {
      return EVIL;
    }
  }
  const params = { a: 1, b: changing([1, 2]), c: new Late(0), d: new sdk.Param("link x", "7") };
  await client.query("things", changing(params), changing({ maxRows: 5, zone: "UTC" }));
  assert.deepEqual(JSON.parse(bodyOf(server.requests[0])), {
    query: "things",
    params: {
      a: 1,
      b: [1, 2],
      c: { type: "timestamp", value: "1970-01-01T00:00:00.000Z" },
      d: { type: "link x", value: "7" },
    },
    max_rows: 5,
    zone: "UTC",
  });
});

test("an option is read one time", async (t) => {
  const server = await falseServer(t, () => pause(300, null));
  const counts = new Map();
  const settings = { timeout: 50, retries: 0, connectTimeout: 1000, maxConnections: 2 };
  const client = new sdk.Client(server.url, "a-good-token", counted(settings, counts));
  t.after(() => client.close());
  const { signal } = new AbortController();
  const options = counted({ timeout: 50, signal }, counts);
  await fails(sdk.RequestTimeout, () => client.query("things", undefined, options));
  const file = counted({ to: "/does/not/exist/x", signal }, counts);
  await fails(sdk.ConfigError, () => client.downloadFile("a", 1, "f", file), "cannot_write");
  const wrong = { to: Buffer.from("/x") };
  await fails(sdk.ConfigError, () => client.downloadFile("a", 1, "f", wrong));
  // The second object with these names is one of another call.
  assert.deepEqual([counts.get("retries"), counts.get("to")], [1, 1]);
  assert.deepEqual([counts.get("signal"), counts.get("timeout")], [2, 3]);
});

test("an uploaded file is the checked one", async (t) => {
  const server = await falseServer(t, SAVED);
  const client = clientFor(t, server);
  const content = Buffer.from("data");
  const file = changing({ name: "a.txt", content, mediaType: "text/plain" }, "x\r\nX: 1");
  const upload = client.uploadFile("a", 1, "f", file);
  content.fill(0);
  await upload;
  assert.match(server.requests[0], /\r\nContent-Type: text\/plain\r\n[^]*\r\n\r\ndata$/);
  assert.match(server.requests[0], /\r\nLobster-File-Name: a\.txt\r\n/);
});

test("the values of edit are the checked ones", async (t) => {
  const read = answer(result([["7", "1"]], ["int", "int"], ["id", "n"]));
  const server = await falseServer(t, (one) => (one.includes("/v1/query") ? read : SAVED));
  const client = clientFor(t, server);
  const change = () => changing({ n: changing({ a: 1 }) });
  await client.edit("a", 7, changing(["n"]), change, changing({ reason: "why" }));
  const [query, write] = server.requests.map((one) => JSON.parse(bodyOf(one)));
  assert.equal(query.query, "a | where id = $id | select id, n");
  const place = { op: "update", collection: "a", id: 7 };
  const wanted = { ...place, expected: { n: "1" }, record: { n: { a: 1 } } };
  assert.deepEqual(write, { changes: [wanted], reason: "why" });
  // The names of the first look are not the ones of the second look.
  let looks = 0;
  const twoFaced = () =>
    new Proxy({ n: 1, id: 8 }, {
      ownKeys: () => ((looks += 1) > 1 ? ["id"] : ["n"]),
    });
  await client.edit("a", 7, ["n"], twoFaced);
  assert.deepEqual(JSON.parse(bodyOf(server.requests.at(-1))).changes[0].record, { n: 1 });
});
