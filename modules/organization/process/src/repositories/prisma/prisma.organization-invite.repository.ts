import type { GrantScopeTier } from "@langwatch/authz-contract";
import {
  InviteNotFoundError,
  OrganizationNotFoundError,
  OrganizationUserRole,
} from "@langwatch/organization-contract";
import type {
  Organization,
  OrganizationInvite,
  OrganizationUser,
  OrganizationOpenInviteRefs,
  PendingInvitationsByEmail,
} from "@langwatch/organization-contract";
import { skipTenantCheck } from "@langwatch/prisma-client";
import type { Prisma, PrismaClient } from "@langwatch/prisma-client/generated";
import { NEVER_LANDED_ON_PROJECT_KINDS } from "@langwatch/project-contract";
import { toDate, type Instant } from "@langwatch/time";

import type { SeatChangeCause } from "../../eventing/seat-peak.events.ts";
import {
  DEVELOPER_ADMISSION_AUDIT_ACTION,
  type DeveloperAdmissionVia,
} from "../../rules/admission-audit.rules.ts";
import {
  OrganizationInviteRepository,
  type InviteWithOrganization,
  type InviteWithOrganizationAndRequester,
  type InviteWithRequester,
  type WriteInviteInput,
} from "../organization-invite.repository.ts";
import { PrismaOrganizationAuditStore } from "./prisma.organization-audit.store.ts";
import { PrismaOrganizationSeatChangeStore } from "./prisma.organization-seat-change.store.ts";
import {
  inviteFromRecord,
  organizationFromRecord,
  organizationUserFromRecord,
} from "./prisma.organization.mapper.ts";
import { PrismaPersonalTeamScopeRepository } from "./prisma.personal-team-scope.repository.ts";

/** A root client, or the transaction-scoped client `$transaction` hands back. */
type InviteClient = PrismaClient | Prisma.TransactionClient;

type InviteOutbox = Readonly<{
  audit: PrismaOrganizationAuditStore;
  seatChanges: PrismaOrganizationSeatChangeStore;
}>;

function toInviteJson(value: unknown): Prisma.InputJsonValue | undefined {
  return value === undefined ? undefined : (value as Prisma.InputJsonValue);
}

/** Private Prisma owner for an organization's invitations and what settles them. */
export class PrismaOrganizationInviteRepository extends OrganizationInviteRepository {
  static create(options: { database: PrismaClient }): PrismaOrganizationInviteRepository {
    return new PrismaOrganizationInviteRepository(options.database, options.database, {
      audit: PrismaOrganizationAuditStore.create({ database: options.database }),
      seatChanges: PrismaOrganizationSeatChangeStore.create({ database: options.database }),
    });
  }

  private constructor(
    private readonly prisma: InviteClient,
    /** Absent on a transaction-scoped instance — only the root can open one. */
    private readonly root: PrismaClient | null,
    /** What a write appends beside itself, in its own transaction. */
    private readonly outbox: InviteOutbox,
  ) {
    super();
  }

