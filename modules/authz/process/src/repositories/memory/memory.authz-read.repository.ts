import { grantConditionSchema, type ShareableResourceKind } from "@langwatch/authorization";
import type {
  ApiKeyMaking,
  ApiKeyOrigin,
  AuthzPrincipalRef,
  CollectedBinding,
} from "@langwatch/authz-contract";
import { type Instant, Temporal } from "@langwatch/time";

import { clearOwnerOf, type PersonalOwner } from "../../rules/personal-owner.rules.ts";
import {
  AuthzReadRepository,
  type CustomRolePermissionsRow,
  type OrganizationMembership,
  type PersonalProjectRow,
  type PersonalTeamRow,
  type ProjectOwnershipRow,
  type SharedReadRow,
  type ShareLinkRow,
} from "../authz-read.repository.ts";
import {
  BINDING_SCOPE_TYPES,
  collectBindings,
  rolesExclusiveTo,
  sharedProjectReadsOf,
  shareLinkRowFrom,
  SYSTEM_API_KEY_ROLE_KIND,
  withApiKeyAncestors,
} from "../eventing/eventing.authz-read.mapper.ts";
import { RESOURCE_KIND_TO_DB } from "../prisma/prisma.authz-grant.mapper.ts";
import type { AuthzMemoryGrantRow, AuthzMemoryStore } from "./authz-memory.store.ts";

/** The decision reads over the memory heads, with the grant-head repository's predicates. */
export class MemoryAuthzReadRepository extends AuthzReadRepository {
  static create(options: { memory: AuthzMemoryStore }): MemoryAuthzReadRepository {
    return new MemoryAuthzReadRepository(options.memory);
  }

  private constructor(private readonly memory: AuthzMemoryStore) {
    super();
  }

  beginPass(): AuthzReadRepository {
    return this;
  }

  // Arrow instance properties, matching the base class's property-typed abstract members.
  findOrganizationMembership = async ({
    userId,
    organizationId,
  }: {
    userId: string;
    organizationId: string;
  }): Promise<OrganizationMembership | null> => {
    const row = this.memory.memberships.get(this.memory.membershipKey(organizationId, userId));
    return row ? { role: row.role, disabled: row.disabled } : null;
  };

