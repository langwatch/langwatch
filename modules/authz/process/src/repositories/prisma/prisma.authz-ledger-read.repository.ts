import { grantConditionSchema, OrganizationUserRole } from "@langwatch/authorization";
import {
  type AuthzSharedProjectGrant,
  GRANT_SOURCE_BRAID,
  OffboardIncompleteError,
  PROJECT_READER_ROLE_KEY,
} from "@langwatch/authz-contract";
import { isFullMember } from "@langwatch/entitlement-contract";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { type Instant, fromDate, toDate } from "@langwatch/time";
import { z } from "zod";

import {
  AuthzLedgerReadRepository,
  type LedgerDirectoryGrantRow,
  type LedgerGrantIdentity,
  type LedgerHead,
  type LedgerBraidRow,
  type LedgerRoleDefinition,
  type LedgerStoredGrant,
  type LedgerStoredRole,
} from "../authz-ledger-read.repository.ts";
import type { AuthzReadRepository } from "../authz-read.repository.ts";
import {
  findReplacedGrantIds,
  liveGrants,
  liveRoles,
} from "../eventing/eventing.authz-live-rows.mapper.ts";
import { NOT_A_BRAID, sharedProjectReadsOf } from "../eventing/eventing.authz-read.mapper.ts";
import { EventingAuthzReadRepository } from "../eventing/eventing.authz-read.repository.ts";
import {
  GRANT_ROW_COLUMNS,
  type GrantRowShape,
  grantRowFromStored,
} from "./prisma.authz-grant.mapper.ts";
import type { AuthzGrantFilter } from "./prisma.authz-ledger.mapper.ts";

const braidRowsSchema = z.array(
  z.object({
    id: z.string(),
    principalId: z.string().nullable(),
    scopeId: z.string(),
    condition: z.unknown().optional(),
    expiresAt: z.date().nullable(),
    createdByUserId: z.string().nullable(),
    occurredAt: z.date(),
    revokedAt: z.date().nullable(),
    revokedReason: z.string().nullable(),
    replacesGrantId: z.string().nullable(),
  }),
);

const sharedProjectGrantRowsSchema = z.array(
  z.object({ id: z.string(), scopeId: z.string(), condition: z.unknown().optional() }),
);

/**
 * Membership deletion needs an explicit budget (timeout + maxWait) because
 * prove holds row locks while reading.
 */
const OFFBOARD_MEMBERSHIP_TXN_OPTIONS = {
  timeout: 15_000,
  maxWait: 10_000,
} as const;

const DIRECTORY_GRANT_COLUMNS = {
  id: true,
  principalId: true,
  createdAt: true,
  revokedAt: true,
} as const;

function directoryRow(row: {
  id: string;
  principalId: string | null;
  createdAt: Date;
  revokedAt: Date | null;
}): LedgerDirectoryGrantRow {
  return {
    id: row.id,
    principalId: row.principalId,
    createdAt: fromDate(row.createdAt),
    revokedAt: row.revokedAt ? fromDate(row.revokedAt) : null,
  };
}

/** The ledger's and the grant writer's reads over the live Grant and Role heads. */
export class PrismaAuthzLedgerReadRepository extends AuthzLedgerReadRepository {
  static create({ prisma }: Readonly<{ prisma: PrismaClient }>): PrismaAuthzLedgerReadRepository {
    return new PrismaAuthzLedgerReadRepository(prisma);
  }

  private constructor(private readonly prisma: PrismaClient) {
    super();
  }

  async countLandedGrants({
    organizationId,
    grants,
    occurredSince,
  }: {
    organizationId: string;
    grants: readonly (LedgerGrantIdentity & { id: string })[];
    occurredSince: Instant;
  }): Promise<number> {
    const occurredAt = { gte: toDate(occurredSince) };
    return this.prisma.grant.count({
      where: {
        organizationId,
        revokedAt: null,
        OR: grants.map((grant) => ({ ...grant, occurredAt })),
      },
    } as never);
  }

