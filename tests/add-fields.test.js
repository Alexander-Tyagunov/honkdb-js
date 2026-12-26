// New fields in a collection, and the members of an answer that the client does not know.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import test from "node:test";
import { inspect } from "node:util";

import * as sdk from "../src/index.js";
import { answer, clientFor, fails, falseServer, MARKER, realServer, result } from "./support.js";

const SETUP = JSON.parse(readFileSync(new URL("../conformance/setup.json", import.meta.url)));
const NOTE = {
  op: "add_fields",
  collection: "orders",
  fields: [{ name: "note", type: "string" }],
};
const GIFT = { ...NOTE, fields: [{ name: "gift", type: "link products" }] };
const SAVED = { committed: true, inserted_ids: [] };
const TRIED = { committed: false, dry_run: true, records: [], more: 0 };
const ADDED = { collection: "orders", field: "note", filled: 0 };

const refusal = (status, code) => answer({ error: { code, message: MARKER } }, status);
const plain = (value) => JSON.parse(JSON.stringify(value));

/** A server with collections and with a role of the database. */
async function shop(t) {
  const server = await realServer(t, { flags: SETUP.options });
  const client = clientFor(t, server);
  await client.write(SETUP.changes);
  return { server, client };
}

/** A program between the client and the server that loses the first `losses` answers to writes. */
async function losing(t, server, losses) {
  const forward = (request) =>
    new Promise((resolve, reject) => {
      let data = Buffer.alloc(0);
      const socket = connect(server.port, "127.0.0.1", () => socket.write(request));
      socket.on("error", reject);
      socket.on("data", (part) => {
        data = Buffer.concat([data, part]);
        const end = data.indexOf("\r\n\r\n");
        const length = /\r\ncontent-length: (\d+)/i.exec(data.toString("latin1", 0, end));
        if (end < 0 || data.length < end + 4 + Number(length[1])) return;
        socket.destroy();
        resolve(data);
      });
    });
  let left = losses;
  const reply = async (request) => {
    const got = await forward(request);
    if (!request.startsWith("POST /v1/write ") || left === 0) return got;
    left -= 1;
    return null;
  };
  return falseServer(t, reply, { hasCheck: false });
}

test("a person decides about the roles", async (t) => {
  const { client } = await shop(t);
  const [tried] = (await client.dryRun([NOTE])).addedFields;
  assert.deepEqual([tried.collection, tried.field, tried.filled], ["orders", "note", 0]);
  assert.deepEqual([tried.visibleToRoles, tried.writableByRoles], [["own"], ["own"]]);
  const error = await fails(sdk.RolesCanUseError, () => client.write([NOTE]), "roles_can_use");
  assert.ok(error instanceof sdk.RequestError);
  assert.equal(error.status, 409);
  assert.match(error.message, /a person decides/);
  assert.doesNotMatch(error.message, /true/i);
  const again = await fails(sdk.RolesCanUseError, () => client.write([NOTE]));
  assert.equal(again.message, error.message);
  await fails(sdk.RequestError, () => client.query("orders | select note"), "unknown_name");

  const saved = await client.write([{ ...NOTE, roles_can_use: true, fill: { note: "old" } }]);
  const [added] = saved.addedFields;
  assert.ok(added.filled > 0);
  // After a write, the server does not tell the roles. That is not the same as none.
  assert.deepEqual([added.visibleToRoles, added.writableByRoles], [null, null]);
  assert.deepEqual(saved.secondLinks, []);
  assert.ok((await client.query("orders")).columns.includes("note"));
  assert.deepEqual((await client.query("orders | select note")).rows[0], ["old"]);
});

test("a second link", async (t) => {
  const { client } = await shop(t);
  const link = {
    collection: "orders",
    field: "gift",
    target: "products",
    use: "has(orders.product)",
    other: {},
  };
  assert.deepEqual(plain((await client.dryRun([GIFT])).secondLinks), [link]);
  const saved = await client.write([{ ...GIFT, roles_can_use: true }]);
  assert.deepEqual(plain(saved.secondLinks), [link]);
});

