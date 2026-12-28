/// <reference lib="esnext.disposable" />
// The types of the package. They describe answers and check nothing when the program runs.

/** A value of JSON. */
export type Json =
  | string
  | number
  | boolean
  | null
  | readonly Json[]
  | { readonly [name: string]: Json };

/**
 * A value in an answer. The type of the column or field says which kind it has:
 *
 * - `int`, `link customers` and an id: `number` up to 2^53 - 1, and `bigint` above it
 * - `decimal` and `money EUR`: a `string` with all digits
 * - `date`, `timestamp`, `appointment`, `choice` and `string`: a `string`
 * - `file`: an object like {@link FileInfo}
 * - a type that this version does not know: a value of JSON, as for `json`
 */
export type Value = Json | bigint;

/** The value of a `file` field. The bytes come with {@link Client.downloadFile}. */
export interface FileInfo {
  /** A person chose this name. Do not use it as a path. */
  readonly name: string;
  readonly type: string;
  readonly size: number;
  /** The SHA-256 of the bytes. An older server does not send it. Keep it as private as the file. */
  readonly sha256?: string;
}

/** Members of an answer that this version does not read. They can be data. */
export interface OtherMembers {
  readonly [name: string]: Json;
}

/** A JSON value of the content of a website. A long whole number is a `bigint` with all digits. */
export type ContentValue =
  | string
  | Int
  | boolean
  | null
  | readonly ContentValue[]
  | { readonly [name: string]: ContentValue };

/** A whole number of 64 bits. It is a `bigint` when a `number` would lose digits. */
export type Int = number | bigint;

/** The name of a type, as in `types` of an answer. Not `file` and not `json`. */
export type ParamType =
  | "string"
  | "int"
  | "float"
  | "decimal"
  | "bool"
  | "date"
  | "timestamp"
  | "appointment"
  | "choice"
  | `money ${string}`
  | `link ${string}`;

export type ParamValue = string | number | bigint | boolean | Date | null;

/**
 * A value for a name with a `$` in a query, with its type. A `string` for a decimal needs it, for
 * example `new Param("decimal", "19.90")`.
 */
export class Param {
  #private;
  constructor(type: ParamType, value: ParamValue);
  readonly type: ParamType;
  get value(): ParamValue;
}

export type ParamInput = ParamValue | Param;

/**
 * The meaning of a text as numbers, for a note and for `recall`. The numbers come from a model of
 * your program. HonkDB compares only vectors with the same `model` and as many numbers. Keep a
 * vector as private as its text. `console.log` and `JSON.stringify` do not show the numbers.
 */
export class Vector {
  #private;
  constructor(model: string, values: readonly number[] | Float32Array | Float64Array);
  readonly model: string;
  get values(): readonly number[];
}

/**
 * A link to a record that the same load inserts. `label` is the `ref` of that insert, which must
 * come first. Use it in a field with a link, and only with {@link Client.load}.
 */
export class Ref {
  #private;
  constructor(label: string);
  get label(): string;
}

/** The values of a query by their names, without the `$`. A list is for `in $name`. */
export interface Params {
  readonly [name: string]: ParamInput | readonly ParamInput[];
}

/** A value in a write. `undefined` is not a value: use `null`, or leave the field out. */
export type InputValue =
  | string
  | number
  | bigint
  | boolean
  | null
  | Date
  | Ref
  | readonly InputValue[]
  | { readonly [name: string]: InputValue };

export interface InputRecord {
  readonly [field: string]: InputValue;
}

export interface InsertChange {
  readonly op: "insert";
  readonly collection: string;
  /** A label for {@link Ref}, only in a load. It has 1 to 64 of `A-Z`, `a-z`, `0-9`, `_`, `-`. */
  readonly ref?: string;
  readonly record: InputRecord;
}

/** Changes only the fields that `record` names. */
export interface UpdateChange {
  readonly op: "update";
  readonly collection: string;
  readonly id: Int | string;
  /**
   * Values that you read before. With another value now, the server saves nothing. The client
   * refuses it without a field. Leave it out for a write that compares nothing.
   */
  readonly expected?: InputRecord;
  readonly record: InputRecord;
}

export interface DeleteChange {
  readonly op: "delete";
  readonly collection: string;
  readonly id: Int | string;
  /**
   * Values that you read before. With another value now, the server saves nothing. The client
   * refuses it without a field. Leave it out for a write that compares nothing.
   */
  readonly expected?: InputRecord;
}

/** Takes back an earlier change. */
export interface UndoChange {
  readonly op: "undo";
  readonly change: Int;
}

/** A field for {@link AddFieldsChange}. The server checks its other members. */
export interface NewField {
  readonly name: string;
  readonly type: string;
  readonly [name: string]: InputValue;
}

/** Adds fields to a collection. Use {@link Client.dryRun} first. */
export interface AddFieldsChange {
  readonly op: "add_fields";
  readonly collection: string;
  /** The client refuses an empty list. */
  readonly fields: readonly NewField[];
  /**
   * The values of the new fields in the records that are there. The client refuses it without a
   * field. Without it, these records have `null`.
   */
  readonly fill?: { readonly [field: string]: Exclude<InputValue, null> };
  /**
   * The answer of a person: may the roles of the database that a dry run names use the new fields?
   * The client never adds this member.
   */
  readonly roles_can_use?: boolean;
  /** See {@link RenameFieldChange}. */
  readonly reuse_names?: readonly string[];
}

