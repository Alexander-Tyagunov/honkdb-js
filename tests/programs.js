// The only place where the tests start another program.
//
// A test can start only the programs of this list, by their full path and without a shell. They get
// none of the variables of the caller, which can have credentials or the address of an SSH agent.
// Nothing here stops a program that connects to another computer.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PACKAGE = fileURLToPath(new URL("..", import.meta.url));
const OPENSSL = ["/opt/homebrew/bin/openssl", "/usr/local/bin/openssl", "/usr/bin/openssl"];
export const PROGRAMS = Object.freeze({
  __proto__: null,
  lobster: resolve(process.env.LOBSTER_BIN ?? "LOBSTER_BIN-is-not-set"),
  openssl: OPENSSL.find((path) => existsSync(path)) ?? OPENSSL.at(-1),
  node: process.execPath,
});
const LIMIT_MS = 60_000;

/** The folder for all files of the tests. */
export const ROOT = mkdtempSync(join(tmpdir(), "lobster-sdk-"));
const home = mkdtempSync(join(ROOT, "home-"));
const started = [];
// After Ctrl+C, the end of a test does not stop its programs.
process.on("exit", () => {
  for (const child of started) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 });
});
for (const name of ["SIGINT", "SIGTERM"]) process.once(name, () => process.exit(1));

/** Starts a program of the list. `variables` are all that it gets, with an empty home. */
export function start(name, parts, { variables = {}, ...options } = {}) {
  if (!PROGRAMS[name]) throw new Error("this program is not in the list");
  if (!existsSync(PROGRAMS[name])) {
    throw new Error(`no program ${name}: LOBSTER_BIN must name the server`);
  }
  const env = { HOME: home, LC_ALL: "C", ...variables };
  const child = spawn(PROGRAMS[name], parts, { cwd: home, ...options, env, shell: false });
  started.push(child);
  return child;
}

/**
 * Waits for the end of a program, and gives its code and what it wrote. After `limit` milliseconds,
 * it stops the program and all that the program started.
 */
export async function run(name, parts, { limit = LIMIT_MS, ...options } = {}) {
  const stdio = ["ignore", "pipe", "pipe"];
  const child = start(name, parts, { ...options, stdio, detached: true });
  // The number of a process with a minus means its group.
  const timer = setTimeout(() => process.kill(-child.pid, "SIGKILL"), limit);
  const read = async (stream) => {
    let text = "";
    stream.setEncoding("utf8");
    for await (const part of stream) text += part;
    return text;
  };
  const end = new Promise((done, failed) => {
    child.once("error", failed);
    child.once("close", done);
  });
  try {
    const [stdout, stderr, code] = await Promise.all([read(child.stdout), read(child.stderr), end]);
    return { stdout, stderr, code };
  } finally {
    clearTimeout(timer);
  }
}

/** Gives the output of a program, and fails when the program fails. */
export async function outputOf(name, parts, options) {
  const { stdout, stderr, code } = await run(name, parts, options);
  if (code !== 0) throw new Error(`${name} ${parts[0]} ended with ${code}: ${stderr}`);
  return stdout.trim();
}
