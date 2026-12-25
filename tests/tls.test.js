// Certificates and old versions of TLS.

import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { connect, createServer, TLSSocket } from "node:tls";

import { clocks } from "../src/clocks.js";
import * as sdk from "../src/index.js";
import { outputOf, PACKAGE } from "./programs.js";
import {
  answer,
  checkOf,
  clientFor,
  fails,
  falseServer,
  folderFor,
  makeCertificates,
  MARKER,
  OK,
  realServer,
  withCheck,
  WRITE,
} from "./support.js";

test("TLS", async (t) => {
  const folder = folderFor(t);
  await makeCertificates(folder);
  const ca = join(folder, "ca.pem");
  const tlsOf = (name, more) => ({
    cert: readFileSync(join(folder, name, "cert.pem")),
    key: readFileSync(join(folder, name, "key.pem")),
    ...more,
  });

  await t.test("SDK-03: a real server with a private authority", async (t) => {
    const server = await realServer(t, { tls: join(folder, "good") });
    const client = clientFor(t, server, { ca });
    for (let round = 0; round < 2; round += 1) {
      assert.match(await client.describe(), /no collections/);
    }
    // The system does not know this authority.
    const other = clientFor(t, server);
    await fails(sdk.ConnectionFailed, () => other.describe(), "certificate_refused");
  });

  await t.test("a request that the server answers early ends the connection", async (t) => {
    const refused = answer({ error: { code: "request_too_large", message: "x" } }, 413);
    let connections = 0;
    // It answers after the head, and never reads the rest.
    const server = createServer(tlsOf("good"), (socket) => {
      connections += 1;
      socket.on("error", () => {});
      socket.once("data", (head) => {
        socket.pause();
        socket.write(withCheck(refused, checkOf(head.toString("latin1"))));
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => server.close());
    const client = clientFor(t, `https://127.0.0.1:${server.address().port}`, { ca });
    const content = Buffer.alloc(4 << 20);
    for (let round = 1; round <= 2; round += 1) {
      const upload = () => client.uploadFile("a", 1, "f", { name: "n", content });
      await fails(sdk.RequestError, upload, "request_too_large");
      assert.equal(connections, round);
    }
  });

  await t.test("SDK-02: a real server and https with localhost", async (t) => {
    const server = await realServer(t, { tls: join(folder, "good") });
    const client = clientFor(t, `https://localhost:${server.port}`, { ca }, server.token);
    assert.match(await client.describe(), /no collections/);
  });

  await t.test("SDK-03: wrong certificates get no token", async (t) => {
    for (const name of ["wrong-name", "old", "other", "only-cn"]) {
      const server = await falseServer(t, OK, { tls: tlsOf(name) });
      const host = name === "only-cn" ? "localhost" : "127.0.0.1";
      const client = clientFor(t, `https://${host}:${server.port}`, { ca });
      await fails(sdk.ConnectionFailed, () => client.query("x"), "certificate_refused");
      assert.deepEqual([server.requests.length, server.connections], [0, 1], name);
      // It was never sent, so this is no unknown outcome.
      await fails(sdk.ConnectionFailed, () => client.write(WRITE), "certificate_refused");
      assert.equal(server.requests.length, 0, name);
    }
  });

  await t.test("SDK-03: old TLS is refused", async (t) => {
    const old = { minVersion: "TLSv1", maxVersion: "TLSv1.1", ciphers: "ALL:@SECLEVEL=0" };
    const server = await falseServer(t, OK, { tls: tlsOf("good", old) });
    const client = clientFor(t, server, { ca, retries: 0 });
    await fails(sdk.ConnectionFailed, () => client.query("things"));
    assert.equal(server.requests.length, 0);
    // The server is not the reason: a program that permits the old version gets a connection.
    const place = { host: "127.0.0.1", port: server.port, rejectUnauthorized: false };
    const other = connect({ ...place, minVersion: old.minVersion, ciphers: old.ciphers });
    await once(other, "secureConnect");
    assert.equal(other.getProtocol(), "TLSv1.1");
    other.destroy();
  });

  await t.test("SDK-03: no setting of Node.js stops the checks", async (t) => {
    const server = await falseServer(t, OK, { tls: tlsOf("good") });
    const code = `
      import { Client } from "./src/index.js";
      const { url, token } = JSON.parse(process.env.JOB);
      const client = new Client(url, token, { retries: 0 });
      await client.query("x").catch((error) => console.log(error.code));`;
    const variables = {
      NODE_TLS_REJECT_UNAUTHORIZED: "0",
      JOB: JSON.stringify({ url: server.url, token: MARKER }),
    };
    const run = (...parts) => outputOf("node", parts, { cwd: PACKAGE, variables });
    const mine = await run("--tls-min-v1.0", "--input-type=module", "-e", code);
    assert.equal(mine, "certificate_refused");
    assert.equal(server.requests.length, 0);
    // The flag permits old TLS, but the client does not. The server has a good certificate.
    const limits = { minVersion: "TLSv1", maxVersion: "TLSv1.1", ciphers: "ALL:@SECLEVEL=0" };
    const old = await falseServer(t, OK, { tls: tlsOf("good", limits) });
    variables.JOB = JSON.stringify({ url: old.url, token: MARKER });
    const refused = await run("--tls-min-v1.0", "--input-type=module", "-e", code);
    assert.equal(refused, "connection_failed");
    assert.equal(old.requests.length, 0);
    variables.JOB = JSON.stringify({ url: server.url, token: MARKER });
    // The same setting does stop the checks of Node.js itself.
    const other = `
      await fetch(JSON.parse(process.env.JOB).url);
      console.log("no check");`;
    assert.equal(await run("--input-type=module", "-e", other), "no check");
    assert.equal(server.requests.length, 1);
  });

  await t.test("the keys of a connection are not written", async (t) => {
    const server = await falseServer(t, OK, { tls: tlsOf("good") });
    const keys = join(folder, "session-keys");
    process.env.SSLKEYLOGFILE = keys;
    t.after(() => delete process.env.SSLKEYLOGFILE);
    await clientFor(t, server, { ca }).query("things");
    assert.ok(!existsSync(keys));
    // With its own flag, Node.js does write them. The person who starts the program decides that.
    const code = `
      import { Client } from "./src/index.js";
      const { url, token, ca } = JSON.parse(process.env.JOB);
      await new Client(url, token, { ca }).query("things");`;
    const variables = { JOB: JSON.stringify({ url: server.url, token: MARKER, ca }) };
    const parts = [`--tls-keylog=${keys}`, "--input-type=module", "-e", code];
    await outputOf("node", parts, { cwd: PACKAGE, variables });
    assert.ok(existsSync(keys));
  });

  await t.test("plain http to a TLS server and back", async (t) => {
    const plain = await falseServer(t, OK);
    const options = { retries: 0, timeout: 1000 };
    const secure = clientFor(t, plain.url.replace("http:", "https:"), options);
    await fails(sdk.LobsterError, () => secure.query("things"));
    assert.ok(plain.received.length > 0);
    assert.ok(!plain.received.includes(MARKER));
    const server = await falseServer(t, OK, { tls: tlsOf("good") });
    const wrong = clientFor(t, server.url.replace("https:", "http:"), options);
    await fails(sdk.LobsterError, () => wrong.query("things"));
  });

  await t.test("a repeat looks at the clocks after the handshake", async (t) => {
    const info = answer({ name: "lobsterdb", idempotency: { seconds: 3600 } });
    const saved = answer({ committed: true, inserted_ids: [], change: 2 });
    const { now } = clocks;
    const { emit } = TLSSocket.prototype;
    for (const clock of [null, "wall", "steady"]) {
      let opened = 0;
      let writes = 0;
      const server = await falseServer(
        t,
        (request) => {
          if (request.startsWith("GET /v1/info ")) return info;
          writes += 1;
          return writes === 1 ? null : saved;
        },
        { tls: tlsOf("good") },
      );
      const sockets = t.mock.method(TLSSocket.prototype, "emit", function (name, ...values) {
        const found = emit.call(this, name, ...values);
        // Only a client has this event. The client of the package has looked at it now.
        if (name === "secureConnect") opened += 1;
        return found;
      });
      const times = t.mock.method(clocks, "now", () => {
        const here = now();
        // The third connection is the one of the repeat. The key is good for much longer.
        if (clock && opened === 3) here[clock] += 61_000;
        return here;
      });
      const client = clientFor(t, server, { ca, writeKeys: true, timeout: 60_000 });
      if (clock) {
        await fails(sdk.UnknownOutcomeError, () => client.write(WRITE), "unknown_outcome");
      } else {
        assert.equal((await client.write(WRITE)).change, 2);
      }
      times.mock.restore();
      sockets.mock.restore();
      assert.deepEqual([opened, writes], [3, clock ? 1 : 2], clock);
    }
  });
});
