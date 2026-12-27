/**
 * The access decision and the questions that ask for it. Authz answers them;
 * the framework and every module's declarations are typed in these shapes.
 */
import { z } from "zod";

import { authzPermissionSchema } from "./registry.ts";
import { declaredScopeIdSchema } from "./scope-tiers.ts";

export const organizationRoleSchema = z.enum(["ADMIN", "MEMBER", "EXTERNAL", "DEVELOPER"]);
export type OrganizationRole = z.infer<typeof organizationRoleSchema>;
export const OrganizationUserRole = organizationRoleSchema.enum;
export type OrganizationUserRole = OrganizationRole;

export const authzDenialReasonSchema = z.enum([
  "no-membership",
  "membership-disabled",
  "no-grant",
  "lite-member-restricted",
  "developer-restricted",
  "owner-ceiling",
  // ADR-201 §2: the organisation keeps braids to its admins, so no project binding braids.
  "braids-kept-to-organisation-admins",
  // Another person's personal project, to someone whose grants would otherwise have admitted them.
  "personal-project-private",
]);
export type AuthzDenialReason = z.infer<typeof authzDenialReasonSchema>;

export const permissionDecisionSchema = z
  .object({
    permitted: z.boolean(),
    organizationRole: organizationRoleSchema.nullable(),
    denialReason: authzDenialReasonSchema.optional(),
  })
  .strict();
export type PermissionDecision = z.infer<typeof permissionDecisionSchema>;

export const authzGetDecisionInputSchema = z
  .object({
    userId: z.string(),
    permission: authzPermissionSchema,
    scope: declaredScopeIdSchema,
    /** The operator acting as this user, null when nobody is. A door that authenticated the
     *  caller always says; left out, the asker does not know (ADR-272, decision 7). */
    impersonatorId: z.string().nullable().optional(),
    /** An open stream asks its own question again: the same answer, and no new look (ADR-272). */
    recheck: z.boolean().optional(),
  })
  .strict();
export type AuthzGetDecisionInput = z.infer<typeof authzGetDecisionInputSchema>;

export const authzGetProjectAnyDecisionInputSchema = z
  .object({
    userId: z.string(),
    projectId: z.string(),
    permissions: z.array(authzPermissionSchema).readonly(),
    /** As in `AuthzGetDecisionInput`. */
    impersonatorId: z.string().nullable().optional(),
    recheck: z.boolean().optional(),
  })
  .strict();
export type AuthzGetProjectAnyDecisionInput = z.infer<typeof authzGetProjectAnyDecisionInputSchema>;