  async findLiveGrantsByIdentity({
    organizationId,
    identities,
  }: {
    organizationId: string;
    identities: readonly LedgerGrantIdentity[];
  }): Promise<GrantRowShape[]> {
    if (identities.length === 0) return [];
    const rows = await liveGrants(this.prisma).findMany({
      where: { organizationId, OR: [...identities] },
      select: GRANT_ROW_COLUMNS,
    });
    return rows.map((row) => grantRowFromStored(row));
  }

  async findLiveGrant({
    grantId,
    organizationId,
  }: {
    grantId: string;
    organizationId?: string;
  }): Promise<GrantRowShape | null> {
    const stored = await liveGrants(this.prisma).findFirst({
      where: organizationId === undefined ? { id: grantId } : { id: grantId, organizationId },
      select: GRANT_ROW_COLUMNS,
    });
    return stored === null || stored === undefined ? null : grantRowFromStored(stored);
  }

  async findLiveGrantRoleKey({
    grantId,
    organizationId,
  }: {
    grantId: string;
    organizationId: string;
  }): Promise<{ roleKey: string | null } | null> {
    const row = (await liveGrants(this.prisma).findFirst({
      where: { id: grantId, organizationId },
      select: { roleKey: true },
    })) as { roleKey: string | null } | null | undefined;
    return row ?? null;
  }

  async hasLiveGrant({
    grantId,
    organizationId,
    scopeType,
    projectId,
  }: {
    grantId: string;
    organizationId: string;
    scopeType: "RESOURCE" | "PLATFORM";
    projectId?: string;
  }): Promise<boolean> {
    const row = await liveGrants(this.prisma).findFirst({
      where:
        projectId === undefined
          ? { id: grantId, organizationId, scopeType }
          : { id: grantId, organizationId, projectId, scopeType },
      select: { id: true },
    });
    return row !== null && row !== undefined;
  }

  async findLiveSharedProjectGrants({
    organizationId,
    readerProjectId,
  }: {
    organizationId: string;
    readerProjectId: string;
  }): Promise<AuthzSharedProjectGrant[]> {
    const rows = sharedProjectGrantRowsSchema.parse(
      await liveGrants(this.prisma).findMany({
        where: { ...sharedProjectReadsOf({ organizationId, readerProjectId }), ...NOT_A_BRAID },
        select: { id: true, scopeId: true, condition: true },
        orderBy: { scopeId: "asc" },
      }),
    );
    return rows.map((row) => ({
      grantId: row.id,
      memberProjectId: row.scopeId,
      condition: grantConditionSchema.safeParse(row.condition).data ?? null,
    }));
  }

  async findBraids({
    organizationId,
    projectId,
    grantId,
    includeRevoked = false,
  }: {
    organizationId: string;
    projectId?: string;
    grantId?: string;
    includeRevoked?: boolean;
  }): Promise<LedgerBraidRow[]> {
    const where = {
      organizationId,
      source: GRANT_SOURCE_BRAID,
      roleKey: PROJECT_READER_ROLE_KEY,
      scopeType: "PROJECT" as const,
      ...(grantId === undefined ? {} : { id: grantId }),
      ...(projectId === undefined
        ? {}
        : { OR: [{ principalId: projectId }, { scopeId: projectId }] }),
    };
    const select = {
      id: true,
      principalId: true,
      scopeId: true,
      condition: true,
      expiresAt: true,
      createdByUserId: true,
      occurredAt: true,
      revokedAt: true,
      revokedReason: true,
      replacesGrantId: true,
    };
    const rows = braidRowsSchema.parse(
      includeRevoked
        ? await this.prisma.grant.findMany({ where, select, orderBy: { occurredAt: "asc" } })
        : await liveGrants(this.prisma).findMany({ where, select, orderBy: { occurredAt: "asc" } }),
    );
    const replaced = await findReplacedGrantIds({
      database: this.prisma,
      organizationId,
      grantIds: rows.map((row) => row.id),
    });
    return rows.map((row) => ({
      grantId: row.id,
      ownerProjectId: row.scopeId,
      readerProjectId: row.principalId ?? "",
      condition: grantConditionSchema.safeParse(row.condition).data ?? null,
      expiresAt: row.expiresAt ? fromDate(row.expiresAt) : null,
      createdByUserId: row.createdByUserId,
      occurredAt: fromDate(row.occurredAt),
      revokedReason: row.revokedReason,
      isLive: row.revokedAt === null,
      replacesGrantId: row.replacesGrantId,
      isReplaced: replaced.has(row.id),
    }));
  }

