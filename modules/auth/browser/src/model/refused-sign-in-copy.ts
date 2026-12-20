import { describeSignInIdp } from "@langwatch/identity-contract";

import type { SignInRefusalCopy } from "./sign-in-error-code.ts";

/**
 * What a refused sign-in says. The screen is reachable by anybody with a crafted address, so it
 * names only the kind of provider (from an allowlist), never an organization or a person.
 * @see specs/identity/idp-refused-sign-in.feature
 */

/** The access-denied card: the provider refused, not LangWatch, and who can change that. */
export function describeProviderRefusal(idp: string | null | undefined): SignInRefusalCopy {
  const name = describeSignInIdp(idp);
  return {
    title: "Sign-in was refused",
    body: name
      ? `Your company sign-in (${name}) refused this sign-in, not LangWatch. Ask your IT team to assign you the LangWatch app in ${name}.`
      : "Your company's sign-in refused this sign-in, not LangWatch. Ask your IT team to assign you the LangWatch app.",
  };
}

/** Claude's `access_denied`: it did not complete, which is all the code says (ADR-268). */
export const CLAUDE_SIGN_IN_INCOMPLETE: SignInRefusalCopy = {
  title: "Your Claude sign-in didn't complete",
  body: "Claude didn't finish signing you in, so nothing changed here. This also happens when your Claude account belongs to a Claude Enterprise organization, or when Sign in with Claude isn't open to your account yet. Sign in another way.",
};

/** A Claude address Claude did not vouch for: no account is made from it (ADR-268). */
export const CLAUDE_ADDRESS_UNVERIFIED: SignInRefusalCopy = {
  title: "Claude didn't confirm your email",
  body: "Claude didn't tell us your email address is confirmed, so we can't create an account or connect Claude with it. Sign in or sign up another way.",
};

export const SEAT_LIMIT_REFUSAL: SignInRefusalCopy = {
  title: "Waiting for a seat",
  body: "Your organization is over its seat limits. Please contact an administrator to approve your access.",
};

/** The notice for a sign-in that left for a provider and never came back. No seats, no names. */
export function describeUnfinishedSignIn(idp: string | null | undefined): SignInRefusalCopy {
  const name = describeSignInIdp(idp);
  return {
    title: "Your last sign-in didn't finish",
    body: `${name ? `Your sign-in with ${name}` : "Your company's sign-in"} didn't send you back to LangWatch. If it said you don't have access, ask your IT team to assign you the LangWatch app.`,
  };
}
