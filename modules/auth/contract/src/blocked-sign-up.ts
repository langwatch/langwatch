/** Why a sign-up was refused as abuse, which the blocked sign-up card names. */
export const BLOCKED_SIGN_UP_REASONS = [
  "throwaway_email",
  "caller_rate_limited",
  "all_callers_rate_limited",
  "address_rate_limited",
  "challenge_failed",
] as const;

export type BlockedSignUpReason = (typeof BLOCKED_SIGN_UP_REASONS)[number];

/** One refused sign-up: the address as typed and the caller's country, when Cloudflare named it. */
export type BlockedSignUp = Readonly<{
  email: string;
  reason: BlockedSignUpReason;
  country: string | null;
}>;
