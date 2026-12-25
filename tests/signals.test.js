// The signal is an object of the program, so its methods and getters can throw at any time. After a
// write went out, this must not replace its result, and no call may wait for ever.

import assert from "node:assert/strict";
import { getEventListeners, setMaxListeners } from "node:events";
import test from "node:test";
import { inspect } from "node:util";

import * as sdk from "../src/index.js";
import { answer, clientFor, falseServer, fails, pause, result, WRITE } from "./support.js";

const SAVED = answer({ committed: true, inserted_ids: ["7"], change: 2 });
const RECORD = answer(result([["1", "1"]], ["int", "int"], ["id", "n"]));
const INFO = answer({ name: "lobsterdb", idempotency: { seconds: 3600 } });
const CHANGED = answer({ error: { code: "record_changed", message: "x" } }, 409);
const LIMIT = 5000;

const CALLS = {
  write: (client, signal) => client.write(WRITE, { signal }),
  edit: (client, signal) => client.edit("b", 1, ["n"], () => ({ n: 2 }), { signal }),
};

const refuse = () => {
  throw new sdk.ConnectionFailed(null, { operation: "log" });
};
const getter = (name) => (signal) =>
  Object.defineProperty(signal, name, { get: refuse, configurable: true });

/** What a program can do with its signal. */
const FAULTS = {
  constructor: getter("constructor"),
  aborted: getter("aborted"),
  reason: getter("reason"),
  addEventListener: getter("addEventListener"),
  removeEventListener: getter("removeEventListener"),
  throwIfAborted: getter("throwIfAborted"),
  dispatchEvent: getter("dispatchEvent"),
  onabort: getter("onabort"),
  then: getter("then"),
  inspect: getter(inspect.custom),
  name: getter(Symbol.toStringTag),
  methods: (signal) => {
    const own = { addEventListener: refuse, removeEventListener: refuse, throwIfAborted: refuse };
    Object.assign(signal, own);
  },
  prototype: (signal) => Object.setPrototypeOf(signal, null),
  proxy: (signal) => Object.setPrototypeOf(signal, new Proxy({}, { get: refuse, has: refuse })),
};

/** With these, `abort` of Node.js fails in the program, and no listener hears of the stop. */
const { constructor, dispatchEvent, prototype, proxy, ...HEARD } = FAULTS;
const UNHEARD = { constructor, dispatchEvent, prototype, proxy };

/** Without it, a call that never ends would only end the file of tests. */
async function soon(promise) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("the call does not end")), LIMIT);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** `onWrite(count)` runs when a write is at the server, and returns its answer. */
async function serve(t, writeKeys, onWrite) {
  const seen = { writes: 0, all: 0 };
  const server = await falseServer(t, (request) => {
    seen.all += 1;
    if (request.startsWith("GET /v1/info ")) return INFO;
    if (!request.startsWith("POST /v1/write ")) return RECORD;
    seen.writes += 1;
    return onWrite(seen.writes);
  });
  return { client: clientFor(t, server, { writeKeys }), seen };
}

/** Runs `check` for both calls, with and without keys, and with each fault. */
async function each(check, faults = FAULTS) {
  for (const [name, call] of Object.entries(CALLS)) {
    for (const writeKeys of [false, true]) {
      for (const [fault, spoil] of Object.entries(faults)) {
        try {
          await check({ name, call, writeKeys, spoil, fault });
        } catch (error) {
          error.message = `${name}, keys ${writeKeys}, ${fault}: ${error.message}`;
          throw error;
        }
      }
    }
  }
}

test("a signal that fails after the write went out does not replace the result", async (t) => {
  await each(async ({ call, writeKeys, spoil }) => {
    const { signal } = new AbortController();
    const { client, seen } = await serve(t, writeKeys, () => {
      spoil(signal);
      return SAVED;
    });
    assert.equal((await soon(call(client, signal))).change, 2);
    assert.equal(seen.writes, 1);
  });
});

test("a signal that fails does not hide a lost answer", async (t) => {
  await each(async ({ name, call, writeKeys, spoil }) => {
    const { signal } = new AbortController();
    const { client, seen } = await serve(t, writeKeys, (count) => {
      if (count > 1) return SAVED;
      spoil(signal);
      return null;
    });
    if (writeKeys) {
      assert.equal((await soon(call(client, signal))).change, 2);
    } else {
      const lost = () => soon(call(client, signal));
      const error = await fails(sdk.UnknownOutcomeError, lost, "unknown_outcome");
      assert.equal(error.operation, name);
    }
    assert.equal(seen.writes, writeKeys ? 2 : 1);
  });
});

