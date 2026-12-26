// Reads the answer to an export: one line after the other, and never all of them at once.

import { inspect } from "node:util";

import { Answer } from "./connection.js";
import { columnsOf, converterOf, errorOf, isObject, own, requestIdOf } from "./decode.js";
import { ConfigError, ProtocolError, ServerError, tooLarge } from "./errors.js";
import { readJson } from "./json.js";
import { follow } from "./wait.js";

// The server ends an export after 10 minutes.
export const EXPORT_TIME = 660_000;
// The server stops at 8 MiB for a row.
export const MAX_LINE = 9 << 20;
const [LINE_FEED, LIST, OBJECT] = Buffer.from("\n[{");

function wrong(detail) {
  return new ProtocolError(null, { detail });
}

/** Has only the lines that nobody took yet. It gets new bytes only without a complete line. */
export class ExportAnswer extends Answer {
  isDone = false;
  #data = Buffer.alloc(0);
  // The bytes that nobody took are between these two places.
  #start = 0;
  #end = 0;
  // The place of the first line feed.
  #feed = -1;

  /** Can the caller go on? */
  get isReady() {
    return this.#feed >= 0 || this.isDone;
  }

  get isEmpty() {
    return this.#start === this.#end;
  }

  /** The rows have no limit together, but an error has the usual one. */
  isTooLong(size) {
    return this.status !== 200 && super.isTooLong(size);
  }

