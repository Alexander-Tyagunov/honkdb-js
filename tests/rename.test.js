// New names of fields and collections, the texts for a person, and a write without its answer.

import assert from "node:assert/strict";
import { connect } from "node:net";
import test from "node:test";
import { inspect } from "node:util";

import * as sdk from "../src/index.js";
import { answer, clientFor, fails, falseServer, MARKER, realServer, result } from "./support.js";

const THINGS = {
  op: "create_collection",
  collection: "things",
  fields: [{ name: "n", type: "int" }],
};
const INSERT = { op: "insert", collection: "things", record: { n: 1 } };
const RENAME = { op: "rename_field", collection: "things", field: "n", to: "count" };
const WHOLE = { op: "rename_collection", collection: "things", to: "parts" };
const LINE = { collection: "a", field: "b", to: "c", rules_changed: 1, links_changed: 2 };
const SAVED = { committed: true, inserted_ids: [] };
const TRIED = { committed: false, dry_run: true, records: [], more: 0 };
const REPLAYED = "Honk-Replayed: yes";
const GONE = "saved_answer_unavailable";

const refusal = (status, code) => answer({ error: { code, message: MARKER } }, status);
const plain = (value) => JSON.parse(JSON.stringify(value));
const isWrite = (request) => request.startsWith("POST /v1/write ");
const send = async (t, name, body, change, more = []) => {
  const data = answer(body, 200, more);
  // The server knows a write again only by its key.
  const info = answer({ version: "9", idempotency: { seconds: 3600 } });
  const server = await falseServer(t, (request) => (request.startsWith("GET ") ? info : data));
  const client = clientFor(t, server, { writeKeys: more.length > 0 });
  return client[name]([{ op: "keep_history" }, change]);
};

test("new names", async (t) => {
  const whole = { ...LINE, field: null, rules: ["r"], roles_not_changed: ["x"], new: 1 };
  const same = { collection: "a", to: "c", rulesChanged: 1, linksChanged: 2 };
  for (const [name, body] of [
    ["write", SAVED],
    ["dryRun", TRIED],
  ]) {
    const { renamed } = await send(t, name, { ...body, renamed: [LINE, whole] }, WHOLE);
    assert.deepEqual(plain(renamed), [
      { ...same, field: "b", rules: null, rolesNotChanged: null, other: {} },
      { ...same, field: null, rules: ["r"], rolesNotChanged: ["x"], other: { new: 1 } },
    ]);
  }
});

test("names that the server does not tell", async (t) => {
  for (const [name, body, change, more, wanted] of [
    ["write", SAVED, RENAME, [], null],
    ["write", SAVED, WHOLE, [], null],
    ["dryRun", TRIED, RENAME, [], null],
    ["write", SAVED, INSERT, [REPLAYED], null],
    ["write", SAVED, INSERT, [], []],
    ["dryRun", TRIED, INSERT, [], []],
  ]) {
    const got = await send(t, name, body, change, more);
    assert.deepEqual(got.renamed, wanted);
    assert.equal(got.schemaKept, more.length ? null : false);
  }
});

test("wrong lines of new names", async (t) => {
  const wrong = Object.keys(LINE).map((left) => ({ ...LINE, [left]: undefined }));
  wrong.push({ ...LINE, field: 1 }, { ...LINE, rules: "x" }, { ...LINE, rules: [1] });
  wrong.push({ ...LINE, roles_not_changed: null }, { ...LINE, links_changed: "2" }, 1);
  for (const line of wrong) {
    const renamed = [line];
    await fails(sdk.UnknownOutcomeError, () => send(t, "write", { ...SAVED, renamed }, RENAME));
    await fails(sdk.ProtocolError, () => send(t, "dryRun", { ...TRIED, renamed }, RENAME));
  }
});

