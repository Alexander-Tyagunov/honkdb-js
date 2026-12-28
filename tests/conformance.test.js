// The cases of HonkDB in `conformance`, sent with the client.
//
// The README of `tests/conformance` in HonkDB has the form of a case. The client cannot send
// each case: it has no way to write a wrong header, for example. Such a case is left out for a
// reason of `Left`, and the test shows how many. From the answer, a test sees only what the client
// gives to its caller, so it writes the body again from that.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

import * as sdk from "../src/index.js";
import { problemOf } from "../src/json.js";
import { clientFor, realServer } from "./support.js";

const CASES = new URL("../conformance/", import.meta.url);
const MEMBERS = "name method path token signed json parts headers raw times answer".split(" ");
const ANSWER_MEMBERS = "status code json has lacks headers text same_as".split(" ");
// The client has no operation for these. A new address must be here or in `actionOf`.
const PEOPLE_PATHS = ["/v1/join", "/v1/sign", "/v1/renew", "/v1/users"];
const OTHER_PATHS = ["/v1/none", "/metrics", ...PEOPLE_PATHS];
// The cases of this file select the key themselves, and a client does not let its caller do that.
const OTHER_FILES = ["repeat"];
// Later cases need these changes, which have a key.
const CHANGES = [
  "add fields: a fill",
  "labels with a key",
  "rename: a field, and a record with the new name",
  "rename: a write before the next renames",
];
// What the client fills in when the server leaves it out.
const EMPTY = { types: {}, defaults: [], triggers: [], defaults_complete: true };

/** The client cannot send this case. The message is the reason. */
class Left extends Error {}

const read = (name) => JSON.parse(readFileSync(new URL(`${name}.json`, CASES), "utf8"));
const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const pathOf = ({ path }) => path.split("?")[0];
const queryOf = ({ path }) => new URLSearchParams(path.split("?")[1] ?? "");

function only(body, ...names) {
  if (!Object.keys(body).every((name) => names.includes(name))) {
    throw new Left("a member that the client never sends");
  }
}

/** Takes the header out of the case when it has only another token. */
function tokenOf(source, tokens) {
  const headers = source.headers ?? [];
  const at = headers.findIndex(
    ([name, value]) => name === "Authorization" && value.startsWith("Bearer hnk_"),
  );
  if (at >= 0) return headers.splice(at, 1)[0][1].slice("Bearer ".length);
  if (source.token === undefined) throw new Left("no token");
  return tokens[source.token];
}

/** Returns the text of the body, or `null` without one. */
function bodyOf({ parts }) {
  if (!parts) return null;
  return parts
    .map((part) => (isObject(part) ? part.repeat.repeat(part.times) : part))
    .join("");
}

/** Returns the first line of a load and its changes. */
function loadOf(source) {
  const lines = (bodyOf(source) ?? "").replace(/\n$/, "").split("\n");
  let head;
  let changes;
  try {
    [head, ...changes] = lines.map((line) => {
      const value = JSON.parse(line);
      // The client writes no name two times.
      const repeats = [];
      if (problemOf(Buffer.from(line), 1e6, repeats) || repeats.length) throw new SyntaxError();
      return value;
    });
  } catch {
    throw new Left("a line that the client never writes");
  }
  only(head, "dry_run", "reason", "create");
  return { head, changes };
}

function param(value) {
  if (Array.isArray(value)) return value.map(param);
  if (isObject(value)) return new sdk.Param(value.type, value.value);
  if (typeof value === "number" && !Number.isInteger(value)) {
    throw new Left("the client gives this value a type");
  }
  return value;
}

function numberOf(id) {
  if (String(BigInt(id)) !== String(id)) throw new Left("an id that the client never writes");
  return BigInt(id);
}

