// The compiler checks this file, and nothing runs it. Each line after `@ts-expect-error` must fail.

import * as sdk from "honkdb";
import { Client, Param, type Change, type Value } from "honkdb";

type Is<T, A> = T extends A ? 1 : 2;
type Same<A, B> = (<T>() => Is<T, A>) extends <T>() => Is<T, B> ? true : false;
function same<A, B>(_: Same<A, B>): void {}

interface Product {
  name: string;
  price: string;
}

const signal = new AbortController().signal;
const client = new Client("https://db.example.com", "token", {
  ca: "authority",
  timeout: 1,
  fileTimeout: 1,
  connectTimeout: 1,
  retries: 0,
  maxConnections: 1,
  reuseConnections: false,
  maxValues: 1000,
});

export async function good(): Promise<void> {
  const params = { a: 1, b: 2n ** 60n, c: null, d: new Date(), e: ["x", 1], f: true };
  const plain = await client.query("products", params, { maxRows: 5n, zone: "UTC", signal });
  same<typeof plain.rows, Value[][]>(true);
  same<ReturnType<typeof plain.records>, Record<string, Value>[]>(true);
  const typed = await client.query<Product>("products", { p: new Param("money EUR", "1.50") });
  same<ReturnType<typeof typed.records>, Product[]>(true);
  same<typeof typed.stats.plan, string | null>(true);
  const changes: Change[] = [
    { op: "insert", collection: "products", record: { name: "Lamp", at: new Date(), n: 1n } },
    { op: "update", collection: "products", id: 1n, record: { tags: ["a", { b: null }] } },
    { op: "delete", collection: "products", id: "9007199254740993" },
    { op: "undo", change: 3 },
    { op: "create_collection", collection: "a", fields: [{ name: "n", type: "int" }] },
    { op: "remove_history" },
    { op: "add_fields", collection: "a", fields: [{ name: "m", type: "string", unique: true }] },
    { op: "add_fields", collection: "a", fields: [], fill: { m: 1n }, roles_can_use: true },
    { op: "rename_field", collection: "a", field: "m", to: "k" },
    { op: "rename_collection", collection: "a", to: "b", reuse_names: ["b"] },
    { op: "remember", topic: "a", text: "b", pinned: true, until: new Date(), replaces: 1 },
    { op: "forget", id: 1n, version: 2 },
    { op: "forget", id: "1", version: 2n },
    { op: "create_memory", collection: "memory" },
    { op: "create_memory" },
    { op: "remember", topic: "a", text: "b", links: [1n, "2"] },
    { op: "remember", topic: "a", text: "b", vector: { model: "m", values: [1] } },
  ];
  const saved = await client.write(changes, { reason: "x", timeout: 5, signal });
  same<typeof saved.insertedIds, (number | bigint | null)[]>(true);
  same<(typeof saved.defaults)[0]["id"], number | bigint>(true);
  same<typeof saved.change, number | null>(true);
  same<typeof saved.addedFields, sdk.AddedField[] | null>(true);
  same<typeof saved.secondLinks, sdk.SecondLink[] | null>(true);
  same<typeof saved.renamed, sdk.Renamed[] | null>(true);
  same<typeof saved.schemaKept, boolean | null>(true);
  same<typeof saved.note, string | null>(true);
  const tried = await client.dryRun(changes);
  same<typeof tried.outside, string | null>(true);
  same<typeof tried.rolesChanged, readonly string[] | null>(true);
  same<sdk.Renamed["field"], string | null>(true);
  same<typeof tried.addedFields, sdk.AddedField[] | null>(true);
  same<sdk.AddedField["visibleToRoles"], readonly string[] | boolean | null>(true);
  same<typeof tried.other, sdk.OtherMembers>(true);
  same<(typeof tried.records)[0]["after"], sdk.RecordValues | null>(true);
  same<typeof saved.notes, sdk.SavedNote[] | null>(true);
  same<typeof tried.notes, sdk.SavedNote<number | bigint | null>[] | null>(true);
  const options = { about: "a", until: "2027-01-01", replaces: 1n, reason: "x", timeout: 5 };
  const kept = await client.remember("a", "b", options);
  same<typeof kept.id, number | bigint>(true);
  const vector = new sdk.Vector("m", new Float32Array([1]));
  same<typeof vector.values, readonly number[]>(true);
  await client.remember("a", "b", { links: [kept.id], vector });
  await client.recall({ vector: new sdk.Vector("m", [1, 2]) });
  same<sdk.Note["links"], (number | bigint)[]>(true);
  await client.remember("a", "b", { about: "c", record: kept.id, cites: ["c/1"] });
  const way = await client.recall({ about: "c", record: 1n, ids: [kept.id], steps: true });
  same<typeof way.steps, sdk.RecallStep[]>(true);
  same<sdk.RecallStep["from"], number | null>(true);
  same<sdk.Note["record"], number | bigint | null>(true);
  const site = await client.content("pages", { path: "index", version: 1n }, { signal });
  same<(typeof site.answer)[string], sdk.ContentValue>(true);
  await client.content("find", { ...site.next, words: "a" });
  await client.content("a_later_question");
  const drafts = await client.content<{ documents: { path: string }[] }>("documents");
  same<typeof drafts.answer.documents, { path: string }[]>(true);
  await client.write([{ op: "publish", documents: [1], expected: null, sha256: "a" }]);
  same<typeof tried.content, { readonly [name: string]: sdk.ContentValue }[] | null>(true);
  const found = await client.recall({ text: "a", fromOthers: true, limit: 5, maxBytes: 5, signal });
  same<typeof found.notes, sdk.Note[]>(true);
  same<sdk.Note["about"], string | null>(true);
  const pattern = await client.tryPattern("a", { values: ["b"], timeout: 5 });
  same<typeof pattern.column, sdk.PatternColumn | null>(true);
  same<sdk.PatternExample["stopsAt"], number | null>(true);
  await client.tryPattern("a", { collection: "a", field: "b" });
  const rows = await client.export<{ id: number }>("a", { b: 1 }, { zone: "UTC", timeout: 5 });
  for await (const row of rows) same<typeof row, Value[]>(true);
  for await (const row of rows.records()) same<typeof row, { id: number }>(true);
  await rows.close();
  await using more = await client.export("a");
  same<typeof more.columns, readonly string[]>(true);
  const people = [
    { op: "insert", collection: "a", ref: "b", record: { c: 1 } },
    { op: "insert", collection: "a", record: { d: new sdk.Ref("b") } },
  ] as const;
  const create = { collection: "a", fields: [{ name: "c", type: "int" }] };
  const loaded = await client.load(people, { create, reason: "x", signal });
  same<typeof loaded.refs, ReadonlyMap<string, sdk.Int> | null>(true);
  same<typeof loaded.inserted, number>(true);
  const checked = await client.dryRunLoad(people, { create });
  same<typeof checked.rolesChanged, readonly string[] | null>(true);
  const schema = await client.schema({ timeout: 5 });
  same<typeof schema.history, sdk.SchemaHistory | null>(true);
  same<sdk.SchemaField["default"], sdk.Json>(true);
  same<sdk.ServerInfo["loadBytes"], number | null>(true);
  same<void, Awaited<ReturnType<typeof client.forget>>>(true);
  await client.forget(kept.id, kept.version, { reason: "x" });
  const page = await client.history({ collection: "products", id: 1, limit: 5 });
  same<typeof page.entries, sdk.HistoryEntry[]>(true);
  for await (const entry of client.iterateHistory({ pageSize: 5 })) {
    same<typeof entry, sdk.HistoryEntry>(true);
  }
  const file = { name: "a.txt", content: new Uint8Array(1), mediaType: "text/plain" };
  same<number | null, Awaited<ReturnType<typeof client.uploadFile>>>(true);
  await client.uploadFile("products", 1, "manual", file);
  await client.uploadFile("products", 1, "manual", { ...file, expected: sdk.NO_FILE });
  const old = await client.downloadFile("products", 1, "manual");
  if (old.sha256 !== null) {
    await client.uploadFile("products", 1, "manual", { ...file, expected: old.sha256 });
  }
  const info = await client.info({ timeout: 5 });
  same<typeof info.schemaChanges, readonly string[]>(true);
  same<typeof info.keySeconds, number | null>(true);
  same<typeof info.memory, boolean>(true);
  const inMemory = await client.downloadFile("products", 1, "manual");
  same<typeof inMemory.content, Uint8Array>(true);
  const inFile = await client.downloadFile("products", 1, "manual", { to: "x", timeout: 1 });
  same<typeof inFile.content, null>(true);
  same<sdk.BackupResult, Awaited<ReturnType<typeof client.backup>>>(true);
  same<[string, boolean, boolean], [Text, Flag, Flag]>(true);
  await using other = new Client("http://127.0.0.1:7600", "token");
  await other.close();
}
type Text = Awaited<ReturnType<typeof client.describe>>;
type Flag = Awaited<ReturnType<typeof client.health>> | Awaited<ReturnType<typeof client.ready>>;

