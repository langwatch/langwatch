import type {
  ProjectionStoreContext,
  StoredProjection,
  StoredProjectionRead,
} from "@langwatch/eventing";
import { PrismaRepository } from "@langwatch/prisma-client";

import type {
  PiiRedactionSpendTotalRepository,
  PiiRedactionSpendTotalState,
} from "../pii-redaction-spend-total.repository.ts";

/** The spend total projection's rows over Postgres; the row id is the organization (ADR 002). */
export class PrismaPiiRedactionSpendTotalRepository
  extends PrismaRepository.for("PiiRedactionSpendTotal")
  implements PiiRedactionSpendTotalRepository
{
  static readonly create = this.factory(
    (prisma) => new PrismaPiiRedactionSpendTotalRepository(prisma),
  );

  async get(key: string): Promise<StoredProjectionRead<PiiRedactionSpendTotalState>> {
    const row = await this.prisma.piiRedactionSpendTotal.findUnique({
      where: { organizationId: key },
    });
    if (!row) return { kind: "empty" };
    return {
      kind: "folded",
      projection: {
        state: {
          organizationId: row.organizationId,
          spentNanoUsd: Number(row.spentNanoUsd),
          recentRequestIds: row.recentRequestIds,
        },
        cursor: { acceptedAt: row.acceptedAt, eventId: row.lastEventId },
        occurredAt: row.occurredAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        version: row.projectionVersion,
      },
    };
  }

  async store(
    projection: StoredProjection<PiiRedactionSpendTotalState>,
    context: ProjectionStoreContext,
  ): Promise<void> {
    const organizationId = context.key ?? context.aggregateId;
    const data = {
      spentNanoUsd: BigInt(projection.state.spentNanoUsd),
      recentRequestIds: [...projection.state.recentRequestIds],
      createdAt: projection.createdAt,
      updatedAt: projection.updatedAt,
      occurredAt: projection.occurredAt,
      acceptedAt: projection.cursor.acceptedAt,
      lastEventId: projection.cursor.eventId,
      projectionVersion: projection.version,
    };
    await this.prisma.piiRedactionSpendTotal.upsert({
      where: { organizationId },
      create: { organizationId, ...data },
      update: data,
    });
  }

  async findTotal({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<{ spentNanoUsd: number }> {
    const row = await this.prisma.piiRedactionSpendTotal.findUnique({
      where: { organizationId },
      select: { spentNanoUsd: true },
    });
    return { spentNanoUsd: Number(row?.spentNanoUsd ?? 0n) };
  }
}
