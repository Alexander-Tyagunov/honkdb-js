// Makes values from the bytes of an answer. It believes nothing that the server sends.

import { inspect } from "node:util";

import { LobsterError, ProtocolError, ServerMessage } from "./errors.js";
import { plainValue, readJson, readSources } from "./json.js";

const MAX_INT = (1n << 63n) - 1n;
const INT = /^-?[0-9]{1,19}$/;
const ID = /^(?:0|[1-9][0-9]{0,18})$/;
const DECIMAL = /^-?[0-9]{1,40}(?:\.[0-9]{1,40})?$/;
// The server cuts long values in its errors, so an error of LobsterDB is much shorter. The client
// reads an error more than one time.
const MAX_ERROR = 256 << 10;
const STATES = ["before", "after", "record"];
const CODE = /^[a-z][a-z0-9_]{0,63}$/;

function invalid(detail, operation = null) {
  return new ProtocolError(null, { operation, detail });
}

/** Hides the named fields from `console.log` and similar tools. */
function hide(value, ...names) {
  Object.defineProperty(value, inspect.custom, {
    value() {
      const shown = { ...value };
      for (const name of names) if (shown[name] !== null) shown[name] = "<hidden>";
      return shown;
    },
  });
  return Object.freeze(value);
}

const isText = (value) => typeof value === "string";
const isFlag = (value) => typeof value === "boolean";
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** Reads the object of an answer. `isFree` finds the values of the user, see `readJson`. */
function readObject(answer, isFree) {
  const kind = (answer.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const isShort = answer.status === 200 || answer.body.length <= MAX_ERROR;
  const isJson = kind === "application/json" && isShort;
  const value = isJson ? readJson(answer.body, answer.maxValues, isFree) : null;
  if (!isObject(value)) throw invalid("the answer is not a JSON object");
  return value;
}

/** Reads a field. `hasOwn` keeps names such as `constructor` out. */
function field(source, name, isValid, fallback) {
  const value = Object.hasOwn(source, name) ? source[name] : fallback;
  if (!isValid(value)) throw invalid(`the answer has no valid '${name}'`);
  return value;
}

const own = (source, name) =>
  source !== null && typeof source === "object" && Object.hasOwn(source, name)
    ? source[name]
    : undefined;

// A value of the type json is as the user wrote it, so a name can be there two times. The two
// functions get a place in an answer, and tell if it is in such a value.

function isJsonInRow(body, [list, , column]) {
  return list === "rows" && column !== undefined && own(own(body, "types"), column) === "json";
}

function isJsonInRecord(body, [list, at, state, name], collection) {
  if (!["defaults", "records", "states", "changes"].includes(list)) return false;
  if (!STATES.includes(state) || name === undefined) return false;
  const from = own(own(own(body, list), at), "collection") ?? collection;
  return isText(from) && own(own(own(body, "types"), from), name) === "json";
}

/** Reads a field that can be missing. */
function maybe(source, name, isValid) {
  return field(source, name, (value) => value === null || isValid(value), null);
}

function listOf(source, name, isValid, fallback) {
  return field(source, name, (value) => Array.isArray(value) && value.every(isValid), fallback);
}

// Values with a known type.

/** A whole number is a `number` when it has all digits there, or else a `bigint`. */
function toInt(value) {
  // LobsterDB sends a text. A JSON number has perhaps lost digits already.
  if (isText(value) && INT.test(value)) {
    // A number keeps all digits of such a short text. The 0 makes 0 from -0.
    if (value.length < 16) return Number(value) + 0;
    const number = BigInt(value);
    if (-MAX_INT - 1n <= number && number <= MAX_INT) {
      return Number.isSafeInteger(Number(number)) ? Number(number) : number;
    }
  }
  throw invalid("a value does not fit its type");
}

/** Reads an id as a query gives it. It can be the 0 that the caller sent as a parameter. */
function toLink(value) {
  if (isText(value) && ID.test(value)) return toInt(value);
  throw invalid("a value does not fit its type");
}

/** Reads the id of a record. 0 is never one. */
function toId(value) {
  const id = toLink(value);
  if (id === 0) throw invalid("a value does not fit its type");
  return id;
}

/** An amount stays a text, because a `number` would change 0.1. */
function toDecimal(value) {
  if (isText(value) && DECIMAL.test(value)) return value;
  throw invalid("a value does not fit its type");
}

function toFloat(value) {
  if (Number.isFinite(value)) return value;
  throw invalid("a value does not fit its type");
}

/** The contract has JSON numbers only in the types above, in `json` and in the size of a `file`. */
function toOther(value) {
  // With a new type or without one, the number has perhaps lost digits.
  if (typeof value !== "number") return plainValue(value);
  throw invalid("a value does not fit its type");
}

function converterOf(type) {
  if (type === "int") return toInt;
  if (type.startsWith("link ")) return toLink;
  if (type === "decimal" || type.startsWith("money ")) return toDecimal;
  if (type === "float") return toFloat;
  return type === "json" ? plainValue : toOther;
}

/** The answer to a query. `console.log` does not show its rows. */
export class Result {
  constructor(columns, types, rows, stats) {
    this.columns = Object.freeze(columns);
    this.types = Object.freeze(types);
    this.rows = rows;
    this.stats = Object.freeze(stats);
    Object.freeze(this);
  }

  /** Returns each row as an object with the names of the columns, and without a prototype. */
  records() {
    if (new Set(this.columns).size !== this.columns.length) {
      // An object would lose one of the values.
      throw new ProtocolError("duplicate_columns", { operation: "query" });
    }
    return this.rows.map((row) => {
      const record = Object.create(null);
      for (let at = 0; at < row.length; at += 1) record[this.columns[at]] = row[at];
      return record;
    });
  }

  [inspect.custom]() {
    return { columns: this.columns, types: this.types, rows: "<hidden>", stats: this.stats };
  }
}

export function decodeResult(answer) {
  const body = readObject(answer, isJsonInRow);
  const columns = listOf(body, "columns", isText);
  const types = listOf(body, "types", isText);
  const rows = listOf(body, "rows", Array.isArray);
  if (columns.length !== types.length || rows.some((row) => row.length !== columns.length)) {
    throw invalid("the rows do not fit the columns");
  }
  types.forEach((type, at) => {
    const convert = converterOf(type);
    for (const row of rows) if (row[at] !== null) row[at] = convert(row[at]);
  });
  const stats = field(body, "stats", isObject);
  return new Result(columns, types, rows, {
    rows: field(stats, "rows", isCount),
    truncated: field(stats, "truncated", isFlag),
    plan: maybe(stats, "plan", isText),
    scanned: maybe(stats, "scanned", isCount),
    elapsedUs: maybe(stats, "elapsed_us", isCount),
  });
}

/** The first row of an answer that `decodeResult` accepted, with each value as its text. */
export function sourcesOf(answer) {
  return readSources(answer.body).rows[0];
}

// Records, with their types next to them.

function typesOf(body) {
  const isValid = (fields) => isObject(fields) && Object.values(fields).every(isText);
  const areValid = (all) => isObject(all) && Object.values(all).every(isValid);
  const types = field(body, "types", areValid, {});
  return plainValue(types);
}

/**
 * Gives the values in the records their types. A text without a type stays as it is. An entry of
 * the history of one record does not repeat its `collection`.
 */
function typed(entries, types, collection) {
  return entries.map((source) => {
    const entry = plainValue(source);
    if (Object.hasOwn(entry, "id")) entry.id = toId(entry.id);
    const name = entry.collection ?? collection;
    const fields = (isText(name) && types[name]) || {};
    for (const state of STATES) {
      const values = entry[state];
      // It is also null or "purged".
      if (!isObject(values)) continue;
      for (const key of Object.keys(values)) {
        const type = Object.hasOwn(fields, key) ? fields[key] : "";
        const convert = type.startsWith("link ") ? toId : converterOf(type);
        if (values[key] !== null) values[key] = convert(values[key]);
      }
    }
    return entry;
  });
}

const triggersOf = (body) => listOf(body, "triggers", isObject, []).map(plainValue);

/** Reads for how many milliseconds the server knows the key of a write, or `null`. */
export function decodeKeyTime(answer) {
  const { idempotency = null } = readObject(answer);
  if (idempotency === null) return null;
  const seconds = isObject(idempotency) ? (idempotency.seconds ?? null) : 0;
  if (seconds === null) return null;
  if (!Number.isSafeInteger(seconds) || seconds < 1) {
    throw new ProtocolError(null, { detail: "the answer has no valid 'idempotency'" });
  }
  return seconds * 1000;
}

export function decodeWrite(answer) {
  const body = readObject(answer, isJsonInRecord);
  field(body, "committed", (value) => value === true);
  const types = typesOf(body);
  // Only a repeated answer has a 0, for a record whose id the server does not give any more.
  const isReplayed = answer.headers.get("lobster-replayed") === "yes";
  const readId = (id) => (isReplayed && id === "0" ? null : toId(id));
  const written = {
    insertedIds: listOf(body, "inserted_ids", () => true).map(readId),
    change: maybe(body, "change", isCount),
    types,
    defaults: typed(listOf(body, "defaults", isObject, []), types),
    defaultsComplete: field(body, "defaults_complete", isFlag, true),
    triggers: triggersOf(body),
    replayed: isReplayed,
  };
  return hide(written, "defaults", "triggers");
}

export function decodeDryRun(answer) {
  const body = readObject(answer, isJsonInRecord);
  field(body, "dry_run", (value) => value === true);
  field(body, "committed", (value) => value === false);
  const types = typesOf(body);
  const tried = {
    types,
    records: typed(listOf(body, "records", isObject), types),
    more: field(body, "more", isCount),
    triggers: triggersOf(body),
  };
  return hide(tried, "records", "triggers");
}

export function decodeHistory(answer, collection) {
  const body = readObject(answer, (all, place) => isJsonInRecord(all, place, collection));
  const name = Object.hasOwn(body, "states") ? "states" : "changes";
  const types = typesOf(body);
  const entries = typed(listOf(body, name, isObject), types, collection);
  return hide({ types, entries, more: field(body, "more", isCount) }, "entries");
}

/** Returns `before` for the next page of the log. */
export function nextPage(entries, before) {
  const last = entries.at(-1).change;
  if (!isCount(last) || (before !== undefined && last >= before)) {
    // Without this check, a wrong server could keep the loop running for ever.
    throw invalid("the changes are not in their order", "history");
  }
  return last;
}

export function decodeUpload(answer) {
  const body = readObject(answer);
  field(body, "committed", (value) => value === true);
  return maybe(body, "change", isCount);
}

export function decodeDownload(answer) {
  const header = answer.headers.get("content-disposition") ?? "";
  const coded = /^attachment; filename\*=UTF-8''((?:[A-Za-z0-9._-]|%[0-9A-F]{2})+)$/.exec(header);
  if (!coded) throw invalid("the answer is not a file of LobsterDB");
  const raw = coded[1].replace(/%(..)/g, (_, code) =>
    String.fromCharCode(Number.parseInt(code, 16)),
  );
  // A copy in its own memory. Small buffers of Node.js share theirs, and `content.buffer` would
  // show bytes of other data.
  const content = Buffer.from(new Uint8Array(answer.body).buffer);
  const name = Buffer.from(raw, "latin1").toString("utf8");
  return { name, size: content.length, content };
}

/** Hides the name and the bytes of a file. */
export function asDownload({ name, size, content }) {
  return hide({ name, size, content }, "name", "content");
}

export function decodeText(answer) {
  return answer.body.toString("utf8");
}

export function decodeBackup(answer) {
  const body = readObject(answer);
  return Object.freeze({
    file: field(body, "file", isText),
    records: field(body, "records", isCount),
  });
}

/**
 * Returns the code and the message, or two times `null` when another program answered. An answer
 * with a repeated name can say two things, so it is an error.
 */
export function readServerError(answer) {
  try {
    const error = field(readObject(answer), "error", isObject);
    const message = field(error, "message", isText);
    const get = (name) => (Object.hasOwn(error, name) ? error[name] : null);
    const names = ["code", "hint", "position", "start", "end"];
    const [code, hint, position, start, end] = names.map(get);
    const hasPlace = isCount(start) && isCount(end) && start <= end;
    return {
      // The text of an error has the code, so it must not be a way for other text.
      code: isText(code) && CODE.test(code) ? code : null,
      message: new ServerMessage(
        message,
        isText(hint) ? hint : null,
        isCount(position) ? position : null,
        hasPlace ? start : null,
        hasPlace ? end : null,
      ),
    };
  } catch (error) {
    if (!(error instanceof LobsterError) || error.code === "repeated_name") throw error;
    return { code: null, message: null };
  }
}

export function requestIdOf(answer) {
  const value = answer.headers.get("lobster-request-id") ?? "";
  return /^[0-9a-f]{32}$/.test(value) ? value : null;
}