test("the texts for a person", async (t) => {
  const texts = { outside: `${MARKER}1`, older_versions: `${MARKER}2`, reuse_risk: `${MARKER}3` };
  const more = { ...texts, roles_changed: ["own"], schema_kept: true };
  const tried = await send(t, "dryRun", { ...TRIED, ...more }, RENAME);
  const { outside, olderVersions, reuseRisk } = tried;
  assert.deepEqual([outside, olderVersions, reuseRisk], Object.values(texts));
  assert.deepEqual([tried.rolesChanged, tried.schemaKept], [["own"], true]);
  const body = { ...SAVED, note: MARKER, schema_kept: true };
  const saved = await send(t, "write", body, { op: "undo", change: 1 });
  assert.deepEqual([saved.note, saved.schemaKept], [MARKER, true]);
  assert.equal((await send(t, "write", body, RENAME, [REPLAYED])).note, MARKER);
  for (const one of [tried, saved]) {
    assert.deepEqual(plain(one.other), {});
    assert.ok(!inspect(one, { depth: 9 }).includes(MARKER));
  }
  const none = await send(t, "dryRun", TRIED, RENAME);
  const found = [none.outside, none.olderVersions, none.reuseRisk, none.rolesChanged];
  assert.deepEqual([...found, none.schemaKept], [null, null, null, null, false]);
  assert.equal((await send(t, "write", SAVED, RENAME)).note, null);
  for (const name of Object.keys(more)) {
    const wrong = { ...TRIED, [name]: 1, x: MARKER };
    await fails(sdk.ProtocolError, () => send(t, "dryRun", wrong, RENAME));
  }
});

test("the client never adds reuse_names", async (t) => {
  for (const [status, code] of [
    [409, "name_retired"],
    [403, "owner_only"],
  ]) {
    const server = await falseServer(t, refusal(status, code));
    const client = clientFor(t, server);
    for (const name of ["dryRun", "write", "write"]) {
      const error = await fails(sdk.HonkError, () => client[name]([RENAME]), code);
      assert.doesNotMatch(error.message, /reuse/);
    }
    assert.equal(server.requests.length, 3);
    assert.ok(!server.requests.join("").includes("reuse_names"));
  }
  const server = await falseServer(t, answer({ ...SAVED, renamed: [LINE] }));
  await clientFor(t, server).write([{ ...RENAME, reuse_names: ["count"] }]);
  assert.ok(server.requests[0].includes('"reuse_names":["count"]'));
});

test("lost names are not sent", async (t) => {
  const server = await falseServer(t, null);
  const client = clientFor(t, server);
  const names = "rename_field rename_collection add_fields create_collection set_computed";
  const wrong = [null, [], "count", true, { count: 1 }, ["count", null], [1], [1n], 1n];
  for (const op of names.split(" ")) {
    for (const value of wrong) {
      const changes = [INSERT, { op, collection: "things", reuse_names: value }];
      for (const name of ["write", "dryRun"]) {
        const error = await fails(sdk.ConfigError, () => client[name](changes));
        assert.match(error.message, /in change 2, reuse_names must be/);
      }
    }
    const lost = [{ op, collection: "things", reuse_names: undefined }];
    await fails(sdk.ConfigError, () => client.write(lost));
  }
  assert.equal(server.requests.length, 0);
});

/** A false server with keys. Each write takes the next answer. */
async function replies(t, ...writes) {
  const read = answer(result([["1", "5"]], ["int", "int"], ["id", "n"]));
  return falseServer(t, (request) => {
    if (request.startsWith("GET ")) {
      return answer({ version: "9", idempotency: { seconds: 3600 } });
    }
    return isWrite(request) ? writes.shift() : read;
  });
}

