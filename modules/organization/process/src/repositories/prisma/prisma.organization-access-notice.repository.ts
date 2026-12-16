import { PrismaRepository } from "@langwatch/prisma-client";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";

import type {
  AccessNoticeKind,
  AccessNoticeRow,
  OrganizationAccessNoticeRepository,
} from "../organization-access-notice.repository.ts";

type PrismaAccessNoticeDatabase = Pick<PrismaClient, "organizationAccessNotice">;

type StoredNotice = Prisma.OrganizationAccessNoticeGetPayload<Record<string, never>>;

/** Claiming a notice for mail is one conditional write: of two claimers only one matches. */
export class PrismaOrganizationAccessNoticeRepository
  extends PrismaRepository.for("OrganizationAccessNotice")
  implements OrganizationAccessNoticeRepository
{
  private constructor(prisma: PrismaAccessNoticeDatabase) {
    super(prisma);
  }

  static create(prisma: PrismaAccessNoticeDatabase): PrismaOrganizationAccessNoticeRepository {
    return new PrismaOrganizationAccessNoticeRepository(prisma);
  }

  async record(
    input: Parameters<OrganizationAccessNoticeRepository["record"]>[0],
  ): Promise<AccessNoticeRow[]> {
    try {
      const created = await this.prisma.organizationAccessNotice.create({
        data: {
          id: input.id,
          organizationId: input.organizationId,
          kind: input.kind,
          email: input.email,
          name: input.name,
          idp: input.idp,
          idpRefused: input.idpRefused,
          dayKey: input.dayKey,
          createdAt: new Date(input.at),
          projectSlug: input.projectSlug ?? null,
        },
      });
      return [rowOf(created)];
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const unmailed = await this.prisma.organizationAccessNotice.findFirst({
          where: {
            organizationId: input.organizationId,
            kind: input.kind,
            email: input.email,
            dayKey: input.dayKey,
            OR: claimable(input.reclaimBefore),
          },
        });
        return unmailed ? [rowOf(unmailed)] : [];
      }
      throw error;
    }
  }

  async markMailed(
    input: Parameters<OrganizationAccessNoticeRepository["markMailed"]>[0],
  ): Promise<string[]> {
    const marked: string[] = [];
    for (const id of input.ids) {
      try {
        await this.prisma.organizationAccessNotice.update({
          where: { id, OR: claimable(input.reclaimBefore) },
          data: { mailedAt: new Date(input.at) },
        });
        marked.push(id);
      } catch (error) {
        // Another claimer marked it first: nothing matched.
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2025") {
          throw error;
        }
      }
    }
    return marked;
  }

  async markRecipientMailed(
    input: Parameters<OrganizationAccessNoticeRepository["markRecipientMailed"]>[0],
  ): Promise<void> {
    await this.prisma.organizationAccessNotice.update({
      where: { id: input.id },
      data: { mailedToUserIds: { push: input.userId } },
    });
  }

  async countRefusedForDay(
    input: Parameters<OrganizationAccessNoticeRepository["countRefusedForDay"]>[0],
  ): Promise<number> {
    return this.prisma.organizationAccessNotice.count({
      where: { organizationId: input.organizationId, dayKey: input.dayKey, idpRefused: true },
    });
  }

  async releaseMailed(
    input: Parameters<OrganizationAccessNoticeRepository["releaseMailed"]>[0],
  ): Promise<void> {
    await this.prisma.organizationAccessNotice.updateMany({
      where: { id: input.id },
      data: { mailedAt: null },
    });
  }

  async markDelivered(
    input: Parameters<OrganizationAccessNoticeRepository["markDelivered"]>[0],
  ): Promise<void> {
    await this.prisma.organizationAccessNotice.updateMany({
      where: { id: input.id },
      data: { deliveredAt: new Date(input.at) },
    });
  }

  async findForDay(
    input: Parameters<OrganizationAccessNoticeRepository["findForDay"]>[0],
  ): Promise<AccessNoticeRow[]> {
    const row = await this.prisma.organizationAccessNotice.findFirst({
      where: {
        organizationId: input.organizationId,
        kind: input.kind,
        email: input.email,
        dayKey: input.dayKey,
      },
    });
    return row ? [rowOf(row)] : [];
  }
}

/** Unmailed, or claimed before `reclaimBefore` and never delivered: a send that died midway. */
function claimable(reclaimBefore: number | undefined): Prisma.OrganizationAccessNoticeWhereInput[] {
  return [
    { mailedAt: null },
    ...(reclaimBefore === undefined
      ? []
      : [{ deliveredAt: null, mailedAt: { lt: new Date(reclaimBefore) } }]),
  ];
}

/** The stored kind; an unknown value reads as a seat request, as every row did before. */
function kindOf(stored: string): AccessNoticeKind {
  return stored === "idp_refused" || stored === "team_access" ? stored : "seat_request";
}

function rowOf(row: StoredNotice): AccessNoticeRow {
  return {
    id: row.id,
    organizationId: row.organizationId,
    kind: kindOf(row.kind),
    email: row.email,
    name: row.name,
    idp: row.idp,
    idpRefused: row.idpRefused,
    dayKey: row.dayKey,
    createdAt: row.createdAt.getTime(),
    mailedAt: row.mailedAt?.getTime() ?? null,
    deliveredAt: row.deliveredAt?.getTime() ?? null,
    projectSlug: row.projectSlug,
    mailedToUserIds: [...new Set(row.mailedToUserIds)],
  };
}
