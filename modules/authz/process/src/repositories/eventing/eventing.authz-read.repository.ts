// Read repository for cut-over organizations; deliberately independent for parity verification.
import { grantConditionSchema, type ShareableResourceKind } from "@langwatch/authorization";
import type {
  ApiKeyMaking,
  ApiKeyOrigin,
  AuthzPrincipalRef,
  CollectedBinding,
} from "@langwatch/authz-contract";
import { type Instant, fromDate } from "@langwatch/time";

import { clearOwnerOf, type PersonalOwner } from "../../rules/personal-owner.rules.ts";
import {
  AuthzReadRepository,
  type AuthzDatabase,
  type CustomRolePermissionsRow,
  type OrganizationMembership,
  type OrganizationRole,
  type PersonalProjectRow,
  type ProjectOwnershipRow,
  type PersonalTeamRow,
  type SharedReadRow,
  type ShareLinkRow,
} from "../authz-read.repository.ts";
import { RESOURCE_KIND_TO_DB } from "../prisma/prisma.authz-grant.mapper.ts";
import { findReplacedGrantIds, liveGrants, liveRoles } from "./eventing.authz-live-rows.mapper.ts";
import {
  BINDING_SCOPE_TYPES,
  type BindingGrantRow,
  collectBindings,
  type RoleHolderRow,
  rolesExclusiveTo,
  type ShareLinkGrantCandidateRow,
  sharedProjectReadsOf,
  shareLinkRowFrom,
  SYSTEM_API_KEY_ROLE_KIND,
  withApiKeyAncestors,
} from "./eventing.authz-read.mapper.ts";

/** A binding row as the store hands it back: the end moment is a stored Date. */
type StoredBindingGrantRow = Omit<BindingGrantRow, "expiresAt"> & { expiresAt: unknown };

type TeamFacts = {
  organizationId: string;
  isPersonal: boolean;
  ownerUserId: string | null;
  name: string;
};

/** Whom a team's row and its projects' rows name; a shared team's projects name nobody. */
const TEAM_OWNER_SELECT = {
  ownerUserId: true,
  projects: { where: { ownerUserId: { not: null } }, select: { ownerUserId: true } },
} as const;

type StoredTeamOwners = {
  ownerUserId: string | null;
  projects: readonly { ownerUserId: string | null }[];
};

const teamOwnerOf = ({ ownerUserId, projects }: StoredTeamOwners): PersonalOwner =>
  clearOwnerOf({ named: [ownerUserId, ...projects.map((project) => project.ownerUserId)] });

const PERSONAL_PROJECT_SELECT = {
  isPersonal: true,
  ownerUserId: true,
  team: { select: { id: true, organizationId: true, isPersonal: true, ownerUserId: true } },
} as const;

type StoredPersonalProject = {
  isPersonal: boolean;
  ownerUserId: string | null;
  team: { id: string; organizationId: string; isPersonal: boolean; ownerUserId: string | null };
};

export class EventingAuthzReadRepository extends AuthzReadRepository {
  static create(database: AuthzDatabase): EventingAuthzReadRepository {
    return new EventingAuthzReadRepository(database);
  }

  private constructor(private readonly database: AuthzDatabase) {
    super();
  }

  beginPass(): AuthzReadRepository {
    return this;
  }

  // Arrow instance properties, matching the base class's property-typed
  // abstract members (AuthzReadRepository declares them that way for test
  // mocks).
  /** Membership is not a grant: the same query the legacy repository runs. */
  findOrganizationMembership = async ({
    userId,
    organizationId,
  }: {
    userId: string;
    organizationId: string;
  }): Promise<OrganizationMembership | null> => {
    const row = (await this.database.organizationUser.findFirst({
      where: { userId, organizationId },
      select: { role: true, disabledAt: true },
    })) as { role: OrganizationRole; disabledAt: unknown } | null;
    if (!row) return null;
    return { role: row.role, disabled: row.disabledAt !== null };
  };

