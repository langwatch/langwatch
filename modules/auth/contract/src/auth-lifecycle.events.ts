import type { Named } from "@langwatch/module";
import { z } from "zod";

/** A person's sign-in milestones, ids only, which peers react to from their own side (§9). */
export const SESSION_STARTED_EVENT_TYPE = "lw.auth.session_started" as const;
/** A member's live session was renewed on use, at most once a day per session (`updateAge`). */
export const SESSION_RENEWED_EVENT_TYPE = "lw.auth.session_renewed" as const;
export const SSO_AUTO_ADDED_EVENT_TYPE = "lw.auth.sso_auto_added" as const;
/** A new person, from a Better Auth or passkey sign-up; nurturing derives signed_up. */
export const SIGNED_UP_EVENT_TYPE = "lw.auth.signed_up" as const;

/** A person opened one of the app's pages with a browser login session. */
export const APP_PAGE_OPENED_EVENT_TYPE = "lw.auth.app_page_opened" as const;

/** The pages whose opening is announced. */
export const appPageSchema = z.enum([
  "me_sessions",
  "me_overview",
  "settings_usage",
  "settings_plans",
  "settings_subscription",
  "governance_costs",
]);
export type AppPage = z.infer<typeof appPageSchema>;

/** A member of some organization minted a session; the tenant is the person. */
const sessionStartedEventDataSchemaDefinition = z.object({
  tenantId: z.string().min(1),
  userId: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
});
export interface SessionStartedEventDataSchema extends Named<
  typeof sessionStartedEventDataSchemaDefinition
> {}
export const sessionStartedEventDataSchema: SessionStartedEventDataSchema =
  sessionStartedEventDataSchemaDefinition;
export type SessionStartedEventData = z.infer<typeof sessionStartedEventDataSchema>;

/** A member of some organization used a session Better Auth renewed; the tenant is the person. */
const sessionRenewedEventDataSchemaDefinition = z.object({
  tenantId: z.string().min(1),
  userId: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
});
export interface SessionRenewedEventDataSchema extends Named<
  typeof sessionRenewedEventDataSchemaDefinition
> {}
export const sessionRenewedEventDataSchema: SessionRenewedEventDataSchema =
  sessionRenewedEventDataSchemaDefinition;
export type SessionRenewedEventData = z.infer<typeof sessionRenewedEventDataSchema>;

/** A new person joined an organization through its email domain; the tenant is the organization. */
const ssoAutoAddedEventDataSchemaDefinition = z.object({
  tenantId: z.string().min(1),
  userId: z.string().min(1),
  organizationId: z.string().min(1),
  organizationName: z.string(),
  /** The role the person was admitted with; absent on events stored before it was recorded. */
  role: z.string().optional(),
  occurredAt: z.number().int().nonnegative(),
});
export interface SsoAutoAddedEventDataSchema extends Named<
  typeof ssoAutoAddedEventDataSchemaDefinition
> {}
export const ssoAutoAddedEventDataSchema: SsoAutoAddedEventDataSchema =
  ssoAutoAddedEventDataSchemaDefinition;
export type SsoAutoAddedEventData = z.infer<typeof ssoAutoAddedEventDataSchema>;

/** A new person's account, minted by a sign-up auth ran; the tenant is the person. */
const signedUpEventDataSchemaDefinition = z.object({
  tenantId: z.string().min(1),
  userId: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
});
export interface SignedUpEventDataSchema extends Named<typeof signedUpEventDataSchemaDefinition> {}
export const signedUpEventDataSchema: SignedUpEventDataSchema = signedUpEventDataSchemaDefinition;
export type SignedUpEventData = z.infer<typeof signedUpEventDataSchema>;

/** A person with an organization opened a page in the browser; the tenant is the person. */
const appPageOpenedEventDataSchemaDefinition = z.object({
  tenantId: z.string().min(1),
  userId: z.string().min(1),
  page: appPageSchema,
  occurredAt: z.number().int().nonnegative(),
});
export interface AppPageOpenedEventDataSchema extends Named<
  typeof appPageOpenedEventDataSchemaDefinition
> {}
export const appPageOpenedEventDataSchema: AppPageOpenedEventDataSchema =
  appPageOpenedEventDataSchemaDefinition;
export type AppPageOpenedEventData = z.infer<typeof appPageOpenedEventDataSchema>;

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
