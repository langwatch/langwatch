import { describe, expect, it } from "vitest";

import {
  MICROBATCH_MAX_TICKS,
  MICROBATCH_TICK_MS,
  microbatchRetryAt,
} from "../evaluation-microbatch.rules.ts";

describe("microbatchRetryAt()", () => {
  const tickAt = Date.UTC(2026, 11, 24, 9, 15);

  /** @scenario "A trace kept for the next tick is due by that tick when the run started late" */
  it.each([0, 1_000, 31_000, 59_998])(
    "is after a run that started %i ms late and by the next tick",
    (lateMs) => {
      const startedAt = tickAt + lateMs;
      const retryAt = microbatchRetryAt({ tickAt, startedAt });

      expect(retryAt).toBeGreaterThan(startedAt);
      expect(retryAt).toBeLessThanOrEqual(tickAt + MICROBATCH_TICK_MS);
    },
  );

  /** @scenario "A trace kept while a project's runs are behind waits a tick for each check" */
  it("keeps the checks of a trace a tick apart while runs are behind", () => {
    // Ten ticks behind: each run follows the one before it a second later, until they catch up.
    const checkedAt: number[] = [];
    let startedAt = tickAt + 10 * MICROBATCH_TICK_MS;
    let dueAt = startedAt;
    for (let run = 0; checkedAt.length < MICROBATCH_MAX_TICKS; run++) {
      const runTickAt = tickAt + run * MICROBATCH_TICK_MS;
      startedAt = Math.max(runTickAt, startedAt + 1_000);
      if (dueAt > startedAt) continue;
      checkedAt.push(startedAt);
      dueAt = microbatchRetryAt({ tickAt: runTickAt, startedAt });
    }

    const gaps = checkedAt.slice(1).map((at, index) => at - checkedAt[index]!);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(MICROBATCH_TICK_MS);
  });
});
