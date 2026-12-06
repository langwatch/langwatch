import { PLATFORM_TENANT_ID } from "@langwatch/authz-contract";
import { EventSchema } from "@langwatch/eventing";
import {
  SIGN_UP_SCREENED_EVENT_TYPE,
  SIGN_UP_SCREENING_ACCEPTED_EVENT_TYPE,
  SIGN_UP_SCREENING_REFUSED_EVENT_TYPE,
  SIGN_UP_SCREENING_SWITCHED_OFF_EVENT_TYPE,
  signUpScreenedEventDataSchema,
  signUpScreeningAcceptedEventDataSchema,
  signUpScreeningRefusedEventDataSchema,
  signUpScreeningSwitchedOffEventDataSchema,
} from "@langwatch/organization-contract";
import { z } from "zod";

/** One aggregate per screening (ADR-223); letIn, accept and refuse join it in later slices. */
export const SIGN_UP_SCREENING_PIPELINE_NAME = "signup_screening" as const;
export const SIGN_UP_SCREENING_AGGREGATE_TYPE = "signup_screening" as const;
export const SIGN_UP_SCREENED_EVENT_VERSION = "2026-12-04" as const;
export const RECORD_SIGN_UP_SCREENED_COMMAND_TYPE =
  "lw.organization.record_sign_up_screened" as const;

/** The fact's data, which organization's contract declares for its peers, under its tenant. */
export const recordSignUpScreenedCommandDataSchema = signUpScreenedEventDataSchema.safeExtend({
  tenantId: z.literal(PLATFORM_TENANT_ID),
});
export type RecordSignUpScreenedCommandData = z.infer<typeof recordSignUpScreenedCommandDataSchema>;

export const signUpScreenedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(SIGN_UP_SCREENED_EVENT_TYPE),
  version: z.literal(SIGN_UP_SCREENED_EVENT_VERSION),
  data: signUpScreenedEventDataSchema,
});
export type SignUpScreenedEvent = z.infer<typeof signUpScreenedEventSchema>;

/** Staff settled a screening: accepted, or the account switched off while under review. */
export const SIGN_UP_REVIEW_EVENT_VERSION = "2026-12-04" as const;
export const ACCEPT_SIGN_UP_SCREENING_COMMAND_TYPE =
  "lw.organization.accept_sign_up_screening" as const;
export const RECORD_SIGN_UP_SCREENING_SWITCHED_OFF_COMMAND_TYPE =
  "lw.organization.record_sign_up_screening_switched_off" as const;

export const acceptSignUpScreeningCommandDataSchema =
  signUpScreeningAcceptedEventDataSchema.safeExtend({ tenantId: z.literal(PLATFORM_TENANT_ID) });
export type AcceptSignUpScreeningCommandData = z.infer<
  typeof acceptSignUpScreeningCommandDataSchema
>;

export const recordSignUpScreeningSwitchedOffCommandDataSchema =
  signUpScreeningSwitchedOffEventDataSchema.safeExtend({
    tenantId: z.literal(PLATFORM_TENANT_ID),
  });
export type RecordSignUpScreeningSwitchedOffCommandData = z.infer<
  typeof recordSignUpScreeningSwitchedOffCommandDataSchema
>;

export const signUpScreeningAcceptedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(SIGN_UP_SCREENING_ACCEPTED_EVENT_TYPE),
  version: z.literal(SIGN_UP_REVIEW_EVENT_VERSION),
  data: signUpScreeningAcceptedEventDataSchema,
});
export type SignUpScreeningAcceptedEvent = z.infer<typeof signUpScreeningAcceptedEventSchema>;

export const signUpScreeningSwitchedOffEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(SIGN_UP_SCREENING_SWITCHED_OFF_EVENT_TYPE),
  version: z.literal(SIGN_UP_REVIEW_EVENT_VERSION),
  data: signUpScreeningSwitchedOffEventDataSchema,
});
export type SignUpScreeningSwitchedOffEvent = z.infer<typeof signUpScreeningSwitchedOffEventSchema>;

/** In enforce, a refused company switches its founder off (ADR-223); one fact per screening. */
export const SIGN_UP_SCREENING_REFUSED_EVENT_VERSION = "2026-12-06" as const;
export const RECORD_SIGN_UP_SCREENING_REFUSED_COMMAND_TYPE =
  "lw.organization.record_sign_up_screening_refused" as const;

export const recordSignUpScreeningRefusedCommandDataSchema =
  signUpScreeningRefusedEventDataSchema.safeExtend({ tenantId: z.literal(PLATFORM_TENANT_ID) });
export type RecordSignUpScreeningRefusedCommandData = z.infer<
  typeof recordSignUpScreeningRefusedCommandDataSchema
>;

export const signUpScreeningRefusedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(SIGN_UP_SCREENING_REFUSED_EVENT_TYPE),
  version: z.literal(SIGN_UP_SCREENING_REFUSED_EVENT_VERSION),
  data: signUpScreeningRefusedEventDataSchema,
});
export type SignUpScreeningRefusedEvent = z.infer<typeof signUpScreeningRefusedEventSchema>;
