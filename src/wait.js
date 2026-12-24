// Waits that a signal can end.

/**
 * Waits for `start(resolve, reject)`. When the signal comes first, the function that `start`
 * returned cleans up, and the error is the reason of the signal. With a signal that already came,
 * `start` does not run.
 */
export function waitFor(signal, start) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    let undo = null;
    const stop = () => {
      undo?.();
      reject(signal.reason);
    };
    const end = (settle) => (value) => {
      signal.removeEventListener("abort", stop);
      settle(value);
    };
    signal.addEventListener("abort", stop, { once: true });
    undo = start(end(resolve), end(reject));
  });
}

export function sleep(signal, time) {
  return waitFor(signal, (resolve) => {
    const timer = setTimeout(resolve, time);
    return () => clearTimeout(timer);
  });
}
