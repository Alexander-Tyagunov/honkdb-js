// Waits that a signal can end.

import { ConfigError } from "./errors.js";

const { addEventListener, removeEventListener } = EventTarget.prototype;
const aborted = Object.getOwnPropertyDescriptor(AbortSignal.prototype, "aborted").get;

/**
 * Runs `stop` one time when the signal comes, or at once when it already came. Returns a function
 * that ends this.
 *
 * The signal of a program can have methods and getters of its own, and also Node.js reads some of
 * them. An error at the start is a `ConfigError`, before the client sends anything. Later, a write
 * can be open, so an error at the end must not replace its result. The client looks at the signal
 * of a program only here.
 */
export function follow(signal, stop) {
  let run = stop;
  // The signal can keep this listener, so it must not keep the call.
  const listener = () => {
    const now = run;
    run = null;
    now?.();
  };
  const release = () => {
    run = null;
    try {
      removeEventListener.call(signal, "abort", listener);
    } catch {
      // The listener does nothing any more.
    }
  };
  let isAborted = false;
  let isGood = false;
  try {
    isAborted = aborted.call(signal);
    // Without `once`, because Node.js would then look at the signal before it runs the listener.
    if (!isAborted) addEventListener.call(signal, "abort", listener);
    isGood = true;
  } catch {
    // The error can be any value of the program.
  }
  if (!isGood) {
    // Node.js can add the listener and fail after that.
    release();
    throw new ConfigError(null, { detail: "the signal does not work as an AbortSignal" });
  }
  if (isAborted) listener();
  return release;
}

/**
 * Waits for `start(resolve, reject)`. When the signal comes first, the function that `start`
 * returned cleans up, and the error is the reason of the signal. With a signal that already came,
 * `start` does not run. The signal must be one of the client.
 */
export function waitFor(signal, start) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    let undo = null;
    const release = follow(signal, () => {
      reject(signal.reason);
      undo?.();
    });
    const end = (settle) => (value) => {
      release();
      settle(value);
    };
    undo = start(end(resolve), end(reject));
  });
}

export function sleep(signal, time) {
  return waitFor(signal, (resolve) => {
    const timer = setTimeout(resolve, time);
    return () => clearTimeout(timer);
  });
}
