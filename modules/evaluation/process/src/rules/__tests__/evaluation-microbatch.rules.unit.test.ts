import { describe, expect, it } from "vitest";

import { MICROBATCH_TICK_MS, microbatchRetryAt } from "../evaluation-microbatch.rules.ts";

describe("microbatchRetryAt()", () => {
  const tickAt = Date.UTC(2026, 11, 24, 9, 15);

  /** @scenario "A trace kept for the next tick is due by that tick however late the run started" */
  it.each([0, 1_000, 31_000, 59_998])(
    "is after a run that started %i ms late and by the next tick",
    (lateMs) => {
      const startedAt = tickAt + lateMs;
      const retryAt = microbatchRetryAt({ tickAt, startedAt });

      expect(retryAt).toBeGreaterThan(startedAt);
      expect(retryAt).toBeLessThanOrEqual(tickAt + MICROBATCH_TICK_MS);
    },
  );
});
