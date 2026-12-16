import {
  HumanCheckTokens,
  type HumanCheckWidgetProps,
  useHumanCheckWidget,
} from "@langwatch/auth-client";

import { usePublicEnv } from "./use-public-env.ts";

/**
 * The tokens every provider button on the page draws from: `signIn` takes one per hand-off, from
 * whichever picker mounted the widget (ADR-211 v5). SSO connections never take one.
 */
export const providerSignInTokens = new HumanCheckTokens();

/** Mounts the provider buttons' invisible challenge; null where the page has no site key. */
export function useProviderSignInChallenge(): HumanCheckWidgetProps | null {
  return useHumanCheckWidget({
    tokens: providerSignInTokens,
    siteKey: usePublicEnv().data.TURNSTILE_SITE_KEY,
  });
}
