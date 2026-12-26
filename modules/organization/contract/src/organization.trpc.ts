/** Organization, membership and overseer access procedures; `invite.*` is in `invite.trpc.ts`. */

import {
  GRANT_ATTACHED_EVENT_TYPE,
  GRANT_REVOKED_EVENT_TYPE,
  GRANT_ROLE_CHANGED_EVENT_TYPE,
} from "@langwatch/authz-contract";
import { defineTrpcContract, type Named } from "@langwatch/module";
import { signUpDataSchema } from "@langwatch/onboarding-contract";
import { PROJECT_CREATED_EVENT_TYPE } from "@langwatch/project-contract";
import { z } from "zod";

import {
  INVITE_ACCEPTED_EVENT_TYPE,
  MEMBERS_INVITED_EVENT_TYPE,
  ORGANIZATION_MEMBER_DEPARTMENT_CHANGED_EVENT_TYPE,
  ORGANIZATION_MEMBER_DISABLED_EVENT_TYPE,
  ORGANIZATION_MEMBER_ENABLED_EVENT_TYPE,
  ORGANIZATION_MEMBER_REMOVED_EVENT_TYPE,
  ORGANIZATION_SIGNED_UP_EVENT_TYPE,
} from "./organization-lifecycle.events.ts";
import {
  organizationAuditLogPageSchema,
  organizationCreatedSchema,
  organizationDirectoryCountsSchema,
  organizationMemberDirectorySchema,
  organizationInvitedMemberIdsSchema,
  organizationMemberRecordSchema,
  organizationMemberRoleChangedSchema,
  organizationUserRowsSchema,
  organizationWriteAckSchema,
  organizationApiRemoveMemberInputSchema,
  organizationHeldSeatsSchema,
  organizationMemberRemovedSchema,
  organizationSeatRemovalPreviewSchema,
} from "./organization.responses.ts";
import {
  organizationApiAuditLogsInputSchema,
  organizationApiGetAllInputSchema,
  organizationApiMemberScopeSchema,
  organizationApiSaveDocsPlaygroundPolicyInputSchema,
  organizationApiScopeSchema,
  organizationApiSetMemberDisabledInputSchema,
  organizationApiUpdateInputSchema,
  organizationApiUpdateMemberRoleInputSchema,
  organizationApiUpdateTeamMemberRoleInputSchema,
  organizationApiWithMembersInputSchema,
  organizationApiDirectorySeatSchema,
} from "./organization.trpc-schemas.ts";
import { docsPlaygroundPolicySchema, organizationIntentSchema } from "./organization.ts";
import {
  organizationApiPersonalProjectLooksInputSchema,
  personalProjectLooksSchema,
} from "./personal-workspace.ts";
import { organizationApiScopeGraphInputSchema, scopeGraphSchema } from "./scope-graph.ts";
import {
  changeMemberRoleWithSeatInputSchema,
  completeSeatRoleChangeInputSchema,
  memberRoleWithSeatResultSchema,
  pendingSeatRoleChangeSchema,
  recordBlockedRoleChangeInputSchema,
  recordBlockedRoleChangeResultSchema,
  seatRoleChangeOutcomeSchema,
} from "./seat-role-change.ts";

/** The first organization a person creates, and the name they gave it. */
const organizationApiCreateAndAssignInputSchemaDefinition = z.object({
  orgName: z.string().optional(),
  phoneNumber: z.string().optional(),
  signUpData: signUpDataSchema.optional(),
  primaryIntent: organizationIntentSchema.optional(),
});
export interface OrganizationApiCreateAndAssignInputSchema extends Named<
  typeof organizationApiCreateAndAssignInputSchemaDefinition
> {}
export const organizationApiCreateAndAssignInputSchema: OrganizationApiCreateAndAssignInputSchema =
  organizationApiCreateAndAssignInputSchemaDefinition;
export type OrganizationApiCreateAndAssignInput = z.infer<
  typeof organizationApiCreateAndAssignInputSchema
>;

/**
 * The aggregate `getAll` answers with. Unknown rather than wrong: the rows nest
 * four row types across two features and no schema describes them yet, and a
 * partial one would strip fields the shell reads.
 */
const organizationFullyLoadedListSchemaDefinition = z.array(z.unknown());
export interface OrganizationFullyLoadedListSchema extends Named<
  typeof organizationFullyLoadedListSchemaDefinition
> {}
export const organizationFullyLoadedListSchema: OrganizationFullyLoadedListSchema =
  organizationFullyLoadedListSchemaDefinition;

