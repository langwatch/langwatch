import { UI_SIGN_UP_COMPLETED, type UiAnalytics } from "@langwatch/browser-host/analytics";

/**
 * A person's first organization is their sign-up; a member adding another one is not. The
 * destinations decide what to do with it (specs/analytics/linkedin-signup-conversion.feature).
 */
export function recordSignUpCompleted({
  analytics,
  isFirstOrganization,
}: {
  analytics: UiAnalytics;
  isFirstOrganization: boolean;
}): void {
  if (!isFirstOrganization) return;
  analytics.track({ ...UI_SIGN_UP_COMPLETED });
}
