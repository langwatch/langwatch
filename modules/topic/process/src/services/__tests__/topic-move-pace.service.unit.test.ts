/**
 * The rate every project moved by any worker shares.
 * Spec: modules/topic/specs/topic-move-to-evaluation.feature.
 */
import { describe, expect, it } from "vitest";

import {
  TOPIC_MOVE_BACKFILL_PAGE,
  TOPIC_MOVE_HISTORY_MS_PER_PASS,
  TOPIC_MOVE_RESULTS_PER_MINUTE,
} from "../../rules/topic-move.rules.ts";
import { TopicMovePaceService } from "../topic-move-pace.service.ts";

const PAGE_MS = (TOPIC_MOVE_BACKFILL_PAGE * 60_000) / TOPIC_MOVE_RESULTS_PER_MINUTE;

/** Workers sharing one store of expiring claims, on a clock that only their waits move. */
function fleetOf(workers: number) {
  const clock = { nowMs: 0 };
  const expiries = new Map<string, number>();
  const paces = Array.from({ length: workers }, () =>
    TopicMovePaceService.create({
      claims: {
        claim: async ({ key, ttlSeconds }) => {
          if ((expiries.get(key) ?? 0) > clock.nowMs) return false;
          expiries.set(key, clock.nowMs + ttlSeconds * 1000);
          return true;
        },
      },
      wait: async ({ ms }) => {
        clock.nowMs += ms / workers;
      },
    }),
  );
  const sentAt: number[] = [];
  const send = async ({ worker, results }: { worker: number; results: number }) => {
    await paces[worker]?.waitForSlot({ results });
    sentAt.push(clock.nowMs);
  };
  return { clock, sentAt, send };
}

describe("TopicMovePaceService", () => {
  describe("when several workers each send full pages for many projects", () => {
    /** @scenario "Every project moved by any worker shares one sending rate" */
    it("sends one page per slot across all of them", async () => {
      const { sentAt, send } = fleetOf(3);

      await Promise.all(
        Array.from({ length: 12 }, (_, index) =>
          send({ worker: index % 3, results: TOPIC_MOVE_BACKFILL_PAGE }),
        ),
      );

      const gaps = sentAt.slice(1).map((at, index) => at - (sentAt[index] ?? 0));
      expect(gaps).toHaveLength(11);
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(PAGE_MS - 1_000);
      expect(sentAt.at(-1)).toBeGreaterThanOrEqual(11 * PAGE_MS);
    });
  });

  describe("when projects have few results", () => {
    /** @scenario "Every project moved by any worker shares one sending rate" */
    it("holds the slot for a page's own size, and not at all for an empty one", async () => {
      const { sentAt, send } = fleetOf(1);

      await send({ worker: 0, results: 5 });
      await send({ worker: 0, results: 0 });
      await send({ worker: 0, results: 5 });

      expect(sentAt).toEqual([0, 0, 1_000]);
    });
  });

  describe("when the pass is aborted while pages wait", () => {
    it("stops waiting, and leaves the line free for the next pass", async () => {
      let isHeld = true;
      const pace = TopicMovePaceService.create({ claims: { claim: async () => !isHeld } });
      const controller = new AbortController();
      const { signal } = controller;
      const waiting = [
        pace.waitForSlot({ results: 5, signal }),
        pace.waitForSlot({ results: 5, signal }),
      ];

      controller.abort();
      await Promise.all(waiting);
      isHeld = false;

      await expect(pace.waitForSlot({ results: 5 })).resolves.toBe(true);
    });
  });

  describe("when the pass runs out of time while a page waits", () => {
    /** @scenario "A pass stops sending history after five minutes and the next pass goes on" */
    it("refuses the page, and sends again once the next pass starts", async () => {
      const clock = { nowMs: 0 };
      let isHeld = true;
      const pace = TopicMovePaceService.create({
        claims: { claim: async () => !isHeld },
        wait: async ({ ms }) => {
          clock.nowMs += ms;
        },
        now: () => clock.nowMs,
      });

      pace.startPass();
      await expect(pace.waitForSlot({ results: 5 })).resolves.toBe(false);
      expect(clock.nowMs).toBe(TOPIC_MOVE_HISTORY_MS_PER_PASS);
      isHeld = false;
      await expect(pace.waitForSlot({ results: 5 })).resolves.toBe(false);

      pace.startPass();
      await expect(pace.waitForSlot({ results: 5 })).resolves.toBe(true);
    });
  });

  describe("when the store refuses a claim with an error", () => {
    it("fails that page and lets the next one ask", async () => {
      let calls = 0;
      const pace = TopicMovePaceService.create({
        claims: {
          claim: async () => {
            calls++;
            if (calls === 1) throw new Error("connection lost");
            return true;
          },
        },
      });

      await expect(pace.waitForSlot({ results: 5 })).rejects.toThrow("connection lost");
      await expect(pace.waitForSlot({ results: 5 })).resolves.toBe(true);
    });
  });
});
