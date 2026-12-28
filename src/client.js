// The client: its operations and its connections.

import { open, unlink } from "node:fs/promises";
import { inspect } from "node:util";

import { Call } from "./call.js";
import { Transport } from "./connection.js";
import { asDownload, nextPage } from "./decode.js";
import { Edit } from "./edit.js";
import { KeyedWrite, Support } from "./keys.js";
import {
  BusyError,
  ConfigError,
  ConnectionFailed,
  RecordChangedError,
  RequestTimeout,
} from "./errors.js";
import { Export } from "./export.js";
import * as requests from "./requests.js";
import * as settings from "./settings.js";
import { sleep, waitFor } from "./wait.js";

const OPTIONS = [
  "ca",
  "timeout",
  "fileTimeout",
  "connectTimeout",
  "retries",
  "maxConnections",
  "reuseConnections",
  "maxValues",
  "writeKeys",
];

export class Client {
  // Private fields, because a log, a copy and JSON show all others.
  #endpoint;
  #secret;
  #limits;
  #transport;
  #support = new Support();
  #busy = 0;
  #waiting = [];

  /**
   * The client uses a connection again. With `reuseConnections: false`, it opens a new one for each
   * request, which is slower.
   */
  constructor(url, token, options) {
    settings.refuseBrowser();
    settings.refuseOldNode();
    const found = settings.readAccess(url, token, options, OPTIONS);
    // A tool for errors can show the variables of this function when it throws. With a default
    // value for a parameter, `arguments` would keep what the variables had before.
    url = null;
    token = null;
    options = null;
    if (found.error) throw found.error;
    const {
      ca,
      timeout = 45_000,
      fileTimeout = 150_000,
      connectTimeout = 5000,
      retries = 2,
      maxConnections = 10,
      reuseConnections = true,
      maxValues = 2_000_000,
      writeKeys = false,
    } = found.values;
    this.#secret = found.secret;
    this.#endpoint = found.endpoint;
    const secureContext = settings.readTls(ca, this.#endpoint.isTls);
    this.#limits = {
      timeout: settings.checkTime(timeout),
      fileTimeout: settings.checkTime(fileTimeout, "fileTimeout"),
      connectTimeout: settings.checkTime(connectTimeout, "connectTimeout"),
      retries: settings.checkCount(retries, "retries", 0, 5),
      maxConnections: settings.checkCount(maxConnections, "maxConnections", 1, 256),
      reuseConnections: settings.checkFlag(reuseConnections, "reuseConnections"),
      maxValues: settings.checkCount(maxValues, "maxValues", 1000, 20_000_000),
      writeKeys: settings.checkFlag(writeKeys, "writeKeys"),
    };
    this.#transport = new Transport(this.#endpoint, secureContext, this.#limits);
    Object.freeze(this);
  }

