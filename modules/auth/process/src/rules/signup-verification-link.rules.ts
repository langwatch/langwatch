import { isSafeReturnToPath } from "@langwatch/auth-contract";
import { type FirstTouch, firstTouchLinkParams } from "@langwatch/onboarding-contract";
import { inboxOf } from "@langwatch/organization-contract";

/** Every spelling of one inbox, held or free, spends that inbox's budget (ADR-221). */
export function budgetAddressOf({ email }: { email: string }): string {
  const inbox = inboxOf({ email });
  return inbox.kind === "inbox" ? inbox.inbox : email.toLowerCase();
}

/**
 * The link a sign-up confirmation mail carries. The continuation survives the fresh tab the link
 * opens only if the link carries it; anyone can ask for a sign-up mail to any address, so only a
 * path on this site is carried (specs/members/developer-seat.feature).
 */
export function buildSignUpVerificationUrl({
  baseUrl,
  token,
  callbackUrl,
  firstTouch,
}: {
  baseUrl: string;
  token: string;
  callbackUrl?: string;
  /** The sign-up's first touch; the tab the link opens, on any device, records it from the link. */
  firstTouch?: FirstTouch;
}): string {
  const base = `${baseUrl}/auth/signup?verify=${encodeURIComponent(token)}`;
  const url = isSafeReturnToPath(callbackUrl)
    ? `${base}&callbackUrl=${encodeURIComponent(callbackUrl)}`
    : base;
  if (firstTouch === undefined) return url;
  const carried = new URLSearchParams(firstTouchLinkParams({ firstTouch }).map(([k, v]) => [k, v]));
  return `${url}&${carried.toString()}`;
}
