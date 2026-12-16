// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { AutoTopUpEndReason } from "@langwatch/enterprise-billing-contract";
import { generate } from "@langwatch/ksuid";
import { toDate, type Instant } from "@langwatch/time";

import type {
  AutoTopUpAgreementNew,
  AutoTopUpAgreementRecord,
  AutoTopUpAgreementRecorded,
} from "../credit-auto-top-up.repository.ts";
import { PrismaCreditAutoTopUpAttemptStore } from "./prisma.credit-auto-top-up-attempt.store.ts";
import {
  agreementOf,
  type AutoTopUpDatabase,
  type AutoTopUpTables,
  currentFirst,
  isUniqueViolation,
  lockOrganization,
  OPEN_STATUSES,
  Refused,
  unlessRefused,
} from "./prisma.credit-auto-top-up.mapper.ts";

/** Auto top-up over its two tables; every state change is a conditional write under the org lock. */
export class PrismaCreditAutoTopUpRepository extends PrismaCreditAutoTopUpAttemptStore {
  private constructor(prisma: AutoTopUpDatabase) {
    super(prisma);
  }

  static create(prisma: AutoTopUpDatabase): PrismaCreditAutoTopUpRepository {
    return new PrismaCreditAutoTopUpRepository(prisma);
  }

  async recordAgreement(input: AutoTopUpAgreementNew): Promise<AutoTopUpAgreementRecorded> {
    const replay = (agreement: AutoTopUpAgreementRecord): AutoTopUpAgreementRecorded => ({
      agreement,
      recorded: false,
      replaced: [],
      superseded: null,
    });
    const existing = await this.#bySession(input.stripeCheckoutSessionId);
    if (existing) return replay(existing);
    try {
      return await this.prisma.$transaction(async (tx) => {
        await lockOrganization({ tx, organizationId: input.organizationId });
        const { organizationId } = input;
        const open = await tx.creditAutoTopUpAgreement.findMany({
          where: { organizationId, status: { in: OPEN_STATUSES } },
        });
        const agreedAt = toDate(input.agreedAt);
        // A checkout delivered late never replaces consent given after it, even ended, or a
        // turn-off after it; a turned-off agreement counts from its turn-off only.
        const newer =
          open.find((row) => row.agreedAt.getTime() > agreedAt.getTime()) ??
          (await tx.creditAutoTopUpAgreement.findFirst({
            where: {
              organizationId,
              OR: [
                { endReason: { not: "turned_off" }, agreedAt: { gt: agreedAt } },
                { endReason: "turned_off", endedAt: { gt: agreedAt } },
              ],
            },
          }));
        const ended = { status: "ended", endReason: "replaced", endedAt: agreedAt };
        const row = await tx.creditAutoTopUpAgreement.create({
          data: {
            ...input,
            ...(newer ? { ...ended, endedByUserId: input.agreedByUserId } : {}),
            id: generate("autotopup").toString(),
            agreedAt,
          },
        });
        if (newer) {
          return {
            agreement: agreementOf(row),
            recorded: true,
            replaced: [],
            superseded: agreementOf(newer),
          };
        }
        const replaced: AutoTopUpAgreementRecord[] = [];
        for (const each of open) {
          // Still open in the write too: a turn-off that landed after the read keeps its stamp.
          const { count } = await tx.creditAutoTopUpAgreement.updateMany({
            where: { id: each.id, organizationId, status: { in: OPEN_STATUSES } },
            data: {
              ...ended,
              endedByUserId: input.agreedByUserId,
              inFlightAttemptId: null,
              confirmMailPending: false,
            },
          });
          if (count === 1) replaced.push(agreementOf(each));
        }
        return { agreement: agreementOf(row), recorded: true, replaced, superseded: null };
      });
    } catch (error) {
      // A replay racing this one won: its write stands and this one rolled back whole.
      if (!isUniqueViolation(error)) throw error;
      const winner = await this.#bySession(input.stripeCheckoutSessionId);
      if (!winner) throw error;
      return replay(winner);
    }
  }

  async findAgreements({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<AutoTopUpAgreementRecord[]> {
    return currentFirst(
      await this.prisma.creditAutoTopUpAgreement.findMany({ where: { organizationId } }),
    );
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
          { status: "paused", confirmMailPending: true },
          { status: "on", inFlightAttemptId: { not: null } },
        ],
      },
      orderBy: { id: "asc" },
      take: limit,
    });
    return rows.map(agreementOf);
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
      data: { status: "on", pausedAt: null, inFlightAttemptId: null, confirmMailPending: false },
    });
  }

  async end({
    organizationId,
    agreementId,
    reason,
    at,
    byUserId,
    pausedBy,
  }: {
    organizationId: string;
    agreementId: string;
    reason: AutoTopUpEndReason;
    at: Instant;
    byUserId: string | null;
    pausedBy?: string;
  }): Promise<boolean> {
    const data = {
      status: "ended",
      endReason: reason,
      endedAt: toDate(at),
      endedByUserId: byUserId,
      inFlightAttemptId: null,
      confirmMailPending: false,
    };
    if (!pausedBy) {
      return this.#swap({
        where: { id: agreementId, organizationId, status: { in: OPEN_STATUSES } },
        data,
      });
    }
    const write = this.prisma.$transaction(async (tx) => {
      await lockOrganization({ tx, organizationId });
      const ended = await tx.creditAutoTopUpAgreement.updateMany({
        where: { id: agreementId, organizationId, status: "paused", inFlightAttemptId: pausedBy },
        data,
      });
      if (ended.count !== 1) return false;
      // Paid before its resume was written: the throw rolls the end back, so it goes on again.
      const paid = await tx.creditAutoTopUpAttempt.count({
        where: { id: pausedBy, organizationId, status: "paid" },
      });
      if (paid > 0) throw new Refused();
      return true;
    });
    return unlessRefused(write, false);
  }

  async confirmMailSent({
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
      data: { confirmMailPending: false },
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
    where: { organizationId: string };
  }): Promise<boolean> {
    // Prisma's updateMany reads, then writes by id: only the lock makes the condition hold.
    return this.prisma.$transaction(async (tx) => {
      await lockOrganization({ tx, organizationId: where.organizationId });
      const { count } = await tx.creditAutoTopUpAgreement.updateMany({ where, data });
      return count === 1;
    });
  }
}
