/**
 * One judge call's hold on a free organization's dollar: each send adds its worst case, gives back
 * what it did not cost, and the call ends settled to its charge or released.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import { createTestLogger } from "@langwatch/test-harness";
import { describe, expect, it } from "vitest";

import {
  callHold,
  ORGANIZATION_ID,
} from "../../__tests__/support/instant-eval-judge-call-hold.test-fakes.ts";
import { MemoryInstantEvalJudgeHoldRepository } from "../../repositories/memory/memory.instant-eval-judge-hold.repository.ts";

describe("given a call with room for 100 units", () => {
  describe("when a send held 80 and failed without cost", () => {
    /** @scenario "A free organization's judge call holds its worst case before anything is sent" */
    it("gives the 80 back at once, so a 40 fallback fits", async () => {
      const holds = MemoryInstantEvalJudgeHoldRepository.create();
      const hold = callHold({ holds, roomNanoUsd: 100n });

      expect(await hold.hold(80)).toBe(true);
      hold.settle({ heldNanoUsd: 80, costNanoUsd: 0 });

      expect(await hold.hold(40)).toBe(true);
      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(40);
    });
  });

  describe("when two sends go out together", () => {
    /** @scenario "A burst of judge calls never takes a free organization past one dollar" */
    it("holds the first and refuses the second when both do not fit", async () => {
      const holds = MemoryInstantEvalJudgeHoldRepository.create();
      const hold = callHold({ holds, roomNanoUsd: 100n });

      const held = await Promise.all([hold.hold(60), hold.hold(60)]);

      expect(held).toEqual([true, false]);
      expect(hold.isRefused).toBe(true);
      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(60);
    });
  });

  describe("when a send's worst case has no price", () => {
    /** @scenario "A free organization's judge call holds its worst case before anything is sent" */
    it("refuses it and holds nothing", async () => {
      const holds = MemoryInstantEvalJudgeHoldRepository.create();
      const hold = callHold({ holds, roomNanoUsd: 100n });

      expect(await hold.hold(Number.POSITIVE_INFINITY)).toBe(false);
      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(0);
    });
  });

  describe("when the call ends", () => {
    /** @scenario "A judge call that fails or bills nothing releases its hold" */
    it("settles to the charge, or releases when nothing was charged", async () => {
      const holds = MemoryInstantEvalJudgeHoldRepository.create();
      const charged = callHold({ holds, roomNanoUsd: 100n });
      const free = callHold({ holds, roomNanoUsd: 100n });
      await charged.hold(50);
      await free.hold(30);

      await charged.finish({ priceUsd: 20 / 1_000_000_000 });
      await free.finish({ priceUsd: 0 });

      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(20);
    });
  });

  describe("when a charged call was billed past the room its hold had", () => {
    /** @scenario "A charged call's hold stands until its spend row counts the charge" */
    it("holds the whole charge, already incurred, rather than what fitted", async () => {
      const holds = MemoryInstantEvalJudgeHoldRepository.create();
      const hold = callHold({ holds, roomNanoUsd: 100n });
      await hold.hold(50);

      await hold.finish({ priceUsd: 200 / 1_000_000_000 });

      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(200);
    });

    /** @scenario "A charged call's hold stands until its spend row counts the charge" */
    it("logs the charge past its hold at error, naming both", async () => {
      const { logger, lines } = createTestLogger();
      const hold = callHold({
        holds: MemoryInstantEvalJudgeHoldRepository.create(),
        roomNanoUsd: 100n,
        logger,
      });
      await hold.hold(50);

      await hold.finish({ priceUsd: 200 / 1_000_000_000 });

      const overage = lines.find((line) => line.level === 50);
      expect(overage).toMatchObject({ heldNanoUsd: 50, chargedNanoUsd: 200 });
    });

    /** @scenario "A charged call's hold stands until its spend row counts the charge" */
    it("logs nothing at error for a charge within its hold", async () => {
      const { logger, lines } = createTestLogger();
      const hold = callHold({
        holds: MemoryInstantEvalJudgeHoldRepository.create(),
        roomNanoUsd: 100n,
        logger,
      });
      await hold.hold(50);

      await hold.finish({ priceUsd: 50 / 1_000_000_000 });

      expect(lines.filter((line) => line.level >= 50)).toEqual([]);
    });
  });

  describe("when another call's spend row lands while this call is out", () => {
    /** @scenario "A spend row that lands while a call is out counts in the call's next send" */
    it("counts that charge, whose hold the row released, in the next send's room", async () => {
      const holds = MemoryInstantEvalJudgeHoldRepository.create();
      const base = { organizationId: ORGANIZATION_ID, limitNanoUsd: 100, ttlMs: 60_000 };
      await holds.reserve({ ...base, holdId: "single:other", nanoUsd: 50 });
      const posted = await holds.getPosted({ organizationId: ORGANIZATION_ID });
      const hold = callHold({ holds, roomNanoUsd: 100n, posted });
      expect(await hold.hold(40)).toBe(true);

      await holds.post({ organizationId: ORGANIZATION_ID, nanoUsd: 50, holdId: "single:other" });

      expect(await hold.hold(20)).toBe(false);
      expect(await hold.hold(10)).toBe(true);
    });
  });

  describe("when the call's settle reaches the store after its spend row released the hold", () => {
    /** @scenario "A charged call's hold stands until its spend row counts the charge" */
    it("does not bring the hold back", async () => {
      const holds = MemoryInstantEvalJudgeHoldRepository.create();
      const hold = callHold({ holds, roomNanoUsd: 100n });
      await hold.hold(50);
      await holds.post({ organizationId: ORGANIZATION_ID, nanoUsd: 20, holdId: hold.id });

      await hold.finish({ priceUsd: 20 / 1_000_000_000 });

      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(0);
    });
  });

  describe("when the call has finished and its spend row released the hold", () => {
    /** @scenario "A charged call's hold stands until its spend row counts the charge" */
    it("never puts the hold back, whatever a late leg settles", async () => {
      const holds = MemoryInstantEvalJudgeHoldRepository.create();
      const hold = callHold({ holds, roomNanoUsd: 100n });
      await hold.hold(50);
      await hold.finish({ priceUsd: 20 / 1_000_000_000 });
      await holds.post({ organizationId: ORGANIZATION_ID, nanoUsd: 20, holdId: hold.id });

      hold.settle({ heldNanoUsd: 50, costNanoUsd: 10 });
      await hold.finish({ priceUsd: 20 / 1_000_000_000 });

      expect(await hold.hold(10)).toBe(false);
      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(0);
    });
  });
});
