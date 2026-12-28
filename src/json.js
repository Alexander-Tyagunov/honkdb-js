// JSON in both directions, without the loss of a digit and without a silent change of a value.

import { ConfigError, ProtocolError, tooLarge } from "./errors.js";
import { Ref } from "./ref.js";

// The most that HonkDB sends: a JSON value can have 127 levels, and 4 more are around it.
export const MAX_DEPTH = 131;
const MAX_REQUEST = 4 << 20;
// The depth of a change in a request: the body is 0, and the list of the changes is 1.
const CHANGE = 2;
// A place in an answer that is not longer than this says if a value has the type json.
const PLACE = 5;
const [QUOTE, ESCAPE, COMMA, OPEN_LIST, CLOSE_LIST, OPEN_OBJECT, CLOSE_OBJECT] =
  Buffer.from('"\\,[]{}');
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Returns the name with its quotes at this place, or `null` when it is not valid. */
function nameOf(data, start, end, hasEscape) {
  const text = data.toString("utf8", start, end);
  if (!hasEscape) return text.slice(1, -1);
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Looks at JSON before `JSON.parse` does, and returns the name of a problem or `null`. The depth
 * has a limit, and very small values need far more memory than their text, so their number has one
 * too. Each list and object counts as four values.
 *
 * `JSON.parse` keeps the last of two equal names without a word. So this function adds the place of
 * each object with a repeated name to `repeats`: the names and positions that lead to the object,
 * but only the first five.
 */
export function problemOf(data, maxValues, repeats = []) {
  const open = new Uint8Array(MAX_DEPTH);
  // For each level: the names so far, or `null` for a list, and the name or position of now.
  const names = Array(MAX_DEPTH).fill(null);
  const now = Array(MAX_DEPTH).fill(0);
  const maxContainers = Math.max(Math.floor(maxValues / 4), 1);
  let depth = 0;
  let commas = 0;
  let containers = 0;
  let isName = false;
  for (let at = 0; at < data.length; at += 1) {
    const byte = data[at];
    if (byte === QUOTE) {
      const start = at;
      let hasEscape = false;
      at += 1;
      // Most bytes of an answer are in texts, so this loop does as little as possible.
      while (at < data.length && data[at] !== QUOTE) {
        if (data[at] === ESCAPE) {
          at += 1;
          hasEscape = true;
        }
        at += 1;
      }
      if (at >= data.length) return "form";
      if (isName) {
        isName = false;
        const name = nameOf(data, start, at + 1, hasEscape);
        if (name === null) return "form";
        now[depth - 1] = name;
        if (names[depth - 1].has(name)) repeats.push(now.slice(0, Math.min(depth - 1, PLACE)));
        else names[depth - 1].add(name);
      }
    } else if (byte === COMMA) {
      commas += 1;
      if (commas >= maxValues) return "values";
      if (depth === 0) return "form";
      isName = names[depth - 1] !== null;
      if (!isName) now[depth - 1] += 1;
    } else if (byte === OPEN_LIST || byte === OPEN_OBJECT) {
      if (depth === MAX_DEPTH) return "depth";
      containers += 1;
      if (containers > maxContainers) return "containers";
      isName = byte === OPEN_OBJECT;
      open[depth] = isName ? CLOSE_OBJECT : CLOSE_LIST;
      names[depth] = isName ? new Set() : null;
      now[depth] = 0;
      depth += 1;
    } else if (byte === CLOSE_LIST || byte === CLOSE_OBJECT) {
      if (depth === 0) return "form";
      depth -= 1;
      isName = false;
      names[depth] = null;
      if (open[depth] !== byte) return "form";
    }
  }
  return depth === 0 ? null : "form";
}

/**
 * Reads JSON. Whole numbers and amounts are texts in an answer, so no digit is lost here. A name
 * can be in an object only once, except where `isFree(value, place)` is true.
 */
export function readJson(data, maxValues, isFree = () => false) {
  const repeats = [];
  const problem = problemOf(data, maxValues, repeats);
  if (problem === "values") {
    const advice = "Ask for fewer rows, fields or entries, or give the client a larger maxValues";
    throw tooLarge("values", maxValues, advice);
  }
  if (problem === "containers") {
    const advice = "Ask for fewer rows or entries, or give the client a larger maxValues";
    throw tooLarge("lists and objects", Math.max(Math.floor(maxValues / 4), 1), advice);
  }
  if (problem === "depth") {
    const detail = `the answer has more than ${MAX_DEPTH} levels of lists and objects`;
    throw new ProtocolError(null, { detail });
  }
  let value;
  try {
    if (problem === null) value = JSON.parse(utf8.decode(data));
  } catch {
    // The error of the parser shows a part of the text, so it goes away here.
  }
  if (value === undefined) {
    throw new ProtocolError(null, { detail: "the answer is not valid JSON" });
  }
  if (!repeats.every((place) => isFree(value, place))) {
    throw new ProtocolError("repeated_name", { detail: "an object has the same name two times" });
  }
  return value;
}

/**
 * Reads JSON that `readJson` accepted, and keeps the text of each value that is not a list or an
 * object. `writeJson` writes such a value again without a change.
 */
export function readSources(data) {
  const keep = (_, value, { source }) => (source === undefined ? value : JSON.rawJSON(source));
  return JSON.parse(utf8.decode(data), keep);
}

/**
 * Copies a value of `JSON.parse`. The objects of the copy have no prototype, so a name from the
 * data such as `constructor` never meets a function of JavaScript.
 */
export function plainValue(value) {
  if (Array.isArray(value)) return value.map(plainValue);
  if (value === null || typeof value !== "object") return value;
  const plain = Object.create(null);
  for (const name of Object.keys(value)) plain[name] = plainValue(value[name]);
  return plain;
}

// HonkDB has no longer number, and a very long one needs much time.
const WHOLE = /^-?[0-9]{1,1000}$/;

/** Is there a number that is too large, or a whole one that has perhaps lost digits? */
function hasLongNumber(value) {
  if (typeof value === "number") {
    return !Number.isSafeInteger(value) && (Number.isInteger(value) || !Number.isFinite(value));
  }
  return value !== null && typeof value === "object" && Object.values(value).some(hasLongNumber);
}

/** As `plainValue`, for a copy of `readSources`. A long whole number is a `bigint`. */
function exactValue(value) {
  if (JSON.isRawJSON(value)) {
    const text = value.rawJSON;
    const read = JSON.parse(text);
    if (!hasLongNumber(read)) return read;
    if (WHOLE.test(text)) return BigInt(text);
    if (Number.isFinite(read)) return read;
    // JavaScript would read 1e999 as `Infinity`.
    throw new ProtocolError(null, { detail: "the answer has a number that is too large" });
  }
  if (Array.isArray(value)) return value.map(exactValue);
  const plain = Object.create(null);
  for (const name of Object.keys(value)) plain[name] = exactValue(value[name]);
  return plain;
}

/**
 * As `plainValue`, for a value of an answer with JSON numbers. A whole number that a `number`
 * would change is a `bigint` with all digits. `sources` gives the same value of `readSources`,
 * and runs only for such a number, because it reads the complete answer again.
 */
export function plainWithNumbers(value, sources) {
  return hasLongNumber(value) ? exactValue(sources()) : plainValue(value);
}

/** Is it a plain object? Another one, such as a Map, would look like an object without members. */
export function isPlain(value) {
  if (value === null || typeof value !== "object") return false;
  const parent = Object.getPrototypeOf(value);
  return parent === null || Object.getPrototypeOf(parent) === null;
}

/**
 * Returns a copy with only values that JSON has, or throws. `nullable` finds a member of a
 * change. There, `undefined` becomes `null`, so that a later check can name the change.
 */
function forJson(value, depth, nullable) {
  switch (typeof value) {
    case "string":
      if (value.isWellFormed()) return value;
      break;
    case "number":
      // `JSON.stringify` would write `null` for these without a word.
      if (Number.isFinite(value)) return value;
      break;
    case "boolean":
      return value;
    case "bigint":
      return JSON.rawJSON(String(value));
    case "object": {
      // The text of a value of an answer. JavaScript makes it only from valid JSON.
      if (value === null || JSON.isRawJSON(value)) return value;
      if (depth > MAX_DEPTH) break;
      if (Array.isArray(value)) {
        return Array.from(value, (part) => forJson(part, depth + 1, nullable));
      }
      // An invalid date throws here.
      if (value instanceof Date) return Date.prototype.toISOString.call(value);
      const parent = Object.getPrototypeOf(value);
      if (value instanceof Ref) return { ref: value.label };
      // Other objects, such as a Map, would become `{}`.
      if (parent !== null && Object.getPrototypeOf(parent) !== null) break;
      const copy = Object.create(null);
      for (const name of Object.keys(value)) {
        if (!name.isWellFormed()) throw new TypeError();
        const part = value[name];
        const isNull = part === undefined && depth === CHANGE && nullable(name, value);
        copy[name] = isNull ? null : forJson(part, depth + 1, nullable);
      }
      return copy;
    }
  }
  throw new TypeError();
}

/**
 * Copies a value of the caller, and reads each part of it one time. A getter could give another
 * value the second time, so the checks and the request must both use this copy.
 */
export function copyOf(operation, value, depth = 0, nullable = () => false) {
  let copy;
  try {
    copy = forJson(value, depth, nullable);
  } catch {
    // An error of a getter could show a value, so it goes away here.
  }
  if (copy === undefined) {
    throw new ConfigError(null, {
      operation,
      detail:
        "a value has no form in JSON. Use text, finite numbers, bigint, true, false, null, Date, " +
        "lists and plain objects, but not undefined",
    });
  }
  return copy;
}

/** Writes the body of a request. */
export function writeJson(operation, body) {
  return writeCopy(operation, copyOf(operation, body));
}

/** Writes a body that has only values of `copyOf`. */
export function writeCopy(operation, copy, what = "a request") {
  const data = Buffer.from(JSON.stringify(copy), "utf8");
  if (data.length > MAX_REQUEST) {
    throw new ConfigError("too_large", { operation, detail: `${what} can have 4 MiB` });
  }
  return data;
}
