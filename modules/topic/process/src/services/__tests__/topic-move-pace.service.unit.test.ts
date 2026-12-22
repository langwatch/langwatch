/**
 * The rate every project moved by one worker shares.
 * Spec: modules/topic/specs/topic-move-to-evaluation.feature.
 */
import { describe, expect, it } from "vitest";

import {
  TOPIC_MOVE_BACKFILL_PAGE,
  TOPIC_MOVE_RESULTS_PER_MINUTE,
} from "../../rules/topic-move.rules.ts";
import { TopicMovePaceService } from "../topic-move-pace.service.ts";

const PAGE_MS = (TOPIC_MOVE_BACKFILL_PAGE * 60_000) / TOPIC_MOVE_RESULTS_PER_MINUTE;

function paceAt(clock: { nowMs: number }) {
  const waits: number[] = [];
  const pace = TopicMovePaceService.create({
    now: () => clock.nowMs,
    wait: async ({ ms }) => {
      waits.push(ms);
    },
  });
  return { pace, waits };
}

describe("TopicMovePaceService", () => {
  describe("when many projects send a full page at the same moment", () => {
    /** @scenario "Every project a worker moves shares one sending rate" */
    it("gives each page its own slot, so a minute never carries more than the rate", async () => {
      const { pace, waits } = paceAt({ nowMs: 1_000 });

      await Promise.all(
        Array.from({ length: 25 }, () => pace.waitForSlot({ results: TOPIC_MOVE_BACKFILL_PAGE })),
      );

      expect(waits).toEqual(Array.from({ length: 24 }, (_, index) => (index + 1) * PAGE_MS));
      const pagesInFirstMinute = 1 + waits.filter((ms) => ms < 60_000).length;
      expect(pagesInFirstMinute * TOPIC_MOVE_BACKFILL_PAGE).toBeLessThanOrEqual(
        TOPIC_MOVE_RESULTS_PER_MINUTE,
      );
    });
  });

  describe("when projects have few results", () => {
    it("charges a page by its own size and an empty one nothing", async () => {
      const { pace, waits } = paceAt({ nowMs: 1_000 });

      await pace.waitForSlot({ results: 5 });
      await pace.waitForSlot({ results: 0 });
      await pace.waitForSlot({ results: 5 });

      expect(waits).toEqual([(5 * 60_000) / TOPIC_MOVE_RESULTS_PER_MINUTE]);
    });
  });

  describe("when the worker was idle", () => {
    it("sends at once", async () => {
      const clock = { nowMs: 1_000 };
      const { pace, waits } = paceAt(clock);
      await pace.waitForSlot({ results: TOPIC_MOVE_BACKFILL_PAGE });
      clock.nowMs += PAGE_MS;

      await pace.waitForSlot({ results: TOPIC_MOVE_BACKFILL_PAGE });

      expect(waits).toEqual([]);
    });
  });

  describe("when the pass is aborted while a page waits", () => {
    it("stops waiting", async () => {
      const pace = TopicMovePaceService.create({ now: () => 1_000 });
      const controller = new AbortController();
      await pace.waitForSlot({ results: TOPIC_MOVE_BACKFILL_PAGE });
      const waiting = pace.waitForSlot({
        results: TOPIC_MOVE_BACKFILL_PAGE,
        signal: controller.signal,
      });

      controller.abort();

      await expect(waiting).resolves.toBeUndefined();
    });
  });
});