test("the stop of a signal that fails ends the call", async (t) => {
  await each(async ({ name, call, writeKeys, spoil }) => {
    const controller = new AbortController();
    const { client, seen } = await serve(t, writeKeys, async () => {
      spoil(controller.signal);
      controller.abort(new sdk.RequestTimeout(null, { operation: "log" }));
      await pause(100);
      return SAVED;
    });
    const stopped = () => soon(call(client, controller.signal));
    const error = await fails(sdk.RequestAborted, stopped, "unknown_outcome");
    assert.deepEqual([error.operation, error.cause, seen.writes], [name, undefined, 1]);
  }, HEARD);
});

test("a stop that Node.js does not tell to anybody changes nothing", async (t) => {
  await each(async ({ call, writeKeys, spoil }) => {
    const controller = new AbortController();
    const { client, seen } = await serve(t, writeKeys, () => {
      spoil(controller.signal);
      assert.throws(() => controller.abort());
      return SAVED;
    });
    assert.equal((await soon(call(client, controller.signal))).change, 2);
    assert.equal(seen.writes, 1);
  }, UNHEARD);
});

test("a stop in the pause between two runs of edit ends it", async (t) => {
  // The longest pause before the second run is 20 ms, so this one is 10 s.
  t.mock.method(Math, "random", () => 500);
  for (const writeKeys of [false, true]) {
    for (const [fault, spoil] of Object.entries(HEARD)) {
      const controller = new AbortController();
      const { client, seen } = await serve(t, writeKeys, () => CHANGED);
      const edit = () => soon(CALLS.edit(client, controller.signal));
      const stopped = fails(sdk.RequestAborted, edit, "aborted");
      while (!seen.writes) await pause(1);
      await pause(30);
      spoil(controller.signal);
      controller.abort(new sdk.RequestTimeout(null, { operation: "log" }));
      const error = await stopped;
      assert.deepEqual([error.operation, seen.writes], ["edit", 1], fault);
    }
  }
});

test("a signal that fails at the start sends nothing or changes nothing", async (t) => {
  await each(async ({ call, writeKeys, spoil }) => {
    const { signal } = new AbortController();
    const { client, seen } = await serve(t, writeKeys, () => SAVED);
    spoil(signal);
    let error = null;
    try {
      assert.equal((await soon(call(client, signal))).change, 2);
    } catch (found) {
      error = found;
    }
    if (!error) return;
    assert.equal(error.constructor, sdk.ConfigError, error.message);
    assert.equal(seen.all, 0);
  });
});

test("Node.js can add the listener and fail after that", async (t) => {
  for (const call of Object.values(CALLS)) {
    const { signal } = new AbortController();
    const { client, seen } = await serve(t, false, () => SAVED);
    setMaxListeners(1, signal);
    signal.addEventListener("abort", () => {});
    getter(inspect.custom)(signal);
    await fails(sdk.ConfigError, () => soon(call(client, signal)), "invalid_argument");
    assert.equal(seen.all, 0);
    assert.equal(getEventListeners(signal, "abort").length, 1);
  }
});

test("the event of a signal can come more than one time", async (t) => {
  await each(
    async ({ call, writeKeys }) => {
      const controller = new AbortController();
      const { signal } = controller;
      const { client, seen } = await serve(t, writeKeys, async () => {
        signal.dispatchEvent(new Event("abort"));
        signal.dispatchEvent(new Event("abort"));
        controller.abort();
        await pause(20);
        return SAVED;
      });
      await fails(sdk.RequestAborted, () => soon(call(client, signal)), "unknown_outcome");
      assert.deepEqual([seen.writes, getEventListeners(signal, "abort").length], [1, 0]);
    },
    { none: null },
  );
});

test("the options are read one time, before the first request", async (t) => {
  for (const [name, call] of Object.entries(CALLS)) {
    const { client, seen } = await serve(t, false, () => SAVED);
    const { signal } = new AbortController();
    const reads = [];
    const options = {};
    for (const [option, value] of Object.entries({ signal, timeout: 5000, reason: "test" })) {
      const get = () => {
        reads.push(option);
        assert.equal(seen.all, 0);
        return value;
      };
      Object.defineProperty(options, option, { get, enumerable: true });
    }
    const direct = {
      write: () => client.write(WRITE, options),
      edit: () => client.edit("b", 1, ["n"], () => ({ n: 2 }), options),
    };
    assert.equal((await soon(direct[name]())).change, 2);
    assert.deepEqual(reads.sort(), ["reason", "signal", "timeout"], call.name);
  }
});