/** Returns the call of the client for a case. The call returns the body, written again. */
function actionOf(source) {
  const path = pathOf(source);
  const { method = "POST", json, headers = [] } = source;
  if (path === "/v1/file") return fileAction(source, method, Object.fromEntries(headers));
  if (headers.length) throw new Left("a header that the client never sends");
  if (method === "GET" && path === "/v1/info") return async (client) => ofInfo(await client.info());
  if (method === "POST" && path === "/v1/backup") {
    return async (client) => withOthers(await client.backup());
  }
  if (method === "GET" && path === "/v1/schema") {
    return async (client) => ofSchema(await client.schema());
  }
  if (method !== "POST" || path === "/v1/schema") throw new Left("another method");
  if (path === "/v1/load") {
    const { head, changes } = loadOf(source);
    const { dry_run: isDry, ...more } = head;
    return isDry
      ? async (client) => ofDryLoad(await client.dryRunLoad(changes, more))
      : async (client) => ofLoad(await client.load(changes, more));
  }
  if (json === undefined) throw new Left("a body that the client never writes");
  if (path !== "/v1/query" && source.name.startsWith("numbers in json: read ")) {
    throw new Left("a case after a write that the client never sends");
  }
  if (path === "/v1/query" || path === "/v1/export") {
    const isExport = path === "/v1/export";
    only(json, "query", "params", "zone", ...(isExport ? [] : ["max_rows"]));
    const given = Object.entries(json.params ?? {});
    // It finds a value that must be left out. A wrong type is an error only in the call.
    for (const [, value] of given) if (!isObject(value)) param(value);
    return async (client) => {
      const params = Object.fromEntries(given.map(([name, value]) => [name, param(value)]));
      if (isExport) return ofExport(await client.export(json.query, params, optionsOf(json)));
      return ofQuery(await client.query(json.query, params, optionsOf(json)));
    };
  }
  if (path === "/v1/write" && json.dry_run) {
    only(json, "changes", "dry_run");
    return async (client) => ofDryRun(await client.dryRun(json.changes));
  }
  if (path === "/v1/write") {
    only(json, "changes", "reason");
    const { changes, ...more } = json;
    return async (client) => ofWrite(await client.write(changes, more));
  }
  if (path === "/v1/recall") {
    const { from_others: fromOthers, max_bytes: maxBytes, vector, ...more } = json;
    only(more, ..."text topic about space pinned limit record ids steps".split(" "));
    if (Object.values(json).includes(null)) throw new Left("a null that the client never sends");
    if (fromOthers !== undefined) more.fromOthers = fromOthers;
    if (maxBytes !== undefined) more.maxBytes = maxBytes;
    if (vector) more.vector = new sdk.Vector(vector.model, vector.values);
    return async (client) => ofRecall(await client.recall(more));
  }
  if (path === "/v1/pattern") {
    only(json, "pattern", "values", "column");
    const { pattern, column, ...more } = json;
    return async (client) => ofPattern(await client.tryPattern(pattern, { ...more, ...column }));
  }
  if (path === "/v1/history") {
    only(json, "collection", "id", "change", "before", "limit");
    const more = { ...json };
    if (more.id !== undefined) more.id = numberOf(more.id);
    return async (client) => ofHistory(await client.history(more));
  }
  throw new Error(`no rule for the address ${path}`);
}

function optionsOf({ max_rows: maxRows, zone }) {
  const more = {};
  if (maxRows !== undefined) more.maxRows = maxRows;
  if (zone !== undefined) more.zone = zone;
  return more;
}

function fileAction(source, method, headers) {
  const query = queryOf(source);
  const compared = query.get("expected");
  const hash = headers["Honk-File-Expected"];
  const more = {};
  if (method === "PUT" && compared === "null") more.expected = sdk.NO_FILE;
  else if (compared === "sha256" && hash !== undefined) {
    more.expected = hash;
    delete headers["Honk-File-Expected"];
  }
  const wanted = "expected" in more ? "collection,id,field,expected" : "collection,id,field";
  if ([...query.keys()].join() !== wanted) {
    throw new Left("an address that the client never writes");
  }
  const place = [query.get("collection"), numberOf(query.get("id")), query.get("field")];
  const { "Honk-File-Name": coded, "Content-Type": mediaType, ...others } = headers;
  if (Object.keys(others).length) throw new Left("a header that the client never sends");
  if (method === "GET") {
    return async (client) => {
      const { name, content, sha256 } = await client.downloadFile(...place);
      return { $text: content.toString("utf8"), $name: name, $sha256: sha256 };
    };
  }
  if (method !== "PUT" || coded === undefined) throw new Left("a file without a name");
  more.name = decodeURIComponent(coded);
  more.content = Buffer.from(source.parts.join(""));
  if (mediaType !== undefined) more.mediaType = mediaType;
  return async (client) => ofChange(await client.uploadFile(...place, more));
}

// The body, written again from what the client returns.

/** Writes a value as the server does. It also shows that the client gave it the right type. */
function textOf(value, type) {
  if (value === null) return null;
  if (type === "int" || type.startsWith("link ")) {
    assert.ok(typeof value === "bigint" || Number.isSafeInteger(value), type);
    return String(value);
  }
  if (type === "decimal" || type.startsWith("money ")) assert.equal(typeof value, "string", type);
  return value;
}

