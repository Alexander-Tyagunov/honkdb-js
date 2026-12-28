// Makes the request of each operation, and checks all that the caller gave.

import * as decode from "./decode.js";
import { ConfigError } from "./errors.js";
import { EXPORT_TIME, decodeExport } from "./export.js";
import { copyOf, isPlain, writeCopy, writeJson } from "./json.js";

const MAX_FILE = 25 << 20;
// No server takes more. It can have a smaller limit.
const MAX_LOAD = 256 << 20;
// The server stops at 16 MiB. The rest is for the end of the answer.
const MAX_ANSWER = 17 << 20;
const MAX_ID = (1n << 63n) - 1n;
const ID = /^(?:0|[1-9][0-9]{0,18})$/;
const HASH = /^[0-9a-f]{64}$/;
const NAME = /^[\p{L}\p{N}_]{1,255}$/u;
const MEDIA_TYPE =
  /^[A-Za-z0-9!#$&^_.+-]{1,127}\/[A-Za-z0-9!#$&^_.+-]{1,127}(?:; ?charset=[A-Za-z0-9-]{1,40})?$/;
export const PARAM_TYPE =
  /^(?:string|int|float|decimal|bool|date|timestamp|appointment|choice|money [A-Z]{3}|link .+)$/;
const LINE_FEED = Buffer.from("\n");
const CONTROL = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;

function request(operation, method, path, decodeAnswer, more = {}) {
  return {
    operation,
    method,
    path,
    decode: decodeAnswer,
    body: null,
    contentType: "application/json",
    fileName: null,
    // The hash of the file that the field must have now.
    expectedFile: null,
    changesData: false,
    hasToken: true,
    canRetry: true,
    // The server can know the write again by a key.
    takesKey: false,
    // A look at the server. It must show a stopped or a busy server at once.
    isLook: false,
    isFile: false,
    // The program takes the rows one after the other, while the answer arrives.
    isExport: false,
    // The usual time limit, when it is another one than that of the client.
    time: undefined,
    maxAnswer: MAX_ANSWER,
    ...more,
  };
}

/** Returns the names and the values of the headers in one list, as node:http takes them. */
export function headersOf(sent, authority, secret, check, more) {
  const { body, contentType, fileName, expectedFile, hasToken } = sent;
  const headers = ["Host", authority, "User-Agent", "honkdb-javascript"];
  headers.push("Accept-Encoding", "identity", "Honk-Request-Check", check);
  if (body) headers.push("Content-Type", contentType, "Content-Length", String(body.length));
  if (fileName !== null) headers.push("Honk-File-Name", fileName);
  if (expectedFile !== null) headers.push("Honk-File-Expected", expectedFile);
  if (hasToken) headers.push("Authorization", secret());
  headers.push(...more);
  return headers;
}

/** For `expected` of an upload: the field must have no file. */
export const NO_FILE = Symbol("NO_FILE");

const ONCE = { changesData: true, canRetry: false };

function refuse(operation, detail) {
  throw new ConfigError(null, { operation, detail });
}

/** A value for a name with a `$` in a query, with its type. */
export class Param {
  // A private field, because a log shows all others.
  #value;

  constructor(type, value) {
    if (typeof type !== "string" || !PARAM_TYPE.test(type)) {
      refuse(
        "query",
        "the type of a Param is one of an answer, such as 'decimal', 'money EUR' or " +
          "'link customers', but not 'file' or 'json'",
      );
    }
    this.type = type;
    this.#value = value;
    Object.freeze(this);
  }

  get value() {
    return this.#value;
  }
}

/** The meaning of a text as numbers, from a model of the program. */
export class Vector {
  // A private field, because a log shows all others.
  #values;

  constructor(model, values) {
    const isList = [Array, Float32Array, Float64Array].some((kind) => values instanceof kind);
    // The checks and the request use this copy.
    const copy = isList ? Array.from(values) : null;
    if (!isVector({ model, values: copy })) refuse("Vector", WRONG_VECTOR);
    this.model = model;
    this.#values = Object.freeze(copy);
    Object.freeze(this);
  }

  get values() {
    return this.#values;
  }
}

/** Returns the JSON form of one value, or `undefined`. */
function paramOf(value) {
  if (value instanceof Param) {
    const { type, value: inner } = value;
    if (inner === null) return { type, value: null };
    const isWhole = typeof inner === "bigint" || Number.isSafeInteger(inner);
    if (type === "float") return Number.isFinite(inner) ? { type, value: inner } : undefined;
    if (type === "bool") return typeof inner === "boolean" ? { type, value: inner } : undefined;
    if (inner instanceof Date && type === "timestamp") return paramOf(inner);
    // A number with a fraction can already be another one than the caller wrote.
    const isNumeric = type === "int" || type === "decimal" || /^(?:money|link) /.test(type);
    if (type.startsWith("link ") && !isId(inner)) return undefined;
    if (isNumeric && isWhole) return { type, value: String(inner) };
    return typeof inner === "string" ? { type, value: inner } : undefined;
  }
  if (value instanceof Date) {
    return Number.isNaN(Date.prototype.getTime.call(value))
      ? undefined
      : { type: "timestamp", value: Date.prototype.toISOString.call(value) };
  }
  if (typeof value === "number" && !Number.isSafeInteger(value)) {
    // A whole number above 2^53 has perhaps lost digits, so it must be a bigint.
    const isFraction = Number.isFinite(value) && !Number.isInteger(value);
    return isFraction ? { type: "float", value } : undefined;
  }
  return ["string", "number", "bigint", "boolean"].includes(typeof value) || value === null
    ? value
    : undefined;
}

function paramsOf(operation, params) {
  const parent = params !== null && typeof params === "object" ? Object.getPrototypeOf(params) : 0;
  const names = parent === null || parent === Object.prototype ? Object.keys(params) : [""];
  if (!names.every((name) => NAME.test(name))) {
    refuse(operation, "params must be a plain object with the names, without the $");
  }
  const body = Object.create(null);
  for (const name of names) {
    const value = params[name];
    const found = Array.isArray(value) ? Array.from(value, paramOf) : paramOf(value);
    if (found === undefined || (Array.isArray(found) && found.includes(undefined))) {
      // The value stays out of the text. The name is from the program, not from its user.
      refuse(
        operation,
        `the value of $${name} has no type of HonkDB. A number must be finite, a whole number ` +
          "above 2^53 must be a bigint, a link has no sign and no zeros before it, and a list " +
          "has no lists in it",
      );
    }
    body[name] = found;
  }
  return body;
}

function queryOf(operation, text, params, zone) {
  if (typeof text !== "string") refuse(operation, "the query must be a text");
  const body = { query: text };
  if (params !== undefined) body.params = paramsOf(operation, params);
  if (zone !== undefined) body.zone = zone;
  return body;
}

export function exportRows(text, params, { zone }) {
  const body = writeJson("export", queryOf("export", text, params, zone));
  const more = { body, isExport: true, time: EXPORT_TIME };
  return request("export", "POST", "/v1/export", decodeExport, more);
}

export function schema() {
  return request("schema", "GET", "/v1/schema", decode.decodeSchema);
}

export function query(text, params, { maxRows, zone }) {
  const body = queryOf("query", text, params, zone);
  if (maxRows !== undefined) body.max_rows = whole("query", maxRows, "maxRows", 0n);
  const json = writeJson("query", body);
  return request("query", "POST", "/v1/query", decode.decodeResult, { body: json });
}

/** Is this the id of a record, as a number or as a text without a sign and zeros before it? */
function isId(value) {
  const id = typeof value === "string" && ID.test(value) ? BigInt(value) : value;
  return (typeof id === "bigint" || Number.isSafeInteger(id)) && id >= 0 && id <= MAX_ID;
}

function hasWrongId(change) {
  // The server says what is wrong with an operation that is not known here.
  const id = (change?.op === "insert" ? change.record : change)?.id;
  // In the copy, a bigint is already its text.
  return id !== undefined && id !== null && !isId(JSON.isRawJSON(id) ? id.rawJSON : id);
}

// For these, `expected` is the version that visitors see, or the hash of a type, and not a record.
const NO_RECORD =
  "publish go_back set_type delete_type set_settings delete_settings".split(" ");

/** Is there an `expected` without a field? Without the member, a write compares nothing. */
function hasWrongExpected(change) {
  if (change === null || typeof change !== "object" || !("expected" in change)) return false;
  if (NO_RECORD.includes(change.op)) return false;
  const { expected } = change;
  if (expected === null || typeof expected !== "object" || Array.isArray(expected)) return true;
  return JSON.isRawJSON(expected) || !Object.keys(expected).length;
}

const WRONG_VERSION =
  "version must be the number that recall gave. Read the note again with recall";
const WRONG_REPLACES =
  "replaces must be the version that recall gave. Read the note again with recall";

// Without one of these, the note is another one: for more readers, or for a longer time.
const OPTIONS_OF_NOTE =
  "also about record space source pinned until links cites vector".split(" ");
const WRONG_LINKS = "links must be a list with the ids of notes";
const WRONG_CITES = "cites must be a list with the names of records, such as 'orders/17'";
const WRONG_IDS =
  "ids must be a list with the id of at least one note. To search in all notes, leave it out";
const WRONG_RECORD = "record must be the id of a record";
const WRONG_VECTOR =
  "a vector must have the name of a model, and a list with at least one finite number";

const MUST_BE_GIVEN = "must not be null, undefined or blank";
// `trim` does not remove U+0085, but the server does.
const BLANK = /^[\p{White_Space}\uFEFF]*$/u;

/** The server reads a blank text as left out. */
function isLeftOut(value) {
  return value === undefined || value === null || (typeof value === "string" && BLANK.test(value));
}

function problemOfNote(note) {
  const lost = OPTIONS_OF_NOTE.find((name) => name in note && isLeftOut(note[name]));
  if (lost) return `${lost} ${MUST_BE_GIVEN}. For a note without it, leave it out`;
  if ("record" in note && !isIdOfNote(note.record)) return WRONG_RECORD;
  if ("links" in note && !isListOf(note.links, isIdOfNote)) return WRONG_LINKS;
  if ("cites" in note && !isListOf(note.cites, (cited) => !isLeftOut(cited) && isText(cited))) {
    return WRONG_CITES;
  }
  if ("vector" in note && !isVector(note.vector)) return WRONG_VECTOR;
  return "replaces" in note && !isVersion(note.replaces) ? WRONG_REPLACES : null;
}

const isText = (value) => typeof value === "string";

/** `Array.from` also looks at the places without a value. */
function isListOf(value, isValid, least = 0) {
  return Array.isArray(value) && value.length >= least && Array.from(value).every(isValid);
}

/** Is this the id of a note or of a record? */
function isIdOfNote(value) {
  // In a copy, a bigint is already its text.
  const id = JSON.isRawJSON(value) ? value.rawJSON : value;
  return isId(id) && String(id) !== "0";
}

/** Looks at the form of a vector in JSON. The server knows how many numbers it can have. */
function isVector(value) {
  if (value === null || typeof value !== "object" || Object.keys(value).length !== 2) return false;
  const { model, values } = value;
  if (typeof model !== "string" || BLANK.test(model) || !Array.isArray(values)) return false;
  return values.length > 0 && values.every((one) => Number.isFinite(one));
}

/** Puts the parts of a `Vector` in its place. */
function withVector(operation, given) {
  if (!("vector" in given) || isLeftOut(given.vector)) return given;
  const { vector } = given;
  if (!(vector instanceof Vector)) refuse(operation, "vector must be a Vector");
  return { ...given, vector: { model: vector.model, values: vector.values } };
}

/** Is this a whole number from 1 to 2^63-1? In a copy, a bigint is already its text. */
function isVersion(value) {
  const isCopy = JSON.isRawJSON(value) && ID.test(value.rawJSON);
  const version = isCopy ? BigInt(value.rawJSON) : value;
  const isWhole = typeof version === "bigint" || Number.isSafeInteger(version);
  return isWhole && version >= 1 && version <= MAX_ID;
}

/** Looks for a value that the program lost, where the server would do more without it. */
function problemOf(change) {
  if (change?.op === "forget" && !isVersion(change.version)) return WRONG_VERSION;
  if (change?.op === "remember") return problemOfNote(change);
  if (change?.op === "insert" && "ref" in change) {
    // Without its label, no other change could have a link to the record.
    const isLabel = typeof change.ref === "string" && !BLANK.test(change.ref);
    return isLabel ? null : "ref must be a text that is not empty";
  }
  if (change?.op !== "add_fields") return null;
  const { fields, fill } = change;
  if (Array.isArray(fields) && !fields.length) return "fields must have at least one field";
  if (!("fill" in change)) return null;
  const isObject = fill !== null && typeof fill === "object" && !Array.isArray(fill);
  const values = isObject && !JSON.isRawJSON(fill) ? Object.values(fill) : [];
  if (values.length && !values.includes(null)) return null;
  return (
    "fill must be an object with at least one field, and no value can be null. To fill nothing, " +
    "leave fill out"
  );
}

/** Looks at `reuse_names`, in each operation. */
function problemOfNames(change) {
  if (change === null || typeof change !== "object" || !("reuse_names" in change)) return null;
  const names = change.reuse_names;
  const isList = Array.isArray(names) && names.length > 0;
  if (isList && names.every((name) => typeof name === "string")) return null;
  return "reuse_names must be a list with at least one name. To use no name again, leave it out";
}

/** Names the members of a change whose `undefined` gets an error of its own, as `null`. */
function isLost(name, { op }) {
  if (op === "remember") return name === "replaces" || OPTIONS_OF_NOTE.includes(name);
  if (op === "insert" && name === "ref") return true;
  if (name === "expected") return !NO_RECORD.includes(op);
  return op === "forget" && name === "version";
}

function changesOf(operation, changes) {
  if (!Array.isArray(changes)) refuse(operation, "the changes must be a list of objects");
  const copy = copyOf(operation, changes, 1, isLost);
  const wrong = copy.findIndex(hasWrongExpected);
  if (wrong >= 0) {
    refuse(
      operation,
      `expected in change ${wrong + 1} must be an object with at least one field. For a write ` +
        "that compares nothing, leave expected out",
    );
  }
  copy.forEach((change, at) => {
    const problem = problemOf(change) ?? problemOfNames(change);
    if (problem) refuse(operation, `in change ${at + 1}, ${problem}`);
  });
  if (copy.some(hasWrongId)) {
    refuse(
      operation,
      "an id must be a whole number from 0 to 2^63-1, with all digits, as a number, a bigint or " +
        "a text without a sign and without zeros before it",
    );
  }
  return { changes: copy };
}

/** The names of the operations. They tell which members the answer must have. */
const operationsOf = ({ changes }) => changes.map((change) => change?.op);

export function write(changes, { reason }, operation = "write") {
  const body = changesOf(operation, changes);
  if (reason !== undefined) body.reason = copyOf(operation, reason, 1);
  const data = writeCopy(operation, body);
  const more = { body: data, takesKey: true, ...ONCE };
  const sent = operationsOf(body);
  const decodeAnswer = (answer) => decode.decodeWrite(answer, sent);
  return request(operation, "POST", "/v1/write", decodeAnswer, more);
}

export function dryRun(changes) {
  const copy = changesOf("dryRun", changes);
  const body = writeCopy("dryRun", { ...copy, dry_run: true });
  const sent = operationsOf(copy);
  const decodeAnswer = (answer) => decode.decodeDryRun(answer, sent);
  // It saves nothing, but it goes to the address for writes. Only a read is sent again.
  return request("dryRun", "POST", "/v1/write", decodeAnswer, { body, canRetry: false });
}

export function load(changes, { create, reason }, hasCreate) {
  const head = reason === undefined ? {} : { reason: copyOf("load", reason, 1) };
  const { sent, labels, body } = loadOf("load", changes, create, hasCreate, head);
  const decodeAnswer = (answer) => decode.decodeLoad(answer, sent, labels);
  return request("load", "POST", "/v1/load", decodeAnswer, { ...body, takesKey: true, ...ONCE });
}

export function dryRunLoad(changes, { create }, hasCreate) {
  const { sent, body } = loadOf("dryRunLoad", changes, create, hasCreate, { dry_run: true });
  const decodeAnswer = (answer) => decode.decodeLoadDryRun(answer, sent);
  return request("dryRunLoad", "POST", "/v1/load", decodeAnswer, { ...body, canRetry: false });
}

/**
 * Returns the operations, the labels and the body of a load. Each change is one line. `hasCreate`
 * tells if the caller gave a collection, also when its value got lost.
 */
function loadOf(operation, changes, create, hasCreate, head) {
  if (hasCreate) {
    const made = create === undefined ? null : copyOf(operation, create, 1);
    const isMade = made !== null && typeof made === "object" && !Array.isArray(made);
    if (!isMade || JSON.isRawJSON(made) || !Object.keys(made).length) {
      // Without it, the changes would go to a collection that already exists.
      refuse(
        operation,
        "create must be an object with the new collection. For a load without one, leave it out",
      );
    }
    const problem = problemOfNames(made);
    if (problem) refuse(operation, `in create, ${problem}`);
    head.create = made;
  }
  const copy = changesOf(operation, changes);
  const lines = [];
  let size = 0;
  for (const line of [head, ...copy.changes]) {
    // JSON has no line feed outside of a text, and in a text it is written as \n.
    const data = writeCopy(operation, line, `line ${lines.length / 2 + 1} of a load`);
    lines.push(data, LINE_FEED);
    size += data.length + 1;
    if (size > MAX_LOAD) {
      const detail = "a load can have at most 256 MiB, and often less: see loadBytes of info()";
      throw new ConfigError("too_large", { operation, detail });
    }
  }
  return {
    sent: operationsOf(copy),
    labels: new Set(copy.changes.map((change) => change?.ref).filter((ref) => ref !== undefined)),
    body: { body: Buffer.concat(lines), contentType: "application/x-ndjson", isFile: true },
  };
}

/** `names` has the options that the caller gave, also those whose value got lost. */
export function remember(topic, text, { reason, ...more }, names) {
  const options = Object.fromEntries(names.map((name) => [name, more[name]]));
  const given = withVector("remember", options);
  const problem = problemOfNote(given);
  if (problem) refuse("remember", problem);
  const change = { op: "remember", topic, text, ...given };
  const { body } = write([change], { reason }, "remember");
  // It never has a key, because a repeated answer has no notes.
  return request("remember", "POST", "/v1/write", decode.decodeRemembered, { body, ...ONCE });
}

export function forget(id, version, { reason }) {
  if (!isVersion(version)) refuse("forget", WRONG_VERSION);
  const change = { op: "forget", id: whole("forget", id, "id"), version };
  const more = { body: write([change], { reason }, "forget").body, takesKey: true, ...ONCE };
  return request("forget", "POST", "/v1/write", decode.decodeForgotten, more);
}

/** `names` has the filters that the caller gave, also those whose value got lost. */
export function recall(filters, names) {
  let wanted = {};
  for (const name of names) {
    const value = filters[name];
    if (isLeftOut(value)) {
      // Without the filter, the program would get other notes than it wanted.
      refuse("recall", `${name} ${MUST_BE_GIVEN}. To search without it, leave it out`);
    }
    if (name === "ids" && !isListOf(value, isIdOfNote, 1)) refuse("recall", WRONG_IDS);
    if (name === "record" && !isIdOfNote(value)) refuse("recall", WRONG_RECORD);
    wanted[{ fromOthers: "from_others", maxBytes: "max_bytes" }[name] ?? name] = value;
  }
  wanted = withVector("recall", wanted);
  const body = writeJson("recall", wanted);
  return request("recall", "POST", "/v1/recall", decode.decodeRecall, { body });
}

/** Asks about the content of a website. The server knows which members each question has. */
export function content(ask, members = {}) {
  if (typeof ask !== "string" || BLANK.test(ask)) {
    refuse("content", "the first argument must be the question as a text, such as 'pages'");
  }
  if (!isPlain(members)) {
    refuse("content", "the members must be a plain object, such as { path: 'index' }");
  }
  if ("ask" in members) refuse("content", "the question is the first argument, and not a member");
  // `undefined` is a value that got lost, so it gets the error of `null`.
  const names = Object.keys(members);
  const wanted = copyOf(
    "content",
    Object.fromEntries(names.map((name) => [name, members[name] ?? null])),
  );
  for (const value of Object.values(wanted)) {
    if (isLeftOut(value) || (Array.isArray(value) && !value.length)) {
      // Without the member, the answer would have more documents than the program wanted.
      refuse(
        "content",
        `a member ${MUST_BE_GIVEN}, and not an empty list. To ask without it, leave it out`,
      );
    }
  }
  const body = writeCopy("content", { ask, ...wanted });
  return request("content", "POST", "/v1/content", decode.decodeContent, { body });
}

/** `hasField` tells if the caller gave a name of the field, also when its value got lost. */
export function tryPattern(pattern, { values = [], collection, field }, hasField) {
  if (typeof pattern !== "string") refuse("tryPattern", "the pattern must be a text");
  const texts = Array.isArray(values) ? Array.from(values) : null;
  if (!texts?.every((value) => typeof value === "string")) {
    refuse("tryPattern", "values must be a list of texts");
  }
  const body = { pattern, values: texts };
  if (hasField) {
    // Without the field, the program would believe that its values fit.
    if ([collection, field].some((name) => typeof name !== "string" || BLANK.test(name))) {
      refuse(
        "tryPattern",
        "give the names of the collection and of the field, or none of them",
      );
    }
    body.column = { collection, field };
  }
  const data = writeJson("tryPattern", body);
  const decodeAnswer = (answer) => decode.decodePattern(answer, texts.length, hasField);
  return request("tryPattern", "POST", "/v1/pattern", decodeAnswer, { body: data });
}

export function history({ collection, id, change, before, limit }) {
  const kinds = [collection !== undefined, change !== undefined, before !== undefined];
  if ((collection === undefined) !== (id === undefined) || kinds.filter(Boolean).length > 1) {
    refuse("history", "give collection and id, or change, or before, or none");
  }
  const body = {};
  if (collection !== undefined) body.collection = collection;
  for (const [name, value] of Object.entries({ id, change, before, limit })) {
    if (value !== undefined) body[name] = whole("history", value, name, name === "id" ? 0n : 1n);
  }
  const data = writeJson("history", body);
  const decodeAnswer = (answer) => decode.decodeHistory(answer, collection);
  return request("history", "POST", "/v1/history", decodeAnswer, { body: data });
}

// With this media type, the server looks at the ending of the name.
const UNKNOWN_TYPE = "application/octet-stream";

// The getters of JavaScript itself, for the true kind and size of an array.
const TYPED = Object.getPrototypeOf(Uint8Array.prototype);
const kindOf = Object.getOwnPropertyDescriptor(TYPED, Symbol.toStringTag).get;
const sizeOf = Object.getOwnPropertyDescriptor(TYPED, "byteLength").get;

/** Returns a copy of the bytes, or `null` when there is no such copy. */
function bytesOf(content) {
  if (!(content instanceof Uint8Array) || kindOf.call(content) !== "Uint8Array") return null;
  checkFile(sizeOf.call(content));
  let copy;
  try {
    // This reads the bytes, and no property of the object.
    copy = new Uint8Array(content);
  } catch {
    // The memory of the object is gone, for example because another thread has it now.
    return null;
  }
  // Memory that threads share can have grown since the first check.
  checkFile(sizeOf.call(copy));
  return Buffer.from(copy.buffer);
}

function checkFile(size) {
  if (size > MAX_FILE) {
    throw new ConfigError("too_large", {
      operation: "uploadFile",
      detail: "a file can have 25 MiB",
    });
  }
}

/** `isCompared` tells if the caller gave `expected`, also when its value got lost. */
export function uploadFile(
  collection,
  id,
  field,
  { name, content, mediaType = UNKNOWN_TYPE, expected },
  isCompared = expected !== undefined,
) {
  // A copy, because the caller can change the bytes while they are sent.
  const body = bytesOf(content);
  if (body === null) refuse("uploadFile", "the content must be a Uint8Array");
  if (typeof mediaType !== "string" || !MEDIA_TYPE.test(mediaType)) {
    refuse("uploadFile", "the media type is not valid");
  }
  const fileName = encode(name);
  if (fileName === null || Buffer.byteLength(name) > 255 || /[/\\:]|^[. ]*$/.test(name)) {
    // The name stays out of the text, because it can be private.
    refuse(
      "uploadFile",
      "the name of a file has 1 to 255 bytes, without /, \\, : and control characters, and not " +
        "only points and spaces",
    );
  }
  const hasHash = typeof expected === "string" && HASH.test(expected);
  if (isCompared && !hasHash && expected !== NO_FILE) {
    refuse(
      "uploadFile",
      "expected must be NO_FILE, or a SHA-256 with 64 of the characters 0-9 and a-f. For an " +
        "upload that compares nothing, leave expected out",
    );
  }
  let path = filePath("uploadFile", { collection, id, field });
  // The hash is as private as the file, and a proxy writes addresses to its log.
  if (isCompared) path += hasHash ? "&expected=sha256" : "&expected=null";
  return request("uploadFile", "PUT", path, decode.decodeUpload, {
    body,
    contentType: mediaType,
    fileName,
    expectedFile: hasHash ? expected : null,
    isFile: true,
    ...ONCE,
  });
}

export function downloadFile(collection, id, field) {
  const path = filePath("downloadFile", { collection, id, field });
  const more = { isFile: true, maxAnswer: MAX_FILE };
  return request("downloadFile", "GET", path, decode.decodeDownload, more);
}

export function describe() {
  return request("describe", "GET", "/v1/describe", decode.decodeText);
}

/** Asks for how many milliseconds the server knows a key. It is a part of a write. */
export function keyTime(operation) {
  return request(operation, "GET", "/v1/info", decode.decodeKeyTime);
}

export function info() {
  return request("info", "GET", "/v1/info", decode.decodeInfo);
}

export function backup() {
  // A second backup would take the disk space of the first one again.
  const more = { body: Buffer.alloc(0), isFile: true, ...ONCE };
  return request("backup", "POST", "/v1/backup", decode.decodeBackup, more);
}

export function isUp(operation) {
  const path = { health: "/healthz", ready: "/readyz" }[operation];
  // These need no token, so they do not get one.
  return request(operation, "GET", path, () => true, { hasToken: false, isLook: true });
}

export function whole(operation, value, name, least = 1n) {
  const isWhole = typeof value === "bigint" || Number.isSafeInteger(value);
  if (!isWhole || value < least || value > MAX_ID) {
    refuse(operation, `${name} must be a whole number from ${least} to 2^63-1, with all digits`);
  }
  return value;
}

function filePath(operation, parts) {
  const encoded = Object.entries(parts).map(([name, value]) => {
    const text = name === "id" ? String(whole(operation, value, "id")) : encode(value);
    // The value stays out of the text: it can be the name of a private file.
    if (text === null) {
      refuse(operation, `${name} must have 1 to 1024 characters, without control characters`);
    }
    return `${name}=${text}`;
  });
  return `/v1/file?${encoded.join("&")}`;
}

function encode(value) {
  if (typeof value !== "string" || !value || value.length > 1024) return null;
  if (CONTROL.test(value) || !value.isWellFormed()) return null;
  const byCode = (one) => `%${one.charCodeAt(0).toString(16).toUpperCase()}`;
  return encodeURIComponent(value).replace(/[!'()*]/g, byCode);
}