  /** A write and the seat change it makes: the caller's transaction, or one opened here. */
  #transact<T>(write: (client: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.root ? this.root.$transaction(write) : write(this.prisma);
  }

  /** An invitation write, with the seat it moves recorded in the same transaction. */
  #movingInvitation<T>({
    organizationId,
    inviteId,
    cause,
    actorUserId,
    write,
  }: {
    organizationId: string;
    inviteId: string;
    cause: SeatChangeCause;
    actorUserId: string | null;
    write: (client: Prisma.TransactionClient) => Promise<T>;
  }): Promise<T> {
    return this.#transact((transaction) =>
      this.outbox.seatChanges.movingInvitation({
        transaction,
        organizationId,
        inviteId,
        cause,
        actorUserId,
        write: () => write(transaction),
      }),
    );
  }

  async withTransaction<T>(
    write: (transaction: OrganizationInviteRepository) => Promise<T>,
    options?: { timeoutMs: number; maxWaitMs: number },
  ): Promise<T> {
    if (!this.root) {
      throw new Error("This orchestration requires a root Prisma client, not a transaction client");
    }

    return this.root.$transaction(
      (client) => write(new PrismaOrganizationInviteRepository(client, null, this.outbox)),
      options ? { timeout: options.timeoutMs, maxWait: options.maxWaitMs } : undefined,
    );
  }

  async hasOpenInviteForEmail({
    email,
    organizationId,
  }: {
    email: string;
    organizationId: string;
  }): Promise<boolean> {
    const invite = await this.prisma.organizationInvite.findFirst({
      where: {
        email: { equals: email.trim(), mode: "insensitive" },
        organizationId,
        status: { in: ["PENDING", "PAYMENT_PENDING"] },
        OR: [{ expiration: { gt: new Date() } }, { expiration: null }],
      },
      select: { id: true },
    });

    return invite !== null;
  }

  async hasPendingInviteForEmail({
    email,
    organizationId,
  }: {
    email: string;
    organizationId: string;
  }): Promise<boolean> {
    const invite = await this.prisma.organizationInvite.findFirst({
      where: {
        email: { equals: email.trim(), mode: "insensitive" },
        organizationId,
        status: "PENDING",
        OR: [{ expiration: { gt: new Date() } }, { expiration: null }],
      },
      select: { id: true },
    });

    return invite !== null;
  }

  async deletePaymentPendingInvitesForEmail({
    email,
    organizationId,
  }: {
    email: string;
    organizationId: string;
  }): Promise<number> {
    const { count } = await this.prisma.organizationInvite.deleteMany({
      where: {
        email: { equals: email.trim(), mode: "insensitive" },
        organizationId,
        status: "PAYMENT_PENDING",
      },
    });

    return count;
  }

  async findMemberEmails({
    organizationId,
    emails,
  }: {
    organizationId: string;
    emails: string[];
  }): Promise<string[]> {
    const members = await this.prisma.organizationUser.findMany({
      where: { organizationId, user: { email: { in: emails, mode: "insensitive" } } },
      select: { user: { select: { email: true } } },
    });

    return members.map((member) => member.user.email ?? "");
  }

  async findTeamIdsInOrganization({
    teamIds,
    organizationId,
  }: {
    teamIds: string[];
    organizationId: string;
  }): Promise<string[]> {
    const teams = await this.prisma.team.findMany({
      where: { id: { in: teamIds }, organizationId },
      select: { id: true },
    });

    return teams.map((team) => team.id);
  }

  async findCustomRolePermissions({
    organizationId,
    customRoleIds,
  }: {
    organizationId: string;
    customRoleIds: string[];
  }): Promise<{ id: string; permissions: unknown }[]> {
    if (customRoleIds.length === 0) return [];
    return this.prisma.customRole.findMany({
      where: { organizationId, id: { in: customRoleIds } },
      select: { id: true, permissions: true },
    });
  }

  async getOrganization({ organizationId }: { organizationId: string }): Promise<Organization> {
    const organization = await this.prisma.organization.findFirst({
      where: { id: organizationId },
    });
    if (organization === null) throw new OrganizationNotFoundError();

    return organizationFromRecord(organization);
  }

  async getOrganizationWithMembers({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<Organization & { members: OrganizationUser[] }> {
    const organization = await this.prisma.organization.findFirst({
      where: { id: organizationId },
      include: { members: true },
    });
    if (organization === null) throw new OrganizationNotFoundError();

    return {
      ...organizationFromRecord(organization),
      members: organization.members.map(organizationUserFromRecord),
    };
  }

  findPersonalTeamsInScopes({
    scopes,
  }: {
    scopes: { scopeType: GrantScopeTier; scopeId: string }[];
  }): Promise<{ name: string }[]> {
    return PrismaPersonalTeamScopeRepository.create().findPersonalTeamsInScopes({
      client: this.prisma,
      scopes,
    });
  }

  /** A pending invitation holds its seat from the moment it is written (ADR-002). */
  async createPendingInvite(input: WriteInviteInput): Promise<OrganizationInvite> {
    const invite = await this.#transact(async (transaction) => {
      const created = await transaction.organizationInvite.create({
        data: {
          email: input.email,
          inviteCode: input.inviteCode,
          expiration: input.expiration && toDate(input.expiration),
          organizationId: input.organizationId,
          teamIds: input.teamIds,
          teamAssignments: toInviteJson(input.teamAssignments),
          role: input.role,
          status: "PENDING",
          requestedBy: input.requestedBy ?? null,
          billingOnly: input.billingOnly ?? false,
        },
      });
      await this.outbox.seatChanges.newInvitation({
        transaction,
        organizationId: input.organizationId,
        inviteId: created.id,
        cause: "invited",
        actorUserId: input.requestedBy ?? null,
      });
      return created;
    });

    return inviteFromRecord(invite);
  }

  async createPaymentPendingInvite(
    input: WriteInviteInput & { subscriptionId: string },
  ): Promise<OrganizationInvite> {
    const invite = await this.prisma.organizationInvite.create({
      data: {
        email: input.email,
        inviteCode: input.inviteCode,
        expiration: input.expiration && toDate(input.expiration),
        organizationId: input.organizationId,
        teamIds: input.teamIds,
        teamAssignments: toInviteJson(input.teamAssignments),
        role: input.role,
        status: "PAYMENT_PENDING",
        requestedBy: input.requestedBy ?? null,
        subscriptionId: input.subscriptionId,
      },
    });

    return inviteFromRecord(invite);
  }

  async findListableInvites({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<InviteWithRequester[]> {
    const invites = await this.prisma.organizationInvite.findMany({
      where: { organizationId, status: { in: ["PENDING", "REVOKED"] } },
      include: { requestedByUser: { select: { id: true, name: true, email: true } } },
      orderBy: { createdAt: "desc" },
    });

    return invites.map(({ requestedByUser, ...invite }) => ({
      ...inviteFromRecord(invite),
      requestedByUser,
    }));
  }

  async findAllInvites({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<OrganizationInvite[]> {
    const invites = await this.prisma.organizationInvite.findMany({
      where: { organizationId },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    });

    return invites.map((invite) => inviteFromRecord(invite));
  }

  /**
   * The revoke and the acceptance claim meet on one row, so both are SQL with
   * their conditions against the table: through `updateMany` a write parked on
   * the row lock re-checks only the id, and would land over the other.
   */
  async revokeOpenInvite({
    inviteId,
    organizationId,
  }: {
    inviteId: string;
    organizationId: string;
  }): Promise<number> {
    return this.#movingInvitation({
      organizationId,
      inviteId,
      cause: "invitation_revoked",
      actorUserId: null,
      write: (client) => client.$executeRaw`
        UPDATE "OrganizationInvite"
           SET "status" = 'REVOKED',
               "updatedAt" = now()
         WHERE "id" = ${inviteId}
           AND "organizationId" = ${organizationId}
           AND "status" IN ('PENDING', 'PAYMENT_PENDING')
      `,
    });
  }

  async getInviteWithOrganization({
    inviteId,
    organizationId,
  }: {
    inviteId: string;
    organizationId: string;
  }): Promise<InviteWithOrganization> {
    const invite = await this.prisma.organizationInvite.findFirst({
      where: { id: inviteId, organizationId },
      include: { organization: true },
    });
    if (invite === null) throw new InviteNotFoundError("Invitation not found");

    return inviteWithOrganizationFromRecord(invite);
  }

  async rotateInviteCode({
    inviteId,
    organizationId,
    expectedInviteCode,
    inviteCode,
    expiration,
  }: {
    inviteId: string;
    organizationId: string;
    expectedInviteCode: string;
    inviteCode: string;
    expiration: Instant;
  }): Promise<number> {
    // A fresh expiry on a lapsed invitation takes its seat back.
    const { count } = await this.#movingInvitation({
      organizationId,
      inviteId,
      cause: "invited",
      actorUserId: null,
      write: (client) =>
        client.organizationInvite.updateMany({
          where: {
            id: inviteId,
            organizationId,
            status: "PENDING",
            inviteCode: expectedInviteCode,
          },
          data: { inviteCode, expiration: toDate(expiration) },
        }),
    });

    return count;
  }

  async extendInviteExpiration({
    inviteId,
    organizationId,
    expiration,
  }: {
    inviteId: string;
    organizationId: string;
    expiration: Instant;
  }): Promise<number> {
    const { count } = await this.#movingInvitation({
      organizationId,
      inviteId,
      cause: "invited",
      actorUserId: null,
      write: (client) =>
        client.organizationInvite.updateMany({
          where: { id: inviteId, organizationId, status: "PENDING" },
          data: { expiration: toDate(expiration) },
        }),
    });

    return count;
  }

  async getInviteByCodeWithOrganization({
    inviteCode,
  }: {
    inviteCode: string;
  }): Promise<InviteWithOrganization> {
    const invite = await this.prisma.organizationInvite.findUnique({
      where: { inviteCode },
      include: { organization: true },
    });
    if (invite === null) throw new InviteNotFoundError("Invitation not found");

    return inviteWithOrganizationFromRecord(invite);
  }

  async getInviteLandingByCode({
    inviteCode,
  }: {
    inviteCode: string;
  }): Promise<InviteWithOrganizationAndRequester> {
    const found = await this.prisma.organizationInvite.findUnique({
      where: { inviteCode },
      include: { organization: true, requestedByUser: { select: { name: true } } },
    });
    if (found === null) throw new InviteNotFoundError("Invitation not found");

    const { requestedByUser, ...invite } = found;
    return { ...inviteWithOrganizationFromRecord(invite), requestedByUser };
  }

  async findAdminEmails({ organizationId }: { organizationId: string }): Promise<string[]> {
    const admins = await this.prisma.organizationUser.findMany({
      where: { organizationId, role: "ADMIN" },
      select: { user: { select: { email: true } } },
    });

    return admins
      .map((admin) => admin.user.email)
      .filter((email): email is string => Boolean(email));
  }

  async findProjectSlugsForTeams({ teamIds }: { teamIds: string[] }): Promise<string[]> {
    const projects = await this.prisma.project.findMany({
      where: {
        teamId: { in: teamIds },
        archivedAt: null,
        kind: { notIn: [...NEVER_LANDED_ON_PROJECT_KINDS] },
      },
      select: { slug: true },
    });

    return projects.map((project) => project.slug);
  }

  async findProjectSlugsInOrganization({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<string[]> {
    const projects = await this.prisma.project.findMany({
      where: {
        team: { organizationId, archivedAt: null },
        archivedAt: null,
        kind: { notIn: [...NEVER_LANDED_ON_PROJECT_KINDS] },
      },
      select: { slug: true },
    });

    return projects.map((project) => project.slug);
  }

  async getPendingInviteForEmail({
    organizationId,
    email,
  }: {
    organizationId: string;
    email: string;
  }): Promise<OrganizationInvite> {
    const invite = await this.prisma.organizationInvite.findFirst({
      where: {
        organizationId,
        email: { equals: email, mode: "insensitive" },
        status: "PENDING",
        OR: [{ expiration: { gt: new Date() } }, { expiration: null }],
      },
    });
    if (invite === null) throw new InviteNotFoundError();

    return inviteFromRecord(invite);
  }

  async findPendingInvitesForAddress({
    address,
  }: {
    address: string;
  }): Promise<PendingInvitationsByEmail> {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        email: string;
        organizationId: string;
        organizationName: string | null;
        invitedByName: string | null;
        expiration: Date | null;
      }[]
    >`
      ${skipTenantCheck({
        // An operator's lookup of one address across every organization, behind ops:manage.
        SKIP_TENANT_CHECK: true,
      })}
      SELECT i."id", i."email", i."organizationId", o."name" AS "organizationName",
             u."name" AS "invitedByName", i."expiration"
        FROM "OrganizationInvite" i
        LEFT JOIN "Organization" o ON o."id" = i."organizationId"
        LEFT JOIN "User" u ON u."id" = i."requestedBy"
       WHERE lower(i."email") = lower(${address})
         AND i."status" = 'PENDING'
       ORDER BY i."createdAt" DESC
    `;
    return rows.map((row) => ({
      inviteId: row.id,
      email: row.email,
      organizationId: row.organizationId,
      organizationName: row.organizationName,
      invitedByName: row.invitedByName,
      expiresAtMs: row.expiration?.getTime() ?? null,
    }));
  }

  async findOpenInvitesForAddress({
    address,
  }: {
    address: string;
  }): Promise<OrganizationOpenInviteRefs> {
    const rows = await this.prisma.$queryRaw<{ id: string; organizationId: string }[]>`
      ${skipTenantCheck({
        // An operator's lookup of one address across every organization; ids only.
        SKIP_TENANT_CHECK: true,
      })}
      SELECT i."id", i."organizationId"
        FROM "OrganizationInvite" i
       WHERE lower(i."email") = lower(${address})
         AND i."status" IN ('PENDING', 'WAITING_APPROVAL', 'PAYMENT_PENDING')
         AND (i."expiration" IS NULL OR i."expiration" > now())
       ORDER BY i."createdAt" DESC
    `;
    return rows.map((row) => ({ organizationId: row.organizationId, inviteId: row.id }));
  }

  async findOldestPendingInviteForAddress({ address }: { address: string }): Promise<{
    inviteCode: string;
    organizationName: string;
    inviterName: string | null;
    role: OrganizationUserRole;
  } | null> {
    // Stored as the administrator typed it, so matched case-insensitively.
    const invite = await this.prisma.organizationInvite.findFirst({
      where: {
        email: { equals: address, mode: "insensitive" },
        status: "PENDING",
        OR: [{ expiration: null }, { expiration: { gt: new Date() } }],
      },
      select: {
        inviteCode: true,
        role: true,
        organization: { select: { name: true } },
        requestedByUser: { select: { name: true } },
      },
      orderBy: { createdAt: "asc" },
    });
    if (invite === null) return null;
    return {
      inviteCode: invite.inviteCode,
      organizationName: invite.organization.name,
      inviterName: invite.requestedByUser?.name ?? null,
      role: invite.role,
    };
  }

  async claimInviteForAcceptance({
    inviteId,
    organizationId,
    inviteCode,
    acceptedByUserId,
    acceptedViaIdentifierId,
  }: {
    inviteId: string;
    organizationId: string;
    inviteCode: string;
    acceptedByUserId: string;
    acceptedViaIdentifierId: string | null;
  }): Promise<number> {
    // SQL for the reason given on `revokeOpenInvite`. The invitation gives its seat back here;
    // the membership `addMembership` writes beside it takes the member's.
    return this.#movingInvitation({
      organizationId,
      inviteId,
      cause: "invitation_accepted",
      actorUserId: acceptedByUserId,
      write: (client) => client.$executeRaw`
        UPDATE "OrganizationInvite"
           SET "status" = 'ACCEPTED',
               "acceptedByUserId" = ${acceptedByUserId},
               "acceptedViaIdentifierId" = ${acceptedViaIdentifierId},
               "updatedAt" = now()
         WHERE "id" = ${inviteId}
           AND "organizationId" = ${organizationId}
           AND "inviteCode" = ${inviteCode}
           AND "status" = 'PENDING'
           AND ("expiration" IS NULL OR "expiration" > now())
      `,
    });
  }

  async addMembership(input: {
    userId: string;
    organizationId: string;
    role: OrganizationUserRole;
    admission?: { inviteId: string; actorUserId: string | null };
    billingOnly?: boolean;
  }): Promise<void> {
    if (!this.root) return this.admit({ client: this.prisma, ...input });
    await this.root.$transaction((client) => this.admit({ client, ...input }));
  }

  /** The seat and its admission audit intent commit together, or neither does. */
  private async admit({
    client,
    userId,
    organizationId,
    role,
    admission,
    billingOnly = false,
  }: {
    client: Prisma.TransactionClient;
    userId: string;
    organizationId: string;
    role: OrganizationUserRole;
    admission?: { inviteId: string; actorUserId: string | null };
    billingOnly?: boolean;
  }): Promise<void> {
    const { count } = await this.outbox.seatChanges.movingMember({
      transaction: client,
      organizationId,
      userId,
      cause: "invitation_accepted",
      actorUserId: admission?.actorUserId ?? null,
      write: () =>
        client.organizationUser.createMany({
          data: [{ userId, organizationId, role, billingOnly }],
          skipDuplicates: true,
        }),
    });
    // A Developer gets no grant to audit, so its admission is recorded here (ADR-171).
    if (count === 0 || role !== OrganizationUserRole.DEVELOPER || !admission) return;
    const via: DeveloperAdmissionVia = "invite";
    await this.outbox.audit.append({
      transaction: client,
      fact: {
        tenantId: organizationId,
        action: DEVELOPER_ADMISSION_AUDIT_ACTION,
        userId,
        actorUserId: admission.actorUserId,
        organizationId,
        metadata: { seat: role, inviteId: admission.inviteId, via },
      },
    });
  }

  async getInviteStatus({ inviteId }: { inviteId: string }): Promise<{ status: string }> {
    const invite = await this.prisma.organizationInvite.findUnique({
      where: { id: inviteId },
      select: { status: true },
    });
    if (invite === null) throw new InviteNotFoundError();

    return invite;
  }

  async hasMembership({
    userId,
    organizationId,
  }: {
    userId: string;
    organizationId: string;
  }): Promise<boolean> {
    const membership = await this.prisma.organizationUser.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      select: { userId: true },
    });

    return membership != null;
  }

  async deletePaymentPendingInvites({
    organizationId,
    subscriptionIds,
  }: {
    organizationId: string;
    subscriptionIds: readonly string[];
  }): Promise<number> {
    const { count } = await this.prisma.organizationInvite.deleteMany({
      where: {
        organizationId,
        status: "PAYMENT_PENDING",
        subscriptionId: { in: [...subscriptionIds] },
      },
    });
    return count;
  }

  async findPaymentPendingInvites({
    subscriptionId,
    organizationId,
  }: {
    subscriptionId: string;
    organizationId: string;
  }): Promise<InviteWithOrganization[]> {
    const invites = await this.prisma.organizationInvite.findMany({
      where: { subscriptionId, organizationId, status: "PAYMENT_PENDING" },
      include: { organization: true },
    });

    return invites.map(inviteWithOrganizationFromRecord);
  }

  async approvePaymentPendingInvite({
    inviteId,
    organizationId,
    expiration,
  }: {
    inviteId: string;
    organizationId: string;
    expiration: Instant;
  }): Promise<OrganizationInvite> {
    // A payment-pending invitation holds no seat; approval makes it a live one that does.
    const invite = await this.#movingInvitation({
      organizationId,
      inviteId,
      cause: "payment_approved",
      actorUserId: null,
      write: (client) =>
        client.organizationInvite.update({
          where: { id: inviteId, organizationId },
          data: { status: "PENDING", expiration: toDate(expiration) },
        }),
    });

    return inviteFromRecord(invite);
  }
}

function inviteWithOrganizationFromRecord({
  organization,
  ...invite
}: Prisma.OrganizationInviteGetPayload<{
  include: { organization: true };
}>): InviteWithOrganization {
  return {
    ...inviteFromRecord(invite),
    organization: organization === null ? null : organizationFromRecord(organization),
  };
}
