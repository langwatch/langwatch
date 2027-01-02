import type { LedgerActor } from "@langwatch/authorization";
import { ledgerActorFor } from "@langwatch/authorization";
import type {
  AuthzGrantCaller,
  AuthzGrantsService,
  AuthzLedgerBindingAttach,
} from "@langwatch/authz-contract";
import { AuthzGrantNotConfirmedError, newAuthzGrantId } from "@langwatch/authz-contract";
import { NotFoundError, ValidationError } from "@langwatch/handled-error";
import { readJoinerRole } from "@langwatch/identity-contract";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";
import {
  CannotRemoveSelfAsLastAdminError,
  BillingOnlyNoTeamAccessError,
  DeveloperSeatNoSharedAccessError,
  LiteMemberViewerOnlyError,
  TeamLastAdminRequiredError,
  TeamMembershipNotFoundError,
  TeamNotFoundError,
  CustomRoleNotAssignableError,
  CannotDemoteLastAdminError,
  CannotDisableLastAdminError,
  CannotRemoveLastAdminError,
  MemberNotFoundError,
  OrganizationNotFoundError,
  OrganizationSlugTakenError,
  ORGANIZATION_KIND,
  auditImpersonationMetadataSchema,
  readDirectorySeat,
} from "@langwatch/organization-contract";
import type {
  DirectorySeat,
  FullyLoadedOrganization,
  OrganizationAdmission,
  OrganizationFounding,
  SignUpMembership,
  OrganizationWithMembersAndTheirTeams,
  User,
} from "@langwatch/organization-contract";
import { skipTenantCheck } from "@langwatch/prisma-client";
import type {
  Organization,
  OrganizationIntent,
  PrismaClient,
} from "@langwatch/prisma-client/generated";
import {
  OrganizationUserRole,
  Prisma,
  RoleBindingScopeType,
  TeamUserRole,
} from "@langwatch/prisma-client/generated";
import { fromDate, type Instant, toDate } from "@langwatch/time";
import { z } from "zod";

import {
  DEVELOPER_ADMISSION_AUDIT_ACTION,
  type DeveloperAdmissionVia,
} from "../../rules/admission-audit.rules.ts";
import { auditOriginOf } from "../../rules/audit-origin.rules.ts";
import {
  auditLookProjectIds,
  auditLookProjects,
  extractAuditRightReceiverId,
  PERSONAL_PROJECT_LOOK_ACTION,
  pickAuditTargetName,
} from "../../rules/audit-personal-project.rules.ts";
import { extractAuditStaffAccess } from "../../rules/audit-staff-access.rules.ts";
import {
  isActiveAdmin,
  isAdminDemotion,
  isAssignableCustomRole,
  isLastAdmin,
} from "../../rules/organization-membership.rules.ts";
import { PrismaEffectiveTeamAdminsRepository } from "./prisma.effective-team-admins.repository.ts";
import { PrismaOrganizationAuditStore } from "./prisma.organization-audit.store.ts";
import { PrismaOrganizationSeatChangeStore } from "./prisma.organization-seat-change.store.ts";
import {
  customRoleFromRecord,
  organizationFromRecord,
  organizationUserFromRecord,
  projectFromRecord,
  teamFromRecord,
  teamUserFromRecord,
  userFromRecord,
} from "./prisma.organization.mapper.ts";
import { PrismaPersonalTeamScopeRepository } from "./prisma.personal-team-scope.repository.ts";

/** The two shared read helpers this repository leans on. Stateless; the client rides each call. */
const personalTeamScope = PrismaPersonalTeamScopeRepository.create();
const effectiveTeamAdmins = PrismaEffectiveTeamAdminsRepository.create();
import { isCustomRole } from "../../rules/custom-role-naming.rules.ts";
import {
  holdsOrganizationBinding,
  isTeamRoleAllowedForOrganizationRole,
  ORGANIZATION_TO_TEAM_ROLE_MAP,
  type TeamRoleValue,
} from "../../rules/member-role-constraints.rules.ts";
import type {
  AuditLogFilters,
  CreateAndAssignInput,
  CreateAndAssignResult,
  FounderOrganizationCreated,
  CreateForProvisioningInput,
  DeleteMemberInput,
  EnrichedAuditLog,
  MemberSeatStanding,
  MemberTeamBinding,
  OrganizationMemberSummary,
  OrganizationMemberWithUser,
  OrganizationProvisioningSummary,
  OrganizationMembershipRepository,
  AdmitWaitingMemberInput,
  SetMemberDisabledInput,
  UpdateMemberRoleInput,
  UpdateMemberRoleResult,
  UpdateTeamMemberRoleInput,
  UnfinishedSeatAdmission,
  WaitingMember,
  FoundersPage,
} from "../organization-membership.repository.ts";
import { RoleVersionMovedError } from "../organization-membership.repository.ts";
import type { OrganizationSettingsCipher } from "../organization.repository.ts";
import type { SeatHold, SeatTransition } from "../seat-hold.repository.ts";

const logger = createLogger("langwatch:organization:membership-repository");

/**
 * The team's name for a refusal or a report, both of which are read by somebody
 * who knows the team by its name and not by its id, falling back to the id when the
 * row is gone.
 */
async function teamNameFor({
  tx,
  teamId,
}: {
  tx: Prisma.TransactionClient;
  teamId: string;
}): Promise<string> {
  const team = await tx.team.findUnique({
    where: { id: teamId },
    select: { name: true },
  });
  return team?.name ?? teamId;
}

const unfinishedSeatAdmissionsSchema = z.array(
  z.object({ organizationId: z.string(), userId: z.string(), grantId: z.string() }),
);

/**
 * Same guard as demoting the last admin, locked for the same reason the removal guard locks:
 * a disable and a removal aimed at the two remaining admins would otherwise both pass. Handled,
 * so the REST surface answers the stable code rather than an unknown 500.
 */
async function assertDisableKeepsAnAdmin({
  tx,
  organizationId,
  role,
}: {
  tx: Prisma.TransactionClient;
  organizationId: string;
  role: OrganizationUserRole;
}): Promise<void> {
  if (role !== OrganizationUserRole.ADMIN) return;
  const activeAdmins = await lockActiveAdmins({ tx, organizationId });
  if (isLastAdmin({ adminCount: activeAdmins.length })) throw new CannotDisableLastAdminError();
}

/**
 * The organization's active administrators, locked for the rest of the
 * transaction.
 */
async function lockActiveAdmins({
  tx,
  organizationId,
}: {
  tx: Prisma.TransactionClient;
  organizationId: string;
}): Promise<{ userId: string }[]> {
  // `role::text` rather than a cast to the enum type: the type name would have
  // to be schema-qualified to be safe, and the comparison runs over one
  // organization's memberships either way. `ORDER BY` fixes the order rows are
  // locked in, so two callers racing over the same set queue behind each other
  // instead of deadlocking on a half-acquired one.
  return tx.$queryRaw<{ userId: string }[]>`
    SELECT "userId" FROM "OrganizationUser"
    WHERE "organizationId" = ${organizationId}
      AND "role"::text = ${OrganizationUserRole.ADMIN}
      AND "disabledAt" IS NULL
    ORDER BY "userId"
    FOR UPDATE
  `;
}

/**
 * The organization row of a provisioning run, with a slug race answered as
 * {@link OrganizationSlugTakenError}.
 */
