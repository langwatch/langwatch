/**
 * A test process's clock moved on, for a live suite that must see what the product does a minute
 * or more later. Only `Date` moves and it keeps running, so a wait's own timeout stays real:
 * vitest's fake timers would also move the clock at every `vi.waitFor` look.
 */
import { setTimeout as sleep } from "node:timers/promises";

const RealDate = globalThis.Date;
let aheadMs = 0;

class MovedDate extends RealDate {
  constructor(...parts: [] | ConstructorParameters<DateConstructor>) {
    if (parts.length === 0) super(MovedDate.now());
    else super(...parts);
  }

  static override now(): number {
    return RealDate.now() + aheadMs;
  }

  /** A date made before the clock moved is one too. */
  static [Symbol.hasInstance](value: unknown): boolean {
    return Object.prototype.isPrototypeOf.call(RealDate.prototype, value as object);
  }
}

/** Moves the clock on by `ms`; it runs on from there until {@link giveClockBack}. */
export function moveClockOn({ ms }: { ms: number }): void {
  aheadMs += ms;
  globalThis.Date = MovedDate as DateConstructor;
}

/**
 * The real clock again. A suite that moved it calls this first in its `afterAll`: suites share
 * a process, so a teardown that fails before it would hand the moved clock to the next file.
 */
export function giveClockBack(): void {
  aheadMs = 0;
  globalThis.Date = RealDate;
}

const LOOK_EVERY_MS = 250;

/**
 * Waits for `check` to pass where the product first holds its work back for `delayMs`. The clock
 * moves on by that much each time `everyMs` went by without it: the first move may come before
 * the work was queued, which then waits its delay from the moved clock.
 */
export async function waitPastDelay<Answer>({
  check,
  delayMs,
  everyMs = 5_000,
  timeoutMs,
}: {
  check: () => Promise<Answer>;
  delayMs: number;
  everyMs?: number;
  timeoutMs: number;
}): Promise<Answer> {
  const startedAt = performance.now();
  let movedAt = startedAt;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (performance.now() - startedAt >= timeoutMs) throw error;
    }
    if (performance.now() - movedAt >= everyMs) {
      moveClockOn({ ms: delayMs });
      movedAt = performance.now();
    }
    await sleep(LOOK_EVERY_MS);
  }
}
