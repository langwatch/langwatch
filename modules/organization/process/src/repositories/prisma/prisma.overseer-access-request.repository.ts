import { PrismaRepository } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";

import type {
  OverseerAccessRequestRepository,
  OverseerAccessRequestRow,
} from "../overseer-access-request.repository.ts";

type PrismaOverseerAccessRequestDatabase = Pick<PrismaClient, "overseerAccessRequest">;

/** Keyed by organization, so of two admins asking at once the database keeps one request. */
export class PrismaOverseerAccessRequestRepository
  extends PrismaRepository.for("OverseerAccessRequest")
  implements OverseerAccessRequestRepository
{
  private constructor(prisma: PrismaOverseerAccessRequestDatabase) {
    super(prisma);
  }

  static create(
    prisma: PrismaOverseerAccessRequestDatabase,
  ): PrismaOverseerAccessRequestRepository {
    return new PrismaOverseerAccessRequestRepository(prisma);
  }

  async find({ organizationId }: { organizationId: string }): Promise<OverseerAccessRequestRow[]> {
    const row = await this.prisma.overseerAccessRequest.findUnique({ where: { organizationId } });
    if (!row) return [];
    return [
      {
        organizationId: row.organizationId,
        requestedByUserId: row.requestedByUserId,
        reason: row.reason,
        requestedAt: row.requestedAt.getTime(),
        staffNotifiedAt: row.staffNotifiedAt?.getTime() ?? null,
      },
    ];
  }

  async recordIfAbsent({
    organizationId,
    requestedByUserId,
    reason,
    at,
  }: Parameters<OverseerAccessRequestRepository["recordIfAbsent"]>[0]): Promise<void> {
    await this.prisma.overseerAccessRequest.createMany({
      data: [{ organizationId, requestedByUserId, reason, requestedAt: new Date(at) }],
      skipDuplicates: true,
    });
  }

  async markStaffNotified({
    organizationId,
    at,
  }: {
    organizationId: string;
    at: number;
  }): Promise<void> {
    await this.prisma.overseerAccessRequest.updateMany({
      where: { organizationId },
      data: { staffNotifiedAt: new Date(at) },
    });
  }

  async delete({ organizationId }: { organizationId: string }): Promise<void> {
    await this.prisma.overseerAccessRequest.deleteMany({ where: { organizationId } });
  }
}
