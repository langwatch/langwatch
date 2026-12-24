import {
  APP_PAGE_OPENED_EVENT_TYPE,
  appPageOpenedEventDataSchema,
  SESSION_RENEWED_EVENT_TYPE,
  SESSION_STARTED_EVENT_TYPE,
  sessionRenewedEventDataSchema,
  sessionStartedEventDataSchema,
  SIGN_UP_BLOCKED_EVENT_TYPE,
  SIGN_UP_BLOCKED_EVENT_VERSION,
  signUpBlockedEventDataSchema,
  SIGNED_UP_EVENT_TYPE,
  signedUpEventDataSchema,
  SSO_AUTO_ADDED_EVENT_TYPE,
  ssoAutoAddedEventDataSchema,
} from "@langwatch/auth-contract";
import { PLATFORM_TENANT_ID } from "@langwatch/authz-contract";
import { EventSchema } from "@langwatch/eventing";
import { z } from "zod";

/** A person's sign-in milestones, ids only: sign-up, session minted or renewed, auto-join. */
export const AUTH_LIFECYCLE_PIPELINE_NAME = "auth_lifecycle" as const;
export const AUTH_USER_AGGREGATE_TYPE = "user" as const;
export const AUTH_LIFECYCLE_EVENT_VERSION = "2026-09-29" as const;

export const RECORD_SESSION_STARTED_COMMAND_TYPE = "lw.auth.record_session_started" as const;
export const RECORD_SESSION_RENEWED_COMMAND_TYPE = "lw.auth.record_session_renewed" as const;
export const RECORD_SSO_AUTO_ADDED_COMMAND_TYPE = "lw.auth.record_sso_auto_added" as const;
export const RECORD_SIGNED_UP_COMMAND_TYPE = "lw.auth.record_signed_up" as const;
export const RECORD_APP_PAGE_OPENED_COMMAND_TYPE = "lw.auth.record_app_page_opened" as const;
export const RECORD_SIGN_UP_BLOCKED_COMMAND_TYPE = "lw.auth.record_sign_up_blocked" as const;

/** A member of some organization minted a session; the tenant is the person. */
export const recordSessionStartedCommandDataSchema = sessionStartedEventDataSchema;
export type RecordSessionStartedCommandData = z.infer<typeof recordSessionStartedCommandDataSchema>;

/** A member of some organization used a session Better Auth renewed; the tenant is the person. */
export const recordSessionRenewedCommandDataSchema = sessionRenewedEventDataSchema;
export type RecordSessionRenewedCommandData = z.infer<typeof recordSessionRenewedCommandDataSchema>;

/** A new person joined an organization through its email domain; the tenant is the organization. */
export const recordSsoAutoAddedCommandDataSchema = ssoAutoAddedEventDataSchema;
export type RecordSsoAutoAddedCommandData = z.infer<typeof recordSsoAutoAddedCommandDataSchema>;

/** A new person signed up through a ceremony auth runs; the tenant is the person. */
export const recordSignedUpCommandDataSchema = signedUpEventDataSchema;
export type RecordSignedUpCommandData = z.infer<typeof recordSignedUpCommandDataSchema>;

/** A person opened an app page in the browser; the tenant is the person. */
export const recordAppPageOpenedCommandDataSchema = appPageOpenedEventDataSchema;
export type RecordAppPageOpenedCommandData = z.infer<typeof recordAppPageOpenedCommandDataSchema>;

/** A sign-up auth refused as abuse; no person exists yet, so the tenant is the platform. */
export const recordSignUpBlockedCommandDataSchema = signUpBlockedEventDataSchema.safeExtend({
  tenantId: z.literal(PLATFORM_TENANT_ID),
});
export type RecordSignUpBlockedCommandData = z.infer<typeof recordSignUpBlockedCommandDataSchema>;

const event = <Type extends string, Data extends z.ZodTypeAny>(type: Type, data: Data) =>
  z.object({
    ...EventSchema.shape,
    type: z.literal(type),
    version: z.literal(AUTH_LIFECYCLE_EVENT_VERSION),
    data,
  });

export const sessionStartedEventSchema = event(
  SESSION_STARTED_EVENT_TYPE,
  recordSessionStartedCommandDataSchema,
);
export const sessionRenewedEventSchema = event(
  SESSION_RENEWED_EVENT_TYPE,
  recordSessionRenewedCommandDataSchema,
);
export const ssoAutoAddedEventSchema = event(
  SSO_AUTO_ADDED_EVENT_TYPE,
  recordSsoAutoAddedCommandDataSchema,
);
export const signedUpEventSchema = event(SIGNED_UP_EVENT_TYPE, recordSignedUpCommandDataSchema);
export const appPageOpenedEventSchema = event(
  APP_PAGE_OPENED_EVENT_TYPE,
  recordAppPageOpenedCommandDataSchema,
);
export type AppPageOpenedEvent = z.infer<typeof appPageOpenedEventSchema>;
export type SessionStartedEvent = z.infer<typeof sessionStartedEventSchema>;
export type SessionRenewedEvent = z.infer<typeof sessionRenewedEventSchema>;
export type SsoAutoAddedEvent = z.infer<typeof ssoAutoAddedEventSchema>;
export type SignedUpEvent = z.infer<typeof signedUpEventSchema>;

/** Versioned on its own: it joined the pipeline after the milestones above. */
export const signUpBlockedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(SIGN_UP_BLOCKED_EVENT_TYPE),
  version: z.literal(SIGN_UP_BLOCKED_EVENT_VERSION),
  data: signUpBlockedEventDataSchema,
});
export type SignUpBlockedEvent = z.infer<typeof signUpBlockedEventSchema>;
