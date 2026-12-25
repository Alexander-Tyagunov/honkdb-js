// Servers that send wrong or dangerous answers.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import * as sdk from "../src/index.js";
import {
  answer,
  clientFor,
  fails,
  falseServer,
  folderFor,
  isQuery,
  MARKER,
  OK,
  pause,
  result,
  shown,
  WRITE,
} from "./support.js";

test("SDK-04: no redirect", async (t) => {
  const other = await falseServer(t, OK);
  for (const status of [301, 302, 303, 307, 308]) {
    const server = await falseServer(t, answer({}, status, [`Location: ${other.url}/v1/query`]));
    const client = clientFor(t, server);
    await fails(sdk.ProtocolError, () => client.query("things"), "redirect_refused");
    await fails(sdk.UnknownOutcomeError, () => client.write(WRITE));
  }
  assert.equal(other.connections, 0);
});

test("an answer with two meanings is an error", async (t) => {
  const body = JSON.stringify(result([["1"]], ["int"]));
  const size = `Content-Length: ${body.length}`;
  const chunked = `${body.length.toString(16)}\r\n${body}\r\n0\r\n\r\n`;
  const raw = (lines, text = body, first = "HTTP/1.1 200 OK") => {
    const all = [first, "Content-Type: application/json", ...lines, "", text];
    return Buffer.from(all.join("\r\n"), "latin1");
  };
  const chunks = ["Transfer-Encoding: chunked"];
  const wrong = {
    "two lengths": raw([size, "Content-Length: 5"]),
    "the same length two times": raw([size, size]),
    "a list of lengths": raw([`${size}, ${body.length}`]),
    "a negative length": raw(["Content-Length: -1"]),
    "a length with a sign": raw([size.replace(": ", ": +")]),
    "no length": raw([]),
    "length and chunks": raw([size, ...chunks], chunked),
    "an unknown coding": raw(["Transfer-Encoding: gzip, chunked"], chunked),
    "a wrong chunk": raw(chunks, "-5\r\nabc"),
    "a chunk with a wrong end": raw(chunks, "1\r\nabc"),
    "a trailer": raw(chunks, `${chunked.slice(0, -2)}A: b\r\n\r\n`),
    compression: raw([size, "Content-Encoding: gzip"]),
    "a line that continues": raw([size, " more"]),
    "a space before the colon": raw([size.replace(":", " :")]),
    "a line end without CR": raw([`${size}\nX: 1`]),
    "HTTP/1.0": raw([size], body, "HTTP/1.0 200 OK"),
    "HTTP/2": raw([size], body, "HTTP/2 200"),
    "another protocol": Buffer.from("SSH-2.0-OpenSSH_9.9\r\n\r\n"),
    "a very long head": raw([`X: ${"a".repeat(40000)}`, size]),
    "another type": Buffer.from(raw([size]).toString().replace("application/json", "text/html")),
  };
  for (const [name, data] of Object.entries(wrong)) {
    const server = await falseServer(t, data);
    const client = clientFor(t, server, { timeout: 5000 });
    await fails(sdk.ProtocolError, () => client.query("things"));
    await fails(sdk.UnknownOutcomeError, () => client.write(WRITE));
    assert.equal(server.requests.length, 2, name);
  }
  const early = Buffer.from("HTTP/1.1 100 Continue\r\n\r\n");
  for (const data of [raw(chunks, chunked), Buffer.concat([early, raw([size])])]) {
    assert.deepEqual((await clientFor(t, await falseServer(t, data)).query("things")).rows, [[1]]);
  }
});

test("early answers end soon, also 101", async (t) => {
  const change = "HTTP/1.1 101 Switching Protocols\r\nConnection: upgrade\r\nUpgrade: x\r\n\r\n";
  const one = "HTTP/1.1 100 Continue\r\n\r\n";
  const endless = async (socket) => {
    while (!socket.destroyed) {
      socket.write("HTTP/1.1 103 Early Hints\r\n\r\n");
      await pause(50);
    }
  };
  // The server keeps each connection open.
  for (const [data, extra] of [[change], [one.repeat(10)], [one, endless]]) {
    const server = await falseServer(t, data, { extra });
    const client = clientFor(t, server, { timeout: 30_000 });
    const start = performance.now();
    await fails(sdk.ProtocolError, () => client.query("things"));
    await fails(sdk.UnknownOutcomeError, () => client.write(WRITE));
    assert.ok(performance.now() - start < 2000);
    assert.deepEqual([server.requests.length, server.connections], [2, 2]);
  }
  // Only one early answer, and then nothing: the time limit ends it.
  const client = clientFor(t, await falseServer(t, one), { timeout: 300 });
  await fails(sdk.RequestTimeout, () => client.query("things"));
});