const withoutNull = (body) =>
  Object.fromEntries(Object.entries(body).filter(([, value]) => value !== null));

/** The members of an object, and next to them the ones that the client does not read. */
function withOthers({ other, ...known }) {
  assert.ok(!Object.keys(other).some((name) => Object.hasOwn(known, name)));
  return { ...withoutNull(known), ...other };
}

async function ofExport(rows) {
  const { columns, types } = rows;
  const lines = [{ columns, types }];
  for await (const row of rows) lines.push(row.map((value, at) => textOf(value, types[at])));
  lines.push({ end: true, rows: lines.length - 1 });
  return { $text: lines.map((line) => `${JSON.stringify(line)}\n`).join("") };
}

const ofLoad = ({ refs, replayed, ...more }) => {
  assert.equal(replayed, false);
  const body = { ...withOthers(more), committed: true };
  if (refs.size) {
    body.refs = Object.fromEntries([...refs].map(([label, id]) => [label, textOf(id, "int")]));
  }
  return body;
};

const ofDryLoad = ({ rolesChanged, ...more }) => ({
  ...withOthers({ ...more, roles_changed: rolesChanged }),
  committed: false,
  dry_run: true,
});

/** Leaves out these members when the client filled them in. */
function withoutEmpty(body, ...names) {
  const isEmpty = (value) => value === false || (Array.isArray(value) && !value.length);
  return Object.fromEntries(
    Object.entries(body).filter(([name, value]) => !names.includes(name) || !isEmpty(value)),
  );
}

function ofSchema({ isHistoryTold, history, caller, collections, ...more }) {
  const { databaseRole, canRemember, ...who } = caller;
  const body = {
    ...withOthers(more),
    caller: withoutEmpty(
      { ...withOthers(who), can_remember: canRemember, database_role: databaseRole },
      "can_remember",
    ),
    collections: collections.map(ofCollection),
  };
  if (isHistoryTold) body.history = history && { ...withOthers(history), days: history.days };
  return body;
}

function ofCollection({ isFiltered, count, fields, computed, checks, uniqueTogether, ...more }) {
  const ofField = ({ defaultExpression, ...field }) =>
    withoutEmpty(withOthers({ ...field, default_expression: defaultExpression }), "choices");
  const body = {
    ...withOthers(more),
    is_filtered: isFiltered,
    count,
    fields: fields.map(ofField),
    computed: computed.map(withOthers),
    checks: checks.map(withOthers),
    unique_together: uniqueTogether,
  };
  return withoutEmpty(body, "memory");
}

function ofInfo({ schemaChanges, keySeconds, memory, requestBytes, loadBytes, ...more }) {
  const { limits } = more.other;
  assert.deepEqual([requestBytes, loadBytes], [limits.request_bytes, limits.load_bytes]);
  const body = withOthers(more);
  if (memory) body.memory = true;
  if (schemaChanges.length) body.schema_changes = schemaChanges;
  if (keySeconds !== null) body.idempotency = { seconds: keySeconds };
  return body;
}

function ofPattern({ parts, values, column, other }) {
  const ofFit = ({ stopsAt, ...more }) => withOthers({ ...more, stops_at: stopsAt });
  const body = { parts: parts.map(withOthers), values: values.map(ofFit), ...other };
  if (column) {
    const examples = column.examples.map((one) => ({ ...ofFit(one), id: textOf(one.id, "int") }));
    body.column = { ...withOthers(column), examples };
  }
  return body;
}

function ofRecall({ notes, fromOthers, steps, ...more }) {
  const written = notes.map(({ id, links, pinned, record, cites, ...note }) => {
    const body = { ...withOthers(note), id: textOf(id, "int") };
    if (record !== null) body.record = textOf(record, "int");
    if (cites.length) body.cites = cites;
    if (pinned) body.pinned = true;
    if (links.length) body.links = links.map((link) => textOf(link, "int"));
    return body;
  });
  const body = { ...withOthers(more), from_others: fromOthers, notes: written };
  const way = steps.map(({ note, ...step }) => withOthers({ ...step, note: textOf(note, "int") }));
  return way.length ? { ...body, steps: way } : body;
}