  add(part) {
    if (this.status !== 200) {
      super.add(part);
      return;
    }
    const from = this.#makeRoom(part.length);
    part.copy(this.#data, from);
    this.#end += part.length;
    if (this.#feed < 0) {
      this.#findFeed(from);
      if ((this.#feed < 0 ? this.#end : this.#feed) - this.#start > MAX_LINE) {
        throw tooLarge("bytes in one line", MAX_LINE, "Ask for fewer fields");
      }
    }
  }

  /** Returns the place for so many more bytes. */
  #makeRoom(more) {
    const size = this.#end - this.#start;
    if (this.#end + more > this.#data.length) {
      // One buffer that grows, because a list of very small parts needs far more memory.
      const isSmall = size + more > this.#data.length / 2;
      const room = isSmall ? Math.max((size + more) * 2, 4096) : this.#data.length;
      const data = Buffer.allocUnsafeSlow(room);
      this.#data.copy(data, 0, this.#start, this.#end);
      this.#data = data;
      if (this.#feed >= 0) this.#feed -= this.#start;
      this.#start = 0;
      this.#end = size;
    }
    return this.#end;
  }

  #findFeed(from) {
    this.#feed = this.#data.subarray(0, this.#end).indexOf(LINE_FEED, from);
  }

  /** Returns the next complete line without its line feed, or `null`. The next `add` ends it. */
  take() {
    if (this.#feed < 0) return null;
    const line = this.#data.subarray(this.#start, this.#feed);
    this.#start = this.#feed + 1;
    this.#findFeed(this.#start);
    return line;
  }
}

/** The rows of an export. They are complete only when `isComplete` is `true`. */
class Rows {
  isComplete = false;
  #answer;
  #count = 0;
  #hasEnd = false;
  #converters;

  constructor(answer) {
    this.#answer = answer;
    const type = (answer.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const line = answer.take();
    if (type !== "application/x-ndjson" || line === null) {
      throw wrong("the answer is not an export");
    }
    const { columns, types } = columnsOf(this.#object(line));
    this.columns = Object.freeze(columns);
    this.types = Object.freeze(types);
    this.#converters = types.map(converterOf);
  }

  /** Returns the next row, or `null` at the end or when more bytes must come first. */
  take() {
    const answer = this.#answer;
    for (let line = answer.take(); line !== null; line = answer.take()) {
      if (this.#hasEnd) throw wrong("the export has a line after its end");
      if (line[0] === LIST) {
        this.#count += 1;
        return this.#row(line);
      }
      const end = this.#object(line);
      if (own(end, "end") !== true || !Number.isSafeInteger(own(end, "rows"))) {
        throw wrong("a line of the export is not a row and not the end");
      }
      if (end.rows !== this.#count) {
        throw wrong("the export has not as many rows as its end says");
      }
      this.#hasEnd = true;
    }
    if (answer.isDone) {
      if (!this.#hasEnd || !answer.isEmpty) {
        throw wrong("the export has no end, so rows can be missing");
      }
      this.isComplete = true;
    }
    return null;
  }

  #row(line) {
    // A value of the type json is as the user wrote it.
    const isJson = (_, [at]) => this.types[at] === "json";
    const row = readJson(line, this.#answer.maxValues, isJson);
    if (!Array.isArray(row) || row.length !== this.columns.length) {
      throw wrong("a row does not fit the columns");
    }
    return row.map((value, at) => (value === null ? null : this.#converters[at](value)));
  }

  #object(line) {
    const body = line[0] === OBJECT ? readJson(line, this.#answer.maxValues) : null;
    if (!isObject(body)) throw wrong("a line of the export is not valid");
    if (Object.hasOwn(body, "error")) {
      // The status was sent long before, so this line is the only sign of the error.
      const { code, message } = errorOf(body);
      const requestId = requestIdOf(this.#answer);
      throw new ServerError(code, { requestId, server: message });
    }
    return body;
  }
}

export const decodeExport = (answer) => new Rows(answer);

/** The rows of an export, for one loop. `console.log` does not show them. */
export class Export {
  #call;
  #rows;
  #release;
  #hasBegun = false;
  #isClosed = false;

  constructor(call, rows) {
    this.#call = call;
    this.#rows = rows;
    this.columns = rows.columns;
    this.types = rows.types;
    // The connection must also close when the program does not ask for a row.
    this.#release = follow(call.signal, () => call.kept.stop());
    Object.freeze(this);
  }

  [Symbol.asyncIterator]() {
    this.#begin();
    return this.#read((row) => row);
  }

  /** Gives each row as an object with the names of the columns, and without a prototype. */
  records() {
    const { columns } = this;
    if (new Set(columns).size !== columns.length) {
      // An object would lose one of the values.
      throw new ProtocolError("duplicate_columns", { operation: "export" });
    }
    this.#begin();
    return this.#read((row) => {
      const record = Object.create(null);
      for (let at = 0; at < row.length; at += 1) record[columns[at]] = row[at];
      return record;
    });
  }

  /** Closes the connection. The other rows do not come any more. */
  async close() {
    this.#stop();
  }

  [Symbol.asyncDispose]() {
    return this.close();
  }

  [inspect.custom]() {
    return `Export { ${this.columns.length} columns }`;
  }

  #begin() {
    if (this.#hasBegun) {
      // An empty loop would look like an empty collection.
      const detail = "the rows come only one time. For another loop, start another export";
      throw new ConfigError("already_read", { operation: "export", detail });
    }
    this.#hasBegun = true;
  }

  #stop() {
    this.#isClosed = true;
    this.#release();
    this.#call.kept.stop();
    this.#call.stop();
  }

  async *#read(shape) {
    try {
      for (let row = await this.#next(); row !== null; row = await this.#next()) yield shape(row);
    } finally {
      this.#stop();
    }
  }

  /** Returns the next row, or `null` at the normal end. */
  async #next() {
    const { signal, kept } = this.#call;
    try {
      for (;;) {
        if (this.#isClosed) throw new ConfigError("export_closed");
        if (signal.aborted) throw signal.reason;
        // The timer comes late when the program did other work in between.
        this.#call.checkTime();
        const row = this.#rows.take();
        if (row !== null || this.#rows.isComplete) return row;
        await kept.more(signal);
      }
    } catch (error) {
      // `close` breaks the connection, also while this waits for it.
      if (this.#isClosed) throw this.#call.known(new ConfigError("export_closed"));
      // There is no other attempt. A second export would show another moment.
      throw this.#call.known(error);
    }
  }
}
