import {
  classifyMemberType,
  countedSeatHolds,
  countMemberSeats,
  isFullMember,
  type MemberType,
} from "@langwatch/entitlement-contract";
import {
  type OrganizationMemberSeats,
  SeatChangeBusyError,
} from "@langwatch/organization-contract";
import {
  acquireLease,
  LEASE_TTL_MS,
  type LeaseStore,
  RENEW_EVERY_MS,
  withLease,
} from "@langwatch/prisma-client";
import {
  INVITE_STATUS,
  OrganizationUserRole,
  type Prisma,
  type PrismaClient,
  RoleBindingScopeType,
} from "@langwatch/prisma-client/generated";
import { prismaTables } from "@langwatch/prisma-client/ownership";
import { fromDate } from "@langwatch/time";
import { z } from "zod";

import { seatKindOf } from "../../rules/seat-change.rules.ts";
import { suppressedHoldings } from "../../rules/seat-holder.rules.ts";
import {
  type CountedSeatHold,
  type OrganizationSeatHolding,
  OrganizationSeatRepository,
  type SeatLease,
} from "../organization-seat.repository.ts";

/** Only what this repository needs, named so a caller never names Prisma's own types. */
type PrismaOrganizationSeatDatabase = PrismaClient | Prisma.TransactionClient;

/** A lease written inside a caller's transaction would stay invisible until it commits. */
function isRootClient(database: PrismaOrganizationSeatDatabase): database is PrismaClient {
  return "$transaction" in database;
}

/** The organization's seat lease row: taken when free or expired, renewed, then dropped. */
function seatLeaseStore({
  prisma,
  organizationId,
}: {
  prisma: PrismaClient;
  organizationId: string;
}): LeaseStore {
  return {
    acquire: async ({ holder, ttlMs }) => {
      const taken = await prisma.$queryRaw<{ holder: string }[]>`
INSERT INTO "OrganizationSeatLease" ("organizationId", "holder", "expiresAt")
VALUES (${organizationId}, ${holder}, now() + make_interval(secs => ${ttlMs / 1000}))
ON CONFLICT ("organizationId") DO UPDATE
  SET "holder" = EXCLUDED."holder", "expiresAt" = EXCLUDED."expiresAt"
  WHERE "OrganizationSeatLease"."expiresAt" < now()
RETURNING "holder"`;
      return taken.length > 0;
    },
    renew: async ({ holder, ttlMs }) => {
      const renewed = await prisma.$executeRaw`
UPDATE "OrganizationSeatLease" SET "expiresAt" = now() + make_interval(secs => ${ttlMs / 1000})
WHERE "organizationId" = ${organizationId} AND "holder" = ${holder}`;
      return renewed > 0;
    },
    release: async ({ holder }) => {
      await prisma.organizationSeatLease.deleteMany({ where: { organizationId, holder } });
    },
  };
}

/** An invitation's team assignments as stored; anything else reads as none. */
const teamAssignmentsSchema = z.array(
  z.looseObject({
    teamId: z.string(),
    role: z.string().optional(),
    customRoleId: z.string().optional(),
  }),
);
type TeamAssignment = z.infer<typeof teamAssignmentsSchema>[number];

const permissionsSchema = z.array(z.string());

/**
 * Context data needed for member classification.
 * Fetched once and shared between getMemberCount and getMembersLiteCount.
 */
interface MemberClassificationContext {
  users: { userId: string; role: OrganizationUserRole; billingOnly: boolean }[];
  customRoleMap: Map<string, string[]>;
  userPermissionsMap: Map<string, string[]>;
  pendingInvites: {
    id: string;
    expiresAt: number | null;
    role: OrganizationUserRole;
    email: string;
    teamAssignments: TeamAssignment[] | null;
    billingOnly: boolean;
  }[];
}

/**
 * A membership that holds a seat: a disabled membership and a deactivated person hold no access,
 * so they hold no seat; billing for them would be charging for a locked door.
 * See seat-reconciliation.feature.
 */
const SEAT_HOLDING_MEMBER = { disabledAt: null, user: { deactivatedAt: null } } as const;

/** A pending invitation holds its seat until it expires. */
function seatHoldingInvitation(): Prisma.OrganizationInviteWhereInput {
  return {
    status: INVITE_STATUS.PENDING,
    OR: [{ expiration: { gt: new Date() } }, { expiration: null }],
  };
}

/** Seat counts over organization's own membership and invitation rows. */
export class PrismaOrganizationSeatRepository extends OrganizationSeatRepository {
  /** The seat lease is this repository's own row; the counts read membership's. */
  static readonly tables = prismaTables("OrganizationSeatLease");

