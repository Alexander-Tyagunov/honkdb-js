// The two clocks of this computer.

/** `steady` can stand still while the computer sleeps, and a person can change `wall`. */
export const clocks = {
  now: () => ({ steady: performance.now(), wall: Date.now() }),
};

/** Is the time in milliseconds over on one of the two clocks? */
export function isOver(start, time) {
  const here = clocks.now();
  // A clock that gives no number must stop a write and not permit it, so this is not `>=`.
  return !(Math.max(here.steady - start.steady, here.wall - start.wall) < time);
}
