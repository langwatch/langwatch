/**
 * A first organization is the sign-up; another one is not.
 * @see specs/analytics/linkedin-signup-conversion.feature
 */
import { UI_SIGN_UP_COMPLETED, UiAnalytics } from "@langwatch/browser-host/analytics";
import { describe, expect, it, vi } from "vitest";

import { recordSignUpCompleted } from "./sign-up-completed.ts";

class RecordingUiAnalytics extends UiAnalytics {
  track = vi.fn();
  identify(): void {}
  group(): void {}
  reset(): void {}
}

describe("recordSignUpCompleted()", () => {
  describe("when a person with no organization creates their first", () => {
    /** @scenario "Creating the first organization emits one sign-up event" */
    it("tracks one sign-up completed event", () => {
      const analytics = new RecordingUiAnalytics();

      recordSignUpCompleted({ analytics, isFirstOrganization: true });

      expect(analytics.track).toHaveBeenCalledTimes(1);
      expect(analytics.track).toHaveBeenCalledWith(UI_SIGN_UP_COMPLETED);
    });
  });

  describe("when a member creates another organization", () => {
    /** @scenario "Creating another organization is not a sign-up" */
    it("tracks nothing", () => {
      const analytics = new RecordingUiAnalytics();

      recordSignUpCompleted({ analytics, isFirstOrganization: false });

      expect(analytics.track).not.toHaveBeenCalled();
    });
  });
});
