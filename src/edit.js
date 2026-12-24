// One change of a record that no other program can overwrite: read, run a function, write.

import { inspect } from "node:util";

import { decodeResult, sourcesOf } from "./decode.js";
import {
  ConfigError,
  ProtocolError,
  RequestAborted,
  RequestError,
  RequestTimeout,
} from "./errors.js";
import * as requests from "./requests.js";
import { checkSignal, checkTime } from "./settings.js";
import { sleep } from "./wait.js";

const MAX_RUNS = 5;
const NAME = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;
// LobsterQuery gives these words a meaning, also in capital letters.
const RESERVED = new Set("id and or not in contains starts_with true false null desc".split(" "));

/** Can this be the name of a collection or a field? Such a name cannot change a query. */
function isName(value) {
  if (typeof value !== "string" || !NAME.test(value) || RESERVED.has(value.toLowerCase())) {
    return false;
  }
  return Buffer.byteLength(value) <= 100;
}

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
  #signal;
  #end;
  #runs = 0;

  constructor({ collection, id, fields, change }, { reason, timeout, signal }, usual) {
    this.#end = performance.now() + (timeout === undefined ? usual : checkTime(timeout));
    this.#signal = checkSignal(signal);
    if (!isName(collection)) refuse("this is not the name of a collection");
    if (!Array.isArray(fields) || !fields.length) {
      refuse("fields must be a list with at least one name");
    }
    // A copy, because the caller can change the list while the client waits.
    this.#fields = Array.from(fields);
    if (!this.#fields.every(isName)) {
      refuse("fields has a text that is not the name of a field, or it has id");
    }
    if (new Set(this.#fields).size !== this.#fields.length) {
      refuse("fields has the same name two times");
    }
    if (typeof change !== "function") refuse("change must be a function");
    this.#collection = collection;
    this.#id = requests.whole("edit", id, "id");
    this.#change = change;
    this.#reason = reason;
  }

  /** The time and the signal for the next request. */
  get limits() {
    const timeout = this.#end - performance.now();
    // The shortest time of a request is 1 ms.
    if (timeout < 1) throw tooLate();
    return { timeout, signal: this.#signal };
  }

  read() {
    // The names were checked. The id is a value, so it goes into the parameters.
    const text = `${this.#collection} | where id = $id | select ${this.#fields.join(", ")}`;
    const query = requests.query(text, { id: this.#id }, { maxRows: 1 });
    return { ...query, operation: "edit", decode: (answer) => this.#decode(answer) };
  }

  #decode(answer) {
    const { columns, types, rows } = decodeResult(answer);
    const isSame = columns.length === this.#fields.length;
    if (!isSame || !columns.every((name, at) => name === this.#fields[at]) || rows.length > 1) {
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
    this.#fields.forEach((name, at) => {
      if (!requests.PARAM_TYPE.test(types[at]) || !JSON.isRawJSON(sources[at])) {
        refuse(`edit cannot compare the field ${name}, because of its type`);
      }
      values[name] = row[at];
      expected[name] = sources[at];
    });
    const change = this.#change;
    const record = change(values);
    if (typeof record?.then === "function") {
      // Without this, a promise that fails later would stop the whole program.
      Promise.resolve(record).catch(() => {});
      refuse("change must be a usual function and not an async one");
    }
    if (record === undefined || record === null) return null;
    if (!isPlain(record)) {
      refuse("change must return an object with the new values, or null");
    }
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
      await sleep(this.#signal ?? new AbortController().signal, time);
    } catch {
      // The reason of the caller stays out of the error, because it can be any value.
      throw new RequestAborted(null, { operation: "edit" });
    }
  }
}
