// JSON in both directions, without the loss of a digit and without a silent change of a value.

import { ConfigError, ProtocolError } from "./errors.js";

export const MAX_DEPTH = 128;
export const MAX_REQUEST = 4 << 20;
const [QUOTE, ESCAPE, COMMA, OPEN_LIST, CLOSE_LIST, OPEN_OBJECT, CLOSE_OBJECT] =
  Buffer.from('"\\,[]{}');
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * Looks at JSON before `JSON.parse` does, and returns the code of an error or `null`. The depth has
 * a limit, and very small values need far more memory than their text, so their number has one too.
 * Each list and object counts as four values.
 */
export function problemOf(data, maxValues) {
  const open = new Uint8Array(MAX_DEPTH);
  const maxContainers = Math.max(Math.floor(maxValues / 4), 1);
  let depth = 0;
  let commas = 0;
  let containers = 0;
  let isText = false;
  for (let at = 0; at < data.length; at += 1) {
    const byte = data[at];
    if (isText) {
      if (byte === ESCAPE) at += 1;
      else if (byte === QUOTE) isText = false;
    } else if (byte === QUOTE) {
      isText = true;
    } else if (byte === COMMA) {
      commas += 1;
      if (commas >= maxValues) return "too_many_values";
    } else if (byte === OPEN_LIST || byte === OPEN_OBJECT) {
      if (depth === MAX_DEPTH) return "invalid_answer";
      containers += 1;
      if (containers > maxContainers) return "too_many_values";
      open[depth] = byte === OPEN_LIST ? CLOSE_LIST : CLOSE_OBJECT;
      depth += 1;
    } else if (byte === CLOSE_LIST || byte === CLOSE_OBJECT) {
      if (depth === 0) return "invalid_answer";
      depth -= 1;
      if (open[depth] !== byte) return "invalid_answer";
    }
  }
  return depth === 0 && !isText ? null : "invalid_answer";
}

/** Reads JSON. Whole numbers and amounts are texts in an answer, so no digit is lost here. */
export function readJson(data, maxValues) {
  const problem = problemOf(data, maxValues);
  if (problem === "too_many_values") {
    throw new ProtocolError(problem, {
      detail:
        `the answer has more than ${maxValues} values. Use a smaller maxRows, select fewer ` +
        "columns, or give the client a larger maxValues",
    });
  }
  try {
    if (problem === null) return JSON.parse(utf8.decode(data));
  } catch {
    // The error of the parser shows a part of the text, so it goes away here.
  }
  throw new ProtocolError(null, { detail: "the answer is not valid JSON" });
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

/** Returns a copy with only values that JSON has, or throws. */
function forJson(value, depth) {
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
      if (value === null) return value;
      if (depth > MAX_DEPTH) break;
      if (Array.isArray(value)) return Array.from(value, (part) => forJson(part, depth + 1));
      // An invalid date throws here.
      if (value instanceof Date) return value.toISOString();
      const parent = Object.getPrototypeOf(value);
      // Other objects, such as a Map, would become `{}`.
      if (parent !== null && Object.getPrototypeOf(parent) !== null) break;
      const copy = Object.create(null);
      for (const name of Object.keys(value)) {
        if (!name.isWellFormed()) throw new TypeError();
        copy[name] = forJson(value[name], depth + 1);
      }
      return copy;
    }
  }
  throw new TypeError();
}

/** Writes the body of a request. */
export function writeJson(operation, body) {
  let data = null;
  try {
    data = Buffer.from(JSON.stringify(forJson(body, 0)), "utf8");
  } catch {
    // An error of a getter could show a value, so it goes away here.
  }
  if (!data) {
    throw new ConfigError(null, {
      operation,
      detail:
        "a value has no form in JSON. Use text, finite numbers, bigint, true, false, null, Date, " +
        "lists and plain objects, but not undefined",
    });
  }
  if (data.length > MAX_REQUEST) {
    throw new ConfigError("too_large", { operation, detail: "a request can have 4 MiB" });
  }
  return data;
}
