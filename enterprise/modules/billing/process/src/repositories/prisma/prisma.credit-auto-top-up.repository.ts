// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import {
  autoTopUpEndReasonSchema,
  currencySchema,
  type AutoTopUpEndReason,
} from "@langwatch/enterprise-billing-contract";
import { generate } from "@langwatch/ksuid";
import { skipTenantCheck } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { Temporal, toDate, type Instant } from "@langwatch/time";

import {
  CreditAutoTopUpRepository,
  autoTopUpAgreementStatusSchema,
  autoTopUpAttemptStatusSchema,
  type AutoTopUpAgreementNew,
  type AutoTopUpAgreementRecord,
  type AutoTopUpAttemptNew,
  type AutoTopUpAttemptPatch,
  type AutoTopUpAttemptRecord,
} from "../credit-auto-top-up.repository.ts";

type AutoTopUpTables = Pick<PrismaClient, "creditAutoTopUpAgreement" | "creditAutoTopUpAttempt">;
type AutoTopUpDatabase = AutoTopUpTables & Pick<PrismaClient, "$transaction">;

type AgreementRow = Awaited<
  ReturnType<AutoTopUpTables["creditAutoTopUpAgreement"]["findFirstOrThrow"]>
>;
type AttemptRow = Awaited<
  ReturnType<AutoTopUpTables["creditAutoTopUpAttempt"]["findFirstOrThrow"]>
>;

const instantOf = (date: Date): Instant => Temporal.Instant.fromEpochMilliseconds(date.getTime());

function agreementOf(row: AgreementRow): AutoTopUpAgreementRecord {
  return {
    ...row,
    status: autoTopUpAgreementStatusSchema.parse(row.status),
    chargedCurrency: currencySchema.parse(row.chargedCurrency),
    agreedAt: instantOf(row.agreedAt),
    pausedAt: row.pausedAt ? instantOf(row.pausedAt) : null,
    endedAt: row.endedAt ? instantOf(row.endedAt) : null,
    endReason: row.endReason === null ? null : autoTopUpEndReasonSchema.parse(row.endReason),
  };
}

