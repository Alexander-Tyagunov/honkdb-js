// One change of a record that no other program can overwrite: read, run a function, write.

import { inspect } from "node:util";

import { clocks } from "./clocks.js";
import { decodeResult, sourcesOf } from "./decode.js";
import {
  ConfigError,
  ProtocolError,
  RequestAborted,
  RequestError,
  RequestTimeout,
} from "./errors.js";
import { copyOf } from "./json.js";
import * as requests from "./requests.js";
import { checkSignal, checkTime } from "./settings.js";
import { follow, sleep } from "./wait.js";

const MAX_RUNS = 5;
// LobsterQuery has no quotes for a name, so only these texts can go into a query. The list has each
// control character and each white space of Unicode. The server decides about all other letters.
const ASCII = String.raw`\0-\/:-@\[-^\x60{-\x7f`;
const OTHERS = String.raw`\x80-\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ud800-\udfff`;
const NAME = new RegExp(`^(?![0-9])[^${ASCII}${OTHERS}]+$`, "u");
// These words are something else than a name in their place of the query. Without the flag "u", a
// letter outside ASCII is never the same as one of ASCII.
const NO_COLLECTION = /^(?:select|from)$/i;
const NO_FIELD = /^(?:not|true|false|null)$/i;

/** Does the query read this text as one name, and as nothing else? */
function isName(value, refused) {
  if (typeof value !== "string" || !NAME.test(value) || refused.test(value)) return false;
  return Buffer.byteLength(value) <= 100;
}

const isField = (value) => value !== "id" && isName(value, NO_FIELD);

function refuse(detail) {
  throw new ConfigError(null, { operation: "edit", detail });
}

function tooLate() {
  return new RequestTimeout(null, { operation: "edit", detail: "nothing was saved" });
}

/** Is it a plain object? Another one, such as a Map, would look like an object without fields. */
function isPlain(value) {
  if (value === null || typeof value !== "object") return false;
  const parent = Object.getPrototypeOf(value);
  return parent === null || Object.getPrototypeOf(parent) === null;
}

/** The steps of one call. The client sends the requests. */
export class Edit {
  #collection;
  #id;
  #fields;
  #change;
  #reason;
  #controller = new AbortController();
  #release = null;
  #start = clocks.now();
  #time;
  #runs = 0;

  constructor({ collection, id, fields, change }, { reason, timeout, signal }, limits) {
    this.#time = timeout === undefined ? limits.timeout : checkTime(timeout);
    const outer = checkSignal(signal);
    if (!isName(collection, NO_COLLECTION)) refuse("edit cannot use this name of a collection");
    if (!Array.isArray(fields) || !fields.length) {
      refuse("fields must be a list with at least one name");
    }
    // A copy, because the caller can change the list while the client waits.
    this.#fields = Array.from(fields);
    if (!this.#fields.every(isField)) refuse("fields has a name that edit cannot use");
    if (new Set(this.#fields).size !== this.#fields.length) {
      refuse("fields has the same name two times");
    }
    if (typeof change !== "function") refuse("change must be a function");
    this.#collection = collection;
    this.#id = requests.whole("edit", id, "id");
    this.#change = change;
    this.#reason = reason;
    // All requests and pauses use the signal of this object, and not the one of the caller.
    if (outer) this.#release = follow(outer, () => this.#controller.abort(new RequestAborted()));
  }

  /** Comes when `edit` is over. */
  stop() {
    this.#release?.();
  }

  /** The time and the signal for the next request. */
  get limits() {
    const here = clocks.now();
    const steady = here.steady - this.#start.steady;
    // Both clocks count, because a computer that slept must not send an old write.
    const timeout = this.#time - Math.max(steady, here.wall - this.#start.wall);
    // The shortest time of a request is 1 ms.
    if (!(timeout >= 1)) throw tooLate();
    return { timeout, signal: this.#controller.signal };
  }

  read() {
    // The names were checked. The id is a value, so it goes into the parameters.
    const names = ["id", ...this.#fields].join(", ");
    const text = `${this.#collection} | where id = $id | select ${names}`;
    const query = requests.query(text, { id: this.#id }, { maxRows: 1 });
    return { ...query, operation: "edit", decode: (answer) => this.#decode(answer) };
  }

  #decode(answer) {
    const { columns, types, rows } = decodeResult(answer);
    const names = ["id", ...this.#fields];
    const isSame =
      columns.length === names.length && columns.every((name, at) => name === names[at]);
    if (!isSame || rows.length > 1 || rows.some(([id]) => String(id) !== String(this.#id))) {
      throw new ProtocolError(null, { detail: "the answer has not the fields of one record" });
    }
    const read = { types, row: rows[0], sources: rows.length ? sourcesOf(answer) : null };
    return Object.defineProperty(read, inspect.custom, { value: () => "<hidden>" });
  }

  /** Runs the function. Returns the write, or `null` when there is nothing to write. */
  write({ types, row, sources }) {
    if (!sources) throw new RequestError("record_not_found", { operation: "edit" });
    const values = Object.create(null);
    const expected = Object.create(null);
    this.#fields.forEach((name, place) => {
      // The first value is the id.
      const at = place + 1;
      if (!requests.PARAM_TYPE.test(types[at]) || !JSON.isRawJSON(sources[at])) {
        refuse(`edit cannot compare the field ${name}, because of its type`);
      }
      values[name] = row[at];
      expected[name] = sources[at];
    });
    const change = this.#change;
    const found = change(values);
    if (typeof found?.then === "function") {
      // Without this, a promise that fails later would stop the whole program.
      Promise.resolve(found).catch(() => {});
      refuse("change must be a usual function and not an async one");
    }
    if (found === undefined || found === null) return null;
    if (!isPlain(found)) {
      refuse("change must return an object with the new values, or null");
    }
    const record = copyOf("edit", found);
    const names = Object.keys(record);
    if (!names.length) return null;
    if (!names.every((name) => this.#fields.includes(name))) {
      // The name stays out of the text, because the function can make it from a value.
      refuse("change returned a field that is not in fields");
    }
    const update = { op: "update", collection: this.#collection, id: this.#id, expected, record };
    return requests.write([update], { reason: this.#reason }, "edit");
  }

  /** Waits until the next run, or throws when there is none. */
  async wait(error) {
    this.#runs += 1;
    if (this.#runs >= MAX_RUNS) throw error;
    // Programs that met one time would else meet again.
    const time = Math.random() * 10 * 2 ** this.#runs;
    if (time >= this.limits.timeout) throw tooLate();
    try {
      await sleep(this.#controller.signal, time);
    } catch {
      throw new RequestAborted(null, { operation: "edit" });
    }
  }
}
