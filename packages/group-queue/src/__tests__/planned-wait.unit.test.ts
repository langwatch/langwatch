/** When a planned wait is surfaced; specs/planned-wait.feature. */
import { describe, expect, it } from "vitest";

import { PLANNED_WAIT_CONFIG, plannedWaitOf } from "../plannedWait.ts";

const NOW = 1_790_000_000_000;

describe("plannedWaitOf", () => {
  describe("given a job that started waiting longer ago than the surfacing window", () => {
    describe("when its handler waits again", () => {
      /** @scenario "The surfacing window counts from when the job started waiting" */
      it("surfaces the wait and keeps when the job started waiting", () => {
        const since = NOW - PLANNED_WAIT_CONFIG.surfaceAfterMs - 60_000;
        const recent = NOW - PLANNED_WAIT_CONFIG.surfaceAfterMs + 60_000;

        expect(plannedWaitOf({ waitingSince: since, retryAfterMs: 60_000, nowMs: NOW })).toEqual({
          waitingSince: since,
          delayMs: 60_000,
          surfaced: true,
        });
        expect(
          plannedWaitOf({ waitingSince: recent, retryAfterMs: 60_000, nowMs: NOW }).surfaced,
        ).toBe(false);
      });
    });
  });

  describe("given a job that has not waited before", () => {
    it("starts its wait now, unsurfaced", () => {
      expect(plannedWaitOf({ waitingSince: undefined, retryAfterMs: 60_000, nowMs: NOW })).toEqual({
        waitingSince: NOW,
        delayMs: 60_000,
        surfaced: false,
      });
    });
  });

  describe("given a wait naming less than the shortest delay, or none", () => {
    it("waits the shortest delay", () => {
      for (const retryAfterMs of [undefined, 0, 50]) {
        expect(plannedWaitOf({ waitingSince: NOW, retryAfterMs, nowMs: NOW }).delayMs).toBe(
          PLANNED_WAIT_CONFIG.minDelayMs,
        );
      }
    });
  });
});
