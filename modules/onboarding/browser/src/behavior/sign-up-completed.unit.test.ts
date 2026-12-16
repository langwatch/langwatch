/**
 * A first organization is the sign-up; another one is not.
 * @see specs/analytics/linkedin-signup-conversion.feature
 */
import { createBrowserUiAnalytics } from "@langwatch/browser-host/browser-analytics";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { recordSignUpCompleted } from "./sign-up-completed.ts";

type PostHogClient = NonNullable<Parameters<typeof createBrowserUiAnalytics>[0]["posthogClient"]>;

/** The real analytics capability; PostHog, the vendor behind it, is the only double. */
function analyticsWithPostHog() {
  const capture = vi.fn();
  const posthog: Partial<PostHogClient> = { capture };
  const analytics = createBrowserUiAnalytics({
    isSaaS: true,
    posthogClient: posthog as PostHogClient,
    isGtagReady: false,
    isDevelopment: true,
  });
  return { analytics, capture };
}

describe("recordSignUpCompleted()", () => {
  beforeEach(() => {
    vi.spyOn(console, "dir").mockImplementation(() => undefined);
  });

  describe("when a person with no organization creates their first", () => {
    /** @scenario "Creating the first organization emits one sign-up event" */
    it("sends one sign-up completed event", () => {
      const { analytics, capture } = analyticsWithPostHog();

      recordSignUpCompleted({ analytics, isFirstOrganization: true });

      expect(capture).toHaveBeenCalledTimes(1);
      expect(capture).toHaveBeenCalledWith("completed.sign_up", expect.any(Object));
    });
  });

  describe("when a member creates another organization", () => {
    /** @scenario "Creating another organization is not a sign-up" */
    it("sends nothing", () => {
      const { analytics, capture } = analyticsWithPostHog();

      recordSignUpCompleted({ analytics, isFirstOrganization: false });

      expect(capture).not.toHaveBeenCalled();
    });
  });
});
