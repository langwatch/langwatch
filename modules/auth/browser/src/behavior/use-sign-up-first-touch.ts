/**
 * What onboarding lends this module by token (ARCHITECTURE.md §3.4): the first touch a sign-up
 * began with, held in memory by onboarding and carried by auth across its full navigations.
 */

import { useLentHooks } from "@langwatch/browser-host/lent";
import { FirstTouchAttributionToken } from "@langwatch/onboarding-client";
import type { FirstTouch } from "@langwatch/onboarding-contract";

export type SignUpFirstTouch = {
  /** For the sign-up request, which carries it onto the confirmation link. */
  read(): FirstTouch | undefined;
  /**
   * Where a sign-in or sign-up goes next, with the first touch on it so the page it lands on holds
   * it again. With a first touch and no destination, `fallback` (where the screen goes by default)
   * carries it; without one the destination is left as it was.
   */
  destination(input: { callbackUrl: string | undefined; fallback: string }): string | undefined;
  /** A path this module navigates to in full, with the first touch on it. */
  carry(path: string): string;
};

/** Reads onboarding's lent first touch; a composition without onboarding carries none. */
export function useSignUpFirstTouch(): SignUpFirstTouch {
  const lent = useLentHooks(FirstTouchAttributionToken);
  const carry = (path: string) => lent?.carry({ path }) ?? path;
  const read = () => lent?.firstTouch();
  return {
    read,
    carry,
    destination: ({ callbackUrl, fallback }) => {
      const held = read();
      if (!held || Object.keys(held).length === 0) return callbackUrl;
      return carry(callbackUrl ?? fallback);
    },
  };
}
