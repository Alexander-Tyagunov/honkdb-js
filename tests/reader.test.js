// Changed and cut answers. The client must read them like the strict reader in this file, or refuse
// them, and one answer must never have bytes of another.
//
// LOBSTER_SEED and LOBSTER_ROUNDS change the run. A failure shows its seed.

import assert from "node:assert/strict";
import { createServer } from "node:net";
import test from "node:test";

import { Answer, Transport } from "../src/connection.js";
import { ConnectionFailed, ProtocolError } from "../src/index.js";
import { outputOf, PACKAGE } from "./programs.js";
import { chanceOf, pause } from "./support.js";

const SEED = Number(process.env.LOBSTER_SEED ?? 1);
const ROUNDS = Number(process.env.LOBSTER_ROUNDS ?? 8000);
const CHECK = "0123456789abcdef".repeat(2);
const LINE = `Lobster-Request-Check: ${CHECK}\r\n`;
const FIRST = `HTTP/1.1 200 OK\r\n${LINE}Lobster-Api-Version: 1\r\n`;
const ACTIONS = { sending: () => {}, accept: () => true };
const LENGTH = "Content-Length: 5\r\n";
const CHUNKED = "Transfer-Encoding: chunked\r\n";
const BUSY = `HTTP/1.1 503 Busy\r\n${LINE}Content-Length: 0\r\nRetry-After: 5\r\n\r\n`;
const GOOD = [
  `${FIRST}${LENGTH}\r\nhello`,
  `${FIRST}${CHUNKED}\r\n3\r\nabc\r\n2;x\r\nde\r\n0\r\n\r\n`,
  `HTTP/1.1 100 Continue\r\n\r\n${BUSY}`,
  `HTTP/1.1 304 No\r\n${LINE}\r\n`,
];
const HOSTILE = {
  "two lengths": `${FIRST}${LENGTH}Content-Length: 6\r\n\r\nhello!`,
  "one length two times": `${FIRST}${LENGTH}${LENGTH}\r\nhello`,
  "a length and chunks": `${FIRST}${LENGTH}${CHUNKED}\r\n5\r\nhello\r\n0\r\n\r\n`,
  "no length": `${FIRST}\r\nhello`,
  "two codings": `${FIRST}Transfer-Encoding: gzip, chunked\r\n\r\n5\r\nhello\r\n0\r\n\r\n`,
  "a header at the end": `${FIRST}${CHUNKED}\r\n5\r\nhello\r\n0\r\nA: b\r\n\r\n`,
  "a line that continues": `${FIRST}${LENGTH}X: a\r\n b\r\n\r\nhello`,
  "a space before the colon": `${FIRST}Content-Length : 5\r\n\r\nhello`,
  "LF after a header": `${FIRST}Content-Length: 5\nX: 1\r\n\r\nhello`,
  "LF after the first line": `HTTP/1.1 200 OK\n${LINE}${LENGTH}\r\nhello`,
  "LF after the size of a chunk": `${FIRST}${CHUNKED}\r\n5\nhello\r\n0\r\n\r\n`,
  "CR in a header": `${FIRST}X: a\rb\r\n${LENGTH}\r\nhello`,
  "HTTP/1.0": `HTTP/1.0 200 OK\r\n${LINE}${LENGTH}\r\nhello`,
  "two types": `${FIRST}${LENGTH}Content-Type: a\r\nContent-Type: b\r\n\r\nhello`,
  "a long head": `${FIRST}X: ${"a".repeat(33_000)}\r\n${LENGTH}\r\nhello`,
  "a length with a sign": `${FIRST}Content-Length: +5\r\n\r\nhello`,
};

/** Reads complete bytes as RFC 9112 says, without its exceptions for old programs. */
function strictly(text) {
  // No program reads the text after the status, so Node.js permits each byte there, and so do we.
  const first = "^HTTP/1\\.1 ([1-5][0-9]{2})(?: [^\\r\\n]*)?\\r\\n";
  const head = new RegExp(`${first}((?:[^\\r\\n]+\\r\\n)*)\\r\\n`);
  let rest = text;
  for (;;) {
    // Node.js permits empty lines before an answer. They change nothing in it.
    rest = rest.replace(/^[\r\n]+/, "");
    const found = head.exec(rest);
    if (!found) return null;
    rest = rest.slice(found[0].length);
    if (found[1].startsWith("1")) continue;
    const headers = found[2].toLowerCase();
    if (["204", "304"].includes(found[1])) return { answer: found[1], rest };
    const size = /^content-length:[\t ]*([0-9]+)[\t ]*\r$/m.exec(headers);
    let body = "";
    if (size) {
      body = rest.slice(0, Number(size[1]));
      if (body.length < Number(size[1])) return null;
      return { answer: found[1] + body, rest: rest.slice(body.length) };
    }
    if (!/^transfer-encoding:[\t ]*chunked[\t ]*\r$/m.test(headers)) return null;
    for (;;) {
      const chunk = /^([0-9A-Fa-f]+)[\t ]*(?:;[^\r\n]*)?\r\n/.exec(rest);
      if (!chunk) return null;
      const length = Number.parseInt(chunk[1], 16);
      const end = chunk[0].length + length;
      if (rest.slice(end, end + 2) !== "\r\n") return null;
      body += rest.slice(chunk[0].length, end);
      rest = rest.slice(end + 2);
      if (length === 0) return { answer: found[1] + body, rest };
    }
  }
}

