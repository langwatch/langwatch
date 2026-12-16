// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { AutoTopUpEndReason } from "@langwatch/enterprise-billing-contract";
import { generate } from "@langwatch/ksuid";
import type { Instant } from "@langwatch/time";

import {
  CreditAutoTopUpRepository,
  type AutoTopUpAgreementNew,
  type AutoTopUpAgreementRecord,
  type AutoTopUpAttemptNew,
  type AutoTopUpAttemptPatch,
  type AutoTopUpAttemptRecord,
} from "../credit-auto-top-up.repository.ts";
import type { MemoryBillingStore } from "./memory.billing.store.ts";

const OPEN = new Set(["on", "paused"]);

/** Auto top-up on the memory store; every write is synchronous, so a race resolves as Postgres's. */
export class MemoryCreditAutoTopUpRepository extends CreditAutoTopUpRepository {
  private constructor(private readonly store: MemoryBillingStore) {
    super();
  }

  static create(store: MemoryBillingStore): MemoryCreditAutoTopUpRepository {
    return new MemoryCreditAutoTopUpRepository(store);
  }

  async recordAgreement(input: AutoTopUpAgreementNew): Promise<{
    agreement: AutoTopUpAgreementRecord;
    recorded: boolean;
    replaced: AutoTopUpAgreementRecord[];
  }> {
    const { autoTopUpAgreements: rows } = this.store;
    const existing = rows.find(
      (row) => row.stripeCheckoutSessionId === input.stripeCheckoutSessionId,
    );
    if (existing) return { agreement: existing, recorded: false, replaced: [] };
    const replaced: AutoTopUpAgreementRecord[] = [];
    rows.forEach((row, index) => {
      if (row.organizationId !== input.organizationId || !OPEN.has(row.status)) return;
      replaced.push(row);
      rows[index] = {
        ...row,
        status: "ended",
        endReason: "replaced",
        endedAt: input.agreedAt,
        endedByUserId: input.agreedByUserId,
        inFlightAttemptId: null,
      };
    });
    const agreement: AutoTopUpAgreementRecord = {
      id: generate("autotopup").toString(),
      ...input,
      status: "on",
      inFlightAttemptId: null,
      pausedAt: null,
      limitNoticeMonth: null,
      endedAt: null,
      endReason: null,
      endedByUserId: null,
    };
    rows.push(agreement);
    return { agreement, recorded: true, replaced };
  }

  async findAgreements({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<AutoTopUpAgreementRecord[]> {
    return this.store.autoTopUpAgreements
      .filter((row) => row.organizationId === organizationId)
      .toReversed();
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
            row.pausedAt !== null &&
            row.pausedAt.epochMilliseconds < pausedBefore.epochMilliseconds) ||
            (row.status === "on" && row.inFlightAttemptId !== null)),
      )
      .toSorted((a, b) => (a.id < b.id ? -1 : 1))
      .slice(0, limit);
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
    const claimed = this.#swap({
      organizationId,
      agreementId,
      when: (row) => row.status === "on" && row.inFlightAttemptId === null,
      set: { inFlightAttemptId: attempt.id },
    });
    if (!claimed) return false;
    this.store.autoTopUpAttempts.push({
      ...attempt,
      agreementId,
      organizationId,
      status: "charging",
      stripeInvoiceId: null,
      confirmUrl: null,
      failureCode: null,
      settledAt: null,
    });
    return true;
  }

  async releaseClaim(input: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
  }): Promise<boolean> {
    return this.#swap({
      ...input,
      when: (row) => row.inFlightAttemptId === input.attemptId,
      set: { inFlightAttemptId: null },
    });
  }

  async pauseForConfirmation(input: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
    failureCode: string | null;
    at: Instant;
  }): Promise<boolean> {
    const { organizationId, attemptId, failureCode } = input;
    const attempts = this.store.autoTopUpAttempts;
    const index = attempts.findIndex(
      (row) => row.organizationId === organizationId && row.id === attemptId,
    );
    const attempt = attempts[index];
    if (attempt?.status !== "charging") return false;
    const paused = this.#swap({
      ...input,
      when: (row) => row.status === "on" && row.inFlightAttemptId === attemptId,
      set: { status: "paused", pausedAt: input.at },
    });
    if (paused) attempts[index] = { ...attempt, status: "needs_confirmation", failureCode };
    return paused;
  }

  async resume(input: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
  }): Promise<boolean> {
    return this.#swap({
      ...input,
      when: (row) => row.status === "paused" && row.inFlightAttemptId === input.attemptId,
      set: { status: "on", pausedAt: null, inFlightAttemptId: null },
    });
  }

  async end(input: {
    organizationId: string;
    agreementId: string;
    reason: AutoTopUpEndReason;
    at: Instant;
    byUserId: string | null;
  }): Promise<boolean> {
    return this.#swap({
      ...input,
      when: (row) => OPEN.has(row.status),
      set: {
        status: "ended",
        endReason: input.reason,
        endedAt: input.at,
        endedByUserId: input.byUserId,
        inFlightAttemptId: null,
      },
    });
  }

  async claimLimitNotice(input: {
    organizationId: string;
    agreementId: string;
    month: string;
  }): Promise<boolean> {
    return this.#swap({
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
    this.#swap({
      ...input,
      when: (row) => row.limitNoticeMonth === input.month,
      set: { limitNoticeMonth: null },
    });
  }

  async findAttemptsCountingFrom({
    organizationId,
    monthStart,
  }: {
    organizationId: string;
    monthStart: Instant;
  }): Promise<AutoTopUpAttemptRecord[]> {
    const since = monthStart.epochMilliseconds;
    return this.store.autoTopUpAttempts
      .filter(
        (row) =>
          row.organizationId === organizationId &&
          (row.startedAt.epochMilliseconds >= since ||
            (row.settledAt?.epochMilliseconds ?? -1) >= since ||
            row.status === "charging" ||
            row.status === "needs_confirmation"),
      )
      .toSorted((a, b) => a.startedAt.epochMilliseconds - b.startedAt.epochMilliseconds);
  }

  async findAttempt({
    organizationId,
    id,
  }: {
    organizationId: string;
    id: string;
  }): Promise<AutoTopUpAttemptRecord[]> {
    return this.store.autoTopUpAttempts.filter(
      (row) => row.organizationId === organizationId && row.id === id,
    );
  }

  async findAttemptByInvoice({
    stripeInvoiceId,
  }: {
    stripeInvoiceId: string;
  }): Promise<AutoTopUpAttemptRecord[]> {
    return this.store.autoTopUpAttempts.filter((row) => row.stripeInvoiceId === stripeInvoiceId);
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
    const rows = this.store.autoTopUpAttempts;
    const index = rows.findIndex((row) => row.organizationId === organizationId && row.id === id);
    if (index >= 0) rows[index] = { ...rows[index]!, ...patch };
  }

  #swap({
    organizationId,
    agreementId,
    when,
    set,
  }: {
    organizationId: string;
    agreementId: string;
    when: (row: AutoTopUpAgreementRecord) => boolean;
    set: Partial<AutoTopUpAgreementRecord>;
  }): boolean {
    const rows = this.store.autoTopUpAgreements;
    const index = rows.findIndex(
      (row) => row.organizationId === organizationId && row.id === agreementId,
    );
    const row = rows[index];
    if (!row || !when(row)) return false;
    rows[index] = { ...row, ...set };
    return true;
  }
}
