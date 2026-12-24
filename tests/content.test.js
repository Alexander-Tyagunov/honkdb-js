// An uploaded file has exactly the bytes of the array that the caller gave, whatever the methods
// and properties of this object say.

import assert from "node:assert/strict";
import test from "node:test";

import * as sdk from "../src/index.js";
import { answer, clientFor, fails, falseServer } from "./support.js";

const SAVED = answer({ committed: true, inserted_ids: [], change: 2 });
const DATA = "the bytes of the file";
const MORE = " and more";
const MOST = 25 * 1024 * 1024;
const bytes = (text = DATA) => new Uint8Array(Buffer.from(text));
const put = (content, name = "n") => ["a", 1, "f", { name, content }];

/** Returns an array of the bytes in memory that can grow. */
function growing(text, most = 4096) {
  const memory = new ArrayBuffer(text.length, { maxByteLength: most });
  const view = new Uint8Array(memory);
  view.set(Buffer.from(text));
  return { memory, view };
}

/** Gives the object a property of its own. */
function having(property, value, target = bytes()) {
  return Object.defineProperty(target, property, { value, configurable: true });
}

/** Arrays with the bytes of `DATA`. Each one has another property or method of its own. */
function unusual() {
  const other = bytes("other bytes");
  class Own extends Uint8Array {
    static get [Symbol.species]() {
      return Uint16Array;
    }
    get length() {
      return 4096;
    }
    get byteLength() {
      return 1;
    }
    valueOf() {
      return growing("other bytes").memory;
    }
  }
  const values = {
    "a class with all of them": new Own(Buffer.from(DATA)),
    "another prototype": Object.setPrototypeOf(bytes(), Buffer.prototype),
    "no own prototype": Object.setPrototypeOf(bytes(), Object.create(Uint8Array.prototype)),
  };
  const names = ["length", "byteLength", "byteOffset"];
  for (const name of names) {
    for (const size of [0, 1, 4096, -1, NaN, "3", 2 ** 40]) {
      values[`${name} ${size}`] = having(name, size);
      values[`${name} ${size} of a Buffer`] = having(name, size, Buffer.from(DATA));
    }
  }
  const results = [other, other.buffer, growing("other bytes").memory, "other bytes", null, {}];
  for (const [at, result] of results.entries()) {
    values[`valueOf ${at}`] = having("valueOf", () => result);
    values[`toPrimitive ${at}`] = having(Symbol.toPrimitive, () => result);
    values[`buffer ${at}`] = having("buffer", result);
  }
  const fail = () => {
    throw new Error("not for a copy");
  };
  for (const name of ["valueOf", "slice", "subarray", "toJSON", "toString", Symbol.iterator]) {
    values[`${String(name)} fails`] = having(name, fail);
  }
  values.iterator = having(Symbol.iterator, () => other.values());
  values.tag = having(Symbol.toStringTag, "Uint16Array");
  values.constructor = having("constructor", { [Symbol.species]: Uint16Array });
  const memory = bytes();
  having("constructor", { [Symbol.species]: SharedArrayBuffer }, memory.buffer);
  values["the constructor of the memory"] = memory;
  return values;
}

function bodyOf(request) {
  const at = request.indexOf("\r\n\r\n") + 4;
  assert.match(request.slice(0, at), new RegExp(`\r\nContent-Length: ${request.length - at}\r\n`));
  return request.slice(at);
}

test("a file has the bytes of the array", async (t) => {
  const server = await falseServer(t, SAVED);
  const client = clientFor(t, server);
  const long = `before${DATA}after`;
  const shared = new Uint8Array(new SharedArrayBuffer(DATA.length));
  shared.set(bytes());
  const good = {
    "a Uint8Array": bytes(),
    "a Buffer": Buffer.from(DATA),
    "a part of a Uint8Array": bytes(long).subarray(6, 6 + DATA.length),
    "a part of a Buffer": Buffer.from(long).subarray(6, 6 + DATA.length),
    "memory that can grow": growing(DATA).view,
    "shared memory": shared,
    ...unusual(),
  };
  for (const [name, content] of Object.entries(good)) {
    await client.uploadFile(...put(content));
    assert.equal(bodyOf(server.requests.at(-1)), DATA, name);
  }
  await client.uploadFile(...put(new Uint8Array(0)));
  assert.equal(bodyOf(server.requests.at(-1)), "");
  assert.equal(server.requests.length, Object.keys(good).length + 1);
});

test("the client refuses what is no Uint8Array", async (t) => {
  const server = await falseServer(t, SAVED);
  const client = clientFor(t, server);
  const moved = bytes();
  structuredClone(moved.buffer, { transfer: [moved.buffer] });
  const { memory } = growing(DATA);
  const outside = new Uint8Array(memory, 4, 8);
  memory.resize(2);
  const wide = new Uint16Array([1, 2, 513]);
  const wrong = {
    "a text": DATA,
    "a list": [1, 2],
    "an ArrayBuffer": bytes().buffer,
    "a SharedArrayBuffer": new SharedArrayBuffer(4),
    "a DataView": new DataView(bytes().buffer),
    "a Uint16Array": wide,
    "a Uint8ClampedArray": new Uint8ClampedArray(4),
    "a Uint16Array that looks like a Uint8Array": Object.setPrototypeOf(wide, Uint8Array.prototype),
    "an object without bytes": Object.create(Uint8Array.prototype),
    "an object with a length": having("length", 4, Object.create(Buffer.prototype)),
    "a Proxy": new Proxy(bytes(), {}),
    "memory that is gone": moved,
    "memory that became too small": outside,
    nothing: undefined,
  };
  for (const [name, content] of Object.entries(wrong)) {
    const error = await fails(sdk.ConfigError, () => client.uploadFile(...put(content)));
    assert.match(error.message, /the content must be a Uint8Array$/, name);
  }
  assert.equal(server.connections, 0);
});

test("a file that grows during the upload keeps its first bytes", async (t) => {
  const server = await falseServer(t, SAVED);
  const client = clientFor(t, server);
  for (const isOther of [false, true]) {
    const { memory, view } = growing(DATA);
    const content = isOther ? having("valueOf", () => memory) : view;
    const upload = client.uploadFile(...put(content));
    memory.resize(DATA.length + MORE.length);
    new Uint8Array(memory).set(Buffer.from(MORE), DATA.length);
    new Uint8Array(memory).fill(88, 0, DATA.length);
    await upload;
    assert.equal(bodyOf(server.requests.at(-1)), DATA);
  }
  assert.equal(server.requests.length, 2);
  assert.ok(!server.received.includes(MORE));
});

test("the limit of a file is for its true size", async (t) => {
  const server = await falseServer(t, SAVED);
  const client = clientFor(t, server);
  const large = () => new Uint8Array(MOST + 1);
  const names = ["length", "byteLength"];
  for (const content of [large(), ...names.map((name) => having(name, 1, large()))]) {
    const before = process.memoryUsage().arrayBuffers;
    await fails(sdk.ConfigError, () => client.uploadFile(...put(content)), "too_large");
    assert.ok(process.memoryUsage().arrayBuffers - before < MOST, "it copied the file");
  }
  const small = having("valueOf", () => growing("x".repeat(100), MOST * 2).memory);
  await client.uploadFile(...put(small));
  assert.equal(bodyOf(server.requests.at(-1)), DATA);
  assert.equal(server.requests.length, 1);
});