test("a second answer is not for the next request", async (t) => {
  const wrong = answer(result([["false"]], ["string"]));
  const together = await falseServer(t, Buffer.concat([OK, wrong]));
  // The second one comes a little later, when the connection waits in the pool.
  const later = await falseServer(t, OK, {
    extra: async (socket) => {
      await pause(20);
      socket.write(wrong);
    },
  });
  for (const server of [together, later]) {
    const client = clientFor(t, server);
    for (let round = 0; round < 3; round += 1) {
      assert.deepEqual((await client.query("things")).rows, [[1]]);
      if (server === later) await pause(80);
    }
    assert.equal(server.connections, 3);
  }
});

test("a second answer that waits in the system is not for the next request", async (t) => {
  // The server is another process, because this one does not read while it is busy.
  const { start } = await import("./programs.js");
  const wrong = answer(result([["false"]], ["string"]));
  const code = `
    const [ok, wrong] = process.argv.slice(1).map((one) => Buffer.from(one, "base64"));
    const server = require("node:net").createServer((socket) => {
      socket.on("error", () => {});
      socket.on("data", (request) => {
        const [line] = /Lobster-Request-Check: .+\\r\\n/.exec(request);
        const at = ok.indexOf("\\n") + 1;
        socket.write(Buffer.concat([ok.subarray(0, at), Buffer.from(line), ok.subarray(at)]));
        setTimeout(() => socket.write(wrong), 30);
      });
    });
    server.listen(0, "127.0.0.1", () => console.log(server.address().port));`;
  const parts = ["-e", code, OK.toString("base64"), wrong.toString("base64")];
  const child = start("node", parts, { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => child.kill());
  const port = await new Promise((resolve) => child.stdout.once("data", (text) => resolve(+text)));
  const client = clientFor(t, `http://127.0.0.1:${port}`, { retries: 0 });
  for (let round = 0; round < 5; round += 1) {
    assert.deepEqual((await client.query("things")).rows, [[1]]);
    const end = performance.now() + 100;
    while (performance.now() < end);
  }
});

test("a connection stays open only after a usual answer", async (t) => {
  const body = result([["1"]], ["int"]);
  const refused = { error: { code: "invalid_query", message: "x" } };
  const early = Buffer.from("HTTP/1.1 100 Continue\r\n\r\n");
  const change = (from, to) => Buffer.from(OK.toString("latin1").replace(from, to), "latin1");
  const chunked = JSON.stringify(body);
  const usual = {
    plain: OK,
    "all headers": answer(body, 200, [
      ...["Connection: Keep-Alive", "Keep-Alive: timeout=5, max=100", "Server: x", "Via: 1.1 x"],
      ...["Date: x", "Cache-Control: no-store", "X-Content-Type-Options: nosniff"],
    ]),
    "an error": answer(refused, 400),
  };
  const unusual = {
    "an early answer": Buffer.concat([early, OK]),
    "an unknown header": answer(body, 200, ["X-Other: 1"]),
    "a cookie": answer(body, 200, ["Set-Cookie: a=b"]),
    "a header two times": answer(body, 200, ["Date: x", "Date: x"]),
    close: answer(body, 200, ["Connection: close"]),
    "a list in Connection": answer(body, 200, ["Connection: keep-alive, x"]),
    "an empty Connection": answer(body, 200, ["Connection:"]),
    "another Keep-Alive": answer(body, 200, ["Keep-Alive: x"]),
    chunks: change(
      /Content-Length[^]*$/,
      `Transfer-Encoding: chunked\r\nLobster-Api-Version: 1\r\n\r\n` +
        `${chunked.length.toString(16)}\r\n${chunked}\r\n0\r\n\r\n`,
    ),
    "no version": answer(body, 200, [], { isLobster: false }),
    "another version": change("Version: 1", "Version: 2"),
    "an error of a proxy": answer("no", 502, [], { type: "text/html", isLobster: false }),
    "an error without its version": answer(refused, 400, [], { isLobster: false }),
    "an error without a code": answer({}, 400),
    "a wrong type": answer(body, 200, [], { type: "text/html" }),
    "wrong JSON": answer(Buffer.from("{")),
    "a wrong value": answer(result([["x"]], ["int"])),
  };
  for (const [all, connections] of [
    [usual, 1],
    [unusual, 3],
  ]) {
    for (const [name, data] of Object.entries(all)) {
      const server = await falseServer(t, data);
      const client = clientFor(t, server, { maxConnections: 1, retries: 0 });
      // The others wait, and take the connection as soon as it is free.
      await Promise.allSettled([1, 2, 3].map(() => client.query("things")));
      assert.deepEqual([server.requests.length, server.connections], [3, connections], name);
    }
  }
});

test("each request can have its own connection", async (t) => {
  const server = await falseServer(t, OK);
  const client = clientFor(t, server, { reuseConnections: false });
  for (let round = 0; round < 3; round += 1) await client.query("things");
  assert.deepEqual([server.requests.length, server.connections], [3, 3]);
});

test("SDK-12: size and time have limits", async (t) => {
  const huge = (size) =>
    `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${size}\r\n\r\n`;
  const query = async (reply, extra, options) => {
    const server = await falseServer(t, reply, { extra });
    return [server, clientFor(t, server, options)];
  };
  const [, large] = await query(huge(2 ** 40));
  await fails(sdk.ProtocolError, () => large.query("things"));
  const chunk = Buffer.from(`10000\r\n${" ".repeat(65536)}\r\n`);
  const chunks = async (socket) => {
    while (!socket.destroyed) {
      if (!socket.write(chunk)) await pause(1);
    }
  };
  const start = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n";
  const [, endless] = await query(start, chunks);
  await fails(sdk.ProtocolError, () => endless.query("things"));
  const drops = async (socket) => {
    while (!socket.destroyed) {
      socket.write(" ");
      await pause(50);
    }
  };
  // The spaces are a part of the body, or of a header.
  for (const data of [huge(1000), "HTTP/1.1 200 OK\r\nX: a"]) {
    const [server, client] = await query(data, drops, { timeout: 500 });
    const start = performance.now();
    await fails(sdk.RequestTimeout, () => client.query("things"));
    await fails(sdk.UnknownOutcomeError, () => client.write(WRITE));
    assert.ok(performance.now() - start < 2000);
    assert.equal(server.requests.length, 2);
  }
});

test("a whole number of an answer keeps its value and its type", async (t) => {
  const good = [
    ["0", 0],
    ["-0", 0],
    ["-00", 0],
    ["007", 7],
    ["-7", -7],
    ["999999999999999", 999999999999999],
    ["-99999999999999", -99999999999999],
    ["-999999999999999", -999999999999999],
    ["1000000000000000", 1000000000000000],
    ["0000000000000001", 1],
    ["9007199254740991", Number.MAX_SAFE_INTEGER],
    ["9007199254740992", 9007199254740992n],
    ["-9007199254740991", Number.MIN_SAFE_INTEGER],
    ["-9007199254740992", -9007199254740992n],
    ["9223372036854775807", 2n ** 63n - 1n],
    ["-9223372036854775808", -(2n ** 63n)],
  ];
  const body = result(
    good.map(([text]) => [text]),
    ["int"],
  );
  const got = await clientFor(t, await falseServer(t, answer(body))).query("things");
  // This equality tells -0 from 0, and 1 from 1n.
  assert.deepEqual(
    got.rows,
    good.map(([, value]) => [value]),
  );
  const signs = ["", "-", "+1", "--1", "1-", " 1", "1 ", "1\n"];
  const forms = ["1.0", "1e3", "0x1", "1_0", "\u0661"];
  const large = ["9223372036854775808", "-9223372036854775809", "1".repeat(20)];
  for (const wrong of [...signs, ...forms, ...large, 1, true]) {
    const client = clientFor(t, await falseServer(t, answer(result([[wrong]], ["int"]))));
    await fails(sdk.ProtocolError, () => client.query("things"), "invalid_answer");
  }
});

test("SDK-14: JSON makes only plain data", async (t) => {
  const ok = result([["1"]], ["int"]);
  const texts = [
    `{"a":${"[".repeat(200000)}${"]".repeat(200000)}}`,
    "[".repeat(100000),
    '{"a":'.repeat(100000),
    "NaN",
    "[]",
    "",
    JSON.stringify(result([["N"]], ["int"])).replace('"N"', "9007199254740993"),
    ...[
      result([["1", "2"]], ["int"]),
      result([["x"]], ["decimal"]),
      result([[1.5]], ["decimal"]),
      result([[true]], ["int"]),
      { ...ok, rows: { a: 1 } },
      { ...ok, stats: null },
      { ...ok, types: [1] },
    ].map((one) => JSON.stringify(one)),
  ];
  for (const data of [...texts.map((text) => Buffer.from(text)), Buffer.from([0xff])]) {
    const client = clientFor(t, await falseServer(t, answer(data)));
    await fails(sdk.ProtocolError, () => client.query("things"));
  }
  const names = ["__proto__", "constructor", "toString", "hasOwnProperty"];
  const evil = '{"__proto__":{"isAdmin":true},"constructor":{"prototype":{"isAdmin":true}}}';
  const row = `["a","b","c",${evil}]`;
  const types = '["string","string","string","json"]';
  const stats = '{"rows":1,"truncated":false}';
  const columns = JSON.stringify(names);
  const body = `{"columns":${columns},"types":${types},"rows":[${row}],"stats":${stats}}`;
  const got = await clientFor(t, await falseServer(t, answer(Buffer.from(body)))).query("things");
  const [record] = got.records();
  assert.deepEqual(Object.keys(record), names);
  assert.equal(record.__proto__, "a");
  assert.equal(Object.getPrototypeOf(record), null);
  const value = record.hasOwnProperty;
  assert.equal(Object.getPrototypeOf(value), null);
  assert.equal(value.isAdmin, undefined);
  assert.deepEqual(Object.keys(value), ["__proto__", "constructor"]);
  assert.equal({}.isAdmin, undefined);
  // An answer cannot give a name of the prototype instead of a missing member.
  const inherited = '{"committed":true,"inserted_ids":[],"__proto__":{"change":7}}';
  const client = clientFor(t, await falseServer(t, answer(Buffer.from(inherited))));
  assert.equal((await client.write(WRITE)).change, null);
});

test("two columns with one name lose no value", async (t) => {
  const body = result([["1", "2"]], ["int", "int"], ["a", "a"]);
  const got = await clientFor(t, await falseServer(t, answer(body))).query("things");
  assert.deepEqual(got.rows, [[1, 2]]);
  await fails(sdk.ProtocolError, () => got.records(), "duplicate_columns");
});

test("SDK-07: data is in no text of an error or a result", async (t) => {
  const text = "PRIVATE";
  const body = { error: { code: "PRIVATE x", message: text, hint: text, start: 1, end: 2 } };
  for (const status of [400, 401, 403, 404, 409, 413, 418, 500, 503, 507]) {
    const client = clientFor(t, await falseServer(t, answer(body, status)), { retries: 0 });
    for (const action of [() => client.query("x"), () => client.write(WRITE)]) {
      const error = await fails(sdk.LobsterError, action);
      assert.equal(error.serverMessage().message, "PRIVATE");
      const all = shown(error) + shown(error.serverMessage()) + String(structuredClone(error));
      assert.ok(!all.includes("PRIVATE"));
    }
  }
  const client = clientFor(t, await falseServer(t, answer(result([["PRIVATE"]], ["string"]))));
  const { inspect } = await import("node:util");
  const got = await client.query("things");
  assert.deepEqual(got.rows, [["PRIVATE"]]);
  assert.ok(!inspect(got, { depth: 9 }).includes("PRIVATE"));
});

/** Looks at all objects that a value leads to, also through hidden names and prototypes. */
function reachable(value, found = new Set()) {
  const isPlace = value !== null && ["object", "function"].includes(typeof value);
  if (!isPlace || found.has(value)) return found;
  found.add(value);
  for (const one of Object.values(Object.getOwnPropertyDescriptors(value))) {
    for (const part of [one.value, one.get, one.set]) reachable(part, found);
  }
  return reachable(Object.getPrototypeOf(value), found);
}

test("SDK-06: a result or an error has no request, answer or socket in it", async (t) => {
  const { inspect } = await import("node:util");
  const http = await import("node:http");
  const { Duplex } = await import("node:stream");
  const { Answer, Transport } = await import("../src/connection.js");
  const file = { type: "application/octet-stream" };
  const name = "Content-Disposition: attachment; filename*=UTF-8''a.txt";
  const gate = (request) => {
    if (request.startsWith("GET /v1/file")) return answer(Buffer.from("data"), 200, [name], file);
    if (isQuery(request, "wrong")) return answer({ error: { code: "x", message: "y" } }, 400);
    if (isQuery(request, "cut")) return OK.subarray(0, -3);
    if (isQuery(request, "closed") || request.startsWith("POST /v1/write")) return null;
    if (isQuery(request, "slow")) return Buffer.from("HTTP/1.1 200 OK\r\n");
    return OK;
  };
  const server = await falseServer(t, gate, {
    extra: (socket) => {
      if (isQuery(server.requests.at(-1), "cut")) socket.end();
    },
  });
  const client = clientFor(t, server, { retries: 0 });
  const gone = await falseServer(t, OK);
  gone.close();
  const signal = AbortSignal.timeout(100);
  const things = await Promise.all([
    client.query("things"),
    client.downloadFile("a", 1, "f"),
    ...[
      client.query("wrong"),
      client.query("cut"),
      client.query("closed"),
      client.query("slow", undefined, { timeout: 100 }),
      client.query("slow", undefined, { signal }),
      client.write([{ op: "closed" }]),
      clientFor(t, gone).query("things"),
    ].map((call) => call.then(assert.fail, (error) => error)),
  ]);
  const kinds = [http.ClientRequest, http.IncomingMessage, http.Agent, Duplex, Answer, Transport];
  // The prototypes themselves are not objects of these kinds.
  const hasKind = (all) => all.some((value) => kinds.some((Kind) => value instanceof Kind));
  for (const one of things) {
    const all = [...reachable(one)];
    assert.ok(!hasKind(all), inspect(one));
    const texts = all.flatMap((value) => {
      const own = Object.values(Object.getOwnPropertyDescriptors(value));
      return own.map((part) => part.value).filter((part) => typeof part === "string");
    });
    assert.ok(!texts.join().includes(MARKER));
    assert.ok(!inspect(one, { showHidden: true, depth: Infinity }).includes(MARKER));
  }
  // The search does find an object at a hidden place.
  const hidden = Object.defineProperty({}, Symbol("x"), { get: () => null, enumerable: false });
  assert.ok(!hasKind([...reachable(hidden)]));
  Object.defineProperty(hidden, "y", { value: [new Answer(1, 1)] });
  assert.ok(hasKind([...reachable(hidden)]));
});

test("SDK-15: the name of a file is only a text", async (t) => {
  const type = { type: "application/octet-stream" };
  const name = "Content-Disposition: attachment; filename*=UTF-8''..%2F..%2Fevil";
  const client = clientFor(t, await falseServer(t, answer(Buffer.from("data"), 200, [name], type)));
  const folder = folderFor(t);
  const inner = join(folder, "a", "b");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(inner, { recursive: true });
  const got = await client.downloadFile("a", 1, "f");
  assert.deepEqual([got.name, String(got.content)], ["../../evil", "data"]);
  // The bytes are not a part of a larger buffer with other data.
  assert.equal(got.content.buffer.byteLength, 4);
  const to = join(inner, "mine");
  assert.equal((await client.downloadFile("a", 1, "f", { to })).content, null);
  assert.equal(readFileSync(to, "utf8"), "data");
  assert.deepEqual([readdirSync(inner), readdirSync(folder)], [["mine"], ["a"]]);
  symlinkSync(join(folder, "target"), join(inner, "link"));
  const link = join(inner, "link");
  await fails(sdk.ConfigError, () => client.downloadFile("a", 1, "f", { to: link }), "file_exists");
  assert.ok(!existsSync(join(folder, "target")));
  const cut = await falseServer(t, "HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\nabc", {
    extra: (socket) => socket.end(),
  });
  const missing = join(inner, "cut");
  await fails(sdk.LobsterError, () => clientFor(t, cut).downloadFile("a", 1, "f", { to: missing }));
  assert.ok(!existsSync(missing));
  assert.ok(!JSON.stringify(readdirSync(folder)).includes(MARKER));
});