/** Every fact that changes who is in the organization, their seat or their role. */
const MEMBERSHIP_CHANGED = [
  { event: MEMBERS_INVITED_EVENT_TYPE, scope: "organizationId" },
  { event: INVITE_ACCEPTED_EVENT_TYPE, scope: "organizationId" },
  { event: ORGANIZATION_MEMBER_DISABLED_EVENT_TYPE, scope: "organizationId" },
  { event: ORGANIZATION_MEMBER_ENABLED_EVENT_TYPE, scope: "organizationId" },
  { event: ORGANIZATION_MEMBER_REMOVED_EVENT_TYPE, scope: "organizationId" },
  { event: ORGANIZATION_MEMBER_DEPARTMENT_CHANGED_EVENT_TYPE, scope: "organizationId" },
  GRANT_ATTACHED_EVENT_TYPE,
  GRANT_ROLE_CHANGED_EVENT_TYPE,
  GRANT_REVOKED_EVENT_TYPE,
];

export const organizationTrpc = defineTrpcContract("organization")
  /** Sign-up: the caller's first organization and its first team. */
  .mutation("createAndAssign")
  .withInput(organizationApiCreateAndAssignInputSchema)
  .withOutput(organizationCreatedSchema)

  /** Removes a member; may give their freed seat to a person waiting (seat-rotation.feature). */
  .mutation("deleteMember")
  .withInput(organizationApiRemoveMemberInputSchema)
  .withOutput(organizationMemberRemovedSchema)

  /** What removing a member does to their seat, and who waits for it: the remove dialog. */
  .query("getSeatRemovalPreview", { invalidatedBy: MEMBERSHIP_CHANGED })
  .withInput(organizationApiMemberScopeSchema)
  .withOutput(organizationSeatRemovalPreviewSchema)

  /** The seats removed, disabled or demoted people still hold: the Users list's greyed rows. */
  .query("listHeldSeats", { invalidatedBy: MEMBERSHIP_CHANGED })
  .withInput(organizationApiScopeSchema)
  .withOutput(organizationHeldSeatsSchema)

  /**
   * Disables or re-enables a membership so an organization can reconcile down
   * to the seats its licence covers.
   */
  .mutation("setMemberDisabled")
  .withInput(organizationApiSetMemberDisabledInputSchema)
  .withOutput(organizationWriteAckSchema)

  /** Every organization the caller can reach, fully loaded and redacted. */
  .query("getAll")
  .withInput(organizationApiGetAllInputSchema)
  .withOutput(organizationFullyLoadedListSchema)

  /** The shell's scope skeleton, narrowed to the caller. */
  .query("getScopeGraph", {
    // Grants are appended under their organization, so they hint under their own tenant.
    invalidatedBy: [
      { event: PROJECT_CREATED_EVENT_TYPE, scope: "organizationId" },
      ORGANIZATION_SIGNED_UP_EVENT_TYPE,
      { event: INVITE_ACCEPTED_EVENT_TYPE, scope: "organizationId" },
      GRANT_ATTACHED_EVENT_TYPE,
      GRANT_ROLE_CHANGED_EVENT_TYPE,
      GRANT_REVOKED_EVENT_TYPE,
    ],
  })
  .withInput(organizationApiScopeGraphInputSchema)
  .withOutput(scopeGraphSchema)

  .mutation("update")
  .withInput(organizationApiUpdateInputSchema)
  .withOutput(organizationWriteAckSchema)

  /** The member pickers' read: names always, addresses only for an administrator. */
  .query("getOrganizationWithMembersAndTheirTeams", { invalidatedBy: MEMBERSHIP_CHANGED })
  .withInput(organizationApiWithMembersInputSchema)
  .withOutput(organizationMemberDirectorySchema)

  /** The Directory's tab badges: counts only, so a closed tab loads no list. */
  .query("getDirectoryCounts", { invalidatedBy: MEMBERSHIP_CHANGED })
  .withInput(organizationApiScopeSchema)
  .withOutput(organizationDirectoryCountsSchema)

  .query("getMemberById", { invalidatedBy: MEMBERSHIP_CHANGED })
  .withInput(organizationApiMemberScopeSchema)
  .withOutput(organizationMemberRecordSchema)

  /** The members invitations brought; the browser joins identity's admissions to it. */
  .query("getInvitedMemberIds", { invalidatedBy: MEMBERSHIP_CHANGED })
  .withInput(organizationApiScopeSchema)
  .withOutput(organizationInvitedMemberIdsSchema)

  .mutation("updateTeamMemberRole")
  .withInput(organizationApiUpdateTeamMemberRoleInputSchema)
  .withOutput(organizationWriteAckSchema)

  .query("getAllOrganizationMembers", { invalidatedBy: MEMBERSHIP_CHANGED })
  .withInput(organizationApiScopeSchema)
  .withOutput(organizationUserRowsSchema)

  .mutation("updateMemberRole")
  .withInput(organizationApiUpdateMemberRoleInputSchema)
  .withOutput(organizationMemberRoleChangedSchema)

  /** A role change that needs one more full seat: the seat is bought, then the role written. */
  .mutation("changeMemberRoleWithSeat")
  .withInput(changeMemberRoleWithSeatInputSchema)
  .withOutput(memberRoleWithSeatResultSchema)

  /** Applies a role change once its seat payment is paid; a second call changes nothing. */
  .mutation("completeSeatRoleChange")
  .withInput(completeSeatRoleChangeInputSchema)
  .withOutput(seatRoleChangeOutcomeSchema)

  .query("pendingSeatRoleChange")
  .withInput(organizationApiMemberScopeSchema)
  .withOutput(pendingSeatRoleChangeSchema)

  /** Keeps a seat role change the offer refused for two live subscriptions, once per admin. */
  .mutation("recordBlockedRoleChange")
  .withInput(recordBlockedRoleChangeInputSchema)
  .withOutput(recordBlockedRoleChangeResultSchema)

  /** Where a SCIM create or a first single sign-on lands: FULL or LITE. */
  .query("getDirectorySeat")
  .withInput(organizationApiScopeSchema)
  .withOutput(organizationApiDirectorySeatSchema)

  .mutation("saveDirectorySeat")
  .withInput(organizationApiDirectorySeatSchema)
  .withOutput(organizationWriteAckSchema)

  /** Whether members may connect the docs playground to their own access (ADR-185). */
  .query("getDocsPlaygroundPolicy")
  .withInput(organizationApiScopeSchema)
  .withOutput(docsPlaygroundPolicySchema)

  .mutation("saveDocsPlaygroundPolicy")
  .withInput(organizationApiSaveDocsPlaygroundPolicyInputSchema)
  .withOutput(organizationWriteAckSchema)

  .query("getAuditLogs")
  .withInput(organizationApiAuditLogsInputSchema)
  .withOutput(organizationAuditLogPageSchema)

  /** Who looked inside the caller's own personal project (ADR-272). */
  .query("getPersonalProjectLooks")
  .withInput(organizationApiPersonalProjectLooksInputSchema)
  .withOutput(personalProjectLooksSchema)
  .build();

