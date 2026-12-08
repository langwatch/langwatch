import type { Named } from "@langwatch/module";
import { z } from "zod";

/**
 * A sign-up auth refused itself: a rate limit or a failed human check (ADR-228 decision 1). It
 * carries no address; a peer reads that once by `blockId` through `AuthApi.findBlockedSignUp`.
 */
export const SIGN_UP_BLOCKED_EVENT_TYPE = "lw.auth.sign_up_blocked" as const;
export const SIGN_UP_BLOCKED_EVENT_VERSION = "2026-12-09" as const;

/** Why auth refused a sign-up as abuse; throwaway and banned domains are organization's. */
export const BLOCKED_SIGN_UP_REASONS = [
  "caller_rate_limited",
  "all_callers_rate_limited",
  "address_rate_limited",
  "challenge_failed",
] as const;
export const blockedSignUpReasonSchema = z.enum(BLOCKED_SIGN_UP_REASONS);
export type BlockedSignUpReason = z.infer<typeof blockedSignUpReasonSchema>;

/** The way in the refused sign-up came by. */
export const BLOCKED_SIGN_UP_DOORS = ["email", "google", "passkey"] as const;
export const blockedSignUpDoorSchema = z.enum(BLOCKED_SIGN_UP_DOORS);
export type BlockedSignUpDoor = z.infer<typeof blockedSignUpDoorSchema>;

/** Ids and enums only (§9); `country` is Cloudflare's coarse country code, when it named one. */
const signUpBlockedEventDataSchemaDefinition = z.object({
  blockId: z.string().min(1),
  reason: blockedSignUpReasonSchema,
  door: blockedSignUpDoorSchema,
  country: z.string().nullable(),
  occurredAt: z.number().int().nonnegative(),
});
export interface SignUpBlockedEventDataSchema extends Named<
  typeof signUpBlockedEventDataSchemaDefinition
> {}
export const signUpBlockedEventDataSchema: SignUpBlockedEventDataSchema =
  signUpBlockedEventDataSchemaDefinition;
export type SignUpBlockedEventData = z.infer<typeof signUpBlockedEventDataSchema>;