  findActiveAdministratorIds = async ({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<string[]> => {
    const prefix = this.memory.membershipKey(organizationId, "");
    return [...this.memory.memberships]
      .filter(([key, row]) => key.startsWith(prefix) && row.role === "ADMIN" && !row.disabled)
      .map(([key]) => key.slice(prefix.length))
      .toSorted();
  };

  findActiveMemberIds = async ({
    organizationId,
    limit,
  }: {
    organizationId: string;
    limit: number;
  }): Promise<string[]> => {
    const prefix = this.memory.membershipKey(organizationId, "");
    return [...this.memory.memberships]
      .filter(([key, row]) => key.startsWith(prefix) && !row.disabled)
      .map(([key]) => key.slice(prefix.length))
      .toSorted()
      .slice(0, limit);
  };

  findUserBindings = async ({
    userId,
    organizationId,
  }: {
    userId: string;
    organizationId: string;
  }): Promise<CollectedBinding[]> => {
    if (!this.isCurrentMember({ userId, organizationId })) return [];
    const rows = this.bindingGrants({ organizationId, principalType: "USER", ids: [userId] });
    return collectBindings({ rows, viaGroupId: () => null });
  };

  findGroupBindings = async ({
    userId,
    organizationId,
  }: {
    userId: string;
    organizationId: string;
  }): Promise<CollectedBinding[]> => {
    if (!this.isCurrentMember({ userId, organizationId })) return [];
    const groupIds = this.memory.groupMemberships
      .filter((row) => row.userId === userId && this.memory.isGroupIn(row.groupId, organizationId))
      .map((row) => row.groupId);
    if (groupIds.length === 0) return [];
    const rows = this.bindingGrants({ organizationId, principalType: "GROUP", ids: groupIds });
    return collectBindings({ rows, viaGroupId: (row) => row.principalId });
  };

  findApiKeyBindings = async ({
    apiKeyId,
    organizationId,
  }: {
    apiKeyId: string;
    organizationId: string;
  }): Promise<CollectedBinding[]> => {
    const rows = this.bindingGrants({ organizationId, principalType: "API_KEY", ids: [apiKeyId] });
    return collectBindings({ rows, viaGroupId: () => null });
  };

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
    const rows = this.memory.roleHeads.filter(
      (row) =>
        row.deletedAt === null &&
        customRoleIds.includes(row.id) &&
        row.organizationId === organizationId &&
        (apiKeyId !== null || row.kind !== SYSTEM_API_KEY_ROLE_KIND),
    );
    const systemRoleIds = rows
      .filter((row) => row.kind === SYSTEM_API_KEY_ROLE_KIND)
      .map((row) => `custom:${row.id}`);
    const exclusive =
      systemRoleIds.length === 0 || apiKeyId === null
        ? new Set<string>()
        : rolesExclusiveTo({
            holders: this.liveGrants().filter(
              (row) =>
                row.organizationId === organizationId &&
                row.roleKey !== null &&
                systemRoleIds.includes(row.roleKey),
            ),
            apiKeyId,
          });
    return rows
      .filter(
        (row) =>
          apiKeyId === null || row.kind !== SYSTEM_API_KEY_ROLE_KIND || exclusive.has(row.id),
      )
      .map(({ id, permissions }) => ({ id, permissions }));
  };

  findApiKeyOwner = async (apiKeyId: string): Promise<ApiKeyOrigin | null> => {
    const findKey = async (id: string): Promise<ApiKeyMaking | null> => {
      const row = this.memory.apiKeys.find((candidate) => candidate.id === id);
      if (!row) return null;
      return {
        userId: row.userId,
        createdByUserId: row.createdByUserId ?? null,
        lineageApiKeyId: row.lineageApiKeyId ?? null,
        isSystemManaged: row.isSystemManaged ?? false,
      };
    };
    const key = await findKey(apiKeyId);
    return key && withApiKeyAncestors({ key, findKey });
  };

  findApiKeyName = async (apiKeyId: string): Promise<string | null> =>
    this.memory.apiKeys.find((candidate) => candidate.id === apiKeyId)?.name ?? null;

  findNewestAuditRowAt = async ({
    organizationId,
    ids,
  }: {
    organizationId: string;
    ids: readonly string[];
  }): Promise<Instant | null> => {
    const [newest] = this.memory.auditLogs
      .filter((row) => row.organizationId === organizationId && ids.includes(row.id))
      .toSorted((a, b) => Temporal.Instant.compare(b.createdAt, a.createdAt));
    return newest?.createdAt ?? null;
  };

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

    const rows = this.liveGrants().filter(
      (row) =>
        row.organizationId === resolvedOrganizationId &&
        row.projectId === projectId &&
        row.scopeType === "RESOURCE" &&
        row.token !== null &&
        tokens.includes(row.token) &&
        links.some(
          (link) => row.resourceKind === RESOURCE_KIND_TO_DB[link.kind] && row.scopeId === link.id,
        ),
    );
    if (rows.length === 0) return [];
    const viewCounts = new Map(
      this.memory.grantUsages
        .filter(
          (usage) =>
            usage.organizationId === resolvedOrganizationId &&
            rows.some((row) => row.id === usage.grantId),
        )
        .map((usage) => [usage.grantId, usage.viewCount]),
    );
    return rows.flatMap((row) => shareLinkRowFrom({ row, viewCounts }));
  };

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
    const lineage = this.lineageOf({ projectId });
    if (!lineage) return null;
    const [personal] = await this.findPersonalProjects({ projectIds: [projectId] });
    return {
      ...lineage,
      isPersonal: personal !== undefined,
      ownerUserId: personal?.ownerUserId ?? null,
    };
  };

  findPersonalProjects = async ({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<PersonalProjectRow[]> =>
    this.memory.projects.flatMap((project) => {
      const team = this.memory.teams.find((row) => row.id === project.teamId);
      if (!team || !projectIds.includes(project.id)) return [];
      if (!project.isPersonal && !team.isPersonal) return [];
      return [
        {
          projectId: project.id,
          teamId: team.id,
          organizationId: team.organizationId,
          ...clearOwnerOf({ named: [project.ownerUserId, team.ownerUserId] }),
        },
      ];
    });

  findProjectOwnerships = async ({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<ProjectOwnershipRow[]> =>
    this.memory.projects.flatMap((project) => {
      const team = this.memory.teams.find((row) => row.id === project.teamId);
      if (!team || !projectIds.includes(project.id)) return [];
      return [
        {
          projectId: project.id,
          teamId: team.id,
          isPersonal: project.isPersonal || team.isPersonal,
          ...clearOwnerOf({ named: [project.ownerUserId, team.ownerUserId] }),
        },
      ];
    });

  findPersonalTeams = async ({
    teamIds,
  }: {
    teamIds: readonly string[];
  }): Promise<PersonalTeamRow[]> =>
    this.memory.teams
      .filter((team) => team.isPersonal && teamIds.includes(team.id))
      .map((team) => ({ teamId: team.id, ...this.teamOwnerOf(team) }));

  private teamOwnerOf({ id, ownerUserId }: { id: string } & PersonalOwner): PersonalOwner {
    const projects = this.memory.projects.filter((project) => project.teamId === id);
    return clearOwnerOf({
      named: [ownerUserId, ...projects.map((project) => project.ownerUserId)],
    });
  }

  findProjectLineages = async ({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<Map<string, { teamId: string; organizationId: string; kind: string }>> => {
    const lineages = new Map<string, { teamId: string; organizationId: string; kind: string }>();
    for (const projectId of new Set(projectIds)) {
      const lineage = this.lineageOf({ projectId });
      if (lineage) lineages.set(projectId, lineage);
    }
    return lineages;
  };

  findLiveSharedReads = async ({
    organizationId,
    readerProjectId,
  }: {
    organizationId: string;
    readerProjectId: string;
  }): Promise<SharedReadRow[]> => {
    const wanted = sharedProjectReadsOf({ organizationId, readerProjectId });
    const replaced = this.memory.replacedGrantIds({ organizationId });
    return this.memory.grants.flatMap((row) => {
      const matches =
        !row.revokedAt &&
        !replaced.has(row.id) &&
        row.organizationId === wanted.organizationId &&
        row.principalType === wanted.principalType &&
        row.principalId === wanted.principalId &&
        row.scopeType === wanted.scopeType &&
        row.roleKey === wanted.roleKey;
      const condition = grantConditionSchema.safeParse(row.condition);
      if (!matches || (!condition.success && !row.replacesGrantId)) return [];
      return [
        {
          grantId: row.id,
          memberProjectId: row.scopeId,
          condition: condition.success ? condition.data : ("unreadable" as const),
          expiresAt: row.expiresAt,
          ...(row.replacesGrantId ? { replacesGrantId: row.replacesGrantId } : {}),
          ...(row.createdByUserId ? { createdByUserId: row.createdByUserId } : {}),
        },
      ];
    });
  };

  findTeamOrganization = async ({
    teamId,
  }: {
    teamId: string;
  }): Promise<{
    organizationId: string;
    isPersonal: boolean;
    ownerUserId: string | null;
    name: string;
  } | null> => {
    const team = this.memory.teams.find((row) => row.id === teamId);
    if (!team) return null;
    const { organizationId, isPersonal, name } = team;
    return { organizationId, isPersonal, ...this.teamOwnerOf(team), name };
  };

  /** A seat-disabled membership confers no grants, exactly as a removed one does. */
  private isCurrentMember({
    userId,
    organizationId,
  }: {
    userId: string;
    organizationId: string;
  }): boolean {
    const membership = this.memory.memberships.get(
      this.memory.membershipKey(organizationId, userId),
    );
    return membership !== undefined && !membership.disabled;
  }

  private liveGrants(): AuthzMemoryGrantRow[] {
    return this.memory.grants.filter((row) => row.revokedAt === null);
  }

  private bindingGrants({
    organizationId,
    principalType,
    ids,
  }: {
    organizationId: string;
    principalType: AuthzMemoryGrantRow["principalType"];
    ids: readonly string[];
  }): (AuthzMemoryGrantRow & { principalId: string })[] {
    return this.liveGrants().filter(
      (row): row is AuthzMemoryGrantRow & { principalId: string } =>
        row.organizationId === organizationId &&
        row.principalType === principalType &&
        row.principalId !== null &&
        ids.includes(row.principalId) &&
        (BINDING_SCOPE_TYPES as readonly string[]).includes(row.scopeType),
    );
  }

  private lineageOf({
    projectId,
  }: {
    projectId: string;
  }): { teamId: string; organizationId: string; kind: string } | null {
    const project = this.memory.projects.find((row) => row.id === projectId && !row.archivedAt);
    const team = this.memory.teams.find((row) => row.id === project?.teamId);
    if (!project || !team) return null;
    return {
      teamId: team.id,
      organizationId: team.organizationId,
      kind: project.kind ?? "application",
    };
  }
}
