/**
 * One judge call's hold on a free organization's dollar: each send adds its worst case, gives back
 * what it did not cost, and the call ends settled to its charge or released.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import { createTestLogger } from "@langwatch/test-harness";
import { describe, expect, it } from "vitest";

import { MemoryInstantEvalJudgeHoldRepository } from "../../repositories/memory/memory.instant-eval-judge-hold.repository.ts";
import { InstantEvalJudgeCallHoldService } from "../instant-eval-judge-call-hold.service.ts";

const ORGANIZATION_ID = "organization-1";
const ONE_DOLLAR = 1_000_000_000n;
/** No markup, so a cost of ours is held at itself and the numbers read plainly. */
const PRICING = { usdPerMillionInputTokens: 1, markup: 1 };

function callHold({
  holds,
  roomNanoUsd,
}: {
  holds: MemoryInstantEvalJudgeHoldRepository;
  roomNanoUsd: bigint;
}) {
  return InstantEvalJudgeCallHoldService.create({
    holds,
    organizationId: ORGANIZATION_ID,
    spentNanoUsd: ONE_DOLLAR - roomNanoUsd,
    pricing: PRICING,
    logger: createTestLogger().logger,
  });
}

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
});
