// Checks the address, the token and the limits before anything goes to the network.

import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { isIPv4, isIPv6, SocketAddress } from "node:net";
import { createSecureContext } from "node:tls";

import { ConfigError } from "./errors.js";

// The host is ASCII. A name with other letters needs its "xn--" form, so that two names that look
// equal stay different.
const NAME = "[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?";
const URL_FORM = new RegExp(
  `^(https?)://(?:\\[([0-9A-Fa-f:.]{2,45})\\]|(${NAME}))(?::([0-9]{1,5}))?/?$`,
);
const TOKEN_FORM = /^[A-Za-z0-9._~+/=-]{8,512}$/;
const PEM = /-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g;
const HOUR = 3_600_000;

/** Is it an address of this computer? */
function isLoopback(address) {
  return address === "::1" || (isIPv4(address) && address.startsWith("127."));
}

function refused(detail) {
  // The address stays out of the text, because a wrong one can have a password in it.
  return new ConfigError("invalid_url", { detail });
}

/** Returns where the server is, or an error. `address` is where the connection goes. */
export function readUrl(url) {
  const form = "write it as https://host:port, without a path, a user or a query";
  const found = typeof url === "string" ? URL_FORM.exec(url) : null;
  if (!found) return refused(form);
  const isTls = found[1] === "https";
  const port = found[4] ? Number(found[4]) : isTls ? 443 : 80;
  if (port < 1 || port > 65535) return refused(form);
  let host = (found[2] ?? found[3]).toLowerCase();
  if (found[2] !== undefined || /^[0-9]+$/.test(host.split(".").at(-1))) {
    // Other forms of a number, such as 127.1, mean different things to different programs.
    if (!(found[2] === undefined ? isIPv4(host) : isIPv6(host))) {
      return refused("the address of the host is not valid");
    }
    if (found[2] !== undefined) host = new SocketAddress({ address: host, family: "ipv6" }).address;
  } else if (host.includes("..")) {
    return refused(form);
  }
  // The name always means this one address. The DNS and the file "hosts" do not count.
  const address = host === "localhost" ? "127.0.0.1" : host;
  if (!isTls && !isLoopback(address)) {
    return refused("http is only for this computer (localhost, 127.0.0.0/8, ::1), use https");
  }
  // Only a certificate needs the name "localhost".
  if (!isTls) host = address;
  const name = host.includes(":") ? `[${host}]` : host;
  // The server accepts "localhost" only together with its port.
  const isUsual = port === (isTls ? 443 : 80) && name !== "localhost";
  const authority = isUsual ? name : `${name}:${port}`;
  const origin = `${isTls ? "https" : "http"}://${authority}`;
  return Object.freeze({ isTls, host, port, address, authority, origin });
}

/** Returns a function that gives the value of the header, so that no variable has it. */
function readToken(token) {
  if (typeof token !== "string" || !TOKEN_FORM.test(token)) {
    return new ConfigError("invalid_token", {
      detail: "a token has 8 to 512 letters, digits and ._~+/=- characters",
    });
  }
  return () => `Bearer ${token}`;
}

/**
 * Reads what the caller gave to the client. It returns an error and does not throw it, because a
 * tool for errors can show the variables of each function at a `throw`. The caller of this function
 * first removes its own variables.
 */
export function readAccess(url, token, options = {}, names = []) {
  const secret = readToken(token);
  if (secret instanceof ConfigError) return { error: secret };
  const endpoint = readUrl(url);
  if (endpoint instanceof ConfigError) return { error: endpoint };
  const values = options !== null && typeof options === "object" ? { ...options } : options;
  const detail = problemOfNames(values, names);
  if (detail) return { error: new ConfigError(null, { detail }) };
  return { error: null, secret, endpoint, values };
}

/** Reads the authorities from a PEM file. */
function readCa(path) {
  let found = null;
  try {
    found = readFileSync(path, "latin1").match(PEM);
    if (!found?.every((one) => new X509Certificate(one).ca)) found = null;
  } catch {
    found = null;
  }
  if (!found) {
    // TLS of Node.js would ignore a wrong file without a word.
    throw new ConfigError("invalid_ca", { detail: "ca must be a PEM file with CA certificates" });
  }
  return found;
}

/**
 * Makes the settings of TLS for all connections of a client. Without a file, the authorities of
 * Node.js count. Node.js can stop for a second when it reads them the first time, so this is not a
 * part of a request, where the time limit could not end it.
 */
export function readTls(path, isTls) {
  if (!isTls) {
    if (path === undefined) return null;
    throw new ConfigError("invalid_ca", { detail: "ca is only for https" });
  }
  const ca = path === undefined ? undefined : readCa(path);
  return createSecureContext({ ca, minVersion: "TLSv1.2" });
}

export function checkSignal(signal) {
  if (signal !== undefined && !(signal instanceof AbortSignal)) {
    throw new ConfigError(null, { detail: "signal must be an AbortSignal" });
  }
  return signal;
}

export function checkTime(value, name = "timeout") {
  if (typeof value !== "number" || !(value >= 1 && value <= HOUR)) {
    throw new ConfigError(null, { detail: `${name} must be from 1 to ${HOUR} milliseconds` });
  }
  return value;
}

export function checkCount(value, name, least, most) {
  if (!Number.isInteger(value) || value < least || value > most) {
    const detail = `${name} must be a whole number from ${least} to ${most}`;
    throw new ConfigError(null, { detail });
  }
  return value;
}

export function checkFlag(value, name) {
  if (typeof value !== "boolean") {
    throw new ConfigError(null, { detail: `${name} must be true or false` });
  }
  return value;
}

function problemOfNames(options, names) {
  if (options === null || typeof options !== "object") return "the options must be an object";
  const areKnown = Object.keys(options).every((name) => names.includes(name));
  return areKnown ? null : `the options are: ${names.join(", ")}`;
}

/**
 * Refuses names that do not exist, so that a wrong name of an option is not silent. Returns a copy,
 * because a getter could give another value after the check. An option can also be inherited, such
 * as the signal of an AbortController.
 */
export function checkNames(options, names, operation = null) {
  const detail = problemOfNames(options, names);
  if (detail) throw new ConfigError(null, { operation, detail });
  return Object.fromEntries(names.map((name) => [name, options[name]]));
}

/** A page in a browser gives its token to each person and script that opens it. */
export function refuseBrowser(scope = globalThis) {
  const isNode = typeof scope.process?.versions?.node === "string";
  const isPage = scope.document !== undefined || scope.importScripts !== undefined;
  if (!isNode || isPage || scope.process.type === "renderer") {
    throw new ConfigError("browser_refused", {
      detail: "this package is only for servers, because a browser would show the token",
    });
  }
}

/** The JSON parser of these versions can damage the memory, and only an update repairs it. */
export function refuseOldNode(version = process.versions.node) {
  const [major, minor, patch] = version.split(".").map((part) => Number.parseInt(part, 10));
  if (major === 26 && (minor < 15 || (minor === 15 && patch < 1))) {
    throw new ConfigError("unsafe_node", {
      detail: "Node.js 26.0.0 to 26.15.0 is not safe for this client, use 26.15.1 or later",
    });
  }
}
