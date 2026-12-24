// Wrong settings, and what a request has in it.

import assert from "node:assert/strict";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";
import { inspect } from "node:util";

import * as sdk from "../src/index.js";
import { readUrl, refuseBrowser, refuseOldNode } from "../src/settings.js";
import { outputOf, PACKAGE, run } from "./programs.js";
import {
  answer,
  clientFor,
  fails,
  falseServer,
  isQuery,
  MARKER,
  OK,
  shown,
  WRITE,
} from "./support.js";

const LOCAL = "http://127.0.0.1:1";

/** Uses another function for DNS in one test. */
function replaceLookup(t, lookup) {
  const real = dns.lookup;
  dns.lookup = lookup(real);
  syncBuiltinESMExports();
  t.after(() => {
    dns.lookup = real;
    syncBuiltinESMExports();
  });
}

test("SDK-01, 02, 08: only safe addresses", async () => {
  const wrong = [
    "http://example.com",
    "http://localhost.example.com",
    "http://127.0.0.1.example.com",
    "http://127.0.0.1@example.com",
    "http://localhost.",
    "http://a.localhost",
    "http://localhost.localdomain",
    "http://ip6-localhost",
    "http://127.1",
    "http://2130706433",
    "http://0x7f.0.0.1",
    "http://0177.0.0.1",
    "http://0.0.0.0",
    "http://192.168.0.1",
    "http://[::]",
    "http://[::ffff:127.0.0.1]",
    "http://[::1%25lo0]",
    "http://ｌocalhost",
    "https://user:PRIVATE@example.com",
    "https://example.com/PRIVATE",
    "https://example.com?token=PRIVATE",
    "https://example.com#PRIVATE",
    "https://exa\nmple.com",
    "https://example.com\r\nX: PRIVATE",
    "https://example.com\n",
    "https://a..b",
    "https://example.com:0",
    "https://example.com:99999",
    "ftp://127.0.0.1",
    "127.0.0.1:7600",
    "",
    null,
    undefined,
    new URL("http://127.0.0.1"),
  ];
  for (const url of wrong) {
    const error = await fails(sdk.ConfigError, () => new sdk.Client(url, MARKER), "invalid_url");
    assert.ok(!shown(error).includes("PRIVATE"), String(url));
  }
  const local = ["http://127.0.0.1:7600", "http://127.9.9.9", "http://LOCALHOST:1/"];
  for (const url of [...local, "http://[::1]:7600", "https://example.com", "https://10.0.0.1:76"]) {
    new sdk.Client(url, MARKER);
  }
});

test("an unsafe version of Node.js is refused", async () => {
  for (const version of ["26.0.0", "26.9.1", "26.15.0", "26.15.0-nightly"]) {
    await fails(sdk.ConfigError, () => refuseOldNode(version), "unsafe_node");
  }
  for (const version of ["22.24.0", "24.24.0", "26.15.1", "26.16.0", "27.0.0", undefined]) {
    refuseOldNode(version);
  }
});

test("SDK-09: a token cannot change the request", async () => {
  const ends = ["\r\nX: 1", "\n", "\r", "\0", " ", "é", "\x7f", "\t", '"'];
  const others = ["", "short", MARKER.repeat(20), null, undefined, Buffer.from(MARKER)];
  for (const token of [...ends.map((end) => MARKER + end), ...others]) {
    await fails(sdk.ConfigError, () => new sdk.Client(LOCAL, token), "invalid_token");
  }
});

test("SDK-06: the token is in no text of the client", () => {
  const client = new sdk.Client(LOCAL, MARKER);
  const deep = { showHidden: true, depth: 20, getters: true, customInspect: false };
  const all = [inspect(client), inspect(client, deep), JSON.stringify(client), String(client)];
  all.push(JSON.stringify({ ...client }), inspect(structuredClone(client)));
  all.push(Reflect.ownKeys(client).map(String).join());
  assert.ok(!all.join().includes(MARKER));
  assert.equal(JSON.stringify(client), `{"url":"${LOCAL}"}`);
});

test("SDK-16: the package refuses to start in a browser", () => {
  const { process } = globalThis;
  const page = { document: {} };
  for (const scope of [page, {}, { importScripts() {} }, { process, ...page }]) {
    assert.throws(() => refuseBrowser(scope), { code: "browser_refused" });
  }
  const renderer = { process: { versions: process.versions, type: "renderer" } };
  assert.throws(() => refuseBrowser(renderer), { code: "browser_refused" });
  refuseBrowser({ process });
});