/** The longest reason an admin may write. */
export const OVERSEER_ACCESS_REASON_MAX_LENGTH = 500;

/** Where an organization stands: on, asked for, or neither. */
const overseerAccessStatusSchemaDefinition = z.discriminatedUnion("status", [
  z.object({ status: z.literal("on") }),
  z.object({ status: z.literal("none") }),
  z.object({
    status: z.literal("requested"),
    /** Who asked, by name, else by email; null once their account is gone. */
    requestedBy: z.string().nullable(),
    /** Epoch milliseconds. */
    requestedAt: z.number(),
    /** False while LangWatch staff have not had the notice; asking again sends it. */
    isStaffTold: z.boolean(),
    /** False where this installation has no way to tell LangWatch staff, so asking again cannot. */
    hasStaffChannel: z.boolean(),
  }),
]);
export interface OverseerAccessStatusSchema extends Named<
  typeof overseerAccessStatusSchemaDefinition
> {}
export const overseerAccessStatusSchema: OverseerAccessStatusSchema =
  overseerAccessStatusSchemaDefinition;
export type OverseerAccessStatus = z.infer<typeof overseerAccessStatusSchema>;

const requestOverseerAccessInputSchemaDefinition = z.object({
  organizationId: z.string().min(1),
  reason: z.string().trim().min(1).max(OVERSEER_ACCESS_REASON_MAX_LENGTH).optional(),
});
export interface RequestOverseerAccessInputSchema extends Named<
  typeof requestOverseerAccessInputSchemaDefinition
> {}
export const requestOverseerAccessInputSchema: RequestOverseerAccessInputSchema =
  requestOverseerAccessInputSchemaDefinition;
export type RequestOverseerAccessInput = z.infer<typeof requestOverseerAccessInputSchema>;

/**
 * Every `overseerAccess.*` procedure: where an organization stands, and asking for it. With it on,
 * the organization's admins may look inside its personal projects (ADR-272). LangWatch turns it on;
 * an admin asks here (modules/organization/specs/overseer-access-request.feature).
 */
export const overseerAccessTrpc = defineTrpcContract("overseerAccess")
  .query("status")
  .withInput(organizationApiScopeSchema)
  .withOutput(overseerAccessStatusSchema)

  .mutation("request")
  .withInput(requestOverseerAccessInputSchema)
  .withOutput(overseerAccessStatusSchema)
  .build();
