// Real and false servers on this computer for the tests, with databases and tokens that go away.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { createServer as createTlsServer } from "node:tls";
import { inspect } from "node:util";

import { Client } from "../src/index.js";
import { outputOf, ROOT, start } from "./programs.js";

export { pause };
// It looks like a token, so that a test finds it in a text. No server knows it.
export const MARKER = `lob_${"marker".repeat(8)}`;
export const REQUEST_ID = "0123456789abcdef".repeat(2);
export const WRITE = [{ op: "delete", collection: "things", id: 1 }];

/** Makes a folder that goes away after the test. */
export function folderFor(t) {
  const folder = mkdtempSync(join(ROOT, "test-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/** Starts `lobster serve` with an empty database, or with the shop when `content` is "demo". */
export async function realServer(t, options = {}) {
  const { tls, listen = "127.0.0.1:0", flags = [], content = "new" } = options;
  const folder = folderFor(t);
  const db = join(folder, "shop.lobster");
  await outputOf("lobster", [content, db]);
  const addToken = (name, role) =>
    outputOf("lobster", ["token", "add", db, name, "--role", role, "--days", "1"]);
  const token = await addToken("admin", "admin");
  const more = tls ? ["--tls-cert", join(tls, "cert.pem"), "--tls-key", join(tls, "key.pem")] : [];
  let child;
  const serve = (place) => {
    child = start("lobster", ["serve", db, "--listen", place, ...flags, ...more], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    return new Promise((resolve, reject) => {
      let log = "";
      child.stderr.on("data", (part) => {
        log += part;
        const found = /(https?:\/\/[0-9.:[\]]+[0-9])\D/.exec(log);
        if (found) resolve(found[1]);
      });
      child.once("exit", () => reject(new Error(log)));
    });
  };
  const stop = async (signal) => {
    const end = new Promise((resolve) => child.once("exit", resolve));
    if (child.kill(signal)) await end;
  };
  t.after(() => stop());
  const url = await serve(listen);
  const port = Number(url.split(":").at(-1));
  /** Ends the program without a warning, as a crash does, and starts it at its address. */
  const restart = async () => {
    await stop("SIGKILL");
    await serve(`127.0.0.1:${port}`);
  };
  return { url, port, token, folder, addToken, restart };
}

/** Adds the header to the first answer in the bytes that is not an early one. */
export function withCheck(data, value) {
  const bytes = Buffer.from(data);
  const start = /HTTP\/1\.1 [2-9][0-9]{2}[^\r\n]*\r\n/.exec(bytes.toString("latin1", 0, 5000));
  if (!start) return bytes;
  const at = start.index + start[0].length;
  const line = Buffer.from(`Lobster-Request-Check: ${value}\r\n`);
  return Buffer.concat([bytes.subarray(0, at), line, bytes.subarray(at)]);
}

/** The random value of a request. */
export function checkOf(request) {
  const found = [...request.matchAll(/\r\nLobster-Request-Check: ([0-9a-f]{32})\r\n/g)];
  assert.equal(found.length, 1);
  return found[0][1];
}

/** Is this the text of the query? The other parts of a request have random values. */
export function isQuery(request, text) {
  return request.includes(`{"query":${JSON.stringify(text)}`);
}

/**
 * Gives each request to `reply(request, count)`, which returns bytes, or `null` to close. `extra`
 * gets the socket after each answer. The server adds the random value of the request to each
 * answer, but not when `hasCheck` is `false`.
 */
export async function falseServer(t, reply, options = {}) {
  const { tls, extra, host = "127.0.0.1", port: place = 0, hasCheck = true } = options;
  // `received` also has bytes that are no request, but only the first ones.
  const found = { requests: [], received: "", connections: 0 };
  const sockets = new Set();
  const serve = (socket) => {
    let data = Buffer.alloc(0);
    socket.on("error", () => {});
    socket.on("data", async (part) => {
      data = Buffer.concat([data, part]);
      if (found.received.length < 1 << 16) found.received += part.toString("latin1");
      for (;;) {
        const end = data.indexOf("\r\n\r\n");
        if (end < 0) return;
        const length = /content-length: (\d+)/i.exec(data.toString("latin1", 0, end));
        const size = end + 4 + Number(length?.[1] ?? 0);
        if (data.length < size) return;
        const request = data.toString("utf8", 0, size);
        data = data.subarray(size);
        found.requests.push(request);
        const count = found.requests.length;
        const next = typeof reply === "function" ? await reply(request, count) : reply;
        if (next === null) {
          socket.destroy();
          return;
        }
        if (socket.destroyed) return;
        // A program that is not our client sends no value.
        const isOurs = hasCheck && request.includes("Lobster-Request-Check");
        socket.write(isOurs ? withCheck(next, checkOf(request)) : next);
        await extra?.(socket);
      }
    });
  };
  const server = createServer((socket) => {
    found.connections += 1;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    if (!tls) serve(socket);
  });
  if (tls) {
    const inner = createTlsServer(tls, serve);
    inner.on("tlsClientError", () => {});
    server.on("connection", (socket) => inner.emit("connection", socket));
  }
  await new Promise((resolve) => server.listen(place, host, resolve));
  const close = () => {
    server.close();
    for (const socket of sockets) socket.destroy();
  };
  t.after(close);
  const { port } = server.address();
  return Object.assign(found, { port, close, url: `${tls ? "https" : "http"}://${host}:${port}` });
}

/** Writes an answer as the contract describes it. */
export function answer(body, status = 200, headers = [], options = {}) {
  const { type = "application/json", isLobster = true } = options;
  const data = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
  const lines = [`HTTP/1.1 ${status} X`, `Content-Type: ${type}`, `Content-Length: ${data.length}`];
  if (isLobster) lines.push("Lobster-Api-Version: 1", `Lobster-Request-Id: ${REQUEST_ID}`);
  return Buffer.concat([Buffer.from([...lines, ...headers, "", ""].join("\r\n")), data]);
}

export function result(rows, types, columns = types.map((_, at) => `c${at}`)) {
  return { columns, types, rows, stats: { rows: rows.length, truncated: false } };
}

export const OK = answer(result([["1"]], ["int"]));

/** Makes a client that closes after the test. */
export function clientFor(t, server, options, token = server.token ?? MARKER) {
  const client = new Client(server.url ?? server, token, options);
  t.after(() => client.close());
  return client;
}

/** Looks at all that a log shows. */
export function shown(error) {
  const deep = inspect(error, { showHidden: true, depth: 20, getters: false });
  const json = [JSON.stringify(error), JSON.stringify({ ...error })];
  return [deep, String(error), error.stack, ...json].join("\n");
}

/**
 * Checks that an error does not show the token. Its fields have only texts and numbers, because a
 * buffer or an object could hold the token in a form that a text does not show.
 */
export function checkNoToken(error) {
  assert.ok(!shown(error).includes(MARKER));
  for (const name of Reflect.ownKeys(error)) {
    const kind = error[name] === null ? "null" : typeof error[name];
    assert.ok(["null", "string", "number"].includes(kind), String(name));
  }
  assert.equal(error.cause, undefined);
}

/** Checks the kind and the code of an error, and that it does not show the token. */
export async function fails(Kind, action, code) {
  let error = null;
  try {
    await action();
  } catch (caught) {
    error = caught;
  }
  const name = error?.constructor.name;
  assert.ok(error instanceof Kind, `${Kind.name} expected, not ${name}: ${error}`);
  checkNoToken(error);
  if (code !== undefined) assert.equal(error.code, code);
  return error;
}

/** Makes two authorities and certificates: good, old, wrong name, other authority, name in CN. */
export async function makeCertificates(folder) {
  const openssl = (...parts) => outputOf("openssl", parts, { cwd: folder });
  const key = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"];
  for (const name of ["ca", "other-ca"]) {
    await openssl(
      ...["req", "-x509", ...key, "-keyout", `${name}.key`, "-out", `${name}.pem`],
      ...["-days", "2", "-subj", `/CN=Test ${name}`],
      ...["-addext", "basicConstraints=critical,CA:TRUE"],
      ...["-addext", "keyUsage=critical,keyCertSign,cRLSign"],
    );
  }
  const now = ["-days", "2"];
  const past = ["-not_before", "20200101000000Z", "-not_after", "20200102000000Z"];
  const kinds = {
    good: ["IP:127.0.0.1,IP:::1,DNS:localhost", "ca", now, "good"],
    "wrong-name": ["DNS:example.com", "ca", now, "wrong"],
    old: ["IP:127.0.0.1", "ca", past, "old"],
    other: ["IP:127.0.0.1", "other-ca", now, "other"],
    "only-cn": [null, "ca", now, "localhost"],
  };
  for (const [name, [names, issuer, days, subject]] of Object.entries(kinds)) {
    mkdirSync(join(folder, name));
    const lines = ["basicConstraints=critical,CA:FALSE", "authorityKeyIdentifier=keyid"];
    if (names) lines.push(`subjectAltName=${names}`);
    writeFileSync(join(folder, name, "ext"), `${lines.join("\n")}\n`);
    await openssl(
      ...["req", ...key, "-keyout", `${name}/key.pem`, "-out", `${name}/csr`],
      ...["-subj", `/CN=${subject}`],
    );
    await openssl(
      ...["x509", "-req", "-in", `${name}/csr`, "-CA", `${issuer}.pem`],
      ...["-CAkey", `${issuer}.key`, "-extfile", `${name}/ext`, "-out", `${name}/cert.pem`],
      ...days,
    );
  }
}

/** Gives the same numbers in each run, so that a failure comes again. */
export function chanceOf(seed) {
  let state = seed;
  const next = (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
  return { next, pick: (list) => list[next(list.length)] };
}