test("wrong options", async () => {
  const wrong = [
    { timeout: 0 },
    { timeout: null },
    { timeout: Infinity },
    { timeout: Number.NaN },
    { connectTimeout: -1 },
    { retries: 100 },
    { retries: true },
    { maxConnections: 0 },
    { reuseConnections: 0 },
    { maxValues: 1 },
    { ca: "/dev/null" },
    { rejectUnauthorized: false },
    null,
    5,
  ];
  for (const options of wrong) {
    await fails(sdk.ConfigError, () => new sdk.Client(LOCAL, MARKER, options));
  }
  const noCa = () => new sdk.Client("https://127.0.0.1:1", MARKER, { ca: "/dev/null" });
  await fails(sdk.ConfigError, noCa, "invalid_ca");
  const client = new sdk.Client(LOCAL, MARKER);
  const calls = [
    () => client.query("x", {}, { max_rows: 1 }),
    () => client.query("x", {}, { maxRows: 1.5 }),
    () => client.query("x", {}, { signal: {} }),
    () => client.query("x", {}, { timeout: 0 }),
    () => client.query("x", {}, null),
    () => client.query(5),
    () => client.write(WRITE, { idempotencyKey: "x" }),
    () => client.write({}),
    () => client.history({ limit: 0 }),
    () => client.history({ collection: "a" }),
    () => client.history({ change: 1, before: 2 }),
    () => client.uploadFile("a", 1, "f"),
  ];
  for (const call of calls) await fails(sdk.ConfigError, call);
});

test("SDK-03, 10: no unsafe option or function", () => {
  const names = [...Object.keys(sdk), ...Object.getOwnPropertyNames(sdk.Client.prototype)];
  assert.ok(!/verify|insecure|reject|escape|quote|literal|agent|format/i.test(names.join()));
});

test("SDK-11: names stay in their part of the address", async (t) => {
  const server = await falseServer(t, answer({ committed: true }));
  const client = clientFor(t, server);
  const content = Buffer.from("x");
  const name = "..a?c=d&id=9#x%2e+é.pdf";
  await client.uploadFile("../v1/write", 7, "a&b=c'(*)", { name, content });
  const lines = server.requests[0].split("\r\n");
  const target = "/v1/file?collection=..%2Fv1%2Fwrite&id=7&field=a%26b%3Dc%27%28%2A%29";
  assert.equal(lines[0], `PUT ${target} HTTP/1.1`);
  assert.ok(lines.includes("Lobster-File-Name: ..a%3Fc%3Dd%26id%3D9%23x%252e%2B%C3%A9.pdf"));
  assert.ok(lines.includes("Content-Type: application/octet-stream"));
  const names = ["a/b", "a\\b", "C:a", "..", " . ", "", "a\r\nX: 1", "é".repeat(128), null];
  for (const wrong of names) {
    const upload = () => client.uploadFile("a", 1, "f", { name: wrong, content });
    await fails(sdk.ConfigError, upload);
  }
  for (const mediaType of ["text", "a/b\r\nX: 1", "a/b; x=y", "é/b", 5, null]) {
    const options = { name: "n", content, mediaType };
    await fails(sdk.ConfigError, () => client.uploadFile("a", 1, "f", options));
  }
  for (const field of ["a\r\nX: 1", "a\nb", "\0", "\x7f", "\x85", "", "\ud800", null, 5, ["a"]]) {
    await fails(sdk.ConfigError, () => client.downloadFile("things", 1, field));
  }
  for (const id of [0, -1, 2n ** 63n, true, "1", 1.5, 2 ** 53]) {
    await fails(sdk.ConfigError, () => client.downloadFile("things", id, "scan"));
  }
  assert.equal(server.requests.length, 1);
});

test("a request that is too large or has no JSON form is not sent", async (t) => {
  const server = await falseServer(t, OK);
  const client = clientFor(t, server);
  const loop = [];
  loop.push(loop);
  const values = [
    "x".repeat(4 << 20),
    Number.NaN,
    undefined,
    Symbol("PRIVATE"),
    () => "PRIVATE",
    new Map([["PRIVATE", 1]]),
    Buffer.from("PRIVATE"),
    "\ud800",
    loop,
    new Date(Number.NaN),
    {
      get value() {
        throw new Error("PRIVATE");
      },
    },
  ];
  for (const value of values) {
    const change = { op: "insert", collection: "a", record: { f: value } };
    const error = await fails(sdk.ConfigError, () => client.write([change]));
    assert.ok(!shown(error).includes("PRIVATE"));
  }
  const content = Buffer.alloc((25 << 20) + 1);
  const upload = () => client.uploadFile("a", 1, "f", { name: "n", content });
  await fails(sdk.ConfigError, upload, "too_large");
  assert.equal(server.connections, 0);
});

test("SDK-08: the token is only in its header, and there is no Origin", async (t) => {
  const reply = (request) => (isQuery(request, "things") ? OK : answer(Buffer.from("ok\n")));
  const server = await falseServer(t, reply);
  const client = clientFor(t, server);
  await client.query("things");
  assert.equal(await client.health(), true);
  const [head, body] = server.requests[0].split("\r\n\r\n");
  assert.equal(head.split(MARKER).length, 2);
  assert.ok(`${head}\r\n`.includes(`\r\nAuthorization: Bearer ${MARKER}\r\n`));
  assert.ok(!body.includes(MARKER) && !server.requests[1].includes(MARKER));
  const extra = /^(?:origin|referer|cookie):/im;
  assert.match("GET / HTTP/1.1\r\nOrigin: x", extra);
  assert.doesNotMatch(server.requests.join("\r\n"), extra);
});

