import { nextTick } from "node:process";

import { afterAll, beforeEach, vi } from "vitest";

type FakeTimers = NonNullable<Parameters<typeof vi.useFakeTimers>[0]>;

/** What is used here of the `@sinonjs/fake-timers` clock that each fake timer function carries. */
interface FakeClock {
  now: number;
  timers?: Map<number, { callAt: number }>;
  next(): number;
  tick(ms: number): number;
  countTimers(): number;
}

type FrameCallback = (time: number) => void;

/** The two functions of a window that a package without the DOM's types does not know. */
export interface Frames {
  requestAnimationFrame: (run: FrameCallback) => number;
  cancelAnimationFrame: (id: number) => void;
}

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
  const { clock } = fake.setTimeout as typeof setTimeout & { clock: FakeClock };
  // A timer counts from the real present, which the clock may not have reached yet.
  const fromThePresent = <Timer>(schedule: () => Timer): Timer => {
    const reached = clock.now;
    clock.now += Math.floor(behindMs());
    try {
      return schedule();
    } finally {
      clock.now = reached;
    }
  };
  // Node waits a millisecond at least, which lets two timers without a delay take turns.
  globalThis.setInterval = Object.assign(
    (run: () => void, delay = 1, ...input: []) =>
      delay > LONGEST_WAIT_MS
        ? real.setInterval(run, delay, ...input)
        : fromThePresent(() => fake.setInterval(run, Math.max(1, delay), ...input)),
    fake.setInterval,
  );
  Object.assign(globalThis, framesOf(framesNow()));
  installed = globalThis.setTimeout = Object.assign(
    (run: () => void, delay = 1, ...input: []) =>
      delay > LONGEST_WAIT_MS || isSearchLimit(run)
        ? real.setTimeout(run, delay, ...input)
        : fromThePresent(() => fake.setTimeout(run, Math.max(1, delay), ...input)),
    fake.setTimeout,
  );
  keepAhead(clock);
}

export function framesNow(): Frames {
  return {
    requestAnimationFrame: Reflect.get(globalThis, "requestAnimationFrame"),
    cancelAnimationFrame: Reflect.get(globalThis, "cancelAnimationFrame"),
  };
}

/**
 * A browser runs every callback of a frame in a row, and between two of them only what a promise
 * resolved: no timer, message or test step. One asked for meanwhile waits for the next frame.
 */
function framesOf(fake: Frames): Frames {
  let next = new Map<number, FrameCallback>();
  let current = new Map<number, FrameCallback>();
  const runCurrent = (time: number) => {
    const [first] = current;
    if (first === undefined) return;
    current.delete(first[0]);
    try {
      first[1](time);
    } finally {
      // A tick queued by a microtask comes once all microtasks are done, before any other task.
      if (current.size > 0) queueMicrotask(() => nextTick(runCurrent, time));
    }
  };
  return {
    requestAnimationFrame: (run) => {
      const frame = next;
      const id = fake.requestAnimationFrame((time) => {
        if (frame !== next) return;
        [current, next] = [new Map([...current, ...frame]), new Map()];
        runCurrent(time);
      });
      frame.set(id, run);
      return id;
    },
    cancelAnimationFrame: (id) => {
      fake.cancelAnimationFrame(id);
      next.delete(id);
      current.delete(id);
    },
  };
}

/**
 * Testing Library gives up on a `waitFor` or `findBy` in real time: what it waits for, such as a
 * component that loads on demand, may take some.
 */
function isSearchLimit(run: () => void): boolean {
  return run.name === "handleTimeout";
}

/**
 * Runs once per turn of the event loop, after what was ready, for as long as this clock is on. A
 * turn runs one timer at most, so what a timer resolved goes on before the next timer.
 */
function keepAhead(clock: FakeClock): void {
  const own = installed;
  reachedAt = performance.now();
  const turn = () => {
    if (globalThis.setTimeout !== own) return;
    try {
      advance(clock);
    } finally {
      // A timer that throws fails its test and leaves the clock running, as in Node.
      if (clock.countTimers() > 0) real.setImmediate(turn);
      else real.setTimeout(turn, 1);
    }
  };
  real.setImmediate(turn);
}

/** Moves to the next timer, or towards the real present when that comes first. */
function advance(clock: FakeClock): void {
  const behind = Math.floor(behindMs());
  if (behind < 1) {
    clock.next();
    return;
  }
  const step = Math.ceil(behind / 8);
  let toNextTimer = Infinity;
  for (const { callAt } of clock.timers?.values() ?? [])
    toNextTimer = Math.min(toNextTimer, callAt - clock.now);
  reachedAt += Math.max(0, Math.min(step, toNextTimer));
  if (toNextTimer <= step) clock.next();
  else clock.tick(step);
}