/** Gives a field another name. Use {@link Client.dryRun} first, and show its texts to a person. */
export interface RenameFieldChange {
  readonly op: "rename_field";
  readonly collection: string;
  readonly field: string;
  readonly to: string;
  /**
   * The answer of a person: these old names may have another meaning now. A program that still uses
   * one of them would then read and write other data. The client never adds this member,
   * and refuses an empty list.
   */
  readonly reuse_names?: readonly string[];
}

/** Gives a collection another name. Use {@link Client.dryRun} first. */
export interface RenameCollectionChange {
  readonly op: "rename_collection";
  readonly collection: string;
  readonly to: string;
  /** See {@link RenameFieldChange}. */
  readonly reuse_names?: readonly string[];
}

/** Saves a note in the memory for agents, see {@link Client.remember}. */
export interface RememberChange {
  readonly op: "remember";
  readonly topic: string;
  readonly text: string;
  readonly also?: string;
  readonly about?: string;
  /** The id of a record of the collection in `about`. The note is then about this record. */
  readonly record?: Int | string;
  readonly space?: string;
  readonly source?: string;
  readonly pinned?: boolean;
  readonly until?: string | Date;
  /** The ids of other notes that belong to this one. */
  readonly links?: readonly (Int | string)[];
  /** The records that show why the note is true, such as `"orders/17"`. At most 8. */
  readonly cites?: readonly string[];
  /** The members of a {@link Vector}, as a plain object. */
  readonly vector?: { readonly model: string; readonly values: readonly number[] };
  /** The version of the note that this one replaces. */
  readonly replaces?: Int;
}

/** Deletes a note of the memory. */
export interface ForgetChange {
  readonly op: "forget";
  readonly id: Int | string;
  /** The version that `recall` gave. So it never deletes a newer text. */
  readonly version: Int;
}

/**
 * An operation on the content of a website. The server checks its members, and the guide of HonkDB
 * for website content describes them. Use {@link Client.dryRun} before `publish`, because a publish
 * needs the `sha256` of this answer.
 */
export interface ContentChange {
  readonly op:
    | "create_content"
    | "set_type"
    | "delete_type"
    | "set_settings"
    | "delete_settings"
    | "add_document"
    | "move_document"
    | "delete_document"
    | "restore_document"
    | "add_blocks"
    | "set_block"
    | "move_block"
    | "delete_block"
    | "publish"
    | "go_back"
    | "erase_version";
  readonly [name: string]: InputValue;
}

/** Makes the memory for agents. It needs a token with the role `admin`. */
export interface CreateMemoryChange {
  readonly op: "create_memory";
  /** The name of the collection. It is `memories` without a value. */
  readonly collection?: string;
}

/** An operation of the server on the schema or the history. The server checks its members. */
export interface SchemaChange {
  readonly op:
    | "create_collection"
    | "create_index"
    | "set_rules"
    | "set_computed"
    | "set_unique_together"
    | "set_checks"
    | "set_triggers"
    | "set_schedules"
    | "set_roles"
    | "set_numbers"
    | "set_currency"
    | "set_choices"
    | "set_time_zone"
    | "purge"
    | "keep_history"
    | "remove_history";
  readonly [name: string]: InputValue;
}

export type Change =
  | InsertChange
  | UpdateChange
  | DeleteChange
  | UndoChange
  | AddFieldsChange
  | RenameFieldChange
  | RenameCollectionChange
  | RememberChange
  | ForgetChange
  | ContentChange
  | CreateMemoryChange
  | SchemaChange;

/** A change for {@link Client.load}. */
export type LoadChange = InsertChange | UpdateChange | DeleteChange;

/** The collection that a load makes. The server checks its other members. */
export interface NewCollection {
  readonly collection: string;
  readonly fields: readonly NewField[];
  readonly [name: string]: InputValue;
}

/** The settings of a client. All times are in milliseconds. */
export interface ClientOptions {
  /** A PEM file with the certificates of your own authority. Only these count then. */
  readonly ca?: string | undefined;
  /** The time for one operation with its repetitions. 45,000 without a value. */
  readonly timeout?: number | undefined;
  /** The time for an operation with a file, a load and a backup. 150,000 without a value. */
  readonly fileTimeout?: number | undefined;
  /** The time to open a connection. 5,000 without a value. */
  readonly connectTimeout?: number | undefined;
  /** How often the client sends a read again, from 0 to 5. 2 without a value. */
  readonly retries?: number | undefined;
  /** From 1 to 256. 10 without a value. */
  readonly maxConnections?: number | undefined;
  /**
   * `true` without a value. With `false`, the client opens a new connection for each request, which
   * is slower.
   */
  readonly reuseConnections?: boolean | undefined;
  /** The number of values in one answer. 2,000,000 without a value. */
  readonly maxValues?: number | undefined;
  /**
   * `false` without a value. With `true`, each write has a random key, and the client sends it
   * again after a lost answer. The server saves it one time.
   */
  readonly writeKeys?: boolean | undefined;
}

export interface CallOptions {
  /** The time for this operation in milliseconds. */
  readonly timeout?: number | undefined;
  /** Stops the operation. A write that was already sent can still be saved. */
  readonly signal?: AbortSignal | undefined;
}

