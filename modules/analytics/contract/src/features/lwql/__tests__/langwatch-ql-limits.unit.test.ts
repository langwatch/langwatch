/**
 * The shipped scan ceiling against the time budget it stands in for.
 * @see specs/analytics/lwql-heavy-and-burst-resilience.feature
 */
import { describe, expect, it } from "vitest";

import { DEFAULT_LWQL_RESOURCE_LIMITS } from "../langwatch-ql-limits.ts";

/** Bytes a four-thread read was seen to sustain: 9.3 GiB in 4.1 s. */
const OBSERVED_SCAN_BYTES_PER_SECOND = 2_300_000_000;
/** The size at which the first statement was refused. */
const FIRST_REFUSAL_BYTES = 10_000_000_000;

describe("given the shipped LangWatchQL resource limits", () => {
  describe("when the byte ceiling is compared with the time budget", () => {
    /** @scenario "The scan ceiling leaves room for a heavy statement inside the time cap" */
    it("is above the first refusal and still reachable only inside the execution cap", () => {
      const { maxBytesToRead, maxExecutionTimeSeconds } = DEFAULT_LWQL_RESOURCE_LIMITS;

      expect(maxBytesToRead).toBeGreaterThan(FIRST_REFUSAL_BYTES);
      expect(maxBytesToRead / OBSERVED_SCAN_BYTES_PER_SECOND).toBeLessThan(maxExecutionTimeSeconds);
    });
  });
});
