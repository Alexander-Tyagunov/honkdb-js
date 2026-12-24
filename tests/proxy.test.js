// SDK-05: a proxy of the environment never gets a connection. Each case runs in its own process,
// so that the variables do not reach other tests. Other programs use the proxy on purpose, to show
// that the listener sees a connection.

import assert from "node:assert/strict";
import { connect } from "node:net";
import { join } from "node:path";
import test from "node:test";

import { outputOf, PACKAGE } from "./programs.js";
import { falseServer, folderFor, makeCertificates, OK, pause, realServer } from "./support.js";

const NAMES = ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"];
const CLIENT = `
  import dns from "node:dns";
  import { syncBuiltinESMExports } from "node:module";
  // A server with a name that is not of this computer, but without a real connection to it.
  const { lookup } = dns;
  dns.lookup = (host, ...more) => lookup(host === "example.com" ? "127.0.0.1" : host, ...more);
  syncBuiltinESMExports();
  const { Client } = await import("./src/index.js");
  const calls = JSON.parse(process.env.JOB);
  for (const [url, token, options] of calls) {
    const text = await new Client(url, token, { retries: 0, ...options }).describe();
    if (!text.includes("no collections")) throw new Error(text);
  }
  console.log("done", calls.length);`;
const OTHER = `
  const { get } = await import(process.env.JOB.startsWith("https:") ? "node:https" : "node:http");
  await new Promise((resolve) => get(process.env.JOB, resolve).on("error", resolve));
  process.exit();`;

/** Runs a program with the proxy in all variables, and with the option of Node.js for them. */
function run(code, job, proxy, how) {
  const variables = Object.fromEntries(NAMES.map((name) => [name, proxy.url]));
  variables.JOB = job;
  if (how === "variable") variables.NODE_USE_ENV_PROXY = "1";
  const flags = how === "option" ? ["--use-env-proxy"] : [];
  const parts = [...flags, "--input-type=module", "-e", code];
  return outputOf("node", parts, { cwd: PACKAGE, variables });
}

/** Returns the number of connections. Its own one comes last, after all the others. */
async function count(proxy) {
  const last = connect(proxy.port, "127.0.0.1", () => last.write("LAST\r\n\r\n"));
  while (!proxy.requests.includes("LAST\r\n\r\n")) await pause(10);
  last.destroy();
  return proxy.connections - 1;
}

test("SDK-05: the client uses no proxy", async (t) => {
  const folder = folderFor(t);
  await makeCertificates(folder);
  const [four, six, secure] = await Promise.all([
    realServer(t),
    realServer(t, { listen: "[::1]:0" }),
    // Its certificate is for example.com.
    realServer(t, { tls: join(folder, "wrong-name"), flags: ["--host", "example.com"] }),
  ]);
  const calls = [
    [`http://127.0.0.1:${four.port}`, four.token, {}],
    [`http://localhost:${four.port}`, four.token, {}],
    [`http://[::1]:${six.port}`, six.token, {}],
    [`https://example.com:${secure.port}`, secure.token, { ca: join(folder, "ca.pem") }],
  ];
  for (const how of ["plain", "variable", "option"]) {
    const proxy = await falseServer(t, OK);
    assert.equal(await run(CLIENT, JSON.stringify(calls), proxy, how), "done 4", how);
    assert.equal(await count(proxy), 0, how);
  }
});

test("the listener sees a program that uses the proxy", async (t) => {
  const server = await falseServer(t, OK);
  for (const scheme of ["http", "https"]) {
    for (const how of ["variable", "option"]) {
      // It closes each connection, so that the other program ends.
      const proxy = await falseServer(t, null);
      await run(OTHER, `${scheme}://127.0.0.1:${server.port}`, proxy, how);
      assert.equal(await count(proxy), 1, `${scheme} ${how}`);
    }
  }
  assert.equal(server.connections, 0);
});
