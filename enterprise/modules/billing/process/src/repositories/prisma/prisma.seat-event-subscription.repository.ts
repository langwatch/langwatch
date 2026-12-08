import {
  GROWTH_SEAT_PLAN_TYPES,
  SubscriptionAlreadyActiveError,
  type GrowthSeatPlanType,
} from "@langwatch/enterprise-billing-contract";
import { generate } from "@langwatch/ksuid";
import { skipTenantCheck } from "@langwatch/prisma-client";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";
import { fromDate, type Instant, nowInstant, toDate } from "@langwatch/time";

import { isSecondLivePlanViolation } from "../../rules/one-live-plan.rules.ts";
import { CUSTOM_LIMIT_COLUMNS, hasCustomLimits } from "../../rules/seat-checkout-guard.rules.ts";
import type { KeptSeats } from "../../rules/seat-kept.rules.ts";
import {
  SeatEventSubscriptionRepository,
  type SeatLineClaim,
  type SeatLineTarget,
  type SeatLineWrite,
  type SeatLineWriteRow,
  type SeatLineWriteStart,
  type SeatRepairRecord,
  type SeatRepairRow,
  type SeatSubscriptionRow,
  type ActivePlanRow,
} from "../seat-event-subscription.repository.ts";

/** The repair columns of a subscription with no seat line repair pending. */
const NO_SEAT_REPAIR = {
  seatRepairQuantity: null,
  seatRepairLiftedQuantity: null,
  seatRepairSince: null,
  seatRepairAttempts: null,
  seatRepairFlaggedAt: null,
};

/** The write-ahead columns of a subscription with no seat line write pending. */
const NO_SEAT_LINE_WRITE = {
  seatLineWriteQuantities: [],
  seatLineWriteSince: null,
  seatLineWriteAt: null,
  seatLineWriteAttempts: null,
  seatLineWriteFlaggedAt: null,
};

const CUSTOM_LIMIT_SELECT = Object.fromEntries(
  CUSTOM_LIMIT_COLUMNS.map((column) => [column, true]),
) as Record<(typeof CUSTOM_LIMIT_COLUMNS)[number], true>;

/** Only what this repository touches. */
type SeatEventSubscriptionDatabase = Pick<PrismaClient, "subscription" | "$executeRaw">;

export class PrismaSeatEventSubscriptionRepository extends SeatEventSubscriptionRepository {
  private constructor(private readonly prisma: SeatEventSubscriptionDatabase) {
    super();
  }

  static create(prisma: SeatEventSubscriptionDatabase): PrismaSeatEventSubscriptionRepository {
    return new PrismaSeatEventSubscriptionRepository(prisma);
  }

