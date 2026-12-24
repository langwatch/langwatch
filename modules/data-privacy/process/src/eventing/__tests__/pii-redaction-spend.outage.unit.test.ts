/**
 * @vitest-environment node
 * A priced call whose queue is down for longer than the call's own three tries is billed once
 * the queue is back, through the module and the pipeline it registers.
 * Spec: modules/data-privacy/specs/pii-redaction-billing.feature
 */
import { InMemoryProcessStore } from "@langwatch/eventing";
import { PROVIDER_USAGE_RETRY_MAX_ATTEMPTS } from "@langwatch/gateway-contract";
import { describe, expect, it } from "vitest";

import { FailingQueue, paidPiiCaller } from "./fixtures/pii-redaction-spend-outage.fixture.ts";

async function callerOverOneQueue() {
  const queue = new FailingQueue();
  const caller = await paidPiiCaller({
    processStore: InMemoryProcessStore.createForTesting(),
    queueFactory: (definition) => queue.serve(definition),
  });
  return { queue, ...caller };
}

describe("given a paid organization's PII call while the queue is down", () => {
  describe("when the queue stays down past the call's own tries and then comes back", () => {
    /** @scenario "A priced fact whose write fails is recorded once the store is back, once" */
    it("records the fact exactly once, at its price", async () => {
      const { queue, redact, drainOutbox, pricedFacts } = await callerOverOneQueue();
      queue.isDown = true;

      const answer = await redact({ requestKey: "call-1" });
      expect(answer.text).toBe("<PERSON> asked about her order.");
      expect(queue.refusedSends).toBe(3);

      // Two hours of test time: every retry the outbox makes meets the same outage.
      await drainOutbox({ passes: 4 });
      expect(await pricedFacts()).toEqual([]);

      queue.isDown = false;
      await drainOutbox({ passes: 2 });
      await queue.drain({ rounds: 3 });

      const facts = await pricedFacts();
      expect(facts).toHaveLength(1);
      expect(facts[0]).toMatchObject({
        requestId: expect.stringMatching(/^piiredaction_/),
        priceNanoUsd: 17_000,
      });
    });
  });

  describe("when the queue stays down for every attempt the worker makes", () => {
    /** @scenario "A priced fact the worker can never send ends dead, after waits that grow" */
    it("sends once per attempt with a growing wait, then leaves the fact dead", async () => {
      const { queue, redact, drainOutbox, keptMessages, pricedFacts } = await callerOverOneQueue();
      queue.isDown = true;
      await redact({ requestKey: "call-1" });
      const sendsByTheCall = queue.refusedSends;

      // Attempt 1 at once, attempt 2 after 5 s, attempt 3 only after 10 s more.
      await drainOutbox({ everyMs: 1_000 });
      await drainOutbox({ everyMs: 6_000 });
      expect(queue.refusedSends - sendsByTheCall).toBe(2);
      await drainOutbox({ everyMs: 6_000 });
      expect(queue.refusedSends - sendsByTheCall).toBe(2);
      await drainOutbox({ everyMs: 6_000 });
      expect(queue.refusedSends - sendsByTheCall).toBe(3);

      await drainOutbox({ passes: PROVIDER_USAGE_RETRY_MAX_ATTEMPTS + 2 });

      expect(queue.refusedSends - sendsByTheCall).toBe(PROVIDER_USAGE_RETRY_MAX_ATTEMPTS);
      expect(await keptMessages()).toMatchObject([
        { status: "dead", attempts: PROVIDER_USAGE_RETRY_MAX_ATTEMPTS },
      ]);
      expect(await pricedFacts()).toEqual([]);
    });
  });

  describe("when the call's writes land after it gave up on them and kept the fact", () => {
    /** @scenario "A priced fact that lands late and is sent again is recorded once" */
    it("records one fact, though the worker sends the kept one too", async () => {
      const { queue, redact, drainOutbox, pricedFacts } = await callerOverOneQueue();
      queue.isSlow = true;
      await redact({ requestKey: "call-1" });
      expect(await queue.landLate()).toBe(3);
      await queue.drain({ rounds: 3 });
      expect(await pricedFacts()).toHaveLength(1);

      await drainOutbox();
      expect(queue.stagedCount).toBe(1);
      await queue.drain({ rounds: 3 });

      expect(queue.stagedCount).toBe(0);
      expect(await pricedFacts()).toHaveLength(1);
    });
  });
});
