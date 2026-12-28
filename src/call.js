// One operation with its attempts: which errors there are, and when to try again.

import { randomBytes } from "node:crypto";

import { clocks, isOver } from "./clocks.js";
import { readServerError, requestIdOf } from "./decode.js";
import {
  AuthError,
  BusyError,
  ConnectionFailed,
  HonkError,
  NoteExistsError,
  ProtocolError,
  RecordChangedError,
  RequestAborted,
  RequestError,
  RequestTimeout,
  RolesCanUseError,
  ServerError,
  UnknownOutcomeError,
} from "./errors.js";
import { Answer, CHECK_FAILED } from "./connection.js";
import { ExportAnswer } from "./export.js";
import { checkSignal, checkTime } from "./settings.js";
import { follow } from "./wait.js";

const MAX_WAIT = 10_000;
// With one of these codes, the contract promises that a write is not saved.
export const NOT_SAVED = new Set(
  (
    "invalid_request invalid_query invalid_input invalid_value unknown_name unauthorized " +
    "forbidden not_allowed not_found record_not_found method_not_allowed request_timeout " +
    "id_exists not_unique broken_link backup_running no_backup_dir cursor_expired key_reused " +
    "record_changed roles_can_use note_exists request_too_large wrong_host required " +
    "check_failed query_too_large query_timeout result_too_large write_too_large " +
    "rate_limited busy disk_full same_name owner_only name_retired too_many_renames " +
    "no_views already_used role_in_use wrong_signature no_content content_exists"
  ).split(" "),
);
// An earlier try with the same key saved the write. Without a key, it says nothing clear.
export const SAVED = "saved_answer_unavailable";
// The other codes of the contract.
export const OPEN = new Set(["internal", SAVED]);

// The text of the server can have data, so it does not go into the text of the error.
const NEW_CODE =
  ". This client does not know the code, so the write can be saved. serverMessage() has the text " +
  "of the server";

function refusal({ operation }, answer) {
  const { status } = answer;
  let { code, message } = readServerError(answer);
  let Kind = ServerError;
  let detail = null;
  if (status < 400) {
    // Also the error for a redirect, which could take the token to another server.
    Kind = ProtocolError;
    code = status >= 300 ? "redirect_refused" : null;
  } else if (status === 401 || status === 403) {
    Kind = AuthError;
    code ??= status === 401 ? "unauthorized" : null;
  } else if (status === 408) {
    Kind = RequestTimeout;
    code ??= "request_timeout";
  } else if (status === 429 || status === 503) {
    Kind = BusyError;
    code ??= status === 429 ? "rate_limited" : null;
  } else if (status === 409 && code === "record_changed") {
    Kind = RecordChangedError;
  } else if (status === 409 && code === "note_exists") {
    Kind = NoteExistsError;
    detail = "nothing was saved. Read the note with recall before you replace it";
  } else if (status === 409 && code === "roles_can_use") {
    Kind = RolesCanUseError;
    detail =
      "nothing was saved. Roles of the database would see or write a new field, and a person " +
      "decides that";
  } else if (status < 500) {
    Kind = RequestError;
  } else if (status === 507) {
    code ??= "disk_full";
  }
  const requestId = requestIdOf(answer);
  return new Kind(code, { operation, status, detail, requestId, server: message });
}

/** A code of another version of the API could have another meaning. */
export const isOfThisApi = ({ headers }) => headers.get("honk-api-version") === "1";

/**
 * Is it an error of HonkDB that says that nothing was saved? A proxy between the client and the
 * server can send the same status after the server saved the data, so the status is not sufficient.
 * A code that this client does not know can mean anything.
 */
function saysNotSaved(answer) {
  const { code } = readServerError(answer);
  if (!NOT_SAVED.has(code) || !isOfThisApi(answer)) return false;
  const { status } = answer;
  if (status >= 400 && status < 500) return true;
  return (status === 503 && code === "busy") || (status === 507 && code === "disk_full");
}

/** Gives an error of this package the name of its operation, when it has none. */
function inOperation(source, operation) {
  // Any other error comes from an answer that this package did not expect. After a write, the
  // caller must also then get an error that says that the data is perhaps saved.
  const isKnown = source instanceof HonkError;
  const unread = "the answer is not readable";
  const error = isKnown ? source : new ProtocolError(null, { detail: unread });
  if (error.operation) return error;
  const { code, status, detail, requestId } = error;
  return new error.constructor(code, {
    operation,
    status,
    detail,
    requestId,
    server: error.serverMessage(),
  });
}

/** Decides if there is another attempt. Use `stop` when the operation is over. */
export class Call {
  wasSent = false;
  /** After an answer to another request, the next attempt opens a connection of its own. */
  needsNew = false;
  /** The connection of an export, or `null`. */
  kept = null;
  #controller = new AbortController();
  #start = clocks.now();
  #time;
  #end;
  #timer;
  #release = null;
  #retries;
  #count = 0;
  #maxValues;
  #reuse;
  #value;

