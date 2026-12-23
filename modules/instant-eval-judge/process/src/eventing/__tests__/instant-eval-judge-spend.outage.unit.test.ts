/**
 * @vitest-environment node
 * A paid judge call whose queue is down for longer than the call's own three tries is charged
 * once the queue is back, through the module and the pipeline it registers.
 * Spec: modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import { InMemoryProcessStore } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import { judgeCallerWith } from "./fixtures/instant-eval-judge-spend-outage.fixtures.ts";

const caller = () => judgeCallerWith({ processStore: InMemoryProcessStore.createForTesting() });

describe("given a paid judge call while the queue is down", () => {
  describe("when the queue stays down past the call's own tries and then comes back", () => {
    /** @scenario "A judge call's priced fact that cannot be appended lands once the queue is back" */
    it("answers the verdict and charges the call exactly once", async () => {
      const { queue, judge, drainOutbox, pricedRequestIds, spentNanoUsd } = await caller();
      queue.isDown = true;

      const answer = await judge({ requestKey: "call-1" });
      expect(answer.outcome).toBe("judged");
      expect(queue.refusedSends).toBe(3);

      // Two hours of test time: every retry the outbox makes meets the same outage.
      await drainOutbox({ passes: 4 });
      expect(await pricedRequestIds()).toEqual([]);

      queue.isDown = false;
      await drainOutbox({ passes: 2 });
      await queue.drain({ rounds: 4 });

      expect(await pricedRequestIds()).toHaveLength(1);
      expect(await spentNanoUsd()).toBeGreaterThan(0n);
    });
  });

  describe("when a judged query's spend is recorded during the outage", () => {
    /** @scenario "A run's or judged query's spend that cannot be appended lands once the queue is back" */
    it("records it once under its own request id", async () => {
      const { queue, recordSpend, drainOutbox, pricedRequestIds } = await caller();
      queue.isDown = true;

      await recordSpend({ requestId: "instanteval_query-1" });

      queue.isDown = false;
      await drainOutbox({ passes: 2 });
      await queue.drain({ rounds: 4 });
      expect(await pricedRequestIds()).toEqual(["instanteval_query-1"]);
    });
  });

  describe("when the call's appends land after it gave up on them and kept the fact", () => {
    /** @scenario "A judge call's priced fact that lands late and is sent again is charged once" */
    it("charges the call once, though the worker sends the kept fact too", async () => {
      const { queue, judge, drainOutbox, pricedRequestIds, spentNanoUsd } = await caller();
      queue.isSlow = true;
      await judge({ requestKey: "call-1" });
      expect(await queue.landLate()).toBe(3);
      await queue.drain({ rounds: 4 });
      const charged = await spentNanoUsd();
      expect(charged).toBeGreaterThan(0n);

      await drainOutbox();
      expect(queue.stagedCount).toBe(1);
      await queue.drain({ rounds: 4 });

      expect(queue.stagedCount).toBe(0);
      expect(await pricedRequestIds()).toHaveLength(1);
      expect(await spentNanoUsd()).toBe(charged);
    });
  });
});
