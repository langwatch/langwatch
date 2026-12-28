import { PLATFORM_TENANT_ID } from "@langwatch/authz-contract";
import { EventSchema } from "@langwatch/eventing";
import {
  SIGN_UP_CARD_EVENT_RECORDED_EVENT_TYPE,
  SIGN_UP_CARD_EVENT_RECORDED_EVENT_VERSION,
  signUpCardEventRecordedDataSchema,
} from "@langwatch/organization-contract";
import { z } from "zod";

/** signup_card (ADR-228): one aggregate per person, keyed by a random id per inbox. */
export const SIGN_UP_CARD_PIPELINE_NAME = "signup_card" as const;
export const SIGN_UP_CARD_AGGREGATE_TYPE = "signup_card" as const;
export const RECORD_SIGN_UP_CARD_EVENT_COMMAND_TYPE =
  "lw.organization.record_sign_up_card_event" as const;

export const recordSignUpCardEventCommandDataSchema = signUpCardEventRecordedDataSchema.safeExtend({
  tenantId: z.literal(PLATFORM_TENANT_ID),
});
export type RecordSignUpCardEventCommandData = z.infer<
  typeof recordSignUpCardEventCommandDataSchema
>;

export const signUpCardEventRecordedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(SIGN_UP_CARD_EVENT_RECORDED_EVENT_TYPE),
  version: z.literal(SIGN_UP_CARD_EVENT_RECORDED_EVENT_VERSION),
  data: signUpCardEventRecordedDataSchema,
});
export type SignUpCardEventRecordedEvent = z.infer<typeof signUpCardEventRecordedEventSchema>;