export function errors(error: unknown): string | null {
  if (error instanceof sdk.UnknownOutcomeError) return error.reason;
  if (error instanceof sdk.HonkError) {
    same<typeof error.status, number | null>(true);
    const said = error.serverMessage();
    same<typeof said, sdk.ServerMessage | null>(true);
    const place = said?.placeIn("products") ?? null;
    same<typeof place, [start: number, end: number] | null>(true);
    return `${error.code} ${error.operation} ${error.detail} ${error.requestId} ${said?.hint}`;
  }
  const kinds: (typeof sdk.HonkError)[] = [
    sdk.AuthError,
    sdk.BusyError,
    sdk.ConfigError,
    sdk.ConnectionFailed,
    sdk.NoteExistsError,
    sdk.ProtocolError,
    sdk.RequestAborted,
    sdk.RequestError,
    sdk.RequestTimeout,
    sdk.RolesCanUseError,
    sdk.SavedAnswerUnavailableError,
    sdk.ServerError,
  ];
  return String(kinds.length);
}

/** Each kind stays a kind of its own, so that one `instanceof` does not hide the next one. */
export function kindOf(error: sdk.HonkError): string {
  if (error instanceof sdk.AuthError) return "auth";
  if (error instanceof sdk.RolesCanUseError) return "ask a person";
  if (error instanceof sdk.NoteExistsError) return "recall";
  if (error instanceof sdk.RequestError) return "refused";
  if (error instanceof sdk.BusyError) return `busy ${error.code}`;
  if (error instanceof sdk.RequestAborted) return `stopped ${error.code}`;
  if (error instanceof sdk.SavedAnswerUnavailableError) return "saved";
  if (error instanceof sdk.UnknownOutcomeError) return `open ${error.reason}`;
  if (error instanceof sdk.ProtocolError && error.code === "answer_too_large") return "less";
  return error.code;
}