test("a repeated answer does not tell the new fields", async (t) => {
  const { server, client } = await shop(t);
  const keyed = clientFor(t, await losing(t, server, 1), { writeKeys: true }, server.token);
  const saved = await keyed.write([{ ...GIFT, roles_can_use: true }]);
  assert.deepEqual([saved.replayed, saved.addedFields, saved.secondLinks], [true, null, null]);
  assert.ok((await client.query("orders")).columns.includes("gift"));
  const between = await losing(t, server, 1);
  const once = clientFor(t, between, {}, server.token);
  await fails(sdk.UnknownOutcomeError, () => once.write([{ ...NOTE, roles_can_use: true }]));
  assert.equal(between.requests.length, 1);
});

test("new fields that the server does not tell", async (t) => {
  const link = { collection: "a", field: "b", target: "c", use: "d" };
  const undo = { op: "undo", change: 1 };
  for (const [body, name] of [
    [SAVED, "write"],
    [TRIED, "dryRun"],
  ]) {
    for (const [change, members, added, second] of [
      [NOTE, {}, undefined, undefined],
      [NOTE, { second_links: [link] }, undefined, 1],
      [NOTE, { added_fields: [ADDED] }, 1, 0],
      [NOTE, { added_fields: [] }, 0, 0],
      [undo, {}, 0, 0],
    ]) {
      const client = clientFor(t, await falseServer(t, answer({ ...body, ...members })));
      const got = await client[name]([{ op: "keep_history" }, change]);
      assert.deepEqual([got.addedFields?.length, got.secondLinks?.length], [added, second]);
      if (added === undefined) assert.equal(got.addedFields, null);
    }
  }
});

test("the three answers about roles", async (t) => {
  const send = async (more) => {
    const body = { ...TRIED, added_fields: [{ ...ADDED, ...more }] };
    return clientFor(t, await falseServer(t, answer(body))).dryRun([NOTE]);
  };
  for (const roles of [["a", "b"], [], true, false]) {
    const [added] = (await send({ visible_to_roles: roles })).addedFields;
    assert.deepEqual([added.visibleToRoles, added.writableByRoles], [roles, null]);
  }
  assert.equal((await send({})).addedFields[0].visibleToRoles, null);
  for (const wrong of [null, 1, "own", [1], [null], {}]) {
    await fails(sdk.ProtocolError, () => send({ writable_by_roles: wrong }));
  }
});

test("the client never adds the answer of a person", async (t) => {
  const server = await falseServer(t, refusal(409, "roles_can_use"));
  const client = clientFor(t, server);
  for (const [change, hasIt] of [
    [NOTE, false],
    [{ ...NOTE, roles_can_use: false }, true],
  ]) {
    const before = server.requests.length;
    await fails(sdk.RolesCanUseError, () => client.dryRun([change]));
    for (let at = 0; at < 2; at += 1) {
      await fails(sdk.RolesCanUseError, () => client.write([change]));
    }
    const sent = server.requests.slice(before);
    assert.equal(sent.length, 3);
    for (const one of sent) {
      assert.equal(one.includes("roles_can_use"), hasIt);
      assert.ok(!one.includes('"roles_can_use":true'));
    }
  }
});

test("a lost value of new fields is not sent", async (t) => {
  const server = await falseServer(t, null);
  const client = clientFor(t, server);
  const wrong = [
    ...[null, {}, { note: null }, { a: 1, note: null }, [1], "note", 1n].map((fill) => ({ fill })),
    { fields: [] },
  ];
  for (const more of wrong) {
    const changes = [{ op: "delete", collection: "orders", id: 1 }, { ...NOTE, ...more }];
    for (const name of ["write", "dryRun"]) {
      const error = await fails(sdk.ConfigError, () => client[name](changes), "invalid_argument");
      assert.match(error.message, /in change 2, fi/);
    }
  }
  for (const fill of [undefined, { note: undefined }]) {
    await fails(sdk.ConfigError, () => client.write([{ ...NOTE, fill }]));
  }
  await fails(sdk.ConfigError, () => client.write([{ ...NOTE, roles_can_use: undefined }]));
  assert.equal(server.requests.length, 0);
});

