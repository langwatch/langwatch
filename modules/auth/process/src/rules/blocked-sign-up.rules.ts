/**
 * Which sign-up refusals count as abuse for the blocked sign-up card, and their words there.
 * Spec: specs/internal-notices/slack-notices.feature
 */
import {
  type BlockedSignUpReason,
  FrontDoorRateLimitedError,
  SignUpChallengeFailedError,
} from "@langwatch/auth-contract";
import { DisposableEmailRefusedError } from "@langwatch/organization-contract";

const WORDS: Readonly<Record<BlockedSignUpReason, string>> = {
  throwaway_email: "Throwaway email domain",
  caller_rate_limited: "Too many sign-ups from one network",
  all_callers_rate_limited: "Hourly sign-up ceiling for everyone reached",
  address_rate_limited: "Too many sign-up links to one address",
  challenge_failed: "Failed the human check",
};

export function blockedSignUpReasonWords(reason: BlockedSignUpReason): string {
  return WORDS[reason];
}

/** The abuse a sign-up service refusal stands for; null for one that is not (an existing account). */
export function blockedSignUpReasonOf(error: unknown): BlockedSignUpReason | null {
  if (error instanceof DisposableEmailRefusedError) return "throwaway_email";
  if (error instanceof SignUpChallengeFailedError) return "challenge_failed";
  if (error instanceof FrontDoorRateLimitedError) return "address_rate_limited";
  return null;
}

/** Cloudflare's country header, upper-cased; null where it is absent or empty. */
export function callerCountryOf(header: string | null): string | null {
  const country = header?.trim().toUpperCase();
  return country ? country : null;
}
