// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { currencySchema } from "@langwatch/enterprise-billing-contract";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { nowInstant, Temporal, toDate, type Instant } from "@langwatch/time";

import {
  creditPurchaseStateOf,
  disputeWriteOf,
  type DisputeWritten,
} from "../../rules/credit-dispute.rules.ts";
import {
  CreditPurchaseRepository,
  type CreditDisputesMark,
  type CreditPurchaseDispute,
  type CreditPurchasePaid,
  type CreditPurchaseRecord,
  type CreditPurchaseStanding,
} from "../credit-purchase.repository.ts";

type CreditPurchaseTables = Pick<PrismaClient, "creditPurchase" | "creditPurchaseDispute">;
type CreditPurchaseDatabase = CreditPurchaseTables & Pick<PrismaClient, "$transaction">;

type CreditPurchaseRow = Awaited<
  ReturnType<CreditPurchaseTables["creditPurchase"]["findFirstOrThrow"]>
>;
type CreditPurchaseDisputeRow = Awaited<
  ReturnType<CreditPurchaseTables["creditPurchaseDispute"]["findFirstOrThrow"]>
>;

const instantOf = (date: Date): Instant => Temporal.Instant.fromEpochMilliseconds(date.getTime());

function disputeOf(row: CreditPurchaseDisputeRow): CreditPurchaseDispute {
  return {
    stripeDisputeId: row.stripeDisputeId,
    disputedAt: instantOf(row.disputedAt),
    keptAt: row.keptAt ? instantOf(row.keptAt) : null,
  };
}

function toRecord(
  row: CreditPurchaseRow,
  rows: readonly CreditPurchaseDisputeRow[],
): CreditPurchaseRecord {
  const disputes = rows
    .filter((each) => each.creditPurchaseId === row.id)
    .toSorted(
      (a, b) =>
        a.disputedAt.getTime() - b.disputedAt.getTime() ||
        a.stripeDisputeId.localeCompare(b.stripeDisputeId),
    )
    .map(disputeOf);
  const disputedAt = row.disputedAt ? instantOf(row.disputedAt) : null;
  const keptAt = row.keptAt ? instantOf(row.keptAt) : null;
  const refundedAt = row.refundedAt ? instantOf(row.refundedAt) : null;
  return {
    id: row.id,
    organizationId: row.organizationId,
    amountUsdCents: row.amountUsdCents,
    chargedAmountMinor: row.chargedAmountMinor,
    chargedCurrency: currencySchema.parse(row.chargedCurrency),
    stripeCheckoutSessionId: row.stripeCheckoutSessionId,
    stripePaymentIntentId: row.stripePaymentIntentId,
    stripeInvoiceId: row.stripeInvoiceId,
    purchasedByUserId: row.purchasedByUserId,
    purchasedAt: instantOf(row.purchasedAt),
    expiresAt: instantOf(row.expiresAt),
    state: creditPurchaseStateOf({ refundedAt, disputedAt, keptAt, disputes }),
    disputedAt,
    keptAt,
    refundedAt,
    depletionNoticeSentAt: row.depletionNoticeSentAt ? instantOf(row.depletionNoticeSentAt) : null,
    disputes,
  };
}

const dateOrNull = (at: Instant | null) => (at ? toDate(at) : null);

/** The purchase columns a standing Stripe reported first is written with. */
function standingColumnsOf(standing: CreditPurchaseStanding) {
  return {
    state: standing.state,
    disputedAt: dateOrNull(standing.disputedAt),
    keptAt: dateOrNull(standing.keptAt),
    refundedAt: dateOrNull(standing.refundedAt),
  };
}

/** One dispute write to apply on one locked purchase row, inside its payment's transaction. */
type DisputeWriteOn = {
  tx: CreditPurchaseTables;
  row: CreditPurchaseRow;
  stripePaymentIntentId: string;
  write: DisputeWritten;
};

const oldestFirst = (a: CreditPurchaseRow, b: CreditPurchaseRow) =>
  a.purchasedAt.getTime() - b.purchasedAt.getTime() || a.id.localeCompare(b.id);

