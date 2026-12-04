import { PLATFORM_TENANT_ID } from "@langwatch/authz-contract";
import { EventSchema } from "@langwatch/eventing";
import {
  SIGN_UP_SCREENED_EVENT_TYPE,
  signUpScreenedEventDataSchema,
} from "@langwatch/organization-contract";
import { z } from "zod";

/** One aggregate per screening (ADR-219); letIn, accept and refuse join it in later slices. */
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
