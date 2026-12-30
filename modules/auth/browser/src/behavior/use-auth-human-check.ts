import { type HumanCheckWidgetProps, useHumanCheck } from "@langwatch/auth-client";

import { usePublicEnv } from "./use-public-env.ts";

/** A button's own human check on these screens (ADR-211 v5), over the page's site key. */
export function useAuthHumanCheck(): {
  widget: HumanCheckWidgetProps | null;
  takeToken: () => Promise<string | undefined>;
} {
  return useHumanCheck({ siteKey: usePublicEnv().data.TURNSTILE_SITE_KEY });
}
