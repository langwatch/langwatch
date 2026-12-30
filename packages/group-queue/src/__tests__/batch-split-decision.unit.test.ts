/** Which failed batches split, and which go through the retry or wait path whole. */
import { describe, expect, it } from "vitest";

import { bisectsCoalescedBatch, splitsGroupBatch } from "../groupQueue.ts";

const waiting = { retryable: true, retryAfterMs: 30_000, waiting: true };
const overloaded = { retryable: true, retryAfterMs: 2_000 };
const refused = { retryable: false };
const failed = { retryable: true };

describe("splitting a failed batch", () => {
  describe("given a batch whose handler waits on other work", () => {
    /** @scenario "A batch whose handler waits is kept whole, while a refusal is still narrowed" */
    it("keeps it whole, while a cross-group batch still narrows a permanent refusal", () => {
      expect(splitsGroupBatch(waiting)).toBe(false);
      expect(bisectsCoalescedBatch(waiting)).toBe(false);
      expect(splitsGroupBatch({ retryable: true, waiting: true })).toBe(false);

      expect(splitsGroupBatch(refused)).toBe(true);
      expect(bisectsCoalescedBatch(refused)).toBe(false);
    });
  });

  describe("given a batch that failed some other way", () => {
    it("keeps an overload whole and splits an ordinary failure", () => {
      expect(splitsGroupBatch(overloaded)).toBe(false);
      expect(bisectsCoalescedBatch(overloaded)).toBe(false);
      expect(splitsGroupBatch(failed)).toBe(true);
      expect(bisectsCoalescedBatch(failed)).toBe(true);
    });
  });
});
