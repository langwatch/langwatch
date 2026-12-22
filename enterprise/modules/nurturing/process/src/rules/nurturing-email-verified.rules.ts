// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { UserEmailVerification } from "@langwatch/user-contract";

/**
 * The email_verified value to send, or undefined for unknown: Microsoft can create an account
 * unconfirmed when the tenant sends no verification claim, so a person whose only way in is
 * Microsoft and who is unconfirmed is not known to be unconfirmed.
 */
export function emailVerifiedTraitOf({
  emailVerified,
  methods,
}: Pick<UserEmailVerification, "emailVerified" | "methods">): boolean | undefined {
  if (emailVerified) return true;
  const onlyMicrosoft = methods.length > 0 && methods.every((method) => method === "microsoft");
  return onlyMicrosoft ? undefined : false;
}
