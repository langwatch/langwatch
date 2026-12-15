/**
 * Spec: specs/analytics/posthog-campaign-conversion.feature
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { forgetFirstTouch } from "../attribution.ts";
import { onboardingFirstTouchAttribution } from "../first-touch-attribution.capability.ts";

function setUrl(search: string) {
  window.history.replaceState({}, "", `/${search}`);
}

describe("onboardingFirstTouchAttribution", () => {
  beforeEach(() => {
    forgetFirstTouch();
    setUrl("");
  });

  describe("given a landing URL that carried a campaign", () => {
    beforeEach(() => {
      setUrl("?utm_source=newsletter&utm_medium=email&utm_campaign=weekly-42&ref=website");
      renderHook(() => onboardingFirstTouchAttribution.useCapture());
    });

    describe("when the reader has navigated away from the landing URL", () => {
      it("answers the stored first-touch fields under their analytics names", () => {
        setUrl("");

        expect(onboardingFirstTouchAttribution.eventProperties()).toEqual({
          lead_source: "website",
          utm_source: "newsletter",
          utm_medium: "email",
          utm_campaign: "weekly-42",
        });
      });
    });

    describe("when the current URL carries another campaign", () => {
      /** @scenario UTM params on the current URL are reported on signed_in */
      it("answers only the campaign of the current URL, and none of the stored fields", () => {
        setUrl("?utm_campaign=weekly-43&utm_content=cta");

        expect(onboardingFirstTouchAttribution.eventProperties()).toEqual({
          utm_campaign: "weekly-43",
          utm_content: "cta",
        });
      });

      it("answers the held referrer only when the current URL carries no campaign", () => {
        setUrl("");
        Object.defineProperty(document, "referrer", {
          configurable: true,
          value: "https://x.test/",
        });
        renderHook(() => onboardingFirstTouchAttribution.useCapture());
        Object.defineProperty(document, "referrer", { configurable: true, value: "" });
        setUrl("?ref=partner");

        expect(onboardingFirstTouchAttribution.eventProperties()).toEqual({
          lead_source: "partner",
        });

        setUrl("");

        expect(onboardingFirstTouchAttribution.eventProperties()).toMatchObject({
          referrer: "https://x.test/",
          utm_source: "newsletter",
        });
      });
    });
  });

  describe("given a stored campaign and a langwatch.ai link carrying only its lw_* params", () => {
    beforeEach(() => {
      setUrl("?utm_source=linkedin&utm_campaign=launch");
      renderHook(() => onboardingFirstTouchAttribution.useCapture());
      setUrl(
        "?lw_referrer=https%3A%2F%2Fwww.linkedin.com%2Ffeed%3Fx%3D1&lw_did=019a7c2e-1b2c-7d3e-8f40-123456789abc",
      );
    });

    /** @scenario "Site links with only lw_* params keep the stored campaign on signed_in" */
    it("keeps the stored campaign and adds the sanitised referrer and visitor id", () => {
      expect(onboardingFirstTouchAttribution.eventProperties()).toEqual({
        utm_source: "linkedin",
        utm_campaign: "launch",
        referrer: "https://www.linkedin.com/feed",
        website_distinct_id: "019a7c2e-1b2c-7d3e-8f40-123456789abc",
      });
    });

    it("drops a visitor id that is not a PostHog id", () => {
      setUrl("?lw_did=%24posthog_cookieless");

      expect(onboardingFirstTouchAttribution.eventProperties()).toEqual({
        utm_source: "linkedin",
        utm_campaign: "launch",
      });
    });
  });

  describe("given no attribution was ever captured", () => {
    it("answers no property at all", () => {
      expect(onboardingFirstTouchAttribution.eventProperties()).toEqual({});
    });
  });
});
