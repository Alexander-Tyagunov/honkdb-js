// The errors. The names of the codes are those of the HTTP API.

/** What the server said about an error. It can have values of the request or of a record. */
export class ServerMessage {
  // Private fields, because a log shows all others.
  #message;
  #hint;

  constructor(message, hint, position, start, end) {
    this.#message = message;
    this.#hint = hint;
    // The number of the change with the problem, starting with 1.
    this.position = position;
    this.start = start;
    this.end = end;
    Object.freeze(this);
  }

  get message() {
    return this.#message;
  }

  get hint() {
    return this.#hint;
  }

  /** Returns the place of the error as indexes of the JavaScript string `query`, or `null`. */
  placeIn(query) {
    if (this.start === null || this.end === null) return null;
    // The server counts bytes of UTF-8.
    const bytes = Buffer.from(query, "utf8");
    return [this.start, this.end].map((at) => bytes.subarray(0, at).toString("utf8").length);
  }
}

/**
 * The base of all errors of this package. The text has only the operation, the code and the status.
 * The text of the server can have data, so only `serverMessage()` returns it. `requestId` finds the
 * request in the log of the server.
 */
export class LobsterError extends Error {
  static defaultCode = "error";
  #server;

  constructor(code, more = {}) {
    const { operation = null, status = null, detail = null } = more;
    const { requestId = null, server = null } = more;
    super();
    this.code = code ?? new.target.defaultCode;
    this.operation = operation;
    this.status = status;
    this.detail = detail;
    this.requestId = requestId;
    this.#server = server;
    let text = operation ? `${operation}: ${this.code}` : this.code;
    if (status !== null) text += ` (status ${status})`;
    const message = detail ? `${text}: ${detail}` : text;
    Object.defineProperty(this, "message", { value: message, configurable: true, writable: true });
    // The stack got its first line before the text was complete.
    Error.captureStackTrace?.(this, new.target);
  }

  get name() {
    return this.constructor.name;
  }

  /** Returns what the server said. It can have data, so do not write it to a log. */
  serverMessage() {
    return this.#server;
  }
}

/** The settings of the client or an argument are not valid. Nothing was changed. */
export class ConfigError extends LobsterError {
  static defaultCode = "invalid_argument";
}

/** There is no connection to the server, or it broke during a read. */
export class ConnectionFailed extends LobsterError {
  static defaultCode = "connection_failed";
}

/** The time for the operation is over. */
export class RequestTimeout extends LobsterError {
  static defaultCode = "timeout";
}

/**
 * The `signal` of the caller stopped the operation. The name is `AbortError`, as in other programs.
 * With the code `unknown_outcome`, a write was already sent, and nobody knows if it is saved.
 */
export class RequestAborted extends LobsterError {
  static defaultCode = "aborted";

  get name() {
    return "AbortError";
  }
}

/** The token is not valid, or its role is not sufficient. */
export class AuthError extends LobsterError {
  static defaultCode = "not_allowed";
}

/** The server refused the request. Nothing was saved. */
export class RequestError extends LobsterError {
  static defaultCode = "request_refused";
}

/**
 * A role of the database would see or write a new field, so nothing was saved. A dry run shows
 * which roles. A person decides if they may use the field.
 */
export class RolesCanUseError extends RequestError {
  static defaultCode = "roles_can_use";
}

/**
 * The memory already has another note with this topic, so nothing was saved. The error does not
 * have the note. Read it with `recall`, and decide if a new one replaces it.
 */
export class NoteExistsError extends RequestError {
  static defaultCode = "note_exists";
}

/**
 * Another program changed the record after the read, so the server saved nothing. The values in
 * `expected` are not those of the record any more. Read the record again before you decide what to
 * write. The error has no values.
 */
export class RecordChangedError extends LobsterError {
  static defaultCode = "record_changed";
}

/**
 * The server is busy, or the token sent too many requests. Nothing was saved. The client already
 * repeated a read. It never repeats a write, but the caller can.
 */
export class BusyError extends LobsterError {
  static defaultCode = "busy";
}

/**
 * The write is saved, but the server cannot show its answer. Do not send it again. An earlier try
 * of this call saved it. Since then, the token lost a right that the answer needs. It is no
 * `RequestError` and no `UnknownOutcomeError`.
 */
export class SavedAnswerUnavailableError extends LobsterError {
  static defaultCode = "saved_answer_unavailable";
}

/** The server could not complete the request. */
export class ServerError extends LobsterError {
  static defaultCode = "internal";
}

/** The answer is not a valid answer of a LobsterDB server. */
export class ProtocolError extends LobsterError {
  static defaultCode = "invalid_answer";
}

/** The answer is over a limit of the client. The server has `result_too_large` for its own. */
export function tooLarge(what, limit, advice) {
  const shown = limit.toLocaleString("en");
  let detail = `the answer has too many ${what} for this client (limit ${shown})`;
  if (advice) detail += `. ${advice}`;
  return new ProtocolError("answer_too_large", { detail });
}

/**
 * A write was sent, and nobody knows if the server saved it. `reason` is the code of the problem.
 * It can also be a code of a later server that this package does not know.
 */
export class UnknownOutcomeError extends LobsterError {
  static defaultCode = "unknown_outcome";

  get reason() {
    // A sentence for the reader can follow the code.
    return this.detail?.split(".")[0] ?? null;
  }
}