/** The client has an empty list, or null after a repeated answer, for a missing member. */
function ofAdded({ addedFields, secondLinks, notes, content }) {
  const added = (addedFields ?? []).map(({ visibleToRoles, writableByRoles, ...more }) =>
    withOthers({ ...more, visible_to_roles: visibleToRoles, writable_by_roles: writableByRoles }),
  );
  const body = {};
  if (added.length) body.added_fields = added;
  if (secondLinks?.length) body.second_links = secondLinks.map(withOthers);
  if (content?.length) body.content = content;
  if (notes?.length) {
    body.notes = notes.map(({ id, ...note }) => ({ ...withOthers(note), id: textOf(id, "int") }));
  }
  return body;
}

/** The new names, and the texts for a person. */
function ofRenamed(result) {
  const { renamed, schemaKept, note, rolesChanged, outside, olderVersions, reuseRisk } = result;
  const body = { note, roles_changed: rolesChanged, outside, older_versions: olderVersions };
  body.reuse_risk = reuseRisk;
  if (schemaKept) body.schema_kept = true;
  if (renamed?.length) {
    body.renamed = renamed.map(({ rulesChanged, linksChanged, rolesNotChanged, ...more }) => ({
      ...withOthers({
        ...more,
        rules_changed: rulesChanged,
        links_changed: linksChanged,
        roles_not_changed: rolesNotChanged,
      }),
      field: more.field,
    }));
  }
  return Object.fromEntries(Object.entries(body).filter(([, value]) => (value ?? null) !== null));
}

function ofQuery({ columns, types, rows, stats, other }) {
  const { elapsedUs, ...more } = stats;
  return {
    columns: [...columns],
    types: [...types],
    rows: rows.map((row) => row.map((value, at) => textOf(value, types[at]))),
    stats: withOthers({ ...more, elapsed_us: elapsedUs }),
    ...other,
  };
}

function ofEntries(entries, types, collection) {
  return entries.map((source) => {
    const entry = { ...source };
    if (![undefined, null].includes(entry.id)) entry.id = textOf(entry.id, "int");
    const fields = types[entry.collection ?? collection] ?? {};
    for (const state of ["before", "after", "record"]) {
      if (!isObject(entry[state])) continue;
      const values = Object.entries(entry[state]);
      entry[state] = Object.fromEntries(
        values.map(([name, value]) => [name, textOf(value, fields[name] ?? "")]),
      );
    }
    return entry;
  });
}

const ofChange = (change) => withoutNull({ committed: true, change });

function ofWrite(result) {
  const { insertedIds, change, types, defaults, defaultsComplete, triggers, other } = result;
  return {
    ...ofAdded(result),
    ...ofRenamed(result),
    ...other,
    ...ofChange(change),
    inserted_ids: insertedIds.map((id) => textOf(id, "int")),
    types,
    defaults: ofEntries(defaults, types),
    defaults_complete: defaultsComplete,
    triggers,
  };
}

function ofDryRun({ types, records, more, triggers, other, ...added }) {
  const body = { types, records: ofEntries(records, types), more, triggers };
  const names = { ...ofAdded(added), ...ofRenamed(added), ...other };
  return { ...body, ...names, committed: false, dry_run: true };
}

function ofHistory({ types, entries, more, other }) {
  // For one record, the entries do not have its collection, but `types` has only that one.
  const names = Object.keys(types);
  const collection = names.length === 1 ? names[0] : undefined;
  return { types, changes: ofEntries(entries, types, collection), more, ...other };
}

function ofError(error) {
  const server = error.serverMessage();
  assert.ok(server, `the client has no message of the server: ${error}`);
  const { message, hint, position, start, end } = server;
  return { error: withoutNull({ code: error.code, message, hint, position, start, end }) };
}

// The comparison.

function fits(wanted, got, isPart) {
  if (wanted === "$any") return true;
  if (wanted === "$count") return Number.isSafeInteger(got) && got >= 0;
  if (wanted === "$text") return typeof got === "string" && got !== "";
  if (Array.isArray(wanted)) {
    const isSame = Array.isArray(got) && got.length === wanted.length;
    return isSame && wanted.every((value, at) => fits(value, got[at], isPart));
  }
  if (isObject(wanted)) {
    if (!isObject(got)) return false;
    const names = Object.keys(wanted);
    if (!isPart && names.length !== Object.keys(got).length) return false;
    return names.every((name) => Object.hasOwn(got, name) && fits(wanted[name], got[name], isPart));
  }
  return wanted === got;
}

