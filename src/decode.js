// Makes values from the bytes of an answer. It believes nothing that the server sends.

import { inspect } from "node:util";

import {
  HonkError,
  ProtocolError,
  ServerMessage,
  tooLarge,
  UnknownOutcomeError,
} from "./errors.js";
import { plainValue, plainWithNumbers, readJson, readSources } from "./json.js";

const MAX_INT = (1n << 63n) - 1n;
const INT = /^-?[0-9]{1,19}$/;
const ID = /^(?:0|[1-9][0-9]{0,18})$/;
const DECIMAL = /^-?[0-9]{1,40}(?:\.[0-9]{1,40})?$/;
// The server cuts long values in its errors, so an error of HonkDB is much shorter. The client
// reads an error more than one time.
const MAX_ERROR = 256 << 10;
const MAX_STEPS = 10_000;
const STATES = ["before", "after", "record"];
const HASH = /^[0-9a-f]{64}$/;
const CODE = /^[a-z][a-z0-9_]{0,63}$/;
// The members that each note has, and those that some have.
const NOTE = ["topic", "text", "by", "role", "created", "updated"];
const MORE = ["also", "about", "space", "source", "until"];
// Each of these changes of the content of a website has one result in the answer.
const OF_CONTENT = new Set(
  (
    "set_type delete_type add_document move_document delete_document restore_document " +
    "add_blocks set_block move_block delete_block publish go_back erase_version " +
    "set_settings delete_settings"
  ).split(" "),
);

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

/** Returns the members that this version does not read. No error may have a part of them. */
function others(source, ...known) {
  const names = Object.keys(source).filter((name) => !known.includes(name));
  const other = Object.create(null);
  for (const name of names) other[name] = plainValue(source[name]);
  return Object.freeze(other);
}

const isText = (value) => typeof value === "string";
const isFlag = (value) => typeof value === "boolean";
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isVersion = (value) => isCount(value) && value > 0;
export const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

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

export const own = (source, name) =>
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
  // HonkDB sends a text. A JSON number has perhaps lost digits already.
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

/** Reads a value of a type that has no JSON numbers, or one without a type. */
function toOther(value) {
  // The number has perhaps lost digits.
  if (typeof value !== "number") return plainValue(value);
  throw invalid("a value does not fit its type");
}

/** An older server does not send the hash of a file. Then the member is missing. */
function toFile(value) {
  const file = toOther(value);
  if (!isObject(file) || !Object.hasOwn(file, "sha256")) return file;
  if (isText(file.sha256) && HASH.test(file.sha256)) return file;
  throw invalid("a value does not fit its type");
}

const WITHOUT_NUMBERS = ["", "string", "choice", "bool", "date", "timestamp", "appointment"];

export function converterOf(type) {
  if (type === "int") return toInt;
  if (type.startsWith("link ")) return toLink;
  if (type === "decimal" || type.startsWith("money ")) return toDecimal;
  if (type === "float") return toFloat;
  if (type === "file") return toFile;
  // A later server can have a new type. Its value is read as one of the type json.
  return WITHOUT_NUMBERS.includes(type) ? toOther : plainValue;
}

/** The answer to a query. `console.log` does not show its rows. */
export class Result {
  constructor(columns, types, rows, stats, other) {
    this.columns = Object.freeze(columns);
    this.types = Object.freeze(types);
    this.rows = rows;
    this.stats = stats;
    this.other = other;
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
    const { columns, types, stats } = this;
    return { columns, types, rows: "<hidden>", stats, other: "<hidden>" };
  }
}

/** Returns the names of the columns and their types. */
export function columnsOf(body) {
  const columns = listOf(body, "columns", isText);
  const types = listOf(body, "types", isText);
  if (columns.length !== types.length) throw invalid("the types do not fit the columns");
  return { columns, types };
}