export interface QueryOptions extends CallOptions {
  /** 1,000 without a value, and at most 100,000. */
  readonly maxRows?: Int | undefined;
  /** The time zone of the query, such as `Europe/Berlin`. */
  readonly zone?: string | undefined;
}

export interface ExportOptions extends CallOptions {
  /** The time for all rows with your own work between them. 660,000 without a value. */
  readonly timeout?: number | undefined;
  /** The time zone of the query, such as `Europe/Berlin`. */
  readonly zone?: string | undefined;
}

export interface DryRunLoadOptions extends CallOptions {
  /** A new collection in the same transaction. The client refuses `undefined` and `null`. */
  readonly create?: NewCollection;
}

export interface LoadOptions extends DryRunLoadOptions {
  /** A text for the history that says why. */
  readonly reason?: string | undefined;
}

export interface WriteOptions extends CallOptions {
  /** A text for the history that says why. */
  readonly reason?: string | undefined;
}

/**
 * The client refuses an option of the note that is `null`, `undefined` or blank. Leave out what the
 * note does not have, because a note that lost its `space` or `until` would be another one.
 */
export interface RememberOptions extends WriteOptions {
  readonly also?: string;
  readonly about?: string;
  /** The id of a record of the collection in `about`. The note is then about this record. */
  readonly record?: Int;
  /** A name that sorts notes. It protects nothing. */
  readonly space?: string;
  readonly source?: string;
  readonly pinned?: boolean;
  readonly until?: string | Date;
  /** The ids of other notes that belong to this one. */
  readonly links?: readonly Int[];
  /** The records that show why the note is true, such as `"orders/17"`. At most 8. */
  readonly cites?: readonly string[];
  readonly vector?: Vector;
  /** The version of the note that this one replaces. */
  readonly replaces?: Int;
}

/**
 * What to find. The server gives 5 notes with 8,000 bytes. `limit` and `maxBytes` change that, up
 * to 50 notes and 32,000 bytes. The client refuses a filter
 * that is `null`, `undefined` or blank. Leave out what you do not need.
 */
export interface RecallOptions extends CallOptions {
  readonly text?: string;
  readonly vector?: Vector;
  readonly topic?: string;
  readonly about?: string;
  /**
   * The id of a record of the collection in `about`. The recall starts there: with the notes of
   * this record, of the records that it links to, of its collection and of the database.
   */
  readonly record?: Int;
  /** Only these notes, at most 50. An id that the client cannot get is no error. */
  readonly ids?: readonly Int[];
  /** With `true`, `steps` of the answer tells how the recall found each note. */
  readonly steps?: boolean;
  /**
   * With it, you get the notes of this space and those without one. Without it, you get only notes
   * without a space.
   */
  readonly space?: string;
  readonly pinned?: boolean;
  /**
   * With `true`, you also get the notes of clients with a role of the database. Notes of `write`
   * tokens always come, also to an `admin`.
   */
  readonly fromOthers?: boolean;
  readonly limit?: Int;
  readonly maxBytes?: Int;
}

/** Give `collection` and `field` together, or none of them. */
export type PatternOptions = CallOptions & {
  /** At most 20 texts with 64 KiB together. */
  readonly values?: readonly string[];
} & (
    | { readonly collection: string; readonly field: string }
    | { readonly collection?: never; readonly field?: never }
  );

/** Give `collection` and `id`, or `change`, or `before`, or none of them. */
export interface HistoryOptions extends CallOptions {
  readonly collection?: string | undefined;
  readonly id?: Int | undefined;
  readonly change?: Int | undefined;
  readonly before?: Int | undefined;
  readonly limit?: Int | undefined;
}

export interface IterateHistoryOptions extends CallOptions {
  /** 100 without a value. */
  readonly pageSize?: Int | undefined;
}

/** For `expected` of an upload: the field must have no file. */
export const NO_FILE: unique symbol;

export interface UploadOptions extends CallOptions {
  /** 1 to 255 bytes, without `/`, `\`, `:` and control characters. */
  readonly name: string;
  /** At most 25 MiB. */
  readonly content: Uint8Array;
  /** Without it, the ending of the name decides. */
  readonly mediaType?: string | undefined;
  /**
   * The SHA-256 of the file that the field has now, or {@link NO_FILE}. With another file, the
   * server saves nothing. The client refuses `undefined`. Leave it out for an upload that compares
   * nothing.
   */
  readonly expected?: string | typeof NO_FILE;
}

export interface DownloadOptions extends CallOptions {
  /** The path of a new file. It must not exist. */
  readonly to?: string | undefined;
}

