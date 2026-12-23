// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { UserEmailVerification } from "@langwatch/user-contract";

export type EmailVerifiedTrait = "verified" | "unverified" | "unknown";

/**
 * What is known of the address, `unknown` sending nothing: Microsoft can create an account
 * unconfirmed when the tenant sends no verification claim, so a person whose only way in is
 * Microsoft and who is unconfirmed is not known to be unconfirmed.
 */
export function emailVerifiedTraitOf({
  emailVerified,
  methods,
}: Pick<UserEmailVerification, "emailVerified" | "methods">): EmailVerifiedTrait {
  if (emailVerified) return "verified";
  const onlyMicrosoft = methods.length > 0 && methods.every((method) => method === "microsoft");
  return onlyMicrosoft ? "unknown" : "unverified";
}

/** What a failed send means: the person was refused, try again later, or the key is wrong. */
export type EmailVerifiedSendFailure = "refused" | "later" | "key";

/**
 * Reads a failed send's HTTP status, undefined when no answer came (a timeout or the network).
 * 401/403 is the key; 408, 429, 5xx or no answer is not the person's fault; any other 4xx refused
 * that one person.
 */
export function emailVerifiedSendFailureOf(status: number | undefined): EmailVerifiedSendFailure {
  if (status === 401 || status === 403) return "key";
  if (status === undefined || status === 408 || status === 429) return "later";
  return status >= 400 && status < 500 ? "refused" : "later";
}
