// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { AutoTopUpEndReason } from "@langwatch/enterprise-billing-contract";
import { generate } from "@langwatch/ksuid";
import type { Instant } from "@langwatch/time";

import type {
  AutoTopUpAgreementNew,
  AutoTopUpAgreementRecorded,
  AutoTopUpAgreementRecord,
} from "../credit-auto-top-up.repository.ts";
import type { MemoryBillingStore } from "./memory.billing.store.ts";
import { MemoryCreditAutoTopUpAttemptStore } from "./memory.credit-auto-top-up-attempt.store.ts";

const OPEN = new Set(["on", "paused"]);

/** Auto top-up on the memory store; every write is synchronous, so a race resolves as Postgres's. */
export class MemoryCreditAutoTopUpRepository extends MemoryCreditAutoTopUpAttemptStore {
  private constructor(store: MemoryBillingStore) {
    super(store);
  }

  static create(store: MemoryBillingStore): MemoryCreditAutoTopUpRepository {
    return new MemoryCreditAutoTopUpRepository(store);
  }

  async recordAgreement(input: AutoTopUpAgreementNew): Promise<AutoTopUpAgreementRecorded> {
    const { autoTopUpAgreements: rows } = this.store;
    const existing = rows.find(
      (row) => row.stripeCheckoutSessionId === input.stripeCheckoutSessionId,
    );
    if (existing) return { agreement: existing, recorded: false, replaced: [], superseded: null };
    const open = rows.filter(
      (row) => row.organizationId === input.organizationId && OPEN.has(row.status),
    );
    const after = (at: Instant | null) =>
      at !== null && at.epochMilliseconds > input.agreedAt.epochMilliseconds;
    const newer =
      open.find((row) => after(row.agreedAt)) ??
      rows.find(
        (row) =>
          row.organizationId === input.organizationId &&
          (row.endReason === "turned_off"
            ? after(row.endedAt)
            : row.endReason !== null && after(row.agreedAt)),
      );
    const ended = {
      status: "ended",
      endReason: "replaced",
      endedAt: input.agreedAt,
      endedByUserId: input.agreedByUserId,
      inFlightAttemptId: null,
      confirmMailPending: false,
    } as const;
    const agreement: AutoTopUpAgreementRecord = {
      id: generate("autotopup").toString(),
      ...input,
      status: "on",
      inFlightAttemptId: null,
      pausedAt: null,
      confirmMailPending: false,
      limitNoticeMonth: null,
      endedAt: null,
      endReason: null,
      endedByUserId: null,
      ...(newer ? ended : {}),
    };
    rows.push(agreement);
    if (newer) return { agreement, recorded: true, replaced: [], superseded: newer };
    for (const row of open) rows[rows.indexOf(row)] = { ...row, ...ended };
    return { agreement, recorded: true, replaced: open, superseded: null };
  }

  async findAgreements({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<AutoTopUpAgreementRecord[]> {
    const open = (row: AutoTopUpAgreementRecord) => (OPEN.has(row.status) ? 0 : 1);
    return this.store.autoTopUpAgreements
      .filter((row) => row.organizationId === organizationId)
      .toReversed()
      .toSorted(
        (a, b) => open(a) - open(b) || b.agreedAt.epochMilliseconds - a.agreedAt.epochMilliseconds,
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
    return this.store.autoTopUpAgreements
      .filter(
        (row) =>
          (afterId === null || row.id > afterId) &&
          ((row.status === "paused" &&
            (row.confirmMailPending ||
              (row.pausedAt !== null &&
                row.pausedAt.epochMilliseconds < pausedBefore.epochMilliseconds))) ||
            (row.status === "on" && row.inFlightAttemptId !== null)),
      )
      .toSorted((a, b) => (a.id < b.id ? -1 : 1))
      .slice(0, limit);
  }

  async releaseClaim(input: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
  }): Promise<boolean> {
    return this.swapAgreement({
      ...input,
      when: (row) => row.inFlightAttemptId === input.attemptId,
      set: { inFlightAttemptId: null },
    });
  }

  async resume(input: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
  }): Promise<boolean> {
    return this.swapAgreement({
      ...input,
      when: (row) => row.status === "paused" && row.inFlightAttemptId === input.attemptId,
      set: { status: "on", pausedAt: null, inFlightAttemptId: null, confirmMailPending: false },
    });
  }

  async end(input: {
    organizationId: string;
    agreementId: string;
    reason: AutoTopUpEndReason;
    at: Instant;
    byUserId: string | null;
    pausedBy?: string;
  }): Promise<boolean> {
    const { pausedBy } = input;
    const paid = this.store.autoTopUpAttempts.some(
      (row) => row.id === pausedBy && row.status === "paid",
    );
    return this.swapAgreement({
      ...input,
      when: (row) =>
        pausedBy === undefined
          ? OPEN.has(row.status)
          : row.status === "paused" && row.inFlightAttemptId === pausedBy && !paid,
      set: {
        status: "ended",
        endReason: input.reason,
        endedAt: input.at,
        endedByUserId: input.byUserId,
        inFlightAttemptId: null,
        confirmMailPending: false,
      },
    });
  }

  async confirmMailSent(input: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
  }): Promise<boolean> {
    return this.swapAgreement({
      ...input,
      when: (row) => row.status === "paused" && row.inFlightAttemptId === input.attemptId,
      set: { confirmMailPending: false },
    });
  }

  async claimLimitNotice(input: {
    organizationId: string;
    agreementId: string;
    month: string;
  }): Promise<boolean> {
    return this.swapAgreement({
      ...input,
      when: (row) => row.limitNoticeMonth !== input.month,
      set: { limitNoticeMonth: input.month },
    });
  }

  async releaseLimitNotice(input: {
    organizationId: string;
    agreementId: string;
    month: string;
  }): Promise<void> {
    this.swapAgreement({
      ...input,
      when: (row) => row.limitNoticeMonth === input.month,
      set: { limitNoticeMonth: null },
    });
  }
}
