/**
 * @vitest-environment node
 * The Strict free allowance as one rule over usage billing and lifetime priced spend, and the
 * newest usage-billed fact winning.
 * Spec: modules/data-privacy/specs/pii-strict-free-allowance.feature
 */
import { PII_STRICT_FREE_ALLOWANCE_NANO_USD } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { describe, expect, it } from "vitest";

import {
  piiStrictFreeAllowanceOf,
  usageBillingFactWins,
} from "../pii-strict-free-allowance.rules.ts";

const CENT = 10_000_000;

describe("given the Strict free allowance", () => {
  it("is one dollar", () => {
    expect(PII_STRICT_FREE_ALLOWANCE_NANO_USD).toBe(100 * CENT);
  });

  describe("when a free organisation has spent $0.38", () => {
    /** @scenario "A free organisation with spend under $1.00 has the rest of its allowance left" */
    it("has $0.62 of $1.00 left", () => {
      expect(
        piiStrictFreeAllowanceOf({
          usageBilling: { outcome: "folded", usageBilled: false, paidPlan: false },
          spentNanoUsd: 38 * CENT,
        }),
      ).toEqual({ kind: "free", spentNanoUsd: 38 * CENT, leftNanoUsd: 62 * CENT });
    });
  });

  describe("when a free organisation has spent $1.00 or more", () => {
    /** @scenario "A free organisation whose spend reached $1.00 has used its allowance" */
    it("has nothing left, never a negative amount", () => {
      for (const spentNanoUsd of [100 * CENT, 103 * CENT]) {
        expect(
          piiStrictFreeAllowanceOf({
            usageBilling: { outcome: "folded", usageBilled: false, paidPlan: false },
            spentNanoUsd,
          }),
        ).toEqual({ kind: "free", spentNanoUsd, leftNanoUsd: 0 });
      }
    });
  });

  describe("when the organisation is usage billed", () => {
    /** @scenario "A usage-billed organisation has no allowance, whatever its spend" */
    it("pays on the monthly bill", () => {
      expect(
        piiStrictFreeAllowanceOf({
          usageBilling: { outcome: "folded", usageBilled: true, paidPlan: true },
          spentNanoUsd: 4_000 * CENT,
        }),
      ).toEqual({ kind: "billed" });
    });
  });

  describe("when the organisation pays for a plan the meter does not bill, such as tiered", () => {
    /** @scenario "A paying organisation the meter does not bill is not capped" */
    it("is uncapped and shown no allowance, as today", () => {
      expect(
        piiStrictFreeAllowanceOf({
          usageBilling: { outcome: "folded", usageBilled: false, paidPlan: true },
          spentNanoUsd: 4_000 * CENT,
        }),
      ).toEqual({ kind: "paid_unbilled" });
    });
  });

  describe("when billing never told data-privacy about the organisation", () => {
    /** @scenario "An organisation billing never told us about is read as free" */
    it("reads it as free with its spend counted", () => {
      expect(
        piiStrictFreeAllowanceOf({
          usageBilling: { outcome: "never_folded" },
          spentNanoUsd: 10 * CENT,
        }),
      ).toEqual({ kind: "free", spentNanoUsd: 10 * CENT, leftNanoUsd: 90 * CENT });
    });
  });
});

describe("given a usage-billed fact data-privacy holds", () => {
  const real = (occurredAtMs: number, usageBilled = true) => ({
    usageBilled,
    occurredAtMs,
    fromCatchUp: false,
  });
  const catchUp = (occurredAtMs: number, usageBilled = true) => ({
    usageBilled,
    occurredAtMs,
    fromCatchUp: true,
  });

  /** @scenario "The newest usage-billed fact wins, and a real fact wins a tie over a catch-up" */
  it("keeps the held fact over an older one or a catch-up of the same instant", () => {
    expect(usageBillingFactWins({ held: null, incoming: catchUp(10) })).toBe(true);
    expect(usageBillingFactWins({ held: real(10), incoming: catchUp(20) })).toBe(true);
    expect(usageBillingFactWins({ held: real(20), incoming: real(10, false) })).toBe(false);
    expect(usageBillingFactWins({ held: real(10, false), incoming: catchUp(10) })).toBe(false);
    expect(usageBillingFactWins({ held: catchUp(10), incoming: real(10, false) })).toBe(true);
    expect(usageBillingFactWins({ held: real(10), incoming: real(10, false) })).toBe(false);
  });
});
