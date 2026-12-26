/**
 * Who reads the subscription's plan, whose currency Strict's price is quoted in.
 * Spec: modules/data-privacy/specs/pii-redaction-level-picker.feature
 */

import { describe, expect, it } from "vitest";

import { mayReadSubscriptionPlan } from "../privacy-billing-currency.ts";

describe("mayReadSubscriptionPlan()", () => {
  const reader = { isSaaS: true, organizationId: "org-1", canViewOrganization: true };

  describe("when a reader who may view the organization opens the page on Cloud", () => {
    /** @scenario "The page reads the subscription's plan only on Cloud, for a reader allowed to" */
    it("reads the plan", () => {
      expect(mayReadSubscriptionPlan(reader)).toBe(true);
    });
  });

  describe("when the deployment is self-hosted, no organization is in scope, or the reader may not view it", () => {
    /** @scenario "The page reads the subscription's plan only on Cloud, for a reader allowed to" */
    it.each([
      ["self-hosted", { ...reader, isSaaS: false }],
      ["no organization", { ...reader, organizationId: undefined }],
      ["no organization:view", { ...reader, canViewOrganization: false }],
    ])("does not read it: %s", (_case, input) => {
      expect(mayReadSubscriptionPlan(input)).toBe(false);
    });
  });
});