test("the write is saved, but its answer is not there", async (t) => {
  let runs = 0;
  const change = () => {
    runs += 1;
    return { n: 6 };
  };
  const calls = {
    write: (client) => client.write([INSERT]),
    edit: (client) => client.edit("things", 1, ["n"], change),
  };
  for (const lost of [[], [null], [null, null]]) {
    for (const [name, call] of Object.entries(calls)) {
      runs = 0;
      const server = await replies(t, ...lost, refusal(409, GONE));
      const client = clientFor(t, server, { writeKeys: true });
      const error = await fails(sdk.SavedAnswerUnavailableError, () => call(client), GONE);
      assert.deepEqual([error.status, error.operation], [409, name]);
      assert.match(error.message, /the write is saved/);
      assert.equal(error.serverMessage().message, MARKER);
      // A program that catches one of these must not get it by accident.
      assert.ok(!(error instanceof sdk.RequestError || error instanceof sdk.UnknownOutcomeError));
      const writes = server.requests.filter(isWrite);
      const keys = writes.map((one) => /\r\nIdempotency-Key: (\S+)/.exec(one)[1]);
      assert.deepEqual([writes.length, new Set(keys).size], [lost.length + 1, 1]);
      assert.equal(runs, name === "edit" ? 1 : 0);
    }
  }
});

test("the code counts only with a key and its status", async (t) => {
  const good = refusal(409, GONE);
  const proxy = Buffer.from(good.toString("latin1").replace(/Honk-Api-Version/i, "X-Other"));
  assert.notDeepEqual(proxy, good);
  const odd = [400, 403, 410, 500, 503].map((status) => refusal(status, GONE));
  const cases = [[false, good], [true, proxy], ...odd.map((one) => [true, one])];
  for (const [writeKeys, data] of cases) {
    const server = await replies(t, data);
    const client = clientFor(t, server, { writeKeys });
    const error = await fails(sdk.UnknownOutcomeError, () => client.write([INSERT]));
    assert.equal(error.reason, GONE);
    assert.equal(server.requests.filter(isWrite).length, 1);
  }
  // A server without keys gets a write without one.
  const old = answer({ version: "1" });
  const server = await falseServer(t, (one) => (one.startsWith("GET ") ? old : good));
  const keyed = clientFor(t, server, { writeKeys: true });
  await fails(sdk.UnknownOutcomeError, () => keyed.write([INSERT]));
  const client = clientFor(t, await falseServer(t, good));
  for (const call of [() => client.query("things"), () => client.dryRun([INSERT])]) {
    assert.equal((await fails(sdk.RequestError, call, GONE)).constructor, sdk.RequestError);
  }
});

test("the other new codes say that nothing is saved", async (t) => {
  for (const [status, code, Kind] of [
    [400, "same_name", sdk.RequestError],
    [403, "owner_only", sdk.AuthError],
    [409, "name_retired", sdk.RequestError],
    [422, "too_many_renames", sdk.RequestError],
  ]) {
    for (const writeKeys of [false, true]) {
      const client = clientFor(t, await replies(t, refusal(status, code)), { writeKeys });
      const error = await fails(Kind, () => client.write([RENAME]), code);
      assert.equal(error.constructor, Kind);
    }
    // After a lost answer, they say nothing about the first try.
    const server = await replies(t, null, refusal(status, code));
    const client = clientFor(t, server, { writeKeys: true });
    const error = await fails(sdk.UnknownOutcomeError, () => client.write([RENAME]));
    assert.ok(!error.message.includes(code));
  }
});

// The same with a real server. After each lost answer, the test counts the records.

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

/** A server, its admin, and a program between that loses the first answer to a write. */
async function shop(t, afterLoss = () => {}) {
  const server = await realServer(t);
  const admin = clientFor(t, server);
  await admin.write([THINGS]);
  let isLost = false;
  const reply = async (request) => {
    const got = await forward(server, request);
    if (!isWrite(request) || isLost) return got;
    isLost = true;
    await afterLoss(admin, server);
    return null;
  };
  const between = await falseServer(t, reply, { hasCheck: false });
  const keyed = (token) => clientFor(t, between, { writeKeys: true }, token ?? server.token);
  return { server, admin, between, keyed };
}