  query(text, params, options) {
    return this.#start("query", options, ["maxRows", "zone"], (more) =>
      requests.query(text, params, more),
    );
  }

  write(changes, options) {
    return this.#start("write", options, ["reason"], (more) => requests.write(changes, more));
  }

  async edit(collection, id, fields, change, options = {}) {
    const more = settings.checkNames(options, ["reason", "timeout", "signal"], "edit");
    const edit = new Edit({ collection, id, fields, change }, more, this.#limits);
    try {
      for (;;) {
        // An error of the function ends it here, also when it is of the kind below.
        const request = edit.write(await this.#run(edit.read(), edit.limits));
        if (!request) return null;
        let changed = null;
        try {
          return await this.#run(request, edit.limits);
        } catch (error) {
          if (!(error instanceof RecordChangedError)) throw error;
          changed = error;
        }
        await edit.wait(changed);
      }
    } finally {
      edit.stop();
    }
  }

  dryRun(changes, options) {
    return this.#start("dryRun", options, [], () => requests.dryRun(changes));
  }

  load(changes, options) {
    // `undefined` is here a collection that got lost, and not a load without one.
    const hasCreate = "create" in Object(options);
    return this.#start("load", options, ["create", "reason"], (more) =>
      requests.load(changes, more, hasCreate),
    );
  }

  dryRunLoad(changes, options) {
    const hasCreate = "create" in Object(options);
    return this.#start("dryRunLoad", options, ["create"], (more) =>
      requests.dryRunLoad(changes, more, hasCreate),
    );
  }

  export(text, params, options) {
    return this.#start("export", options, ["zone"], (more) =>
      requests.exportRows(text, params, more),
    );
  }

  schema(options) {
    return this.#start("schema", options, [], requests.schema);
  }

  describe(options) {
    return this.#start("describe", options, [], requests.describe);
  }

  history(options) {
    const names = ["collection", "id", "change", "before", "limit"];
    return this.#start("history", options, names, requests.history);
  }

  async *iterateHistory(options = {}) {
    const { pageSize = 100, ...more } = settings.checkNames(
      options,
      ["pageSize", "timeout", "signal"],
      "history",
    );
    let before;
    for (;;) {
      const { entries } = await this.history({ ...more, before, limit: pageSize });
      if (!entries.length) return;
      yield* entries;
      before = nextPage(entries, before);
    }
  }

  uploadFile(collection, id, field, options) {
    const names = ["name", "content", "mediaType", "expected"];
    // `undefined` is here a value that got lost, and not an upload that compares nothing.
    const isCompared = "expected" in Object(options);
    return this.#start("uploadFile", options, names, (more) =>
      requests.uploadFile(collection, id, field, more, isCompared),
    );
  }

  async downloadFile(collection, id, field, options = {}) {
    const names = ["to", "timeout", "signal"];
    const { to, ...more } = settings.checkNames(options, names, "downloadFile");
    const make = () => requests.downloadFile(collection, id, field);
    if (to === undefined) return asDownload(await this.#start("downloadFile", more, [], make));
    if (typeof to !== "string") {
      throw new ConfigError(null, { operation: "downloadFile", detail: "to must be a text" });
    }
    let file = null;
    try {
      // An existing file or link is an error. Only this user can read the new one.
      file = await open(to, "wx", 0o600);
    } catch (error) {
      const code = error.code === "EEXIST" ? "file_exists" : "cannot_write";
      throw new ConfigError(code, { operation: "downloadFile" });
    }
    let isDone = false;
    try {
      const download = await this.#start("downloadFile", more, [], make);
      try {
        await file.writeFile(download.content);
      } catch {
        throw new ConfigError("cannot_write", { operation: "downloadFile" });
      }
      isDone = true;
      return asDownload({ ...download, content: null });
    } finally {
      await file.close().catch(() => {});
      if (!isDone) await unlink(to).catch(() => {});
    }
  }

  info(options) {
    return this.#start("info", options, [], requests.info);
  }

  content(ask, members, options) {
    return this.#start("content", options, [], () => requests.content(ask, members));
  }

  remember(topic, text, options) {
    const names = ["also", "about", "space", "source", "pinned", "until", "links"];
    names.push("record", "cites", "vector", "replaces");
    // `undefined` is here a value that got lost, and not an option that the caller left out.
    const given = names.filter((name) => name in Object(options));
    return this.#start("remember", options, [...names, "reason"], (more) =>
      requests.remember(topic, text, more, given),
    );
  }

  recall(options) {
    const names = ["text", "topic", "about", "space", "pinned", "fromOthers", "limit", "maxBytes"];
    names.push("vector", "record", "ids", "steps");
    // `undefined` is here a value that got lost, and not a filter that the caller left out.
    const given = names.filter((name) => name in Object(options));
    return this.#start("recall", options, names, (more) => requests.recall(more, given));
  }

  forget(id, version, options) {
    return this.#start("forget", options, ["reason"], (more) =>
      requests.forget(id, version, more),
    );
  }

  tryPattern(pattern, options) {
    const names = ["values", "collection", "field"];
    // `undefined` is here a name that got lost, and not one that the caller left out.
    const hasField = "collection" in Object(options) || "field" in Object(options);
    return this.#start("tryPattern", options, names, (more) =>
      requests.tryPattern(pattern, more, hasField),
    );
  }

  backup(options) {
    return this.#start("backup", options, [], requests.backup);
  }

  health(options) {
    return this.#isUp("health", options);
  }

  ready(options) {
    return this.#isUp("ready", options);
  }

  /** Closes the connections. Running operations finish first. */
  async close() {
    this.#transport.close();
  }

  [Symbol.asyncDispose]() {
    return this.close();
  }

  toJSON() {
    return { url: this.#endpoint.origin };
  }

  [inspect.custom]() {
    return `Client { url: '${this.#endpoint.origin}' }`;
  }

  async #isUp(operation, options) {
    try {
      return await this.#start(operation, options, [], () => requests.isUp(operation));
    } catch (error) {
      // For a look at the server, these errors mean "no".
      if ([BusyError, ConnectionFailed, RequestTimeout].some((Kind) => error instanceof Kind)) {
        return false;
      }
      throw error;
    }
  }

  async #start(operation, options = {}, names, make) {
    const all = [...names, "timeout", "signal"];
    const { timeout, signal, ...more } = settings.checkNames(options, all, operation);
    return this.#run(make(more), { timeout, signal });
  }

  async #run(request, options) {
    const hasKey = this.#limits.writeKeys && request.takesKey;
    const Kind = hasKey ? KeyedWrite : Call;
    const call = new Kind(request, options, this.#limits, this.#support);
    try {
      for (;;) {
        const question = call.look();
        if (question) await this.#ask(call, question);
        const { value, wait } = await this.#attempt(call);
        if (wait === undefined) return call.kept ? new Export(call, value) : value;
        try {
          await sleep(call.signal, wait);
        } catch (error) {
          call.failed(error);
        }
      }
    } finally {
      // An export goes on, and stops its call itself.
      if (!call.kept) call.stop();
    }
  }

  /** Asks the server about keys. It ends with the write. */
  async #ask(call, question) {
    let time;
    try {
      time = await this.#run(question, { signal: call.signal });
    } catch (error) {
      call.notLooked(error);
      return;
    }
    call.looked(time);
  }

  async #attempt(call) {
    const answer = call.answer();
    try {
      await this.#enter(call.signal);
      try {
        call.keep(await this.#exchange(call, answer));
      } finally {
        this.#leave();
      }
    } catch (error) {
      return call.failed(error);
    }
    return call.finish(answer);
  }

  /** Waits for a place, so that there are never more than `maxConnections` connections. */
  async #enter(signal) {
    if (this.#busy < this.#limits.maxConnections) {
      this.#busy += 1;
      return;
    }
    await waitFor(signal, (resolve) => {
      this.#waiting.push(resolve);
      return () => this.#waiting.splice(this.#waiting.indexOf(resolve), 1);
    });
  }

  #leave() {
    const next = this.#waiting.shift();
    // The next one takes over this place.
    if (next) next();
    else this.#busy -= 1;
  }

  #exchange(call, answer) {
    const { request, signal } = call;
    const { method, path, body } = request;
    const { authority } = this.#endpoint;
    // A function, because the variables of the transport must not have the token.
    const headers = () =>
      requests.headersOf(request, authority, this.#secret, answer.check, call.headers());
    return this.#transport.exchange(signal, { method, path, headers, body }, answer, {
      sending: () => {
        call.beforeSend();
        call.wasSent = true;
      },
      accept: (complete) => call.accept(complete),
      needsNew: call.needsNew,
      isExport: request.isExport,
    });
  }
}
