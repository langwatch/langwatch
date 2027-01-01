/**
 * @vitest-environment node
 * @see specs/upgrade/live-test-fixtures.feature
 */
import { nowInstant } from "@langwatch/time";
import { afterEach, describe, expect, it } from "vitest";

import { giveClockBack, moveClockOn, waitPastDelay } from "../test-clock.ts";

const MINUTE_MS = 60_000;

describe("a live suite's clock", () => {
  afterEach(() => giveClockBack());

  describe("when it is moved on a minute, twice", () => {
    it("reads two minutes later on every clock the product reads, and keeps running", async () => {
      const before = Date.now();

      moveClockOn({ ms: MINUTE_MS });
      moveClockOn({ ms: MINUTE_MS });

      const moved = [Date.now(), new Date().getTime(), nowInstant().epochMilliseconds];
      for (const now of moved) expect(now - before).toBeGreaterThanOrEqual(2 * MINUTE_MS);
      for (const now of moved) expect(now - before).toBeLessThan(3 * MINUTE_MS);
      const [first] = moved;
      await expect.poll(() => Date.now()).toBeGreaterThan(first ?? 0);
    });

    it("still knows a date made before, and makes one from its parts unmoved", () => {
      const before = new Date(0);

      moveClockOn({ ms: MINUTE_MS });

      expect(before instanceof Date).toBe(true);
      expect(new Date() instanceof Date).toBe(true);
      expect({} instanceof Date).toBe(false);
      expect(new Date(1_000).getTime()).toBe(1_000);
      expect(new Date("2026-01-01T00:00:00Z").toISOString()).toBe("2026-01-01T00:00:00.000Z");
    });

    it("is the real clock again once given back", () => {
      const before = Date.now();
      moveClockOn({ ms: MINUTE_MS });

      giveClockBack();

      expect(Date.now() - before).toBeLessThan(MINUTE_MS);
    });
  });

  describe("when work is held back for a minute", () => {
    /** @scenario "A live suite moves the clock past a delay of the product" */
    it("passes once the clock moved past the delay", async () => {
      const dueAt = Date.now() + MINUTE_MS;

      const answer = await waitPastDelay({
        check: async () => {
          if (Date.now() < dueAt) throw new Error("not due yet");
          return "done";
        },
        delayMs: MINUTE_MS,
        everyMs: 10,
        timeoutMs: 5_000,
      });

      expect(answer).toBe("done");
    });

    it("fails with the check's own error when it never passes", async () => {
      const waited = waitPastDelay({
        check: async () => {
          throw new Error("never");
        },
        delayMs: MINUTE_MS,
        everyMs: 10,
        timeoutMs: 50,
      });

      await expect(waited).rejects.toThrow("never");
    });
  });
});