test("no member of an answer goes away without a word", async (t) => {
  const more = { new: { deep: [1, MARKER, "1.50"] }, constructor: "x" };
  const query = result([], []);
  const parts = {
    added_fields: [{ ...ADDED, ...more }],
    second_links: [{ collection: "a", field: "b", target: "c", use: "d", ...more }],
  };
  const all = (found) => [found, found.addedFields[0], found.secondLinks[0]];
  const alone = (found) => [found];
  const cases = [
    [
      { ...query, stats: { ...query.stats, ...more } },
      (client) => client.query("x"),
      (found) => [found, found.stats],
    ],
    [{ ...SAVED, ...parts }, (client) => client.write([NOTE]), all],
    [{ ...TRIED, ...parts }, (client) => client.dryRun([NOTE]), all],
    [{ changes: [], more: 0 }, (client) => client.history(), alone],
    [{ file: "a", records: 1 }, (client) => client.backup(), alone],
    [{ version: "9" }, (client) => client.info(), alone],
  ];
  for (const [body, call, places] of cases) {
    const server = await falseServer(t, answer({ ...body, ...more }));
    const found = await call(clientFor(t, server));
    for (const place of places(found)) {
      assert.equal(Object.getPrototypeOf(place.other), null);
      assert.deepEqual(plain(place.other), more);
    }
    for (const text of [inspect(found, { depth: 20 }), String(found)]) {
      assert.ok(!text.includes(MARKER) && !text.includes("deep"));
    }
  }
});

test("an error has no unknown member", async (t) => {
  // The answer has an error at another place.
  const broken = await falseServer(t, answer({ ...TRIED, more: "x", [MARKER]: MARKER }));
  await fails(sdk.ProtocolError, () => clientFor(t, broken).dryRun([NOTE]));
  const long = await falseServer(t, answer({ ...SAVED, new: Array(5000).fill(1) }));
  const error = await fails(sdk.UnknownOutcomeError, () =>
    clientFor(t, long, { maxValues: 1000 }).write([NOTE]),
  );
  assert.equal(error.reason, "answer_too_large");
  const levels = `${"[".repeat(140)}${"]".repeat(140)}`;
  const deep = await falseServer(t, answer(Buffer.from(`{"version":"1","new":${levels}}`)));
  await fails(sdk.ProtocolError, () => clientFor(t, deep).info());
});

test("edit sends no unknown member", async (t) => {
  const read = { ...result([["1", "5"]], ["int", "int"], ["id", "n"]), new: "unknown" };
  const server = await falseServer(t, (_, count) => answer(count === 1 ? read : SAVED));
  await clientFor(t, server).edit("things", 1, ["n"], ({ n }) => ({ n: n + 1 }));
  assert.ok(server.requests[1].includes('"expected":{"n":"5"}'));
  assert.ok(!server.requests[1].includes("unknown"));
});

test("an unknown code after a write is an unknown outcome", async (t) => {
  const read = answer(result([["1", "5"]], ["int", "int"], ["id", "n"]));
  const info = answer({ version: "9", idempotency: { seconds: 3600 } });
  let runs = 0;
  const change = () => {
    runs += 1;
    return { n: 6 };
  };
  const calls = {
    write: (client) => client.write([NOTE]),
    upload: (client) => client.uploadFile("a", 1, "f", { name: "n", content: Buffer.alloc(0) }),
    backup: (client) => client.backup(),
    edit: (client) => client.edit("things", 1, ["n"], change),
  };
  const isRead = (request) => request.includes(" /v1/query ");
  const isWrite = (request) => !isRead(request) && !request.startsWith("GET");
  const statuses = [400, 401, 403, 408, 409, 413, 422, 429, 500, 503, 507];
  const errors = statuses.map((status) => [status, "new_code"]);
  for (const [status, code] of errors) {
    for (const writeKeys of [false, true]) {
      for (const [name, call] of Object.entries(calls)) {
        runs = 0;
        const server = await falseServer(t, (request) => {
          if (isRead(request)) return read;
          return isWrite(request) ? refusal(status, code) : info;
        });
        const client = clientFor(t, server, { writeKeys });
        const error = await fails(sdk.UnknownOutcomeError, () => call(client));
        assert.deepEqual([error.reason, error.status], [code, status], name);
        assert.match(error.message, /does not know the code, so the write can be saved/);
        assert.equal(error.serverMessage().message, MARKER);
        // No write goes out again, and the function of edit runs one time.
        assert.equal(server.requests.filter(isWrite).length, 1, name);
        assert.equal(runs, name === "edit" ? 1 : 0);
      }
    }
  }
});

