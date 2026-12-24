// A tool for errors can stop at each `throw`, also at one that the program catches, and record the
// variables. This file does the same, and looks for the token in the functions of the package.

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { Session } from "node:inspector";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import * as sdk from "../src/index.js";
import { PACKAGE } from "./programs.js";
import {
  answer,
  clientFor,
  falseServer,
  folderFor,
  makeCertificates,
  MARKER,
  OK,
  WRITE,
} from "./support.js";

const LOCAL = "http://127.0.0.1:1";

/**
 * Runs `action` and returns the variables at each `throw` as `{ place, name, text }`. With `deep`,
 * it also looks into the objects of Node.js.
 */
async function record(folder, action, deep = false) {
  const found = { stops: 0, variables: [] };
  const session = new Session();
  const post = (method, options) => {
    let got = null;
    // In the same thread, the answer comes before `post` returns.
    session.post(method, options, (error, value) => {
      got = error ? {} : value;
    });
    return got ?? {};
  };
  const look = (place, name, value, depth) => {
    found.variables.push({ place, name, text: String(value?.value ?? value?.description) });
    // While a request runs, its object of Node.js needs the token, so only plain ones count then.
    const isPlain = ["Object", "Array"].includes(value?.className) || name === "arguments";
    if (!value?.objectId || !(isPlain || deep) || !depth) return;
    const options = { objectId: value.objectId, ownProperties: true };
    for (const one of post("Runtime.getProperties", options).result ?? []) {
      look(place, `${name}.${one.name}`, one.value, depth - 1);
    }
  };
  session.connect();
  // In the same thread, a frame has only the number of its file.
  const files = new Map();
  session.on("Debugger.scriptParsed", ({ params }) => files.set(params.scriptId, params.url));
  session.on("Debugger.paused", ({ params }) => {
    for (const { location, functionName, callFrameId, scopeChain } of params.callFrames) {
      const url = files.get(location.scriptId) ?? "";
      if (!url.startsWith(folder)) continue;
      found.stops += 1;
      const place = `${url.split("/").at(-1)} ${functionName}`;
      for (const { type, object } of scopeChain) {
        if (!["local", "block", "closure", "catch"].includes(type)) continue;
        const { result = [] } = post("Runtime.getProperties", { objectId: object.objectId });
        for (const one of result) look(place, one.name, one.value, 3);
      }
      const options = { callFrameId, expression: "arguments", silent: true };
      look(place, "arguments", post("Debugger.evaluateOnCallFrame", options).result, 3);
    }
  });
  post("Debugger.enable");
  post("Debugger.setPauseOnExceptions", { state: "all" });
  try {
    await action();
  } catch {
    // The errors have their own tests.
  } finally {
    session.disconnect();
  }
  return found;
}

const SOURCE = pathToFileURL(join(PACKAGE, "src")).href;
const withText = ({ variables }, text) => variables.filter((one) => one.text.includes(text));

test("SDK-06: no variable has the token or the address when the client refuses them", async () => {
  const wrong = {
    "a token": [LOCAL, `${MARKER} `],
    "an address": [`https://user:${MARKER}@example.com`, "a-good-token"],
    "an address with a good token": ["http://example.com", MARKER],
    "a name of an option": [LOCAL, MARKER, { password: MARKER }],
    "no object": [LOCAL, MARKER, MARKER],
    "a value of an option": [LOCAL, MARKER, { retries: 100 }],
    "a ca without https": [LOCAL, MARKER, { ca: "x" }],
    "a ca that does not exist": ["https://127.0.0.1:1", MARKER, { ca: "/does/not/exist" }],
  };
  for (const [name, values] of Object.entries(wrong)) {
    const found = await record(SOURCE, () => new sdk.Client(...values));
    assert.ok(found.stops > 0, name);
    assert.deepEqual(withText(found, MARKER), [], name);
  }
});

test("SDK-06: no variable has the token when an operation fails", async (t) => {
  const replies = {
    refused: answer({ error: { code: "x", message: "y" } }, 400),
    "not HTTP": Buffer.from("HTTP/1.1 200 OK\r\n\r\nx"),
    "not JSON": answer(Buffer.from("x")),
    compressed: answer({}, 200, ["Content-Encoding: gzip"]),
    closed: null,
  };
  for (const [name, reply] of Object.entries(replies)) {
    const server = await falseServer(t, reply);
    const client = clientFor(t, server, { retries: 0 });
    for (const act of [() => client.query("things"), () => client.write(WRITE)]) {
      const found = await record(SOURCE, act);
      assert.ok(found.stops > 0, name);
      assert.deepEqual(withText(found, MARKER), [], name);
      assert.ok(server.requests.at(-1).includes(`Authorization: Bearer ${MARKER}\r\n`));
    }
  }
  const client = clientFor(t, await falseServer(t, OK));
  await client.close();
  const found = await record(SOURCE, () => client.query("things"));
  assert.ok(found.stops > 0);
  assert.deepEqual(withText(found, MARKER), []);
});

test("SDK-06: no variable has the token when a connection fails", async (t) => {
  const folder = folderFor(t);
  await makeCertificates(folder);
  const ca = join(folder, "ca.pem");
  const secure = (name) => {
    const partOf = (part) => readFileSync(join(folder, name, `${part}.pem`));
    return falseServer(t, OK, { tls: { cert: partOf("cert"), key: partOf("key") } });
  };
  const silent = await falseServer(t, () => new Promise(() => {}));
  const silentTls = `https://127.0.0.1:${silent.port}`;
  const gone = await falseServer(t, OK);
  gone.close();
  const cases = {
    "nobody listens": [gone, {}, "ECONNREFUSED"],
    "another authority": [await secure("other"), { ca }, "certificate_refused"],
    "a wrong name": [await secure("wrong-name"), { ca }, "certificate_refused"],
    "no answer to TLS": [silentTls, { ca, connectTimeout: 100 }, "connect_timeout"],
    "no answer": [silent, { timeout: 200 }, "timeout"],
  };
  for (const [name, [server, options, code]] of Object.entries(cases)) {
    const client = clientFor(t, server, { retries: 0, ...options });
    for (const act of [() => client.query("things"), () => client.write(WRITE)]) {
      let error = null;
      const found = await record(SOURCE, () => act().catch((caught) => (error = caught)), true);
      assert.ok([error.code, error.detail].includes(code), name);
      assert.ok(found.stops > 0, name);
      const places = withText(found, MARKER).map((one) => `${one.place} ${one.name}`);
      assert.deepEqual(places, [], name);
    }
  }
});

test("the search finds the token in a variable, an argument, a field and a closure", async () => {
  const faults = {
    token(token) {
      throw new Error(typeof token);
    },
    "options.a.b"(token) {
      const options = { a: { b: token } };
      token = null;
      throw new Error(typeof options);
    },
    "headers.1"(token) {
      const headers = ["Authorization", token];
      token = null;
      throw new Error(typeof headers);
    },
    "request.header"(token) {
      const request = Object.assign(new EventEmitter(), { header: token });
      token = null;
      throw new Error(typeof request);
    },
    kept(token) {
      const kept = token;
      token = null;
      const inner = () => {
        throw new Error(typeof kept);
      };
      inner();
    },
  };
  for (const [name, fault] of Object.entries(faults)) {
    const found = await record(import.meta.url, () => fault(MARKER), true);
    assert.ok(withText(found, MARKER).some((one) => one.name === name), name);
  }
});