export function decodeResult(answer) {
  const body = readObject(answer, isJsonInRow);
  const { columns, types } = columnsOf(body);
  const rows = listOf(body, "rows", Array.isArray);
  if (rows.some((row) => row.length !== columns.length)) {
    throw invalid("the rows do not fit the columns");
  }
  types.forEach((type, at) => {
    const convert = converterOf(type);
    for (const row of rows) if (row[at] !== null) row[at] = convert(row[at]);
  });
  const stats = field(body, "stats", isObject);
  const shown = {
    rows: field(stats, "rows", isCount),
    truncated: field(stats, "truncated", isFlag),
    plan: maybe(stats, "plan", isText),
    scanned: maybe(stats, "scanned", isCount),
    elapsedUs: maybe(stats, "elapsed_us", isCount),
    other: others(stats, "rows", "truncated", "plan", "scanned", "elapsed_us"),
  };
  const other = others(body, "columns", "types", "rows", "stats");
  return new Result(columns, types, rows, hide(shown, "other"), other);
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

/** Returns the names of the roles, or if there is one, or `null` when it is not told. */
function rolesOf(source, name) {
  if (!Object.hasOwn(source, name)) return null;
  return isFlag(source[name]) ? source[name] : listOf(source, name, isText);
}

function addedFieldsOf(body) {
  return listOf(body, "added_fields", isObject, []).map((source) => {
    const roles = ["visible_to_roles", "writable_by_roles"];
    const added = {
      collection: field(source, "collection", isText),
      field: field(source, "field", isText),
      filled: field(source, "filled", isCount),
      visibleToRoles: rolesOf(source, roles[0]),
      writableByRoles: rolesOf(source, roles[1]),
      other: others(source, "collection", "field", "filled", ...roles),
    };
    return hide(added, "other");
  });
}

function secondLinksOf(body) {
  const names = ["collection", "field", "target", "use"];
  return listOf(body, "second_links", isObject, []).map((source) => {
    const link = Object.fromEntries(names.map((name) => [name, field(source, name, isText)]));
    return hide({ ...link, other: others(source, ...names) }, "other");
  });
}

/** Reads the new fields. A member that the server should have sent and did not is `null`. */
function newFieldsOf(body, isExpected) {
  const isTold = isExpected || Object.hasOwn(body, "added_fields");
  return {
    addedFields: isTold ? addedFieldsOf(body) : null,
    secondLinks: isTold || Object.hasOwn(body, "second_links") ? secondLinksOf(body) : null,
  };
}

/** Reads the notes, one for each `remember`. Without them, a write can still be saved. */
function savedNotesOf(body, sent, isTried) {
  const count = sent.filter((kind) => kind === "remember").length;
  if (!Object.hasOwn(body, "notes")) return count ? null : [];
  const notes = listOf(body, "notes", isObject);
  // The program could take the id of another note.
  if (notes.length !== count) throw invalid("the answer has not one note for each 'remember'");
  return notes.map((note) => {
    const id = own(note, "id");
    const saved = {
      // Only a dry run has a note without an id: a new one.
      id: isTried && id === null ? null : toId(id),
      version: field(note, "version", isVersion),
      changed: field(note, "changed", isFlag),
      other: others(note, "id", "version", "changed"),
    };
    return hide(saved, "other");
  });
}

/** Reads what the changes of a website did. Without it, a write can still be saved. */
function contentOf(answer, body, sent) {
  const count = sent.filter((kind) => OF_CONTENT.has(kind)).length;
  if (!Object.hasOwn(body, "content")) return count ? null : [];
  const found = listOf(body, "content", isObject);
  // The program could take the id of another document. An operation can also be new.
  if (found.length < count || found.length > sent.length) {
    throw invalid("the answer has not one result for each change of the content");
  }
  return plainWithNumbers(found, () => readSources(answer.body).content);
}

/** Returns the names, or `null` when the server did not tell if there are some. */
const toldOf = (source, name) =>
  Object.hasOwn(source, name) ? listOf(source, name, isText) : null;

/** Returns a text for a person, or `null`. */
const adviceOf = (body, name) => (Object.hasOwn(body, name) ? field(body, name, isText) : null);

/** Reads the new names, or returns `null` when the server should have sent them. */
function renamedOf(body, isExpected) {
  if (!isExpected && !Object.hasOwn(body, "renamed")) return null;
  const names = ["collection", "field", "to", "rules_changed", "links_changed"];
  const lists = ["rules", "roles_not_changed"];
  return listOf(body, "renamed", isObject, []).map((source) => {
    const line = {
      collection: field(source, "collection", isText),
      field: field(source, "field", (value) => value === null || isText(value)),
      to: field(source, "to", isText),
      rulesChanged: field(source, "rules_changed", isCount),
      linksChanged: field(source, "links_changed", isCount),
      rules: toldOf(source, lists[0]),
      rolesNotChanged: toldOf(source, lists[1]),
      other: others(source, ...names, ...lists),
    };
    return hide(line, "other");
  });
}

const isRename = (sent) => sent.includes("rename_field") || sent.includes("rename_collection");

// The members that a write and a dry run have.
const BOTH =
  "committed types triggers added_fields second_links renamed schema_kept notes content".split(" ");
const ONLY_WRITE = ["inserted_ids", "change", "defaults", "defaults_complete", "note"];
const ONLY_DRY_RUN =
  "dry_run records more roles_changed outside older_versions reuse_risk".split(" ");

/** Reads for how many milliseconds the server knows the key of a write, or `null`. */
export function decodeKeyTime(answer) {
  const seconds = keySecondsOf(readObject(answer));
  return seconds === null ? null : seconds * 1000;
}

function limitOf(body, name) {
  const limits = field(body, "limits", isObject, {});
  return Object.hasOwn(limits, name) ? field(limits, name, isCount) : null;
}

export function decodeInfo(answer) {
  const body = readObject(answer);
  const info = {
    version: field(body, "version", isText),
    schemaChanges: listOf(body, "schema_changes", isText, []),
    keySeconds: keySecondsOf(body),
    memory: field(body, "memory", isFlag, false),
    requestBytes: limitOf(body, "request_bytes"),
    loadBytes: limitOf(body, "load_bytes"),
    other: others(body, "version", "schema_changes", "idempotency", "memory"),
  };
  return hide(info, "other");
}

function keySecondsOf({ idempotency = null }) {
  if (idempotency === null) return null;
  const seconds = isObject(idempotency) ? (idempotency.seconds ?? null) : 0;
  if (seconds === null) return null;
  if (!Number.isSafeInteger(seconds) || seconds < 1) {
    throw new ProtocolError(null, { detail: "the answer has no valid 'idempotency'" });
  }
  return seconds;
}

export function decodeWrite(answer, sent = []) {
  const body = readObject(answer, isJsonInRecord);
  field(body, "committed", (value) => value === true);
  const types = typesOf(body);
  // Only a repeated answer has a 0, for a record whose id the server does not give any more.
  const isReplayed = answer.headers.get("honk-replayed") === "yes";
  const readId = (id) => (isReplayed && id === "0" ? null : toId(id));
  const written = {
    insertedIds: listOf(body, "inserted_ids", () => true).map(readId),
    change: maybe(body, "change", isCount),
    types,
    defaults: typed(listOf(body, "defaults", isObject, []), types),
    defaultsComplete: field(body, "defaults_complete", isFlag, true),
    triggers: triggersOf(body),
    replayed: isReplayed,
    // A repeated answer does not have them, also when the write added a field.
    ...newFieldsOf(body, !isReplayed && !sent.includes("add_fields")),
    renamed: renamedOf(body, !isReplayed && !isRename(sent)),
    schemaKept: isReplayed
      ? maybe(body, "schema_kept", isFlag)
      : field(body, "schema_kept", isFlag, false),
    note: adviceOf(body, "note"),
    notes: savedNotesOf(body, sent, false),
    content: contentOf(answer, body, sent),
    other: others(body, ...BOTH, ...ONLY_WRITE),
  };
  return hide(written, "defaults", "triggers", "note", "content", "other");
}

function checkTried(body) {
  if (own(body, "dry_run") === true && own(body, "committed") === false) return;
  // A server that does not know the member would save the changes.
  const detail = "invalid_answer. The answer is not the one of a dry run";
  throw new UnknownOutcomeError(null, { detail });
}

export function decodeDryRun(answer, sent = []) {
  const body = readObject(answer, isJsonInRecord);
  checkTried(body);
  const types = typesOf(body);
  const tried = {
    types,
    records: typed(listOf(body, "records", isObject), types),
    more: field(body, "more", isCount),
    triggers: triggersOf(body),
    ...newFieldsOf(body, !sent.includes("add_fields")),
    renamed: renamedOf(body, !isRename(sent)),
    schemaKept: field(body, "schema_kept", isFlag, false),
    rolesChanged: toldOf(body, "roles_changed"),
    outside: adviceOf(body, "outside"),
    olderVersions: adviceOf(body, "older_versions"),
    reuseRisk: adviceOf(body, "reuse_risk"),
    notes: savedNotesOf(body, sent, true),
    content: contentOf(answer, body, sent),
    other: others(body, ...BOTH, ...ONLY_DRY_RUN),
  };
  const texts = ["outside", "olderVersions", "reuseRisk"];
  return hide(tried, "records", "triggers", ...texts, "content", "other");
}

const LOAD = ["inserted", "updated", "deleted"];

function loadCountsOf(body, sent) {
  const kinds = { inserted: "insert", updated: "update", deleted: "delete" };
  return Object.fromEntries(
    LOAD.map((name) => {
      const count = field(body, name, isCount);
      if (count !== sent.filter((kind) => kind === kinds[name]).length) {
        throw invalid("the answer has not the numbers of the changes that were sent");
      }
      return [name, count];
    }),
  );
}

/** Returns the id of each label, or `null` when the server did not tell them. */
function refsOf(body, labels, isReplayed) {
  if (isReplayed || !Object.hasOwn(body, "refs") || own(body, "refs_complete") === false) {
    return labels.size ? null : new Map();
  }
  const refs = Object.entries(field(body, "refs", isObject));
  if (!refs.every(([label]) => labels.has(label))) throw invalid("the answer has no valid 'refs'");
  return new Map(refs.map(([label, id]) => [label, toId(id)]));
}

export function decodeLoad(answer, sent, labels) {
  const body = readObject(answer);
  field(body, "committed", (value) => value === true);
  if (Object.hasOwn(body, "dry_run")) throw invalid("the answer has no valid 'dry_run'");
  const isReplayed = answer.headers.get("honk-replayed") === "yes";
  const loaded = {
    change: maybe(body, "change", isCount),
    ...loadCountsOf(body, sent),
    refs: refsOf(body, labels, isReplayed),
    replayed: isReplayed,
    other: others(body, "committed", "change", ...LOAD, "refs", "refs_complete"),
  };
  return hide(loaded, "refs", "other");
}

export function decodeLoadDryRun(answer, sent) {
  const body = readObject(answer);
  checkTried(body);
  const tried = {
    ...loadCountsOf(body, sent),
    rolesChanged: toldOf(body, "roles_changed"),
    other: others(body, "committed", "dry_run", ...LOAD, "roles_changed"),
  };
  return hide(tried, "other");
}

/** Reads a member that must be there and can be `null`. */
function orNull(source, name, isValid) {
  return field(source, name, (value) => value === null || isValid(value));
}

/** Is it the default of a field? It can have the type json. */
const isDefault = (_, [list, , fields, , name]) =>
  list === "collections" && fields === "fields" && name === "default";

export function decodeSchema(answer) {
  const body = readObject(answer, isDefault);
  const isHistoryTold = Object.hasOwn(body, "history");
  const history = isHistoryTold ? orNull(body, "history", isObject) : null;
  const caller = field(body, "caller", isObject);
  const schema = {
    version: field(body, "version", isText),
    zone: field(body, "zone", isText),
    isHistoryTold,
    history:
      history &&
      hide({ days: orNull(history, "days", isCount), other: others(history, "days") }, "other"),
    caller: hide(
      {
        name: field(caller, "name", isText),
        role: field(caller, "role", isText),
        databaseRole: orNull(caller, "database_role", isText),
        canRemember: field(caller, "can_remember", isFlag, false),
        other: others(caller, "name", "role", "database_role", "can_remember"),
      },
      "name",
      "databaseRole",
      "other",
    ),
    collections: listOf(body, "collections", isObject).map(collectionOf),
    other: others(body, "version", "zone", "history", "caller", "collections"),
  };
  return hide(schema, "other");
}

function collectionOf(source) {
  const isGroup = (group) => Array.isArray(group) && group.every(isText);
  const lists = ["fields", "computed", "checks", "unique_together"];
  const collection = {
    name: field(source, "name", isText),
    access: field(source, "access", isText),
    memory: field(source, "memory", isFlag, false),
    isFiltered: field(source, "is_filtered", isFlag),
    count: orNull(source, "count", isCount),
    fields: listOf(source, "fields", isObject).map(fieldOf),
    computed: listOf(source, "computed", isObject).map((one) => {
      const names = ["name", "type", "expression"];
      const texts = Object.fromEntries(names.map((name) => [name, field(one, name, isText)]));
      return hide({ ...texts, other: others(one, ...names) }, ...names, "other");
    }),
    checks: listOf(source, "checks", isObject, []).map((one) => {
      const check = {
        condition: field(one, "condition", isText),
        message: adviceOf(one, "message"),
        other: others(one, "condition", "message"),
      };
      return hide(check, "condition", "message", "other");
    }),
    uniqueTogether: listOf(source, "unique_together", isGroup, []),
    other: others(source, "name", "access", "memory", "is_filtered", "count", ...lists),
  };
  return hide(collection, "name", "fields", "computed", "checks", "uniqueTogether", "other");
}

function fieldOf(source) {
  const flags = ["indexed", "required", "unique"];
  const texts = ["default_expression", "auto"];
  const one = {
    name: field(source, "name", isText),
    type: field(source, "type", isText),
    choices: listOf(source, "choices", isText, []),
    ...Object.fromEntries(flags.map((name) => [name, field(source, name, isFlag)])),
    default: plainValue(own(source, "default") ?? null),
    defaultExpression: adviceOf(source, texts[0]),
    auto: adviceOf(source, texts[1]),
    other: others(source, "name", "type", "choices", ...flags, "default", ...texts),
  };
  return hide(one, "name", "type", "choices", "default", "defaultExpression", "other");
}

export function decodeRemembered(answer) {
  const { notes } = decodeWrite(answer, ["remember"]);
  if (notes === null) throw invalid("the answer does not tell the saved note");
  return notes[0];
}

export function decodeForgotten(answer) {
  decodeWrite(answer);
}

function noteOf(source) {
  const note = { id: toId(own(source, "id")), version: field(source, "version", isVersion) };
  for (const name of NOTE) note[name] = field(source, name, isText);
  for (const name of MORE) {
    note[name] = Object.hasOwn(source, name) ? field(source, name, isText) : null;
  }
  note.pinned = field(source, "pinned", isFlag, false);
  // The server gives only the links that this client can follow.
  note.links = field(source, "links", Array.isArray, []).map(toId);
  note.record = Object.hasOwn(source, "record") ? toId(source.record) : null;
  note.cites = listOf(source, "cites", isText, []);
  const more = ["pinned", "links", "record", "cites"];
  note.other = others(source, "id", "version", ...more, ...NOTE, ...MORE);
  return hide(note, ...NOTE, ...MORE, ...more, "other");
}

// Not in quotes, because a test looks for the modules after this word.
const FROM = `from`;

/** Reads one step of a recall, with its own position. */
function stepOf(source, at) {
  const has = (name) => Object.hasOwn(source, name);
  if (has("note") === has("record")) throw invalid("a step has not one note or one record");
  const step = {
    note: has("note") ? toId(source.note) : null,
    record: has("record") ? field(source, "record", isText) : null,
    by: field(source, "by", isText),
    // Only an earlier step, so a program that follows the steps back comes to an end.
    from: has(FROM) ? field(source, FROM, (step) => isCount(step) && step < at) : null,
    score: has("score") ? field(source, "score", Number.isFinite) : null,
    other: others(source, "note", "record", "by", FROM, "score"),
  };
  return hide(step, "note", "record", "other");
}

export function decodeRecall(answer) {
  const body = readObject(answer);
  const steps = listOf(body, "steps", isObject, []);
  if (steps.length > MAX_STEPS) throw tooLarge("steps", MAX_STEPS);
  const found = {
    notes: listOf(body, "notes", isObject).map(noteOf),
    more: field(body, "more", isCount),
    fromOthers: field(body, "from_others", isCount),
    // The server leaves out an empty list.
    steps: steps.map(stepOf),
    other: others(body, "notes", "more", "from_others", "steps"),
  };
  return hide(found, "notes", "steps", "other");
}

export function decodeContent(answer) {
  const body = readObject(answer);
  const isPlace = (next) => isObject(next) && Object.values(next).some((one) => one !== null);
  // With a wrong place, a loop would end too early or read the same part again.
  maybe(body, "next", isPlace);
  const all = plainWithNumbers(body, () => readSources(answer.body));
  return hide({ answer: all, next: all.next ?? null }, "answer", "next");
}

/** Reads if a text fits a pattern. `stopsAt` is `null` when the text fits or ends too early. */
function fitOf(source) {
  const fits = field(source, "fits", isFlag);
  const stopsAt = Object.hasOwn(source, "stops_at") ? field(source, "stops_at", isCount) : null;
  if (fits && stopsAt !== null) throw invalid("the answer has a text that fits and does not fit");
  return { fits, stopsAt };
}

function patternColumnOf(source) {
  const examples = listOf(source, "examples", isObject).map((one) => {
    const example = {
      id: toId(own(one, "id")),
      value: field(one, "value", isText),
      cut: field(one, "cut", isFlag),
      ...fitOf(one),
      other: others(one, "id", "value", "cut", "fits", "stops_at"),
    };
    return hide(example, "value", "other");
  });
  const column = {
    fits: field(source, "fits", isCount),
    breaks: field(source, "breaks", isCount),
    empty: field(source, "empty", isCount),
    examples,
    condition: field(source, "condition", isText),
    other: others(source, "fits", "breaks", "empty", "examples", "condition"),
  };
  return hide(column, "examples", "condition", "other");
}

export function decodePattern(answer, count, hasField) {
  const body = readObject(answer);
  const parts = listOf(body, "parts", isObject).map((source) => {
    const part = {
      start: field(source, "start", isCount),
      end: field(source, "end", isCount),
      level: field(source, "level", isCount),
      text: field(source, "text", isText),
      other: others(source, "start", "end", "level", "text"),
    };
    return hide(part, "text", "other");
  });
  const values = listOf(body, "values", isObject).map((source) =>
    hide({ ...fitOf(source), other: others(source, "fits", "stops_at") }, "other"),
  );
  if (values.length !== count) throw invalid("the answer has not one result for each text");
  if (hasField !== Object.hasOwn(body, "column")) {
    // Without this check, a program could believe that the field was tried.
    throw invalid("the answer does not fit the question about a field");
  }
  const column = hasField ? patternColumnOf(field(body, "column", isObject)) : null;
  const other = others(body, "parts", "values", "column");
  return hide({ parts, values, column, other }, "other");
}

export function decodeHistory(answer, collection) {
  const body = readObject(answer, (all, place) => isJsonInRecord(all, place, collection));
  const name = Object.hasOwn(body, "states") ? "states" : "changes";
  const types = typesOf(body);
  const entries = typed(listOf(body, name, isObject), types, collection);
  const more = field(body, "more", isCount);
  const other = others(body, "types", name, "more");
  return hide({ types, entries, more, other }, "entries", "other");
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

/** Compares the hash of the server with the received bytes. An older server sends none. */
function checkedHash(answer) {
  const wanted = answer.headers.get("honk-file-sha256") ?? null;
  if (wanted === null) return null;
  if (!HASH.test(wanted)) throw invalid("the answer has no valid hash of the file");
  if (answer.hasHash(wanted)) return wanted;
  const detail = "the file is not the one that the server has";
  throw new ProtocolError("file_hash_mismatch", { detail });
}

export function decodeDownload(answer) {
  const header = answer.headers.get("content-disposition") ?? "";
  const coded = /^attachment; filename\*=UTF-8''((?:[A-Za-z0-9._-]|%[0-9A-F]{2})+)$/.exec(header);
  if (!coded) throw invalid("the answer is not a file of HonkDB");
  const sha256 = checkedHash(answer);
  const raw = coded[1].replace(/%(..)/g, (_, code) =>
    String.fromCharCode(Number.parseInt(code, 16)),
  );
  // A copy in its own memory. Small buffers of Node.js share theirs, and `content.buffer` would
  // show bytes of other data.
  const content = Buffer.from(new Uint8Array(answer.body).buffer);
  const name = Buffer.from(raw, "latin1").toString("utf8");
  return { name, size: content.length, sha256, content };
}

/** Hides the name, the hash and the bytes of a file. */
export function asDownload({ name, size, sha256, content }) {
  return hide({ name, size, sha256, content }, "name", "sha256", "content");
}

export function decodeText(answer) {
  return answer.body.toString("utf8");
}

export function decodeBackup(answer) {
  const body = readObject(answer);
  const made = {
    file: field(body, "file", isText),
    records: field(body, "records", isCount),
    other: others(body, "file", "records"),
  };
  return hide(made, "other");
}

/** Reads the member `error` of an answer, or of a line of an export. */
export function errorOf(body) {
  const error = field(body, "error", isObject);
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
}

/**
 * Returns the code and the message, or two times `null` when another program answered. An answer
 * with a repeated name can say two things, so it is an error.
 */
export function readServerError(answer) {
  try {
    return errorOf(readObject(answer));
  } catch (error) {
    if (!(error instanceof HonkError) || error.code === "repeated_name") throw error;
    return { code: null, message: null };
  }
}

export function requestIdOf(answer) {
  const value = answer.headers.get("honk-request-id") ?? "";
  return /^[0-9a-f]{32}$/.test(value) ? value : null;
}
