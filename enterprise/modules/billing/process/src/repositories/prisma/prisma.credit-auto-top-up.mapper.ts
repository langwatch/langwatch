// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { autoTopUpEndReasonSchema, currencySchema } from "@langwatch/enterprise-billing-contract";
import { skipTenantCheck } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { Temporal, type Instant } from "@langwatch/time";

import {
  autoTopUpAgreementStatusSchema,
  autoTopUpAttemptStatusSchema,
  type AutoTopUpAgreementRecord,
  type AutoTopUpAttemptRecord,
} from "../credit-auto-top-up.repository.ts";

export type AutoTopUpTables = Pick<
  PrismaClient,
  "creditAutoTopUpAgreement" | "creditAutoTopUpAttempt"
>;
export type AutoTopUpDatabase = AutoTopUpTables & Pick<PrismaClient, "$transaction">;
export type AutoTopUpTransaction = Parameters<Parameters<AutoTopUpDatabase["$transaction"]>[0]>[0];

type AgreementRow = Awaited<
  ReturnType<AutoTopUpTables["creditAutoTopUpAgreement"]["findFirstOrThrow"]>
>;
type AttemptRow = Awaited<
  ReturnType<AutoTopUpTables["creditAutoTopUpAttempt"]["findFirstOrThrow"]>
>;

export const OPEN_STATUSES = ["on", "paused"];

const instantOf = (date: Date): Instant => Temporal.Instant.fromEpochMilliseconds(date.getTime());

export function agreementOf(row: AgreementRow): AutoTopUpAgreementRecord {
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

export function attemptOf(row: AttemptRow): AutoTopUpAttemptRecord {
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

/** The open agreement first, then newest first: a pre-lock clock never hides the one on. */
export function currentFirst(rows: AgreementRow[]): AutoTopUpAgreementRecord[] {
  const open = (row: AgreementRow) => (OPEN_STATUSES.includes(row.status) ? 0 : 1);
  return rows
    .toSorted(
      (a, b) =>
        open(a) - open(b) || b.agreedAt.getTime() - a.agreedAt.getTime() || (a.id < b.id ? 1 : -1),
    )
    .map(agreementOf);
}

/** Rolls a write back when a condition after its first statement no longer holds. */
export class Refused extends Error {}

/** Rolls `write` back and answers `refused` when it throws {@link Refused}. */
export async function unlessRefused<T>(write: Promise<T>, refused: T): Promise<T> {
  return write.catch((error: unknown) => {
    if (error instanceof Refused) return refused;
    throw error;
  });
}

export function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

/** One organisation's auto top-up writes run one at a time, until the transaction ends. */
export async function lockOrganization({
  tx,
  organizationId,
}: {
  tx: AutoTopUpTransaction;
  organizationId: string;
}): Promise<void> {
  await tx.$executeRaw` ${skipTenantCheck({
    // Advisory-lock helper, the key names one organisation's auto top-up agreements.
    SKIP_TENANT_CHECK: true,
  })}
SELECT pg_advisory_xact_lock(hashtextextended(${`credit-auto-top-up:${organizationId}`}, 0))`;
}