  /** Organization's own administrator predicate (findActiveAdministratorIds there), read here. */
  findActiveAdministratorIds = async ({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<string[]> => {
    const rows = (await this.database.organizationUser.findMany({
      where: { organizationId, role: "ADMIN", disabledAt: null },
      select: { userId: true },
      orderBy: { userId: "asc" },
    })) as { userId: string }[];
    return rows.map((row) => row.userId);
  };

  findActiveMemberIds = async ({
    organizationId,
    limit,
  }: {
    organizationId: string;
    limit: number;
  }): Promise<string[]> => {
    const rows = (await this.database.organizationUser.findMany({
      where: { organizationId, disabledAt: null },
      select: { userId: true },
      orderBy: { userId: "asc" },
      take: limit,
    })) as { userId: string }[];
    return rows.map((row) => row.userId);
  };

  findUserBindings = async ({
    userId,
    organizationId,
  }: {
    userId: string;
    organizationId: string;
  }): Promise<CollectedBinding[]> => {
    // Current organization membership, not the grant row, is the tenancy
    // boundary: a grant naming a user who has left the organization confers
    // nothing. `Grant` has no relation to `User` by design, so the gate the
    // legacy query expressed as a relation filter is a membership read here.
    if (!(await this.isCurrentMember({ userId, organizationId }))) return [];
    const rows = (await liveGrants(this.database).findMany({
      where: {
        organizationId,
        principalType: "USER",
        principalId: userId,
        scopeType: { in: [...BINDING_SCOPE_TYPES] },
      },
      select: { roleKey: true, scopeType: true, scopeId: true, expiresAt: true, condition: true },
    })) as StoredBindingGrantRow[];
    return collectBindings({ rows: rows.map(withStoredEnd), viaGroupId: () => null });
  };

  findGroupBindings = async ({
    userId,
    organizationId,
  }: {
    userId: string;
    organizationId: string;
  }): Promise<CollectedBinding[]> => {
    // Same two-part gate the legacy group query carries: a GroupMembership row
    // outlives removal from the organization, so the group member must be a
    // CURRENT member, and the group itself must belong to this organization.
    if (!(await this.isCurrentMember({ userId, organizationId }))) return [];
    const memberships = (await this.database.groupMembership.findMany({
      where: { userId, group: { organizationId } },
      select: { groupId: true },
    })) as { groupId: string }[];
    if (memberships.length === 0) return [];
    // One read for every group, not one per group: the grant carries the group
    // it names, which is the `viaGroupId` the collector needs stamped on each
    // binding.
    const rows = (await liveGrants(this.database).findMany({
      where: {
        organizationId,
        principalType: "GROUP",
        principalId: { in: memberships.map((row) => row.groupId) },
        scopeType: { in: [...BINDING_SCOPE_TYPES] },
      },
      select: {
        roleKey: true,
        scopeType: true,
        scopeId: true,
        principalId: true,
        expiresAt: true,
        condition: true,
      },
    })) as (StoredBindingGrantRow & { principalId: string })[];
    return collectBindings({
      rows: rows.map(withStoredEnd),
      viaGroupId: (row) => row.principalId,
    });
  };

  findApiKeyBindings = async ({
    apiKeyId,
    organizationId,
  }: {
    apiKeyId: string;
    organizationId: string;
  }): Promise<CollectedBinding[]> => {
    // No membership gate, for the reason the legacy repository gives: a key has
    // no OrganizationUser row of its own, and its owner's standing enters as
    // the §9 ceiling, computed elsewhere.
    const rows = (await liveGrants(this.database).findMany({
      where: {
        organizationId,
        principalType: "API_KEY",
        principalId: apiKeyId,
        scopeType: { in: [...BINDING_SCOPE_TYPES] },
      },
      select: { roleKey: true, scopeType: true, scopeId: true, expiresAt: true, condition: true },
    })) as StoredBindingGrantRow[];
    return collectBindings({ rows: rows.map(withStoredEnd), viaGroupId: () => null });
  };

  // Role head fenced on organization (poisoned grants) and API key (private roles).
  findCustomRolePermissions = async ({
    organizationId,
    principal,
    customRoleIds,
  }: {
    organizationId: string;
    principal: AuthzPrincipalRef;
    customRoleIds: readonly string[];
  }): Promise<CustomRolePermissionsRow[]> => {
    if (customRoleIds.length === 0) return [];
    const apiKeyId = principal.type === "apiKey" ? principal.id : null;
    const rows = (await liveRoles(this.database).findMany({
      where: {
        id: { in: [...customRoleIds] },
        organizationId,
        // A user, a group, or an anonymous caller may never carry a key's
        // private role at all; an API key may carry its own, checked below.
        ...this.roleKindFence(apiKeyId),
      },
      select: { id: true, permissions: true, kind: true },
    })) as { id: string; permissions: unknown; kind: string }[];
    const systemRoleIds = rows
      .filter((row) => row.kind === SYSTEM_API_KEY_ROLE_KIND)
      .map((row) => row.id);
    if (systemRoleIds.length === 0 || apiKeyId === null) {
      return rows.map(({ id, permissions }) => ({ id, permissions }));
    }
    const exclusive = await this.rolesExclusiveToApiKey({
      organizationId,
      apiKeyId,
      roleIds: systemRoleIds,
    });
    return rows
      .filter((row) => row.kind !== SYSTEM_API_KEY_ROLE_KIND || exclusive.has(row.id))
      .map(({ id, permissions }) => ({ id, permissions }));
  };

  /** Membership again, not a grant: the legacy query, unchanged. */
  findApiKeyOwner = async (apiKeyId: string): Promise<ApiKeyOrigin | null> => {
    const findKey = async (id: string) =>
      (await this.database.apiKey.findUnique({
        where: { id },
        select: {
          userId: true,
          createdByUserId: true,
          lineageApiKeyId: true,
          isSystemManaged: true,
        },
      })) as ApiKeyMaking | null;
    const key = await findKey(apiKeyId);
    return key && withApiKeyAncestors({ key, findKey });
  };

  findApiKeyName = async (apiKeyId: string): Promise<string | null> => {
    const key = (await this.database.apiKey.findUnique({
      where: { id: apiKeyId },
      select: { name: true },
    })) as { name: string } | null;
    return key?.name ?? null;
  };

  findNewestAuditRowAt = async ({
    organizationId,
    ids,
  }: {
    organizationId: string;
    ids: readonly string[];
  }): Promise<Instant | null> => {
    const row = (await this.database.auditLog.findFirst({
      where: { organizationId, id: { in: [...ids] } },
      select: { createdAt: true },
      orderBy: { createdAt: "desc" },
    })) as { createdAt: Date } | null;
    return row && fromDate(row.createdAt);
  };

  // Share links as RESOURCE grants with token possession in WHERE; organizationId optional.
  findShareLinks = async ({
    projectId,
    tokens,
    links,
    organizationId,
  }: {
    projectId: string;
    tokens: readonly string[];
    links: readonly { kind: ShareableResourceKind; id: string }[];
    organizationId?: string;
  }): Promise<ShareLinkRow[]> => {
    if (tokens.length === 0 || links.length === 0) return [];
    const resolvedOrganizationId =
      organizationId ?? (await this.findProjectLineage({ projectId }))?.organizationId;
    if (!resolvedOrganizationId) return [];

    const rows = await this.findResourceGrantCandidates({
      organizationId: resolvedOrganizationId,
      projectId,
      tokens,
      links,
    });
    if (rows.length === 0) return [];

    const viewCounts = await this.findViewCounts({
      organizationId: resolvedOrganizationId,
      grantIds: rows.map((row) => row.id),
    });
    return rows.flatMap((row) => shareLinkRowFrom({ row, viewCounts }));
  };

  /** The RESOURCE grants a share-link check may match: possession (the
   *  presented tokens) AND one of the presented resource links. */
  private async findResourceGrantCandidates({
    organizationId,
    projectId,
    tokens,
    links,
  }: {
    organizationId: string;
    projectId: string;
    tokens: readonly string[];
    links: readonly { kind: ShareableResourceKind; id: string }[];
  }): Promise<ShareLinkGrantCandidateRow[]> {
    return (
      (await liveGrants(this.database).findMany({
        where: {
          organizationId,
          projectId,
          scopeType: "RESOURCE",
          token: { in: [...tokens] },
          OR: links.map((link) => ({
            resourceKind: RESOURCE_KIND_TO_DB[link.kind],
            scopeId: link.id,
          })),
        },
        select: {
          id: true,
          principalType: true,
          resourceKind: true,
          scopeId: true,
          projectId: true,
          expiresAt: true,
          maxViews: true,
          createdByUserId: true,
        },
      })) as (Omit<ShareLinkGrantCandidateRow, "expiresAt"> & { expiresAt: unknown })[]
    ).map((row) => ({ ...row, expiresAt: findStoredInstant(row.expiresAt) }));
  }

  /** The view budget lives on its own table (decision 22); a resource with no
   *  usage row has been viewed zero times. The organization bounds the read:
   *  a grant-id LIST alone is only as tenant-scoped as its weakest entry, so
   *  the tenancy guard refuses it without the organization named. */
  private async findViewCounts({
    organizationId,
    grantIds,
  }: {
    organizationId: string;
    grantIds: readonly string[];
  }): Promise<Map<string, number>> {
    const usages = (await this.database.grantUsage.findMany({
      where: { organizationId, grantId: { in: [...grantIds] } },
      select: { grantId: true, viewCount: true },
    })) as { grantId: string; viewCount: number }[];
    return new Map(usages.map((usage) => [usage.grantId, usage.viewCount]));
  }

  /** Lineage is not a grant. An archived project resolves to nothing (Alex, 2026-10-06, Q153). */
  findProjectLineage = async ({
    projectId,
  }: {
    projectId: string;
  }): Promise<{
    teamId: string;
    organizationId: string;
    kind: string;
    isPersonal: boolean;
    ownerUserId: string | null;
  } | null> => {
    const project = (await this.database.project.findUnique({
      where: { id: projectId, archivedAt: null },
      select: { kind: true, ...PERSONAL_PROJECT_SELECT },
    })) as (StoredPersonalProject & { kind: string }) | null;
    if (!project?.team) return null;
    return {
      teamId: project.team.id,
      organizationId: project.team.organizationId,
      kind: project.kind,
      isPersonal: project.isPersonal || project.team.isPersonal,
      ...clearOwnerOf({ named: [project.ownerUserId, project.team.ownerUserId] }),
    };
  };

  findPersonalProjects = async ({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<PersonalProjectRow[]> => {
    if (projectIds.length === 0) return [];
    const projects = (await this.database.project.findMany({
      where: {
        id: { in: [...new Set(projectIds)] },
        OR: [{ isPersonal: true }, { team: { isPersonal: true } }],
      },
      select: { id: true, ...PERSONAL_PROJECT_SELECT },
    })) as (StoredPersonalProject & { id: string })[];
    return projects.map(({ id, ownerUserId, team }) => ({
      projectId: id,
      teamId: team.id,
      organizationId: team.organizationId,
      ...clearOwnerOf({ named: [ownerUserId, team.ownerUserId] }),
    }));
  };

  findProjectOwnerships = async ({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<ProjectOwnershipRow[]> => {
    if (projectIds.length === 0) return [];
    const projects = (await this.database.project.findMany({
      where: { id: { in: [...new Set(projectIds)] } },
      select: { id: true, ...PERSONAL_PROJECT_SELECT },
    })) as (StoredPersonalProject & { id: string })[];
    return projects.map(({ id, isPersonal, ownerUserId, team }) => ({
      projectId: id,
      teamId: team.id,
      isPersonal: isPersonal || team.isPersonal,
      ...clearOwnerOf({ named: [ownerUserId, team.ownerUserId] }),
    }));
  };

  findPersonalTeams = async ({
    teamIds,
  }: {
    teamIds: readonly string[];
  }): Promise<PersonalTeamRow[]> => {
    if (teamIds.length === 0) return [];
    const teams = (await this.database.team.findMany({
      where: { id: { in: [...new Set(teamIds)] }, isPersonal: true },
      select: { id: true, ...TEAM_OWNER_SELECT },
    })) as (StoredTeamOwners & { id: string })[];
    return teams.map((team) => ({ teamId: team.id, ...teamOwnerOf(team) }));
  };

  findProjectLineages = async ({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<Map<string, { teamId: string; organizationId: string; kind: string }>> => {
    if (projectIds.length === 0) return new Map();
    const projects = (await this.database.project.findMany({
      where: { id: { in: [...new Set(projectIds)] }, archivedAt: null },
      select: { id: true, kind: true, team: { select: { id: true, organizationId: true } } },
    })) as { id: string; kind: string; team: { id: string; organizationId: string } | null }[];
    return new Map(
      projects.flatMap(({ id, kind, team }) =>
        team ? [[id, { teamId: team.id, organizationId: team.organizationId, kind }] as const] : [],
      ),
    );
  };

  findLiveSharedReads = async ({
    organizationId,
    readerProjectId,
  }: {
    organizationId: string;
    readerProjectId: string;
  }): Promise<SharedReadRow[]> => {
    const rows = (await liveGrants(this.database).findMany({
      where: sharedProjectReadsOf({ organizationId, readerProjectId }),
      select: {
        id: true,
        scopeId: true,
        condition: true,
        expiresAt: true,
        replacesGrantId: true,
        createdByUserId: true,
      },
    })) as {
      id: string;
      scopeId: string;
      condition: unknown;
      expiresAt: unknown;
      replacesGrantId: string | null;
      createdByUserId: string | null;
    }[];
    const replaced = await findReplacedGrantIds({
      database: this.database,
      organizationId,
      grantIds: rows.map((row) => row.id),
    });
    return rows.flatMap((row) => {
      if (replaced.has(row.id)) return [];
      const condition = grantConditionSchema.safeParse(row.condition);
      if (!condition.success && row.replacesGrantId === null) return [];
      return [
        {
          grantId: row.id,
          memberProjectId: row.scopeId,
          condition: condition.success ? condition.data : ("unreadable" as const),
          expiresAt: row.expiresAt instanceof Date ? fromDate(row.expiresAt) : null,
          ...(row.replacesGrantId === null ? {} : { replacesGrantId: row.replacesGrantId }),
          ...(row.createdByUserId ? { createdByUserId: row.createdByUserId } : {}),
        },
      ];
    });
  };

  /** Lineage is not a grant: the legacy query, unchanged. */
  findTeamOrganization = async ({ teamId }: { teamId: string }): Promise<TeamFacts | null> => {
    const team = (await this.database.team.findUnique({
      where: { id: teamId },
      select: { organizationId: true, isPersonal: true, name: true, ...TEAM_OWNER_SELECT },
    })) as (Omit<TeamFacts, "ownerUserId"> & StoredTeamOwners) | null;
    if (!team) return null;
    const { organizationId, isPersonal, name } = team;
    return { organizationId, isPersonal, ...teamOwnerOf(team), name };
  };

  private async isCurrentMember({
    userId,
    organizationId,
  }: {
    userId: string;
    organizationId: string;
  }): Promise<boolean> {
    const membership = await this.database.organizationUser.findFirst({
      // `disabledAt: null` is part of the predicate, not a refinement of it: a
      // seat-disabled membership confers no grants, exactly as a removed one
      // does. This is the ledger-head twin of the relation fence the legacy
      // repository puts on each binding query.
      where: { userId, organizationId, disabledAt: null },
      select: { userId: true },
    });
    return membership !== null;
  }

  /** Role ids among `roleIds` this API key alone holds a grant for. */
  private async rolesExclusiveToApiKey({
    organizationId,
    apiKeyId,
    roleIds,
  }: {
    organizationId: string;
    apiKeyId: string;
    roleIds: readonly string[];
  }): Promise<Set<string>> {
    const holders = (await liveGrants(this.database).findMany({
      where: {
        organizationId,
        roleKey: { in: roleIds.map((roleId) => `custom:${roleId}`) },
      },
      select: { roleKey: true, principalType: true, principalId: true },
    })) as RoleHolderRow[];
    return rolesExclusiveTo({ holders, apiKeyId });
  }

  private roleKindFence(apiKeyId: string | null): Record<string, unknown> {
    if (apiKeyId === null) {
      return { kind: { not: SYSTEM_API_KEY_ROLE_KIND } };
    }
    return {};
  }
}

function withStoredEnd<TRow extends StoredBindingGrantRow>(
  row: TRow,
): Omit<TRow, "expiresAt"> & { expiresAt: Instant | null } {
  return { ...row, expiresAt: findStoredInstant(row.expiresAt) };
}

/** A nullable stored timestamp column, as the store hands it back. */
function findStoredInstant(value: unknown): Instant | null {
  return value instanceof Date ? fromDate(value) : null;
}