export async function bad(): Promise<void> {
  // @ts-expect-error A token is necessary.
  new Client("https://db.example.com");
  // @ts-expect-error No option turns the check of the certificate off.
  new Client("https://db.example.com", "token", { rejectUnauthorized: false });
  // @ts-expect-error A time is a number.
  new Client("https://db.example.com", "token", { timeout: "5s" });
  // @ts-expect-error The options have no null.
  new Client("https://db.example.com", "token", { ca: null });
  // @ts-expect-error The name is maxRows.
  await client.query("products", {}, { max_rows: 5 });
  // @ts-expect-error The query is a text.
  await client.query(5);
  // @ts-expect-error A value must not be undefined.
  await client.query("products", { a: undefined });
  // @ts-expect-error An object has no type of HonkDB.
  await client.query("products", { a: {} });
  // @ts-expect-error A list has no lists in it.
  await client.query("products", { a: [[1]] });
  // @ts-expect-error A parameter has no type "json".
  new Param("json", "{}");
  // @ts-expect-error There is no such type.
  new Param("number", 1);
  // @ts-expect-error The changes are a list.
  await client.write({ op: "delete", collection: "products", id: 1 });
  // @ts-expect-error An insert needs a record.
  await client.write([{ op: "insert", collection: "products" }]);
  // @ts-expect-error A delete needs an id.
  await client.write([{ op: "delete", collection: "products" }]);
  // @ts-expect-error An export has no limit for the rows.
  await client.export("a", {}, { maxRows: 5 });
  // @ts-expect-error A load has only inserts, updates and deletes.
  await client.load([{ op: "undo", change: 1 }]);
  // @ts-expect-error A collection that got lost must not be undefined.
  await client.load([], { create: undefined });
  // @ts-expect-error A dry run has no reason.
  await client.dryRunLoad([], { reason: "x" });
  // @ts-expect-error A label is a text.
  new sdk.Ref(1);
  // @ts-expect-error A field needs its collection.
  await client.tryPattern("a", { field: "b" });
  // @ts-expect-error The name of the field must not be undefined.
  await client.tryPattern("a", { collection: "a", field: undefined });
  // @ts-expect-error The numbers and the model make a Vector.
  await client.recall({ vector: [1] });
  // @ts-expect-error A new name is necessary.
  await client.write([{ op: "rename_field", collection: "a", field: "b" }]);
  // @ts-expect-error The old names are a list.
  await client.write([{ op: "rename_collection", collection: "a", to: "b", reuse_names: "b" }]);
  // @ts-expect-error There is no such operation.
  await client.write([{ op: "drop", collection: "products" }]);
  // @ts-expect-error A value must not be undefined.
  await client.write([{ op: "insert", collection: "products", record: { name: undefined } }]);
  // @ts-expect-error A value must not be a function.
  await client.write([{ op: "insert", collection: "products", record: { name: () => 1 } }]);
  const expected = { status: "sent" };
  await client.write([{ op: "delete", collection: "bills", id: 1, expected }]);
  await client.write([{ op: "delete", collection: "bills", id: 1, expected: { status: null } }]);
  // @ts-expect-error The old values must not be null.
  await client.write([{ op: "delete", collection: "bills", id: 1, expected: null }]);
  // @ts-expect-error The old values must not be a list.
  await client.dryRun([{ op: "delete", collection: "bills", id: 1, expected: [expected] }]);
  // @ts-expect-error The old values must not be a text.
  await client.write([{ op: "delete", collection: "bills", id: 1, expected: "sent" }]);
  const none: null | sdk.WriteResult = await client.edit("bills", 1, ["status"], () => null);
  await client.edit("bills", 1, ["status"], ({ status }) => ({ status: status ?? "paid" }));
  await client.edit<{ n: number }>("bills", 1, ["n"], ({ n }) => ({ n: n + 1 }), { reason: "x" });
  // @ts-expect-error The result can be missing.
  none.change;
  // @ts-expect-error An insert has no old values.
  await client.write([{ op: "insert", collection: "bills", record: {}, expected }]);
  // @ts-expect-error The function must not be async.
  await client.edit("bills", 1, ["n"], async () => ({ n: 1 }));
  // @ts-expect-error The record has no such field.
  await client.edit<{ n: number }>("bills", 1, ["m"], () => null);
  // @ts-expect-error The function returns another field.
  await client.edit<{ n: number }>("bills", 1, ["n"], () => ({ m: 1 }));
  // @ts-expect-error A test run has no reason.
  await client.dryRun([], { reason: "x" });
  // @ts-expect-error The id is a whole number.
  await client.history({ collection: "products", id: "1" });
  // @ts-expect-error A file needs a name.
  await client.uploadFile("products", 1, "manual", { content: new Uint8Array(1) });
  // @ts-expect-error The content is bytes.
  await client.uploadFile("products", 1, "manual", { name: "a", content: "text" });
  const name = "a";
  const content = new Uint8Array(1);
  // @ts-expect-error A hash that is missing is not an upload that compares nothing.
  await client.uploadFile("products", 1, "manual", { name, content, expected: undefined });
  // @ts-expect-error A field without a file is NO_FILE.
  await client.uploadFile("products", 1, "manual", { name, content, expected: null });
  const { sha256 } = await client.downloadFile("products", 1, "manual");
  // @ts-expect-error An older server sends no hash.
  await client.uploadFile("products", 1, "manual", { name, content, expected: sha256 });
  const fields = [{ name: "m", type: "int" }];
  // @ts-expect-error A new field needs a type.
  await client.write([{ op: "add_fields", collection: "a", fields: [{ name: "m" }] }]);
  // @ts-expect-error The value for the records must not be null.
  await client.write([{ op: "add_fields", collection: "a", fields, fill: { m: null } }]);
  // @ts-expect-error The answer of a person is true or false.
  await client.write([{ op: "add_fields", collection: "a", fields, roles_can_use: null }]);
  // @ts-expect-error There is no such member.
  await client.write([{ op: "add_fields", collection: "a", fields, required: false }]);
  // @ts-expect-error A version is necessary.
  await client.forget(1);
  // @ts-expect-error A version that got lost is not a forget with any version.
  await client.write([{ op: "forget", id: 1, version: undefined }]);
  // @ts-expect-error The same, with null.
  await client.write([{ op: "forget", id: 1, version: null }]);
  // @ts-expect-error A write needs the version too.
  await client.write([{ op: "forget", id: 1 }]);
  // @ts-expect-error A filter that got lost is not one that is left out.
  await client.recall({ space: undefined });
  // @ts-expect-error A record that got lost is a note about all records.
  await client.remember("a", "b", { about: "c", record: undefined });
  // @ts-expect-error A member that got lost is not one that is left out.
  await client.content("pages", { path: undefined });
  // @ts-expect-error The question is a text.
  await client.content({ ask: "pages" });
  // @ts-expect-error The answer can be complete.
  (await client.content("pages")).next.after;
  // @ts-expect-error A note that lost its space is for everybody.
  await client.remember("a", "b", { space: undefined });
  // @ts-expect-error The same in a write.
  await client.write([{ op: "remember", topic: "a", text: "b", until: undefined }]);
  // @ts-expect-error A version that got lost is not a new note.
  await client.remember("a", "b", { replaces: undefined });
  // @ts-expect-error A note needs a text.
  await client.remember("a");
  // @ts-expect-error The names are those of JavaScript.
  await client.recall({ max_bytes: 5 });
  const dry = await client.dryRun([]);
  // @ts-expect-error A new note in a dry run has no id.
  await client.forget(dry.notes![0]!.id, 1);
  const { rows, columns } = await client.query("products");
  // @ts-expect-error A value of an answer has no known type.
  const text: string = rows[0]![0];
  // @ts-expect-error The answer does not change.
  columns[0] = text;
  const file = await client.downloadFile("products", 1, "manual", { to: "x" });
  // @ts-expect-error With "to", there is no content.
  file.content.length;
  const saved = await client.write([]);
  // @ts-expect-error A large id is a bigint.
  const id: number = saved.insertedIds[0]!;
  // @ts-expect-error The server can give no id.
  await client.downloadFile("products", saved.insertedIds[0], "manual");
  // @ts-expect-error The number of the change can be missing.
  id.toFixed(saved.change);
  // @ts-expect-error Only the package makes its results.
  new sdk.Result();
  // @ts-expect-error Only the package makes its errors.
  new sdk.HonkError("x");
  // @ts-expect-error The client does not show its token.
  client.token;
}
