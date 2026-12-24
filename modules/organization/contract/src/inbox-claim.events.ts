import type { Named } from "@langwatch/module";
import { z } from "zod";

/**
 * One account per inbox, after the fact (ADR-221 v11): an account created on an inbox an older
 * account holds is refused as organization's own fact, then deactivated. Ids and a domain only.
 */
export const ORGANIZATION_INBOX_CLAIM_REFUSED_EVENT_TYPE =
  "lw.organization.inbox_claim_refused" as const;
export const ORGANIZATION_INBOX_CLAIM_REFUSED_EVENT_VERSION = "2026-12-05" as const;

/** `tenantId` and `userId` name the refused account; `holderUserId` the inbox's oldest account. */
const organizationInboxClaimRefusedEventDataSchemaDefinition = z.object({
  tenantId: z.string().min(1),
  userId: z.string().min(1),
  holderUserId: z.string().min(1),
  domain: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
});
export interface OrganizationInboxClaimRefusedEventDataSchema extends Named<
  typeof organizationInboxClaimRefusedEventDataSchemaDefinition
> {}
export const organizationInboxClaimRefusedEventDataSchema: OrganizationInboxClaimRefusedEventDataSchema =
  organizationInboxClaimRefusedEventDataSchemaDefinition;
export type OrganizationInboxClaimRefusedEventData = z.infer<
  typeof organizationInboxClaimRefusedEventDataSchema
>;
