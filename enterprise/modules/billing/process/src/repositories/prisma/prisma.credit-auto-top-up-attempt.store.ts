// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { toDate, type Instant } from "@langwatch/time";

import {
  AUTO_TOP_UP_WITHDRAWN,
  IN_FLIGHT_ATTEMPT_STATUSES,
} from "../../rules/credit-auto-top-up.rules.ts";
import {
  CreditAutoTopUpRepository,
  type AutoTopUpAgreementRecord,
  type AutoTopUpAttemptNew,
  type AutoTopUpAttemptPatch,
  type AutoTopUpAttemptRecord,
} from "../credit-auto-top-up.repository.ts";
import {
  attemptOf,
  type AutoTopUpDatabase,
  type AutoTopUpTransaction,
  currentFirst,
  lockOrganization,
  Refused,
  unlessRefused,
} from "./prisma.credit-auto-top-up.mapper.ts";

/** An attempt's life on its two tables: claimed, started, paused, settled, and the reads of it. */
export abstract class PrismaCreditAutoTopUpAttemptStore extends CreditAutoTopUpRepository {
  protected constructor(protected readonly prisma: AutoTopUpDatabase) {
    super();
  }

  async findOverview({
    organizationId,
    monthStart,
  }: {
    organizationId: string;
    monthStart: Instant;
  }): Promise<{ agreements: AutoTopUpAgreementRecord[]; attempts: AutoTopUpAttemptRecord[] }> {
    // One snapshot: a payment landing between two reads never shows a pause without its link.
    return this.prisma.$transaction(
      async (tx) => ({
        agreements: currentFirst(
          await tx.creditAutoTopUpAgreement.findMany({ where: { organizationId } }),
        ),
        attempts: await this.#countingFrom({ tx, organizationId, monthStart }),
      }),
      { isolationLevel: "RepeatableRead" },
    );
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
        data: {
          ...attempt,
          agreementId,
          organizationId,
          status: "claimed",
          startedAt: toDate(attempt.startedAt),
        },
      });
      return true;
    });
  }

  async startAttempt({
    organizationId,
    agreementId,
    attemptId,
  }: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
  }): Promise<"started" | "lost" | "busy"> {
    const write = this.prisma.$transaction(async (tx) => {
      await lockOrganization({ tx, organizationId });
      // A write, not a read: it waits for a turn-off or replacement and sees what it left.
      const held = await tx.creditAutoTopUpAgreement.updateMany({
        where: { id: agreementId, organizationId, status: "on", inFlightAttemptId: attemptId },
        data: { inFlightAttemptId: attemptId },
      });
      if (held.count !== 1) return "lost" as const;
      const other = await tx.creditAutoTopUpAttempt.findFirst({
        where: { organizationId, status: "charging", id: { not: attemptId } },
        select: { id: true },
      });
      if (other) return "busy" as const;
      const started = await tx.creditAutoTopUpAttempt.updateMany({
        where: { id: attemptId, organizationId, status: "claimed" },
        data: { status: "charging" },
      });
      if (started.count !== 1) throw new Refused();
      return "started" as const;
    });
    return unlessRefused(write, "lost" as const);
  }

  async withdrawClaim({
    organizationId,
    agreementId,
    attemptId,
    at,
  }: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
    at: Instant;
  }): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      // The start's lock order (organisation, agreement, attempt), so the two never deadlock.
      await lockOrganization({ tx, organizationId });
      // Only while still claimed: a claim started meanwhile may have reached Stripe.
      const withdrawn = await tx.creditAutoTopUpAttempt.updateMany({
        where: { id: attemptId, organizationId, status: "claimed" },
        data: { status: "voided", failureCode: AUTO_TOP_UP_WITHDRAWN, settledAt: toDate(at) },
      });
      if (withdrawn.count !== 1) return false;
      await tx.creditAutoTopUpAgreement.updateMany({
        where: { id: agreementId, organizationId, inFlightAttemptId: attemptId },
        data: { inFlightAttemptId: null },
      });
      return true;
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
    const write = this.prisma.$transaction(async (tx) => {
      await lockOrganization({ tx, organizationId });
      const paused = await tx.creditAutoTopUpAgreement.updateMany({
        where: { id: agreementId, organizationId, status: "on", inFlightAttemptId: attemptId },
        data: { status: "paused", pausedAt: toDate(at), confirmMailPending: true },
      });
      if (paused.count !== 1) return false;
      const marked = await tx.creditAutoTopUpAttempt.updateMany({
        where: { id: attemptId, organizationId, status: "charging" },
        data: { status: "needs_confirmation", failureCode },
      });
      // Settled meanwhile: the throw rolls the pause back, so a paid agreement stays on.
      if (marked.count !== 1) throw new Refused();
      return true;
    });
    return unlessRefused(write, false);
  }

  async findAttemptsCountingFrom({
    organizationId,
    monthStart,
  }: {
    organizationId: string;
    monthStart: Instant;
  }): Promise<AutoTopUpAttemptRecord[]> {
    return this.#countingFrom({ tx: this.prisma, organizationId, monthStart });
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
    // Under the lock, so it never lands between another write's read and its write.
    await this.prisma.$transaction(async (tx) => {
      await lockOrganization({ tx, organizationId });
      await tx.creditAutoTopUpAttempt.updateMany({
        where: { organizationId, id },
        data: {
          ...rest,
          ...(settledAt === undefined ? {} : { settledAt: settledAt ? toDate(settledAt) : null }),
        },
      });
    });
  }

  async #countingFrom({
    tx,
    organizationId,
    monthStart,
  }: {
    tx: Pick<AutoTopUpTransaction, "creditAutoTopUpAttempt">;
    organizationId: string;
    monthStart: Instant;
  }): Promise<AutoTopUpAttemptRecord[]> {
    const since = toDate(monthStart);
    const rows = await tx.creditAutoTopUpAttempt.findMany({
      where: {
        organizationId,
        OR: [
          { startedAt: { gte: since } },
          { settledAt: { gte: since } },
          { status: { in: [...IN_FLIGHT_ATTEMPT_STATUSES] } },
        ],
      },
      orderBy: [{ startedAt: "asc" }, { id: "asc" }],
    });
    return rows.map(attemptOf);
  }
}