test("SDK-02: localhost needs no DNS", async (t) => {
  const server = await falseServer(t, OK);
  const asked = [];
  replaceLookup(t, (real) => (host, ...more) => {
    asked.push(host);
    // No question goes to a real DNS.
    if (host.endsWith(".invalid")) more.at(-1)(new Error("x"));
    else real(host, ...more);
  });
  await clientFor(t, `http://localhost:${server.port}`).query("things");
  assert.deepEqual([asked, server.requests.length], [[], 1]);
  // The same function does see the question for another name.
  const other = clientFor(t, "https://localhost.invalid", { retries: 0 });
  await fails(sdk.ConnectionFailed, () => other.query("things"));
  assert.deepEqual(asked, ["localhost.invalid"]);
  assert.ok(server.requests[0].includes(`\r\nHost: 127.0.0.1:${server.port}\r\n`));
});

test("SDK-02: localhost is only 127.0.0.1", async (t) => {
  const server = await falseServer(t, OK);
  const { port } = server;
  const other = await falseServer(t, OK, { host: "::1", port });
  const url = `http://LocalHost:${port}`;
  const client = clientFor(t, url);
  for (let round = 0; round < 2; round += 1) await client.query("things");
  server.close();
  // The connection from before, and then new ones.
  for (let round = 0; round < 2; round += 1) {
    await fails(sdk.ConnectionFailed, () => client.query("things"));
  }
  assert.deepEqual([server.requests.length, server.connections], [2, 1]);
  for (const start of [url, `https://localhost:${port}`]) {
    const next = clientFor(t, start);
    await fails(sdk.ConnectionFailed, () => next.describe());
    await fails(sdk.ConnectionFailed, () => next.write(WRITE));
    assert.equal(await next.health(), false);
  }
  assert.equal(other.connections, 0);
  await clientFor(t, `http://[::1]:${port}`).query("things");
  assert.equal(other.connections, 1);
});

test("the host of a request", () => {
  const hosts = {
    "http://localhost": "127.0.0.1",
    "http://localhost:7600": "127.0.0.1:7600",
    "http://[::1]:7600": "[::1]:7600",
    "https://localhost": "localhost:443",
    "https://LOCALHOST:7600": "localhost:7600",
    "https://db.example.com": "db.example.com",
    "https://db.example.com:7600": "db.example.com:7600",
  };
  for (const [url, host] of Object.entries(hosts)) assert.equal(readUrl(url).authority, host);
});

test("a slow DNS does not break the time limit", async (t) => {
  let asked = 0;
  replaceLookup(t, () => (_, options, done) => {
    asked += 1;
    setTimeout(() => done(new Error("x")), 1500).unref();
  });
  for (const options of [{ timeout: 200 }, { connectTimeout: 200, retries: 0 }]) {
    const start = performance.now();
    await fails(sdk.LobsterError, () => clientFor(t, "https://example.com", options).write(WRITE));
    assert.ok(performance.now() - start < 1000);
  }
  assert.equal(asked, 2);
});

test("SDK-06, 07: no log has the token or data, also with NODE_DEBUG", async (t) => {
  // A usual request of Node.js shows its headers there. So this test would see the token.
  const usual = `
    import { request } from "node:http";
    const headers = { Authorization: "Bearer " + process.env.JOB };
    request({ host: "127.0.0.1", port: 1, headers }).on("error", () => {}).end();`;
  const seen = await run("node", ["--input-type=module", "-e", usual], {
    variables: { JOB: MARKER, NODE_DEBUG: "*" },
  });
  assert.ok(seen.stderr.includes(MARKER));
  const server = await falseServer(t, (_, count) => (count === 1 ? OK : null));
  const code = `
    import { Client } from "./src/index.js";
    const { url, token } = JSON.parse(process.env.JOB);
    const client = new Client(url, token, { retries: 0 });
    const data = "PRI" + "VATE";
    await client.query(data, { a: data });
    await client.query(data, { a: data }).catch((error) => console.log(error));
    client.query(data);`;
  const variables = {
    JOB: JSON.stringify({ url: server.url, token: MARKER }),
    NODE_DEBUG: "*",
  };
  const parts = ["--trace-warnings", "--input-type=module", "-e", code];
  const done = await run("node", parts, { cwd: PACKAGE, variables });
  // The second error ends the program, and Node.js shows it.
  assert.equal(done.code, 1);
  assert.match(done.stderr, /NET \d+/);
  assert.match(done.stderr, /HTTP \d+/);
  assert.match(done.stderr, /connection_failed/);
  assert.ok(!`${done.stdout}${done.stderr}`.includes(MARKER));
  assert.ok(!`${done.stdout}${done.stderr}`.includes("PRIVATE"));
});

test("a program ends when the client has only idle connections", async (t) => {
  const server = await falseServer(t, OK);
  const code = `
    import { Client } from "./src/index.js";
    await new Client(process.env.JOB, "${MARKER}").query("things");
    console.log("done");`;
  const start = performance.now();
  const options = { cwd: PACKAGE, variables: { JOB: server.url } };
  assert.equal(await outputOf("node", ["--input-type=module", "-e", code], options), "done");
  assert.ok(performance.now() - start < 4000);
});
