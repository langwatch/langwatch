/**
 * @see modules/instant-eval/specs/instant-eval-opt-in.feature
 */
import { describe, expect, it } from "vitest";

import { instantEvalRefusalOf } from "../instant-eval-refusal.rules.ts";

describe("instantEvalRefusalOf()", () => {
  describe("when payment is required", () => {
    it("refuses for payment, whatever the release says", () => {
      const Refusal = instantEvalRefusalOf({ isPaymentRequired: true, isReleased: true });
      expect(new Refusal().code).toBe("instant_eval_payment_required");
    });
  });

  describe("when released and paid for but still refused", () => {
    it("names the missing judge", () => {
      const Refusal = instantEvalRefusalOf({ isPaymentRequired: false, isReleased: true });
      expect(new Refusal().code).toBe("instant_eval_classifier_not_configured");
    });
  });

  describe("when not released", () => {
    it("says Instant Evals are not enabled", () => {
      const Refusal = instantEvalRefusalOf({ isPaymentRequired: false, isReleased: false });
      expect(new Refusal().code).toBe("instant_eval_not_enabled");
    });
  });
});