  static create(prisma: PrismaOrganizationSeatDatabase): PrismaOrganizationSeatRepository {
    return new PrismaOrganizationSeatRepository(prisma);
  }

  private constructor(private readonly prisma: PrismaOrganizationSeatDatabase) {
    super();
  }

  /**
   * Counts full members: ADMIN/MEMBER role, EXTERNAL role with a non-view custom role, or a
   * matching PENDING invite.
   */
  async getMemberCount(organizationId: string): Promise<number> {
    return (await this.countMemberSeats(organizationId)).fullMembers;
  }

  /**
   * Counts Lite Member users: EXTERNAL role with no custom role (or a
   * view-only one), plus PENDING invites meeting the same criteria (not
   * expired, or no expiration).
   */
  async getMembersLiteCount(organizationId: string): Promise<number> {
    return (await this.countMemberSeats(organizationId)).liteMembers;
  }

  /**
   * Counts Developer seats (ADR-171): DEVELOPER users plus live PENDING
   * DEVELOPER invites. Shown on the plan page, never compared to a limit.
   */
  async getMembersDeveloperCount(organizationId: string): Promise<number> {
    return (await this.countMemberSeats(organizationId)).developers;
  }

  /** The organization's lease row, holding no connection while `work` runs (withLease). */
  async withSeatLock<T>({
    organizationId,
    work,
  }: {
    organizationId: string;
    work: (lease: SeatLease) => Promise<T>;
  }): Promise<T> {
    return withLease({
      store: this.leaseStore(organizationId),
      work,
      onBusy: () => new SeatChangeBusyError(),
      onLost: () => new SeatChangeBusyError(),
    });
  }