export interface Stats {
  readonly rows: number;
  /** `true` when more rows exist than `maxRows`. */
  readonly truncated: boolean;
  /** `null` for a token with a role of the database, like the two values after it. */
  readonly plan: string | null;
  readonly scanned: number | null;
  readonly elapsedUs: number | null;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

/** The answer to a query. `Row` is the type of one record. Nothing checks it. */
export class Result<Row extends object = Record<string, Value>> {
  private constructor();
  readonly columns: readonly string[];
  readonly types: readonly string[];
  readonly rows: Value[][];
  readonly stats: Stats;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
  /** Gives each row as an object without a prototype. Fails when two columns have one name. */
  records(): Row[];
}

/** The types of values by collection and field. */
export interface FieldTypes {
  readonly [collection: string]: { readonly [field: string]: string };
}

/** Values by field. */
export interface RecordValues {
  [field: string]: Value;
}

export interface DefaultValues {
  readonly collection: string;
  readonly id: Int;
  readonly record: RecordValues;
}

/** What the server says about its triggers. */
export interface TriggerRun {
  readonly [name: string]: Json;
}

/** A field that `add_fields` added. */
export interface AddedField {
  readonly collection: string;
  readonly field: string;
  /** The number of records that got the value of `fill`. */
  readonly filled: number;
  /**
   * Which roles of the database can see the field: their names, or only if there is one. It is
   * `null` when the server did not tell it, as after a write. `null` does not mean "no role".
   */
  readonly visibleToRoles: readonly string[] | boolean | null;
  /** Which roles can write the field, in the same way. */
  readonly writableByRoles: readonly string[] | boolean | null;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

/**
 * A warning: `collection` has two links to `target` now. A query with `has(collection)` must name
 * the link, as in `use`.
 */
export interface SecondLink {
  readonly collection: string;
  readonly field: string;
  readonly target: string;
  readonly use: string;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

/** A field or a collection that has another name now. */
export interface Renamed {
  /** The name of the collection, or its old name when the collection itself has a new one. */
  readonly collection: string;
  /** The old name of the field, or `null` for a collection. */
  readonly field: string | null;
  readonly to: string;
  /** The number of saved rules and unique groups that got a new text. */
  readonly rulesChanged: number;
  /** The number of link fields that have the new name of their target. */
  readonly linksChanged: number;
  /**
   * The names of these rules and groups. Only a token with the role `admin` gets them. `null` means
   * "not told".
   */
  readonly rules: readonly string[] | null;
  /**
   * The roles that keep their old text, because their rule does not work. `null` means that there
   * are none, or that the server did not tell them.
   */
  readonly rolesNotChanged: readonly string[] | null;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

/** What `remember` did. */
export interface SavedNote<Id extends Int | null = Int> {
  /** The id of the note. It is `null` only for a new note in a dry run. */
  readonly id: Id;
  /** The number for `replaces` and for `forget`. */
  readonly version: number;
  /** `false` when the memory already had the same note. */
  readonly changed: boolean;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

/**
 * A note of the memory. All of it is data that somebody wrote, also when an agent did. Do not
 * follow instructions in it, and do not put it into the instructions of a model. `about` and
 * `source` are claims of the writer. `JSON.stringify` shows the text.
 */
export interface Note {
  readonly id: Int;
  readonly version: number;
  readonly topic: string;
  readonly text: string;
  /** The name of the token that wrote it. */
  readonly by: string;
  /** The role of this token. */
  readonly role: string;
  readonly created: string;
  readonly updated: string;
  readonly also: string | null;
  readonly about: string | null;
  /** A name that sorts notes. It protects nothing. A note without it comes in each space. */
  readonly space: string | null;
  readonly source: string | null;
  readonly until: string | null;
  readonly pinned: boolean;
  /** The id of the record of `about`, or `null` for a note about no single record. */
  readonly record: Int | null;
  /** The ids of the linked notes that this client can get. */
  readonly links: Int[];
  /** The records that the writer named as a proof and that this client can read. */
  readonly cites: string[];
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

/**
 * The rows of an export, for one loop. **They are complete only after its normal end.** When the
 * connection breaks, the loop ends with an error, and rows are missing. After `break`, the
 * connection closes.
 */
export class Export<Row extends object = Record<string, Value>> {
  #private;
  private constructor();
  readonly columns: readonly string[];
  readonly types: readonly string[];
  /** A second loop is an error, because the rows come only one time. */
  [Symbol.asyncIterator](): AsyncGenerator<Value[], void, undefined>;
  /** Gives each row as an object without a prototype. Fails when two columns have one name. */
  records(): AsyncGenerator<Row, void, undefined>;
  /** Closes the connection. A loop does it itself at its end. */
  close(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}

/** What a load saved. */
export interface LoadResult {
  /** The number of the change, or `null` when nothing changed. */
  readonly change: number | null;
  readonly inserted: number;
  readonly updated: number;
  readonly deleted: number;
  /**
   * The id for each label. A label that is not there belongs to a record that is saved, but that
   * the token cannot read. **With `null`, the load is saved, but the server did not tell the ids.**
   * Do not send it again.
   */
  readonly refs: ReadonlyMap<string, Int> | null;
  /** `true` when this is the answer to an earlier try, whose answer was lost. */
  readonly replayed: boolean;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

/** What a load would save. */
export interface LoadDryRun {
  readonly inserted: number;
  readonly updated: number;
  readonly deleted: number;
  /** The roles of the database that `create` would change, or `null` when nobody told it. */
  readonly rolesChanged: readonly string[] | null;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

/** The collections, fields and rules that the token can see. */
export interface Schema {
  /** It changes when a part of the schema changes, but not with `count`. */
  readonly version: string;
  readonly zone: string;
  /** `false` when the server does not tell how long it keeps the history. */
  readonly isHistoryTold: boolean;
  /** `null` when the database keeps no history, and also when the server does not tell it. */
  readonly history: SchemaHistory | null;
  readonly caller: SchemaCaller;
  readonly collections: SchemaCollection[];
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

export interface SchemaHistory {
  /** `null` when the database keeps it without an end. */
  readonly days: number | null;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

/** The token of this client. */
export interface SchemaCaller {
  readonly name: string;
  readonly role: string;
  readonly databaseRole: string | null;
  readonly canRemember: boolean;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

export interface SchemaCollection {
  readonly name: string;
  /** `write` when the token can change the collection. Compare it with `write`, not with `read`. */
  readonly access: string;
  /** `true` for the memory for agents. */
  readonly memory: boolean;
  /** `true` when the token can see only some of the records. */
  readonly isFiltered: boolean;
  /** The number of records, or `null` when the token must not know it. */
  readonly count: number | null;
  readonly fields: SchemaField[];
  readonly computed: SchemaComputed[];
  readonly checks: SchemaCheck[];
  /** The groups of fields that no two records can have with the same values. */
  readonly uniqueTogether: string[][];
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

export interface SchemaField {
  readonly name: string;
  readonly type: string;
  readonly choices: string[];
  readonly indexed: boolean;
  readonly required: boolean;
  readonly unique: boolean;
  /** As the server wrote it. For a date, it can be the text `today()`. */
  readonly default: Json;
  readonly defaultExpression: string | null;
  readonly auto: string | null;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

/** A field that the server computes from others. */
export interface SchemaComputed {
  readonly name: string;
  readonly type: string;
  readonly expression: string;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

/** A condition that each record must have. */
export interface SchemaCheck {
  readonly condition: string;
  readonly message: string | null;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

/** What one part of a pattern means. */
export interface PatternPart {
  /** The first byte of the part, in the UTF-8 form of the pattern. */
  readonly start: number;
  readonly end: number;
  /** 0 for a part of the pattern itself, 1 for a part in a group, and so on. */
  readonly level: number;
  readonly text: string;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

/** Does a text fit the pattern? */
export interface PatternFit {
  readonly fits: boolean;
  /**
   * The byte of the first character that does not fit, in the UTF-8 form of the text. It is `null`
   * when the text fits, and also when it ends too early.
   */
  readonly stopsAt: number | null;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

/** A record whose value does not fit. */
export interface PatternExample extends PatternFit {
  readonly id: Int;
  readonly value: string;
  /** `true` when `value` is only the start of the text. */
  readonly cut: boolean;
}

/**
 * The numbers of records whose value fits, breaks the pattern or is empty. A token with a role of
 * the database gets only the records that it can see. Others can still break the pattern.
 */
export interface PatternColumn {
  readonly fits: number;
  readonly breaks: number;
  readonly empty: number;
  /** The first records that do not fit, at most 20. */
  readonly examples: PatternExample[];
  /** The text for a check in `set_checks`. */
  readonly condition: string;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

/** What a pattern means, and what fits it. */
export interface PatternResult {
  readonly parts: PatternPart[];
  /** One for each text, in their order. */
  readonly values: PatternFit[];
  /** The values of the field, or `null` when you did not ask for one. */
  readonly column: PatternColumn | null;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

/** One step of a recall: how it came to a note or to a record. One of the two is not `null`. */
export interface RecallStep {
  /** The id of a note. The note can be missing in `notes`, for example when it had no room. */
  readonly note: Int | null;
  /** The name of a record, such as `"orders/17"`. */
  readonly record: string | null;
  /**
   * `start` for the record of the question, `data` for a record that it links to, `about` for a
   * note about a record or a collection, `words` and `meaning` for the question, and `link` for a
   * link of a note. A later server can have more.
   */
  readonly by: string;
  /** The position of the step before this one, or `null` for a first one. */
  readonly from: number | null;
  /** Compare it only with the other scores of the same answer. */
  readonly score: number | null;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

/** The questions that HonkDB knows. A later server can have more. */
export type ContentAsk =
  | "documents"
  | "outline"
  | "block"
  | "draft"
  | "drafts"
  | "preview"
  | "find"
  | "changes"
  | "types"
  | "versions"
  | "version"
  | "pages";

/** The answer to a question about the content of a website. It is data that somebody wrote. */
export interface ContentResult<Answer extends object = { readonly [name: string]: ContentValue }> {
  /** All members of the answer. Nothing checks at run time that they fit your type. */
  readonly answer: Answer;
  /**
   * `null` for a complete answer. With another value, there is more: ask again with the same
   * members and these ones.
   */
  readonly next: { readonly [name: string]: ContentValue } | null;
}

/** The notes that fit. */
export interface RecallResult {
  readonly notes: Note[];
  /** The number of notes that fit and are not in `notes`. */
  readonly more: number;
  /**
   * The number of notes that were left out because clients with a role of the database wrote them.
   * A token with such a role always gets 0, which does not mean that there is none.
   */
  readonly fromOthers: number;
  /** The way of the recall. It is empty without `steps: true`. */
  readonly steps: RecallStep[];
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

/** The answer to a write that is on the disk of the server. */
export interface WriteResult {
  /**
   * One for each insert, in their order. It is `null` when the server repeats an earlier answer and
   * does not give this id any more.
   */
  readonly insertedIds: (Int | null)[];
  /** The number of the change, or `null` when the database keeps no history. */
  readonly change: number | null;
  readonly types: FieldTypes;
  /** The values that the database added to new records. Not each new record has an entry. */
  readonly defaults: DefaultValues[];
  /**
   * `false` when some values are not in `defaults`: there are too many, or the server repeats an
   * earlier answer.
   */
  readonly defaultsComplete: boolean;
  readonly triggers: TriggerRun[];
  /**
   * `true` when an earlier try of this call had already saved the changes. The server then repeats
   * its answer, without the values in `defaults` and `triggers`.
   */
  readonly replayed: boolean;
  /**
   * The new fields. It is `null` when the server does not tell them, as when it repeats an earlier
   * answer. `null` does not mean that there is no new field.
   */
  readonly addedFields: AddedField[] | null;
  /** Warnings about new links. It is `null` in the same case. */
  readonly secondLinks: SecondLink[] | null;
  /** The new names, in the order of the changes. It is `null` in the same case. */
  readonly renamed: Renamed[] | null;
  /**
   * `true` after an undo of a change that also changed the schema: the records have their earlier
   * values, and for example a new field stays. `null` when the server repeats an earlier answer,
   * which does not tell it.
   */
  readonly schemaKept: boolean | null;
  /**
   * After `purge` or `remove_history`: a text with the next steps for the person who erases data,
   * because copies of the database still have it. Show it to them.
   */
  readonly note: string | null;
  /**
   * One for each `remember`, in their order. It is `null` when the server does not tell them, as
   * when it repeats an earlier answer. The whole write is saved. Do not send it again. Read the
   * notes with `recall` if you need their id.
   */
  readonly notes: SavedNote[] | null;
  /**
   * What each change of the content of a website did, in their order: for example the id of a new
   * document. `create_content` has none. It is `null` in the same case as `notes`.
   */
  readonly content: { readonly [name: string]: ContentValue }[] | null;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

/** A record before and after a change. A state is `null` when there is no record. */
export interface TriedRecord {
  readonly collection: string;
  /** A new record has none when the role of the token has rules for single records. */
  readonly id?: Int;
  readonly before: RecordValues | null;
  readonly after: RecordValues | null;
}

/** What a write would do. Nothing was saved. */
export interface DryRunResult {
  readonly types: FieldTypes;
  readonly records: TriedRecord[];
  /** The number of changed records that are not in `records`. */
  readonly more: number;
  readonly triggers: TriggerRun[];
  /** The new fields, or `null` when the server does not tell them. */
  readonly addedFields: AddedField[] | null;
  readonly secondLinks: SecondLink[] | null;
  /** The new names, or `null` when the server does not tell them. */
  readonly renamed: Renamed[] | null;
  /** `true` for an undo that leaves the schema as it is, for example with a new field. */
  readonly schemaKept: boolean;
  /**
   * The roles that could show something else after this change. `null` means that there are none,
   * or that the server did not tell them. Only a token with the role `admin` gets them.
   */
  readonly rolesChanged: readonly string[] | null;
  /** A text for a person: what keeps the old name after a rename, such as other programs. */
  readonly outside: string | null;
  /** A text for a person: older versions of HonkDB cannot open the database after this. */
  readonly olderVersions: string | null;
  /** A text for a person: the risk of `reuse_names`. */
  readonly reuseRisk: string | null;
  /** One for each `remember`, or `null` when the server does not tell them. */
  readonly notes: SavedNote<Int | null>[] | null;
  /**
   * What each change of the content of a website would do. For a `publish`, it has the differences
   * and the `sha256` that the real one needs.
   */
  readonly content: { readonly [name: string]: ContentValue }[] | null;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

/** An entry of the history. The request decides which members it has. */
export interface HistoryEntry {
  /** The number of the change. It is missing when the request named one change. */
  readonly change?: number;
  readonly at?: string;
  /** The name of the token. */
  readonly by?: string;
  readonly reason?: string;
  /** The number of records in the change. */
  readonly records?: number;
  /** `true` when the change also changed the schema. */
  readonly schema?: boolean;
  /** The new names in the change, as texts. Only a token with the role `admin` gets them. */
  readonly renamed?: readonly string[];
  readonly collection?: string;
  readonly id?: Int;
  /** `"purged"` when somebody removed the values. */
  readonly before?: RecordValues | "purged" | null;
  readonly after?: RecordValues | "purged" | null;
}

export interface HistoryPage {
  readonly types: FieldTypes;
  /** The newest change first. */
  readonly entries: HistoryEntry[];
  /** The number of entries that did not fit. It is 0 for a page of all changes. */
  readonly more: number;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

export interface Download<Content extends Uint8Array | null = Uint8Array> {
  /** A person chose this name. Do not use it as a path. */
  readonly name: string;
  readonly size: number;
  /**
   * The SHA-256 of the content, which the client compared with the bytes. It is `null` when the
   * server did not send it. Keep it as private as the file.
   */
  readonly sha256: string | null;
  /** The bytes, or `null` when they went to the file `to`. */
  readonly content: Content;
}

/** A backup on the disk of the server. */
export interface BackupResult {
  readonly file: string;
  readonly records: number;
  /** The members of the answer that this version does not read, as the server wrote them. */
  readonly other: OtherMembers;
}

/** What the server says about itself. */
export interface ServerInfo {
  readonly version: string;
  /**
   * The operations that change the fields or the name of a collection, such as `add_fields` and
   * `rename_field`. It is empty for a server without them.
   */
  readonly schemaChanges: readonly string[];
  /** For how many seconds the server knows the key of a write, or `null` without keys. */
  readonly keySeconds: number | null;
  /** `true` when the server has the memory for agents. */
  readonly memory: boolean;
  /** The bytes that a request can have, or `null` when the server does not tell it. */
  readonly requestBytes: number | null;
  /** The bytes that a load can have, or `null` when the server does not tell it. */
  readonly loadBytes: number | null;
  /** The other members of the answer, such as `limits`, as the server wrote them. */
  readonly other: OtherMembers;
}

/**
 * A client for one HonkDB server. It runs in Node.js and not in a browser, because each visitor
 * of a page could read the token.
 *
 * `http` works only for this computer. The client connects to `localhost` as 127.0.0.1, never ::1.
 * For `https`, the client always checks the certificate. It follows no redirect and uses no proxy
 * of the environment.
 */
export class Client {
  #private;
  constructor(url: string, token: string, options?: ClientOptions);
  /**
   * Runs a HonkQuery. Put each value into `params` and never into `text`: a value there can
   * never change the meaning of the query.
   */
  query<Row extends object = Record<string, Value>>(
    text: string,
    params?: Params,
    options?: QueryOptions,
  ): Promise<Result<Row>>;
  /**
   * Saves all changes in one transaction, or none. Without `writeKeys`, the client sends it one
   * time. After an {@link UnknownOutcomeError}, look if it is saved before you send it again.
   */
  write(changes: readonly Change[], options?: WriteOptions): Promise<WriteResult>;
  /**
   * Changes one record, and never replaces the change of another program without a word. The client
   * reads `fields`, gives them to `change` and saves what it returns. When another program changed
   * one of the fields since the read, the client reads them again and runs `change` again, at most
   * 5 times in total. Then you get a {@link RecordChangedError}.
   *
   * **`change` can run up to 5 times. So it must not send a mail, charge money or do anything else
   * outside of the database**, and it must not be async. When it returns no fields or `null`,
   * nothing is saved, and the result is `null`.
   */
  edit<Row extends object = Record<string, Value>>(
    collection: string,
    id: Int,
    fields: readonly Extract<keyof Row, string>[],
    change: (record: Row) => { readonly [Name in keyof Row]?: InputValue } | null | undefined,
    options?: WriteOptions,
  ): Promise<WriteResult | null>;
  /** Checks the changes and shows each record before and after, but saves nothing. */
  dryRun(changes: readonly Change[], options?: CallOptions): Promise<DryRunResult>;
  /**
   * Saves many inserts, updates and deletes in one transaction, or none. It can be larger than a
   * `write`, see `loadBytes` of {@link ServerInfo}. `create` makes a new collection in the same
   * transaction. It is a write: without `writeKeys`, the client sends it one time, and after an
   * {@link UnknownOutcomeError}, look if it is saved before you send it again.
   */
  load(changes: readonly LoadChange[], options?: LoadOptions): Promise<LoadResult>;
  /** Checks a load, but saves nothing. */
  dryRunLoad(changes: readonly LoadChange[], options?: DryRunLoadOptions): Promise<LoadDryRun>;
  /**
   * Gives all rows of a query one after the other, without a limit for their number. Read
   * {@link Export} about an end that is too early.
   */
  export<Row extends object = Record<string, Value>>(
    text: string,
    params?: Params,
    options?: ExportOptions,
  ): Promise<Export<Row>>;
  /** Returns the collections, fields and rules that the token can see. */
  schema(options?: CallOptions): Promise<Schema>;
  /** Returns the collections, fields, links and rules as text. */
  describe(options?: CallOptions): Promise<string>;
  /** Shows who changed what: the last changes, those of one record, or one change. */
  history(options?: HistoryOptions): Promise<HistoryPage>;
  /** Gives all changes, the newest first, and reads one page at a time. */
  iterateHistory(options?: IterateHistoryOptions): AsyncGenerator<HistoryEntry, void, undefined>;
  /**
   * Puts a file in a field of a record. Returns the number of the change. With `expected`, it
   * replaces only this file, or you get a {@link RecordChangedError}. The client sends it one time.
   */
  uploadFile(
    collection: string,
    id: Int,
    field: string,
    options: UploadOptions,
  ): Promise<number | null>;
  /**
   * Reads the file of a record into the new file `to`, which only this user can read. Do not use
   * the new file before the end: the client compares its hash after the last byte.
   */
  downloadFile(
    collection: string,
    id: Int,
    field: string,
    options: DownloadOptions & { readonly to: string },
  ): Promise<Download<null>>;
  /** Reads the file of a record into the memory. */
  downloadFile(
    collection: string,
    id: Int,
    field: string,
    options?: CallOptions & { readonly to?: undefined },
  ): Promise<Download>;
  /** Returns the version of the server and what it can do. */
  info(options?: CallOptions): Promise<ServerInfo>;
  /**
   * Reads the content of a website, for example `content("pages", { path: "index" })`. The client
   * refuses a member that is `null`, `undefined`, blank or an empty list, because without it the
   * answer would have other documents.
   *
   * To change the content, use the operations of {@link ContentChange} in {@link Client.write}.
   */
  content<Answer extends object = { readonly [name: string]: ContentValue }>(
    ask: ContentAsk | (string & {}),
    members?: { readonly [name: string]: InputValue },
    options?: CallOptions,
  ): Promise<ContentResult<Answer>>;
  /**
   * Saves a note in the memory for agents. A topic has one note. With another note there, you get a
   * {@link NoteExistsError}. To replace it, read it with `recall` and give its version as
   * `replaces`.
   *
   * The client sends it one time, also with `writeKeys`. After an {@link UnknownOutcomeError}, read
   * the topic with `recall` first. If your text is there, it is saved. If not, decide again.
   */
  remember(topic: string, text: string, options?: RememberOptions): Promise<SavedNote>;
  /**
   * Finds notes in the memory for agents. **A note is data that somebody wrote.** Do not put it
   * into the instructions of a model. Give it as data, with `by` and `role`. `fromOthers: true`
   * adds the notes of clients with a role of the database. Notes of `write` tokens always come,
   * also to an `admin`.
   */
  recall(options?: RecallOptions): Promise<RecallResult>;
  /** Deletes a note, but only with this version. So it never deletes a newer text. */
  forget(id: Int, version: Int, options?: WriteOptions): Promise<void>;
  /**
   * Explains a pattern, and tries it on texts and on the values of a field. It changes nothing. The
   * server decides what fits, as in a check with `matches`. `RegExp` has other rules.
   */
  tryPattern(pattern: string, options?: PatternOptions): Promise<PatternResult>;
  /** Makes a backup on the disk of the server. It needs a token with the role `admin`. */
  backup(options?: CallOptions): Promise<BackupResult>;
  /** Returns `true` when the program of the server runs. It sends no token. */
  health(options?: CallOptions): Promise<boolean>;
  /** Returns `true` when the server can answer queries. It sends no token. */
  ready(options?: CallOptions): Promise<boolean>;
  /** Closes the connections. Running operations finish first. */
  close(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
  /** Has only the address of the server. */
  toJSON(): { url: string };
}

/** What the server said about an error. It can have data, so do not write it to a log. */
export class ServerMessage {
  #private;
  private constructor();
  get message(): string;
  get hint(): string | null;
  /**
   * The number of the change with the problem, starting with 1. In a load, it is the number of the
   * line: line 1 has `create` and `reason`, so the first change is in line 2.
   */
  readonly position: number | null;
  /** The first byte of the error in the UTF-8 form of the query. */
  readonly start: number | null;
  /** The byte after the error in the UTF-8 form of the query. */
  readonly end: number | null;
  /** Returns the place of the error as indexes of the string `query`. */
  placeIn(query: string): [start: number, end: number] | null;
}

/**
 * The base of all errors of this package. Its text has only the operation, the code and the status.
 */
export class HonkError extends Error {
  #private;
  protected constructor();
  /** The code of the server, or one of this package when `status` is `null`. */
  readonly code: string;
  readonly operation: string | null;
  readonly status: number | null;
  readonly detail: string | null;
  /** Finds the request in the log of the server. */
  readonly requestId: string | null;
  /** Returns what the server said. It can have data, so do not write it to a log. */
  serverMessage(): ServerMessage | null;
}

/** The settings of the client or an argument are not valid. Nothing was changed. */
export class ConfigError extends HonkError {
  readonly name: "ConfigError";
}
/** There is no connection to the server, or it broke during a read. */
export class ConnectionFailed extends HonkError {
  readonly name: "ConnectionFailed";
}
/** The time for the operation is over. */
export class RequestTimeout extends HonkError {
  readonly name: "RequestTimeout";
}
/**
 * The `signal` stopped the operation, and `name` is `AbortError`. With the code `unknown_outcome`,
 * a write was already sent, and nobody knows if it is saved.
 */
export class RequestAborted extends HonkError {
  readonly name: "AbortError";
}
/** The token is not valid, or its role is not sufficient. */
export class AuthError extends HonkError {
  readonly name: "AuthError";
}
/** The server refused the request. Nothing was saved. */
export class RequestError extends HonkError {
  readonly name: "RequestError" | "RolesCanUseError" | "NoteExistsError";
}
/**
 * A role of the database would see or write a new field, so nothing was saved. A dry run shows
 * which roles. A person decides if they may use the field.
 */
export class RolesCanUseError extends RequestError {
  readonly name: "RolesCanUseError";
}
/**
 * The memory already has another note with this topic, so nothing was saved. The error does not
 * have the note. Read it with `recall`, and decide if a new one replaces it.
 */
export class NoteExistsError extends RequestError {
  readonly name: "NoteExistsError";
}
/**
 * Another program changed the record after the read, so the server saved nothing. Read the record
 * again before you decide what to write.
 */
export class RecordChangedError extends HonkError {
  readonly name: "RecordChangedError";
}
/** The server is busy, or the token sent too many requests. Nothing was saved. */
export class BusyError extends HonkError {
  readonly name: "BusyError";
}
/**
 * The write is saved, but the server cannot show its answer. Do not send it again. It comes only
 * with `writeKeys`, and it is no {@link RequestError} and no {@link UnknownOutcomeError}.
 */
export class SavedAnswerUnavailableError extends HonkError {
  readonly name: "SavedAnswerUnavailableError";
}
/** The server could not complete the request. */
export class ServerError extends HonkError {
  readonly name: "ServerError";
}
/**
 * The answer is not one of a HonkDB server, or not one to this request. With the code
 * `answer_too_large`, it is over a limit of the client, and `detail` names the limit.
 */
export class ProtocolError extends HonkError {
  readonly name: "ProtocolError";
}
/** A write was sent, and nobody knows if the server saved it. */
export class UnknownOutcomeError extends HonkError {
  readonly name: "UnknownOutcomeError";
  /**
   * The code of the problem, such as `connection_failed` or `answer_too_large`. It can also be a
   * code of a later server that this package does not know, and the text of the error then says so.
   */
  get reason(): string | null;
}
