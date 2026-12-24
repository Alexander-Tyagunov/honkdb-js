// No value of the caller can put a line of its own into the head of a request, or a second request.
// The check and the head must use the same copy. A getter here gives a good value first, and then
// another one.

import assert from "node:assert/strict";
import test from "node:test";

import * as sdk from "../src/index.js";
import { answer, clientFor, fails, falseServer, MARKER } from "./support.js";

const EVIL = "x/y\r\nX-Evil: 1";
const SAVED = answer({ committed: true, inserted_ids: [], change: 2 });

/** Returns the head without the check value, which is another one each time. */
const headOf = (request) =>
  request
    .split("\r\n\r\n", 1)[0]
    .split("\r\n")
    .filter((line) => !line.startsWith("Lobster-Request-Check: "));

/** Gives the good value for the first reads, and the bad one after them. */
function changing(values, name, reads) {
  const good = values[name];
  let count = 0;
  const get = () => ((count += 1) > reads ? EVIL : good);
  return Object.defineProperty({ ...values }, name, { enumerable: true, get });
}

/** An object that is no text, and looks like one at first. */
function likeText(good) {
  let count = 0;
  const get = () => ((count += 1) > 1 ? EVIL : String(good));
  return { length: 1, toString: get, valueOf: get, [Symbol.toPrimitive]: get };
}

test("no text or number brings a line into the head", async (t) => {
  const server = await falseServer(t, SAVED);
  const place = { url: server.url, token: MARKER, collection: "a", id: 1, field: "f" };
  const file = { name: "n.txt", content: Buffer.from("data"), mediaType: "text/plain" };
  const send = async (where, what) => {
    const client = new sdk.Client(where.url, where.token);
    try {
      await client.uploadFile(where.collection, where.id, where.field, what);
    } finally {
      await client.close();
    }
    return headOf(server.requests.at(-1));
  };
  const wanted = await send(place, file);
  assert.ok(wanted.includes(`Authorization: Bearer ${MARKER}`));
  for (const name of ["name", "mediaType"]) {
    assert.deepEqual(await send(place, changing(file, name, 1)), wanted, name);
  }
  const { length } = server.requests;
  for (const values of [place, file]) {
    for (const name of Object.keys(values)) {
      for (const wrong of [EVIL, likeText(values[name]), changing(values, name, 0)[name]]) {
        const bad = { ...values, [name]: wrong };
        const call = () => (values === place ? send(bad, file) : send(place, bad));
        await fails(sdk.ConfigError, call);
      }
    }
  }
  assert.equal(server.requests.length, length);
});

test("a file goes out with its true length", async (t) => {
  const server = await falseServer(t, SAVED);
  const client = clientFor(t, server);
  const second = "dGET /evil HTTP/1.1\r\nX-Evil: 1\r\n\r\n";
  class Short extends Uint8Array {
    get length() {
      return 1;
    }
    get byteLength() {
      return 1;
    }
  }
  const whole = new Uint8Array(Buffer.from(`--${second}--`));
  const part = whole.subarray(2, 2 + second.length);
  for (const content of [part, new Short(Buffer.from(second))]) {
    // The client can refuse an object with a wrong length. It must not send a part of it.
    await client.uploadFile("a", 1, "f", { name: "n", content }).catch(() => {});
  }
  assert.ok(server.requests.length > 0);
  for (const request of server.requests) {
    const body = request.slice(request.indexOf("\r\n\r\n") + 4);
    assert.ok(headOf(request).includes(`Content-Length: ${body.length}`));
    assert.ok([second, second[0]].includes(body));
  }
});
