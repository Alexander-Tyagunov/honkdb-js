// The SHA-256 of a file: the check of a download, and an upload that replaces only a known file.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { inspect } from "node:util";

import * as sdk from "../src/index.js";
import {
  answer,
  clientFor,
  fails,
  falseServer,
  folderFor,
  realServer,
  result,
  shown,
} from "./support.js";

const { NO_FILE } = sdk;
const OLD = Buffer.from("old");
const NEW = Buffer.from("new");
const FILES = [Buffer.alloc(0), Buffer.from("abd"), Buffer.alloc(300_000, "x")];
const THINGS = {
  op: "create_collection",
  collection: "things",
  fields: [
    { name: "n", type: "int" },
    { name: "scan", type: "file" },
  ],
};
const SCAN = ["things", 1, "scan"];

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

function fileAnswer(content, ...hashes) {
  const name = "Content-Disposition: attachment; filename*=UTF-8''a.txt";
  const headers = [name, ...hashes.map((one) => `Lobster-File-Sha256: ${one}`)];
  return answer(content, 200, headers, { type: "application/octet-stream" });
}

/** A server with one record that has no file. */
async function setUp(t) {
  const client = clientFor(t, await realServer(t));
  const insert = { op: "insert", collection: "things", record: { n: 1 } };
  const { insertedIds } = await client.write([THINGS, insert]);
  assert.deepEqual(insertedIds, [1]);
  const put = (content, more) => client.uploadFile(...SCAN, { name: "a.txt", content, ...more });
  const read = async () => (await client.downloadFile(...SCAN)).content;
  const value = async () => (await client.query("things | select scan")).rows[0][0];
  return { client, put, read, value };
}

test("the hash of a download is the one of its bytes", async (t) => {
  for (const content of FILES) {
    const server = await falseServer(t, fileAnswer(content, sha256(content)));
    const client = clientFor(t, server);
    const found = await client.downloadFile(...SCAN);
    assert.equal(found.sha256, sha256(content));
    assert.ok(content.equals(found.content));
    assert.ok(!inspect(found).includes(sha256(content)));
    const to = join(folderFor(t), "copy");
    assert.equal((await client.downloadFile(...SCAN, { to })).sha256, sha256(content));
    assert.ok(content.equals(readFileSync(to)));
    assert.equal(server.connections, 1);
  }
});

test("a damaged file is an error", async (t) => {
  for (const content of FILES) {
    const server = await falseServer(t, fileAnswer(content, sha256("abc")));
    const client = clientFor(t, server);
    const to = join(folderFor(t), "copy");
    for (const more of [{}, { to }]) {
      const call = () => client.downloadFile(...SCAN, more);
      const error = await fails(sdk.ProtocolError, call, "file_hash_mismatch");
      for (const data of ["abc", content]) assert.ok(!shown(error).includes(sha256(data)));
    }
    assert.ok(!existsSync(to));
    assert.equal(server.requests.length, 2);
  }
});

test("other forms of the hash", async (t) => {
  const good = sha256("abc");
  const read = async (...hashes) => {
    const server = await falseServer(t, fileAnswer(Buffer.from("abc"), ...hashes));
    return clientFor(t, server).downloadFile(...SCAN);
  };
  assert.equal((await read()).sha256, null);
  const wrong = ["", good.toUpperCase(), good.slice(1), `${good}0`, "sha256"].map((one) => [one]);
  for (const hashes of [[good, good], ...wrong]) {
    await fails(sdk.ProtocolError, () => read(...hashes), "invalid_answer");
  }

  const file = { name: "a", type: "text/plain", size: 3 };
  const query = async (value) => {
    const server = await falseServer(t, answer(result([[value]], ["file"])));
    return (await clientFor(t, server).query("x")).rows[0][0];
  };
  for (const value of [file, { ...file, sha256: good }]) {
    assert.deepEqual({ ...(await query(value)) }, value);
  }
  assert.equal(await query(null), null);
  for (const hash of [null, "", good.toUpperCase(), "a".repeat(63), 1]) {
    await fails(sdk.ProtocolError, () => query({ ...file, sha256: hash }));
  }
});