  async findSeatCandidates({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<SeatSubscriptionRow[]> {
    const rows = await this.prisma.subscription.findMany({
      where: { organizationId, status: { in: ["ACTIVE", "CANCELLED"] } },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        status: true,
        stripeSubscriptionId: true,
        maxMembers: true,
        seatsKept: true,
        seatsKeptUntil: true,
        plan: true,
        ...CUSTOM_LIMIT_SELECT,
      },
    });
    return rows.map((row) => ({
      id: row.id,
      status: row.status,
      stripeSubscriptionId: row.stripeSubscriptionId,
      maxMembers: row.maxMembers,
      seatsKept: row.seatsKept,
      seatsKeptUntil: row.seatsKeptUntil ? fromDate(row.seatsKeptUntil) : null,
      plan: row.plan,
      customLimits: hasCustomLimits(row),
    }));
  }

  async findActivePlans({ organizationId }: { organizationId: string }): Promise<ActivePlanRow[]> {
    const rows = await this.prisma.subscription.findMany({
      where: { organizationId, status: "ACTIVE" },
      orderBy: { createdAt: "desc" },
      select: { id: true, plan: true, stripeSubscriptionId: true, ...CUSTOM_LIMIT_SELECT },
    });
    return rows.map((row) => ({
      id: row.id,
      plan: row.plan,
      stripeSubscriptionId: row.stripeSubscriptionId,
      customLimits: hasCustomLimits(row),
    }));
  }

  async supersedeStrayRows({ ids }: { ids: string[] }): Promise<void> {
    await this.prisma.subscription.updateMany({
      where: { id: { in: ids }, status: "ACTIVE" },
      data: { status: "CANCELLED", endDate: toDate(nowInstant()) },
    });
  }

  async cancelPendingSeatCheckouts({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<string[]> {
    const where = {
      organizationId,
      plan: { in: [...GROWTH_SEAT_PLAN_TYPES] },
      status: "PENDING" as const,
    };
    const stale = await this.prisma.subscription.findMany({ where, select: { id: true } });
    await this.prisma.subscription.updateMany({
      where,
      data: { status: "CANCELLED", endDate: toDate(nowInstant()) },
    });
    return stale.map((subscription) => subscription.id);
  }

  createPendingSeatCheckout(input: {
    organizationId: string;
    plan: GrowthSeatPlanType;
    maxMembers: number;
    maxRetentionDays?: number;
  }): Promise<{ id: string }> {
    return this.prisma.subscription.create({
      data: { ...input, status: "PENDING" },
      select: { id: true },
    });
  }

  async keepSeats({ id, kept }: { id: string; kept: KeptSeats }): Promise<void> {
    await this.prisma.subscription.update({
      where: { id },
      data: { seatsKept: kept.seats, seatsKeptUntil: toDate(kept.until) },
    });
  }

  async reactivateWithSeats({
    id,
    maxMembers,
    kept,
    repairsUpTo,
  }: {
    id: string;
    maxMembers: number;
    kept: KeptSeats | null;
    repairsUpTo: Instant;
  }): Promise<void> {
    try {
      await this.prisma.subscription.update({
        where: { id },
        data: {
          status: "ACTIVE",
          maxMembers,
          seatLineQuantity: maxMembers,
          seatLineQuantityAt: toDate(nowInstant()),
          endDate: null,
          seatsKept: kept?.seats ?? null,
          seatsKeptUntil: kept ? toDate(kept.until) : null,
        },
      });
    } catch (error) {
      if (isSecondLivePlanViolation(error)) throw new SubscriptionAlreadyActiveError();
      throw error;
    }
    await this.prisma.subscription.updateMany({
      where: { id, seatRepairSince: { lte: toDate(repairsUpTo) } },
      data: NO_SEAT_REPAIR,
    });
  }

  async recordSeatRepair({
    id,
    quantity,
    liftedQuantity,
  }: {
    id: string;
    quantity: number;
    liftedQuantity: number;
  }): Promise<SeatRepairRecord> {
    // Whole milliseconds, as the column keeps them, so the record matches its row exactly.
    const since = fromDate(toDate(nowInstant()));
    await this.prisma.subscription.update({
      where: { id },
      data: {
        seatRepairQuantity: quantity,
        seatRepairLiftedQuantity: liftedQuantity,
        seatRepairSince: toDate(since),
        seatRepairAttempts: 0,
        seatRepairFlaggedAt: null,
      },
    });
    return { quantity, liftedQuantity, since };
  }

  async findSeatRepairs({ recordedBefore }: { recordedBefore: Instant }): Promise<SeatRepairRow[]> {
    const rows = await this.prisma.subscription.findMany({
      where: {
        seatRepairQuantity: { not: null },
        seatRepairLiftedQuantity: { not: null },
        seatRepairSince: { lt: toDate(recordedBefore) },
        stripeSubscriptionId: { not: null },
      },
      orderBy: { seatRepairSince: "asc" },
      select: {
        id: true,
        organizationId: true,
        stripeSubscriptionId: true,
        seatRepairQuantity: true,
        seatRepairLiftedQuantity: true,
        seatRepairSince: true,
        seatRepairAttempts: true,
        seatRepairFlaggedAt: true,
      },
    });
    return rows.flatMap((row) =>
      row.seatRepairQuantity !== null &&
      row.seatRepairLiftedQuantity !== null &&
      row.seatRepairSince !== null &&
      row.stripeSubscriptionId !== null
        ? [
            {
              id: row.id,
              organizationId: row.organizationId,
              stripeSubscriptionId: row.stripeSubscriptionId,
              quantity: row.seatRepairQuantity,
              liftedQuantity: row.seatRepairLiftedQuantity,
              since: fromDate(row.seatRepairSince),
              attempts: row.seatRepairAttempts ?? 0,
              flaggedAt: row.seatRepairFlaggedAt ? fromDate(row.seatRepairFlaggedAt) : null,
            },
          ]
        : [],
    );
  }

  async isSeatRepairPending({
    id,
    record,
  }: {
    id: string;
    record: SeatRepairRecord;
  }): Promise<boolean> {
    const count = await this.prisma.subscription.count({ where: sameRepair({ id, record }) });
    return count > 0;
  }

  async clearSeatRepair({ id, record }: { id: string; record: SeatRepairRecord }): Promise<void> {
    await this.prisma.subscription.updateMany({
      where: sameRepair({ id, record }),
      data: NO_SEAT_REPAIR,
    });
  }

  async recordSeatRepairFailure({
    id,
    record,
    attempts,
    flaggedAt,
  }: {
    id: string;
    record: SeatRepairRecord;
    attempts: number;
    flaggedAt: Instant | null;
  }): Promise<void> {
    await this.prisma.subscription.updateMany({
      where: sameRepair({ id, record }),
      data: {
        seatRepairAttempts: attempts,
        seatRepairFlaggedAt: flaggedAt ? toDate(flaggedAt) : null,
      },
    });
  }

  async claimSeatLine({ id, leaseMs }: { id: string; leaseMs: number }): Promise<SeatLineClaim> {
    const token = generate("billing").toString();
    const now = nowInstant();
    const claimed = await this.#writeSeatLine({
      id,
      set: Prisma.sql`"seatLineLeaseToken" = ${token},
        "seatLineLeaseUntil" = ${toDate(now.add({ milliseconds: leaseMs }))}`,
      where: Prisma.sql`("seatLineLeaseUntil" IS NULL OR "seatLineLeaseUntil" <= ${toDate(now)})`,
    });
    return claimed ? { claimed: true, token } : { claimed: false };
  }

  /**
   * One conditional UPDATE, true when it changed the row. As SQL, so a write parked on another's
   * row lock re-checks `where` on the committed row: `updateMany` reads, then writes by id.
   */
  async #writeSeatLine({
    id,
    set,
    where,
  }: {
    id: string;
    set: Prisma.Sql;
    where: Prisma.Sql;
  }): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      ${skipTenantCheck({
        // Addressed by primary key; the subscription names its organization.
        SKIP_TENANT_CHECK: true,
      })}
      UPDATE "Subscription" SET ${set}, "updatedAt" = now() WHERE "id" = ${id} AND ${where}
    `;
    return count === 1;
  }

  async renewSeatLine({
    id,
    token,
    leaseMs,
  }: {
    id: string;
    token: string;
    leaseMs: number;
  }): Promise<boolean> {
    const now = nowInstant();
    return this.#writeSeatLine({
      id,
      set: Prisma.sql`"seatLineLeaseUntil" = ${toDate(now.add({ milliseconds: leaseMs }))}`,
      where: heldBy({ token, now }),
    });
  }

  async beginSeatLineWrite({
    id,
    token,
    leaseMs,
    quantity,
  }: {
    id: string;
    token: string;
    leaseMs: number;
    quantity: number;
  }): Promise<SeatLineWriteStart> {
    // Whole milliseconds, as the column keeps them, so `opened` matches its row exactly.
    const now = fromDate(toDate(nowInstant()));
    const held = heldBy({ token, now });
    const write = Prisma.sql`"seatLineLeaseUntil" = ${toDate(now.add({ milliseconds: leaseMs }))},
      "seatLineWriteAt" = ${toDate(now)}`;
    const opened = await this.#writeSeatLine({
      id,
      set: Prisma.sql`${write}, "seatLineWriteQuantities" = ARRAY[${quantity}::int],
        "seatLineWriteSince" = ${toDate(now)}, "seatLineWriteAttempts" = 0`,
      where: Prisma.sql`${held} AND "seatLineWriteSince" IS NULL`,
    });
    if (opened) return { held: true, opened: now };
    const kept = await this.#writeSeatLine({
      id,
      set: Prisma.sql`${write},
        "seatLineWriteQuantities" = array_append("seatLineWriteQuantities", ${quantity}::int)`,
      where: held,
    });
    return kept ? { held: true, opened: null } : { held: false };
  }

  async finishSeatLineWrite({
    id,
    token,
    opened,
  }: {
    id: string;
    token: string;
    opened: Instant;
  }): Promise<boolean> {
    return this.#writeSeatLine({
      id,
      set: Prisma.sql`"seatLineWriteQuantities" = '{}', "seatLineWriteSince" = NULL,
        "seatLineWriteAt" = NULL, "seatLineWriteAttempts" = NULL, "seatLineWriteFlaggedAt" = NULL`,
      where: Prisma.sql`${heldBy({ token, now: nowInstant() })}
        AND "seatLineWriteSince" = ${toDate(opened)}`,
    });
  }

  async findSeatLineWrites({ sentBefore }: { sentBefore: Instant }): Promise<SeatLineWriteRow[]> {
    const rows = await this.prisma.subscription.findMany({
      where: { seatLineWriteAt: { lt: toDate(sentBefore) }, stripeSubscriptionId: { not: null } },
      orderBy: { seatLineWriteSince: "asc" },
      select: {
        id: true,
        organizationId: true,
        stripeSubscriptionId: true,
        seatLineWriteQuantities: true,
        seatLineWriteSince: true,
        seatLineWriteAt: true,
        seatLineWriteAttempts: true,
        seatLineWriteFlaggedAt: true,
      },
    });
    return rows.flatMap((row) => {
      const { stripeSubscriptionId } = row;
      if (stripeSubscriptionId === null) return [];
      return seatLineWritesOf(row).map((write) => ({
        ...write,
        id: row.id,
        organizationId: row.organizationId,
        stripeSubscriptionId,
        attempts: row.seatLineWriteAttempts ?? 0,
        flaggedAt: row.seatLineWriteFlaggedAt ? fromDate(row.seatLineWriteFlaggedAt) : null,
      }));
    });
  }

  async findSeatLineWrite({ id }: { id: string }): Promise<SeatLineWrite | null> {
    const row = await this.prisma.subscription.findUnique({
      where: { id },
      select: { seatLineWriteQuantities: true, seatLineWriteSince: true, seatLineWriteAt: true },
    });
    return row ? (seatLineWritesOf(row)[0] ?? null) : null;
  }

  async findSeatLineTarget({ id }: { id: string }): Promise<SeatLineTarget> {
    const row = await this.prisma.subscription.findUnique({
      where: { id },
      select: { seatLineQuantity: true, seatLineQuantityAt: true, maxMembers: true },
    });
    return {
      quantity: row?.seatLineQuantity ?? row?.maxMembers ?? null,
      at: row?.seatLineQuantityAt ? fromDate(row.seatLineQuantityAt) : null,
    };
  }

  async settleSeatLineWrite({
    id,
    since,
    accepted,
  }: {
    id: string;
    since: Instant;
    accepted: number | null;
  }): Promise<void> {
    await this.prisma.subscription.updateMany({
      where: { id, seatLineWriteSince: toDate(since) },
      data: {
        ...NO_SEAT_LINE_WRITE,
        ...(accepted === null
          ? {}
          : { seatLineQuantity: accepted, seatLineQuantityAt: toDate(nowInstant()) }),
      },
    });
  }

  async recordSeatLineWriteFailure({
    id,
    since,
    attempts,
    flaggedAt,
  }: {
    id: string;
    since: Instant;
    attempts: number;
    flaggedAt: Instant | null;
  }): Promise<void> {
    await this.prisma.subscription.updateMany({
      where: { id, seatLineWriteSince: toDate(since) },
      data: {
        seatLineWriteAttempts: attempts,
        seatLineWriteFlaggedAt: flaggedAt ? toDate(flaggedAt) : null,
      },
    });
  }

  async releaseSeatLine({ id, token }: { id: string; token: string }): Promise<void> {
    await this.#writeSeatLine({
      id,
      set: Prisma.sql`"seatLineLeaseToken" = NULL, "seatLineLeaseUntil" = NULL`,
      where: Prisma.sql`"seatLineLeaseToken" = ${token}`,
    });
  }
}

/** The seat line while `token` still holds it. */
function heldBy({ token, now }: { token: string; now: Instant }): Prisma.Sql {
  return Prisma.sql`"seatLineLeaseToken" = ${token} AND "seatLineLeaseUntil" > ${toDate(now)}`;
}

/** The subscription while `record` is still its pending repair. */
function sameRepair({ id, record }: { id: string; record: SeatRepairRecord }) {
  return {
    id,
    seatRepairQuantity: record.quantity,
    seatRepairLiftedQuantity: record.liftedQuantity,
    seatRepairSince: toDate(record.since),
  };
}

/** The pending writes a row holds: one record, or none. */
function seatLineWritesOf(row: {
  seatLineWriteQuantities: number[];
  seatLineWriteSince: Date | null;
  seatLineWriteAt: Date | null;
}): SeatLineWrite[] {
  if (row.seatLineWriteSince === null || row.seatLineWriteAt === null) return [];
  return [
    {
      quantities: row.seatLineWriteQuantities,
      since: fromDate(row.seatLineWriteSince),
      at: fromDate(row.seatLineWriteAt),
    },
  ];
}