test("a rename in a real server", async (t) => {
  const { admin } = await shop(t);
  await admin.write([INSERT]);
  const same = { rulesChanged: 0, linksChanged: 0, rules: [], rolesNotChanged: null, other: {} };
  const wanted = [
    { collection: "things", field: "n", to: "count", ...same },
    { collection: "things", field: null, to: "parts", ...same },
  ];
  const tried = await admin.dryRun([RENAME, WHOLE]);
  assert.deepEqual(plain(tried.renamed), wanted);
  assert.ok(tried.outside && tried.olderVersions);
  assert.deepEqual(plain((await admin.write([RENAME, WHOLE])).renamed), wanted);
  assert.equal((await admin.history({ limit: 1 })).entries[0].renamed.length, 2);
  assert.deepEqual((await admin.query("parts | select count")).rows, [[1]]);
  await fails(sdk.RequestError, () => admin.query("things"), "unknown_name");
  const field = { op: "add_fields", collection: "parts", fields: [{ name: "n", type: "int" }] };
  await fails(sdk.RequestError, () => admin.write([field]), "name_retired");
});

test("a rename between a lost answer and the repeat", async (t) => {
  for (const [change, name] of [
    [RENAME, "things"],
    [WHOLE, "parts"],
  ]) {
    const { admin, keyed } = await shop(t, (owner) => owner.write([change]));
    const saved = await keyed().write([INSERT]);
    assert.deepEqual([saved.replayed, saved.insertedIds], [true, [1]]);
    assert.equal((await admin.query(name)).rows.length, 1);
  }
});

test("a lost answer of a rename", async (t) => {
  const { admin, keyed } = await shop(t);
  const saved = await keyed().write([RENAME]);
  assert.deepEqual([saved.replayed, saved.renamed, saved.schemaKept], [true, null, null]);
  assert.deepEqual((await admin.query("things | select count")).rows, []);
});

test("a right that goes away before the repeat", async (t) => {
  const roleWith = (rule) => [{ op: "set_roles", roles: [{ name: "own", rule }] }];
  const less = (server) => server.writeSigned(roleWith("read things"));
  const gone = (server) => server.removeUser("own");
  // Without the user, the client cannot ask about keys. So it sends nothing again.
  for (const [name, takeAway, Kind, count] of [
    ["write", less, sdk.SavedAnswerUnavailableError, 2],
    ["edit", less, sdk.SavedAnswerUnavailableError, 2],
    ["write", gone, sdk.UnknownOutcomeError, 1],
    ["edit", gone, sdk.UnknownOutcomeError, 1],
  ]) {
    const { server, admin, between, keyed } = await shop(t, (_, real) => takeAway(real));
    await admin.write([INSERT]);
    await server.writeSigned(roleWith("read things; write things"));
    const client = keyed(await server.addToken("own", "own"));
    let runs = 0;
    const next = ({ n }) => {
      runs += 1;
      return { n: n + 1 };
    };
    const call = () =>
      name === "write" ? client.write([INSERT]) : client.edit("things", 1, ["n"], next);
    await fails(Kind, call);
    assert.equal(between.requests.filter(isWrite).length, count);
    const { rows } = await admin.query("things | select n");
    assert.deepEqual(rows, name === "write" ? [[1], [1]] : [[2]]);
    assert.equal(runs, name === "edit" ? 1 : 0);
  }
});

test("an undo that keeps the schema, and a purge", async (t) => {
  const { admin } = await shop(t);
  await admin.write([INSERT]);
  const other = { ...THINGS, collection: "others" };
  const { change } = await admin.write([other, INSERT]);
  const undo = [{ op: "undo", change }];
  assert.equal((await admin.dryRun(undo)).schemaKept, true);
  assert.equal((await admin.write(undo)).schemaKept, true);
  assert.deepEqual((await admin.query("others")).rows, []);
  const purged = await admin.write([{ op: "purge", collection: "things", id: 1 }]);
  assert.ok(purged.note);
});