async function createProvisionedOrganization(
  tx: Prisma.TransactionClient,
  input: CreateForProvisioningInput,
): Promise<Organization> {
  try {
    return await tx.organization.create({
      data: {
        id: input.orgId,
        name: input.orgName,
        slug: input.orgSlug,
        pricingModel: input.pricingModel,
      },
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002" &&
      namesSlug(error.meta?.target)
    ) {
      throw new OrganizationSlugTakenError(input.orgSlug);
    }
    throw error;
  }
}

/**
 * True when a unique-constraint violation names the slug column. Prisma
 * reports the target as either the field list or the constraint name, so both
 * shapes are read.
 */
function namesSlug(target: unknown): boolean {
  if (Array.isArray(target)) {
    return target.some((field) => typeof field === "string" && field === "slug");
  }
  return typeof target === "string" && target.includes("slug");
}

/**
 * Points a member's binding on one scope at a role without replacing the row — an update, never
 * a delete-then-recreate, which would change its id mid-save while the member dialog stages
 * removals by id. Several rows on one scope still collapse to the one this sync sets.
 */
async function planUserScopeBinding({
  tx,
  organizationId,
  userId,
  scopeType,
  scopeId,
  role,
  customRoleId,
}: {
  tx: Prisma.TransactionClient;
  organizationId: string;
  userId: string;
  scopeType: RoleBindingScopeType;
  scopeId: string;
  role: TeamUserRole;
  customRoleId: string | null;
}): Promise<ScopeBindingPlan> {
  const rows = await tx.roleBinding.findMany({
    where: { organizationId, userId, scopeType, scopeId },
    // id breaks createdAt ties so the same row is kept on every execution
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  const [keep, ...extras] = rows;
  const revokeIds = extras.map((row) => row.id);
  if (keep) {
    return {
      revokeIds,
      change: { bindingId: keep.id, role, customRoleId },
    };
  }
  return {
    revokeIds,
    attach: {
      bindingId: newAuthzGrantId(),
      principal: { userId },
      role,
      customRoleId,
      scopeType,
      scopeId,
    },
  };
}

/**
 * What a scope-binding correction resolves to once the transaction reads the rows: ids that
 * collapse away, and either a role change or a fresh attach. Emitted after commit, since
 * bindings are ledger facts and the ledger is their only writer (ADR-092 §13).
 */
type ScopeBindingPlan = {
  revokeIds: string[];
  /** Why `revokeIds` go, recorded on the ledger fact; a duplicate collapse carries none. */
  revokeReason?: string;
  change?: {
    bindingId: string;
    role: TeamUserRole;
    customRoleId: string | null;
  };
  attach?: AuthzLedgerBindingAttach;
};

/** The reason stamped on every row a move to the Developer seat deletes (ADR-171). */
const DEVELOPER_SEAT_REVOKE_REASON = "seat changed to Developer";

/** Revocations grouped by reason, so a seat-decided deletion is recorded as one. */
function revokesByReason(plans: ScopeBindingPlan[]): Map<string | undefined, string[]> {
  const grouped = new Map<string | undefined, string[]>();
  for (const plan of plans) {
    if (plan.revokeIds.length === 0) continue;
    const ids = grouped.get(plan.revokeReason) ?? [];
    ids.push(...plan.revokeIds);
    grouped.set(plan.revokeReason, ids);
  }
  return grouped;
}

/**
 * Emits a batch of plans, revocations first: a crash mid-batch leaves the member with less
 * access than asked for, never more, and the retry converges.
 */
/** False when the ledger kept the append but could not confirm it: durable, the fold converges. */
async function landedInTime(write: () => Promise<unknown>): Promise<boolean> {
  try {
    await write();
    return true;
  } catch (error) {
    if (error instanceof AuthzGrantNotConfirmedError) return false;
    throw error;
  }
}

/** What the role change left on the row: when it wrote, and the department it found. */
type WrittenMembership = { at: Date; departmentId: string | null };

/**
 * The row is as the role change left it, or only its department moved since: a department
 * edit takes no seat lock and moves `updatedAt`, but undoes nothing the change wrote.
 */
function untouchedSinceOrDepartmentOnly(
  written: WrittenMembership,
): Prisma.OrganizationUserWhereInput {
  const departmentMoved: Prisma.OrganizationUserWhereInput[] =
    written.departmentId === null
      ? [{ departmentId: { not: null } }]
      : [{ departmentId: null }, { departmentId: { not: written.departmentId } }];
  return {
    OR: [{ updatedAt: written.at }, { updatedAt: { gt: written.at }, OR: departmentMoved }],
  };
}

/** Puts the row and seat hold back as the role change found them, unless a later write moved on. */
async function restoreMembershipRow({
  tx,
  organizationId,
  userId,
  role,
  previous,
  seatMoved,
}: {
  tx: Prisma.TransactionClient;
  organizationId: string;
  userId: string;
  role: OrganizationUserRole;
  previous: {
    role: OrganizationUserRole;
    billingOnly: boolean;
    written: WrittenMembership | null;
    fullSeatSince: Date | null;
    hold: Prisma.SeatHoldGetPayload<object> | null;
    seatColumns: { fullSeatSince?: Date | null };
  };
  seatMoved: boolean;
}): Promise<void> {
  const restored = await tx.organizationUser.updateMany({
    where: {
      organizationId,
      userId,
      role,
      billingOnly: false,
      ...(previous.written ? untouchedSinceOrDepartmentOnly(previous.written) : {}),
      ...(seatMoved ? { fullSeatSince: previous.seatColumns.fullSeatSince ?? null } : {}),
    },
    data: {
      role: previous.role,
      billingOnly: previous.billingOnly,
      ...(seatMoved ? { fullSeatSince: previous.fullSeatSince } : {}),
    },
  });
  if (restored.count === 0 || !seatMoved) return;
  await tx.seatHold.deleteMany({ where: { organizationId, userId } });
  if (previous.hold) await tx.seatHold.create({ data: previous.hold });
}

async function emitScopeBindingPlans({
  writer,
  organizationId,
  plans,
  caller,
  actor,
}: {
  writer: AuthzGrantsService;
  organizationId: string;
  plans: ScopeBindingPlan[];
  caller: AuthzGrantCaller;
  actor: LedgerActor;
}): Promise<void> {
  let unconfirmed = 0;
  const land = async (write: () => Promise<unknown>) => {
    if (!(await landedInTime(write))) unconfirmed += 1;
  };
  for (const [reason, bindingIds] of revokesByReason(plans)) {
    await land(() =>
      writer.revokeBindings({
        organizationId,
        bindingIds,
        actor,
        ...(reason ? { reason } : {}),
      }),
    );
  }
  for (const plan of plans) {
    if (!plan.change) continue;
    const change = plan.change;
    await land(() =>
      writer.changeBindingRole({
        organizationId,
        bindingId: change.bindingId,
        role: change.role,
        customRoleId: change.customRoleId,
        caller,
        actor,
      }),
    );
  }
  const attaches = plans.flatMap((plan) => (plan.attach ? [plan.attach] : []));
  if (attaches.length > 0) {
    await land(() =>
      writer.attachBindings({
        organizationId,
        bindings: attaches,
        caller,
        actor,
        onDuplicate: "skip",
      }),
    );
  }
  if (unconfirmed === 0) return;
  logger.warn(
    { organizationId, unconfirmed },
    "seat change appended grants the projection had not landed yet; kept the change and invalidated the grant cache",
  );
  await writer.invalidateOrganization({ organizationId });
}

/**
 * The KSUID resource a role binding is born under. Spelled as a literal, the way every
 * other feature package spells its own: the prefix is a PERSISTED format, and a second
 * description of it writes bindings the revocation queries never find.
 */
type TeamRoleUpdate = UpdateMemberRoleInput["effectiveTeamRoleUpdates"][number];

async function assertNotDemotingLastAdmin({
  tx,
  organizationId,
  role,
  currentRole,
}: {
  tx: Prisma.TransactionClient;
  organizationId: string;
  role: OrganizationUserRole;
  currentRole: OrganizationUserRole;
}): Promise<void> {
  if (!isAdminDemotion({ currentRole, role })) return;
  const adminCount = await tx.organizationUser.count({
    where: { organizationId, role: OrganizationUserRole.ADMIN },
  });
  // Handled for the same reason as the disable guard: the tRPC boundary still maps the 400 to
  // BAD_REQUEST, and the REST surface answers the stable code instead of an unknown 500.
  if (isLastAdmin({ adminCount })) throw new CannotDemoteLastAdminError();
}

/** A team role update's own refusals: the Lite seat's cap, and a custom role that must exist. */
async function assertTeamRoleUpdateAllowed({
  tx,
  organizationId,
  role,
  teamId,
  teamRoleUpdate,
}: {
  tx: Prisma.TransactionClient;
  organizationId: string;
  role: OrganizationUserRole;
  teamId: string;
  teamRoleUpdate: TeamRoleUpdate;
}): Promise<void> {
  if (
    !isTeamRoleAllowedForOrganizationRole({
      organizationRole: role,
      teamRole: teamRoleUpdate.role as TeamRoleValue,
    })
  ) {
    const teamName = await teamNameFor({ tx, teamId });
    if (role === OrganizationUserRole.DEVELOPER)
      throw new DeveloperSeatNoSharedAccessError(teamName);
    throw new LiteMemberViewerOnlyError(teamName);
  }

  const updateIsCustomRole = isCustomRole(teamRoleUpdate.role);
  if (updateIsCustomRole && !teamRoleUpdate.customRoleId) {
    throw new ValidationError("Custom role ID is required for custom role updates", {
      meta: {
        fieldErrors: {
          customRoleId: ["Pick which custom role to use."],
        },
        formErrors: ["Pick which custom role to use."],
      },
    });
  }

  if (updateIsCustomRole && teamRoleUpdate.customRoleId) {
    const customRole = await tx.customRole.findUnique({
      where: { id: teamRoleUpdate.customRoleId },
      select: { organizationId: true, kind: true },
    });
    if (!isAssignableCustomRole({ customRole, organizationId })) {
      throw new NotFoundError("custom_role_not_found", {
        resource: "CustomRole",
        id: teamRoleUpdate.customRoleId ?? "unknown",
      });
    }
  }
}

/** One team's role correction; none when the member already holds that role there. */
async function planTeamRoleUpdate({
  tx,
  organizationId,
  userId,
  role,
  teamId,
  teamRoleUpdate,
  currentMembership,
  teamsLeftWithoutAdmin,
}: {
  tx: Prisma.TransactionClient;
  organizationId: string;
  userId: string;
  role: OrganizationUserRole;
  teamId: string;
  teamRoleUpdate: TeamRoleUpdate;
  currentMembership: { role: string; customRoleId: string | null } | undefined;
  teamsLeftWithoutAdmin: { id: string; name: string }[];
}): Promise<ScopeBindingPlan[]> {
  if (!currentMembership) {
    throw new NotFoundError("team_membership_not_found", { resource: "TeamMember", id: userId });
  }
  await assertTeamRoleUpdateAllowed({ tx, organizationId, role, teamId, teamRoleUpdate });
  const updateIsCustomRole = isCustomRole(teamRoleUpdate.role);
  const nextRole = updateIsCustomRole ? TeamUserRole.CUSTOM : (teamRoleUpdate.role as TeamUserRole);
  const shouldClearCustomRole = !updateIsCustomRole;
  const wouldDemoteAdmin =
    currentMembership.role === TeamUserRole.ADMIN && nextRole !== TeamUserRole.ADMIN;

  if (wouldDemoteAdmin) {
    const adminsAfter = await effectiveTeamAdmins.projectAdminUserIdsWithoutDirectRole({
      tx,
      organizationId,
      teamId,
      userId,
    });
    if (adminsAfter.size === 0) {
      // A caller who named this team asked for a team-local change, and a team needs
      // an admin. A seat correction did not name it: the decision was about one
      // person's seat, and every shared team is still administered through any
      // ORGANIZATION-scoped ADMIN binding — so it goes through, and the team is
      // reported so the admin who did it is not left to discover this.
      if (teamRoleUpdate.origin === "requested") {
        throw new TeamLastAdminRequiredError(await teamNameFor({ tx, teamId }));
      }
      teamsLeftWithoutAdmin.push({
        id: teamId,
        name: await teamNameFor({ tx, teamId }),
      });
    }
  }

  const roleUnchanged =
    currentMembership.role === nextRole &&
    (shouldClearCustomRole
      ? currentMembership.customRoleId === null
      : currentMembership.customRoleId === teamRoleUpdate.customRoleId);
  if (roleUnchanged) return [];

  return [
    await planUserScopeBinding({
      tx,
      organizationId,
      userId,
      scopeType: RoleBindingScopeType.TEAM,
      scopeId: teamId,
      role: nextRole,
      customRoleId: shouldClearCustomRole ? null : (teamRoleUpdate.customRoleId ?? null),
    }),
  ];
}

/** The ORGANIZATION-scoped grant kept in step with the seat; Lite and Developer hold none. */
async function planOrganizationSeatBinding({
  tx,
  organizationId,
  userId,
  role,
}: {
  tx: Prisma.TransactionClient;
  organizationId: string;
  userId: string;
  role: OrganizationUserRole;
}): Promise<ScopeBindingPlan> {
  if (holdsOrganizationBinding(role)) {
    return planUserScopeBinding({
      tx,
      organizationId,
      userId,
      scopeType: RoleBindingScopeType.ORGANIZATION,
      scopeId: organizationId,
      role: ORGANIZATION_TO_TEAM_ROLE_MAP[role],
      customRoleId: null,
    });
  }
  const orgRows = await tx.roleBinding.findMany({
    where: {
      organizationId,
      userId,
      scopeType: RoleBindingScopeType.ORGANIZATION,
      scopeId: organizationId,
    },
    select: { id: true },
  });
  return {
    revokeIds: orgRows.map((row) => row.id),
    ...(role === OrganizationUserRole.DEVELOPER
      ? { revokeReason: DEVELOPER_SEAT_REVOKE_REASON }
      : {}),
  };
}

/**
 * ADR-171: a Developer holds nothing shared. Every shared team and project row goes, with
 * the seat as its reason; the personal team and project are in neither set. A team left
 * without an admin is reported, not refused, as the team loop reports a seat correction.
 */
async function planDeveloperSeatRevocations({
  tx,
  organizationId,
  userId,
  sharedTeamRows,
  teamsLeftWithoutAdmin,
}: {
  tx: Prisma.TransactionClient;
  organizationId: string;
  userId: string;
  sharedTeamRows: { id: string; scopeId: string; role: string }[];
  teamsLeftWithoutAdmin: { id: string; name: string }[];
}): Promise<ScopeBindingPlan> {
  for (const row of sharedTeamRows) {
    if (row.role !== TeamUserRole.ADMIN) continue;
    const adminsAfter = await effectiveTeamAdmins.projectAdminUserIdsWithoutDirectRole({
      tx,
      organizationId,
      teamId: row.scopeId,
      userId,
    });
    if (adminsAfter.size > 0) continue;
    teamsLeftWithoutAdmin.push({
      id: row.scopeId,
      name: await teamNameFor({ tx, teamId: row.scopeId }),
    });
  }
  const projectRows = await tx.roleBinding.findMany({
    where: { organizationId, userId, scopeType: RoleBindingScopeType.PROJECT },
    select: { id: true, scopeId: true },
  });
  const sharedProjects =
    projectRows.length === 0
      ? []
      : await tx.project.findMany({
          where: {
            id: { in: projectRows.map((row) => row.scopeId) },
            isPersonal: false,
            team: { organizationId, isPersonal: false },
          },
          select: { id: true },
        });
  const sharedProjectIds = new Set(sharedProjects.map((project) => project.id));
  return {
    revokeIds: [
      ...sharedTeamRows.map((row) => row.id),
      ...projectRows.filter((row) => sharedProjectIds.has(row.scopeId)).map((row) => row.id),
    ],
    revokeReason: DEVELOPER_SEAT_REVOKE_REASON,
  };
}

/**
 * A Lite seat's correction of the shared PROJECT rows the team loop never sees (personal
 * workspaces are capped at resolution). Through planUserScopeBinding, so ids survive and a
 * pre-existing Viewer row can't collide on the partial unique index.
 */
async function planLiteProjectCorrections({
  tx,
  organizationId,
  userId,
}: {
  tx: Prisma.TransactionClient;
  organizationId: string;
  userId: string;
}): Promise<ScopeBindingPlan[]> {
  const projectRows = await tx.roleBinding.findMany({
    where: {
      organizationId,
      userId,
      scopeType: RoleBindingScopeType.PROJECT,
      OR: [{ role: { not: TeamUserRole.VIEWER } }, { customRoleId: { not: null } }],
    },
    select: { scopeId: true },
  });
  if (projectRows.length === 0) return [];
  const sharedProjects = await tx.project.findMany({
    where: {
      id: { in: projectRows.map((row) => row.scopeId) },
      isPersonal: false,
      team: { organizationId, isPersonal: false },
    },
    select: { id: true },
  });
  const plans: ScopeBindingPlan[] = [];
  for (const project of sharedProjects) {
    plans.push(
      await planUserScopeBinding({
        tx,
        organizationId,
        userId,
        scopeType: RoleBindingScopeType.PROJECT,
        scopeId: project.id,
        role: TeamUserRole.VIEWER,
        customRoleId: null,
      }),
    );
  }
  return plans;
}

type PlannedTeamRole = { organizationId: string; plan: ScopeBindingPlan };

async function getTeamForMemberChange({
  tx,
  teamId,
}: {
  tx: Prisma.TransactionClient;
  teamId: string;
}): Promise<{ organizationId: string; name: string }> {
  const team = await tx.team.findUnique({
    where: { id: teamId },
    select: { organizationId: true, name: true },
  });
  if (!team) throw new TeamNotFoundError(teamId);
  return team;
}

/** The seat the member holds in the organization, or "no-membership". */
async function readMemberSeat({
  tx,
  organizationId,
  userId,
}: {
  tx: Prisma.TransactionClient;
  organizationId: string;
  userId: string;
}): Promise<OrganizationUserRole | "no-membership"> {
  const membership = await tx.organizationUser.findUnique({
    where: { userId_organizationId: { userId, organizationId } },
  });
  // A Billing-only member joins no team (ADR-205); a seat role must be given first.
  if (membership?.billingOnly) throw new BillingOnlyNoTeamAccessError();
  return membership?.role ?? "no-membership";
}

async function getTeamBindingRole({
  tx,
  organizationId,
  teamId,
  userId,
}: {
  tx: Prisma.TransactionClient;
  organizationId: string;
  teamId: string;
  userId: string;
}): Promise<string> {
  const binding = await tx.roleBinding.findFirst({
    where: { organizationId, scopeType: RoleBindingScopeType.TEAM, scopeId: teamId, userId },
    select: { role: true },
  });
  if (!binding) throw new TeamMembershipNotFoundError(userId);
  return binding.role;
}

/**
 * Only a save that demotes an admin can shrink the admin set, so the projection of its exact
 * post-state is the whole guard; a team already without an admin stays editable from here,
 * since this is one of the places somebody gets promoted back.
 */
async function assertTeamKeepsAnAdmin({
  tx,
  organizationId,
  team,
  userId,
  currentUserId,
}: {
  tx: Prisma.TransactionClient;
  organizationId: string;
  team: { id: string; name: string };
  userId: string;
  currentUserId: string | null | undefined;
}): Promise<void> {
  const adminsAfter = await effectiveTeamAdmins.projectAdminUserIdsWithoutDirectRole({
    tx,
    organizationId,
    teamId: team.id,
    userId,
  });
  if (adminsAfter.size > 0) return;
  if (userId === currentUserId) throw new CannotRemoveSelfAsLastAdminError(team.name);
  throw new TeamLastAdminRequiredError(team.name);
}

async function planCustomTeamRole({
  tx,
  teamId,
  userId,
  currentUserId,
  customRoleId,
}: {
  tx: Prisma.TransactionClient;
  teamId: string;
  userId: string;
  currentUserId: string | null | undefined;
  customRoleId: string;
}): Promise<PlannedTeamRole> {
  const team = await getTeamForMemberChange({ tx, teamId });
  const { organizationId } = team;
  const customRole = await tx.customRole.findUnique({
    where: { id: customRoleId },
    select: { organizationId: true, permissions: true, kind: true },
  });
  if (!isAssignableCustomRole({ customRole, organizationId })) {
    throw new CustomRoleNotAssignableError(customRoleId);
  }
  const seat = await readMemberSeat({ tx, organizationId, userId });
  if (seat === OrganizationUserRole.DEVELOPER)
    throw new DeveloperSeatNoSharedAccessError(team.name);
  if (seat === OrganizationUserRole.EXTERNAL) throw new LiteMemberViewerOnlyError(team.name);
  const current = await getTeamBindingRole({ tx, organizationId, teamId, userId });
  if (current === TeamUserRole.ADMIN) {
    await assertTeamKeepsAnAdmin({
      tx,
      organizationId,
      team: { id: teamId, name: team.name },
      userId,
      currentUserId,
    });
  }
  return {
    organizationId,
    plan: await planUserScopeBinding({
      tx,
      organizationId,
      userId,
      scopeType: RoleBindingScopeType.TEAM,
      scopeId: teamId,
      role: TeamUserRole.CUSTOM,
      customRoleId,
    }),
  };
}

async function planBuiltInTeamRole({
  tx,
  teamId,
  userId,
  currentUserId,
  role,
}: {
  tx: Prisma.TransactionClient;
  teamId: string;
  userId: string;
  currentUserId: string | null | undefined;
  role: UpdateTeamMemberRoleInput["role"];
}): Promise<PlannedTeamRole> {
  const team = await getTeamForMemberChange({ tx, teamId });
  const { organizationId } = team;
  const seat = await readMemberSeat({ tx, organizationId, userId });
  if (seat === OrganizationUserRole.DEVELOPER)
    throw new DeveloperSeatNoSharedAccessError(team.name);
  if (
    seat === OrganizationUserRole.EXTERNAL &&
    !isTeamRoleAllowedForOrganizationRole({
      organizationRole: OrganizationUserRole.EXTERNAL,
      teamRole: role as TeamRoleValue,
    })
  ) {
    throw new LiteMemberViewerOnlyError(team.name);
  }
  const current = await getTeamBindingRole({ tx, organizationId, teamId, userId });
  if (current === TeamUserRole.ADMIN && role !== TeamUserRole.ADMIN) {
    await assertTeamKeepsAnAdmin({
      tx,
      organizationId,
      team: { id: teamId, name: team.name },
      userId,
      currentUserId,
    });
  }
  return {
    organizationId,
    plan: await planUserScopeBinding({
      tx,
      organizationId,
      userId,
      scopeType: RoleBindingScopeType.TEAM,
      scopeId: teamId,
      role: role as TeamUserRole,
      customRoleId: null,
    }),
  };
}

/** The organization's own rows, and its members' rows in its projects that name no organization. */
function auditLogFence({
  organizationId,
  userIds,
  projectIds,
}: {
  organizationId: string;
  userIds: string[];
  projectIds: string[];
}): Prisma.AuditLogWhereInput[] {
  if (userIds.length === 0 || projectIds.length === 0) return [{ organizationId }];
  return [
    { organizationId },
    { organizationId: null, userId: { in: userIds }, projectId: { in: projectIds } },
  ];
}

function auditLogWhere({
  fence,
  filters,
}: {
  fence: Prisma.AuditLogWhereInput[];
  filters: AuditLogFilters;
}): Prisma.AuditLogWhereInput {
  const conditions: Prisma.AuditLogWhereInput[] = [
    { OR: fence },
    ...auditLogFilterConditions(filters),
  ];
  return conditions.length > 1 ? { AND: conditions } : { OR: fence };
}

/** The optional narrowing an audit-log read applies on top of the organization fence. */
function auditLogFilterConditions({
  organizationId,
  userId,
  action,
  projectId,
  startDate,
  endDate,
  targetKind,
  targetId,
  lookedInto,
}: AuditLogFilters): Prisma.AuditLogWhereInput[] {
  const conditions: Prisma.AuditLogWhereInput[] = [];
  if (userId) {
    conditions.push({ userId });
  }

  if (action) {
    conditions.push({
      action: {
        contains: action,
        mode: "insensitive" as const,
      },
    });
  }

  // That project's rows and the looks that covered it among others, never organization-wide rows.
  // A look names its projects in unindexed JSON, so its arm is bound to the organization's rows.
  if (projectId) {
    conditions.push({
      OR: [
        { projectId },
        {
          organizationId,
          action: PERSONAL_PROJECT_LOOK_ACTION,
          metadata: { path: ["projectIds"], array_contains: [projectId] },
        },
      ],
    });
  }

  if (startDate !== undefined || endDate !== undefined) {
    const dateFilter: { gte?: Date; lte?: Date } = {};
    if (startDate !== undefined) {
      dateFilter.gte = new Date(startDate);
    }
    if (endDate !== undefined) {
      dateFilter.lte = new Date(endDate);
    }
    conditions.push({ createdAt: dateFilter });
  }

  // Gateway-resource deep-link filter (`/settings/audit-log?targetKind=…
  // &targetId=…`). Both columns live on `AuditLog` post-consolidation —
  // see migration 20260425000000_consolidate_gateway_audit_into_audit_log.
  // targetId is only honored when paired with targetKind so a stray
  // `?targetId=` from a typo'd URL cannot match across kinds.
  if (targetKind) {
    conditions.push({ targetKind: targetKind });
    if (targetId) {
      conditions.push({ targetId: targetId });
    }
  }

  // A look over many projects has no project column: its metadata lists them, and their owners.
  if (lookedInto) {
    conditions.push({
      OR: [
        { metadata: { path: ["projectIds"], array_contains: [lookedInto.projectId] } },
        { metadata: { path: ["ownerUserIds"], array_contains: [lookedInto.ownerUserId] } },
      ],
    });
  }
  return conditions;
}

/**
 * Writes the member's role and moves its role version. With an expected version the update
 * matches only while the version holds, re-read under the row lock, so a role write committed
 * meanwhile refuses this one with `RoleVersionMovedError`, naming the paid change it applied.
 */
async function writeMembershipRole({
  tx,
  input,
  columns,
}: {
  tx: Prisma.TransactionClient;
  input: UpdateMemberRoleInput;
  columns: { fullSeatSince?: Date | null };
}): Promise<{ updatedAt: Date; departmentId: string | null }> {
  const { organizationId, userId, role, expectedRoleVersion } = input;
  // Any role change ends Billing only; the new role is metered (ADR-205).
  const data = {
    role,
    billingOnly: false,
    ...columns,
    roleVersion: { increment: 1 },
    lastRoleChangeId: input.roleChangeId ?? null,
  };
  const where = { userId_organizationId: { userId, organizationId } };
  const select = { updatedAt: true, departmentId: true } as const;
  if (expectedRoleVersion === undefined) {
    return tx.organizationUser.update({ where, data, select });
  }
  // One conditional update: updateMany reads the ids first and drops the version predicate.
  try {
    return await tx.organizationUser.update({
      where: {
        userId_organizationId: { userId, organizationId },
        roleVersion: expectedRoleVersion,
      },
      data,
      select,
    });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2025") {
      throw error;
    }
    const current = await tx.organizationUser.findUnique({
      where,
      select: { lastRoleChangeId: true },
    });
    throw new RoleVersionMovedError(userId, current?.lastRoleChangeId ?? null);
  }
}

/** True when the conditional update matched its row; false when nothing matched (P2025). */
async function admittingUpdate(write: Promise<unknown>): Promise<boolean> {
  try {
    await write;
    return true;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
      return false;
    }
    throw error;
  }
}

export class PrismaOrganizationMembershipRepository implements OrganizationMembershipRepository {
  static create(options: {
    database: PrismaClient;
    /**
     * The grant ledger every membership write states its access on.
     */
    grants: AuthzGrantsService;
    /** Opens the stored S3 endpoint and access key an organization read carries. */
    cipher: OrganizationSettingsCipher;
  }): PrismaOrganizationMembershipRepository {
    return new PrismaOrganizationMembershipRepository(
      options.database,
      options.grants,
      options.cipher,
    );
  }

  private constructor(
    private readonly prisma: PrismaClient,
    private readonly writer: AuthzGrantsService,
    private readonly cipher: OrganizationSettingsCipher,
  ) {}

  #audit: PrismaOrganizationAuditStore | undefined;

  /** Organization's audit outbox, over this repository's own client. */
  private get audit(): PrismaOrganizationAuditStore {
    this.#audit ??= PrismaOrganizationAuditStore.create({ database: this.prisma });
    return this.#audit;
  }

  #seatChanges: PrismaOrganizationSeatChangeStore | undefined;

  /** Organization's seat changes (ADR-002), committed with the write that moved the seat. */
  private get seatChanges(): PrismaOrganizationSeatChangeStore {
    this.#seatChanges ??= PrismaOrganizationSeatChangeStore.create({ database: this.prisma });
    return this.#seatChanges;
  }

  findPersonalTeamsInScopes(params: {
    scopes: { scopeType: RoleBindingScopeType; scopeId: string }[];
  }): Promise<{ name: string }[]> {
    return personalTeamScope.findPersonalTeamsInScopes({
      client: this.prisma,
      scopes: params.scopes,
    });
  }

  findSharedTeamIds({ organizationId }: { organizationId: string }): Promise<string[]> {
    return personalTeamScope.findSharedTeamIds({ client: this.prisma, organizationId });
  }

  async findTeamGrants({
    organizationId,
    userId,
    teamIds,
  }: {
    organizationId: string;
    userId: string;
    teamIds: string[];
  }): Promise<{ scopeId: string; role: TeamUserRole; customRoleId: string | null }[]> {
    return this.prisma.roleBinding.findMany({
      where: {
        organizationId,
        userId,
        scopeType: RoleBindingScopeType.TEAM,
        scopeId: { in: teamIds },
      },
      select: { scopeId: true, role: true, customRoleId: true },
    });
  }

  async findCustomRolePermissions({
    organizationId,
    customRoleIds,
  }: {
    organizationId: string;
    customRoleIds: string[];
  }): Promise<unknown[]> {
    const roles = await this.prisma.customRole.findMany({
      where: { id: { in: customRoleIds }, organizationId },
      select: { permissions: true },
    });

    return roles.map((role) => role.permissions);
  }

  async findUserOrgRoleByTeamId({
    userId,
    teamId,
  }: {
    userId: string;
    teamId: string;
  }): Promise<OrganizationUserRole | null> {
    // The Prisma multitenancy middleware rejects `OrganizationUser`
    // queries that don't pin an `organizationId` in the where clause.
    // Resolve teamId -> organizationId first, then look up the
    // membership directly — keeps the middleware happy without
    // exempting the model.
    const team = await this.prisma.team.findUnique({
      where: { id: teamId },
      select: { organizationId: true },
    });
    if (!team) return null;
    const orgUser = await this.prisma.organizationUser.findFirst({
      where: {
        userId,
        organizationId: team.organizationId,
        disabledAt: null,
      },
      select: { role: true },
    });
    return orgUser?.role ?? null;
  }

  async getOrganizationIntent(
    organizationId: string,
  ): Promise<{ primaryIntent: OrganizationIntent | null }> {
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { primaryIntent: true },
    });
    if (organization === null) throw new OrganizationNotFoundError(organizationId);
    return organization;
  }

  async createAndAssign(input: CreateAndAssignInput): Promise<FounderOrganizationCreated> {
    const created = await this.createFounderBootstrap(input);
    let landed: boolean;

    try {
      // The membership stays disabled while the founder's two grants make
      // their round trip, so committing the organization first exposes no access.
      landed = await landedInTime(() =>
        this.writer.attachBindings({
          organizationId: created.organization.id,
          bindings: [
            { scopeType: RoleBindingScopeType.ORGANIZATION, scopeId: created.organization.id },
            { scopeType: RoleBindingScopeType.TEAM, scopeId: created.team.id },
          ].map((scope) => ({
            bindingId: newAuthzGrantId(),
            principal: { userId: input.userId },
            role: TeamUserRole.ADMIN,
            customRoleId: null,
            ...scope,
            membershipStamp: created.membershipStamp,
            membershipBootstrap: true,
          })),
          caller: { type: "system" },
          actor: ledgerActorFor({
            userId: input.userId,
            fallback: "organizationService",
          }),
          onDuplicate: "skip",
          requireProjection: true,
        }),
      );
      // Slow is not refused: the append is durable and fenced to this membership, so the
      // organization stays and its grants land when a worker takes them (T0-F11).
      if (!landed) {
        logger.warn(
          { organizationId: created.organization.id, userId: input.userId },
          "the founder's grants had not landed yet; kept the organization, they converge",
        );
      }

      // The founder's seat is the new organization's first (ADR-002), taken with the enable.
      await this.prisma.$transaction((transaction) =>
        this.seatChanges.movingMember({
          transaction,
          organizationId: created.organization.id,
          userId: input.userId,
          cause: "organization_created",
          actorUserId: input.userId,
          write: () =>
            transaction.organizationUser.update({
              where: {
                userId_organizationId: {
                  userId: input.userId,
                  organizationId: created.organization.id,
                },
              },
              data: { disabledAt: null },
            }),
        }),
      );
    } catch (error) {
      // A queued append may outlive this request: deleting the committed rows
      // leaves any late projection pointing at an organization never reused.
      await this.deleteProvisionedOrganization(created.organization.id).catch(
        (cleanupError: unknown) => {
          logger.error(
            { organizationId: created.organization.id, userId: input.userId, error: cleanupError },
            "failed to clean up an incomplete founder organization",
          );
        },
      );
      throw error;
    }

    return { organization: created.organization, team: created.team, grantsConfirmed: landed };
  }

  /** The organization, its first team and the founder's membership, held disabled. */
  private async createFounderBootstrap(
    input: CreateAndAssignInput,
  ): Promise<CreateAndAssignResult & { membershipStamp: string }> {
    const pendingDisabledAt = new Date();
    return this.prisma.$transaction(
      async (tx) => {
        const organization = await tx.organization.create({
          data: {
            id: input.orgId,
            name: input.orgName,
            slug: input.orgSlug,
            phoneNumber: input.phoneNumber,
            signupData: input.signUpData as Prisma.InputJsonValue | undefined,
            primaryIntent: input.primaryIntent ?? null,
            pricingModel: input.pricingModel,
            foundedByUserId: input.userId,
          },
        });
        const membership = await tx.organizationUser.create({
          data: {
            userId: input.userId,
            organizationId: organization.id,
            role: "ADMIN",
            disabledAt: pendingDisabledAt,
          },
        });
        const team = await tx.team.create({
          data: {
            id: input.teamId,
            name: input.orgName,
            slug: input.teamSlug,
            organizationId: organization.id,
          },
        });
        return {
          organization: { id: organization.id, name: organization.name },
          team: { id: team.id, slug: team.slug, name: team.name },
          membershipStamp: membership.membershipStamp,
        };
      },
      { maxWait: 10_000, timeout: 30_000 },
    );
  }

  async createForProvisioning(input: CreateForProvisioningInput): Promise<CreateAndAssignResult> {
    return this.prisma.$transaction(async (tx) => {
      // Deterministic answer for the common case; the catch inside
      // `createProvisionedOrganization` still covers the race where two
      // provisioning runs claim one slug.
      const taken = await tx.organization.findUnique({
        where: { slug: input.orgSlug },
        select: { id: true },
      });
      if (taken) {
        throw new OrganizationSlugTakenError(input.orgSlug);
      }

      const organization = await createProvisionedOrganization(tx, input);

      const team = await tx.team.create({
        data: {
          id: input.teamId,
          name: input.orgName,
          slug: input.teamSlug,
          organizationId: organization.id,
        },
      });

      return {
        organization: { id: organization.id, name: organization.name },
        team: { id: team.id, slug: team.slug, name: team.name },
      };
    });
  }

  async createSystemOrFind(
    input: Omit<CreateForProvisioningInput, "pricingModel">,
  ): Promise<{ id: string }> {
    const where = { kind: ORGANIZATION_KIND.SYSTEM };
    const existing = await this.prisma.organization.findFirst({ where, select: { id: true } });
    if (existing) return existing;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const organization = await tx.organization.create({
          data: { id: input.orgId, name: input.orgName, slug: input.orgSlug, ...where },
          select: { id: true },
        });
        await tx.team.create({
          data: {
            id: input.teamId,
            name: input.orgName,
            slug: input.teamSlug,
            organizationId: organization.id,
          },
        });
        return organization;
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
        throw error;
      }
      const winner = await this.prisma.organization.findFirst({ where, select: { id: true } });
      if (!winner) throw error;
      return winner;
    }
  }

  async findAllProvisioningSummaries(): Promise<OrganizationProvisioningSummary[]> {
    const organizations = await this.prisma.organization.findMany({
      where: { kind: { not: ORGANIZATION_KIND.SYSTEM } },
      select: { id: true, name: true, slug: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    });
    return organizations.map((organization) => ({
      ...organization,
      createdAt: fromDate(organization.createdAt),
    }));
  }

  async markSelfHostedCustomer(organizationId: string): Promise<void> {
    await this.prisma.organization.update({
      where: { id: organizationId },
      data: { selfHostedCustomer: true },
    });
  }

  async findSelfHostedCustomers(): Promise<{ organizationId: string; organizationName: string }[]> {
    const rows = await this.prisma.organization.findMany({
      where: { selfHostedCustomer: true },
      select: { id: true, name: true },
      orderBy: { createdAt: "asc" },
    });
    return rows.map((row) => ({ organizationId: row.id, organizationName: row.name }));
  }

  /**
   * The founder is the earliest membership. Founders' later memberships are asked of
   * Organization, since a membership read bounded only by user spans every tenant.
   */
  async findFoundedBetween({
    fromMs,
    toMs,
    followUntilMs,
  }: {
    fromMs: number;
    toMs: number;
    followUntilMs: number;
  }): Promise<OrganizationFounding[]> {
    const organizations = await this.prisma.organization.findMany({
      where: { createdAt: { gte: new Date(fromMs), lte: new Date(toMs) } },
      select: { id: true, createdAt: true },
    });
    if (organizations.length === 0) return [];

    const memberships = await this.prisma.organizationUser.findMany({
      where: { organizationId: { in: organizations.map((row) => row.id) } },
      select: { organizationId: true, userId: true },
      orderBy: { createdAt: "asc" },
    });
    const founderOf = new Map<string, string>();
    for (const membership of memberships) {
      if (!founderOf.has(membership.organizationId)) {
        founderOf.set(membership.organizationId, membership.userId);
      }
    }
    if (founderOf.size === 0) return [];

    const followed = {
      userId: { in: [...new Set(founderOf.values())] },
      createdAt: { gte: new Date(fromMs), lte: new Date(followUntilMs) },
    };
    const joined = await this.prisma.organization.findMany({
      where: { members: { some: followed } },
      select: { id: true, members: { where: followed, select: { userId: true, createdAt: true } } },
    });
    const membershipsOf = new Map<string, { organizationId: string; joinedAtMs: number }[]>();
    for (const organization of joined) {
      for (const member of organization.members) {
        const held = membershipsOf.get(member.userId) ?? [];
        held.push({ organizationId: organization.id, joinedAtMs: member.createdAt.getTime() });
        membershipsOf.set(member.userId, held);
      }
    }

    return organizations.flatMap((organization) => {
      const founderUserId = founderOf.get(organization.id);
      if (!founderUserId) return [];
      return [
        {
          organizationId: organization.id,
          founderUserId,
          foundedAtMs: organization.createdAt.getTime(),
          founderMemberships: membershipsOf.get(founderUserId) ?? [],
        },
      ];
    });
  }

  /** Asked of Organization, as a membership read bounded only by user spans every tenant. */
  async findSignUpMemberships(userId: string): Promise<SignUpMembership[]> {
    const enabled = { userId, disabledAt: null };
    const organizations = await this.prisma.organization.findMany({
      where: { members: { some: enabled } },
      select: {
        id: true,
        name: true,
        signupData: true,
        primaryIntent: true,
        members: { where: enabled, select: { role: true } },
      },
      orderBy: { createdAt: "asc" },
    });
    return organizations.flatMap(({ id, name, signupData, primaryIntent, members }) =>
      members.map(({ role }) => ({
        organizationId: id,
        organizationName: name,
        role,
        signUpData: signupData,
        primaryIntent,
      })),
    );
  }

  async findRepresentatives(
    organizationId: string,
  ): Promise<{ userId: string; organizationName: string }[]> {
    const [organization, membership] = await Promise.all([
      this.prisma.organization.findUnique({
        where: { id: organizationId },
        select: { name: true },
      }),
      this.prisma.organizationUser.findFirst({
        where: { organizationId },
        orderBy: { createdAt: "asc" },
        select: { userId: true },
      }),
    ]);
    if (!organization || !membership) return [];
    return [{ userId: membership.userId, organizationName: organization.name }];
  }

  async deleteProvisionedOrganization(organizationId: string): Promise<void> {
    // Deliberately imperative, and it stays that way: this is a tenant purge, not a grant
    // write. The organization itself is going away, so there is no access left to describe and
    // no stream left to append to — emitting revocations for rows whose aggregate is being
    // deleted would only leave the ledger holding facts about a tenant that no longer exists.
    // Role bindings first: RoleBinding.apiKeyId restricts api-key deletion.
    await this.prisma.$transaction([
      this.prisma.roleBinding.deleteMany({ where: { organizationId } }),
      // The authorization read model. It carries organizationId as a plain column
      // and never a relation - facts derived from the log must not presume the row
      // they describe still exists - so nothing cascades them, and a purge that
      // skipped them would leave a deleted tenant's access rows behind as the only
      // surviving head. Usage before its Grant.
      this.prisma.grantUsage.deleteMany({ where: { organizationId } }),
      this.prisma.grant.deleteMany({ where: { organizationId } }),
      this.prisma.role.deleteMany({ where: { organizationId } }),
      // The migration machinery's own per-tenant rows follow the same rule:
      // plain organizationId columns, no relation, nothing cascades them. A
      // purge that left them behind would keep a deleted tenant enrolled and
      // its migration state answering the next pass.
      this.prisma.systemMigrationTenantState.deleteMany({
        where: { tenantId: organizationId },
      }),
      this.prisma.systemMigrationEnrollment.deleteMany({
        where: { organizationId },
      }),
      this.prisma.apiKey.deleteMany({ where: { organizationId } }),
      this.prisma.promptTag.deleteMany({ where: { organizationId } }),
      this.prisma.teamUser.deleteMany({
        where: { team: { organizationId } },
      }),
      this.prisma.organizationUser.deleteMany({ where: { organizationId } }),
      this.prisma.team.deleteMany({ where: { organizationId } }),
      this.prisma.organization.deleteMany({ where: { id: organizationId } }),
    ]);
  }

  async getProvisioningSummaryById(
    organizationId: string,
  ): Promise<OrganizationProvisioningSummary> {
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { id: true, name: true, slug: true, createdAt: true },
    });
    if (organization === null) throw new OrganizationNotFoundError(organizationId);
    return { ...organization, createdAt: fromDate(organization.createdAt) };
  }

  async findAllForUser(params: {
    userId: string;
    isDemo: boolean;
    demoProjectUserId: string;
    demoProjectId: string;
  }): Promise<FullyLoadedOrganization[]> {
    const { userId, isDemo, demoProjectId } = params;

    const organizations = await this.prisma.organization.findMany({
      where: {
        OR: [
          ...(isDemo
            ? [
                {
                  teams: {
                    some: {
                      archivedAt: null,
                      projects: {
                        some: { id: demoProjectId },
                      },
                    },
                  },
                },
              ]
            : []),
          {
            // A disabled membership must not put the organization back in the
            // user's switcher, or they would see a workspace they cannot act
            // in.
            members: {
              some: {
                userId,
                disabledAt: null,
              },
            },
          },
        ],
      },
      include: {
        members: {
          where: {
            userId,
          },
        },
        teams: {
          where: {
            archivedAt: null,
          },
          include: {
            members: {
              include: {
                assignedRole: true,
              },
            },
            projects: {
              where: {
                archivedAt: null,
                // Hide the internal-governance Project from every UI consumer.
                // It exists only as a routing/tenancy artifact for IngestionSource
                // data; never user-visible. See specs/ai-gateway/governance/
                // architecture-invariants.feature + ui-contract.feature.
                kind: { not: "internal_governance" },
              },
            },
          },
        },
      },
    });
    return organizations.map((record) =>
      this.#openStoredSettings(fullyLoadedOrganizationFromRecord(record)),
    );
  }

  /** The S3 endpoint and access key the organization and its projects store, opened. */
  #openStoredSettings(organization: FullyLoadedOrganization): FullyLoadedOrganization {
    const open = (value: string | null) => (value ? this.cipher.decrypt(value) : value);
    return {
      ...organization,
      s3Endpoint: open(organization.s3Endpoint),
      s3AccessKeyId: open(organization.s3AccessKeyId),
      teams: organization.teams.map((team) => ({
        ...team,
        projects: team.projects.map((project) => ({
          ...project,
          s3Endpoint: open(project.s3Endpoint),
          s3AccessKeyId: open(project.s3AccessKeyId),
        })),
      })),
    };
  }

  async findOrganizationWithMembers(params: {
    organizationId: string;
    userId: string;
    includeDeactivated: boolean;
  }): Promise<OrganizationWithMembersAndTheirTeams | null> {
    const { organizationId, userId, includeDeactivated } = params;

    const organization = await this.prisma.organization.findFirst({
      where: {
        id: organizationId,
        // The caller must hold an active membership to see the organization.
        // The `members` list below is deliberately NOT filtered the same way:
        // an admin has to see who is disabled in order to re-enable them.
        members: {
          some: {
            userId,
            disabledAt: null,
          },
        },
      },
      include: {
        members: {
          ...(!includeDeactivated ? { where: { user: { deactivatedAt: null } } } : {}),
          orderBy: [{ user: { name: "asc" } }, { user: { email: "asc" } }, { userId: "asc" }],
          include: {
            user: {
              include: {
                teamMemberships: {
                  where: { team: { archivedAt: null } },
                  include: {
                    team: true,
                    assignedRole: true,
                  },
                },
              },
            },
          },
        },
      },
    });
    if (organization === null) return null;
    const { members, ...record } = organization;
    return {
      ...organizationFromRecord(record),
      members: members.map(memberWithUserFromRecord),
    };
  }

  async findMemberById(params: {
    organizationId: string;
    userId: string;
    currentUserId: string;
  }): Promise<OrganizationMemberWithUser | null> {
    const { organizationId, userId, currentUserId } = params;

    const currentUserMembership = await this.prisma.organizationUser.findFirst({
      where: {
        organizationId,
        userId: currentUserId,
        disabledAt: null,
      },
    });

    if (!currentUserMembership) {
      return null;
    }

    const member = await this.prisma.organizationUser.findFirst({
      where: {
        organizationId,
        userId,
      },
      include: {
        user: {
          include: {
            teamMemberships: {
              where: { team: { archivedAt: null } },
              include: {
                team: true,
                assignedRole: true,
              },
            },
          },
        },
      },
    });
    return member === null ? null : memberWithUserFromRecord(member);
  }

  async findMemberUserIds({ organizationId }: { organizationId: string }): Promise<string[]> {
    const rows = await this.prisma.organizationUser.findMany({
      where: { organizationId },
      select: { userId: true },
    });
    return rows.map((row) => row.userId);
  }

  async findFounderUserId({ organizationId }: { organizationId: string }): Promise<string | null> {
    const recorded = await this.findRecordedFounder({ organizationId });
    if (recorded !== null) return recorded;
    await this.recordMissingFounders({ organizationIds: [organizationId] });
    return this.findRecordedFounder({ organizationId });
  }

  private async findRecordedFounder({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<string | null> {
    const row = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { foundedByUserId: true },
    });
    return row?.foundedByUserId ?? null;
  }

  async recordMissingFounders({
    organizationIds,
  }: {
    organizationIds: readonly string[];
  }): Promise<number> {
    if (organizationIds.length === 0) return 0;
    const ids = Prisma.join([...organizationIds]);
    // One statement: a founder recorded meanwhile is kept, as the row is re-checked under its lock.
    return this.prisma.$executeRaw`
      ${skipTenantCheck({
        // Organizations are addressed by their own primary keys.
        SKIP_TENANT_CHECK: true,
      })}
      UPDATE "Organization" AS o
         SET "foundedByUserId" = first."userId"
        FROM (
          SELECT DISTINCT ON ("organizationId") "organizationId", "userId"
            FROM "OrganizationUser"
           WHERE "organizationId" IN (${ids})
           ORDER BY "organizationId", "createdAt", "userId"
        ) AS first
       WHERE o."id" = first."organizationId"
         AND o."foundedByUserId" IS NULL
    `;
  }

  async recordFoundersPage({
    afterOrganizationId,
    limit,
    dryRun,
  }: {
    afterOrganizationId: string | null;
    limit: number;
    dryRun: boolean;
  }): Promise<FoundersPage> {
    const page = await this.prisma.organization.findMany({
      where: afterOrganizationId === null ? {} : { id: { gt: afterOrganizationId } },
      select: { id: true, foundedByUserId: true },
      orderBy: { id: "asc" },
      take: limit,
    });
    const missing = page.filter((row) => row.foundedByUserId === null).map((row) => row.id);
    return {
      lastOrganizationId: page.at(-1)?.id ?? null,
      organizations: page.length,
      recorded: dryRun
        ? // As the update does: an organization with no member has nobody to record.
          await this.prisma.organization.count({
            where: { id: { in: missing }, members: { some: {} } },
          })
        : await this.recordMissingFounders({ organizationIds: missing }),
    };
  }

  /** Matched on who accepted, not the address: an address can change afterwards. */
  async findInvitedMemberIds({
    organizationId,
    userIds,
  }: {
    organizationId: string;
    userIds: readonly string[];
  }): Promise<string[]> {
    if (userIds.length === 0) return [];
    const rows = await this.prisma.organizationInvite.findMany({
      where: { organizationId, acceptedByUserId: { in: [...userIds] } },
      select: { acceptedByUserId: true },
    });
    return rows.flatMap((row) => (row.acceptedByUserId === null ? [] : [row.acceptedByUserId]));
  }

  async findActiveMemberUsers(organizationId: string): Promise<User[]> {
    const users = await this.prisma.user.findMany({
      where: {
        deactivatedAt: null,
        orgMemberships: {
          some: {
            organizationId,
            disabledAt: null,
          },
        },
      },
    });
    return users.map(userFromRecord);
  }

  async hasConfirmedActiveMember({ organizationId }: { organizationId: string }): Promise<boolean> {
    const member = await this.prisma.user.findFirst({
      where: {
        deactivatedAt: null,
        emailVerified: true,
        orgMemberships: { some: { organizationId, disabledAt: null } },
      },
      select: { id: true },
    });
    return member !== null;
  }

  async findMemberUsersIncludingDeactivated({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<User[]> {
    const users = await this.prisma.user.findMany({
      where: { orgMemberships: { some: { organizationId } } },
    });
    return users.map(userFromRecord);
  }

  async findMembersWithDepartments({ organizationId }: { organizationId: string }): Promise<
    {
      userId: string;
      departmentId: string | null;
      disabledAt: Instant | null;
      user: { name: string | null; email: string | null };
    }[]
  > {
    const rows = await this.prisma.organizationUser.findMany({
      where: { organizationId },
      select: {
        userId: true,
        departmentId: true,
        disabledAt: true,
        user: { select: { name: true, email: true } },
      },
    });
    return rows.map((row) => ({ ...row, disabledAt: row.disabledAt && fromDate(row.disabledAt) }));
  }

  async assignMemberDepartment(input: {
    organizationId: string;
    userId: string;
    departmentId: string | null;
  }): Promise<boolean> {
    const { organizationId, userId, departmentId } = input;
    const result = await this.prisma.organizationUser.updateMany({
      where: { userId, organizationId },
      data: { departmentId },
    });
    return result.count > 0;
  }

  async findTeamsWithDepartments({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<{ id: string; name: string; departmentId: string | null }[]> {
    return this.prisma.team.findMany({
      where: { organizationId },
      select: { id: true, name: true, departmentId: true },
      orderBy: { name: "asc" },
    });
  }

  async assignTeamDepartment(input: {
    organizationId: string;
    teamId: string;
    departmentId: string | null;
  }): Promise<boolean> {
    const result = await this.prisma.team.updateMany({
      where: { id: input.teamId, organizationId: input.organizationId },
      data: { departmentId: input.departmentId },
    });
    return result.count > 0;
  }

  async findMemberDepartments({
    organizationId,
    userIds,
  }: {
    organizationId: string;
    userIds: readonly string[];
  }): Promise<{ userId: string; departmentId: string | null }[]> {
    return this.prisma.organizationUser.findMany({
      where: { organizationId, userId: { in: [...userIds] } },
      select: { userId: true, departmentId: true },
    });
  }

  async findMemberTeamIds(input: { organizationId: string; userId: string }): Promise<string[]> {
    const memberships = await this.prisma.teamUser.findMany({
      where: { userId: input.userId, team: { organizationId: input.organizationId } },
      select: { teamId: true },
    });
    return memberships.map(({ teamId }) => teamId);
  }

  async getMembership(params: {
    organizationId: string;
    userId: string;
  }): Promise<OrganizationMemberSummary> {
    const { organizationId, userId } = params;
    const membership = await this.prisma.organizationUser.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      select: {
        userId: true,
        organizationId: true,
        role: true,
        disabledAt: true,
        createdAt: true,
        updatedAt: true,
        billingOnly: true,
        user: { select: { id: true, name: true, email: true } },
      },
    });
    if (!membership) throw new MemberNotFoundError(userId);
    return memberSummaryFromRecord(membership);
  }

  async getRoleVersion(params: { organizationId: string; userId: string }): Promise<number> {
    const { organizationId, userId } = params;
    const membership = await this.prisma.organizationUser.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      select: { roleVersion: true },
    });
    if (!membership) throw new MemberNotFoundError(userId);
    return membership.roleVersion;
  }

  async isRoleChangeApplied(params: {
    organizationId: string;
    userId: string;
    changeId: string;
  }): Promise<boolean> {
    const { organizationId, userId, changeId } = params;
    const membership = await this.prisma.organizationUser.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      select: { lastRoleChangeId: true },
    });
    return membership?.lastRoleChangeId === changeId;
  }

  async findActiveAdministratorIds(params: { organizationId: string }): Promise<string[]> {
    const rows = await this.prisma.organizationUser.findMany({
      where: {
        organizationId: params.organizationId,
        role: OrganizationUserRole.ADMIN,
        disabledAt: null,
      },
      select: { userId: true },
    });

    return rows.map((row) => row.userId);
  }

  async listAllMembers(params: {
    organizationId: string;
    includeDisabled: boolean;
    offset: number;
    limit: number;
  }): Promise<{ members: OrganizationMemberSummary[]; totalCount: number }> {
    const { organizationId, includeDisabled, offset, limit } = params;
    const where = {
      organizationId,
      ...(includeDisabled ? {} : { disabledAt: null }),
    };

    const [members, totalCount] = await Promise.all([
      this.prisma.organizationUser.findMany({
        where,
        select: {
          userId: true,
          organizationId: true,
          role: true,
          disabledAt: true,
          createdAt: true,
          updatedAt: true,
          billingOnly: true,
          user: { select: { id: true, name: true, email: true } },
        },
        orderBy: [{ user: { name: "asc" } }, { user: { email: "asc" } }, { userId: "asc" }],
        skip: offset,
        take: limit,
      }),
      this.prisma.organizationUser.count({ where }),
    ]);

    return { members: members.map(memberSummaryFromRecord), totalCount };
  }

  async findMemberTeamBindings(params: {
    organizationId: string;
    userId: string;
  }): Promise<MemberTeamBinding[]> {
    const { organizationId, userId } = params;
    const bindings = await this.prisma.roleBinding.findMany({
      where: {
        organizationId,
        userId,
        scopeType: RoleBindingScopeType.TEAM,
      },
      select: {
        scopeId: true,
        role: true,
        customRoleId: true,
        customRole: { select: { name: true } },
      },
      orderBy: { createdAt: "asc" },
    });
    if (bindings.length === 0) return [];

    const teams = await this.prisma.team.findMany({
      where: {
        id: { in: bindings.map((b) => b.scopeId) },
        organizationId,
      },
      select: { id: true, name: true, isPersonal: true },
    });
    const teamsById = new Map(teams.map((team) => [team.id, team]));

    // A binding whose team is missing from the lookup points outside the
    // organization (or at a deleted team) and carries no manageable access;
    // personal workspaces are not managed from these surfaces at all.
    return bindings.flatMap((binding) => {
      const team = teamsById.get(binding.scopeId);
      if (!team || team.isPersonal) return [];
      return [
        {
          teamId: team.id,
          teamName: team.name,
          role: binding.role,
          customRoleId: binding.customRoleId,
          customRoleName: binding.customRole?.name ?? null,
        },
      ];
    });
  }

  /**
   * One insert carrying its admission intent, so a process that stops before
   * the grant lands still leaves the marker. P2002 HERE is a concurrent
   * callback or a retry; any other constraint is a real failure.
   */
  async readJoinerSeat({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<"MEMBER" | "DEVELOPER"> {
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { joinerRole: true },
    });
    return readJoinerRole(organization?.joinerRole);
  }

  async readDirectorySeat({ organizationId }: { organizationId: string }): Promise<DirectorySeat> {
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { directorySeat: true },
    });
    return readDirectorySeat(organization?.directorySeat);
  }

  async createMembership(input: AdmissionWrite): Promise<OrganizationAdmission> {
    const { organizationId, userId, seat, pending } = input;
    try {
      await this.prisma.$transaction((tx) =>
        writeAdmission({ tx, audit: this.audit, seatChanges: this.seatChanges, input }),
      );
      return { outcome: "created", seat, pending };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        // The row that is there decides, not today's setting: a MEMBER row a
        // concurrent callback made still has its grant to attach.
        const existing = await this.prisma.organizationUser.findUnique({
          where: { userId_organizationId: { userId, organizationId } },
          select: { role: true, disabledAt: true },
        });
        return { outcome: "already-present", ...admittedSeatOf(existing) };
      }
      throw error;
    }
  }

  async findSeatStandings({
    organizationId,
    userId,
  }: {
    organizationId: string;
    userId: string;
  }): Promise<MemberSeatStanding[]> {
    const row = await this.prisma.organizationUser.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      select: {
        role: true,
        disabledAt: true,
        createdAt: true,
        fullSeatSince: true,
        seatPendingSince: true,
        seatPendingLite: true,
        billingOnly: true,
        user: { select: { email: true, name: true } },
      },
    });
    if (!row) return [];
    return [
      {
        role: row.role,
        disabledAt: row.disabledAt ? fromDate(row.disabledAt) : null,
        createdAt: fromDate(row.createdAt),
        fullSeatSince: row.fullSeatSince ? fromDate(row.fullSeatSince) : null,
        seatPendingSince: row.seatPendingSince ? fromDate(row.seatPendingSince) : null,
        seatPendingLite: row.seatPendingLite,
        email: row.user.email,
        name: row.user.name,
        billingOnly: row.billingOnly,
      },
    ];
  }

  async findWaitingMembers({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<WaitingMember[]> {
    const rows = await this.prisma.organizationUser.findMany({
      // Someone held for a Lite Member seat waits for that seat, never a full one.
      where: {
        organizationId,
        disabledAt: { not: null },
        seatPendingSince: { not: null },
        seatPendingLite: false,
      },
      select: {
        userId: true,
        seatPendingSince: true,
        user: { select: { email: true, name: true } },
      },
      orderBy: { seatPendingSince: "asc" },
    });
    return rows.flatMap((row) =>
      row.seatPendingSince
        ? [
            {
              userId: row.userId,
              name: row.user.name,
              email: row.user.email,
              waitingSince: fromDate(row.seatPendingSince),
            },
          ]
        : [],
    );
  }

  async writeSeatHold({ hold }: { hold: SeatHold }): Promise<void> {
    await this.prisma.$transaction((tx) => writeSeatHold({ tx, hold }));
  }

  async takeHeldSeat({
    organizationId,
    userId,
    since,
    holdUserIds,
  }: {
    organizationId: string;
    userId: string;
    since: Instant;
    holdUserIds: readonly string[];
  }): Promise<void> {
    const userIds = [...new Set([userId, ...holdUserIds])];
    await this.prisma.$transaction(async (tx) => {
      await tx.organizationUser.updateMany({
        where: { organizationId, userId },
        data: { fullSeatSince: toDate(since) },
      });
      // A hold another account of theirs kept is taken back with the seat.
      await this.seatChanges.movingHolds({
        transaction: tx,
        organizationId,
        userIds,
        cause: "invitation_accepted",
        actorUserId: null,
        write: () => tx.seatHold.deleteMany({ where: { organizationId, userId: { in: userIds } } }),
      });
    });
  }

  async findMembershipStates({ userId }: { userId: string }): Promise<
    {
      organizationId: string;
      organizationName: string;
      role: OrganizationUserRole;
      disabled: boolean;
    }[]
  > {
    const rows = await this.prisma.organizationUser.findMany({
      where: { userId },
      select: {
        organizationId: true,
        role: true,
        disabledAt: true,
        organization: { select: { name: true } },
      },
    });
    return rows.map((row) => ({
      organizationId: row.organizationId,
      organizationName: row.organization.name,
      role: row.role,
      disabled: row.disabledAt !== null,
    }));
  }

  async countMembershipsForUser({ userId }: { userId: string }): Promise<number> {
    return this.prisma.organizationUser.count({ where: { userId } });
  }

  async deleteMember(input: DeleteMemberInput): Promise<string[]> {
    const { organizationId, userId, actingUserId } = input;
    const actor = ledgerActorFor({
      userId: actingUserId,
      fallback: "organizationService",
    });
    const revokeTheirGrants = () =>
      this.writer.revokeBindingsWhere({
        organizationId,
        where: { userId },
        actor,
        reason: "organization membership removed",
      });

    const member = await this.prisma.organizationUser.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      select: { role: true, disabledAt: true },
    });

    if (!member) {
      // The membership is already gone, which is also what a retry of a removal that
      // died between the two writes below sees. Revoking again is a no-op when the
      // first attempt finished and the repair when it did not, so the retry can
      // still reach grants the seat no longer names — refusing outright left them
      // orphaned, and a re-invite reactivated them.
      await revokeTheirGrants();
      throw new MemberNotFoundError(userId);
    }

    await this.assertRemovalKeepsAnActiveAdmin({ organizationId, member });
    // Read from the members left otherwise, so it is recorded while this one still counts.
    await this.recordMissingFounders({ organizationIds: [organizationId] });

    // The seat goes before the grants, so the revocation's epoch bump is the last
    // write and no check can cache access the removal is about to take away. A
    // crash between the two leaves orphaned grants, which the no-member branch
    // above revokes on retry; a refusal inside the transaction revokes nothing.
    const archivedTeamIds = await this.prisma.$transaction(async (tx) => {
      await this.seatChanges.movingMember({
        transaction: tx,
        organizationId,
        userId,
        cause: "removed",
        actorUserId: actingUserId ?? null,
        // The hold is written with the removal, so its seat replaces theirs without a peak.
        write: async () => {
          await this.deleteMembershipRow({ tx, organizationId, userId });
          if (input.seatHold) await writeSeatHold({ tx, hold: input.seatHold });
        },
      });
      // As main's offboard: a kept group or team row would hand the access back on a rejoin.
      await tx.groupMembership.deleteMany({ where: { userId, group: { organizationId } } });
      await tx.teamUser.deleteMany({ where: { userId, team: { organizationId } } });
      return this.archivePersonalWorkspaces({ tx, organizationId, userId });
    });
    await revokeTheirGrants();
    return archivedTeamIds;
  }

  /**
   * Same guard as disabling or demoting the last admin, and the only irreversible one of the
   * three: an organization with no admin who can sign in can't be recovered from inside the
   * product. Read ahead of the revocation as well as inside the removal transaction.
   */
  private async assertRemovalKeepsAnActiveAdmin({
    organizationId,
    member,
  }: {
    organizationId: string;
    member: { role: OrganizationUserRole; disabledAt: Date | null };
  }): Promise<void> {
    if (!isActiveAdmin(member)) {
      return;
    }
    const activeAdmins = await this.prisma.organizationUser.count({
      where: {
        organizationId,
        role: OrganizationUserRole.ADMIN,
        disabledAt: null,
      },
    });
    if (isLastAdmin({ adminCount: activeAdmins })) {
      throw new CannotRemoveLastAdminError();
    }
  }

  /**
   * The membership delete itself, re-guarded under the transaction: the
   * pre-transaction reads are advisory, this locked read is the authority.
   */
  private async deleteMembershipRow({
    tx,
    organizationId,
    userId,
  }: {
    tx: Prisma.TransactionClient;
    organizationId: string;
    userId: string;
  }): Promise<void> {
    const stillAMember = await tx.organizationUser.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      select: { role: true, disabledAt: true },
    });

    if (!stillAMember) {
      throw new MemberNotFoundError(userId);
    }

    if (isActiveAdmin(stillAMember)) {
      const activeAdmins = await lockActiveAdmins({ tx, organizationId });

      if (isLastAdmin({ adminCount: activeAdmins.length })) {
        throw new CannotRemoveLastAdminError();
      }
    }

    await tx.organizationUser.delete({
      where: {
        userId_organizationId: {
          userId,
          organizationId,
        },
      },
    });
  }

  /**
   * Archives the removed member's personal teams and answers their ids; project archives
   * their personal projects on organization's fact (ruling C).
   */
  private async archivePersonalWorkspaces({
    tx,
    organizationId,
    userId,
  }: {
    tx: Prisma.TransactionClient;
    organizationId: string;
    userId: string;
  }): Promise<string[]> {
    const archivedAt = new Date();
    const personalTeams = await tx.team.findMany({
      where: {
        organizationId,
        ownerUserId: userId,
        isPersonal: true,
        archivedAt: null,
      },
      select: { id: true },
    });
    if (personalTeams.length === 0) return [];

    const personalTeamIds = personalTeams.map((team) => team.id);
    await tx.team.updateMany({
      where: { id: { in: personalTeamIds } },
      data: { archivedAt },
    });
    return personalTeamIds;
  }

  async findUnfinishedSeatAdmissions({
    limit,
  }: {
    limit: number;
  }): Promise<UnfinishedSeatAdmission[]> {
    // Only a row given a full seat has a seat date and an intent; a fresh joiner has no seat date.
    const rows = await this.prisma.$queryRaw`
      ${skipTenantCheck({
        // The hourly seat hold check finishes admissions in every organization.
        SKIP_TENANT_CHECK: true,
      })}
      SELECT "organizationId", "userId", "pendingSsoGrantId" AS "grantId"
      FROM "OrganizationUser"
      WHERE "pendingSsoGrantId" IS NOT NULL
        AND "disabledAt" IS NULL
        AND "fullSeatSince" IS NOT NULL
        AND "role"::text = ${OrganizationUserRole.MEMBER}
      ORDER BY "updatedAt" ASC
      LIMIT ${limit}
    `;
    return unfinishedSeatAdmissionsSchema.parse(rows);
  }

  async admitWaitingMember(input: AdmitWaitingMemberInput): Promise<boolean> {
    const { organizationId, userId, pendingAdmissionId, seat } = input;
    const lite = input.heldFor === "lite";
    return this.prisma.$transaction((tx) =>
      // A held admission's release takes the seat it waited for, its hold's included.
      this.seatChanges.movingMember({
        transaction: tx,
        organizationId,
        userId,
        cause: "enabled",
        actorUserId: input.actorUserId ?? null,
        write: async () => {
          // A role write like any other: it moves the role version, so a paid change asked
          // before it is replaced. One conditional update, so of two admissions one admits.
          const admitted = await admittingUpdate(
            tx.organizationUser.update({
              where: {
                userId_organizationId: { userId, organizationId },
                disabledAt: { not: null },
                seatPendingSince: { not: null },
                seatPendingLite: lite,
              },
              data: {
                role: lite ? OrganizationUserRole.EXTERNAL : OrganizationUserRole.MEMBER,
                billingOnly: false,
                disabledAt: null,
                seatPendingSince: null,
                seatPendingLite: false,
                pendingSsoGrantId: pendingAdmissionId,
                roleVersion: { increment: 1 },
                lastRoleChangeId: null,
              },
              select: { userId: true },
            }),
          );
          if (!admitted) return false;
          const seatColumns = await applySeatTransition({ tx, organizationId, userId, seat });
          if ("fullSeatSince" in seatColumns) {
            await tx.organizationUser.update({
              where: { userId_organizationId: { userId, organizationId } },
              data: seatColumns,
            });
          }
          return true;
        },
      }),
    );
  }

  async setMemberDisabled(input: SetMemberDisabledInput): Promise<void> {
    const { organizationId, userId, disabled } = input;

    await this.prisma.$transaction(async (tx) => {
      const member = await tx.organizationUser.findUnique({
        where: { userId_organizationId: { userId, organizationId } },
        select: { role: true },
      });

      if (!member) {
        throw new MemberNotFoundError(userId);
      }

      if (disabled) await assertDisableKeepsAnAdmin({ tx, organizationId, role: member.role });

      // Disabling gives the seat back (to a hold, if one keeps it); re-enabling takes it.
      await this.seatChanges.movingMember({
        transaction: tx,
        organizationId,
        userId,
        cause: disabled ? "disabled" : "enabled",
        actorUserId: input.actorUserId ?? null,
        write: () =>
          writeMemberDisabled({ tx, organizationId, userId, disabled, seat: input.seat }),
      });
    });
  }

  async updateMemberRole(input: UpdateMemberRoleInput): Promise<UpdateMemberRoleResult> {
    const { organizationId, userId, role, effectiveTeamRoleUpdates } = input;

    // Teams whose only team-scoped admin this seat change corrected away. Not a
    // failure, and not silent either: the caller reports them to whoever made
    // the decision.
    const teamsLeftWithoutAdmin: { id: string; name: string }[] = [];
    // The seat change reads and corrects every scope the seat caps; the
    // corrections are collected here and emitted as commands once the
    // membership transaction has committed.
    const plans: ScopeBindingPlan[] = [];

    // The transaction answers the role and seat the member held before it, kept so a
    // failed correction can put them back (see the compensation below).
    const previous = await this.prisma.$transaction(async (tx) => {
      const currentMember = await tx.organizationUser.findUnique({
        where: {
          userId_organizationId: {
            userId,
            organizationId,
          },
        },
      });

      if (!currentMember) {
        throw new MemberNotFoundError(userId);
      }

      await assertNotDemotingLastAdmin({
        tx,
        organizationId,
        role,
        currentRole: currentMember.role,
      });

      const seatMoves = input.seat !== undefined && input.seat.kind !== "unchanged";
      let written: WrittenMembership | null = null;
      const previousHold = seatMoves
        ? await tx.seatHold.findUnique({
            where: { organizationId_userId: { organizationId, userId } },
          })
        : null;
      const seatColumns = await this.seatChanges.movingMember({
        transaction: tx,
        organizationId,
        userId,
        cause: "role_changed",
        actorUserId: input.currentUserId ?? null,
        write: async () => {
          const columns = await applySeatTransition({
            tx,
            organizationId,
            userId,
            seat: input.seat,
          });
          const row = await writeMembershipRole({ tx, input, columns });
          written = { at: row.updatedAt, departmentId: row.departmentId };
          return columns;
        },
      });

      plans.push(await planOrganizationSeatBinding({ tx, organizationId, userId, role }));

      // Shared teams only, matching what the router resolved before it computed
      // the effective updates. The personal workspace each member gets to
      // themselves has one admin, its owner, so a downgrade that reached it
      // would trip the last-admin guard below and roll this transaction back,
      // taking the organization role change with it.
      const organizationTeamIds = await personalTeamScope.findSharedTeamIds({
        client: tx,
        organizationId,
      });

      const currentMemberships = await tx.roleBinding.findMany({
        where: {
          organizationId,
          userId,
          scopeType: RoleBindingScopeType.TEAM,
          scopeId: { in: organizationTeamIds },
        },
        select: {
          id: true,
          scopeId: true,
          role: true,
          customRoleId: true,
        },
      });
      const currentMembershipByTeamId = new Map(currentMemberships.map((m) => [m.scopeId, m]));

      const dedupedTeamRoleUpdates = new Map(effectiveTeamRoleUpdates.map((u) => [u.teamId, u]));

      for (const [teamId, teamRoleUpdate] of dedupedTeamRoleUpdates.entries()) {
        plans.push(
          ...(await planTeamRoleUpdate({
            tx,
            organizationId,
            userId,
            role,
            teamId,
            teamRoleUpdate,
            currentMembership: currentMembershipByTeamId.get(teamId),
            teamsLeftWithoutAdmin,
          })),
        );
      }

      if (role === OrganizationUserRole.EXTERNAL) {
        plans.push(...(await planLiteProjectCorrections({ tx, organizationId, userId })));
      }

      if (role === OrganizationUserRole.DEVELOPER) {
        plans.push(
          await planDeveloperSeatRevocations({
            tx,
            organizationId,
            userId,
            sharedTeamRows: currentMemberships,
            teamsLeftWithoutAdmin,
          }),
        );
      }

      const finalAdminCount = await tx.organizationUser.count({
        where: {
          organizationId,
          role: OrganizationUserRole.ADMIN,
        },
      });

      if (finalAdminCount === 0) {
        throw new CannotDemoteLastAdminError();
      }

      return {
        role: currentMember.role,
        billingOnly: currentMember.billingOnly,
        written,
        fullSeatSince: currentMember.fullSeatSince,
        hold: previousHold,
        seatColumns,
      };
    });

    // The seat has committed and the grants it caps have not. A ledger append
    // cannot join the transaction above, so the correction is compensated
    // instead of shared with it: if it fails the seat goes back to the role it
    // held, and the caller sees the whole change refused with the member's old
    // access standing rather than an ADMIN binding under a MEMBER seat.
    try {
      await emitScopeBindingPlans({
        writer: this.writer,
        organizationId,
        plans,
        caller: input.caller,
        actor: ledgerActorFor({
          userId: input.currentUserId,
          fallback: "organizationService",
        }),
      });
    } catch (error) {
      await this.restoreRoleAndSeat({
        organizationId,
        userId,
        role,
        previous,
        actorUserId: input.currentUserId ?? null,
      });
      throw error;
    }

    return { teamsLeftWithoutAdmin };
  }

  /**
   * Puts back the role, the Billing-only flag, the seat date and the hold a role change
   * replaced, only while the membership still stands as that change left it, so a later
   * change is never undone.
   */
  private async restoreRoleAndSeat({
    organizationId,
    userId,
    role,
    previous,
    actorUserId,
  }: {
    organizationId: string;
    userId: string;
    role: OrganizationUserRole;
    actorUserId: string | null;
    previous: {
      role: OrganizationUserRole;
      billingOnly: boolean;
      written: WrittenMembership | null;
      fullSeatSince: Date | null;
      hold: Prisma.SeatHoldGetPayload<object> | null;
      seatColumns: { fullSeatSince?: Date | null };
    };
  }): Promise<void> {
    const seatMoved = "fullSeatSince" in previous.seatColumns;
    if (previous.role === role && !previous.billingOnly && !seatMoved) return;
    await this.prisma.$transaction(async (tx) => {
      // The seat and its hold go back with the role, so the changes recorded with them are undone.
      await this.seatChanges.movingMember({
        transaction: tx,
        organizationId,
        userId,
        cause: "role_changed",
        actorUserId,
        write: () =>
          restoreMembershipRow({ tx, organizationId, userId, role, previous, seatMoved }),
      });
    });
  }

  async updateTeamMemberRole(input: UpdateTeamMemberRoleInput): Promise<void> {
    const { teamId, userId, role, customRoleId, currentUserId, caller } = input;
    const planned = await this.prisma.$transaction((tx) =>
      customRoleId
        ? planCustomTeamRole({ tx, teamId, userId, currentUserId, customRoleId })
        : planBuiltInTeamRole({ tx, teamId, userId, currentUserId, role }),
    );

    await emitScopeBindingPlans({
      writer: this.writer,
      organizationId: planned.organizationId,
      plans: [planned.plan],
      caller,
      actor: ledgerActorFor({
        userId: currentUserId,
        fallback: "organizationService",
      }),
    });
  }

  async getAuditLogs(
    filters: AuditLogFilters,
  ): Promise<{ auditLogs: EnrichedAuditLog[]; totalCount: number }> {
    const { organizationId, projectId, pageOffset, pageSize } = filters;

    const orgUserIds = await this.prisma.organizationUser.findMany({
      where: { organizationId },
      select: { userId: true },
    });
    const orgUserIdsList = orgUserIds.map((ou) => ou.userId);

    // Project-level rows are written with `organizationId = NULL`, so they can
    // only be re-anchored through their project. Matching `projectId: { not:
    // null }` anchored them to nothing and returned every organization a member
    // also belongs to — payloads included. The organization's own projects are
    // the fence.
    const orgProjects = await this.prisma.project.findMany({
      where: { team: { organizationId } },
      select: { id: true },
    });
    const orgProjectIds = orgProjects.map((row) => row.id);

    if (projectId && !orgProjectIds.includes(projectId)) {
      return { auditLogs: [], totalCount: 0 };
    }

    const fence = auditLogFence({
      organizationId,
      userIds: orgUserIdsList,
      projectIds: orgProjectIds,
    });
    const where = auditLogWhere({ fence, filters });

    const [totalCount, rows] = await Promise.all([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where,
        skip: pageOffset,
        take: pageSize,
        orderBy: { createdAt: "desc" },
      }),
    ]);

    // userId is nullable post-consolidation (system-actor writes) — filter
    // null out before passing to the Prisma `IN` predicate, which rejects
    // null array members at runtime.
    const actorIds = new Map(
      rows.map((row) => [
        row.id,
        row.actorUserId ??
          auditImpersonationMetadataSchema.safeParse(row.metadata).data?.impersonatorId ??
          null,
      ]),
    );
    const userIds = [
      ...new Set(
        [
          ...rows.map((r) => r.userId),
          ...actorIds.values(),
          ...rows.map(extractAuditRightReceiverId),
        ].filter((id): id is string => !!id),
      ),
    ];
    const projectIds = [
      ...new Set(rows.flatMap((r) => (r.projectId ? [r.projectId] : auditLookProjectIds(r)))),
    ];

    const [users, projects] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, name: true, email: true },
      }),
      this.prisma.project.findMany({
        // A project may have moved to another organization since, and its name is theirs.
        where: { id: { in: projectIds }, team: { organizationId } },
        select: { id: true, name: true },
      }),
    ]);
    const userMap = new Map(users.map((u) => [u.id, u]));
    const projectMap = new Map(projects.map((p) => [p.id, p]));

    const auditLogs: EnrichedAuditLog[] = rows.map((log) => {
      // Gateway-shape rows are emitted under the `gateway.<resource>.<verb>`
      // dotted naming convention; the `gateway.` prefix is the load-bearing
      // discriminator (also documented for SIEM scoping via LIKE 'gateway.%').
      // Presence of targetKind alone is not a safe signal — platform features
      // could in principle add their own target tracking later.
      const isGateway = log.action.startsWith("gateway.");
      return {
        id: log.id,
        createdAt: fromDate(log.createdAt),
        userId: log.userId,
        organizationId: log.organizationId,
        projectId: log.projectId,
        action: log.action,
        payload: isGateway ? (log.after ?? log.before ?? null) : log.args,
        ipAddress: log.ipAddress,
        userAgent: log.userAgent,
        error: log.error,
        args: isGateway ? { before: log.before, after: log.after } : log.args,
        user: log.userId ? (userMap.get(log.userId) ?? null) : null,
        project: log.projectId ? (projectMap.get(log.projectId) ?? null) : null,
        ...auditLookProjects({ row: log, findName: (id) => projectMap.get(id)?.name }),
        source: isGateway ? "gateway" : "platform",
        targetKind: log.targetKind,
        targetId: log.targetId,
        targetName: pickAuditTargetName({
          metadata: log.metadata,
          receiver: userMap.get(extractAuditRightReceiverId(log) ?? ""),
        }),
        before: log.before,
        after: log.after,
        actorUserId: actorIds.get(log.id) ?? null,
        actorUser: userMap.get(actorIds.get(log.id) ?? "") ?? null,
        staffAccess:
          extractAuditStaffAccess({ action: log.action, metadata: log.metadata }) ?? null,
        ...auditOriginOf({
          metadata: log.metadata,
          action: log.action,
          args: log.args,
          userId: log.userId,
        }),
      };
    });

    return { auditLogs, totalCount };
  }
}

