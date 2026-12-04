import { countMemberSeats } from "@langwatch/entitlement-contract";
import type { OrganizationMemberSeats } from "@langwatch/organization-contract";
import {
  INVITE_STATUS,
  OrganizationUserRole,
  type Prisma,
  type PrismaClient,
  RoleBindingScopeType,
} from "@langwatch/prisma-client/generated";
// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { nowInstant, toDate } from "@langwatch/time";
import { z } from "zod";

import type { ScimSeatRepository } from "../scim-seat.repository.ts";

/** Only what this repository needs, named so a caller never names Prisma's own types. */
type PrismaScimSeatDatabase = PrismaClient | Prisma.TransactionClient;

/** An invitation's team assignments as stored; anything else reads as none. */
const teamAssignmentsSchema = z.array(
  z.looseObject({ teamId: z.string(), customRoleId: z.string().optional() }),
);
const permissionsSchema = z.array(z.string());

type Holder = Readonly<{
  role: OrganizationUserRole;
  permissions: string[] | undefined;
  userId?: string;
  email?: string | null;
  /** A Billing-only member or invitation holds no seat (ADR-205). */
  billingOnly?: boolean;
}>;

/** Seat counts over organization's membership and invitation rows, through its shares (PC-SCIM-SEAT). */
export class PrismaScimSeatRepository implements ScimSeatRepository {
  static create(prisma: PrismaScimSeatDatabase): PrismaScimSeatRepository {
    return new PrismaScimSeatRepository(prisma);
  }

  private constructor(private readonly prisma: PrismaScimSeatDatabase) {}

  async countMemberSeats({
    organizationId,
  }: Readonly<{ organizationId: string }>): Promise<OrganizationMemberSeats> {
    const [holders, holds] = await Promise.all([
      this.seatHolders(organizationId),
      // A full seat stays counted until its hold ends (seat-rotation.feature).
      this.prisma.seatHold.findMany({
        where: { organizationId, heldUntil: { gt: toDate(nowInstant()) } },
        select: { userId: true, email: true },
      }),
    ]);
    return countMemberSeats(holders, holds);
  }

  async findLiveHoldUserIds({
    organizationId,
    userId,
  }: Readonly<{ organizationId: string; userId: string }>): Promise<string[]> {
    const holds = await this.prisma.seatHold.findMany({
      where: { organizationId, userId, heldUntil: { gt: toDate(nowInstant()) } },
      select: { userId: true },
    });
    return holds.map((hold) => hold.userId);
  }

  /** Every active membership and live invitation, with the custom-role permissions it carries. */
  private async seatHolders(organizationId: string): Promise<Holder[]> {
    // A disabled membership and a deactivated person hold no access, so they hold no seat
    // (seat-reconciliation.feature).
    const [users, invites] = await Promise.all([
      this.prisma.organizationUser.findMany({
        where: { organizationId, disabledAt: null, user: { deactivatedAt: null } },
        select: { userId: true, role: true, billingOnly: true },
      }),
      this.prisma.organizationInvite.findMany({
        where: {
          organizationId,
          status: INVITE_STATUS.PENDING,
          OR: [{ expiration: { gt: toDate(nowInstant()) } }, { expiration: null }],
        },
        select: { role: true, teamAssignments: true, email: true, billingOnly: true },
      }),
    ]);
    const bindings = await this.externalTeamBindings({
      organizationId,
      userIds: users.filter((u) => u.role === OrganizationUserRole.EXTERNAL).map((u) => u.userId),
    });
    const inviteRoleIds = invites.map((invite) =>
      (teamAssignmentsSchema.safeParse(invite.teamAssignments).data ?? []).map(
        (assignment) => assignment.customRoleId,
      ),
    );
    const rolePermissions = await this.rolePermissions({
      organizationId,
      customRoleIds: [...bindings.map((b) => b.customRoleId), ...inviteRoleIds.flat()],
    });
    const permissionsOf = (customRoleIds: readonly (string | null | undefined)[]) => {
      const merged = customRoleIds.flatMap((id) => (id ? (rolePermissions.get(id) ?? []) : []));
      return merged.length > 0 ? merged : undefined;
    };

    return [
      ...users.map((u) => ({
        role: u.role,
        permissions:
          u.role === OrganizationUserRole.EXTERNAL
            ? permissionsOf(
                bindings.filter((b) => b.userId === u.userId).map((b) => b.customRoleId),
              )
            : undefined,
        userId: u.userId,
        billingOnly: u.billingOnly,
      })),
      ...invites.map((invite, i) => ({
        role: invite.role,
        email: invite.email,
        billingOnly: invite.billingOnly,
        permissions: permissionsOf(inviteRoleIds[i] ?? []),
      })),
    ];
  }

  /**
   * The permissions of the named custom roles, in this organization only. Never every role of
   * the organization: one holding an API key role per key has tens of thousands of them.
   */
  private async rolePermissions({
    organizationId,
    customRoleIds,
  }: Readonly<{
    organizationId: string;
    customRoleIds: readonly (string | null | undefined)[];
  }>): Promise<Map<string, string[]>> {
    const ids = [...new Set(customRoleIds.filter((id): id is string => !!id))];
    if (ids.length === 0) return new Map();
    const roles = await this.prisma.customRole.findMany({
      where: { organizationId, id: { in: ids } },
      select: { id: true, permissions: true },
    });
    return new Map(roles.map((r) => [r.id, permissionsSchema.safeParse(r.permissions).data ?? []]));
  }

  /** The team bindings of these EXTERNAL members, the only ones a custom role classifies. */
  private async externalTeamBindings({
    organizationId,
    userIds,
  }: Readonly<{ organizationId: string; userIds: string[] }>): Promise<
    { userId: string | null; customRoleId: string | null }[]
  > {
    if (userIds.length === 0) return [];
    const teams = await this.prisma.team.findMany({
      where: { organizationId },
      select: { id: true },
    });
    if (teams.length === 0) return [];
    return this.prisma.roleBinding.findMany({
      where: {
        organizationId,
        scopeType: RoleBindingScopeType.TEAM,
        scopeId: { in: teams.map((t) => t.id) },
        userId: { in: userIds },
      },
      select: { userId: true, customRoleId: true },
    });
  }
}
