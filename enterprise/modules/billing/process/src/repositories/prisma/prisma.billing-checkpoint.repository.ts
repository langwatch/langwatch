import type { PrismaClient } from "@langwatch/prisma-client/generated";

import {
  BillingCheckpointRepository,
  type BillingCheckpoint,
} from "../billing-checkpoint.repository.ts";

/** Prisma implementation of the two-phase billing meter checkpoint. */
/**
 * Only what this repository touches, so composition names the slice it needs
 * rather than the whole generated client.
 */
type BillingCheckpointDatabase = Pick<PrismaClient, "billingMeterCheckpoint">;

export class PrismaBillingCheckpointRepository extends BillingCheckpointRepository {
  private constructor(private readonly prisma: BillingCheckpointDatabase) {
    super();
  }

  static create(prisma: BillingCheckpointDatabase): PrismaBillingCheckpointRepository {
    return new PrismaBillingCheckpointRepository(prisma);
  }

  async findCheckpoint(params: {
    organizationId: string;
    billingMonth: string;
    meter: string;
  }): Promise<BillingCheckpoint | null> {
    const row = await this.prisma.billingMeterCheckpoint.findUnique({
      where: {
        organizationId_billingMonth_meter: {
          organizationId: params.organizationId,
          billingMonth: params.billingMonth,
          meter: params.meter,
        },
      },
    });
    if (!row) return null;
    return {
      lastReportedTotal: row.lastReportedTotal,
      pendingReportedTotal: row.pendingReportedTotal,
      consecutiveFailures: row.consecutiveFailures,
      lastCountedEventId: row.lastCountedEventId,
      pendingSinceMs: row.pendingSince?.getTime() ?? null,
      lastWriteMs: row.updatedAt.getTime(),
    };
  }

  async writeIntent(params: {
    organizationId: string;
    billingMonth: string;
    meter: string;
    lastReportedTotal: number;
    pendingReportedTotal: number;
    pendingSinceMs: number;
    countedEventId?: string;
  }): Promise<void> {
    await this.prisma.billingMeterCheckpoint.upsert({
      where: {
        organizationId_billingMonth_meter: {
          organizationId: params.organizationId,
          billingMonth: params.billingMonth,
          meter: params.meter,
        },
      },
      create: {
        organizationId: params.organizationId,
        billingMonth: params.billingMonth,
        meter: params.meter,
        lastReportedTotal: params.lastReportedTotal,
        pendingReportedTotal: params.pendingReportedTotal,
        pendingSince: new Date(params.pendingSinceMs),
        lastCountedEventId: params.countedEventId,
      },
      update: {
        pendingReportedTotal: params.pendingReportedTotal,
        pendingSince: new Date(params.pendingSinceMs),
        lastCountedEventId: params.countedEventId,
      },
    });
  }

  async recordCountedEvent(params: {
    organizationId: string;
    billingMonth: string;
    meter: string;
    countedEventId: string;
  }): Promise<void> {
    await this.prisma.billingMeterCheckpoint.upsert({
      where: {
        organizationId_billingMonth_meter: {
          organizationId: params.organizationId,
          billingMonth: params.billingMonth,
          meter: params.meter,
        },
      },
      create: {
        organizationId: params.organizationId,
        billingMonth: params.billingMonth,
        meter: params.meter,
        lastCountedEventId: params.countedEventId,
      },
      update: { lastCountedEventId: params.countedEventId },
    });
  }

  async confirm(params: {
    organizationId: string;
    billingMonth: string;
    meter: string;
    lastReportedTotal: number;
  }): Promise<void> {
    await this.prisma.billingMeterCheckpoint.upsert({
      where: {
        organizationId_billingMonth_meter: {
          organizationId: params.organizationId,
          billingMonth: params.billingMonth,
          meter: params.meter,
        },
      },
      create: {
        organizationId: params.organizationId,
        billingMonth: params.billingMonth,
        meter: params.meter,
        lastReportedTotal: params.lastReportedTotal,
        pendingReportedTotal: null,
        pendingSince: null,
        consecutiveFailures: 0,
      },
      update: {
        lastReportedTotal: params.lastReportedTotal,
        pendingReportedTotal: null,
        pendingSince: null,
        consecutiveFailures: 0,
      },
    });
  }

  async clearPendingAndIncrementFailures(params: {
    organizationId: string;
    billingMonth: string;
    meter: string;
    consecutiveFailures: number;
  }): Promise<void> {
    await this.prisma.billingMeterCheckpoint.update({
      where: {
        organizationId_billingMonth_meter: {
          organizationId: params.organizationId,
          billingMonth: params.billingMonth,
          meter: params.meter,
        },
      },
      data: {
        pendingReportedTotal: null,
        pendingSince: null,
        consecutiveFailures: params.consecutiveFailures,
      },
    });
  }

  async incrementFailures(params: {
    organizationId: string;
    billingMonth: string;
    meter: string;
    lastReportedTotal: number;
    /** Null when the failure came before any total was chosen, as a failed price read does. */
    pendingReportedTotal: number | null;
    consecutiveFailures: number;
  }): Promise<void> {
    await this.prisma.billingMeterCheckpoint.upsert({
      where: {
        organizationId_billingMonth_meter: {
          organizationId: params.organizationId,
          billingMonth: params.billingMonth,
          meter: params.meter,
        },
      },
      create: {
        organizationId: params.organizationId,
        billingMonth: params.billingMonth,
        meter: params.meter,
        lastReportedTotal: params.lastReportedTotal,
        pendingReportedTotal: params.pendingReportedTotal,
        consecutiveFailures: params.consecutiveFailures,
      },
      update: {
        consecutiveFailures: params.consecutiveFailures,
      },
    });
  }
}
