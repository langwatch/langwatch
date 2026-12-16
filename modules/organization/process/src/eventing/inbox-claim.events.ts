import { EventSchema } from "@langwatch/eventing";
import {
  ORGANIZATION_INBOX_CLAIM_REFUSED_EVENT_TYPE,
  ORGANIZATION_INBOX_CLAIM_REFUSED_EVENT_VERSION,
  organizationInboxClaimRefusedEventDataSchema,
} from "@langwatch/organization-contract";
import { z } from "zod";

export const INBOX_CLAIM_PIPELINE_NAME = "organization_inbox_claim" as const;
export const INBOX_CLAIM_AGGREGATE_TYPE = "organization_inbox_claim" as const;
export const REFUSE_INBOX_CLAIM_COMMAND_TYPE = "lw.organization.refuse_inbox_claim" as const;

/** The command carries the event's data, which organization's contract declares. */
export const refuseInboxClaimCommandDataSchema = organizationInboxClaimRefusedEventDataSchema;
export type RefuseInboxClaimCommandData = z.infer<typeof refuseInboxClaimCommandDataSchema>;

export const inboxClaimRefusedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(ORGANIZATION_INBOX_CLAIM_REFUSED_EVENT_TYPE),
  version: z.literal(ORGANIZATION_INBOX_CLAIM_REFUSED_EVENT_VERSION),
  data: organizationInboxClaimRefusedEventDataSchema,
});
export type InboxClaimRefusedEvent = z.infer<typeof inboxClaimRefusedEventSchema>;
