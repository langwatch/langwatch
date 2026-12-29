/**
 * Who pays for a run on the hosted service: a paid plan, or billing's payer for LangWatch models.
 * @see modules/instant-eval/specs/instant-eval-opt-in.feature
 */

import type { ModelCallPayer } from "@langwatch/enterprise-billing-contract";
import { describe, expect, it } from "vitest";

import { isModelCallPaid } from "../../rules/instant-eval-payer.rules.ts";
import { InstantEvalPayerService } from "../instant-eval-payer.service.ts";

function payers({
  isFreePlan = true,
  payer = "none",
  hasAllowanceLeft = false,
}: {
  isFreePlan?: boolean;
  payer?: ModelCallPayer | (() => ModelCallPayer);
  hasAllowanceLeft?: boolean;
} = {}) {
  let nowMs = 0;
  const asked: string[] = [];
  const service = InstantEvalPayerService.create({
    peers: {
      isFreePlan: async () => isFreePlan,
      modelCallPayer: async (organizationId) => {
        asked.push(organizationId);
        return typeof payer === "function" ? payer() : payer;
      },
      hasFreeAllowanceLeft: async () => hasAllowanceLeft,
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

describe("given billing's payer for a call to LangWatch models", () => {
  describe("when it is read as paying or not", () => {
    /** @scenario "Billing names who pays, and a balance it can't read pays for nothing" */
    it("pays with credits, the monthly bill or a licence, and never with nobody or an unread balance", () => {
      expect(isModelCallPaid("credits")).toBe(true);
      expect(isModelCallPaid("monthly_bill")).toBe(true);
      expect(isModelCallPaid("licence")).toBe(true);
      expect(isModelCallPaid("none")).toBe(false);
      expect(isModelCallPaid("unknown")).toBe(false);
    });
  });
});

describe("given an organization on the hosted service", () => {
  describe("when it is on a paid plan", () => {
    /** @scenario "A released organization on a paid plan may judge" */
    it("can pay, without billing being asked", async () => {
      const { service, asked } = payers({ isFreePlan: false });

      await expect(service.canPay("organization-1")).resolves.toBe(true);
      expect(asked).toEqual([]);
    });
  });

  describe("when it is on a free plan with credits", () => {
    /** @scenario "A released organization on a free plan with credits may judge" */
    it("can pay", async () => {
      await expect(payers({ payer: "credits" }).service.canPay("organization-1")).resolves.toBe(
        true,
      );
    });
  });

  describe("when it is on a free plan with nothing to charge, and its allowance is spent", () => {
    /** @scenario "A released organization past its free allowance with nothing to charge may not judge, and is told to pay" */
    it("can't pay, and may not run", async () => {
      const { service } = payers();
      await expect(service.canPay("organization-1")).resolves.toBe(false);
      await expect(service.mayRun("organization-1")).resolves.toBe(false);
    });
  });

  describe("when it is on a free plan with nothing to charge, within its allowance", () => {
    /** @scenario "A released organization within its free allowance may judge, with nothing to charge" */
    it("may run", async () => {
      const { service } = payers({ hasAllowanceLeft: true });
      await expect(service.mayRun("organization-1")).resolves.toBe(true);
    });
  });

  describe("when something can be charged", () => {
    /** @scenario "A released organization on a free plan with credits may judge" */
    it("may run without the allowance being read", async () => {
      const { service } = payers({ payer: "credits" });
      await expect(service.mayRun("organization-1")).resolves.toBe(true);
    });
  });
});

describe("given an answer already read", () => {
  describe("when the organization pays", () => {
    /** @scenario "Who pays is kept a minute, and an organization that can't pay is asked again within seconds" */
    it("is kept a minute", async () => {
      const { service, asked, advance } = payers({ payer: "credits" });

      await service.canPay("organization-1");
      advance(59_000);
      await service.canPay("organization-1");
      advance(2_000);
      await service.canPay("organization-1");

      expect(asked).toEqual(["organization-1", "organization-1"]);
    });
  });

  describe("when the organization can't pay, then buys credits", () => {
    /** @scenario "Who pays is kept a minute, and an organization that can't pay is asked again within seconds" */
    it("is asked again after ten seconds and then pays", async () => {
      let payer: ModelCallPayer = "none";
      const { service, advance } = payers({ payer: () => payer });

      await expect(service.canPay("organization-1")).resolves.toBe(false);
      payer = "credits";
      advance(9_000);
      await expect(service.canPay("organization-1")).resolves.toBe(false);
      advance(2_000);
      await expect(service.canPay("organization-1")).resolves.toBe(true);
    });
  });
});
