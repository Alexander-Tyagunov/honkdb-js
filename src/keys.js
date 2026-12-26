// The key of a write, with which the client can send the same write again after a lost answer.

import { randomBytes } from "node:crypto";

import { Call, SAVED, isOfThisApi } from "./call.js";
import { clocks, isOver } from "./clocks.js";
import { readServerError, requestIdOf } from "./decode.js";
import {
  ConfigError,
  ConnectionFailed,
  ProtocolError,
  RequestAborted,
  SavedAnswerUnavailableError,
} from "./errors.js";
import * as requests from "./requests.js";

const MAX_TRIES = 3;
// The client asks the server again after this time.
const KEPT = 600_000;

/** What the server said about keys: for how many milliseconds it knows one, or `null`. */
export class Support {
  #found = null;

  put(time) {
    this.#found = { at: clocks.now(), time };
  }

  /** Returns `{ time }`, or `null` when the client must ask. */
  get() {
    const found = this.#found;
    if (!found || isOver(found.at, KEPT) || clocks.now().wall < found.at.wall) return null;
    return found;
  }
}

/**
 * A write with a key, when the server knows keys. After a lost answer, the client sends the same
 * bytes with the same key again. The server saves them one time.
 */
export class KeyedWrite extends Call {
  #support;
  #first = null;
  #key = null;
  #time = null;
  #checks = [];
  #tries = 0;
  #answer = null;
  #lost = null;

  constructor(request, options, limits, support) {
    super(request, options, limits);
    this.#support = support;
  }

  look() {
    const kept = this.#lost ? null : this.#support.get();
    if (!kept) return requests.keyTime(this.request.operation);
    this.#use(kept.time);
    return null;
  }

  looked(time) {
    this.#support.put(time);
    if (!this.#lost) this.#use(time);
    else if (time === null) throw this.#lost;
    else this.#time = Math.min(time, this.#time);
  }

  notLooked(source) {
    // The question ends with the time and the signal of the write, so the reason is here.
    const error = this.known(this.signal.aborted ? this.signal.reason : source);
    if (this.#lost) throw error instanceof RequestAborted ? this.unknown(error) : this.#lost;
    // An answer without the value of the request gives an error without a status.
    if (![403, 404].includes(error.status)) throw error;
    this.#support.put(null);
  }

  #use(time) {
    if (time === null) return;
    let key = null;
    try {
      key = randomBytes(16).toString("base64url");
      // All random values exist before the first byte goes out.
      this.#checks = Array.from({ length: MAX_TRIES }, () => randomBytes(16).toString("hex"));
    } catch {
      throw new ConfigError("no_random_values", {
        operation: this.request.operation,
        detail: "the system gave no random values, so nothing was sent",
      });
    }
    this.#time = time;
    this.#key = () => key;
  }

  answer() {
    this.#answer = super.answer(this.#checks.pop());
    return this.#answer;
  }

  headers() {
    return this.#key ? ["Idempotency-Key", this.#key()] : [];
  }

  get isLate() {
    const here = clocks.now();
    const first = this.#first;
    this.#first ??= here;
    if (first && (isOver(first, this.#time / 2) || here.wall < first.wall)) return true;
    return super.isLate;
  }

  get hasKey() {
    return this.#key !== null;
  }

  finish(answer) {
    this.#checkSaved(answer);
    // Any other error of a later try says nothing about the first one.
    if (this.#lost && answer.status !== 200) throw this.#lost;
    return super.finish(answer);
  }

  /** Does the server say that an earlier try saved the write? It knows it only by the key. */
  #checkSaved(answer) {
    const { status } = answer;
    if (!this.#key || status !== 409 || !isOfThisApi(answer)) return;
    const { code, message } = readServerError(answer);
    if (code !== SAVED) return;
    throw new SavedAnswerUnavailableError(null, {
      operation: this.request.operation,
      status,
      detail: "the write is saved, but its answer cannot be shown. Do not send it again",
      requestId: requestIdOf(answer),
      server: message,
    });
  }

  failed(source) {
    if (!this.wasSent) return super.failed(source);
    const error = this.known(source);
    if (error instanceof RequestAborted) throw this.unknown(error);
    this.#tries += 1;
    this.#lost ??= this.unknown(error);
    if (!this.#key || this.#tries >= MAX_TRIES || !this.#isLost(error)) throw this.#lost;
    this.needsNew = true;
    const wait = Math.random() * 100 * 2 ** this.#tries;
    if (wait >= this.left()) throw this.#lost;
    return { wait };
  }

  /** Is there no answer of the server? Any answer with the value of the request is one. */
  #isLost(error) {
    if (error instanceof ConnectionFailed) return error.code !== "certificate_refused";
    // The answer gets its status only after the look at the value.
    return error instanceof ProtocolError && (this.#answer.status === 0 || this.#answer.isCut);
  }
}