function attemptOf(row: AttemptRow): AutoTopUpAttemptRecord {
  return {
    id: row.id,
    agreementId: row.agreementId,
    organizationId: row.organizationId,
    amountUsdCents: row.amountUsdCents,
    chargedAmountMinor: row.chargedAmountMinor,
    chargedCurrency: currencySchema.parse(row.chargedCurrency),
    status: autoTopUpAttemptStatusSchema.parse(row.status),
    stripeInvoiceId: row.stripeInvoiceId,
    confirmUrl: row.confirmUrl,
    failureCode: row.failureCode,
    startedAt: instantOf(row.startedAt),
    settledAt: row.settledAt ? instantOf(row.settledAt) : null,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

const OPEN_STATUSES = ["on", "paused"];

/** Rolls a pause back when its attempt was settled before the write. */
class PauseRefused extends Error {}

type Transaction = Parameters<Parameters<AutoTopUpDatabase["$transaction"]>[0]>[0];

/** One organisation's agreement writes run one at a time, until the transaction ends. */
async function lockOrganization({
  tx,
  organizationId,
}: {
  tx: Transaction;
  organizationId: string;
}): Promise<void> {
  await tx.$executeRaw` ${skipTenantCheck({
    // Advisory-lock helper, the key names one organisation's auto top-up agreements.
    SKIP_TENANT_CHECK: true,
  })}
SELECT pg_advisory_xact_lock(hashtextextended(${`credit-auto-top-up:${organizationId}`}, 0))`;
}

/** Auto top-up over its two tables; every state change is one conditional updateMany. */
export class PrismaCreditAutoTopUpRepository extends CreditAutoTopUpRepository {
  private constructor(private readonly prisma: AutoTopUpDatabase) {
    super();
  }

  static create(prisma: AutoTopUpDatabase): PrismaCreditAutoTopUpRepository {
    return new PrismaCreditAutoTopUpRepository(prisma);
  }

  async recordAgreement(input: AutoTopUpAgreementNew): Promise<{
    agreement: AutoTopUpAgreementRecord;
    recorded: boolean;
    replaced: AutoTopUpAgreementRecord[];
  }> {
    const existing = await this.#bySession(input.stripeCheckoutSessionId);
    if (existing) return { agreement: existing, recorded: false, replaced: [] };
    try {
      return await this.prisma.$transaction(async (tx) => {
        await lockOrganization({ tx, organizationId: input.organizationId });
        // Read before ending: the caller voids each one's waiting invoice by its attempt.
        const open = await tx.creditAutoTopUpAgreement.findMany({
          where: { organizationId: input.organizationId, status: { in: OPEN_STATUSES } },
        });
        await tx.creditAutoTopUpAgreement.updateMany({
          where: { id: { in: open.map((row) => row.id) }, organizationId: input.organizationId },
          data: {
            status: "ended",
            endReason: "replaced",
            endedAt: toDate(input.agreedAt),
            endedByUserId: input.agreedByUserId,
            inFlightAttemptId: null,
          },
        });
        const row = await tx.creditAutoTopUpAgreement.create({
          data: {
            ...input,
            id: generate("autotopup").toString(),
            agreedAt: toDate(input.agreedAt),
          },
        });
        return { agreement: agreementOf(row), recorded: true, replaced: open.map(agreementOf) };
      });
    } catch (error) {
      // A replay racing this one won: its write stands and this one rolled back whole.
      if (!isUniqueViolation(error)) throw error;
      const winner = await this.#bySession(input.stripeCheckoutSessionId);
      if (!winner) throw error;
      return { agreement: winner, recorded: false, replaced: [] };
    }
  }

  async findAgreements({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<AutoTopUpAgreementRecord[]> {
    const rows = await this.prisma.creditAutoTopUpAgreement.findMany({
      where: { organizationId },
      orderBy: [{ agreedAt: "desc" }, { id: "desc" }],
    });
    return rows.map(agreementOf);
  }

  async findNeedingSweep({
    pausedBefore,
    afterId,
    limit,
  }: {
    pausedBefore: Instant;
    afterId: string | null;
    limit: number;
  }): Promise<AutoTopUpAgreementRecord[]> {
    const rows = await this.prisma.creditAutoTopUpAgreement.findMany({
      where: {
        ...(afterId ? { id: { gt: afterId } } : {}),
        OR: [
          { status: "paused", pausedAt: { lt: toDate(pausedBefore) } },
          { status: "on", inFlightAttemptId: { not: null } },
        ],
      },
      orderBy: { id: "asc" },
      take: limit,
    });
    return rows.map(agreementOf);
  }

  async claimAttempt({
    organizationId,
    agreementId,
    attempt,
  }: {
    organizationId: string;
    agreementId: string;
    attempt: AutoTopUpAttemptNew;
  }): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      // The same lock as a replacement: a claim lands before its snapshot or finds nothing on.
      await lockOrganization({ tx, organizationId });
      const { count } = await tx.creditAutoTopUpAgreement.updateMany({
        where: { id: agreementId, organizationId, status: "on", inFlightAttemptId: null },
        data: { inFlightAttemptId: attempt.id },
      });
      if (count !== 1) return false;
      await tx.creditAutoTopUpAttempt.create({
        data: { ...attempt, agreementId, organizationId, startedAt: toDate(attempt.startedAt) },
      });
      return true;
    });
  }

  async releaseClaim({
    organizationId,
    agreementId,
    attemptId,
  }: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
  }): Promise<boolean> {
    return this.#swap({
      where: { id: agreementId, organizationId, inFlightAttemptId: attemptId },
      data: { inFlightAttemptId: null },
    });
  }

  async pauseForConfirmation({
    organizationId,
    agreementId,
    attemptId,
    failureCode,
    at,
  }: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
    failureCode: string | null;
    at: Instant;
  }): Promise<boolean> {
    return this.prisma
      .$transaction(async (tx) => {
        const paused = await tx.creditAutoTopUpAgreement.updateMany({
          where: { id: agreementId, organizationId, status: "on", inFlightAttemptId: attemptId },
          data: { status: "paused", pausedAt: toDate(at) },
        });
        if (paused.count !== 1) return false;
        const marked = await tx.creditAutoTopUpAttempt.updateMany({
          where: { id: attemptId, organizationId, status: "charging" },
          data: { status: "needs_confirmation", failureCode },
        });
        // Settled meanwhile: the throw rolls the pause back, so a paid agreement stays on.
        if (marked.count !== 1) throw new PauseRefused();
        return true;
      })
      .catch((error: unknown) => {
        if (error instanceof PauseRefused) return false;
        throw error;
      });
  }

  async resume({
    organizationId,
    agreementId,
    attemptId,
  }: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
  }): Promise<boolean> {
    return this.#swap({
      where: { id: agreementId, organizationId, status: "paused", inFlightAttemptId: attemptId },
      data: { status: "on", pausedAt: null, inFlightAttemptId: null },
    });
  }

  async end({
    organizationId,
    agreementId,
    reason,
    at,
    byUserId,
  }: {
    organizationId: string;
    agreementId: string;
    reason: AutoTopUpEndReason;
    at: Instant;
    byUserId: string | null;
  }): Promise<boolean> {
    return this.#swap({
      where: { id: agreementId, organizationId, status: { in: OPEN_STATUSES } },
      data: {
        status: "ended",
        endReason: reason,
        endedAt: toDate(at),
        endedByUserId: byUserId,
        inFlightAttemptId: null,
      },
    });
  }

  async claimLimitNotice({
    organizationId,
    agreementId,
    month,
  }: {
    organizationId: string;
    agreementId: string;
    month: string;
  }): Promise<boolean> {
    return this.#swap({
      where: {
        id: agreementId,
        organizationId,
        OR: [{ limitNoticeMonth: null }, { limitNoticeMonth: { not: month } }],
      },
      data: { limitNoticeMonth: month },
    });
  }

  async releaseLimitNotice({
    organizationId,
    agreementId,
    month,
  }: {
    organizationId: string;
    agreementId: string;
    month: string;
  }): Promise<void> {
    await this.#swap({
      where: { id: agreementId, organizationId, limitNoticeMonth: month },
      data: { limitNoticeMonth: null },
    });
  }

  async findAttemptsCountingFrom({
    organizationId,
    monthStart,
  }: {
    organizationId: string;
    monthStart: Instant;
  }): Promise<AutoTopUpAttemptRecord[]> {
    const since = toDate(monthStart);
    const rows = await this.prisma.creditAutoTopUpAttempt.findMany({
      where: {
        organizationId,
        OR: [
          { startedAt: { gte: since } },
          { settledAt: { gte: since } },
          { status: { in: ["charging", "needs_confirmation"] } },
        ],
      },
      orderBy: [{ startedAt: "asc" }, { id: "asc" }],
    });
    return rows.map(attemptOf);
  }

  async findAttempt({
    organizationId,
    id,
  }: {
    organizationId: string;
    id: string;
  }): Promise<AutoTopUpAttemptRecord[]> {
    const rows = await this.prisma.creditAutoTopUpAttempt.findMany({
      where: { organizationId, id },
    });
    return rows.map(attemptOf);
  }

  async findAttemptByInvoice({
    stripeInvoiceId,
  }: {
    stripeInvoiceId: string;
  }): Promise<AutoTopUpAttemptRecord[]> {
    const rows = await this.prisma.creditAutoTopUpAttempt.findMany({
      where: { stripeInvoiceId },
    });
    return rows.map(attemptOf);
  }

  async updateAttempt({
    organizationId,
    id,
    patch,
  }: {
    organizationId: string;
    id: string;
    patch: AutoTopUpAttemptPatch;
  }): Promise<void> {
    const { settledAt, ...rest } = patch;
    await this.prisma.creditAutoTopUpAttempt.updateMany({
      where: { organizationId, id },
      data: {
        ...rest,
        ...(settledAt === undefined ? {} : { settledAt: settledAt ? toDate(settledAt) : null }),
      },
    });
  }

  async #bySession(stripeCheckoutSessionId: string): Promise<AutoTopUpAgreementRecord | null> {
    const row = await this.prisma.creditAutoTopUpAgreement.findUnique({
      where: { stripeCheckoutSessionId },
    });
    return row ? agreementOf(row) : null;
  }

  async #swap({
    where,
    data,
  }: Parameters<AutoTopUpTables["creditAutoTopUpAgreement"]["updateMany"]>[0] & {
    where: object;
  }): Promise<boolean> {
    const { count } = await this.prisma.creditAutoTopUpAgreement.updateMany({ where, data });
    return count === 1;
  }
}
