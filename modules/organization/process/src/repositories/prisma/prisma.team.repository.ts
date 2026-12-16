import {
  TeamNotFoundError,
  TeamMembershipChangedError,
  TeamSlugConflictError,
  BillingOnlyNoTeamAccessError,
  UserNotInOrganizationError,
  type OrganizationTeam,
  type OrganizationTeamPage,
} from "@langwatch/organization-contract";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";
import { prismaTables } from "@langwatch/prisma-client/ownership";
import { toDate, type Instant } from "@langwatch/time";

import { TeamRepository } from "../team.repository.ts";

/** `change` crosses into the authz ledger while the lock is held. */
const MEMBERSHIP_FENCE_TRANSACTION = { maxWait: 10_000, timeout: 20_000 } as const;

const teamSelect = {
  id: true,
  name: true,
  slug: true,
  organizationId: true,
  isPersonal: true,
  ownerUserId: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export class PrismaTeamRepository extends TeamRepository {
  static readonly tables = prismaTables("Team");

  private constructor(private readonly database: PrismaClient) {
    super();
  }

  static create(database: PrismaClient): PrismaTeamRepository {
    return new PrismaTeamRepository(database);
  }

  async get(input: { teamId: string; organizationId: string }): Promise<OrganizationTeam> {
    const team = await this.database.team.findFirst({
      where: {
        id: input.teamId,
        organizationId: input.organizationId,
        archivedAt: null,
      },
      select: teamSelect,
    });
    if (!team) throw new TeamNotFoundError(input.teamId);
    return team;
  }

  async getById(teamId: string): Promise<OrganizationTeam> {
    const team = await this.database.team.findFirst({
      where: { id: teamId, archivedAt: null },
      select: teamSelect,
    });
    if (!team) throw new TeamNotFoundError(teamId);
    return team;
  }

  async findPersonalTeamOwners(input: {
    organizationId: string;
    teamIds: readonly string[];
  }): Promise<{ teamId: string; ownerUserId: string | null }[]> {
    const teams = await this.database.team.findMany({
      where: {
        id: { in: [...input.teamIds] },
        organizationId: input.organizationId,
        isPersonal: true,
      },
      select: { id: true, ownerUserId: true },
    });
    return teams.map((team) => ({ teamId: team.id, ownerUserId: team.ownerUserId }));
  }

  async findOrganizationId({ teamId }: { teamId: string }): Promise<string | null> {
    const team = await this.database.team.findUnique({
      where: { id: teamId },
      select: { organizationId: true },
    });
    return team?.organizationId ?? null;
  }

  async getBySlug(input: { slug: string; organizationId: string }): Promise<OrganizationTeam> {
    const team = await this.database.team.findFirst({
      where: {
        slug: input.slug,
        organizationId: input.organizationId,
        archivedAt: null,
      },
      select: teamSelect,
    });
    if (!team) throw new TeamNotFoundError(input.slug);
    return team;
  }

  async listPage(input: {
    organizationId: string;
    page: number;
    limit: number;
    personalTeamsOf?: { userId: string | null };
  }): Promise<OrganizationTeamPage> {
    const where: Prisma.TeamWhereInput = {
      organizationId: input.organizationId,
      archivedAt: null,
      ...(input.personalTeamsOf
        ? personalTeamFilter({
            visibleToUserId: input.personalTeamsOf.userId ?? void 0,
            shouldSkipPersonal: input.personalTeamsOf.userId === null,
          })
        : {}),
    };
    const [data, total] = await Promise.all([
      this.database.team.findMany({
        where,
        select: teamSelect,
        skip: (input.page - 1) * input.limit,
        take: input.limit,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      }),
      this.database.team.count({ where }),
    ]);
    return {
      data,
      pagination: { page: input.page, limit: input.limit, total },
    };
  }

  findActive(input: {
    organizationId: string;
    visibleToUserId?: string;
    shouldSkipPersonal?: boolean;
  }): Promise<OrganizationTeam[]> {
    return this.database.team.findMany({
      where: {
        organizationId: input.organizationId,
        archivedAt: null,
        ...personalTeamFilter(input),
      },
      select: teamSelect,
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
  }

  async countActive(input: {
    organizationId: string;
  }): Promise<{ shared: number; personal: number }> {
    const where = { organizationId: input.organizationId, archivedAt: null };
    const [shared, personal] = await Promise.all([
      this.database.team.count({ where: { ...where, isPersonal: false } }),
      this.database.team.count({ where: { ...where, isPersonal: true } }),
    ]);
    return { shared, personal };
  }

  async create(input: {
    teamId: string;
    name: string;
    slug: string;
    organizationId: string;
  }): Promise<OrganizationTeam> {
    try {
      return await this.database.team.create({
        data: {
          id: input.teamId,
          name: input.name,
          slug: input.slug,
          organizationId: input.organizationId,
        },
        select: teamSelect,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new TeamSlugConflictError(input.name);
      }
      throw error;
    }
  }

  async update(input: {
    teamId: string;
    organizationId: string;
    name?: string;
  }): Promise<OrganizationTeam> {
    const result = await this.database.team.updateMany({
      where: {
        id: input.teamId,
        organizationId: input.organizationId,
        archivedAt: null,
      },
      data: input.name === undefined ? {} : { name: input.name },
    });
    if (result.count === 0) throw new TeamNotFoundError(input.teamId);
    return this.get(input);
  }

  async archive(input: { teamId: string; organizationId: string }): Promise<OrganizationTeam> {
    const result = await this.database.team.updateMany({
      where: {
        id: input.teamId,
        organizationId: input.organizationId,
        archivedAt: null,
      },
      data: { archivedAt: new Date() },
    });
    if (result.count === 0) throw new TeamNotFoundError(input.teamId);
    const team = await this.database.team.findFirst({
      where: { id: input.teamId, organizationId: input.organizationId },
      select: teamSelect,
    });
    if (!team) throw new TeamNotFoundError(input.teamId);
    return team;
  }

  // An arrow instance property, matching the base class's property-typed
  // abstract member (TeamRepository declares it that way for test mocks).
  getOrganizationMembers = async (input: {
    userIds: string[];
    organizationId: string;
    activeOnly?: boolean;
    grantingAccess?: boolean;
  }): Promise<string[]> => {
    if (input.userIds.length === 0) return [];
    const memberships = await this.database.organizationUser.findMany({
      where: {
        organizationId: input.organizationId,
        userId: { in: input.userIds },
        ...(input.activeOnly ? { disabledAt: null } : {}),
      },
      select: { userId: true, billingOnly: true },
    });
    const found = new Set(memberships.map(({ userId }) => userId));
    const missing = input.userIds.find((userId) => !found.has(userId));
    if (missing) throw new UserNotInOrganizationError(missing);
    if (input.grantingAccess && memberships.some(({ billingOnly }) => billingOnly)) {
      throw new BillingOnlyNoTeamAccessError();
    }
    return memberships.map(({ userId }) => userId);
  };

  async memberOrganizationIds(input: {
    userId: string;
    organizationIds: string[];
    activeOnly?: boolean;
  }): Promise<string[]> {
    if (input.organizationIds.length === 0) return [];
    const memberships = await this.database.organizationUser.findMany({
      where: {
        userId: input.userId,
        organizationId: { in: input.organizationIds },
        ...(input.activeOnly === false ? {} : { disabledAt: null }),
      },
      select: { organizationId: true },
    });
    const member = new Set(memberships.map(({ organizationId }) => organizationId));
    return input.organizationIds.filter((organizationId) => member.has(organizationId));
  }

  async organizationIdsForMember(input: {
    userId: string;
    activeOnly?: boolean;
  }): Promise<string[]> {
    const memberships = await this.database.organizationUser.findMany({
      where: {
        userId: input.userId,
        ...(input.activeOnly === false ? {} : { disabledAt: null }),
      },
      select: { organizationId: true },
    });
    return memberships.map(({ organizationId }) => organizationId);
  }

  async fenceMembershipChange(input: {
    teamId: string;
    organizationId: string;
    expectedUpdatedAt: Instant;
    name?: string;
    removeLegacyUserId?: string;
    change: () => Promise<void>;
  }): Promise<OrganizationTeam> {
    return this.database.$transaction(async (transaction) => {
      // The row lock is held until `change` has committed its writes, so the
      // next membership change reads bindings only after this one's landed.
      await transaction.$queryRaw`SELECT id FROM "Team" WHERE id = ${input.teamId} AND "organizationId" = ${input.organizationId} FOR UPDATE`;
      const result = await transaction.team.updateMany({
        where: {
          id: input.teamId,
          organizationId: input.organizationId,
          archivedAt: null,
          updatedAt: toDate(input.expectedUpdatedAt),
        },
        data: {
          ...(input.name === undefined ? {} : { name: input.name }),
          updatedAt: new Date(),
        },
      });
      if (result.count === 0) {
        throw new TeamMembershipChangedError(input.teamId);
      }
      if (input.removeLegacyUserId) {
        await transaction.teamUser.deleteMany({
          where: {
            teamId: input.teamId,
            userId: input.removeLegacyUserId,
          },
        });
      }
      const team = await transaction.team.findFirst({
        where: {
          id: input.teamId,
          organizationId: input.organizationId,
          archivedAt: null,
        },
        select: teamSelect,
      });
      if (!team) throw new TeamNotFoundError(input.teamId);
      await input.change();
      return team;
    }, MEMBERSHIP_FENCE_TRANSACTION);
  }
}

/** Which personal teams a read keeps: none, the reader's own, or all of them. */
function personalTeamFilter(input: {
  visibleToUserId?: string;
  shouldSkipPersonal?: boolean;
}): Prisma.TeamWhereInput {
  if (input.shouldSkipPersonal) return { isPersonal: false };
  if (!input.visibleToUserId) return {};
  return {
    OR: [{ isPersonal: false }, { isPersonal: true, ownerUserId: input.visibleToUserId }],
  };
}
