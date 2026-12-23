/** Contract schemas for the organization's audit trail, as the tRPC door answers it. */
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { auditChannelSchema, auditStaffAccessMetadataSchema } from "./organization.ts";

/** One audit log entry, enriched with the actor's and the project's display names. */
const organizationAuditLogEntrySchema = z
  .object({
    id: z.string().min(1),
    createdAt: z.date(),
    userId: z.string().nullable(),
    organizationId: z.string().nullable(),
    projectId: z.string().nullable(),
    action: z.string(),
    payload: z.unknown(),
    ipAddress: z.string().nullable(),
    userAgent: z.string().nullable(),
    error: z.string().nullable(),
    args: z.unknown(),
    user: z
      .object({ id: z.string().min(1), name: z.string().nullable(), email: z.string().nullable() })
      .strict()
      .nullable(),
    project: z
      .object({ id: z.string().min(1), name: z.string() })
      .strict()
      .nullable(),
    /** All that one look inside personal projects covered; a null name is a project now gone. */
    projects: z
      .array(z.object({ id: z.string().min(1), name: z.string().nullable() }).strict())
      .optional(),
    source: z.enum(["platform", "gateway"]),
    targetKind: z.string().nullable(),
    targetId: z.string().nullable(),
    targetName: z.string().nullable(),
    before: z.unknown(),
    after: z.unknown(),
    actorUserId: z.string().nullable(),
    actorUser: z
      .object({ id: z.string().min(1), name: z.string().nullable(), email: z.string().nullable() })
      .strict()
      .nullable(),
    channel: auditChannelSchema.nullable(),
    apiKeyId: z.string().nullable(),
    staffAccess: auditStaffAccessMetadataSchema.nullable(),
  })
  .strict();

/** One page of the organization's audit trail. */
const organizationAuditLogPageSchemaDefinition = z
  .object({
    auditLogs: z.array(organizationAuditLogEntrySchema),
    totalCount: z.number().int().nonnegative(),
  })
  .strict();
export interface OrganizationAuditLogPageSchema extends Named<
  typeof organizationAuditLogPageSchemaDefinition
> {}
export const organizationAuditLogPageSchema: OrganizationAuditLogPageSchema =
  organizationAuditLogPageSchemaDefinition;
export type OrganizationAuditLogPage = z.infer<typeof organizationAuditLogPageSchema>;