/** The credits purchases and their disputes over their own tables; the checkout session is unique. */
export class PrismaCreditPurchaseRepository extends CreditPurchaseRepository {
  private constructor(private readonly prisma: CreditPurchaseDatabase) {
    super();
  }

  static create(prisma: CreditPurchaseDatabase): PrismaCreditPurchaseRepository {
    return new PrismaCreditPurchaseRepository(prisma);
  }

  async recordPaid({
    standing,
    ...input
  }: CreditPurchasePaid): Promise<{ purchase: CreditPurchaseRecord; recorded: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      // ON CONFLICT DO NOTHING: two deliveries racing on one session keep one row.
      const { count } = await tx.creditPurchase.createMany({
        data: [
          {
            ...input,
            purchasedAt: toDate(input.purchasedAt),
            expiresAt: toDate(input.expiresAt),
            ...(standing ? standingColumnsOf(standing) : {}),
          },
        ],
        skipDuplicates: true,
      });
      const row = await tx.creditPurchase.findUniqueOrThrow({
        where: { stripeCheckoutSessionId: input.stripeCheckoutSessionId },
      });
      const { stripePaymentIntentId } = row;
      if (count === 1 && stripePaymentIntentId && standing?.disputes.length) {
        await tx.creditPurchaseDispute.createMany({
          data: standing.disputes.map((dispute) => ({
            organizationId: row.organizationId,
            creditPurchaseId: row.id,
            stripePaymentIntentId,
            stripeDisputeId: dispute.stripeDisputeId,
            disputedAt: toDate(dispute.disputedAt),
            keptAt: dispute.keptAt ? toDate(dispute.keptAt) : null,
          })),
          skipDuplicates: true,
        });
      }
      const disputes = await tx.creditPurchaseDispute.findMany({
        where: { organizationId: row.organizationId, creditPurchaseId: row.id },
      });
      return { purchase: toRecord(row, disputes), recorded: count === 1 };
    });
  }

  async findByOrganization({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<CreditPurchaseRecord[]> {
    const [rows, disputes] = await Promise.all([
      this.prisma.creditPurchase.findMany({
        where: { organizationId },
        orderBy: [{ purchasedAt: "asc" }, { id: "asc" }],
      }),
      this.prisma.creditPurchaseDispute.findMany({ where: { organizationId } }),
    ]);
    return rows.map((row) => toRecord(row, disputes));
  }

  async findByPaymentIntent({
    stripePaymentIntentId,
  }: {
    stripePaymentIntentId: string;
  }): Promise<CreditPurchaseRecord[]> {
    return this.readPayment({ db: this.prisma, stripePaymentIntentId });
  }

  async markDisputes({
    stripePaymentIntentId,
    disputes,
    at,
  }: CreditDisputesMark): Promise<CreditPurchaseRecord[]> {
    return this.underLock({ stripePaymentIntentId }, async ({ tx, row }) => {
      let changed = false;
      for (const mark of disputes) {
        // Read again each time: an earlier dispute in this batch may have stamped the purchase.
        const fresh = await tx.creditPurchase.findFirstOrThrow({
          where: { id: row.id, stripePaymentIntentId },
        });
        const stored = await tx.creditPurchaseDispute.findMany({
          where: { stripePaymentIntentId, creditPurchaseId: row.id },
        });
        const write = disputeWriteOf({
          purchase: toRecord(fresh, stored),
          disputes: stored.map(disputeOf),
          mark,
          at,
        });
        if (write.outcome === "unchanged") continue;
        await this.applied({ tx, row: fresh, stripePaymentIntentId, write });
        changed = true;
      }
      return changed;
    });
  }

  /** Writes one dispute mark's row and purchase patch, as `disputeWriteOf` decided them. */
  private async applied({ tx, row, stripePaymentIntentId, write }: DisputeWriteOn): Promise<void> {
    const { dispute, purchase } = write;
    const where = {
      stripePaymentIntentId,
      creditPurchaseId: row.id,
      stripeDisputeId: dispute.stripeDisputeId,
    };
    if (write.created) {
      await tx.creditPurchaseDispute.createMany({
        data: [
          {
            ...where,
            organizationId: row.organizationId,
            disputedAt: toDate(dispute.disputedAt),
            keptAt: dateOrNull(dispute.keptAt),
          },
        ],
        skipDuplicates: true,
      });
    } else {
      await tx.creditPurchaseDispute.updateMany({
        where: { ...where, keptAt: null },
        data: { keptAt: dateOrNull(dispute.keptAt) },
      });
    }
    if (purchase === null) return;
    await tx.creditPurchase.updateMany({
      where: { id: row.id, stripePaymentIntentId },
      data: {
        ...(purchase.disputedAt ? { disputedAt: toDate(purchase.disputedAt) } : {}),
        ...(purchase.keptAt ? { keptAt: toDate(purchase.keptAt) } : {}),
        ...(purchase.state ? { state: purchase.state } : {}),
      },
    });
  }

  async markRefunded({
    stripePaymentIntentId,
    at,
  }: {
    stripePaymentIntentId: string;
    at: Instant;
  }): Promise<CreditPurchaseRecord[]> {
    return this.underLock({ stripePaymentIntentId }, async ({ tx, row }) => {
      if (row.refundedAt) return false;
      await tx.creditPurchase.updateMany({
        where: { id: row.id, stripePaymentIntentId, refundedAt: null },
        data: { refundedAt: toDate(at), state: "refunded_by_stripe" },
      });
      return true;
    });
  }

  async markDepletionNoticeSent({
    organizationId,
    id,
    at,
  }: {
    organizationId: string;
    id: string;
    at: Instant;
  }): Promise<boolean> {
    const { count } = await this.prisma.creditPurchase.updateMany({
      where: { organizationId, id, depletionNoticeSentAt: null },
      data: { depletionNoticeSentAt: toDate(at) },
    });
    return count === 1;
  }

  /**
   * One transaction per payment: its purchase rows are locked first, so two marks on one payment
   * run one after the other (ADR-250 decision 18). Answers the purchases `stamp` changed.
   */
  private async underLock(
    { stripePaymentIntentId }: { stripePaymentIntentId: string },
    stamp: (input: { tx: CreditPurchaseTables; row: CreditPurchaseRow }) => Promise<boolean>,
  ): Promise<CreditPurchaseRecord[]> {
    return this.prisma.$transaction(async (tx) => {
      // An update locks the payment's rows until commit, as SELECT ... FOR UPDATE would.
      const lock = () =>
        tx.creditPurchase.updateMany({
          where: { stripePaymentIntentId },
          data: { updatedAt: toDate(nowInstant()) },
        });
      const { count } = await lock();
      const rows = await tx.creditPurchase.findMany({ where: { stripePaymentIntentId } });
      // A purchase recorded between the two statements is not held yet: lock again before any read.
      if (rows.length > count) await lock();
      const stamped = new Set<string>();
      for (const row of rows.toSorted(oldestFirst)) {
        if (await stamp({ tx, row })) stamped.add(row.id);
      }
      if (stamped.size === 0) return [];
      const read = await this.readPayment({ db: tx, stripePaymentIntentId });
      return read.filter(({ id }) => stamped.has(id));
    });
  }

  private async readPayment({
    db,
    stripePaymentIntentId,
  }: {
    db: CreditPurchaseTables;
    stripePaymentIntentId: string;
  }): Promise<CreditPurchaseRecord[]> {
    // One after the other: inside a transaction the two reads share one connection.
    const rows = await db.creditPurchase.findMany({
      where: { stripePaymentIntentId },
      orderBy: [{ purchasedAt: "asc" }, { id: "asc" }],
    });
    const disputes = await db.creditPurchaseDispute.findMany({ where: { stripePaymentIntentId } });
    return rows.map((row) => toRecord(row, disputes));
  }
}