test("an upload replaces only the expected file", async (t) => {
  const { client, put, read, value } = await setUp(t);
  const changed = async (content, expected) => {
    const before = await read();
    const call = () => put(content, { expected });
    const error = await fails(sdk.RecordChangedError, call, "record_changed");
    assert.equal(error.status, 409);
    assert.ok(!shown(error).includes(sha256(before)));
    assert.ok(before.equals(await read()));
  };
  await put(OLD, { expected: NO_FILE });
  await changed(NEW, NO_FILE);
  await changed(NEW, sha256(NEW));
  const { sha256: hash } = await value();
  assert.equal(hash, sha256(OLD));
  await put(NEW, { expected: hash });
  assert.ok(NEW.equals(await read()));
  await put(OLD);

  const remove = (scan) =>
    client.write([
      { op: "update", collection: "things", id: 1, expected: { scan }, record: { scan: null } },
    ]);
  await fails(sdk.RecordChangedError, () => remove(sha256(NEW)));
  assert.ok(OLD.equals(await read()));
  await remove(sha256(OLD));
  await fails(sdk.RecordChangedError, () => remove(sha256(OLD)));
  await remove(null);
});

test("the value of an answer is no file", async (t) => {
  const { client, put, read, value } = await setUp(t);
  await put(OLD);
  const scan = await value();
  const update = { op: "update", collection: "things", id: 1 };
  for (const change of [
    { op: "insert", collection: "things", record: { scan } },
    { ...update, record: { scan } },
    { ...update, expected: { scan }, record: { scan: null } },
  ]) {
    const error = await fails(sdk.RequestError, () => client.write([change]), "invalid_value");
    assert.ok(!shown(error).includes(scan.sha256));
  }
  const edit = () => client.edit(...SCAN.slice(0, 2), ["scan"], () => ({ scan: null }));
  await fails(sdk.ConfigError, edit);
  assert.ok(OLD.equals(await read()));
});

test("the hash goes only into its header", async (t) => {
  const server = await falseServer(t, answer({ committed: true }));
  const client = clientFor(t, server);
  const hash = sha256(OLD);
  // An option can be inherited, as for each other operation.
  for (const more of [{ expected: hash }, { expected: NO_FILE }, {}]) {
    const options = Object.assign(Object.create(more), { name: "a", content: NEW });
    await client.uploadFile(...SCAN, options);
  }
  const [withHash, withoutFile, without] = server.requests;
  assert.ok(withHash.includes("&expected=sha256 HTTP/1.1\r\n"));
  assert.ok(withHash.includes(`\r\nLobster-File-Expected: ${hash}\r\n`));
  assert.equal(withHash.split(hash).length, 2);
  assert.ok(withoutFile.includes("&expected=null HTTP/1.1\r\n"));
  assert.ok(!without.includes("expected"));
  for (const one of [withoutFile, without]) assert.ok(!one.includes("Lobster-File-Expected"));
});

test("a wrong hash is not sent", async (t) => {
  const server = await falseServer(t, null);
  const client = clientFor(t, server);
  const good = sha256(OLD);
  const texts = ["", good.toUpperCase(), good.slice(1), `${good}0`, `${good}\n`, "null", "sha256"];
  const others = [undefined, null, 0, false, {}, [good], Buffer.from(good), Symbol("NO_FILE")];
  for (const expected of [...texts, ...others]) {
    const call = () => client.uploadFile(...SCAN, { name: "a", content: NEW, expected });
    const error = await fails(sdk.ConfigError, call, "invalid_argument");
    assert.match(error.message, /leave expected out/);
    assert.ok(!shown(error).includes(good));
  }
  assert.equal(server.requests.length, 0);
});

test("a file is never sent again", async (t) => {
  for (const writeKeys of [false, true]) {
    const server = await falseServer(t, () => null);
    const client = clientFor(t, server, { writeKeys });
    const more = { name: "a", content: NEW, expected: sha256(OLD) };
    const error = await fails(sdk.UnknownOutcomeError, () => client.uploadFile(...SCAN, more));
    assert.ok(!shown(error).includes(sha256(OLD)));
    assert.equal(server.requests.length, 1);
  }
});
