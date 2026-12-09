/**
 * Spec: specs/analytics/posthog-campaign-conversion.feature, first touch through every sign-up path
 */
import { describe, expect, it } from "vitest";

import { firstTouchLinkParams, firstTouchSchema } from "../onboarding-attribution.ts";

const DID = "019a7c2e-1b2c-7d3e-8f40-123456789abc";

describe("firstTouchSchema", () => {
  describe("when a sign-up request names a first touch the contract cannot carry", () => {
    /** @scenario "The sign-up request refuses a first touch that is not one" */
    it("refuses a script address as referrer and a website id that is not a PostHog id", () => {
      expect(firstTouchSchema.validate({ referrer: "javascript:alert(1)" })).toBe(false);
      expect(firstTouchSchema.validate({ websiteDistinctId: "$posthog_cookieless" })).toBe(false);
      expect(firstTouchSchema.validate({ utmSource: "x".repeat(513) })).toBe(false);
    });

    it("accepts a campaign, a web referrer and a PostHog id", () => {
      expect(
        firstTouchSchema.validate({
          utmSource: "linkedin",
          referrer: "https://langwatch.ai/pricing",
          websiteDistinctId: DID,
        }),
      ).toBe(true);
    });
  });
});

describe("firstTouchLinkParams", () => {
  it("names each field by its URL param and ends with the marker", () => {
    expect(
      firstTouchLinkParams({ firstTouch: { utmSource: "linkedin", websiteDistinctId: DID } }),
    ).toEqual([
      ["utm_source", "linkedin"],
      ["lw_did", DID],
      ["lw_ft", "1"],
    ]);
  });

  it("carries the marker even for an empty first touch", () => {
    expect(firstTouchLinkParams({ firstTouch: {} })).toEqual([["lw_ft", "1"]]);
  });
});
