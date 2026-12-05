import { isSafeReturnToPath } from "@langwatch/auth-contract";
import { gmailMailbox } from "@langwatch/organization-contract";

/** Every spelling of a Gmail mailbox, held or free, spends its canonical mailbox's budget. */
export function budgetAddressOf({ email }: { email: string }): string {
  const gmail = gmailMailbox({ email });
  return gmail.kind === "gmail" ? gmail.mailbox : email.toLowerCase();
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
}: {
  baseUrl: string;
  token: string;
  callbackUrl?: string;
}): string {
  const url = `${baseUrl}/auth/signup?verify=${encodeURIComponent(token)}`;
  return isSafeReturnToPath(callbackUrl)
    ? `${url}&callbackUrl=${encodeURIComponent(callbackUrl)}`
    : url;
}