/** Leaves out what is the same as a missing member for the client. */
function filled(body) {
  const isSame = (name, value) =>
    // `state` is a draft, and the client does not give it to its caller.
    name === "state" || (name in EMPTY && isDeepStrictEqual({ ...value }, { ...EMPTY[name] }));
  return Object.fromEntries(Object.entries(body).filter(([name, value]) => !isSame(name, value)));
}

function hasPath(body, path) {
  let part = body;
  for (const name of path.split(".")) {
    if (part === null || typeof part !== "object" || !Object.hasOwn(part, name)) return false;
    part = part[name];
  }
  return true;
}

function kindOf({ status, code }) {
  if (code === "record_changed") return sdk.RecordChangedError;
  if (code === "roles_can_use") return sdk.RolesCanUseError;
  if (code === "note_exists") return sdk.NoteExistsError;
  if ([401, 403].includes(status)) return sdk.AuthError;
  if ([429, 503].includes(status)) return sdk.BusyError;
  return status < 500 ? sdk.RequestError : sdk.ServerError;
}

function problems(wanted, status, body) {
  const found = [];
  const check = (isRight, what) => isRight || found.push(what);
  check(status === wanted.status, "status");
  check(wanted.code === undefined || body.error?.code === wanted.code, "code");
  check(!wanted.json || fits(filled(wanted.json), filled(body), false), "json");
  check(!wanted.has || fits(wanted.has, body, true), "has");
  check(wanted.text === undefined || body.$text === wanted.text, "text");
  for (const path of wanted.lacks ?? []) check(!hasPath(body, path), `it has ${path}`);
  const name = wanted.headers?.["content-disposition"]?.split("''")[1];
  check(!name || body.$name === decodeURIComponent(name), "the name of the file");
  const hash = wanted.headers?.["honk-file-sha256"];
  check(!hash || body.$sha256 === hash, "the hash of the file");
  return found;
}

/** The error can repeat the ids that the client sent. */
function withoutId(source, body) {
  const isLoad = pathOf(source) === "/v1/load";
  const changes = (isLoad ? loadOf(source).changes : source.json?.changes) ?? [];
  const ids = [queryOf(source).get("id"), ...changes.map((change) => change.id)];
  let text = JSON.stringify(body);
  for (const id of new Set(ids)) {
    if (!id) continue;
    text = text.replace(new RegExp(`(record|orders) ${id}(?![0-9])`, "g"), "$1 $id");
  }
  return text;
}

/** Each server gives a role another version of the schema. */
function samePart({ status, body }) {
  if (!body || !Object.hasOwn(body, "caller")) return { status, body };
  const { version: _, ...more } = body;
  return { status, body: more };
}

/** Starts a server with the data of `setup.json`. Returns a function for its clients. */
async function start(t, flags, more) {
  const setup = read("setup");
  const server = await realServer(t, {
    flags: [...setup.options, ...flags],
    changes: [...setup.changes, ...more],
  });
  // The name of the person is in the notes and in the history.
  await server.removeUser("admin");
  const tokens = {};
  const people = {};
  for (const [name, role] of Object.entries(setup.tokens)) {
    const knowledge = setup.knowledge[name] ?? "none";
    if (setup.people.includes(name)) {
      people[name] = await server.addPerson(name, role, knowledge, "--again");
      tokens[name] = people[name].token;
    } else {
      tokens[name] = await server.addUser(name, role, knowledge);
    }
  }
  const clients = new Map();
  const clientOf = (source) => {
    const token = tokenOf(source, tokens);
    // Without a repeat, each case is one request.
    if (!clients.has(token)) {
      try {
        clients.set(token, clientFor(t, server, { retries: 0 }, token));
      } catch (error) {
        if (!(error instanceof sdk.ConfigError)) throw error;
        throw new Left("a token that the client refuses");
      }
    }
    return clients.get(token);
  };
  const sendSigned = ({ token, path, json }) => people[token].send(path, json);
  return { clientOf, sendSigned };
}

function prepare(source, clientOf) {
  if (source.raw) throw new Left("raw");
  if (OTHER_PATHS.includes(pathOf(source))) throw new Left("no operation for the address");
  // The client sends a value of its own, and compares it.
  source.headers = (source.headers ?? []).filter(
    ([name, value]) => name !== "Honk-Request-Check" || !/^[0-9a-f]{32}$/.test(value),
  );
  if (source.name.startsWith("floats: ") && source.parts) {
    // Later cases need this change. The client writes the same number with fewer digits.
    source.json = JSON.parse(bodyOf(source));
    source.headers = [];
  }
  if (CHANGES.includes(source.name)) {
    // The client selects its keys itself.
    source.headers = source.headers.filter(([name]) => name !== "Idempotency-Key");
  }
  // First the token, which takes its header out of the case.
  const client = clientOf(source);
  return { client, action: actionOf(source) };
}

