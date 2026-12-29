/**
 * Whether a hosted organization may run: a paid plan always, a free plan within its dollar.
 * @see modules/instant-eval/specs/instant-eval-opt-in.feature
 */

import { describe, expect, it } from "vitest";

import { InstantEvalPayerService } from "../instant-eval-payer.service.ts";

function payers({
  isFreePlan = true,
  isPast = (): boolean => false,
}: { isFreePlan?: boolean; isPast?: () => boolean } = {}) {
  let nowMs = 0;
  const asked: string[] = [];
  const service = InstantEvalPayerService.create({
    peers: {
      isFreePlan: async () => isFreePlan,
      isPastFreeAllowance: async (organizationId) => {
        asked.push(organizationId);
        return isPast();
      },
    },
    now: () => nowMs,
  });
  return {
    service,
    asked,
    advance: (ms: number) => {
      nowMs += ms;
    },
  };
}

describe("given an organization on the hosted service", () => {
  describe("when it is on a free plan within its free dollar", () => {
    /** @scenario "A released organization within its free allowance may judge, with nothing to charge" */
    it("may run", async () => {
      await expect(payers().service.mayRun("organization-1")).resolves.toBe(true);
    });
  });

  describe("when it is on a free plan past its free dollar", () => {
    /** @scenario "A released organization past its free allowance with nothing to charge may not judge, and is told to pay" */
    it("may not run", async () => {
      const { service } = payers({ isPast: () => true });
      await expect(service.mayRun("organization-1")).resolves.toBe(false);
    });
  });

  describe("when it is on a paid plan past its free dollar, metered or tiered", () => {
    /** @scenario "A released organization on a paid plan keeps judging past its free allowance" */
    it("may run, and its spend is never asked", async () => {
      const { service, asked } = payers({ isFreePlan: false, isPast: () => true });
      await expect(service.mayRun("organization-1")).resolves.toBe(true);
      expect(asked).toEqual([]);
    });
  });
});

describe("given an answer already read", () => {
  describe("when the organization then picks a paid plan", () => {
    /** @scenario "The answer is kept ten seconds, so a new plan is honoured within seconds" */
    it("is asked again after ten seconds and then may run", async () => {
      let isPast = true;
      const { service, asked, advance } = payers({ isPast: () => isPast });

      await expect(service.mayRun("organization-1")).resolves.toBe(false);
      isPast = false;
      advance(9_000);
      await expect(service.mayRun("organization-1")).resolves.toBe(false);
      advance(2_000);
      await expect(service.mayRun("organization-1")).resolves.toBe(true);
      expect(asked).toEqual(["organization-1", "organization-1"]);
    });
  });
});