  constructor(request, { timeout, signal }, limits) {
    this.request = request;
    const usual = request.isFile ? limits.fileTimeout : (request.time ?? limits.timeout);
    const time = timeout === undefined ? usual : checkTime(timeout);
    const outer = checkSignal(signal);
    const most = request.isLook ? 1 : limits.retries;
    this.#retries = request.canRetry ? Math.min(most, limits.retries) : 0;
    this.#maxValues = limits.maxValues;
    this.#reuse = limits.reuseConnections;
    this.#time = time;
    this.#end = performance.now() + time;
    // The reason of the caller stays out of the error, because it can be any value.
    if (outer) this.#release = follow(outer, () => this.#controller.abort(new RequestAborted()));
    this.#timer = setTimeout(() => this.#controller.abort(new RequestTimeout()), time);
  }

  /** It comes when the time is over or when the caller stops the operation. */
  get signal() {
    return this.#controller.signal;
  }

  stop() {
    clearTimeout(this.#timer);
    this.#release?.();
  }

  /** The program reads the rest of the answer from this connection, see `readParts`. */
  keep(rest) {
    if (!rest) return;
    this.kept = rest;
    // The connection keeps the program alive while it waits for a row, and nothing else does.
    this.#timer.unref();
  }

  /** Throws when the time is over, also when the timer did not run yet. */
  checkTime() {
    if (this.left() <= 0) throw new RequestTimeout();
  }

  left() {
    return this.#end - performance.now();
  }

  /** Returns a request that must go out before the next attempt, or `null`. */
  look() {
    return null;
  }

  /** The additional headers of the next attempt, as a list of names and values. */
  headers() {
    return [];
  }

  /** Comes directly before the first byte goes out. An error stops the attempt. */
  beforeSend() {
    if (!this.isLate) return;
    const { operation } = this.request;
    const detail = `nothing was ${operation === "edit" ? "saved" : "sent"}`;
    throw new RequestTimeout(null, { operation, detail: this.wasSent ? null : detail });
  }

  /** Looks at both clocks. A computer that slept must not send an old request. */
  get isLate() {
    return isOver(this.#start, this.#time);
  }

  // A new value for each attempt. Thus a late answer to the last one does not fit either.
  answer(check = randomBytes(16).toString("hex")) {
    const { maxAnswer, isFile, isExport } = this.request;
    if (isExport) return new ExportAnswer(maxAnswer, this.#maxValues, check);
    return new Answer(maxAnswer, this.#maxValues, check, isFile);
  }

  /** Did the server get a key with which it knows this write again? */
  get hasKey() {
    return false;
  }

  /**
   * Reads the value of the answer. Returns `true` if the answer is from HonkDB and its
   * connection can have another request.
   */
  accept(answer) {
    if (answer.status !== 200) return readServerError(answer).code !== null && this.#reuse;
    // The server repeats only the answer to a write with a key.
    if (!this.hasKey) answer.headers.delete("honk-replayed");
    this.#value = this.request.decode(answer);
    return this.#reuse;
  }

  /** Returns `{ value }`, or `{ wait }` with the time until the next attempt, or throws. */
  finish(answer) {
    const { request } = this;
    if (answer.status === 200) return { value: this.#value };
    const error = refusal(request, answer);
    if (request.changesData && !saysNotSaved(answer)) {
      const { code } = readServerError(answer);
      const isNew = code !== null && !NOT_SAVED.has(code) && !OPEN.has(code);
      throw this.unknown(error, isNew ? NEW_CODE : "");
    }
    if (![429, 503].includes(answer.status) || request.isLook) throw error;
    return this.#wait(error, answer.headers.get("retry-after"));
  }

  /** Returns the error as one of this package, with the name of the operation. */
  known(source) {
    return inOperation(source, this.request.operation);
  }

  /** Returns `{ wait }` with the time until the next attempt, or throws. */
  failed(source) {
    const error = this.known(source);
    if (this.request.changesData && this.wasSent) throw this.unknown(error);
    if (error.code === CHECK_FAILED && !this.needsNew) {
      this.needsNew = true;
      return this.#wait(error);
    }
    if (!(error instanceof ConnectionFailed) || error.code === "certificate_refused") throw error;
    if (this.request.isLook) {
      // The server can close an idle connection at any time. Thus only a request that went out gets
      // another attempt, and not one that found no server.
      if (!this.wasSent) throw error;
      this.needsNew = true;
    }
    return this.#wait(error);
  }

  /** Returns the error for a write that went out without a clear answer. */
  unknown(error, more = "") {
    const { operation } = this.request;
    if (error instanceof RequestAborted) {
      return new RequestAborted(UnknownOutcomeError.defaultCode, { operation });
    }
    return new UnknownOutcomeError(null, {
      operation,
      status: error.status,
      detail: error.code + more,
      requestId: error.requestId,
      server: error.serverMessage(),
    });
  }

  #wait(error, retryAfter = "") {
    if (this.#count >= this.#retries) throw error;
    let wait = Math.random() * 100 * 2 ** this.#count;
    // All waiting clients get the same number, so each adds its own part.
    if (/^[0-9]{1,6}$/.test(retryAfter)) wait += Number(retryAfter) * 1000;
    if (wait > MAX_WAIT || wait >= this.left()) throw error;
    this.#count += 1;
    return { wait };
  }
}
