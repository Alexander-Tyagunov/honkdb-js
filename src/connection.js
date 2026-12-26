// The way to the server: node:http with connections that this file opens and checks itself.

import { createHash } from "node:crypto";
import { Agent, request as startRequest } from "node:http";
import { isIP, connect as connectPlain } from "node:net";
import { connect as connectTls } from "node:tls";

import {
  ConfigError,
  ConnectionFailed,
  LobsterError,
  ProtocolError,
  tooLarge,
} from "./errors.js";
import { waitFor } from "./wait.js";

// The server closes an idle connection after 10 s.
const IDLE_TIME = 5000;
const MAX_HEAD = 32 << 10;
const MAX_EARLY = 4;
// The headers of the contract without those of LobsterDB, and those that a proxy for TLS adds.
const USUAL = new Set([
  "cache-control",
  "connection",
  "content-disposition",
  "content-length",
  "content-security-policy",
  "content-type",
  "date",
  "deprecation",
  "keep-alive",
  "retry-after",
  "server",
  "strict-transport-security",
  "sunset",
  "via",
  "www-authenticate",
  "x-content-type-options",
]);
const KEEP_ALIVE = /^timeout=[0-9]{1,5}(?:, ?max=[0-9]{1,5})?$/i;
const CHECK = "lobster-request-check";
export const CHECK_FAILED = "request_check_failed";
const CHECK_DETAIL =
  "the answer does not have the value of this request. " +
  "The server must support Lobster-Request-Check";
const SINGLE = [
  "content-length",
  "transfer-encoding",
  "content-type",
  "content-encoding",
  "lobster-file-sha256",
];

/** Only the code of a system error stays, because its text can have an address. */
function codeOf(value) {
  return /^[A-Z][A-Z0-9_]{1,63}$/.test(value) ? value : null;
}

function failed(error) {
  if (error instanceof LobsterError) return error;
  const code = codeOf(error?.code);
  // The parser of Node.js uses these codes.
  if (code?.startsWith("HPE_")) return wrong("this is not a valid answer of HTTP/1.1");
  return new ConnectionFailed(null, { detail: code });
}

function certificateRefused(reason) {
  return new ConnectionFailed("certificate_refused", { detail: codeOf(reason) });
}

function wrong(detail) {
  return new ProtocolError(null, { detail });
}

/** Checks the name again, without the older rules for certificates that have no list of names. */
function hasName(socket, host) {
  const certificate = socket.getPeerX509Certificate();
  if (!certificate) return false;
  return isIP(host)
    ? certificate.checkIP(host) !== undefined
    : certificate.checkHost(host, { subject: "never" }) !== undefined;
}

/** Opens a connection. No byte of a request is sent before all checks are done. */
function open({ isTls, host, address, port }, secureContext, time, done) {
  const place = { host: address, port, noDelay: true };
  const socket = isTls
    ? connectTls({
        ...place,
        secureContext,
        // Without this value, NODE_TLS_REJECT_UNAUTHORIZED could stop the checks.
        rejectUnauthorized: true,
        ALPNProtocols: ["http/1.1"],
        servername: isIP(host) ? "" : host,
      })
    : connectPlain(place);
  const onError = (error) => {
    const reason = isTls && socket.authorizationError;
    end(reason ? certificateRefused(String(reason.code ?? reason)) : failed(error));
  };
  const onClose = () => end(new ConnectionFailed(null, { detail: "ECONNRESET" }));
  const timer = setTimeout(() => end(new ConnectionFailed("connect_timeout")), time);
  let isOver = false;
  function end(error) {
    if (isOver) return;
    isOver = true;
    clearTimeout(timer);
    if (error) {
      // The two functions stay, because an error without one would end the program.
      socket.destroy();
      done(error);
    } else {
      socket.off("error", onError);
      socket.off("close", onClose);
      done(null, socket);
    }
  }
  socket.on("error", onError);
  socket.on("close", onClose);
  socket.once(isTls ? "secureConnect" : "connect", () => {
    if (isTls && !(socket.authorized && hasName(socket, host))) {
      end(certificateRefused("ERR_TLS_CERT_ALTNAME_INVALID"));
    } else if (!isTls && socket.remoteAddress !== address) {
      end(new ConfigError("invalid_url", { detail: "http is only for this computer" }));
    } else {
      end(null);
    }
  });
  return socket;
}

