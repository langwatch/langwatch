// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { currencySchema } from "@langwatch/enterprise-billing-contract";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { Temporal, toDate, type Instant } from "@langwatch/time";

import {
  CreditPurchaseRepository,
  creditPurchaseStateSchema,
  type CreditPurchasePaid,
  type CreditPurchaseRecord,
} from "../credit-purchase.repository.ts";

type CreditPurchaseTable = Pick<PrismaClient, "creditPurchase">;
type CreditPurchaseDatabase = CreditPurchaseTable & Pick<PrismaClient, "$transaction">;

type CreditPurchaseRow = Awaited<
  ReturnType<CreditPurchaseTable["creditPurchase"]["findFirstOrThrow"]>
>;

const instantOf = (date: Date): Instant => Temporal.Instant.fromEpochMilliseconds(date.getTime());

function toRecord(row: CreditPurchaseRow): CreditPurchaseRecord {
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
    paysStrict: row.paysStrict,
    purchasedAt: instantOf(row.purchasedAt),
    expiresAt: instantOf(row.expiresAt),
    state: creditPurchaseStateSchema.parse(row.state),
    disputedAt: row.disputedAt ? instantOf(row.disputedAt) : null,
    keptAt: row.keptAt ? instantOf(row.keptAt) : null,
    refundedAt: row.refundedAt ? instantOf(row.refundedAt) : null,
    depletionNoticeSentAt: row.depletionNoticeSentAt ? instantOf(row.depletionNoticeSentAt) : null,
  };
}

/** The credits purchases over their own table; the checkout session id is unique. */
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
    // ON CONFLICT DO NOTHING: two deliveries racing on one session keep one row.
    const { count } = await this.prisma.creditPurchase.createMany({
      data: [
        {
          ...input,
          purchasedAt: toDate(input.purchasedAt),
          expiresAt: toDate(input.expiresAt),
          ...(standing
            ? {
                state: standing.state,
                disputedAt: standing.disputedAt ? toDate(standing.disputedAt) : null,
                keptAt: standing.keptAt ? toDate(standing.keptAt) : null,
                refundedAt: standing.refundedAt ? toDate(standing.refundedAt) : null,
              }
            : {}),
        },
      ],
      skipDuplicates: true,
    });
    const row = await this.prisma.creditPurchase.findUniqueOrThrow({
      where: { stripeCheckoutSessionId: input.stripeCheckoutSessionId },
    });
    return { purchase: toRecord(row), recorded: count === 1 };
  }

  async findByOrganization({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<CreditPurchaseRecord[]> {
    const rows = await this.prisma.creditPurchase.findMany({
      where: { organizationId },
      orderBy: [{ purchasedAt: "asc" }, { id: "asc" }],
    });
    return rows.map(toRecord);
  }

  async findByPaymentIntent({
    stripePaymentIntentId,
  }: {
    stripePaymentIntentId: string;
  }): Promise<CreditPurchaseRecord[]> {
    const rows = await this.prisma.creditPurchase.findMany({
      where: { stripePaymentIntentId },
      orderBy: [{ purchasedAt: "asc" }, { id: "asc" }],
    });
    return rows.map(toRecord);
  }

  async markDisputed({
    stripePaymentIntentId,
    at,
  }: {
    stripePaymentIntentId: string;
    at: Instant;
  }): Promise<CreditPurchaseRecord[]> {
    return this.stamp({
      stripePaymentIntentId,
      where: { disputedAt: null },
      data: { disputedAt: toDate(at), state: "disputed" },
    });
  }

  async markKept({
    stripePaymentIntentId,
    at,
  }: {
    stripePaymentIntentId: string;
    at: Instant;
  }): Promise<CreditPurchaseRecord[]> {
    // Undisputed rows first: an opening that commits between the two is seen by the second.
    return this.prisma.$transaction(async (tx) => {
      // A win seen before its dispute opened: a dispute of no length, so the later opening is inert.
      const unseen = await this.stamp({
        db: tx,
        stripePaymentIntentId,
        where: { disputedAt: null, keptAt: null, refundedAt: null },
        data: { disputedAt: toDate(at), keptAt: toDate(at), state: "kept" },
      });
      const kept = await this.stamp({
        db: tx,
        stripePaymentIntentId,
        where: { disputedAt: { not: null }, keptAt: null, refundedAt: null },
        data: { keptAt: toDate(at), state: "kept" },
      });
      return [...kept, ...unseen];
    });
  }

  async markRefunded({
    stripePaymentIntentId,
    at,
  }: {
    stripePaymentIntentId: string;
    at: Instant;
  }): Promise<CreditPurchaseRecord[]> {
    return this.stamp({
      stripePaymentIntentId,
      where: { refundedAt: null },
      data: { refundedAt: toDate(at), state: "refunded_by_stripe" },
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

  /** One statement: only rows still unstamped change, and only those come back. */
  private async stamp({
    db = this.prisma,
    stripePaymentIntentId,
    where,
    data,
  }: {
    db?: CreditPurchaseTable;
    stripePaymentIntentId: string;
    where: { disputedAt?: null | { not: null }; keptAt?: null; refundedAt?: null };
    data: { state: string; disputedAt?: Date; keptAt?: Date; refundedAt?: Date };
  }): Promise<CreditPurchaseRecord[]> {
    const rows = await db.creditPurchase.updateManyAndReturn({
      where: { stripePaymentIntentId, ...where },
      data,
    });
    return rows
      .toSorted(
        (a, b) => a.purchasedAt.getTime() - b.purchasedAt.getTime() || a.id.localeCompare(b.id),
      )
      .map(toRecord);
  }
}