/** Sends the bytes in two parts, and answers the second request on a connection with its number. */
async function cutServer(t) {
  const jobs = new Map();
  const isReused = new Map();
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    let wasUsed = false;
    socket.setNoDelay(true);
    socket.on("error", () => {});
    // A normal end keeps the port of the client for 30 s, and thousands of them use up all ports.
    socket.on("end", () => socket.resetAndDestroy());
    socket.on("data", async (request) => {
      const [, kind, id] = /^GET \/(\w)(\d+)/.exec(request);
      if (kind === "b") {
        isReused.set(id, wasUsed);
        socket.write(`${FIRST}Content-Length: ${id.length}\r\n\r\n${id}`);
        return;
      }
      wasUsed = true;
      const { data, cut, isOpen } = jobs.get(id);
      jobs.delete(id);
      socket.write(data.subarray(0, cut));
      await pause(1);
      if (socket.destroyed) return;
      socket.write(data.subarray(cut));
      if (isOpen) return;
      // Most clients refuse the bytes before this time is over, and that frees the port.
      await pause(20);
      if (!socket.destroyed) socket.end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const endpoint = { isTls: false, host: "127.0.0.1", address: "127.0.0.1", port };
  let count = 0;
  let reused = 0;
  t.after(() => assert.ok(reused > 0));
  /** Returns the status with the body, or `null`. */
  return async (text, cut) => {
    count += 1;
    const id = String(count);
    const data = Buffer.from(text, "latin1");
    // An answer that is not complete needs the end of the connection. The others keep it open.
    const read = strictly(text);
    // Bytes after the end come together with the answer. When they come after the next request,
    // they are its answer in HTTP/1.1, and no client can see the difference.
    const at = read?.rest ? data.length : cut % (data.length + 1);
    jobs.set(id, { data, cut: at, isOpen: read !== null });
    const limits = { maxConnections: 1, connectTimeout: 5000 };
    const transport = new Transport(endpoint, null, limits);
    const send = async (path) => {
      const answer = new Answer(100_000, 1, CHECK);
      const request = { method: "GET", path, headers: () => ["Host", "127.0.0.1"], body: null };
      await transport.exchange(AbortSignal.timeout(20_000), request, answer, ACTIONS);
      return answer.status + answer.body.toString("latin1");
    };
    const got = await send(`/a${id}`).catch((error) => {
      const isKnown = error instanceof ProtocolError || error instanceof ConnectionFailed;
      assert.ok(isKnown, `${error}: ${JSON.stringify(text)}`);
      return null;
    });
    // The next request on this client gets its own answer.
    const next = await send(`/b${id}`).catch(String);
    assert.equal(next, `200${id}`, `after ${got} from ${JSON.stringify([text, cut])}`);
    // After an answer that it refused, the client never uses the connection again.
    assert.ok(got !== null || !isReused.get(id), JSON.stringify([text, cut]));
    // It uses the connection again only after an answer that has all marks of LobsterDB.
    const isUsual =
      /^[\r\n]*HTTP\/1\.1 [2-5].*\r\n(?:.+\r\n)*Lobster-Api-Version:[\t ]*1[\t ]*\r\n/i;
    assert.ok(!isReused.get(id) || isUsual.test(text), JSON.stringify([text, cut]));
    reused += isReused.get(id) ? 1 : 0;
    isReused.delete(id);
    transport.close();
    return got;
  };
}

async function inParallel(count, work) {
  let at = 0;
  const worker = async () => {
    while (at < count) {
      at += 1;
      await work(at - 1);
    }
  };
  await Promise.all(Array.from({ length: 16 }, worker));
}

test("each cut gives the same", async (t) => {
  const send = await cutServer(t);
  const jobs = [...GOOD, ...Object.values(HOSTILE).filter((text) => text.length < 1000)];
  const cuts = jobs.flatMap((text) => Array.from(text, (_, cut) => [text, cut]));
  await inParallel(cuts.length, async (at) => {
    const [text, cut] = cuts[at];
    const expected = GOOD.includes(text) ? strictly(text).answer : null;
    assert.equal(await send(text, cut), expected, `cut at ${cut}: ${JSON.stringify(text)}`);
  });
});

test("changed answers are read strictly or refused", async (t) => {
  const send = await cutServer(t);
  const { next, pick } = chanceOf(SEED);
  const seeds = [...GOOD, ...Object.values(HOSTILE).filter((text) => text.length < 1000)];
  const jobs = Array.from({ length: ROUNDS }, () => {
    const data = [...Buffer.from(pick(seeds), "latin1")];
    for (let change = next(4); change > 0; change -= 1) {
      const at = next(data.length + 1);
      const byte = next(4) ? pick([...Buffer.from("\r\n :;,0159afx\t")]) : next(256);
      if (next(3) === 0) data.splice(at, 1);
      else data.splice(at, next(2), byte);
    }
    return [Buffer.from(data).toString("latin1"), next(1000)];
  });
  let accepted = 0;
  await inParallel(ROUNDS, async (at) => {
    const [text, cut] = jobs[at];
    const got = await send(text, cut);
    if (got === null) return;
    accepted += 1;
    const expected = strictly(text)?.answer;
    assert.equal(got, expected, `seed ${SEED}, round ${at}: ${JSON.stringify(text)}`);
  });
  assert.ok(accepted > ROUNDS / 20, `only ${accepted} accepted`);
});

test("a flag of Node.js does not make the reader less strict", async (t) => {
  const code = `
    import { createServer } from "node:net";
    const { Answer, Transport } = await import("./src/connection.js");
    const { get } = await import("node:http");
    const texts = JSON.parse(process.env.JOB);
    const seen = { mine: [], other: [] };
    const actions = { sending() {}, accept: () => true };
    for (const [name, text] of Object.entries(texts)) {
      const server = createServer((socket) => {
        socket.on("error", () => {});
        socket.once("data", () => socket.end(text, "latin1"));
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address();
      const place = { isTls: false, host: "127.0.0.1", address: "127.0.0.1", port };
      const transport = new Transport(place, null, { maxConnections: 1, connectTimeout: 5000 });
      const headers = () => ["Host", "127.0.0.1"];
      const request = { method: "GET", path: "/", headers, body: null };
      const signal = AbortSignal.timeout(5000);
      await transport.exchange(signal, request, new Answer(1000, 1, "${CHECK}"), actions).then(
        () => seen.mine.push(name),
        () => {},
      );
      await new Promise((resolve) => {
        const other = get({ port, host: "127.0.0.1", agent: false }, (response) => {
          response.on("error", resolve).on("end", () => resolve(seen.other.push(name))).resume();
        });
        other.on("error", resolve);
      });
      server.close();
    }
    console.log(JSON.stringify(seen));`;
  const variables = { JOB: JSON.stringify(HOSTILE) };
  const parts = ["--insecure-http-parser", "--input-type=module", "-e", code];
  const seen = JSON.parse(await outputOf("node", parts, { cwd: PACKAGE, variables }));
  assert.deepEqual(seen.mine, []);
  // The flag does work on a request without our setting.
  assert.ok(seen.other.includes("a length and chunks") && seen.other.includes("LF after a header"));
});

test("an idle connection keeps nothing of the last answer", async (t) => {
  const size = 16_000_000;
  const data = Buffer.concat([
    Buffer.from(`${FIRST}Content-Length: ${size}\r\n\r\n`),
    Buffer.alloc(size),
  ]);
  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.on("data", () => socket.write(data));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const code = `
    import { setTimeout as pause } from "node:timers/promises";
    const { Answer, Transport } = await import("./src/connection.js");
    const place = { isTls: false, host: "127.0.0.1", address: "127.0.0.1" };
    place.port = Number(process.env.JOB);
    const transport = new Transport(place, null, { maxConnections: 1, connectTimeout: 5000 });
    const request = { method: "GET", path: "/", headers: () => ["Host", "127.0.0.1"], body: null };
    const send = (answer) =>
      transport.exchange(AbortSignal.timeout(20_000), request, answer, {
        sending() {},
        accept: () => true,
      });
    const seen = [];
    const look = async () => {
      await pause(100);
      gc();
      // Node.js gives the memory back a little after gc() has returned.
      await pause(200);
      seen.push(process.memoryUsage().arrayBuffers > ${size});
    };
    let answer = new Answer(${size}, 1, "${CHECK}");
    await send(answer);
    await look();
    answer = null;
    await look();
    console.log(seen.join());
    transport.close();`;
  const variables = { JOB: String(server.address().port) };
  const parts = ["--expose-gc", "--input-type=module", "-e", code];
  assert.equal(await outputOf("node", parts, { cwd: PACKAGE, variables }), "true,false");
});
