// SDK-18: the package connects only to its server, also when a program imports it.
//
// The program replaces the functions of Node.js that connect or look for a name, before it imports
// the package. It runs in its own process, so that no other test gets these functions.

import assert from "node:assert/strict";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

import { outputOf } from "./programs.js";
import { realServer } from "./support.js";

const PACKAGE = pathToFileURL(join(import.meta.dirname, "../src/index.js")).href;
const PROGRAM = `
import dgram from "node:dgram";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";

const { ADDRESS: address, URL: url, TOKEN: token, KIND: kind } = process.env;
const seen = [];
const watch = (source, name, placeOf) => {
  const real = source[name];
  source[name] = function (...values) {
    seen.push([name, placeOf(values)]);
    return Reflect.apply(real, this, values);
  };
};
// Each connection of Node.js, also with TLS or fetch, goes through this method.
watch(net.Socket.prototype, "connect", (values) => {
  const { host, port } = values.flat()[0];
  return host + ":" + port;
});
watch(dns, "lookup", ([name]) => name);
watch(dns.promises, "lookup", ([name]) => name);
watch(dgram.Socket.prototype, "send", () => "");
syncBuiltinESMExports();

const { Client } = await import(address);
let count = 0;
if (kind === "client") {
  const client = new Client(url, token);
  const fields = [{ name: "s", type: "string" }, { name: "scan", type: "file" }];
  const collection = "things";
  const file = { name: "a.txt", content: Buffer.from("a") };
  for (const call of [
    () => client.write([{ op: "create_collection", collection, fields }]),
    () => client.write([{ op: "insert", collection, record: { s: "a" } }]),
    () => client.query("things | select s"),
    () => client.dryRun([{ op: "delete", collection, id: 1 }]),
    () => client.history(),
    () => client.uploadFile(collection, 1, "scan", file),
    () => client.downloadFile(collection, 1, "scan"),
    () => client.describe(),
    () => client.info(),
    () => client.health(),
    () => client.ready(),
  ]) {
    await call();
    count += 1;
  }
  await client.close();
} else {
  // Another client, to show that the program sees its connection.
  await (await fetch(url + "/healthz")).text();
}
console.log(JSON.stringify([count, seen]));
`;

test("SDK-18: only the server gets a connection", async (t) => {
  const server = await realServer(t);
  const run = async (kind) => {
    const variables = { ADDRESS: PACKAGE, URL: server.url, TOKEN: server.token, KIND: kind };
    const output = await outputOf("node", ["--input-type=module", "-e", PROGRAM], { variables });
    return JSON.parse(output);
  };
  const [count, seen] = await run("client");
  assert.equal(count, 11);
  assert.ok(seen.length);
  for (const one of seen) assert.deepEqual(one, ["connect", `127.0.0.1:${server.port}`]);
  const [, others] = await run("other");
  assert.deepEqual(others, [["connect", `127.0.0.1:${server.port}`]]);
});
