/**
 * The in-process twin of the token-bucket script keeps the script's refill rule.
 * @see modules/instant-eval/specs/classifier.feature
 */

import { describe, expect, it } from "vitest";

import { MemoryInstantEvalRateLimitRepository } from "../memory.instant-eval-rate-limit.repository.ts";

const BUCKETS = {
  capacity: 100,
  tokensPerSecond: 1_000,
  tenantCapacity: 100,
  tenantTokensPerSecond: 1_000,
};
const WANTED = 10;
const START_MS = 1_000_000_000;

/** Tokens granted in one second of calls every 5 ms, two callers alternating, A `skewMs` ahead. */
async function grantedInOneSecond({ skewMs }: { skewMs: number }): Promise<number> {
  const repository = MemoryInstantEvalRateLimitRepository.create();
  const take = (nowMs: number) =>
    repository.take({ wanted: WANTED, tenantId: "tenant", nowMs, buckets: BUCKETS });
  while ((await take(START_MS)) === 0);
  let granted = 0;
  for (let elapsedMs = 5; elapsedMs <= 1_000; elapsedMs += 5) {
    const isCallerA = elapsedMs % 10 === 0;
    const wait = await take(START_MS + elapsedMs + (isCallerA ? skewMs : 0));
    if (wait === 0) granted += WANTED;
  }
  return granted;
}

describe("MemoryInstantEvalRateLimitRepository", () => {
  describe("given two callers whose clocks are twenty milliseconds apart", () => {
    /** @scenario "Pods whose clocks disagree still share one token rate" */
    it("grants one second of refill, as it does for callers whose clocks agree", async () => {
      const aligned = await grantedInOneSecond({ skewMs: 0 });
      const skewed = await grantedInOneSecond({ skewMs: 20 });

      expect(aligned).toBe(1_000);
      expect(skewed).toBeGreaterThanOrEqual(aligned);
      expect(skewed).toBeLessThanOrEqual(aligned + BUCKETS.capacity);
    });
  });

  describe("given a bucket drained by a caller whose clock is twenty milliseconds ahead", () => {
    /** @scenario "A pod whose clock is behind waits until the bucket can grant it" */
    it("tells the caller behind to wait long enough that asking again is granted", async () => {
      const repository = MemoryInstantEvalRateLimitRepository.create();
      const take = (nowMs: number) =>
        repository.take({ wanted: WANTED, tenantId: "tenant", nowMs, buckets: BUCKETS });
      while ((await take(START_MS + 20)) === 0);

      const wait = await take(START_MS);

      expect(wait).toBe(30);
      expect(await take(START_MS + wait)).toBe(0);
    });
  });
});