async function send(client, { name, path, answer }, action) {
  try {
    return { status: 200, body: await action(client) };
  } catch (error) {
    if (error instanceof sdk.ConfigError) {
      // The client saw the problem before the server, which must refuse it too. For the server, 0
      // is the id of a missing record.
      const refusals = path.includes("id=0&") ? [400, 404, 413] : [400, 413];
      assert.ok(refusals.includes(answer.status), name);
      return { status: answer.status, body: null };
    }
    if (!(error instanceof sdk.HonkError)) throw error;
    assert.notEqual(error.status, null, `${name}: ${error}`);
    assert.equal(error.constructor, kindOf(error), name);
    return { status: error.status, body: ofError(error) };
  }
}

async function check(t, name) {
  const { cases, options = [], other } = read(name);
  const server = await start(t, options, []);
  const second = other && (await start(t, options, other));
  const earlier = new Map();
  const counts = {};
  const count = (what) => {
    counts[what] = (counts[what] ?? 0) + 1;
  };
  const failures = [];
  for (const source of cases) {
    const { answer, times = 1 } = source;
    assert.ok(Object.keys(source).every((member) => MEMBERS.includes(member)), source.name);
    assert.ok(Object.keys(answer).every((member) => ANSWER_MEMBERS.includes(member)), source.name);
    if (source.signed) {
      // The client cannot sign, but later cases need the change.
      const { status, body } = await server.sendSigned(source);
      await second?.sendSigned(source);
      const wrong = problems(answer, status, body);
      if (wrong.length) failures.push(`${source.name}: ${status} ${JSON.stringify(body)}`);
      count("signed, without the client");
      continue;
    }
    // The second server needs the case as it was.
    const copy = structuredClone(source);
    let ready;
    try {
      ready = prepare(source, server.clientOf);
    } catch (error) {
      if (!(error instanceof Left)) throw error;
      count(error.message);
      continue;
    }
    let got;
    for (let at = 0; at < times; at += 1) got = await send(ready.client, source, ready.action);
    count(got.body ? "sent" : "refused by the client");
    const wrong = got.body ? problems(answer, got.status, got.body) : [];
    const text = withoutId(source, got.body);
    if ((earlier.get(answer.same_as) ?? text) !== text) wrong.push("not the same as earlier");
    if (second) {
      const again = await send(second.clientOf(copy), source, ready.action);
      if (!isDeepStrictEqual(samePart(again), samePart(got))) {
        wrong.push("hidden data changes the answer");
      }
    }
    earlier.set(source.name, text);
    const { status, body } = got;
    if (wrong.length) {
      failures.push(`${source.name}: ${wrong.join("; ")}\n    ${status} ${JSON.stringify(body)}`);
    }
  }
  t.diagnostic(`${name}: ${JSON.stringify(counts)}`);
  assert.equal(failures.length, 0, `${name}.json\n${failures.join("\n")}`);
  assert.ok(counts.sent || name === "connection");
}

const files = readdirSync(CASES).filter((file) => file.endsWith(".json"));

// The folder also has other files, so it can be there without a case.
test("the repository has the cases", () => assert.ok(files.length > 1, "no cases"));

test("the copy of the cases has no damage", () => {
  const lines = readFileSync(new URL("SHA256SUMS", CASES), "utf8").trimEnd().split("\n");
  assert.ok(lines.length > files.length);
  for (const line of lines) {
    const [digest, name] = line.split("  ");
    const data = readFileSync(new URL(name, CASES));
    assert.equal(createHash("sha256").update(data).digest("hex"), digest, name);
  }
});

for (const name of files.map((file) => file.slice(0, -".json".length)).sort()) {
  if (name === "setup") continue;
  if (OTHER_FILES.includes(name)) {
    test(`${name}.json has keys that the client selects itself`, () => {
      const isKey = ([header]) => header === "Idempotency-Key";
      assert.ok(read(name).cases.some(({ headers = [] }) => headers.some(isKey)));
    });
  } else {
    test(`${name}.json`, (t) => check(t, name));
  }
}
