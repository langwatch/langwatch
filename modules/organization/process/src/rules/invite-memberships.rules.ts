import {
  BillingOnlyNoTeamAccessError,
  DeveloperSeatNoSharedAccessError,
  LiteMemberViewerOnlyError,
  OrganizationUserRole,
  TeamUserRole,
} from "@langwatch/organization-contract";

import type {
  CreateAdminInviteInput,
  CreateInvitesInviteInput,
  TeamAssignmentInput,
} from "./invite-contracts.rules.ts";
import {
  holdsSharedAccess,
  ORGANIZATION_TO_TEAM_ROLE_MAP,
} from "./member-role-constraints.rules.ts";

/**
 * The team memberships an accepted invitation grants. Pure, like
 * `classifyInvitesByMemberType`, so the correction is testable in isolation.
 */
export function resolveInviteTeamMemberships({
  role,
  teamIds,
  teamAssignments,
}: {
  role: OrganizationUserRole;
  teamIds: string;
  teamAssignments: unknown;
}): { teamId: string; role: TeamUserRole; customRoleId?: string }[] {
  // A Developer seat grants no team, whatever the stored invitation promised (ADR-171).
  if (!holdsSharedAccess(role)) return [];
  let memberships: {
    teamId: string;
    role: TeamUserRole;
    customRoleId?: string;
  }[];

  if (teamAssignments && Array.isArray(teamAssignments)) {
    const assignments: {
      teamId: string;
      role: TeamUserRole;
      customRoleId?: string;
    }[] = teamAssignments;
    memberships = assignments.map((a) => ({
      teamId: a.teamId,
      role: a.role,
      customRoleId: a.customRoleId,
    }));
  } else {
    const dedupedTeamIds = Array.from(
      new Set(
        teamIds
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    );
    memberships = dedupedTeamIds.map((teamId) => ({
      teamId,
      role: ORGANIZATION_TO_TEAM_ROLE_MAP[role],
    }));
  }

  if (role !== OrganizationUserRole.EXTERNAL) {
    return memberships;
  }

  return memberships.map((membership) =>
    membership.role === TeamUserRole.VIEWER && !membership.customRoleId
      ? membership
      : {
          teamId: membership.teamId,
          role: TeamUserRole.VIEWER,
          customRoleId: undefined,
        },
  );
}

/** The custom roles these invitations name, each once: the only roles their seats depend on. */
export function customRoleIdsOfInvites(
  invites: readonly { teams?: readonly { customRoleId?: string }[] }[],
): string[] {
  return [
    ...new Set(
      invites.flatMap((invite) =>
        (invite.teams ?? []).flatMap((team) => (team.customRoleId ? [team.customRoleId] : [])),
      ),
    ),
  ];
}

/**
 * @param invites - Array of invites with role and optional team assignments
 * @param customRoleMap - Map of custom role ID to permissions array
 * @returns Count of full members and lite members
 */

export function classifyInvitesByMemberType({
  invites,
  customRoleMap,
  isViewOnlyCustomRole,
}: {
  invites: {
    role: OrganizationUserRole;
    teams?: { customRoleId?: string }[];
  }[];
  customRoleMap: Map<string, string[]>;
  /**
   * The lite-seat rule, from whichever vertical owns it. Passed rather than imported: it is
   * the entitlement feature's answer, and a core package reaching into that one for a
   * predicate is how two counts of the same organization start disagreeing.
   */
  isViewOnlyCustomRole: (permissions: string[]) => boolean;
}): { fullMembers: number; liteMembers: number } {
  let fullMembers = 0;
  let liteMembers = 0;

  for (const invite of invites) {
    if (invite.role === OrganizationUserRole.ADMIN || invite.role === OrganizationUserRole.MEMBER) {
      fullMembers++;
    } else if (invite.role === OrganizationUserRole.EXTERNAL) {
      const hasNonViewRole = invite.teams?.some((t) => {
        if (!t.customRoleId) {
          return false;
        }

        const permissions = customRoleMap.get(t.customRoleId);

        return permissions && !isViewOnlyCustomRole(permissions);
      });
      if (hasNonViewRole) {
        fullMembers++;
      } else {
        liteMembers++;
      }
    }
  }

  return { fullMembers, liteMembers };
}

/**
 * A Lite Member seat allows only the Viewer team role, and a custom role needs a full seat, so
 * an invitation can't promise more. Refused here, where the admin can act on it.
 */
export function assertAssignmentsWithinInvitedSeat({
  role,
  teamAssignments,
}: {
  role: OrganizationUserRole;
  teamAssignments?: TeamAssignmentInput[];
}): void {
  if (role === OrganizationUserRole.DEVELOPER) {
    if ((teamAssignments ?? []).length > 0) throw new DeveloperSeatNoSharedAccessError();
    return;
  }
  if (role !== OrganizationUserRole.EXTERNAL) return;

  for (const assignment of teamAssignments ?? []) {
    if (assignment.customRoleId || assignment.role !== TeamUserRole.VIEWER) {
      throw new LiteMemberViewerOnlyError();
    }
  }
}

/** Billing only: role EXTERNAL, no team, no seat (ADR-205). A team asked for is refused. */
export function billingOnlyInviteOf({
  organizationId,
  email,
  invite,
}: {
  organizationId: string;
  email: string;
  invite: CreateInvitesInviteInput;
}): CreateAdminInviteInput {
  if ((invite.teams?.length ?? 0) > 0 || invite.teamIds?.trim()) {
    throw new BillingOnlyNoTeamAccessError();
  }
  return {
    email,
    role: OrganizationUserRole.EXTERNAL,
    organizationId,
    teamIds: "",
    billingOnly: true,
  };
}
