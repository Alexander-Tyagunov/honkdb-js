// Waits that a signal can end.

// A signal of the caller can have methods of its own. After a write went out, an error of such a
// method would replace the result, so the client uses only those of Node.js.
const { addEventListener, removeEventListener } = EventTarget.prototype;
const aborted = Object.getOwnPropertyDescriptor(AbortSignal.prototype, "aborted").get;

export const isAborted = (signal) => aborted.call(signal);

export function listen(signal, stop) {
  addEventListener.call(signal, "abort", stop, { once: true });
}

export function unlisten(signal, stop) {
  removeEventListener.call(signal, "abort", stop);
}

/**
 * Waits for `start(resolve, reject)`. When the signal comes first, the function that `start`
 * returned cleans up, and the error is the reason of the signal. With a signal that already came,
 * `start` does not run.
 */
export function waitFor(signal, start) {
  return new Promise((resolve, reject) => {
    if (isAborted(signal)) {
      reject(signal.reason);
      return;
    }
    let undo = null;
    const stop = () => {
      undo?.();
      reject(signal.reason);
    };
    const end = (settle) => (value) => {
      unlisten(signal, stop);
      settle(value);
    };
    listen(signal, stop);
    undo = start(end(resolve), end(reject));
  });
}

export function sleep(signal, time) {
  return waitFor(signal, (resolve) => {
    const timer = setTimeout(resolve, time);
    return () => clearTimeout(timer);
  });
}