type MemberWithUserRecord = Prisma.OrganizationUserGetPayload<{
  include: {
    user: { include: { teamMemberships: { include: { team: true; assignedRole: true } } } };
  };
}>;

function memberWithUserFromRecord({
  user: { teamMemberships, ...user },
  ...member
}: MemberWithUserRecord): OrganizationMemberWithUser {
  return {
    ...organizationUserFromRecord(member),
    user: {
      ...userFromRecord(user),
      teamMemberships: teamMemberships.map(({ team, assignedRole, ...membership }) => ({
        ...teamUserFromRecord(membership),
        team: teamFromRecord(team),
        assignedRole: assignedRole === null ? null : customRoleFromRecord(assignedRole),
      })),
    },
  };
}

type FullyLoadedOrganizationRecord = Prisma.OrganizationGetPayload<{
  include: {
    members: true;
    teams: { include: { members: { include: { assignedRole: true } }; projects: true } };
  };
}>;

function fullyLoadedOrganizationFromRecord({
  members,
  teams,
  ...organization
}: FullyLoadedOrganizationRecord): FullyLoadedOrganization {
  return {
    ...organizationFromRecord(organization),
    members: members.map(organizationUserFromRecord),
    teams: teams.map(({ members: teamMembers, projects, ...team }) => ({
      ...teamFromRecord(team),
      projects: projects.map(projectFromRecord),
      members: teamMembers.map(({ assignedRole, ...teamMember }) => ({
        ...teamUserFromRecord(teamMember),
        assignedRole: assignedRole === null ? null : customRoleFromRecord(assignedRole),
      })),
    })),
  };
}

