/**
 * @vitest-environment node
 * On LangWatch Cloud a new rule that hides names needs a way to pay as well as the price.
 * Spec: modules/data-privacy/specs/pii-names-need-price.feature
 */
import type { DataPrivacyConfig } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import {
  PROJECT,
  STRICT,
  REFUSED,
  TEXT,
  custom,
  organization,
} from "./data-privacy-pii-names-price.fixture.ts";

const UNPAID = { code: "pii_names_payment_required", httpStatus: 409 };

describe("given prepaid credits are released to an organization", () => {
  describe("when its admin accepted the price and it cannot pay", () => {
    /** @scenario "The accepted price is not enough without credits or a monthly bill" */
    it.each([STRICT, custom("PERSON")])(
      "refuses a new rule that hides names: %j",
      async (config) => {
        const { save, storedPii } = await organization({ accepted: true, payer: "none" });

        await expect(save({ config })).rejects.toMatchObject({
          ...UNPAID,
          meta: { reason: "no_credits" },
        });

        await expect(storedPii()).resolves.toBeUndefined();
      },
    );

    /** @scenario "A rule that already hides names keeps saving and working without a way to pay" */
    it("stores a change to its Strict rule and hides names in the next trace", async () => {
      const { save, storedPii, storeSpan } = await organization({
        payer: "none",
        before: [{ scope: PROJECT, config: STRICT }],
      });
      const exceptions: DataPrivacyConfig = {
        pii: { level: "strict", exceptPatterns: ["ORDER-\\d+"] },
      };

      await save({ config: exceptions });

      await expect(storedPii()).resolves.toEqual(exceptions.pii);
      expect((await storeSpan(TEXT)).text).not.toMatch(/Julia|Berlin|X1234567/);
    });
  });

  describe("when it can pay", () => {
    /** @scenario "Credits or a monthly bill let the accepted price hide names" */
    it.each(["credits", "monthly_bill"] as const)(
      "stores a new Strict rule on %s",
      async (payer) => {
        const { save, storedPii } = await organization({ accepted: true, payer });

        await save({ config: STRICT });

        await expect(storedPii()).resolves.toEqual(STRICT.pii);
      },
    );

    /** @scenario "A way to pay does not replace the accepted price" */
    it("still asks for the accepted price", async () => {
      const { save } = await organization({ payer: "credits" });

      await expect(save({ config: STRICT })).rejects.toMatchObject(REFUSED);
    });
  });

  describe("when billing cannot say who pays", () => {
    /** @scenario "A balance that cannot be read asks for another try" */
    it("refuses as temporarily unavailable and stores nothing", async () => {
      const { save, storedPii } = await organization({ accepted: true, payer: "unknown" });

      await expect(save({ config: STRICT })).rejects.toMatchObject({
        code: "hosted_service_unavailable",
        httpStatus: 503,
        retryable: true,
      });

      await expect(storedPii()).resolves.toBeUndefined();
    });
  });
});

describe("given an organization the model is not offered to", () => {
  /** @scenario "A free organization the model is not offered to cannot start hiding names" */
  it("refuses a new Strict rule on a free plan", async () => {
    const { save } = await organization({ modelOffered: false, plan: "free" });

    await expect(save({ config: STRICT })).rejects.toMatchObject({
      ...UNPAID,
      meta: { reason: "free_plan" },
    });
  });

  /** @scenario "A free organization the model is not offered to cannot start hiding names" */
  it.each(["paid", "unread"] as const)("stores it on a plan that is %s", async (plan) => {
    const { save, storedPii } = await organization({ modelOffered: false, plan });

    await save({ config: STRICT });

    await expect(storedPii()).resolves.toEqual(STRICT.pii);
  });
});