  async findLiveGrantIds({ where }: { where: AuthzGrantFilter }): Promise<string[]> {
    const rows = (await liveGrants(this.prisma).findMany({
      where,
      select: { id: true },
    })) as { id: string }[];
    return [...new Set(rows.map((row) => row.id))];
  }

  async findStoredGrantIds({
    organizationId,
    grantIds,
  }: {
    organizationId: string;
    grantIds: readonly string[];
  }): Promise<string[]> {
    if (grantIds.length === 0) return [];
    // Not `liveGrants`: a revoked grant's id is the one a re-mint must reuse.
    const rows = await this.prisma.grant.findMany({
      where: { organizationId, id: { in: [...grantIds] } },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  async findGrantHeads({
    organizationId,
    grantIds,
  }: {
    organizationId: string;
    grantIds: readonly string[];
  }): Promise<(LedgerHead & { roleKey: string | null })[]> {
    if (grantIds.length === 0) return [];
    // Not `liveGrants`: a revoked grant's head says its write landed.
    const rows = await this.prisma.grant.findMany({
      where: { organizationId, id: { in: [...grantIds] } },
      select: { id: true, roleKey: true, occurredAt: true, revokedAt: true },
    });
    return rows.map(({ id, roleKey, occurredAt, revokedAt }) => ({
      id,
      roleKey,
      occurredAt: fromDate(occurredAt),
      isEnded: revokedAt !== null,
    }));
  }

  async findRoleHeads({
    organizationId,
    roleIds,
  }: {
    organizationId: string;
    roleIds: readonly string[];
  }): Promise<(LedgerHead & { kind: string })[]> {
    if (roleIds.length === 0) return [];
    const rows = await this.prisma.role.findMany({
      where: { organizationId, id: { in: [...roleIds] } },
      select: { id: true, kind: true, occurredAt: true, deletedAt: true },
    });
    return rows.map(({ id, kind, occurredAt, deletedAt }) => ({
      id,
      kind,
      occurredAt: fromDate(occurredAt),
      isEnded: deletedAt !== null,
    }));
  }

  async findUnimportedBindingIds({
    organizationId,
    customRoleId,
  }: {
    organizationId: string;
    customRoleId: string;
  }): Promise<string[]> {
    const rows = await this.prisma.roleBinding.findMany({
      where: { organizationId, customRoleId },
      select: { id: true },
    });
    const grantIds = rows.map(({ id }) => id);
    const stored = new Set(await this.findStoredGrantIds({ organizationId, grantIds }));
    return grantIds.filter((id) => !stored.has(id));
  }

  async findStoredGrant({
    grantId,
    organizationId,
  }: {
    grantId: string;
    organizationId: string;
  }): Promise<LedgerStoredGrant | null> {
    return this.prisma.grant.findFirst({
      where: { id: grantId, organizationId },
      select: { principalType: true, principalId: true, roleKey: true, scopeType: true },
    });
  }

  async findStoredRoles({
    roleIds,
    organizationId,
  }: {
    roleIds: readonly string[];
    organizationId: string;
  }): Promise<LedgerStoredRole[]> {
    if (roleIds.length === 0) return [];
    return this.prisma.role.findMany({
      where: { id: { in: [...roleIds] }, organizationId },
      select: { id: true, name: true, permissions: true },
    });
  }

  async findApiKeyName({
    apiKeyId,
    organizationId,
  }: {
    apiKeyId: string;
    organizationId: string;
  }): Promise<string | null> {
    const row = await this.prisma.apiKey.findFirst({
      where: { id: apiKeyId, organizationId },
      select: { name: true },
    });
    return row?.name ?? null;
  }

  async findLiveRole({
    roleId,
    organizationId,
  }: {
    roleId: string;
    organizationId: string;
  }): Promise<LedgerRoleDefinition | null> {
    const row = (await liveRoles(this.prisma).findFirst({
      where: { id: roleId, organizationId },
      select: { name: true, description: true, permissions: true },
    })) as LedgerRoleDefinition | null | undefined;
    return row ?? null;
  }

  async hasLiveRole({
    roleId,
    organizationId,
  }: {
    roleId: string;
    organizationId: string;
  }): Promise<boolean> {
    const row = await liveRoles(this.prisma).findFirst({
      where: { id: roleId, organizationId },
      select: { id: true },
    });
    return row !== null && row !== undefined;
  }

  async findLiveCustomRole({
    roleId,
  }: {
    roleId: string;
  }): Promise<{ organizationId: string; permissions: unknown } | null> {
    const row = (await liveRoles(this.prisma).findFirst({
      where: { id: roleId },
      select: { organizationId: true, permissions: true },
    })) as { organizationId: string; permissions: unknown } | null | undefined;
    return row ?? null;
  }

  async findDirectoryGrantIds({
    organizationId,
    userIds,
  }: {
    organizationId: string;
    userIds: readonly string[];
  }): Promise<string[]> {
    if (userIds.length === 0) return [];
    const rows = await this.prisma.grant.findMany({
      where: {
        organizationId,
        principalType: "USER",
        principalId: { in: [...userIds] },
        scopeType: "ORGANIZATION",
        scopeId: organizationId,
        source: "scim",
        revokedAt: null,
      },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  async findDirectoryGrantHistory({
    organizationId,
    limit,
  }: {
    organizationId: string;
    limit: number;
  }): Promise<{ attached: LedgerDirectoryGrantRow[]; removed: LedgerDirectoryGrantRow[] }> {
    const directory = {
      organizationId,
      principalType: "USER",
      scopeType: "ORGANIZATION",
      scopeId: organizationId,
      source: "scim",
    } as const;
    const [attached, removed] = await Promise.all([
      this.prisma.grant.findMany({
        where: directory,
        select: DIRECTORY_GRANT_COLUMNS,
        orderBy: { createdAt: "desc" },
        take: limit,
      }),
      this.prisma.grant.findMany({
        where: { ...directory, revokedAt: { not: null } },
        select: DIRECTORY_GRANT_COLUMNS,
        orderBy: { revokedAt: "desc" },
        take: limit,
      }),
    ]);
    return { attached: attached.map(directoryRow), removed: removed.map(directoryRow) };
  }

  async findOwnedApiKeys({
    userId,
    organizationId,
  }: {
    userId: string;
    organizationId: string;
  }): Promise<{ id: string; name: string }[]> {
    return this.prisma.apiKey.findMany({
      where: { userId, organizationId, revokedAt: null },
      select: { id: true, name: true },
    });
  }

  async findPersonalTeams({
    userId,
    organizationId,
  }: {
    userId: string;
    organizationId: string;
  }): Promise<{ id: string; name: string }[]> {
    return this.prisma.team.findMany({
      where: { organizationId, isPersonal: true, ownerUserId: userId },
      select: { id: true, name: true },
    });
  }

  async offboardUser({
    userId,
    organizationId,
    revoke,
    prove,
  }: {
    userId: string;
    organizationId: string;
    revoke: (grantIds: string[]) => Promise<void>;
    prove: (reader: AuthzReadRepository) => Promise<void>;
  }): Promise<{
    groupMemberships: number;
    legacyTeamMemberships: number;
    pendingInvites: number;
    organizationMembership: boolean;
    heldFullSeat: boolean;
  }> {
    return this.prisma.$transaction(async (tx) => {
      const heldFullSeat = await heldFullSeatIn({ tx, organizationId, userId });
      // The membership row goes first: its lock serializes the grant snapshot
      // below with a stamped attach, whose projection now fails its stamp check.
      const organizationMembership = await tx.organizationUser.deleteMany({
        where: { userId, organizationId },
      });
      const liveUserGrants = {
        organizationId,
        principalType: "USER",
        principalId: userId,
        revokedAt: null,
      } as const;
      const grantRows = await tx.grant.findMany({ where: liveUserGrants, select: { id: true } });
      await revoke(grantRows.map((row) => row.id));

      // Legacy USER bindings stay only for migration; a departing user's rows
      // would let a later rejoin revive pre-offboard access.
      await tx.roleBinding.deleteMany({ where: { organizationId, userId } });
      const groupMemberships = await tx.groupMembership.deleteMany({
        where: { userId, group: { organizationId } },
      });
      const legacyTeamMemberships = await tx.teamUser.deleteMany({
        where: { userId, team: { organizationId } },
      });
      // Pending invites are keyed by email: read it inside the transaction so
      // the lookup and the delete commit or roll back together.
      const user = await tx.user.findUnique({ where: { id: userId }, select: { email: true } });
      const email = user?.email ?? null;
      const pendingInvites = email
        ? await tx.organizationInvite.deleteMany({
            where: { organizationId, email, status: "PENDING" },
          })
        : { count: 0 };

      // Direct postcondition: the proof below gates on the membership this
      // transaction just deleted, so on its own it would pass vacuously.
      const remainingGrantHeads = await tx.grant.count({ where: liveUserGrants });
      if (remainingGrantHeads > 0) {
        throw new OffboardIncompleteError({ userId, organizationId, remainingGrantHeads });
      }
      await prove(EventingAuthzReadRepository.create(tx));

      return {
        groupMemberships: groupMemberships.count,
        legacyTeamMemberships: legacyTeamMemberships.count,
        pendingInvites: pendingInvites.count,
        organizationMembership: organizationMembership.count > 0,
        heldFullSeat,
      };
    }, OFFBOARD_MEMBERSHIP_TXN_OPTIONS);
  }
}

const permissionsSchema = z.array(z.string());

/**
 * Whether the person holds a FULL seat now, classified as organization's seat count does: an
 * active member's role, and for an external member the custom roles of its team bindings.
 */
async function heldFullSeatIn({
  tx,
  organizationId,
  userId,
}: {
  tx: Pick<PrismaClient, "organizationUser" | "roleBinding" | "customRole">;
  organizationId: string;
  userId: string;
}): Promise<boolean> {
  const membership = await tx.organizationUser.findFirst({
    where: { organizationId, userId, disabledAt: null, user: { deactivatedAt: null } },
    select: { role: true },
  });
  if (!membership) return false;
  if (membership.role !== OrganizationUserRole.EXTERNAL) {
    return isFullMember(membership.role, undefined);
  }
  const bindings = await tx.roleBinding.findMany({
    where: { organizationId, userId, scopeType: "TEAM", customRoleId: { not: null } },
    select: { customRoleId: true },
  });
  const customRoleIds = bindings.flatMap((binding) =>
    binding.customRoleId ? [binding.customRoleId] : [],
  );
  if (customRoleIds.length === 0) return isFullMember(membership.role, undefined);
  const roles = await tx.customRole.findMany({
    where: { organizationId, id: { in: customRoleIds } },
    select: { permissions: true },
  });
  const permissions = roles.flatMap(
    (role) => permissionsSchema.safeParse(role.permissions).data ?? [],
  );
  return isFullMember(membership.role, permissions.length > 0 ? permissions : undefined);
}
