import { afterAll, beforeEach, vi } from "vitest";

type FakeTimers = NonNullable<Parameters<typeof vi.useFakeTimers>[0]>;

// jsdom draws its frames from an interval, so frames follow the same clock.
const SKIPPED: FakeTimers["toFake"] = [
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "Date",
];

/** No test waits this long: a timer over it, such as a cache's expiry, stays in real time. */
const LONGEST_WAIT_MS = 10_000;

const real = {
  Date,
  setTimeout: globalThis.setTimeout,
  setInterval: globalThis.setInterval,
  setImmediate: globalThis.setImmediate,
};

let installed: typeof setTimeout | undefined;
/** The real time up to which the clock has moved. */
let reachedAt = 0;
const behindMs = () => Math.max(0, performance.now() - reachedAt);
const isInstalled = () => installed !== undefined && globalThis.setTimeout === installed;

/**
 * A `setupFiles` entry. The clock keeps up with real time while a test works, and jumps to the
 * next timer once it only waits, so timers keep their order and gaps. A test that sets fake
 * timers of its own, or real ones, keeps them; so does a file without a window.
 */
beforeEach(() => {
  if (!("window" in globalThis)) return;
  if (isInstalled()) vi.setSystemTime(real.Date.now());
  else if (!vi.isFakeTimers()) install();
});

// What is still pending runs before the clock goes: a debounce of a module that the next file
// shares would otherwise wait for ever.
afterAll(() => {
  if (!isInstalled()) return;
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

function install(): void {
  vi.useFakeTimers({ toFake: SKIPPED, shouldClearNativeTimers: true });
  const fake = { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval };
  // A timer counts from the real present, which the clock may not have reached yet. Node waits a
  // millisecond at least, which lets two timers without a delay take turns.
  const due = (delay: number) => Math.max(1, delay) + behindMs();
  globalThis.setInterval = Object.assign(
    (run: () => void, delay = 1, ...input: []) =>
      (delay > LONGEST_WAIT_MS ? real : fake).setInterval(run, Math.max(1, delay), ...input),
    fake.setInterval,
  );
  installed = globalThis.setTimeout = Object.assign(
    (run: () => void, delay = 1, ...input: []) =>
      delay > LONGEST_WAIT_MS || isSearchLimit(run)
        ? real.setTimeout(run, delay, ...input)
        : fake.setTimeout(run, due(delay), ...input),
    fake.setTimeout,
  );
  keepAhead();
}

/**
 * Testing Library gives up on a `waitFor` or `findBy` in real time: what it waits for, such as a
 * component that loads on demand, may take some.
 */
function isSearchLimit(run: () => void): boolean {
  return run.name === "handleTimeout";
}

/**
 * Runs once per turn of the event loop, after what was ready, for as long as this clock is on. Time
 * that passed goes by in small steps, so promises settle between two timers.
 */
function keepAhead(): void {
  const clock = installed;
  reachedAt = performance.now();
  const turn = () => {
    if (globalThis.setTimeout !== clock) return;
    const behind = Math.floor(behindMs());
    if (behind >= 1) {
      const step = Math.ceil(behind / 8);
      reachedAt += step;
      vi.advanceTimersByTime(step);
    } else vi.advanceTimersToNextTimer();
    if (vi.getTimerCount() > 0) real.setImmediate(turn);
    else real.setTimeout(turn, 1);
  };
  real.setImmediate(turn);
}