type MemberSummaryRecord = Omit<
  OrganizationMemberSummary,
  "disabledAt" | "createdAt" | "updatedAt"
> & {
  disabledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

function memberSummaryFromRecord(record: MemberSummaryRecord): OrganizationMemberSummary {
  return {
    ...record,
    disabledAt: record.disabledAt && fromDate(record.disabledAt),
    createdAt: fromDate(record.createdAt),
    updatedAt: fromDate(record.updatedAt),
  };
}

/** The seat an existing row holds, as an admission answers it; a disabled Lite row is pending. */
function admittedSeatOf(
  row: { role: string; disabledAt: Date | null } | null,
): Pick<OrganizationAdmission, "seat" | "pending"> {
  if (row?.role === OrganizationUserRole.DEVELOPER) return { seat: "DEVELOPER", pending: false };
  if (row?.role === OrganizationUserRole.EXTERNAL) {
    return { seat: "EXTERNAL", pending: row.disabledAt !== null };
  }
  return { seat: "MEMBER", pending: false };
}

/** Writes or replaces the person's seat hold inside the membership write it comes from. */
async function writeSeatHold({
  tx,
  hold,
}: {
  tx: Prisma.TransactionClient;
  hold: SeatHold;
}): Promise<void> {
  const { organizationId, userId, seatTakenAt, heldUntil, ...rest } = hold;
  const kept = { ...rest, seatTakenAt: toDate(seatTakenAt), heldUntil: toDate(heldUntil) };
  await tx.seatHold.upsert({
    where: { organizationId_userId: { organizationId, userId } },
    create: { id: generate("seathold").toString(), organizationId, userId, ...kept },
    update: kept,
  });
}

/** The disabled flag and the seat transition it carries, written together. */
async function writeMemberDisabled({
  tx,
  organizationId,
  userId,
  disabled,
  seat,
}: {
  tx: Prisma.TransactionClient;
  organizationId: string;
  userId: string;
  disabled: boolean;
  seat: SeatTransition | undefined;
}): Promise<void> {
  const seatColumns = await applySeatTransition({ tx, organizationId, userId, seat });
  await tx.organizationUser.update({
    where: { userId_organizationId: { userId, organizationId } },
    data: {
      disabledAt: disabled ? new Date() : null,
      // Enabled is admitted: nobody waits on a seat they hold.
      ...(disabled ? {} : { seatPendingSince: null, seatPendingLite: false }),
      ...seatColumns,
    },
  });
}

/** Applies a seat transition and answers the membership columns it sets. */
async function applySeatTransition({
  tx,
  organizationId,
  userId,
  seat,
}: {
  tx: Prisma.TransactionClient;
  organizationId: string;
  userId: string;
  seat: SeatTransition | undefined;
}): Promise<{ fullSeatSince?: Date | null }> {
  if (!seat || seat.kind === "unchanged") return {};
  if (seat.kind === "taken") {
    await tx.seatHold.deleteMany({ where: { organizationId, userId } });
    return { fullSeatSince: toDate(seat.since) };
  }
  if (seat.hold) await writeSeatHold({ tx, hold: seat.hold });
  return { fullSeatSince: null };
}

/** One admission row as `createMembership` writes it. */
type AdmissionWrite = {
  organizationId: string;
  userId: string;
  pendingAdmissionId: string;
  via: DeveloperAdmissionVia;
  seat: "MEMBER" | "DEVELOPER" | "EXTERNAL";
  pending: boolean;
  /** A pending row waits for a Lite Member seat only (admission-seat.ts). */
  waitsForLite?: boolean;
  /** Where a join request was made, for the Developer admission audit row. */
  origin?: "web" | "cli";
  seatTakenAt?: Instant;
  /** The person who admitted them, when one did (an approved join request). */
  actorUserId?: string | null;
};

/** Writes the membership row, takes back a held seat, and audits a Developer admission. */
async function writeAdmission({
  tx,
  audit,
  seatChanges,
  input,
}: {
  tx: Prisma.TransactionClient;
  audit: PrismaOrganizationAuditStore;
  seatChanges: PrismaOrganizationSeatChangeStore;
  input: AdmissionWrite;
}): Promise<void> {
  const { organizationId, userId, seat, pending, seatTakenAt } = input;
  const now = new Date();
  // A held (pending) admission is created disabled, so it takes no seat yet.
  await seatChanges.movingMember({
    transaction: tx,
    organizationId,
    userId,
    cause: "admitted",
    actorUserId: input.actorUserId ?? null,
    write: async () => {
      await tx.organizationUser.create({
        data: {
          userId,
          organizationId,
          role: seat,
          disabledAt: pending ? now : null,
          seatPendingSince: pending ? now : null,
          seatPendingLite: pending && input.waitsForLite === true,
          fullSeatSince: seatTakenAt ? toDate(seatTakenAt) : null,
          pendingSsoGrantId: seat === "DEVELOPER" || pending ? null : input.pendingAdmissionId,
        },
      });
      // A person back within their hold takes the held seat, not a second one.
      if (seatTakenAt) await tx.seatHold.deleteMany({ where: { organizationId, userId } });
    },
  });
  // A Developer gets no grant, so its admission is audited here (ADR-171).
  if (seat !== "DEVELOPER") return;
  await audit.append({
    transaction: tx,
    fact: {
      tenantId: organizationId,
      action: DEVELOPER_ADMISSION_AUDIT_ACTION,
      userId,
      organizationId,
      // The origin says a Developer seat on a Full-seat organisation was
      // the terminal's doing, not a setting somebody changed.
      metadata: {
        seat,
        via: input.via,
        ...(input.origin === undefined ? {} : { origin: input.origin }),
      },
    },
  });
}
