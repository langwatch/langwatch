// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * Who pays for a billable Strict check is one rule (ADR-250 decisions 1 and 7).
 * @see enterprise/modules/billing/specs/credits.feature
 */
import { describe, expect, it } from "vitest";

import { creditPayerOf } from "../credit-payer.rules.ts";

const FIVE_DOLLARS = 5_000_000_000;

describe("creditPayerOf", () => {
  describe("when the balance was read", () => {
    /** @scenario "The payer follows credits, then the monthly bill, then nobody" */
    it.each([
      { balanceNanoUsd: FIVE_DOLLARS, usageBilled: true, payer: "credits" },
      { balanceNanoUsd: FIVE_DOLLARS, usageBilled: false, payer: "credits" },
      { balanceNanoUsd: 1, usageBilled: false, payer: "credits" },
      { balanceNanoUsd: 0, usageBilled: true, payer: "monthly_bill" },
      { balanceNanoUsd: 0, usageBilled: false, payer: "none" },
    ])(
      "answers $payer for a balance of $balanceNanoUsd nano-USD, usage billed $usageBilled",
      ({ balanceNanoUsd, usageBilled, payer }) => {
        expect(creditPayerOf({ balanceNanoUsd, usageBilled })).toBe(payer);
      },
    );
  });

  describe("when the balance could not be read", () => {
    /** @scenario "A failed balance read is never free" */
    it.each([
      { usageBilled: true, payer: "monthly_bill" },
      { usageBilled: false, payer: "unknown" },
    ])("answers $payer, usage billed $usageBilled", ({ usageBilled, payer }) => {
      expect(creditPayerOf({ balanceNanoUsd: null, usageBilled })).toBe(payer);
    });
  });
});