  async acquireSeatLease({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<{ holder: string; renewEveryMs: number }> {
    const holder = await acquireLease({
      store: this.leaseStore(organizationId),
      onBusy: () => new SeatChangeBusyError(),
    });
    return { holder, renewEveryMs: RENEW_EVERY_MS };
  }

  renewSeatLease({
    organizationId,
    holder,
  }: {
    organizationId: string;
    holder: string;
  }): Promise<boolean> {
    return this.leaseStore(organizationId).renew({ holder, ttlMs: LEASE_TTL_MS });
  }

  releaseSeatLease({
    organizationId,
    holder,
  }: {
    organizationId: string;
    holder: string;
  }): Promise<void> {
    return this.leaseStore(organizationId).release({ holder });
  }

  private leaseStore(organizationId: string): LeaseStore {
    if (!isRootClient(this.prisma)) {
      throw new Error("The seat lease needs the root client, not a transaction");
    }
    return seatLeaseStore({ prisma: this.prisma, organizationId });
  }

  /** Every seat in one read: full, lite and Developer, live invitations included. */
  async countMemberSeats(organizationId: string): Promise<OrganizationMemberSeats> {
    const context = await this.getMemberClassificationContext(organizationId);
    // A full seat stays counted until its hold ends (seat-rotation.feature).
    const holds = await this.prisma.seatHold.findMany({
      where: { organizationId, heldUntil: { gt: new Date() } },
      select: { userId: true, email: true },
    });
    return countMemberSeats(
      [
        ...context.users.map((user) => ({
          role: user.role,
          permissions: context.userPermissionsMap.get(user.userId),
          userId: user.userId,
          billingOnly: user.billingOnly,
        })),
        ...context.pendingInvites.map((invite) => ({
          role: invite.role,
          email: invite.email,
          permissions: this.getInvitePermissions(invite.teamAssignments, context.customRoleMap),
          billingOnly: invite.billingOnly,
        })),
      ],
      holds,
    );
  }

  async findFullSeatHolderIds(organizationId: string): Promise<string[]> {
    const context = await this.getMemberClassificationContext(organizationId);
    return context.users
      .filter((user) => isFullMember(user.role, context.userPermissionsMap.get(user.userId)))
      .map((user) => user.userId);
  }

  /** Every holder classified by the rule the counts above use, so the two cannot disagree. */
  async findSeatHolders(organizationId: string): Promise<OrganizationSeatHolding[]> {
    const context = await this.getMemberClassificationContext(organizationId);
    const members = context.users.map((user) => ({
      userId: user.userId,
      role: user.role,
      permissions: context.userPermissionsMap.get(user.userId),
      billingOnly: user.billingOnly,
    }));
    const invitations = context.pendingInvites.map((invite) => ({
      ...invite,
      permissions: this.getInvitePermissions(invite.teamAssignments, context.customRoleMap),
    }));
    const holds = (
      await this.prisma.seatHold.findMany({
        where: { organizationId, heldUntil: { gt: new Date() } },
        select: { userId: true, email: true, heldUntil: true },
      })
    ).map((hold) => ({ ...hold, expiresAt: fromDate(hold.heldUntil).epochMilliseconds }));
    const isFull = (holder: { role: OrganizationUserRole; permissions: string[] | undefined }) =>
      classifyMemberType(holder.role, holder.permissions) === "FullMember";
    const seatOf = (holder: {
      role: OrganizationUserRole;
      permissions: string[] | undefined;
      billingOnly: boolean;
    }) =>
      seatKindOf(
        classifyMemberType(holder.role, holder.permissions, { billingOnly: holder.billingOnly }),
      );
    return [
      ...countedSeatHolds({ holders: [...members, ...invitations], holds }).map((hold) => ({
        holder: { kind: "hold" as const, userId: hold.userId, expiresAt: hold.expiresAt },
        seat: "full" as const,
      })),
      ...suppressedHoldings({
        holds,
        fullUserIds: new Set(members.filter(isFull).map(({ userId }) => userId)),
        fullInvitations: invitations.filter(isFull),
      }),
      ...members.map((member) => ({
        holder: { kind: "member" as const, userId: member.userId },
        seat: seatOf(member),
      })),
      ...invitations.map((invitation) => ({
        holder: {
          kind: "invitation" as const,
          inviteId: invitation.id,
          expiresAt: invitation.expiresAt,
        },
        seat: seatOf(invitation),
      })),
    ];
  }

  /** One member's seat by the rule the count uses; null when they hold none. */
  async findMemberSeat({
    organizationId,
    userId,
  }: {
    organizationId: string;
    userId: string;
  }): Promise<MemberType | null> {
    const user = await this.prisma.organizationUser.findFirst({
      where: { organizationId, userId, ...SEAT_HOLDING_MEMBER },
      select: { userId: true, role: true, billingOnly: true },
    });
    if (user === null) return null;
    if (user.role !== OrganizationUserRole.EXTERNAL) {
      return classifyMemberType(user.role, undefined);
    }
    const bindings = await this.getExternalTeamBindings(organizationId, [user]);
    const permissions = this.getUserPermissionsMap(
      bindings,
      await this.getCustomRoleMap(
        organizationId,
        bindings.map((binding) => binding.customRoleId),
      ),
    );
    return classifyMemberType(user.role, permissions.get(userId), {
      billingOnly: user.billingOnly,
    });
  }

  /** The person's live hold, unless they hold a full seat again as a member or by invitation. */
  async findCountedHold({
    organizationId,
    userId,
    ignoringInviteId,
  }: {
    organizationId: string;
    userId: string;
    ignoringInviteId?: string;
  }): Promise<CountedSeatHold[]> {
    const hold = await this.prisma.seatHold.findFirst({
      where: { organizationId, userId, heldUntil: { gt: new Date() } },
      select: { email: true, heldUntil: true },
    });
    if (hold === null) return [];
    if ((await this.findMemberSeat({ organizationId, userId })) === "FullMember") return [];
    const invites = hold.email
      ? await this.prisma.organizationInvite.findMany({
          where: {
            organizationId,
            email: { equals: hold.email, mode: "insensitive" },
            ...(ignoringInviteId === undefined ? {} : { id: { not: ignoringInviteId } }),
            ...seatHoldingInvitation(),
          },
          select: { id: true },
        })
      : [];
    for (const invite of invites) {
      const seat = await this.findInvitationSeat({ organizationId, inviteId: invite.id });
      if (seat === "FullMember") return [];
    }
    return [{ userId, heldUntil: fromDate(hold.heldUntil).epochMilliseconds }];
  }

  async findHoldUserIdsByEmail({
    organizationId,
    email,
  }: {
    organizationId: string;
    email: string;
  }): Promise<string[]> {
    const holds = await this.prisma.seatHold.findMany({
      where: {
        organizationId,
        email: { equals: email, mode: "insensitive" },
        heldUntil: { gt: new Date() },
      },
      select: { userId: true },
    });
    return holds.map((hold) => hold.userId);
  }

  /** One invitation's seat by the rule the count uses; null when it holds none. */
  async findInvitationSeat({
    organizationId,
    inviteId,
  }: {
    organizationId: string;
    inviteId: string;
  }): Promise<MemberType | null> {
    const invite = await this.prisma.organizationInvite.findFirst({
      where: { id: inviteId, organizationId, ...seatHoldingInvitation() },
      select: { role: true, teamAssignments: true, billingOnly: true },
    });
    if (invite === null) return null;
    const teamAssignments = teamAssignmentsSchema.safeParse(invite.teamAssignments).data ?? null;
    if (teamAssignments === null || teamAssignments.length === 0) {
      return classifyMemberType(invite.role, undefined, { billingOnly: invite.billingOnly });
    }
    return classifyMemberType(
      invite.role,
      this.getInvitePermissions(
        teamAssignments,
        await this.getCustomRoleMap(
          organizationId,
          teamAssignments.map((assignment) => assignment.customRoleId),
        ),
      ),
    );
  }

  /** Every seat holder with the permissions of only the custom roles they reference. */
  private async getMemberClassificationContext(
    organizationId: string,
  ): Promise<MemberClassificationContext> {
    const users = await this.prisma.organizationUser.findMany({
      where: { organizationId, ...SEAT_HOLDING_MEMBER },
      select: { userId: true, role: true, billingOnly: true },
    });
    const bindings = await this.getExternalTeamBindings(organizationId, users);

    const invites = await this.prisma.organizationInvite.findMany({
      where: { organizationId, ...seatHoldingInvitation() },
      select: {
        id: true,
        expiration: true,
        role: true,
        teamAssignments: true,
        email: true,
        billingOnly: true,
      },
    });
    const pendingInvites = invites.map((i) => ({
      id: i.id,
      expiresAt: i.expiration ? fromDate(i.expiration).epochMilliseconds : null,
      role: i.role,
      email: i.email,
      teamAssignments: teamAssignmentsSchema.safeParse(i.teamAssignments).data ?? null,
      billingOnly: i.billingOnly,
    }));

    const customRoleMap = await this.getCustomRoleMap(organizationId, [
      ...bindings.map((binding) => binding.customRoleId),
      ...pendingInvites.flatMap((invite) =>
        (invite.teamAssignments ?? []).map((assignment) => assignment.customRoleId),
      ),
    ]);

    return {
      users,
      customRoleMap,
      userPermissionsMap: this.getUserPermissionsMap(bindings, customRoleMap),
      pendingInvites,
    };
  }

  /**
   * The permissions of the named custom roles, in this organization only. Never every role of
   * the organization: one holding an API key role per key has tens of thousands of them.
   */
  private async getCustomRoleMap(
    organizationId: string,
    customRoleIds: readonly (string | null | undefined)[],
  ): Promise<Map<string, string[]>> {
    const ids = [...new Set(customRoleIds.filter((id): id is string => !!id))];
    if (ids.length === 0) return new Map();
    const customRoles = await this.prisma.customRole.findMany({
      where: { organizationId, id: { in: ids } },
      select: { id: true, permissions: true },
    });
    return new Map(
      customRoles.map((r) => [r.id, permissionsSchema.safeParse(r.permissions).data ?? []]),
    );
  }

  /** The team bindings of these EXTERNAL members: only theirs a custom role classifies. */
  private async getExternalTeamBindings(
    organizationId: string,
    users: { userId: string; role: OrganizationUserRole }[],
  ): Promise<{ userId: string | null; customRoleId: string | null }[]> {
    const externalUserIds = users
      .filter((u) => u.role === OrganizationUserRole.EXTERNAL)
      .map((u) => u.userId);

    if (externalUserIds.length === 0) {
      return [];
    }

    const teams = await this.prisma.team.findMany({
      where: { organizationId },
      select: { id: true },
    });

    if (teams.length === 0) {
      return [];
    }

    return this.prisma.roleBinding.findMany({
      where: {
        organizationId,
        scopeType: RoleBindingScopeType.TEAM,
        scopeId: { in: teams.map((t) => t.id) },
        userId: { in: externalUserIds },
      },
      select: { userId: true, customRoleId: true },
    });
  }

  /** Each member's permissions, merged from the custom roles their team bindings carry. */
  private getUserPermissionsMap(
    bindings: { userId: string | null; customRoleId: string | null }[],
    customRoleMap: Map<string, string[]>,
  ): Map<string, string[]> {
    const userPermissionsMap = new Map<string, string[]>();
    for (const binding of bindings) {
      if (binding.customRoleId && binding.userId) {
        const permissions = customRoleMap.get(binding.customRoleId);
        if (permissions) {
          const existing = userPermissionsMap.get(binding.userId) ?? [];
          userPermissionsMap.set(binding.userId, [...existing, ...permissions]);
        }
      }
    }

    return userPermissionsMap;
  }

  /**
   * Gets merged permissions from invite team assignments.
   */
  private getInvitePermissions(
    teamAssignments: TeamAssignment[] | null,
    customRoleMap: Map<string, string[]>,
  ): string[] | undefined {
    if (!teamAssignments) {
      return undefined;
    }

    const allPermissions: string[] = [];
    for (const assignment of teamAssignments) {
      if (assignment.customRoleId) {
        const permissions = customRoleMap.get(assignment.customRoleId);
        if (permissions) {
          allPermissions.push(...permissions);
        }
      }
    }

    return allPermissions.length > 0 ? allPermissions : undefined;
  }
}