test("an error of a write that does not say enough is an unknown outcome", async (t) => {
  for (const status of [400, 401, 403, 404, 408, 409, 413, 429, 500, 503, 507]) {
    for (const code of [{}, { code: 5 }, { code: "New Code" }, { code: "internal" }]) {
      const server = await falseServer(t, answer({ error: { message: "x", ...code } }, status));
      const write = () => clientFor(t, server).write([NOTE]);
      const error = await fails(sdk.UnknownOutcomeError, write);
      assert.equal(error.status, status);
      assert.doesNotMatch(error.message, /does not know/);
      assert.equal(server.requests.length, 1);
    }
  }
});

test("an unknown code without a write is a plain error", async (t) => {
  for (const call of [(one) => one.query("things"), (one) => one.dryRun([NOTE])]) {
    const client = clientFor(t, await falseServer(t, refusal(409, "new_code")));
    const error = await fails(sdk.RequestError, () => call(client), "new_code");
    assert.deepEqual([error.constructor, error.detail], [sdk.RequestError, null]);
  }
});

test("an unknown code after a lost answer is an unknown outcome", async (t) => {
  const isWrite = (request) => request.startsWith("POST");
  const server = await falseServer(t, (request) => {
    if (!isWrite(request)) return answer({ version: "9", idempotency: { seconds: 3600 } });
    if (server.requests.filter(isWrite).length === 1) return null;
    return refusal(409, "new_code");
  });
  const client = clientFor(t, server, { writeKeys: true });
  const error = await fails(sdk.UnknownOutcomeError, () => client.write([NOTE]));
  assert.equal(error.reason, "connection_failed");
  assert.equal(server.requests.filter(isWrite).length, 2);
});

test("what the server says about itself", async (t) => {
  const info = await clientFor(t, await realServer(t)).info();
  assert.match(info.version, /^\d+\.\d+\.\d+/);
  const changes = ["add_fields", "rename_field", "rename_collection"];
  assert.deepEqual([info.schemaChanges, info.keySeconds], [changes, 3600]);
  assert.equal(info.other.limits.file_bytes, 25 << 20);
  const send = async (body) => clientFor(t, await falseServer(t, answer(body))).info();
  // An older server has only some of them, and a later one can have more operations.
  assert.deepEqual((await send({ version: "0.1.0" })).schemaChanges, []);
  const names = ["add_fields", "x"];
  const later = await send({ version: "9", schema_changes: names });
  assert.deepEqual([later.schemaChanges, later.keySeconds], [names, null]);
  for (const wrong of [{}, { version: 1 }, { version: "1", schema_changes: "add_fields" }]) {
    await fails(sdk.ProtocolError, () => send(wrong));
  }
});

test("a field can come between two answers", async (t) => {
  // The client keeps no columns and no types from an earlier answer.
  const answers = [
    result([["1", 1.5]], ["int", "float"], ["id", "a"]),
    result([[1.5, "1", "x"]], ["float", "int", "planet"], ["a", "id", "new"]),
    result([["7", { b: 1 }]], ["int", "planet"], ["a", "id"]),
  ];
  const client = clientFor(t, await falseServer(t, (_, count) => answer(answers[count - 1])));
  const found = [];
  for (const _ of answers) found.push(...(await client.query("x")).records());
  assert.deepEqual(plain(found), [
    { id: 1, a: 1.5 },
    { a: 1.5, id: 1, new: "x" },
    { a: 7, id: { b: 1 } },
  ]);
});

test("a new header of the server keeps the connection open", async (t) => {
  for (const [header, connections] of [
    ["Lobster-New: 1", 1],
    ["X-New: 1", 2],
  ]) {
    const server = await falseServer(t, answer(result([["1"]], ["int"]), 200, [header]));
    const client = clientFor(t, server);
    await client.query("x");
    await client.query("x");
    assert.equal(server.connections, connections, header);
  }
});
