import type { FirstTouchAttribution } from "@langwatch/onboarding-client";
import type { FirstTouch } from "@langwatch/onboarding-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

/** The first touch onboarding holds for these screens: a campaign and the site it came from. */
export const HELD_FIRST_TOUCH: FirstTouch = {
  utmSource: "linkedin",
  referrer: "https://langwatch.ai/pricing",
};

/** What onboarding's carry adds to a path in these tests. */
export const CARRIED = "utm_source=linkedin&lw_ft=1";

/** `path` as onboarding's carry returns it with the held first touch on it. */
export function carried(path: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}${CARRIED}`;
}

/** Onboarding's lent first touch, answering only what auth reads; anything else throws by name. */
export function heldFirstTouch(): FirstTouchAttribution {
  return createApiFixture<FirstTouchAttribution>(
    {
      firstTouch: () => HELD_FIRST_TOUCH,
      carry: ({ path }) => carried(path),
    },
    "FirstTouchAttribution",
  );
}