/** Nobody asked, so these bytes could become the answer to the next request. */
function refuseData() {
  this.destroy();
}

/** An agent of its own uses no proxy from the environment. Only the global one does. */
class Connections extends Agent {
  #endpoint;
  #secureContext;
  #connectTimeout;
  #isClosed = false;

  constructor(endpoint, secureContext, { maxConnections, connectTimeout }) {
    super({ keepAlive: true, maxSockets: maxConnections, maxFreeSockets: maxConnections });
    this.#endpoint = endpoint;
    this.#secureContext = secureContext;
    this.#connectTimeout = connectTimeout;
  }

  get isClosed() {
    return this.#isClosed;
  }

  get idle() {
    return Object.values(this.freeSockets).flat();
  }

  createConnection({ current }, done) {
    current.socket = open(this.#endpoint, this.#secureContext, this.#connectTimeout, done);
  }

  keepSocketAlive(socket) {
    if (this.#isClosed || socket.readableLength || !super.keepSocketAlive(socket)) return false;
    socket.setTimeout(IDLE_TIME, refuseData);
    socket.on("data", refuseData);
    return true;
  }

  reuseSocket(socket, request) {
    socket.setTimeout(0, refuseData);
    socket.off("data", refuseData);
    super.reuseSocket(socket, request);
  }

  closeIdle() {
    for (const socket of this.idle) socket.destroy();
  }

  close() {
    this.#isClosed = true;
    this.closeIdle();
  }
}

/**
 * Refuses an answer to another request, and one that two programs could read in two ways. `answer`
 * gets the status and the headers only after the first check.
 */
function checkHead(answer, response) {
  const { rawHeaders, statusCode: status } = response;
  const headers = new Map();
  const checks = [];
  let isDouble = false;
  const isKnown = status >= 200 && status <= 599;
  if (response.httpVersion !== "1.1" || !isKnown) throw wrong("this is not an answer of HTTP/1.1");
  for (let at = 0; at < rawHeaders.length; at += 2) {
    const name = rawHeaders[at].toLowerCase();
    if (name === CHECK) checks.push(rawHeaders[at + 1]);
    if (SINGLE.includes(name) && headers.has(name)) isDouble = true;
    headers.set(name, rawHeaders[at + 1]);
  }
  if (checks.length !== 1 || checks[0] !== answer.check) {
    throw new ProtocolError(CHECK_FAILED, { detail: CHECK_DETAIL });
  }
  if (isDouble) throw wrong("the answer has a header two times");
  answer.status = status;
  answer.headers = headers;
  if ((headers.get("content-encoding") ?? "identity").toLowerCase() !== "identity") {
    // The client never asks for compression, so a small answer cannot become a large one.
    throw wrong("the answer is compressed");
  }
  if (status === 204 || status === 304) return;
  const length = headers.get("content-length");
  const coding = headers.get("transfer-encoding");
  const isClear =
    coding === undefined
      ? /^[0-9]{1,15}$/.test(length ?? "")
      : length === undefined && coding.toLowerCase() === "chunked";
  if (!isClear) throw wrong("the length of the answer is not clear");
  if (answer.isTooLong(Number(length))) throw answer.tooLarge();
}

/** Is the head one that LobsterDB sends? After any other answer, the connection closes. */
function isUsual({ headers }, { rawHeaders }) {
  const isKeptOpen =
    /^keep-alive$/i.test(headers.get("connection") ?? "keep-alive") &&
    KEEP_ALIVE.test(headers.get("keep-alive") ?? "timeout=5");
  return (
    isKeptOpen &&
    headers.get("lobster-api-version") === "1" &&
    headers.has("content-length") &&
    // No header came two times.
    headers.size * 2 === rawHeaders.length &&
    // A later server can have more headers of its own. They say nothing about the borders.
    [...headers.keys()].every((name) => USUAL.has(name) || name.startsWith("lobster-"))
  );
}

/** What the server sent. It has nothing of node:http in it, because errors and results use it. */
export class Answer {
  status = 0;
  /** The connection ended inside of the answer. */
  isCut = false;
  headers = new Map();
  #body = Buffer.alloc(0);
  #size = 0;
  #hash = null;

  /** `check` is the random value of the request. The answer must have the same one. */
  constructor(maxBody, maxValues, check, isFile = false) {
    this.maxBody = maxBody;
    this.isFile = isFile;
    this.maxValues = maxValues;
    this.check = check;
    // The hash grows with the parts, so that a large file does not stop other work.
    if (isFile) this.#hash = createHash("sha256");
  }

  /** Is this the SHA-256 of the body? It can answer only one time. */
  hasHash(wanted) {
    return this.#hash.digest("hex") === wanted;
  }

  get body() {
    return this.#body.subarray(0, this.#size);
  }

  isTooLong(size) {
    return size > this.maxBody;
  }

  tooLarge() {
    // A file cannot come in parts, so nothing helps there.
    const advice = this.isFile ? "" : "Ask for fewer rows, fields or entries";
    return tooLarge("bytes", this.maxBody, advice);
  }

  add(part) {
    const size = this.#size + part.length;
    if (size > this.maxBody) throw this.tooLarge();
    if (size > this.#body.length) {
      // One buffer that grows, because a list of very small parts needs far more memory.
      const room = Math.min(Math.max(size, this.#body.length * 2, 4096), this.maxBody);
      const body = Buffer.allocUnsafeSlow(room);
      this.#body.copy(body, 0, 0, this.#size);
      this.#body = body;
    }
    part.copy(this.#body, this.#size);
    this.#size = size;
    this.#hash?.update(part);
  }
}

/**
 * Reads a response into `answer`, and then calls `done(error, canReuse, isCut)`. `accept` runs
 * before another request can get the connection.
 */
function read(response, answer, accept, done) {
  checkHead(answer, response);
  const isGood = isUsual(answer, response);
  response.on("data", (part) => {
    try {
      answer.add(part);
    } catch (error) {
      done(error);
    }
  });
  response.on("error", () => done(wrong("the answer is not complete"), false, true));
  response.on("end", () => {
    try {
      if (response.rawTrailers.length) throw wrong("the answer has headers at its end");
      done(null, accept(answer) && isGood);
    } catch (error) {
      done(error);
    }
  });
}

/**
 * Reads the rows of an export into `answer`, and stops after each part with a complete line.
 * `accept` runs with the first one. Then `done` gets an object: `more(signal)` waits for the next
 * line or for the end, and `stop()` closes the connection.
 */
function readParts(response, answer, accept, done, stop) {
  checkHead(answer, response);
  let failure = null;
  let waiting = ({ reject }) => {
    if (reject) done(reject);
    else done(null, false, false, { more, stop });
  };
  const tell = (error = null) => {
    failure ??= error;
    const now = waiting;
    waiting = null;
    now?.({ reject: failure });
    // Not before, because `done` does nothing after it.
    if (failure) stop();
  };
  function more(signal) {
    return waitFor(signal, (resolve, reject) => {
      waiting = ({ reject: error }) => (error ? reject(error) : resolve());
      if (failure || answer.isReady) tell();
      else response.resume();
      return stop;
    });
  }
  let isFirst = true;
  const go = () => {
    try {
      if (isFirst) accept(answer);
      isFirst = false;
      tell();
    } catch (error) {
      tell(error);
    }
  };
  response.on("data", (part) => {
    try {
      answer.add(part);
    } catch (error) {
      tell(error);
      return;
    }
    if (!answer.isReady) return;
    response.pause();
    go();
  });
  response.on("error", () => tell(wrong("the answer is not complete")));
  response.on("end", () => {
    if (response.rawTrailers.length) {
      tell(wrong("the answer has headers at its end"));
      return;
    }
    answer.isDone = true;
    go();
  });
}

export class Transport {
  #agent;
  #exports;

  constructor(endpoint, secureContext, limits) {
    this.#agent = new Connections(endpoint, secureContext, limits);
    // The connection of an export is in use for a long time, so it takes no place of the others.
    this.#exports = new Connections(endpoint, secureContext, {
      ...limits,
      maxConnections: Infinity,
    });
  }

  /** Closes the idle connections now, and the others after their answer. */
  close() {
    this.#agent.close();
    this.#exports.close();
  }

  /**
   * Sends a request and fills `answer`. `headers()` returns the headers with the token. `sending`
   * runs before the first byte goes out, and its error stops the request. With `needsNew`, it uses
   * no idle connection.
   * `accept(answer)` looks at the complete answer. The connection stays open only if it returns
   * `true`.
   *
   * With `isExport`, a good answer is not complete yet, and the result is the object of
   * `readParts`.
   */
  async exchange(signal, sent, answer, { sending, accept, needsNew, isExport = false }) {
    const { method, path, headers, body } = sent;
    if (this.#agent.idle.length && !signal.aborted) {
      // Bytes can wait in the system while the program does other work. Between two turns of
      // `setImmediate`, Node.js reads them, and `refuseData` closes that connection.
      await new Promise(setImmediate);
      await new Promise(setImmediate);
    }
    if (this.#agent.isClosed) throw new ConfigError("client_closed");
    return waitFor(signal, (resolve, reject) => {
      let isOver = false;
      let early = 0;
      // Also after its answer has ended, because Node.js then keeps the socket for the next request
      // and `request.destroy` does nothing.
      // A connection keeps this object as long as it is open, so it has nothing of the request.
      const current = { socket: null };
      if (needsNew) this.#agent.closeIdle();
      let request = startRequest({
        agent: isExport ? this.#exports : this.#agent,
        method,
        path,
        headers: headers(),
        // Without this value, a flag of Node.js could make the parser less strict.
        insecureHTTPParser: false,
        maxHeaderSize: MAX_HEAD,
        setDefaultHeaders: false,
        current,
      });
      const stop = () => {
        isOver = true;
        current.socket?.destroy();
        request?.destroy();
        // It has the headers, and a tool for errors can record the variables of the next lines.
        request = null;
      };
      const done = (error, canReuse = false, isCut = false, rest = undefined) => {
        if (isOver) return;
        answer.isCut = isCut;
        // Without the last check, the rest of a request would become the next one.
        const isGood = rest || (canReuse && !early && request.writableFinished && !isExport);
        if (error || !isGood) stop();
        isOver = true;
        if (error) reject(error);
        else resolve(rest);
      };
      // The size of the head has a limit. With a limit for the number, Node.js drops the others.
      request.maxHeadersCount = 0;
      request.on("error", (error) => done(failed(error)));
      request.once("socket", (socket) => {
        current.socket = socket;
        if (isOver) return;
        try {
          sending();
        } catch (error) {
          done(error);
        }
      });
      request.on("upgrade", (_, socket) => {
        socket.destroy();
        done(wrong("the answer does not start"));
      });
      request.on("information", () => {
        early += 1;
        if (early > MAX_EARLY) done(wrong("the answer does not start"));
      });
      request.on("response", (response) => {
        try {
          const isLong = isExport && response.statusCode === 200;
          if (isLong) readParts(response, answer, accept, done, stop);
          else read(response, answer, accept, done);
        } catch (error) {
          done(error);
        }
      });
      request.end(body?.length ? body : undefined);
      return stop;
    });
  }
}
